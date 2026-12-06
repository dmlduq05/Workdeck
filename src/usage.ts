import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { config } from './config.ts';

// Claude 사용량: ~/.claude/projects 의 기록(jsonl)에 남은 assistant 메시지의 usage 를 날짜·모델·폴더별로 모은다.
// 기록이 수백 MB 라서 파일마다 읽은 위치를 기억해 두고, 다음에는 새로 붙은 부분만 읽는다.

type Sums = { input: number; output: number; cacheRead: number; cacheWrite: number; messages: number };
type FileState = {
  size: number;
  offset: number;
  lastId: string; // 같은 응답이 블록마다 여러 줄로 기록되므로 바로 앞 id 와 같으면 건너뛴다
  cwd: string;
  days: Record<string, Record<string, Sums>>; // YYYY-MM-DD -> 모델 -> 합계
};

const projectsDir = path.join(os.homedir(), '.claude', 'projects');
const cacheFile = path.join(config.dataDir, 'usage-cache-v2.json');
const zero = (): Sums => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0 });
const add = (a: Sums, b: Partial<Sums>) => {
  a.input += b.input ?? 0;
  a.output += b.output ?? 0;
  a.cacheRead += b.cacheRead ?? 0;
  a.cacheWrite += b.cacheWrite ?? 0;
  a.messages += b.messages ?? 0;
};
const localDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let files: Record<string, FileState> = (() => {
  try {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    return {};
  }
})();

function listJsonl(dir: string, out: string[] = []) {
  for (const d of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) listJsonl(p, out); // 서브에이전트 기록(subagents/)도 포함
    else if (d.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

async function scanFile(file: string, st: fs.Stats) {
  let s = files[file];
  // 파일이 줄었으면(다시 써짐) 처음부터
  if (!s || st.size < s.offset) s = files[file] = { size: 0, offset: 0, lastId: '', cwd: '', days: {} };
  if (st.size === s.offset) return;
  const stream = fs.createReadStream(file, { start: s.offset, end: st.size - 1, encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let consumed = s.offset;
  let complete = 0;
  for await (const line of rl) {
    consumed += Buffer.byteLength(line, 'utf8') + 1;
    // 마지막 줄이 아직 쓰이는 중일 수 있으므로 끝까지 온 줄만 읽은 것으로 친다.
    if (consumed > st.size) break;
    complete = consumed;
    if (!line.includes('"usage"') || !line.includes('"assistant"')) {
      if (!s.cwd && line.includes('"cwd"')) s.cwd = line.match(/"cwd":"((?:[^"\\]|\\.)*)"/)?.[1]?.replace(/\\\\/g, '\\') ?? '';
      continue;
    }
    let e: { type?: string; timestamp?: string; cwd?: string; message?: { id?: string; model?: string; usage?: Record<string, number> } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const u = e.message?.usage;
    if (e.type !== 'assistant' || !u || !e.message?.id) continue;
    if (e.message.id === s.lastId) continue;
    s.lastId = e.message.id;
    if (!s.cwd && e.cwd) s.cwd = e.cwd;
    const model = e.message.model || 'unknown';
    if (model === '<synthetic>') continue;
    const sums = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, messages: 1 };
    const day = localDay(e.timestamp ? Date.parse(e.timestamp) : st.mtimeMs);
    add(((s.days[day] ??= {})[model] ??= zero()), sums);
  }
  rl.close();
  stream.destroy();
  s.offset = complete || s.offset;
  s.size = st.size;
}

let scanning: Promise<void> | null = null;
let scannedAt = 0;
async function refresh() {
  const list = listJsonl(projectsDir);
  const alive = new Set(list);
  for (const f of list) {
    const st = fs.statSync(f, { throwIfNoEntry: false });
    if (st) await scanFile(f, st).catch(() => {});
  }
  for (const f of Object.keys(files)) if (!alive.has(f)) delete files[f];
  fs.writeFileSync(cacheFile, JSON.stringify(files));
  scannedAt = Date.now();
}

// 플랜 사용량(5시간·주간 한도)은 기록에 없고, 실행 중에 오는 rate_limit_event 로만 알 수 있다.
export type RateInfo = { type: string; status: string; utilization?: number; resetsAt?: number; at: number };
const rateFile = path.join(config.dataDir, 'rate-limits.json');
let rates: Record<string, RateInfo> = (() => {
  try {
    return JSON.parse(fs.readFileSync(rateFile, 'utf8'));
  } catch {
    return {};
  }
})();
export function recordRateLimit(info: { rateLimitType?: string; status: string; utilization?: number; resetsAt?: number }) {
  const type = info.rateLimitType || 'unknown';
  rates[type] = { type, status: info.status, utilization: info.utilization, resetsAt: info.resetsAt, at: Date.now() };
  fs.writeFile(rateFile, JSON.stringify(rates), () => {});
}

async function fresh() {
  if (Date.now() - scannedAt > 30_000) {
    scanning ??= refresh().finally(() => (scanning = null));
    await scanning;
  }
}

// 오늘 · 이번 주(월요일부터) · 남은 기록 전체의 토큰 합계 (API 키 로그인은 한도 % 대신 이것만 보인다)
function tokenTotals() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const todayKey = localDay(now.getTime());
  const weekKey = localDay(monday.getTime());
  const today = zero();
  const week = zero();
  const all = zero();
  let since = '';
  for (const s of Object.values(files))
    for (const [day, models] of Object.entries(s.days))
      for (const v of Object.values(models)) {
        add(all, v);
        if (day >= weekKey) add(week, v);
        if (day === todayKey) add(today, v);
        if (!since || day < since) since = day;
      }
  return { today, week, all, weekStart: weekKey, since };
}

// 플랜 사용량(5시간·이번 주 %): Claude Code 의 /usage 가 보는 값을 SDK 로 직접 묻는다 (API 호출·토큰 없음, 1초 남짓).
// 구독(claude.ai) 로그인만 값이 있고, API 키 로그인은 rate_limits_available=false — 한도 % 자체가 없다.
// 실험용 API 라 SDK 가 바뀌어 없어지면 실행 중에 받은 rate_limit_event 값으로 대신한다. (workdeck 에서 가져옴)
export type PlanLimit = { type: string; label?: string; utilization: number; resetsAt?: number };
type Plan = {
  kind: 'subscription' | 'api' | 'unknown';
  plan: string | null; // pro · max · team · enterprise
  org: string;
  available: boolean;
  limits: PlanLimit[];
  extra: { enabled: boolean; used: number | null; limit: number | null; utilization: number | null; currency: string | null } | null;
  source: 'live' | 'events' | 'none';
  at: number;
  error?: string;
};
type Window = { utilization: number | null; resets_at: string | null } | null | undefined;
const PLAN_TTL = 3 * 60_000;
const PLAN_TTL_API = 30 * 60_000;
let planCache: { at: number; v: Plan } | null = null;
let planBusy: Promise<Plan> | null = null;

function accountInfo() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
    const a = j.oauthAccount || {};
    return { billing: String(a.billingType || ''), org: String(a.organizationName || ''), apiKey: !!j.primaryApiKey || !!process.env.ANTHROPIC_API_KEY };
  } catch {
    return { billing: '', org: '', apiKey: !!process.env.ANTHROPIC_API_KEY };
  }
}

function eventLimits(): PlanLimit[] {
  return Object.values(rates)
    .filter((r) => r.utilization != null)
    .map((r) => ({ type: r.type, utilization: r.utilization! <= 1 ? r.utilization! * 100 : r.utilization!, resetsAt: r.resetsAt ? (r.resetsAt < 1e12 ? r.resetsAt * 1000 : r.resetsAt) : undefined }));
}

async function askPlan(): Promise<Plan> {
  const acct = accountInfo();
  const base: Plan = { kind: acct.billing === 'usage_based' || acct.apiKey ? 'api' : 'unknown', plan: null, org: acct.org, available: false, limits: [], extra: null, source: 'none', at: Date.now() };
  const abort = new AbortController();
  const idle = async function* () {
    await new Promise(() => {});
  };
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const q = query({ prompt: idle(), options: { abortController: abort, cwd: config.defaultCwd } });
    const ask = (q as unknown as Record<string, (o: object) => Promise<unknown>>).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof ask !== 'function') throw new Error('이 Claude Code 판은 사용량 조회를 지원하지 않아요');
    const u = (await ask.call(q, { skipBehaviors: true })) as {
      subscription_type: string | null;
      rate_limits_available: boolean;
      rate_limits:
        | (Record<string, Window> & {
            model_scoped?: { display_name: string; utilization: number | null; resets_at: string | null }[];
            extra_usage?: { is_enabled: boolean; monthly_limit: number | null; used_credits: number | null; utilization: number | null; currency?: string | null } | null;
          })
        | null;
    };
    const p: Plan = { ...base, plan: u.subscription_type, available: !!u.rate_limits_available, source: 'live' };
    if (u.subscription_type) p.kind = 'subscription';
    const rl = u.rate_limits;
    if (rl) {
      for (const type of ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_oauth_apps']) {
        const w = rl[type] as Window;
        if (w && w.utilization != null) p.limits.push({ type, utilization: w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : undefined });
      }
      for (const m of rl.model_scoped ?? [])
        if (m.utilization != null) p.limits.push({ type: 'model', label: m.display_name, utilization: m.utilization, resetsAt: m.resets_at ? Date.parse(m.resets_at) : undefined });
      const x = rl.extra_usage;
      if (x) p.extra = { enabled: !!x.is_enabled, used: x.used_credits, limit: x.monthly_limit, utilization: x.utilization, currency: x.currency ?? null };
    }
    // 구독인데 값을 못 받았으면(일시 오류) 실행 중에 받은 값이라도
    if (p.kind === 'subscription' && !p.limits.length && eventLimits().length) Object.assign(p, { limits: eventLimits(), source: 'events' });
    return p;
  } catch (e) {
    const ev = eventLimits();
    return { ...base, kind: ev.length ? 'subscription' : base.kind, available: ev.length > 0, limits: ev, source: ev.length ? 'events' : 'none', error: String((e as Error)?.message || e) };
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

export async function planUsage(force = false) {
  // 새로고침을 눌러도 30초 안에는 다시 묻지 않는다 (Claude Code 를 띄우는 비용). API 키 로그인은 % 가 없으니 30분에 한 번만 확인
  const ttl = force ? 30_000 : planCache?.v.kind === 'api' && !planCache.v.error ? PLAN_TTL_API : PLAN_TTL;
  if (!planCache || Date.now() - planCache.at > ttl) {
    planBusy ??= askPlan()
      .then((v) => ((planCache = { at: Date.now(), v }), v))
      .finally(() => (planBusy = null));
    await planBusy;
  }
  await fresh();
  return { ...planCache!.v, tokens: tokenTotals() };
}

export async function usageSummary(days = 14) {
  await fresh();
  const today = new Date();
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) keys.push(localDay(today.getTime() - i * 86_400_000));
  const byDay: Record<string, Sums> = Object.fromEntries(keys.map((k) => [k, zero()]));
  const byModel: Record<string, Sums> = {};
  const byProject: Record<string, Sums> = {};
  const total = zero();
  for (const s of Object.values(files)) {
    const proj = s.cwd ? s.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || s.cwd : '(알 수 없음)';
    for (const [day, models] of Object.entries(s.days)) {
      if (!byDay[day]) continue;
      for (const [m, v] of Object.entries(models)) {
        add(byDay[day], v);
        add((byModel[m] ??= zero()), v);
        add((byProject[proj] ??= zero()), v);
        add(total, v);
      }
    }
  }
  return {
    days: keys.map((k) => ({ day: k, ...byDay[k] })),
    models: Object.entries(byModel).map(([model, v]) => ({ model, ...v })).sort((a, b) => b.output - a.output),
    projects: Object.entries(byProject).map(([project, v]) => ({ project, ...v })).sort((a, b) => b.output + b.input - (a.output + a.input)).slice(0, 8),
    total,
    rates: Object.values(rates),
    scannedAt,
  };
}
