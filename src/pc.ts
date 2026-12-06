// 이 컴퓨터의 상태 (Windows · macOS): CPU·메모리·디스크·그래픽카드(NVIDIA, Windows)·배터리·가동 시간,
// 전원(잠금·화면 끄기·잠자기·재시작·종료), 잠자기 막기, 폴더 고르기용 목록.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import express from 'express';
import type { Router } from 'express';
import { config, isMac, isWin } from './config.ts';
import { audit } from './audit.ts';

type RunResult = { stdout: string; stderr: string; code: number };

export function run(cmd: string, args: string[], timeout = 8000): Promise<RunResult> {
  return new Promise((resolve) =>
    execFile(cmd, args, { timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ stdout: stdout ?? '', stderr: err && !stderr ? String(err.message) : (stderr ?? ''), code: err ? (typeof err.code === 'number' ? err.code : 1) : 0 }),
    ),
  );
}
const out = async (cmd: string, args: string[]) => {
  const r = await run(cmd, args);
  return r.code === 0 ? r.stdout.trim() : '';
};

/* ---------- Windows: PowerShell ---------- */

// 출력은 UTF-8로 고정하고, 입력은 -EncodedCommand(UTF-16)로 넘겨야 한글이 양쪽 다 깨지지 않는다.
const psArgs = (script: string) => {
  const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";' + script;
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')];
};
export const powershell = (script: string, timeout = 30_000) => run('powershell.exe', psArgs(script), timeout);

async function psJson<T>(script: string): Promise<T> {
  const r = await powershell(script);
  if (r.code !== 0) throw new Error(r.stderr || 'powershell failed');
  return JSON.parse(r.stdout || 'null') as T;
}

/* ---------- 공통 ---------- */

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

async function cpuUsage() {
  const a = cpuTimes();
  await new Promise((r) => setTimeout(r, 500));
  const b = cpuTimes();
  const total = b.total - a.total;
  return total > 0 ? Math.round((1 - (b.idle - a.idle) / total) * 100) : 0;
}

type Ident = { hostname: string; os: string; model: string };
type Disk = { DeviceID: string; Size: number; FreeSpace: number };
type Battery = { percent: number; state: string; ac: boolean; remainingMin: number | null } | null;

/* ---------- 이름·OS (바뀌지 않으니 한 번만 읽는다) ---------- */

let ident: Promise<Ident> | null = null;
function identity() {
  ident ??= isMac ? macIdentity() : isWin ? winIdentity() : Promise.resolve({ hostname: os.hostname(), os: `${os.type()} ${os.release()}`, model: '' });
  return ident;
}

function winIdentity(): Promise<Ident> {
  return psJson<{ caption?: string; ver?: string; build?: string; maker?: string; model?: string }>(
    `$o = Get-CimInstance Win32_OperatingSystem; $c = Get-CimInstance Win32_ComputerSystem
$v = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -ErrorAction SilentlyContinue).DisplayVersion
@{ caption = $o.Caption; build = $o.BuildNumber; ver = $v; maker = $c.Manufacturer; model = $c.Model } | ConvertTo-Json -Compress`,
  )
    .catch(() => null)
    .then((r) => {
      // 조립 PC 는 제조사·모델 자리에 "System manufacturer", "To Be Filled By O.E.M." 같은 기본값이 들어 있다
      const junk = /system (manufacturer|product name)|to be filled|default string|^o\.?e\.?m\.?$/i;
      const maker = r?.maker && !junk.test(r.maker) ? r.maker.trim() : '';
      const model = r?.model && !junk.test(r.model) ? r.model.trim() : '';
      const caption = String(r?.caption ?? '').replace(/^Microsoft\s+/, '').trim();
      return {
        hostname: os.hostname(),
        os: caption ? [caption, r?.ver].filter(Boolean).join(' ') : `${os.version()} (${os.release()})`,
        model: model && maker && !model.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${model}` : model || maker,
      };
    });
}

async function macIdentity(): Promise<Ident> {
  const [name, prod, ver, model] = await Promise.all([
    out('scutil', ['--get', 'ComputerName']),
    out('sw_vers', ['-productName']),
    out('sw_vers', ['-productVersion']),
    out('sysctl', ['-n', 'hw.model']),
  ]);
  return { hostname: name || os.hostname(), os: prod ? `${prod} ${ver}` : `${os.type()} ${os.release()}`, model };
}

/* ---------- 메모리 ---------- */

// Windows 의 os.freemem() 은 "사용 가능" 메모리(작업 관리자와 같은 기준)다.
// 맥의 os.freemem() 은 캐시를 뺀 "완전히 빈" 메모리만 세어 늘 가득 찬 것처럼 보인다 →
// 활성 상태 보기의 "사용된 메모리"(앱 + 고정 + 압축)에 가깝게 vm_stat 으로 계산한다.
async function memory() {
  const total = os.totalmem();
  if (!isMac) return { total, free: os.freemem() };
  const vm = await out('vm_stat', []);
  if (!vm) return { total, free: os.freemem() };
  const pageSize = Number(vm.match(/page size of (\d+) bytes/)?.[1]) || 16384;
  const pages = (label: string) => Number(vm.match(new RegExp(label + ':\\s+(\\d+)'))?.[1]) || 0;
  const anon = pages('Anonymous pages');
  const purgeable = pages('Pages purgeable');
  const app = anon ? anon - purgeable : pages('Pages active');
  const used = (app + pages('Pages wired down') + pages('Pages occupied by compressor')) * pageSize;
  return { total, free: Math.max(0, total - used) };
}

/* ---------- 디스크·배터리 ---------- */

// Windows: PowerShell 한 번으로 읽고, 상태 화면이 4초마다 묻더라도 10초 동안은 저장해 둔 값을 쓴다.
let slowCache: { at: number; p: Promise<{ disks: Disk[]; battery: Battery }> } | null = null;
function slowStatus() {
  if (slowCache && Date.now() - slowCache.at < 10_000) return slowCache.p;
  const p = isMac ? Promise.all([macDisks(), macBattery()]).then(([disks, battery]) => ({ disks, battery })) : isWin ? winSlow() : Promise.resolve({ disks: [], battery: null });
  slowCache = { at: Date.now(), p };
  return p;
}

function winSlow(): Promise<{ disks: Disk[]; battery: Battery }> {
  return psJson<{ disks: { id: string; name: string | null; size: number; free: number }[]; batt: { status: string; line: string; pct: number; sec: number } }>(
    `$d = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { @{ id = $_.DeviceID; name = $_.VolumeName; size = [double]$_.Size; free = [double]$_.FreeSpace } })
Add-Type -AssemblyName System.Windows.Forms
$p = [System.Windows.Forms.SystemInformation]::PowerStatus
@{ disks = $d; batt = @{ status = "$($p.BatteryChargeStatus)"; line = "$($p.PowerLineStatus)"; pct = $p.BatteryLifePercent; sec = $p.BatteryLifeRemaining } } | ConvertTo-Json -Compress -Depth 4`,
  )
    .then((r) => {
      const disks = (r?.disks ?? []).map((d) => ({ DeviceID: d.name ? `${d.name} (${d.id})` : d.id, Size: d.size, FreeSpace: d.free }));
      // 데스크톱은 BatteryChargeStatus 가 NoSystemBattery(또는 Unknown) → 배터리 칸을 숨긴다
      const b = r?.batt;
      let battery: Battery = null;
      if (b && !/NoSystemBattery|Unknown/i.test(b.status)) {
        const ac = b.line === 'Online';
        const percent = Math.round((b.pct ?? 0) * 100);
        const state = /Charging/i.test(b.status) ? 'charging' : ac ? (percent >= 100 ? 'charged' : 'AC attached') : 'discharging';
        battery = { percent, state, ac, remainingMin: !ac && b.sec > 0 ? Math.round(b.sec / 60) : null };
      }
      return { disks, battery };
    })
    .catch(() => ({ disks: [] as Disk[], battery: null as Battery }));
}

// APFS 는 시스템·데이터 볼륨이 공간을 나눠 쓴다. 사용자가 보는 "Macintosh HD" 용량은 데이터 볼륨 기준.
async function macDisks() {
  const list: Disk[] = [];
  for (const p of ['/System/Volumes/Data', '/']) {
    const st = await fs.promises.statfs(p).catch(() => null);
    if (!st) continue;
    list.push({ DeviceID: 'Macintosh HD', Size: st.blocks * st.bsize, FreeSpace: st.bavail * st.bsize });
    break;
  }
  // 외장 디스크
  const vols = await fs.promises.readdir('/Volumes').catch(() => [] as string[]);
  for (const v of vols) {
    const p = path.join('/Volumes', v);
    const lst = await fs.promises.lstat(p).catch(() => null);
    if (!lst || lst.isSymbolicLink()) continue; // "Macintosh HD" 는 / 로 가는 링크
    const st = await fs.promises.statfs(p).catch(() => null);
    if (st && st.blocks > 0) list.push({ DeviceID: v, Size: st.blocks * st.bsize, FreeSpace: st.bavail * st.bsize });
  }
  return list;
}

// pmset -g batt 예: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=…)	85%; charging; 1:23 remaining present: true"
async function macBattery(): Promise<Battery> {
  const s = await out('pmset', ['-g', 'batt']);
  const m = s.match(/(\d+)%;\s*([^;]+);\s*([^\n]*)/);
  if (!m) return null;
  const remain = m[3].match(/(\d+):(\d+) remaining/);
  return {
    percent: Number(m[1]),
    state: m[2].trim(), // charging | discharging | charged | finishing charge | AC attached
    ac: /AC Power/.test(s),
    remainingMin: remain ? Number(remain[1]) * 60 + Number(remain[2]) : null,
  };
}

/* ---------- 그래픽카드 (NVIDIA, nvidia-smi 가 있을 때만) ---------- */

// 온도 기준은 카드가 직접 알려 주는 값을 쓴다 (목표/최대 동작). 한 번만 읽는다.
let gpuLimits: Promise<{ target: number; maxOperating: number }> | null = null;
function readLimits() {
  gpuLimits ??= run('nvidia-smi', ['-q', '-d', 'TEMPERATURE']).then((r) => {
    const pick = (label: string) => Number(r.stdout.match(new RegExp(label + '\\s*:\\s*(\\d+)\\s*C'))?.[1]) || undefined;
    return { target: pick('GPU Target Temperature Specification') ?? 83, maxOperating: pick('GPU Max Operating Temp') ?? 93 };
  });
  return gpuLimits;
}

let noGpu = isMac; // nvidia-smi 가 없으면 다시 찾지 않는다 (맥에는 없다)
async function gpuStatus() {
  if (noGpu) return [];
  const fields = ['name', 'temperature.gpu', 'utilization.gpu', 'memory.used', 'memory.total', 'power.draw'];
  const r = await run('nvidia-smi', ['--query-gpu=' + fields.join(','), '--format=csv,noheader,nounits']);
  if (r.code !== 0) {
    if (/ENOENT|not recognized|not found/i.test(r.stderr)) noGpu = true;
    return [];
  }
  const limits = await readLimits();
  return r.stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const v = line.split(',').map((x) => x.trim());
      const n = (i: number) => (v[i] !== '' && Number.isFinite(Number(v[i])) ? Number(v[i]) : null);
      const temp = n(1);
      const level = temp == null ? 'unknown' : temp >= limits.maxOperating ? 'critical' : temp >= limits.target ? 'warning' : 'good';
      return { name: v[0], temp, util: n(2), memUsed: n(3), memTotal: n(4), power: n(5), level };
    });
}

/* ---------- 잠자기 막기 ---------- */
// 컴퓨터가 잠들면 폰에서 닿지 않는다. 켜 둔 동안은 작은 프로세스를 띄워 유휴 잠자기를 막는다 (화면은 꺼져도 된다).
//  - Windows: PowerShell 이 SetThreadExecutionState(ES_CONTINUOUS|ES_SYSTEM_REQUIRED) 를 30초마다. 서버 pid 가 사라지면 스스로 끝난다.
//  - macOS: caffeinate -i -s -w <서버 pid> (덮개를 닫으면 외장 모니터 없이는 그래도 잠든다)
// 서버를 다시 켜도 이어지도록 상태를 파일에 남긴다.
const awakeFile = path.join(config.dataDir, 'keep-awake.json');
let awakeProc: ChildProcess | null = null;
let keepAwake = (() => {
  try {
    return !!JSON.parse(fs.readFileSync(awakeFile, 'utf8')).on;
  } catch {
    return false;
  }
})();
const AWAKE_SCRIPT = `Add-Type -Namespace Workdeck -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) {
  [Workdeck.Power]::SetThreadExecutionState([uint32]2147483649) | Out-Null
  Start-Sleep -Seconds 30
}`;
function applyAwake() {
  if (keepAwake && !awakeProc) {
    const p = isMac
      ? spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' })
      : spawn('powershell.exe', psArgs(AWAKE_SCRIPT), { stdio: 'ignore', windowsHide: true });
    awakeProc = p;
    p.on('error', () => awakeProc === p && (awakeProc = null));
    p.on('exit', () => awakeProc === p && (awakeProc = null));
  } else if (!keepAwake && awakeProc) {
    awakeProc.kill();
    awakeProc = null;
  }
}
if (isWin || isMac) applyAwake();

/* ---------- 폴더 고르기 ---------- */

// 숨김·시스템 폴더 ($Recycle.Bin, System Volume Information 등)는 보이지 않게 한다
const SYSTEM_DIRS = /^(\$.*|System Volume Information|Config\.Msi|Recovery|PerfLogs)$/i;

async function drives() {
  if (!isWin) return [{ name: '/', dir: true }];
  const list = await psJson<{ Name: string }[] | { Name: string }>(
    'Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Name.Length -eq 1 } | Select-Object Name | ConvertTo-Json -Compress',
  ).catch(() => [{ Name: 'C' }]);
  return (Array.isArray(list) ? list : [list]).map((d) => ({ name: `${d.Name}:\\`, dir: true }));
}

/* ---------- 전원 ---------- */

type PowerAction = { cmd: string; args: string[] };
const ps = (script: string): PowerAction => ({ cmd: 'powershell.exe', args: psArgs(script) });
const POWER: Record<string, PowerAction> = isMac
  ? {
      // restart/shutdown 은 "System Events" 를 쓰므로 처음 한 번은 맥 화면에 자동화 허용 창이 뜬다.
      displaysleep: { cmd: 'pmset', args: ['displaysleepnow'] },
      sleep: { cmd: 'pmset', args: ['sleepnow'] },
      restart: { cmd: 'osascript', args: ['-e', 'tell application "System Events" to restart'] },
      shutdown: { cmd: 'osascript', args: ['-e', 'tell application "System Events" to shut down'] },
    }
  : {
      lock: { cmd: 'rundll32.exe', args: ['user32.dll,LockWorkStation'] },
      // 모니터 끄기: 모든 창에 SC_MONITORPOWER(2 = 끔). SendMessage 는 응답 없는 창에서 멈출 수 있어 PostMessage 를 쓴다.
      displaysleep: ps(
        `Add-Type -Namespace Workdeck -Name Display -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);'; ` +
          '[Workdeck.Display]::PostMessage([IntPtr]0xffff, 0x0112, [IntPtr]0xF170, [IntPtr]2) | Out-Null',
      ),
      // 최대 절전이 켜져 있어도 일반 잠자기로 (rundll32 powrprof SetSuspendState 는 최대 절전으로 갈 수 있다)
      sleep: ps('Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false) | Out-Null'),
      restart: { cmd: 'shutdown.exe', args: ['/r', '/t', '5', '/c', 'Workdeck 에서 재시작을 요청했습니다'] },
      shutdown: { cmd: 'shutdown.exe', args: ['/s', '/t', '5', '/c', 'Workdeck 에서 종료를 요청했습니다'] },
    };

export function pcRouter(): Router {
  const r = express.Router();

  r.get('/status', async (_req, res) => {
    const [cpu, id, mem, slow, gpus] = await Promise.all([cpuUsage(), identity(), memory(), slowStatus(), gpuStatus().catch(() => [])]);
    res.json({
      platform: process.platform,
      hostname: id.hostname,
      os: id.os,
      model: id.model,
      uptimeSec: os.uptime(),
      cpu: { usage: cpu, model: os.cpus()[0]?.model, cores: os.cpus().length },
      memory: mem,
      disks: slow.disks,
      battery: slow.battery,
      gpus,
      keepAwake,
      power: Object.keys(POWER),
    });
  });

  r.post('/keep-awake', (req, res) => {
    keepAwake = !!req.body?.on;
    fs.writeFileSync(awakeFile, JSON.stringify({ on: keepAwake }));
    applyAwake();
    audit('keep_awake', { on: keepAwake });
    res.json({ keepAwake });
  });

  // 폴더 고르기 (새 Claude 세션의 작업 폴더). 폴더 이름만 돌려준다. ?drives=1 은 드라이브 목록(Windows).
  r.get('/dirs', async (req, res) => {
    if (req.query.drives) {
      res.json({ path: '', home: os.homedir(), entries: await drives() });
      return;
    }
    let p = String(req.query.path ?? '') || os.homedir();
    if (isWin && /^[A-Za-z]:$/.test(p)) p += '\\'; // "C:" 만 주면 path.resolve 가 C 드라이브의 현재 폴더로 바꿔 버린다
    try {
      const full = path.resolve(p);
      const ents = await fs.promises.readdir(full, { withFileTypes: true });
      const showHidden = !!req.query.hidden;
      const dirs = ents
        .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && (showHidden || (!d.name.startsWith('.') && !(isWin && SYSTEM_DIRS.test(d.name)))))
        .filter((d) => {
          if (!d.isSymbolicLink()) return true;
          // 홈 폴더의 "Application Data", "My Documents" 같은 옛 정션은 열리지 않는다. 실제로 열리는 폴더 링크만 보여 준다.
          try {
            return fs.statSync(path.join(full, d.name)).isDirectory() && !!fs.readdirSync(path.join(full, d.name));
          } catch {
            return false;
          }
        })
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b));
      res.json({ path: full, home: os.homedir(), entries: dirs.map((name) => ({ name, dir: true })) });
    } catch (e) {
      res.status(400).json({ error: '폴더를 열 수 없습니다: ' + String((e as Error).message ?? e) });
    }
  });

  r.post('/power', async (req, res) => {
    const action = String(req.body?.action ?? '');
    const a = POWER[action];
    if (!a) {
      res.status(400).json({ error: 'unknown action' });
      return;
    }
    audit('power', { action });
    // 잠자기는 응답을 먼저 보내고 실행한다 (잠들면 응답이 폰까지 못 간다)
    if (action === 'sleep') {
      res.json({ code: 0, stdout: '', stderr: '' });
      setTimeout(() => run(a.cmd, a.args, 20_000), 800);
      return;
    }
    res.json(await run(a.cmd, a.args, 20_000));
  });

  return r;
}
