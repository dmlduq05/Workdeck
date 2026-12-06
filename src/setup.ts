// 시작 도우미 · 온보딩 팝업: 처음 쓰는 사람이 빠진 준비물(Claude Code 설치·로그인, Tailscale, 알림, 뉴스)을 앱에서 확인하고 채운다.
// - 설치: 이 컴퓨터에서 공식 설치 스크립트를 백그라운드로 돌리고 진행 줄을 모은다 (화면은 폴링).
// - 로그인: 서버가 `claude auth login` 을 띄워 로그인 주소를 받아 화면에 넘기고, 다른 기기에서 받은 코드는 그 프로세스의 입력으로 써 준다.
//   `claude auth status` 로 로그인될 때까지 지켜본다. 예전 방식(컴퓨터 화면에 로그인 창 띄우기)도 남겨 둔다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import express from 'express';
import type { Router } from 'express';
import { config, isMac, machine } from './config.ts';
import { audit } from './audit.ts';
import { findExe, cleanEnv } from './claude.ts';
import { tailscaleStatus } from './tailscale.ts';
import { newsConfigured } from './news.ts';
import { isPcLocal } from './pair.ts';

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

type Login = { loggedIn: boolean; method: string; email: string; plan: string };

// `claude auth status --json` 출력 → { loggedIn, method, email, plan }. 형식이 다르면(옛 버전) null.
export function parseAuthStatus(out: string) {
  const i = out.indexOf('{');
  const j = out.lastIndexOf('}');
  if (i < 0 || j < i) return null;
  try {
    const s = JSON.parse(out.slice(i, j + 1));
    if (typeof s?.loggedIn !== 'boolean') return null;
    return {
      loggedIn: s.loggedIn as boolean,
      method: String(s.authMethod ?? ''),
      email: String(s.email ?? ''),
      // 구독 종류 (pro · max …). API 키(Console) 로그인이면 비어 있다.
      plan: String(s.subscriptionType ?? ''),
    } satisfies Login;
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
  !isMac || process.env.WD_CLAUDE_CONFIG_DIR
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

// 테스트(WD_FAKE_SETUP=noclaude|nologin|installfail): 설치·로그인 상태를 흉내 낸다. 설치·로그인을 "마치면" 이 값이 바뀐다.
const fakeFlow = ['noclaude', 'nologin', 'installfail'].includes(config.fakeSetup);
const fake = { installed: config.fakeSetup === 'nologin', loggedIn: false, email: '', plan: '', method: '' };

export async function claudeInstalled() {
  if (fakeFlow) return fake.installed ? { installed: true, path: '(테스트)', version: '2.1.0 (Claude Code)' } : { installed: false, path: '', version: '' };
  const exe = claudeExe();
  if (!exe) return { installed: false, path: '', version: '' };
  const { version } = await exeInfo(exe);
  return { installed: true, path: exe, version };
}

// 로그인 상태: API 키 → `claude auth status` → 로그인 정보 파일(맥은 키체인도) 순서로 본다. 몇 초마다 묻지 않게 잠깐 기억한다.
let loginCache: { at: number; v: Login } | null = null;
export async function claudeLogin(force = false): Promise<Login> {
  if (fakeFlow) return { loggedIn: fake.loggedIn, method: fake.method, email: fake.email, plan: fake.plan };
  if (!force && loginCache && Date.now() - loginCache.at < 10_000) return loginCache.v;
  let v: Login | null = null;
  if (process.env.ANTHROPIC_API_KEY) v = { loggedIn: true, method: 'api-key', email: '', plan: '' };
  const exe = claudeExe();
  if (!v && exe && (await exeInfo(exe)).auth) v = parseAuthStatus((await exec(exe, ['auth', 'status', '--json'], 15_000)).out);
  v ??= { loggedIn: credentialsFileOk() || (await keychainOk()), method: '', email: '', plan: '' };
  loginCache = { at: Date.now(), v };
  return v;
}

/* ---------- Claude Code 설치 (공식 설치 스크립트, 백그라운드) ---------- */

type JobState = 'idle' | 'running' | 'done' | 'failed';
const job = { state: 'idle' as JobState, log: [] as string[], startedAt: 0, reason: '' };
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '');
const addLog = (chunk: string) => {
  // 진행 표시용 색 코드·커서 이동은 지운다
  for (const line of stripAnsi(chunk).split(/\r?\n|\r/)) if (line.trim()) job.log.push(line.trimEnd().slice(0, 300));
  if (job.log.length > 200) job.log.splice(0, job.log.length - 200);
};

// 설치가 실패한 까닭을 쉬운 말로 (설치 프로그램이 남긴 줄을 보고 짐작한다)
export function installFailReason(log: string[]) {
  const t = log.join('\n');
  if (/could not resolve|name resolution|unable to connect|timed? ?out|curl: \((6|7|28|35)\)|no such host|remote name could not be resolved/i.test(t))
    return '인터넷에 연결할 수 없어서 내려받지 못했어요. 와이파이·회사 방화벽을 확인하고 다시 시도해 주세요.';
  if (/execution ?policy|is disabled on this system|cannot be loaded/i.test(t)) return 'Windows 보안 설정이 설치 스크립트를 막았어요. 아래 "직접 설치하는 법"을 따라 해 보세요.';
  if (/access is denied|permission denied|eacces|unauthorizedaccess/i.test(t)) return `${machine}에서 설치 폴더에 쓸 권한이 없었어요. 아래 "직접 설치하는 법"을 따라 해 보세요.`;
  if (/no space|ENOSPC|disk full/i.test(t)) return '저장 공간이 모자라요. 공간을 비우고 다시 시도해 주세요.';
  if (/10분이 지나/.test(t)) return '너무 오래 걸려서 멈췄어요. 인터넷 연결을 확인하고 다시 시도해 주세요.';
  return '설치 프로그램이 끝까지 가지 못했어요. 잠시 뒤 다시 시도하거나 "직접 설치하는 법"을 따라 해 보세요.';
}

function finishInstall(ok: boolean, code: number | null) {
  exeCache.clear();
  loginCache = null;
  job.state = ok ? 'done' : 'failed';
  job.reason = ok ? '' : installFailReason(job.log);
  addLog(ok ? '설치를 마쳤습니다.' : `설치하지 못했습니다 (코드 ${code}).`);
  audit('setup_claude_install', { ok, code });
}

function startInstall() {
  job.state = 'running';
  job.log = ['Claude Code 를 내려받아 설치합니다 (1~3분)…'];
  job.startedAt = Date.now();
  job.reason = '';
  if (config.fakeSetup) {
    // 테스트: 실제로 설치하지 않고 진행 모양만 보여 준다 (installfail 이면 실패하는 모양)
    const steps = ['Setting up Claude Code...', 'Downloading Claude Code (stable)…', 'Verifying checksum…', 'Installing to ~/.local/bin'];
    steps.forEach((l, i) => setTimeout(() => addLog(l), 500 + i * 600));
    setTimeout(() => {
      if (config.fakeSetup === 'installfail') {
        addLog('curl: (6) Could not resolve host: claude.ai');
        return finishInstall(false, 1);
      }
      fake.installed = true;
      addLog('(테스트 모드라 실제로 설치하지 않았습니다)');
      finishInstall(true, 0);
    }, 500 + steps.length * 600);
    return;
  }
  const p = isMac
    ? spawn('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], { env: cleanEnv() })
    : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], {
        windowsHide: true,
        env: cleanEnv(),
      });
  const kill = setTimeout(() => (addLog('10분이 지나 멈췄습니다.'), p.kill()), 10 * 60_000);
  p.stdout.on('data', (d) => addLog(String(d)));
  p.stderr.on('data', (d) => addLog(String(d)));
  p.on('error', (e) => addLog('실행하지 못했습니다: ' + e.message));
  p.on('close', (code) => {
    clearTimeout(kill);
    exeCache.clear();
    finishInstall(code === 0 && !!claudeExe(), code);
  });
}

/* ---------- 앱 안 로그인 (claude auth login 을 서버가 대신 띄운다) ----------
   claude auth login 은 "Opening browser…" → 로그인 주소 → "Paste code here if prompted >" 를 찍고 입력을 기다린다.
   - 이 컴퓨터 앞(바로 가기로 연 화면): 브라우저를 그대로 열게 둔다. 같은 컴퓨터라 로그인하면 저절로 끝난다.
   - 다른 기기(폰): 컴퓨터에 브라우저가 뜨지 않게 BROWSER 를 막고 주소를 폰에 보여 준다. 로그인 뒤 페이지에 뜨는 코드를 받아 입력으로 써 준다.
   어느 쪽이든 claude auth status 로 로그인됐는지 몇 초마다 확인하고, 10분이 지나거나 취소하면 프로세스를 끝낸다. */

type LoginState = 'idle' | 'starting' | 'waiting' | 'checking' | 'done' | 'failed' | 'cancelled';
const auth = {
  id: 0,
  state: 'idle' as LoginState,
  method: 'claudeai' as 'claudeai' | 'console',
  url: '',
  local: false,
  error: '',
  log: [] as string[],
  startedAt: 0,
  account: null as Login | null,
};
let authProc: ChildProcessWithoutNullStreams | null = null;
let authTimers: NodeJS.Timeout[] = [];
const LOGIN_TIMEOUT = 10 * 60_000;

// 로그인 주소 꺼내기 (claude.ai · claude.com · anthropic.com 의 https 주소만)
export function parseLoginUrl(out: string) {
  const m = stripAnsi(out).match(/https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[^\s"'<>]+/i);
  return m ? m[0] : '';
}

// 코드는 한 줄짜리 글자만 받는다 (붙여 넣을 때 섞인 공백·줄바꿈은 지운다)
export function cleanLoginCode(code: unknown) {
  const c = String(code ?? '').replace(/\s+/g, '');
  return /^[\w\-#.~%=+/]{6,2000}$/.test(c) ? c : '';
}

// claude 가 남긴 실패 줄 → 쉬운 말
export function loginFailReason(text: string) {
  if (/wasn't accepted|invalid.*code|code.*(expired|invalid)|incomplete/i.test(text)) return '코드가 맞지 않거나 시간이 지났어요. 처음부터 다시 해 주세요 (코드는 한 번만 쓸 수 있어요).';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(text)) return '인터넷 연결이 불안정해서 로그인하지 못했어요. 잠시 뒤 다시 해 주세요.';
  return '로그인을 마치지 못했어요. 다시 해 주세요.';
}

function authLog(chunk: string) {
  for (const line of stripAnsi(chunk).split(/\r?\n|\r/)) if (line.trim()) auth.log.push(line.trimEnd().slice(0, 500));
  if (auth.log.length > 40) auth.log.splice(0, auth.log.length - 40);
}

function stopAuth(state?: LoginState, error = '') {
  for (const t of authTimers) clearTimeout(t);
  authTimers = [];
  if (authProc && authProc.exitCode == null) authProc.kill();
  authProc = null;
  if (state) {
    auth.state = state;
    auth.error = error;
  }
}

async function authSucceeded(id: number) {
  loginCache = null;
  const v = await claudeLogin(true);
  if (id !== auth.id || !v.loggedIn || auth.state === 'cancelled') return false;
  auth.account = v;
  stopAuth('done');
  audit('setup_claude_login_done', { method: v.method });
  return true;
}

function startFakeLogin(id: number) {
  const t = (ms: number, fn: () => void) => authTimers.push(setTimeout(() => id === auth.id && fn(), ms));
  t(400, () => authLog('Opening browser to sign in…'));
  t(900, () => {
    auth.url = 'https://claude.ai/oauth/authorize?code=true&client_id=test&state=fake';
    authLog("If the browser didn't open, visit:\n" + auth.url + '\nPaste code here if prompted > ');
    auth.state = 'waiting';
  });
}

async function startLogin(method: 'claudeai' | 'console', local: boolean) {
  stopAuth();
  const id = ++auth.id;
  Object.assign(auth, { state: 'starting', method, url: '', local, error: '', log: [], startedAt: Date.now(), account: null });
  audit('setup_claude_login_start', { method, local });
  const notInstalled = () => stopAuth('failed', 'Claude Code 가 아직 설치되지 않았어요. 앞 단계에서 먼저 설치해 주세요.');
  if (fakeFlow) return fake.installed ? startFakeLogin(id) : notInstalled();
  const exe = claudeExe();
  if (!exe) return notInstalled();
  if (!(await exeInfo(exe)).auth)
    return stopAuth('failed', `설치된 Claude Code 가 오래돼서 앱 안에서 로그인할 수 없어요. 아래 "${machine} 화면에서 로그인"을 쓰거나 Claude Code 를 다시 설치해 주세요.`);
  const env = cleanEnv();
  // 다른 기기에서 하는 로그인이면 컴퓨터에 브라우저를 띄우지 않는다 (아무것도 안 하는 명령 → 주소만 찍힌다)
  if (!local) env.BROWSER = isMac ? '/usr/bin/true' : 'workdeck-no-browser';
  const p = spawn(exe, ['auth', 'login', method === 'console' ? '--console' : '--claudeai'], { env, windowsHide: true, cwd: os.homedir() });
  authProc = p;
  let out = '';
  const onData = (d: Buffer) => {
    if (id !== auth.id) return;
    const s = String(d);
    out = (out + s).slice(-8000);
    authLog(s);
    if (!auth.url) auth.url = parseLoginUrl(out);
    if (auth.url && auth.state === 'starting') auth.state = 'waiting';
  };
  p.stdout.on('data', onData);
  p.stderr.on('data', onData);
  p.stdin.on('error', () => {}); // 이미 끝난 프로세스에 쓰면 나는 오류는 무시
  p.on('error', (e) => id === auth.id && stopAuth('failed', 'Claude Code 를 실행하지 못했어요: ' + e.message));
  p.on('close', async (code) => {
    if (id !== auth.id || ['done', 'failed', 'cancelled'].includes(auth.state)) return;
    authProc = null;
    if (await authSucceeded(id)) return;
    if (id !== auth.id || ['done', 'failed', 'cancelled'].includes(auth.state)) return;
    stopAuth('failed', code === 0 ? '로그인을 확인하지 못했어요. 다시 해 주세요.' : loginFailReason(out));
    audit('setup_claude_login_failed', { code });
  });
  // 브라우저에서 로그인을 마치면 (같은 컴퓨터면 코드 없이) 저절로 끝난다 — 몇 초마다 확인
  const poll = setInterval(() => {
    if (id === auth.id && auth.state === 'waiting') authSucceeded(id).catch(() => {});
  }, 4000);
  authTimers.push(poll, setTimeout(() => id === auth.id && stopAuth('failed', '10분 동안 로그인이 끝나지 않아 멈췄어요. 다시 해 주세요.'), LOGIN_TIMEOUT));
}

function submitCode(code: string) {
  if (auth.state !== 'waiting') throw Object.assign(new Error('로그인을 먼저 시작해 주세요.'), { status: 409 });
  const id = auth.id;
  if (fakeFlow) {
    // 테스트: bad 로 시작하면 틀린 코드, 나머지는 성공
    auth.state = 'checking';
    authTimers.push(
      setTimeout(() => {
        if (id !== auth.id || auth.state !== 'checking') return;
        if (code.startsWith('bad')) return stopAuth('failed', loginFailReason("Couldn't log in: That code wasn't accepted."));
        Object.assign(fake, { loggedIn: true, email: 'you@example.com', plan: auth.method === 'console' ? '' : 'pro', method: auth.method === 'console' ? 'console' : 'claude.ai' });
        authSucceeded(id);
      }, 1200),
    );
    return;
  }
  if (!authProc || authProc.exitCode != null) throw Object.assign(new Error('로그인 창이 이미 닫혔어요. 처음부터 다시 해 주세요.'), { status: 409 });
  auth.state = 'checking';
  authProc.stdin.write(code + '\n');
}

const authView = () => ({
  id: auth.id,
  state: auth.state,
  method: auth.method,
  url: auth.url,
  local: auth.local,
  error: auth.error,
  log: auth.log.slice(-12),
  startedAt: auth.startedAt,
  expiresAt: auth.startedAt ? auth.startedAt + LOGIN_TIMEOUT : 0,
  account: auth.account,
});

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

// here: 이 요청이 컴퓨터 자신에서 온 것인지 (로그인 브라우저를 컴퓨터에서 열지, 폰에 주소를 보여 줄지 정한다)
export async function setupStatus(here = false) {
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
    here,
    fake: config.fakeSetup || undefined,
  };
}

const fail = (res: express.Response, e: unknown) => res.status((e as { status?: number }).status ?? 500).json({ error: (e as Error).message });

let lastWindowAt = 0;
export function setupRouter(): Router {
  const r = express.Router();

  r.get('/status', async (req, res) => {
    res.json(await setupStatus(isPcLocal(req)));
  });

  const installView = () => ({ state: job.state, log: job.log.slice(-60), startedAt: job.startedAt, reason: job.reason });
  r.get('/claude-install', (_req, res) => {
    res.json(installView());
  });

  r.post('/claude-install', async (req, res) => {
    if (job.state === 'running') return void res.json(installView());
    // 실패했으면 바로 다시 해 볼 수 있게, 아니면 30초에 한 번
    if (Date.now() - job.startedAt < (job.state === 'failed' ? 3000 : 30_000)) return void res.status(429).json({ error: '방금 시도했어요. 잠시 뒤에 다시 눌러 주세요' });
    if ((await claudeInstalled()).installed) return void res.json({ state: 'done', log: ['이미 설치되어 있어요.'], reason: '' });
    audit('setup_claude_install_start', { ip: req.ip });
    startInstall();
    res.json(installView());
  });

  // 앱 안 로그인
  r.get('/claude-login', (_req, res) => {
    res.json(authView());
  });

  r.post('/claude-login/start', async (req, res) => {
    const method = req.body?.method === 'console' ? 'console' : 'claudeai';
    try {
      await startLogin(method, isPcLocal(req));
      res.json(authView());
    } catch (e) {
      fail(res, e);
    }
  });

  r.post('/claude-login/code', (req, res) => {
    const code = cleanLoginCode(req.body?.code);
    if (!code) return void res.status(400).json({ error: '코드를 다시 확인해 주세요. 로그인 페이지의 코드를 통째로 복사해 붙여 넣으면 돼요.' });
    try {
      submitCode(code);
      audit('setup_claude_login_code', { ip: req.ip });
      res.json(authView());
    } catch (e) {
      fail(res, e);
    }
  });

  r.post('/claude-login/cancel', (_req, res) => {
    if (['starting', 'waiting', 'checking'].includes(auth.state)) stopAuth('cancelled');
    res.json(authView());
  });

  // 예전 방식: 컴퓨터 화면에 로그인 창(PowerShell / 터미널)을 띄운다 — 앱 안 로그인이 안 될 때 쓰는 다른 방법
  r.post('/claude-login-window', async (req, res) => {
    if (Date.now() - lastWindowAt < 15_000) return void res.status(429).json({ error: `방금 창을 띄웠어요. ${machine} 화면을 확인하세요` });
    try {
      await openLoginWindow();
      lastWindowAt = Date.now();
      loginCache = null;
      audit('setup_claude_login', { ip: req.ip });
      res.json({ ok: true, message: isMac ? '맥에 Claude 로그인 창(터미널)을 띄웠어요. 맥 앞에서 브라우저로 로그인하세요.' : 'PC에 Claude 로그인 창을 띄웠어요. PC 앞에서 브라우저로 로그인하세요.' });
    } catch (e) {
      fail(res, e);
    }
  });

  return r;
}
