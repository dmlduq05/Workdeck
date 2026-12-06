// 자동 업데이트: GitHub 릴리스(config.releaseRepo)의 최신 버전을 확인하고, 사용자가 누르면 받아서 바꿔 끼운 뒤 다시 켠다.
//
//   확인  GET https://api.github.com/repos/<repo>/releases/latest (로그인 없이, 1시간 저장 + ETag). 초안·미리보기는 무시.
//   받기  릴리스 파일 Workdeck-vX.Y.Z.zip — github.com/<repo>/releases/download/ 주소만, 크기 확인, 본문에 sha256 이 있으면 확인.
//   준비  data/update/staging 에 풀고(package.json 이름·버전 확인), package-lock.json 의 의존성이 바뀌었으면 거기서 npm ci.
//         여기까지는 지금 서버가 그대로 돈다. 실패하면 아무것도 바뀌지 않는다.
//   교체  도우미(src/update-helper.mjs 를 data/update 로 복사해 따로 띄움)가 서버를 멈추고 → 지금 설치를 data/update/backup 에
//         백업(data·share·node_modules 빼고) → 새 파일 복사(data·share 는 그대로) → 다시 켜고 → 90초 안에 새 버전이
//         /api/version 에 안 나오면 백업으로 되돌리고 다시 켠다. 결과는 data/update/state.json.
// 다시 켜는 방법: Windows 작업 스케줄러 "Workdeck" 다시 시작 · macOS launchctl kickstart -k · 그 밖엔 start 스크립트를 다시 실행.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import express from 'express';
import type { Router } from 'express';
import { config, isWin, isMac } from './config.ts';
import { audit } from './audit.ts';
import { busyRunCount } from './claude.ts';
import { extractZip } from './unzip.ts';

const dir = path.join(config.dataDir, 'update');
const stateFile = path.join(dir, 'state.json');
const checkFile = path.join(dir, 'check.json');
const CHECK_TTL = 60 * 60 * 1000; // GitHub 에 1시간에 한 번만 묻는다 (로그인 없는 API 는 시간당 60번)
const FORCE_GAP = 30 * 1000; // [지금 확인] 도 30초에 한 번
const MAX_ZIP = 200 * 1024 * 1024;
const WAIT_IDLE_MAX = 60 * 60 * 1000;

// 테스트 전용 환경 변수 (docs/update.md)
const FEED = process.env.WD_UPDATE_FEED || `https://api.github.com/repos/${config.releaseRepo}/releases/latest`;
const FEED_OVERRIDE = !!process.env.WD_UPDATE_FEED;
const ALLOW_DEV = process.env.WD_UPDATE_ALLOW_DEV === '1';
const FAKE_BUSY_UNTIL = Date.now() + Number(process.env.WD_UPDATE_FAKE_BUSY_MS || 0);

export type Release = {
  version: string;
  name: string;
  notes: string;
  publishedAt: string;
  url: string;
  asset: { name: string; url: string; size: number } | null;
  sha256: string | null;
};
type Check = { checkedAt: number; etag?: string; release: Release | null; error?: string; retryAt?: number };
type Job = { id: string; from: string; to: string; phase: 'waiting' | 'downloading' | 'checking' | 'preparing' | 'restarting' | 'error'; pct?: number; busy?: number; error?: string; at: number };

/* ---------- 버전 ---------- */

// 'v1.2.3' → [1,2,3]. 숫자 셋이 아니면 null.
export function parseVer(v: string) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function newer(a: string, b: string) {
  const x = parseVer(a);
  const y = parseVer(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// 릴리스 본문의 "sha256: <64자리>" 줄 (릴리스 도구 tools/release.mjs 가 쓴다). 화면에 보일 글에서는 뺀다.
const SHA_LINE = /^[ \t>*-]*sha-?256[ \t]*[:=][ \t]*`?([0-9a-f]{64})`?[ \t]*$/im;
export function parseRelease(j: any): Release | null {
  if (!j || j.draft || j.prerelease) return null;
  const version = String(j.tag_name ?? '').replace(/^v/, '');
  if (!parseVer(version)) return null;
  const body = String(j.body ?? '');
  const want = `Workdeck-v${version}.zip`;
  const a = (Array.isArray(j.assets) ? j.assets : []).find((x: any) => x?.name === want);
  return {
    version,
    name: String(j.name || 'v' + version),
    notes: body.replace(SHA_LINE, '').trim().replace(/\n+(-{3,}|\*{3,})$/, '').replace(/\n{3,}/g, '\n\n').trim(), // 끝의 "---" 구분선도 뺀다
    publishedAt: String(j.published_at ?? ''),
    url: String(j.html_url ?? ''),
    asset: a ? { name: a.name, url: String(a.browser_download_url), size: Number(a.size) || 0 } : null,
    sha256: SHA_LINE.exec(body)?.[1]?.toLowerCase() ?? null,
  };
}

/* ---------- 확인 ---------- */

const readJson = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2));
};

let check: Check = readJson<Check>(checkFile, { checkedAt: 0, release: null });
let checking: Promise<Check> | null = null;

async function fetchLatest(): Promise<Check> {
  const now = Date.now();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Workdeck-updater',
  };
  if (check.etag) headers['If-None-Match'] = check.etag;
  try {
    const res = await fetch(FEED, { headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 304) return { ...check, checkedAt: now, error: undefined, retryAt: undefined };
    if (res.status === 404) return { checkedAt: now, release: null }; // 아직 릴리스가 없다
    if (res.status === 403 || res.status === 429) {
      // 시간당 횟수 제한 — 조용히 넘어가고 풀리는 시각 뒤에 다시
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      return { ...check, error: 'rate-limit', retryAt: reset > now ? reset : now + CHECK_TTL };
    }
    if (!res.ok) return { ...check, error: 'http ' + res.status, retryAt: now + 10 * 60 * 1000 };
    const release = parseRelease(await res.json());
    return { checkedAt: now, etag: res.headers.get('etag') ?? undefined, release };
  } catch {
    return { ...check, error: 'offline', retryAt: now + 5 * 60 * 1000 }; // 인터넷이 없으면 5분 뒤 다시
  }
}

let attemptAt = 0;
export async function checkLatest(force = false) {
  const now = Date.now();
  const waiting = !!check.retryAt && now < check.retryAt;
  const need = force
    ? now - attemptAt > FORCE_GAP && !(check.error === 'rate-limit' && waiting) // [지금 확인]: 30초에 한 번, 횟수 제한 중엔 안 함
    : now - check.checkedAt > CHECK_TTL && !waiting;
  if (!checking && need) {
    attemptAt = now;
    checking = fetchLatest()
      .then((c) => {
        check = c;
        writeJson(checkFile, c);
        return c;
      })
      .finally(() => (checking = null));
  }
  if (checking) await checking;
  return check;
}

/* ---------- 이 설치에서 업데이트할 수 있나 ---------- */

// 개발용 git 폴더에서 바꿔 끼우면 작업 중인 코드를 덮어쓴다 → 하지 않는다 (WD_UPDATE_ALLOW_DEV=1 이면 허용)
export function blockedReason() {
  if (!ALLOW_DEV && fs.existsSync(path.join(config.root, '.git'))) return '개발용 폴더(git)에서 실행 중이라 자동 업데이트를 하지 않아요. git pull 로 받아 주세요.';
  try {
    fs.accessSync(config.root, fs.constants.W_OK);
  } catch {
    return `설치 폴더에 쓸 수 없어요 (${config.root}).`;
  }
  return '';
}

/* ---------- 업데이트 작업 ---------- */

let job: Job | null = null;
let cancelled = false;

const busyNow = () => busyRunCount() + (Date.now() < FAKE_BUSY_UNTIL ? 1 : 0);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(msg: string) {
  if (job) Object.assign(job, { phase: 'error', error: msg, at: Date.now() });
  audit('update_failed', { to: job?.to, error: msg });
}

// 이 저장소의 릴리스 파일 주소만 받는다 (테스트용 WD_UPDATE_FEED 를 쓰면 그 서버도)
function allowedStart(u: URL) {
  if (FEED_OVERRIDE && u.origin === new URL(FEED).origin) return true;
  return u.protocol === 'https:' && u.hostname === 'github.com' && u.pathname.startsWith(`/${config.releaseRepo}/releases/download/`);
}
function allowedRedirect(u: URL) {
  if (FEED_OVERRIDE && u.origin === new URL(FEED).origin) return true;
  return u.protocol === 'https:' && (u.hostname === 'github.com' || u.hostname.endsWith('.githubusercontent.com'));
}

async function download(asset: NonNullable<Release['asset']>, to: string) {
  let url = new URL(asset.url);
  if (!allowedStart(url)) throw new Error('릴리스 파일 주소가 이상해요');
  if (!asset.size || asset.size > MAX_ZIP) throw new Error('릴리스 파일 크기가 이상해요');
  let res: Response | null = null;
  for (let hop = 0; hop < 6; hop++) {
    res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': 'Workdeck-updater', Accept: 'application/octet-stream' }, signal: AbortSignal.timeout(15 * 60 * 1000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url);
      if (!allowedRedirect(url)) throw new Error('릴리스 파일이 낯선 주소로 넘어가요');
      continue;
    }
    break;
  }
  if (!res || !res.ok || !res.body) throw new Error(`릴리스 파일을 받지 못했어요 (${res?.status ?? '연결 실패'})`);
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(to);
  let got = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (cancelled) throw new Error('취소했어요');
      got += chunk.length;
      if (got > asset.size) throw new Error('릴리스 파일 크기가 맞지 않아요');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      if (job) job.pct = Math.floor((got / asset.size) * 100);
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  if (got !== asset.size) throw new Error('릴리스 파일을 끝까지 받지 못했어요');
  return hash.digest('hex');
}

// 의존성 비교용: package-lock.json 에서 앱 자신의 version 은 빼고 본다 (버전만 올린 릴리스는 npm ci 를 하지 않게)
export function depsKey(lockFile: string) {
  try {
    const j = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    delete j.version;
    if (j.packages?.['']) delete j.packages[''].version;
    return crypto.createHash('sha256').update(JSON.stringify(j)).digest('hex');
  } catch {
    return '';
  }
}

// npm: node 옆의 npm-cli.js 를 node 로 바로 부른다 (Windows 의 npm.cmd 는 셸이 필요해서). 없으면 PATH 의 npm.
function npmCommand(): [string, string[]] {
  const bin = path.dirname(process.execPath);
  for (const c of [path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]) {
    if (fs.existsSync(c)) return [process.execPath, [c]];
  }
  return [isWin ? 'npm.cmd' : 'npm', []];
}

function npmCi(cwd: string) {
  const [cmd, pre] = npmCommand();
  return new Promise<void>((resolve, reject) => {
    const p = spawn(cmd, [...pre, 'ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd, stdio: ['ignore', 'ignore', 'pipe'], shell: pre.length === 0 && isWin, windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => p.kill(), 15 * 60 * 1000);
    p.on('error', (e) => reject(e));
    p.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve();
      else reject(new Error('패키지를 받지 못했어요. 인터넷 연결을 확인해 주세요. ' + err.trim().split('\n').slice(-2).join(' ')));
    });
  });
}

// 이 서버가 어떻게 떠 있는지 → 도우미가 어떻게 다시 켤지
function restartMode() {
  const forced = process.env.WD_UPDATE_RESTART;
  if (forced === 'node') return 'node'; // 테스트: 도우미가 node src/server.ts 를 직접 띄운다
  if (isWin && process.env.WD_SERVICE === 'task') return 'task';
  if (isMac && process.env.WD_SERVICE === 'launchd') return 'launchd';
  return 'script';
}

// 접속 주소가 아직 고정되지 않았으면 서비스 시작 스크립트가 Tailscale 을 2분까지 기다린다 → 그만큼 더 기다린다
function slowStart() {
  const m = restartMode();
  if (m !== 'task' && m !== 'launchd') return false;
  try {
    return !fs.readFileSync(path.join(config.dataDir, 'origin.txt'), 'utf8').trim().startsWith('https://');
  } catch {
    return true;
  }
}

// 도우미를 이 서버와 상관없는 프로세스로 띄운다. Windows 는 WMI 로 만들어 작업 스케줄러가 서버를 멈춰도 같이 꺼지지 않게 한다.
function launchHelper(helper: string, plan: string) {
  if (isWin) {
    const q = (s: string) => s.replace(/'/g, "''");
    const cmdLine = `"${process.execPath}" "${helper}" "${plan}"`;
    const ps = `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${q(cmdLine)}'; CurrentDirectory='${q(dir)}'; ProcessStartupInformation=$si}
exit [int]$r.ReturnValue`;
    return new Promise<void>((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, timeout: 30_000 }, (e) => {
        if (!e) return resolve();
        // WMI 가 막혀 있으면 그냥 떼어서 띄운다
        spawn(process.execPath, [helper, plan], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true }).unref();
        resolve();
      });
    });
  }
  spawn(process.execPath, [helper, plan], { cwd: dir, detached: true, stdio: 'ignore' }).unref(); // 새 세션(setsid) — launchd 가 서버를 끌 때 같이 꺼지지 않는다
  return Promise.resolve();
}

// 테스트에서 도우미가 서버를 다시 띄울 때 넘겨줄 환경 (WD_* 와 꼭 필요한 것만 — 비밀 값은 파일에 쓰지 않는다)
function respawnEnv() {
  const keep = /^(WD_|PATH$|Path$|SystemRoot$|SYSTEMROOT$|USERPROFILE$|HOME$|APPDATA$|LOCALAPPDATA$|TEMP$|TMP$|CLAUDE_CONFIG_DIR$|USER$|LOGNAME$)/;
  return Object.fromEntries(Object.entries(process.env).filter(([k, v]) => keep.test(k) && v != null));
}

async function runJob(rel: Release, whenIdle: boolean) {
  const j = job!;
  const zip = path.join(dir, path.basename(rel.asset!.name));
  try {
    // Claude 가 일하는 중이면 끝날 때까지 기다린다 (서버가 다시 켜지면 진행 중이던 대답이 끊긴다)
    const waitIdle = async () => {
      const t0 = Date.now();
      while (busyNow() > 0) {
        if (cancelled) throw new Error('취소했어요');
        if (Date.now() - t0 > WAIT_IDLE_MAX) throw new Error('Claude 가 한 시간 넘게 일하고 있어서 업데이트를 미뤘어요');
        Object.assign(j, { phase: 'waiting', busy: busyNow() });
        await sleep(2000);
      }
    };
    if (whenIdle) await waitIdle();

    fs.rmSync(path.join(dir, 'staging'), { recursive: true, force: true });
    fs.rmSync(zip, { force: true });
    fs.mkdirSync(dir, { recursive: true });
    Object.assign(j, { phase: 'downloading', pct: 0 });
    const sha = await download(rel.asset!, zip);
    if (rel.sha256 && sha !== rel.sha256) throw new Error('받은 파일의 지문(sha256)이 릴리스와 달라요. 다시 시도해 주세요');

    Object.assign(j, { phase: 'checking', pct: 100 });
    const staging = path.join(dir, 'staging');
    extractZip(fs.readFileSync(zip), staging);
    fs.rmSync(zip, { force: true });
    const pkg = readJson<{ name?: string; version?: string; engines?: { node?: string } }>(path.join(staging, 'package.json'), {});
    if (pkg.name !== 'workdeck' || pkg.version !== rel.version || !fs.existsSync(path.join(staging, 'src', 'server.ts'))) {
      throw new Error('릴리스 파일 안의 내용이 이상해요 (이름·버전이 맞지 않음)');
    }
    // engines.node 가 ">=22.18" 처럼 올라갔는데 이 컴퓨터의 Node 가 낮으면 새 버전이 뜨지 않는다
    const need = /(\d+)\.(\d+)/.exec(pkg.engines?.node ?? '');
    const [na, nb] = process.versions.node.split('.').map(Number);
    if (need && (na < Number(need[1]) || (na === Number(need[1]) && nb < Number(need[2])))) {
      throw new Error(`새 버전은 Node ${need[1]}.${need[2]} 이상이 필요해요 (지금 ${process.versions.node}). 설치 프로그램을 다시 실행해 Node 를 올려 주세요`);
    }
    if (isMac) {
      // 실행 권한과 "인터넷에서 받은 파일" 표시(격리)를 정리한다
      for (const f of fs.readdirSync(staging)) if (/\.(sh|command)$/.test(f)) fs.chmodSync(path.join(staging, f), 0o755);
      await new Promise((r) => execFile('xattr', ['-dr', 'com.apple.quarantine', staging], () => r(null)));
    }

    // 의존성이 바뀌었으면 지금 서버를 멈추지 않은 채로 staging 에서 미리 받는다
    const modsMissing = !fs.existsSync(path.join(config.root, 'node_modules', 'express'));
    const needDeps = modsMissing || depsKey(path.join(staging, 'package-lock.json')) !== depsKey(path.join(config.root, 'package-lock.json'));
    if (needDeps) {
      Object.assign(j, { phase: 'preparing' });
      await npmCi(staging);
    }
    if (cancelled) throw new Error('취소했어요');
    await waitIdle(); // 받는 사이에 Claude 가 다시 일을 시작했을 수 있다

    const helper = path.join(dir, 'helper.mjs');
    fs.copyFileSync(path.join(config.root, 'src', 'update-helper.mjs'), helper);
    const plan = {
      id: j.id,
      from: j.from,
      to: j.to,
      root: config.root,
      staging,
      backup: path.join(dir, 'backup'),
      newModules: needDeps,
      keep: ['data', 'share', 'node_modules', '.git', 'dist', path.basename(config.dataDir), path.basename(config.shareDir)].filter((x, i, a) => a.indexOf(x) === i),
      port: config.port,
      pid: process.pid,
      mode: restartMode(),
      taskName: process.env.WD_TASK_NAME || 'Workdeck',
      label: 'com.workdeck.server',
      node: process.execPath,
      env: restartMode() === 'node' ? respawnEnv() : undefined,
      dataDir: config.dataDir,
      timeoutMs: (Number(process.env.WD_UPDATE_TIMEOUT_MS) || 90_000) + (slowStart() ? 120_000 : 0),
      stateFile,
      log: path.join(dir, 'helper.log'),
    };
    const planFile = path.join(dir, 'plan.json');
    writeJson(planFile, plan);
    writeJson(stateFile, { id: j.id, phase: 'restarting', from: j.from, to: j.to, at: Date.now() });
    Object.assign(j, { phase: 'restarting' });
    audit('update_apply', { from: j.from, to: j.to, mode: plan.mode, deps: needDeps });
    await launchHelper(helper, planFile);
    // 도우미가 이 서버를 끈다. 2분이 지나도 살아 있으면 도우미가 못 뜬 것
    setTimeout(() => job?.phase === 'restarting' && fail('업데이트 도우미가 시작되지 않았어요'), 120_000).unref();
  } catch (e) {
    const msg = (e as Error).message;
    fs.rmSync(path.join(dir, 'staging'), { recursive: true, force: true });
    fs.rmSync(zip, { force: true });
    fail(cancelled ? '취소했어요' : msg);
  }
}

// 지난 업데이트 결과 (도우미가 state.json 에 남긴다). 'restarting' 인 채로 10분이 지났으면 중간에 멈춘 것.
function lastResult() {
  const s = readJson<any>(stateFile, null);
  if (!s) return null;
  if (s.phase === 'restarting') {
    if (config.version === s.to) return { ...s, phase: 'ok' }; // 도우미가 아직 적기 전
    if (Date.now() - s.at > 10 * 60 * 1000) return { ...s, phase: 'failed', error: '업데이트가 중간에 멈췄어요' };
  }
  return s;
}

function view(c: Check) {
  const rel = c.release;
  const available = !!rel && newer(rel.version, config.version);
  return {
    current: config.version,
    available,
    latest: rel ? { version: rel.version, name: rel.name, notes: rel.notes, publishedAt: rel.publishedAt, url: rel.url, size: rel.asset?.size ?? 0, hasAsset: !!rel.asset } : null,
    checkedAt: c.checkedAt,
    error: c.error ?? '',
    blocked: blockedReason(),
    job,
    last: lastResult(),
  };
}

export function updateRouter(): Router {
  const r = express.Router();

  // 상태 + (오래됐으면) 최신 버전 확인. ?force=1 은 [지금 확인].
  r.get('/', async (req, res) => {
    res.json(view(await checkLatest(req.query.force === '1')));
  });

  // 진행 상황만 (팝업이 1초마다 본다 — GitHub 에 묻지 않는다)
  r.get('/job', (_req, res) => res.json({ current: config.version, job, last: lastResult() }));

  // { version, whenIdle } — Claude 가 일하는 중이면 409 { busy }. whenIdle 이면 끝날 때까지 기다렸다가 한다.
  r.post('/apply', async (req, res) => {
    const blocked = blockedReason();
    if (blocked) return res.status(400).json({ error: blocked });
    if (job && job.phase !== 'error') return res.json({ job });
    const c = await checkLatest();
    const rel = c.release;
    const want = String(req.body?.version ?? '');
    if (!rel || rel.version !== want || !newer(rel.version, config.version)) return res.status(400).json({ error: '업데이트할 새 버전이 없어요' });
    if (!rel.asset) return res.status(400).json({ error: '릴리스 파일이 없어요' });
    const whenIdle = !!req.body?.whenIdle;
    const busy = busyNow();
    if (busy && !whenIdle) return res.status(409).json({ error: 'busy', busy });
    cancelled = false;
    job = { id: crypto.randomUUID(), from: config.version, to: rel.version, phase: busy ? 'waiting' : 'downloading', pct: 0, busy, at: Date.now() };
    runJob(rel, whenIdle);
    res.json({ job });
  });

  // 기다리는 중·받는 중이면 멈춘다 (바꿔 끼우기 시작한 뒤엔 멈출 수 없다)
  r.post('/cancel', (_req, res) => {
    if (job && ['waiting', 'downloading', 'checking', 'preparing'].includes(job.phase)) {
      cancelled = true;
      if (job.phase === 'waiting') job = null;
    } else if (job?.phase === 'error') job = null;
    res.json({ job });
  });

  return r;
}
