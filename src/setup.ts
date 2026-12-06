// 시작 도우미: 처음 쓰는 사람이 빠진 준비물(Claude Code 설치·로그인, Tailscale, 알림, 뉴스)을 앱에서 확인하고 채운다.
// 설치는 이 컴퓨터에서 공식 설치 스크립트를 돌리고, 로그인은 컴퓨터 화면에 창(Windows: PowerShell, macOS: 터미널)을 띄워 브라우저로 진행한다.
// 나중에 앱 안 온보딩 팝업이 이 상태(GET /api/setup/status)와 동작(claude-install · claude-login)을 그대로 쓴다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import express from 'express';
import type { Router } from 'express';
import { config, isMac, machine } from './config.ts';
import { audit } from './audit.ts';
import { findExe, cleanEnv } from './claude.ts';
import { tailscaleStatus } from './tailscale.ts';
import { newsConfigured } from './news.ts';

/* ---------- 확인 (작은 함수들은 테스트하기 쉽게 따로 둔다) ---------- */

// Claude Code 가 로그인 정보를 두는 폴더 (CLAUDE_CONFIG_DIR 로 옮길 수 있다)
export const claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const claudeExe = () =>
  isMac
    ? findExe('claude', [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'])
    : findExe('claude.exe', [path.join(os.homedir(), '.local', 'bin')]);

// src/*.ts 를 바로 실행하려면 22.18 이상
export function nodeOk(version: string) {
  const [a, b] = version.replace(/^v/, '').split('.').map(Number);
  return a > 22 || (a === 22 && b >= 18);
}

// `claude auth status --json` 출력 → { loggedIn, method, email }. 형식이 다르면(옛 버전) null.
export function parseAuthStatus(out: string) {
  const i = out.indexOf('{');
  const j = out.lastIndexOf('}');
  if (i < 0 || j < i) return null;
  try {
    const s = JSON.parse(out.slice(i, j + 1));
    if (typeof s?.loggedIn !== 'boolean') return null;
    return { loggedIn: s.loggedIn as boolean, method: String(s.authMethod ?? ''), email: String(s.email ?? '') };
  } catch {
    return null;
  }
}

// 로그인하면 생기는 파일 (~/.claude/.credentials.json). 비어 있거나 깨졌으면 로그인 안 된 것으로 본다.
export function credentialsFileOk(dir = claudeConfigDir()) {
  try {
    const raw = fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8').trim();
    if (raw.length < 3) return false;
    const j = JSON.parse(raw);
    return !!j && typeof j === 'object' && Object.keys(j).length > 0;
  } catch {
    return false;
  }
}

// `claude auth --help` 에 login·status 가 있으면 새 방식(claude auth login)을 쓴다
export const helpHasAuth = (help: string) => /\blogin\b/.test(help) && /\bstatus\b/.test(help);

// 맥의 Claude Code 는 로그인 정보를 키체인("Claude Code-credentials")에 둔다. 항목이 있으면 로그인한 것.
export const keychainOk = () =>
  !isMac
    ? Promise.resolve(false)
    : new Promise<boolean>((resolve) => execFile('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials'], { timeout: 5000 }, (e) => resolve(!e)));

const exec = (file: string, args: string[], timeout = 10_000) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) =>
    execFile(file, args, { timeout, windowsHide: true, env: cleanEnv() }, (e, out, err) =>
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out ?? ''), err: String(err ?? '') }),
    ),
  );

// 실행 파일이 바뀌지 않았으면(같은 경로·수정 시각) 버전·지원 명령을 다시 묻지 않는다
const exeCache = new Map<string, { version: string; auth: boolean }>();
async function exeInfo(exe: string) {
  const key = exe + ':' + (fs.statSync(exe, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  let v = exeCache.get(key);
  if (!v) {
    const [ver, help] = await Promise.all([exec(exe, ['--version']), exec(exe, ['auth', '--help'])]);
    v = { version: ver.out.split(/\r?\n/)[0].trim(), auth: helpHasAuth(help.out + help.err) };
    exeCache.set(key, v);
  }
  return v;
}

export async function claudeInstalled() {
  if (config.fakeSetup === 'noclaude') return { installed: false, path: '', version: '' };
  const exe = claudeExe();
  if (!exe) return { installed: false, path: '', version: '' };
  const { version } = await exeInfo(exe);
  return { installed: true, path: exe, version };
}

// 로그인 상태: API 키 → `claude auth status` → 로그인 정보 파일(맥은 키체인도) 순서로 본다. 몇 초마다 묻지 않게 잠깐 기억한다.
let loginCache: { at: number; v: { loggedIn: boolean; method: string; email: string } } | null = null;
export async function claudeLogin(force = false) {
  if (config.fakeSetup === 'noclaude' || config.fakeSetup === 'nologin') return { loggedIn: false, method: '', email: '' };
  if (!force && loginCache && Date.now() - loginCache.at < 10_000) return loginCache.v;
  let v: { loggedIn: boolean; method: string; email: string } | null = null;
  if (process.env.ANTHROPIC_API_KEY) v = { loggedIn: true, method: 'api-key', email: '' };
  const exe = claudeExe();
  if (!v && exe && (await exeInfo(exe)).auth) v = parseAuthStatus((await exec(exe, ['auth', 'status', '--json'], 15_000)).out);
  v ??= { loggedIn: credentialsFileOk() || (await keychainOk()), method: '', email: '' };
  loginCache = { at: Date.now(), v };
  return v;
}

/* ---------- Claude Code 설치 (공식 설치 스크립트, 백그라운드) ---------- */

const job = { state: 'idle' as 'idle' | 'running' | 'done' | 'failed', log: [] as string[], startedAt: 0 };
const addLog = (chunk: string) => {
  // 진행 표시용 색 코드·커서 이동은 지운다
  for (const line of chunk.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n|\r/)) if (line.trim()) job.log.push(line.trimEnd().slice(0, 300));
  if (job.log.length > 200) job.log.splice(0, job.log.length - 200);
};

function startInstall() {
  job.state = 'running';
  job.log = ['Claude Code 를 내려받아 설치합니다 (1~3분)…'];
  job.startedAt = Date.now();
  if (config.fakeSetup) {
    // 테스트: 실제로 설치하지 않고 진행 모양만 보여 준다
    setTimeout(() => addLog('Downloading Claude Code…'), 600);
    setTimeout(() => ((job.state = 'done'), addLog('(테스트 모드라 실제로 설치하지 않았습니다)')), 2500);
    return;
  }
  const p = isMac
    ? spawn('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], { env: cleanEnv() })
    : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], {
        windowsHide: true,
        env: cleanEnv(),
      });
  const kill = setTimeout(() => p.kill(), 10 * 60_000);
  p.stdout.on('data', (d) => addLog(String(d)));
  p.stderr.on('data', (d) => addLog(String(d)));
  p.on('error', (e) => addLog('실행하지 못했습니다: ' + e.message));
  p.on('close', (code) => {
    clearTimeout(kill);
    exeCache.clear();
    loginCache = null;
    const ok = code === 0 && !!claudeExe();
    job.state = ok ? 'done' : 'failed';
    addLog(ok ? '설치를 마쳤습니다.' : `설치하지 못했습니다 (코드 ${code}). 인터넷 연결을 확인하고 다시 시도하세요.`);
    audit('setup_claude_install', { ok, code });
  });
}

/* ---------- Claude 로그인 창 (이 컴퓨터 화면에 띄운다) ---------- */

const psq = (v: string) => `'${v.replace(/'/g, "''")}'`;
const shq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
async function openLoginWindow() {
  if (config.fakeSetup) return; // 테스트: 창을 띄우지 않는다
  const exe = claudeExe();
  if (!exe) throw Object.assign(new Error('Claude Code 가 설치되어 있지 않아요. 먼저 설치하세요.'), { status: 409 });
  const { auth } = await exeInfo(exe);
  const dir = path.join(config.dataDir, 'launch');
  fs.mkdirSync(dir, { recursive: true });
  if (isMac) {
    // .command 파일을 open 으로 열면 터미널.app 이 새 창에서 실행한다 (자동화 권한이 필요 없다)
    const file = path.join(dir, 'claude-login.command');
    fs.writeFileSync(
      file,
      `#!/bin/zsh -l
printf "\\e]0;Claude 로그인\\a"
unset CLAUDECODE CLAUDE_PID CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SSE_PORT
echo
echo "  ================================================"
echo "    Claude 로그인"
echo
echo "    브라우저가 열리면 Claude 계정으로 로그인하세요."
echo "    ${auth ? '[Authorize] 를 누르면 끝납니다.' : '처음 화면에서 Enter 를 누르고, 로그인 방법은 Claude 계정(구독)을 고르세요.'}"
echo "    다 되면 이 창을 닫으세요."
echo "  ================================================"
echo
${shq(exe)} ${auth ? 'auth login' : ''}
echo
echo "  로그인이 끝났으면 이 창을 닫아도 됩니다. 앱에서 다시 확인하세요."
`,
      { mode: 0o755 },
    );
    const p = spawn('open', ['-a', 'Terminal', file], { env: cleanEnv(), detached: true, stdio: 'ignore' });
    p.on('error', (e) => console.error('로그인 창 실패', e));
    p.unref();
    return;
  }
  const file = path.join(dir, 'claude-login.ps1');
  // Windows PowerShell 5 는 BOM 이 없으면 한글을 깨뜨린다
  fs.writeFileSync(
    file,
    '﻿' +
      `$Host.UI.RawUI.WindowTitle = 'Claude 로그인'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Host ''
Write-Host '  ================================================' -ForegroundColor Cyan
Write-Host '    Claude 로그인' -ForegroundColor Cyan
Write-Host ''
Write-Host '    브라우저가 열리면 Claude 계정으로 로그인하세요.'
Write-Host '    ${auth ? '"Authorize" 를 누르면 끝납니다.' : '처음 화면에서 Enter 를 누르고, 로그인 방법은 Claude 계정(구독)을 고르세요.'}'
Write-Host '    다 되면 이 창을 닫으세요.'
Write-Host '  ================================================' -ForegroundColor Cyan
Write-Host ''
& ${psq(exe)} ${auth ? 'auth login' : ''}
Write-Host ''
Write-Host '  로그인이 끝났으면 이 창을 닫아도 됩니다. 앱에서 다시 확인하세요.' -ForegroundColor Green
`,
  );
  const p = spawn('cmd.exe', ['/c', `start "Claude 로그인" powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit -File "${file}"`], {
    cwd: os.homedir(),
    env: cleanEnv(),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    windowsVerbatimArguments: true,
  });
  p.on('error', (e) => console.error('로그인 창 실패', e));
  p.unref();
}

/* ---------- 상태 + API ---------- */

export async function setupStatus() {
  const [claude, login, ts] = await Promise.all([claudeInstalled(), claudeLogin(), tailscaleStatus().catch(() => null)]);
  const httpsOrigin = config.origin.startsWith('https://');
  return {
    node: { version: process.version, ok: nodeOk(process.version) },
    claude,
    login,
    tailscale: { installed: !!ts?.installed, running: !!ts?.running, https: httpsOrigin, origin: config.origin, tailnet: ts?.tailnet ?? null },
    news: { configured: newsConfigured() },
    platform: process.platform,
    machine,
    fake: config.fakeSetup || undefined,
  };
}

let lastLoginAt = 0;
export function setupRouter(): Router {
  const r = express.Router();

  r.get('/status', async (_req, res) => {
    res.json(await setupStatus());
  });

  r.get('/claude-install', (_req, res) => {
    res.json({ state: job.state, log: job.log.slice(-60), startedAt: job.startedAt });
  });

  r.post('/claude-install', async (req, res) => {
    if (job.state === 'running') return void res.json({ state: job.state, log: job.log.slice(-60) });
    if (Date.now() - job.startedAt < 30_000) return void res.status(429).json({ error: '방금 시도했어요. 30초 뒤에 다시 눌러 주세요' });
    if ((await claudeInstalled()).installed) return void res.json({ state: 'done', log: ['이미 설치되어 있어요.'] });
    audit('setup_claude_install_start', { ip: req.ip });
    startInstall();
    res.json({ state: job.state, log: job.log });
  });

  r.post('/claude-login', async (req, res) => {
    if (Date.now() - lastLoginAt < 15_000) return void res.status(429).json({ error: `방금 창을 띄웠어요. ${machine} 화면을 확인하세요` });
    try {
      await openLoginWindow();
      lastLoginAt = Date.now();
      loginCache = null;
      audit('setup_claude_login', { ip: req.ip });
      res.json({ ok: true, message: isMac ? '맥에 Claude 로그인 창(터미널)을 띄웠어요. 맥 앞에서 아래 순서대로 하세요.' : 'PC에 Claude 로그인 창을 띄웠어요. PC 앞에서 아래 순서대로 하세요.' });
    } catch (e) {
      res.status((e as { status?: number }).status ?? 500).json({ error: (e as Error).message });
    }
  });

  return r;
}
