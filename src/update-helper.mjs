// 자동 업데이트 도우미 (update.ts 가 data/update/helper.mjs 로 복사해 서버와 따로 띄운다).
// 설치 파일을 바꾸는 동안에도 살아 있어야 하므로 설치 폴더의 파일을 하나도 쓰지 않는다 (Node 기본 모듈만).
//   node helper.mjs <plan.json>
// 순서: 서버 멈추기 → 백업(data·share·node_modules 빼고) → 새 파일 복사 → 다시 켜기 → 새 버전이 뜨는지 확인
//       → 안 뜨면 백업으로 되돌리고 다시 켜기. 결과는 plan.stateFile 에 남긴다 (화면이 다음에 열릴 때 알려 준다).
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(msg) {
  try {
    fs.appendFileSync(plan.log, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}
function state(v) {
  fs.writeFileSync(plan.stateFile, JSON.stringify({ id: plan.id, from: plan.from, to: plan.to, at: Date.now(), ...v }, null, 2));
}

/* ---------- 파일 ---------- */

// Windows 는 백신·탐색기가 파일을 잠깐 잡고 있을 수 있다 → 몇 번 다시 해 본다
async function retry(fn, what) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (i >= 20 || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE'].includes(e.code)) throw new Error(`${what}: ${e.code || e.message}`);
      await sleep(250 + i * 100);
    }
  }
}

// dir 아래 파일 목록 (상대 경로, '/' 구분)
function listFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) listFiles(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

// 설치 폴더 맨 위 항목 중 우리가 다루는 것 (data·share·node_modules 등은 손대지 않는다)
const topEntries = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => !plan.keep.includes(n)) : []);

async function copyTree(from, to, entries) {
  for (const top of entries) {
    const src = path.join(from, top);
    const st = fs.statSync(src);
    const files = st.isDirectory() ? listFiles(src).map((f) => top + '/' + f) : [top];
    for (const rel of files) {
      const a = path.join(from, rel);
      const b = path.join(to, rel);
      fs.mkdirSync(path.dirname(b), { recursive: true });
      await retry(() => fs.copyFileSync(a, b), '파일을 바꾸지 못했어요 ' + rel);
      if (!isWin) fs.chmodSync(b, fs.statSync(a).mode & 0o777);
    }
  }
}

// target 의 폴더(entries) 안에서 ref 에 없는 파일을 지운다 (새 버전에서 빠진 파일)
async function pruneTree(target, ref, entries) {
  for (const top of entries) {
    const t = path.join(target, top);
    if (!fs.existsSync(t)) continue;
    const r = path.join(ref, top);
    if (!fs.existsSync(r)) {
      await retry(() => fs.rmSync(t, { recursive: true, force: true }), '지우지 못했어요 ' + top);
      continue;
    }
    if (!fs.statSync(t).isDirectory()) continue;
    for (const rel of listFiles(t)) if (!fs.existsSync(path.join(r, rel))) await retry(() => fs.rmSync(path.join(t, rel), { force: true }), '지우지 못했어요 ' + rel);
  }
}

async function move(a, b) {
  fs.rmSync(b, { recursive: true, force: true });
  try {
    await retry(() => fs.renameSync(a, b), '폴더를 옮기지 못했어요');
  } catch (e) {
    // 다른 드라이브면 복사
    fs.cpSync(a, b, { recursive: true });
    fs.rmSync(a, { recursive: true, force: true });
  }
}

// 설치 프로그램과 같은 방식의 package-lock.json 해시 (install.ps1: 대문자, install.sh: 소문자)
function writeStamp() {
  try {
    const nm = path.join(plan.root, 'node_modules');
    if (!fs.existsSync(nm)) return;
    const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(plan.root, 'package-lock.json'))).digest('hex');
    fs.writeFileSync(path.join(nm, '.workdeck-lock'), (isWin ? h.toUpperCase() : h) + (isWin ? '\r\n' : '\n'));
  } catch {}
}

/* ---------- 서버 ---------- */

function portOpen() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: plan.port });
    s.setTimeout(1500);
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
    s.once('timeout', () => (s.destroy(), resolve(false)));
  });
}

async function versionNow() {
  try {
    const r = await fetch(`http://127.0.0.1:${plan.port}/api/version`, { signal: AbortSignal.timeout(3000) });
    return (await r.json()).version;
  } catch {
    return null;
  }
}

const ps = (script) => {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 60_000 }).toString();
  } catch (e) {
    log('powershell 실패: ' + (e.stderr?.toString() || e.message));
    return '';
  }
};
const q = (s) => String(s).replace(/'/g, "''");

// 이 포트에서 듣고 있는 node 를 끈다 (감시 루프가 다시 띄운 것까지)
function killPortNode() {
  if (isWin) {
    ps(`foreach ($c in @(Get-NetTCPConnection -LocalPort ${Number(plan.port)} -State Listen -ErrorAction SilentlyContinue)) {
  if ($c -and (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName -eq 'node') { Stop-Process -Id $c.OwningProcess -Force }
}`);
  } else {
    try {
      const pids = execFileSync('lsof', ['-ti', `tcp:${plan.port}`, '-sTCP:LISTEN']).toString().split(/\s+/).filter(Boolean);
      for (const p of pids) {
        const comm = execFileSync('ps', ['-o', 'comm=', '-p', p]).toString().trim();
        if (/node$/.test(comm)) process.kill(Number(p), 'SIGTERM');
      }
    } catch {}
  }
}

let spawned = null; // 'node' 방식에서 도우미가 띄운 서버

async function stopServer() {
  log('서버 멈추기 (' + plan.mode + ')');
  if (plan.mode === 'task') {
    // 작업을 멈추면 바깥 conhost 만 끝난다 → start.ps1 -Service 감시 루프와 node 도 끈다 (install.ps1 의 Stop-Running 과 같음)
    const script = path.join(plan.root, 'start.ps1');
    ps(`Stop-ScheduledTask -TaskName '${q(plan.taskName)}' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${q(script)}') -and $_.CommandLine -like '*-Service*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  } else if (plan.mode === 'launchd') {
    // launchd 는 KeepAlive 로 바로 다시 띄우므로 멈추지 않고 파일을 바꾼 뒤 kickstart -k 로 한 번에 다시 켠다
    return;
  }
  // 처음 서버는 한 번만 끈다 (나중에 같은 번호를 다른 프로그램이 받을 수 있다)
  for (const pid of [plan.pid, spawned?.exitCode == null ? spawned?.pid : 0]) {
    if (!pid) continue;
    try {
      process.kill(pid, isWin ? undefined : 'SIGTERM');
    } catch {}
  }
  plan.pid = 0;
  for (let i = 0; i < 40 && (await portOpen()); i++) {
    if (i === 10) killPortNode();
    await sleep(500);
  }
  if (await portOpen()) killPortNode();
  await sleep(500);
}

function startServer() {
  log('서버 켜기 (' + plan.mode + ')');
  const dataLog = (n) => path.join(plan.dataDir, n);
  if (plan.mode === 'task') {
    ps(`Start-ScheduledTask -TaskName '${q(plan.taskName)}'`);
  } else if (plan.mode === 'launchd') {
    const uid = execFileSync('id', ['-u']).toString().trim();
    try {
      execFileSync('launchctl', ['kickstart', '-k', `gui/${uid}/${plan.label}`], { timeout: 30_000 });
    } catch (e) {
      log('kickstart 실패: ' + e.message);
    }
  } else if (plan.mode === 'node') {
    const out = fs.openSync(dataLog('server.log'), 'a');
    const err = fs.openSync(dataLog('server.err.log'), 'a');
    spawned = spawn(plan.node, ['src/server.ts'], { cwd: plan.root, env: plan.env, detached: true, stdio: ['ignore', out, err], windowsHide: true });
    spawned.unref();
  } else if (isWin) {
    // 실행.bat 처럼 창에서 돌던 경우: start.ps1 을 작은 창으로 다시 띄운다
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Start-Process powershell.exe -WindowStyle Minimized -WorkingDirectory '${q(plan.root)}' -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${q(path.join(plan.root, 'start.ps1'))}','-Port','${Number(plan.port)}'`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else {
    const out = fs.openSync(dataLog('server.log'), 'a');
    spawn('/bin/bash', [path.join(plan.root, 'start.sh')], { cwd: plan.root, detached: true, stdio: ['ignore', out, out], env: { ...process.env, WD_PORT: String(plan.port) } }).unref();
  }
}

// 'ok' · 'exited'(테스트 방식: 띄운 서버가 바로 죽음) · 'timeout'
async function waitVersion(v, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await versionNow()) === v) return 'ok';
    if (spawned && spawned.exitCode != null) return 'exited';
    await sleep(1000);
  }
  return 'timeout';
}

// 새 서버가 왜 안 떴는지: 서버 오류 기록(이번에 붙은 부분)에서 오류 줄. start.ps1 은 다시 띄울 때마다 새로 쓰므로 짧아졌으면 처음부터.
function lastErrorSince(offset) {
  try {
    const buf = fs.readFileSync(path.join(plan.dataDir, 'server.err.log'));
    const lines = buf
      .subarray(offset <= buf.length ? offset : 0)
      .toString('utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const err = lines.filter((l) => !l.startsWith('at ') && /(error|exception|cannot|not found|EADDRINUSE)/i.test(l) && !/^Node\.js v/.test(l));
    return (err.length ? err.slice(-2) : lines.slice(-2)).join(' / ').slice(0, 400);
  } catch {
    return '';
  }
}

/* ---------- 순서 ---------- */

async function main() {
  log(`업데이트 시작 v${plan.from} → v${plan.to}`);
  await sleep(1500); // 서버가 화면에 "다시 켜는 중" 응답을 보낼 시간
  const newTop = topEntries(plan.staging).filter((n) => n !== 'node_modules');
  let installed = false;
  let swapped = false;
  let errBefore = 0;
  try {
    errBefore = fs.statSync(path.join(plan.dataDir, 'server.err.log')).size;
  } catch {}
  try {
    await stopServer();
    // 백업 (지난 백업은 지운다)
    fs.rmSync(plan.backup, { recursive: true, force: true });
    fs.mkdirSync(plan.backup, { recursive: true });
    const oldTop = topEntries(plan.root);
    await copyTree(plan.root, plan.backup, oldTop);
    fs.writeFileSync(path.join(plan.backup, '.workdeck-backup.json'), JSON.stringify({ version: plan.from, top: oldTop, at: Date.now() }));
    log('백업 완료 ' + oldTop.length + '개 항목');
    // 바꿔 끼우기
    installed = true;
    await copyTree(plan.staging, plan.root, newTop);
    await pruneTree(plan.root, plan.staging, newTop);
    if (plan.newModules) {
      const nm = path.join(plan.root, 'node_modules');
      if (fs.existsSync(nm)) await move(nm, path.join(plan.backup, 'node_modules'));
      swapped = true;
      await move(path.join(plan.staging, 'node_modules'), nm);
    }
    writeStamp();
    if (isMac) {
      for (const f of fs.readdirSync(plan.root)) if (/\.(sh|command)$/.test(f)) fs.chmodSync(path.join(plan.root, f), 0o755);
    }
    log('새 파일 복사 완료');
    startServer();
    const r = await waitVersion(plan.to, plan.timeoutMs);
    if (r === 'ok') {
      log('새 버전 확인 v' + plan.to);
      state({ phase: 'ok' });
      fs.rmSync(plan.staging, { recursive: true, force: true });
      // 예전 node_modules 는 되돌릴 때만 쓴다 — 새 버전이 떴으니 자리(수백 MB)를 비운다
      fs.rmSync(path.join(plan.backup, 'node_modules'), { recursive: true, force: true });
      return;
    }
    throw new Error(r === 'exited' ? '새 버전이 켜지자마자 꺼졌어요' : '새 버전이 ' + Math.round(plan.timeoutMs / 1000) + '초 안에 켜지지 않았어요');
  } catch (e) {
    let why = e.message;
    const tail = lastErrorSince(errBefore);
    if (tail) why += ' — ' + tail;
    log('실패: ' + why);
    if (!installed) {
      // 아직 아무것도 바꾸지 않았다 → 그대로 다시 켠다
      startServer();
      const back = (await waitVersion(plan.from, plan.timeoutMs)) === 'ok';
      state({ phase: 'failed', error: why + (back ? '' : ' (다시 켜지 못했어요)') });
      return;
    }
    await rollback(why, newTop, swapped);
  }
}

async function rollback(why, newTop, swapped) {
  log('되돌리기 시작');
  try {
    await stopServer();
    if (plan.mode === 'launchd') await sleep(500);
    const meta = JSON.parse(fs.readFileSync(path.join(plan.backup, '.workdeck-backup.json'), 'utf8'));
    // 새 버전에만 있던 맨 위 항목은 지우고, 백업을 다시 복사하고, 백업에 없던 파일은 지운다
    for (const top of newTop) if (!meta.top.includes(top)) await retry(() => fs.rmSync(path.join(plan.root, top), { recursive: true, force: true }), '지우지 못했어요 ' + top);
    await copyTree(plan.backup, plan.root, meta.top);
    await pruneTree(plan.root, plan.backup, meta.top);
    if (swapped && fs.existsSync(path.join(plan.backup, 'node_modules'))) {
      await move(path.join(plan.root, 'node_modules'), path.join(path.dirname(plan.backup), 'node_modules-failed'));
      await move(path.join(plan.backup, 'node_modules'), path.join(plan.root, 'node_modules'));
      fs.rmSync(path.join(path.dirname(plan.backup), 'node_modules-failed'), { recursive: true, force: true });
    }
    writeStamp();
    log('되돌리기 파일 복사 완료');
    startServer();
    const ok = (await waitVersion(plan.from, plan.timeoutMs)) === 'ok';
    state({ phase: ok ? 'rolled-back' : 'failed', error: why + (ok ? '' : ' (이전 버전도 켜지 않았어요)') });
    log(ok ? '이전 버전으로 되돌림' : '이전 버전도 켜지 않음');
  } catch (e) {
    log('되돌리기 실패: ' + e.message);
    state({ phase: 'failed', error: why + ' / 되돌리기 실패: ' + e.message });
    try {
      startServer();
    } catch {}
  } finally {
    fs.rmSync(plan.staging, { recursive: true, force: true });
  }
}

main().catch((e) => {
  log('도우미 오류: ' + e.stack);
  try {
    state({ phase: 'failed', error: e.message });
  } catch {}
});
