import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile } from 'node:child_process';

// ---------- 두 글의 diff (git diff --no-index — workdeck git.ts 의 diffTexts·parseDiff 를 이 파일에 옮김) ----------
type Hunk = { os: number; ns: number; ctx: string; l: string[] };
export type TextDiff = { hunks: Hunk[]; binary: boolean; truncated: boolean; add: number; del: number; header: string[]; size?: number; tooBig?: boolean; note?: string };
const DIFF_BYTES = 6 * 1024 * 1024;
const DIFF_LINES = 8000; // 파일 하나의 diff 줄 수 한도
const LINE_CHARS = 2000; // 한 줄이 이보다 길면 자른다 (압축된 json 등)

function parseDiff(out: string, cut: boolean): TextDiff {
  const d: TextDiff = { hunks: [], binary: false, truncated: cut, add: 0, del: 0, header: [] };
  let cur: Hunk | null = null;
  let n = 0;
  for (let ln of out.split('\n')) {
    if (ln.endsWith('\r')) ln = ln.slice(0, -1);
    if (ln.startsWith('diff --git ')) {
      cur = null;
      continue;
    }
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(ln);
    if (hm) {
      cur = { os: Number(hm[1]), ns: Number(hm[2]), ctx: hm[3], l: [] };
      d.hunks.push(cur);
      continue;
    }
    if (!cur) {
      if (/^Binary files .* differ$/.test(ln) || ln === 'GIT binary patch') d.binary = true;
      continue;
    }
    if (n >= DIFF_LINES) {
      d.truncated = true;
      break;
    }
    const c = ln[0];
    if (c === '+') d.add++;
    else if (c === '-') d.del++;
    else if (c !== ' ' && c !== '\\') continue;
    cur.l.push(ln.length > LINE_CHARS ? ln.slice(0, LINE_CHARS) + ' …' : ln);
    n++;
  }
  return d;
}

async function diffTexts(before: string | null, after: string | null): Promise<TextDiff> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pcr-cmp-'));
  try {
    await fs.promises.writeFile(path.join(dir, 'a'), before ?? '');
    await fs.promises.writeFile(path.join(dir, 'b'), after ?? '');
    const { out, truncated } = await new Promise<{ out: string; truncated: boolean }>((resolve, reject) => {
      const args = ['-c', 'core.autocrlf=false', '-c', 'core.quotepath=off', 'diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', '--', 'a', 'b'];
      execFile('git', args, { cwd: dir, timeout: 20_000, maxBuffer: DIFF_BYTES, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
        if (!err) return resolve({ out: stdout, truncated: false });
        const e = err as Error & { code?: number | string };
        if (e.code === 1) return resolve({ out: stdout, truncated: false }); // 다르면 1
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ out: stdout ?? '', truncated: true });
        reject(new Error(e.code === 'ENOENT' ? 'git 을 찾을 수 없어요 (PATH 확인)' : 'diff 를 만들지 못했어요'));
      });
    });
    const d = parseDiff(out, truncated);
    if (before == null) d.header.unshift('new file');
    return d;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Claude 세션 하나가 고친 파일과 그 diff ("이번 세션 변경" — 세션 메뉴).
// 근거: 대화 기록(jsonl, 서브에이전트 기록 포함)의 도구 결과 `toolUseResult` — Edit(MultiEdit) 은 structuredPatch(구간),
// Write 는 type create(새 파일, content) / update(content + structuredPatch, 가끔 originalFile).
// 세션 전 원본 = 지금 파일에서 이 세션의 구간들을 거꾸로(마지막 것부터) 되돌린 것. 그래서 세션 뒤에 다른 곳(다른 세션·사람)이
// 고친 부분은 앞·뒤 양쪽에 다 있어 diff 에 안 나오고, 이 세션이 바꾼 것만 보인다. 되돌리다 안 맞으면(그 자리를 누가 또 고침)
// 하나로 합치지 않고 고친 차례대로 구간을 보여 준다. Bash(sed·스크립트)로 바꾼 파일은 기록에 diff 가 없어 빠진다.

type Patch = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[];
type Op = { file: string; kind: 'edit' | 'create' | 'update'; patch?: Patch; content?: string; original?: string | null; at: number; agent: boolean };
export type ChangeFile = { path: string; rel: string; st: 'A' | 'M' | 'D'; add: number; del: number; ops: number; exact: boolean; agent: boolean; at: number };

const MAX_BYTES = 4 * 1024 * 1024; // 이보다 큰 파일은 diff 안 함
const isWin = process.platform === 'win32';
const keyOf = (p: string) => (isWin ? path.resolve(p).toLowerCase() : path.resolve(p));

function listJsonl(dir: string) {
  try {
    return fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

async function readOps(file: string, agent: boolean, out: Op[]) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"toolUseResult"') || !line.includes('"filePath"')) continue;
    let e: { timestamp?: string; toolUseResult?: Record<string, unknown> };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const r = e.toolUseResult;
    if (!r || typeof r !== 'object' || typeof r.filePath !== 'string') continue;
    const patch = Array.isArray(r.structuredPatch) ? (r.structuredPatch as Patch) : undefined;
    const original = typeof r.originalFile === 'string' ? r.originalFile : null;
    const at = e.timestamp ? Date.parse(e.timestamp) : 0;
    if ('oldString' in r || 'edits' in r) out.push({ file: r.filePath, kind: 'edit', patch, original, at, agent });
    else if (r.type === 'create') out.push({ file: r.filePath, kind: 'create', content: typeof r.content === 'string' ? r.content : '', at, agent });
    else if (r.type === 'update') out.push({ file: r.filePath, kind: 'update', patch, content: typeof r.content === 'string' ? r.content : undefined, original, at, agent });
  }
}

// 한 도구 결과의 구간들을 거꾸로 적용 (뒤 구간부터 — 앞 구간의 줄 번호가 안 흔들리게). 줄 번호 자리에 없으면 가장 가까운 같은 덩어리를 찾는다.
function unapply(text: string, patch: Patch): string | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (const hk of [...patch].reverse()) {
    const body = hk.lines.filter((l) => !l.startsWith('\\'));
    const neu = body.filter((l) => l[0] !== '-').map((l) => l.slice(1).replace(/\r$/, ''));
    const old = body.filter((l) => l[0] !== '+').map((l) => l.slice(1).replace(/\r$/, ''));
    let at: number;
    if (!neu.length) at = Math.min(Math.max(0, hk.newStart), lines.length);
    else {
      at = -1;
      const want = Math.max(0, hk.newStart - 1);
      const eq = (i: number) => i >= 0 && i + neu.length <= lines.length && neu.every((b, k) => lines[i + k].replace(/\r$/, '') === b);
      if (eq(want)) at = want;
      else
        for (let d = 1; d <= lines.length && at < 0; d++) {
          if (eq(want - d)) at = want - d;
          else if (eq(want + d)) at = want + d;
        }
      if (at < 0) return null;
    }
    lines.splice(at, neu.length, ...old);
  }
  return lines.join(eol);
}

// 앞으로 적용 (새로 만든 파일: 만든 내용에 그 뒤 이 세션의 고침을 차례로 → 세션이 끝났을 때의 모습)
function apply(text: string, patch: Patch): string | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (const hk of [...patch].reverse()) {
    const body = hk.lines.filter((l) => !l.startsWith('\\'));
    const neu = body.filter((l) => l[0] !== '-').map((l) => l.slice(1).replace(/\r$/, ''));
    const old = body.filter((l) => l[0] !== '+').map((l) => l.slice(1).replace(/\r$/, ''));
    let at = -1;
    if (!old.length) at = Math.min(Math.max(0, hk.oldStart), lines.length);
    else {
      const want = Math.max(0, hk.oldStart - 1);
      const eq = (i: number) => i >= 0 && i + old.length <= lines.length && old.every((b, k) => lines[i + k].replace(/\r$/, '') === b);
      if (eq(want)) at = want;
      else
        for (let d = 1; d <= lines.length && at < 0; d++) {
          if (eq(want - d)) at = want - d;
          else if (eq(want + d)) at = want + d;
        }
      if (at < 0) return null;
    }
    lines.splice(at, old.length, ...neu);
  }
  return lines.join(eol);
}

function readText(p: string): { text: string | null; big: boolean; size: number } {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return { text: null, big: false, size: 0 };
    if (st.size > MAX_BYTES) return { text: null, big: true, size: st.size };
    return { text: fs.readFileSync(p, 'utf8'), big: false, size: st.size };
  } catch {
    return { text: null, big: false, size: 0 };
  }
}

// 임시 폴더(패치 스크립트 등)는 목록에서 뺀다
const TMP = (() => {
  const out = new Set<string>();
  for (const t of [os.tmpdir(), process.env.TEMP, process.env.TMP])
    if (t) {
      out.add(keyOf(t));
      try {
        out.add(keyOf(fs.realpathSync.native(t)));
      } catch {}
    }
  return [...out];
})();
const inTemp = (p: string) => {
  const k = keyOf(p);
  return TMP.some((t) => k.startsWith(t + path.sep.toLowerCase()) || k.startsWith(t + '\\') || k.startsWith(t + '/'));
};

type FileCalc = { key: string; info: ChangeFile; diff: TextDiff & { note?: string } };
type SessionCalc = { key: string; files: Map<string, Op[]>; calc: Map<string, FileCalc> };
const cache = new Map<string, SessionCalc>();

async function opsOf(jsonl: string) {
  const subDir = path.join(jsonl.replace(/\.jsonl$/, ''), 'subagents');
  const parts = [{ f: jsonl, agent: false }, ...listJsonl(subDir).map((f) => ({ f, agent: true }))];
  const key = parts.map((p) => `${p.f}:${fs.statSync(p.f, { throwIfNoEntry: false })?.size ?? 0}`).join('|');
  let c = cache.get(jsonl);
  if (c?.key === key) return c;
  const ops: Op[] = [];
  for (const p of parts) await readOps(p.f, p.agent, ops).catch(() => {});
  ops.sort((a, b) => a.at - b.at);
  const files = new Map<string, Op[]>();
  for (const op of ops) {
    const k = keyOf(op.file);
    if (!files.has(k)) files.set(k, []);
    files.get(k)!.push(op);
  }
  c = { key, files, calc: c?.calc ?? new Map() };
  cache.set(jsonl, c);
  if (cache.size > 20) cache.delete(cache.keys().next().value!);
  return c;
}

// 한 파일: 세션 전 원본을 구해 지금과 비교. 못 구하면 고친 차례대로의 구간.
async function calcFile(ops: Op[], cwd: string): Promise<FileCalc | null> {
  const file = ops.at(-1)!.file;
  const cur = readText(file);
  const st = fs.statSync(file, { throwIfNoEntry: false });
  const key = `${ops.length}:${st?.size ?? -1}:${st?.mtimeMs ?? 0}`;
  const created = ops[0].kind === 'create';
  if (cur.text == null && !cur.big && created) return null; // 만들었다가 지운 것(임시 스크립트 등)
  const rel = cwd && keyOf(file).startsWith(keyOf(cwd) + (isWin ? '\\' : '/')) ? path.relative(cwd, file).replace(/\\/g, '/') : file.replace(/\\/g, '/');
  const base = { path: file, rel, ops: ops.length, agent: ops.some((o) => o.agent) && ops.every((o) => o.agent), at: ops.at(-1)!.at };
  if (cur.big) {
    const diff = { hunks: [], binary: false, truncated: false, add: 0, del: 0, header: [], tooBig: true, size: cur.size } as TextDiff;
    return { key, info: { ...base, st: created ? 'A' : 'M', add: 0, del: 0, exact: false }, diff };
  }
  // 거꾸로 되돌리기
  let text: string | null = cur.text;
  let exact = cur.text != null;
  for (const op of [...ops].reverse()) {
    if (!exact) break;
    if (op.kind === 'create') {
      text = null;
      continue;
    }
    if (text == null) {
      exact = false;
      break;
    }
    const back = op.patch?.length ? unapply(text, op.patch) : null;
    if (back != null) text = back;
    else if (op.original != null) text = op.original;
    else if (op.kind === 'update' && op.patch && !op.patch.length) continue; // 내용 그대로 다시 씀
    else exact = false;
  }
  // 이 세션이 만든 파일: 지금 파일 대신 세션이 끝났을 때의 모습(만든 내용 + 그 뒤 이 세션의 고침)을 보여 준다 — 그 뒤 다른 곳이 고친 건 빼고
  if (created) {
    let end: string | null = ops[0].content ?? null;
    for (const op of ops.slice(1)) {
      if (end == null) break;
      if (op.kind === 'create' || (op.kind === 'update' && op.content != null)) end = op.content ?? null;
      else end = op.patch?.length ? apply(end, op.patch) : end;
    }
    if (end != null) {
      const diff: TextDiff & { note?: string } = await diffTexts(null, end);
      if (cur.text != null && end.replace(/\r\n/g, '\n') !== cur.text.replace(/\r\n/g, '\n')) diff.note = '이 세션이 끝났을 때의 모습이에요 — 그 뒤 다른 곳에서 더 고쳐 지금 파일과는 달라요';
      return { key, info: { ...base, st: 'A', add: diff.add, del: diff.del, exact: true }, diff };
    }
  }
  if (exact) {
    if (text === cur.text) return { key, info: { ...base, st: 'M', add: 0, del: 0, exact: true }, diff: { hunks: [], binary: false, truncated: false, add: 0, del: 0, header: [] } };
    const diff = await diffTexts(text, cur.text);
    return { key, info: { ...base, st: text == null ? 'A' : 'M', add: diff.add, del: diff.del, exact: true }, diff };
  }
  // 고친 차례대로 구간 (Write 새 파일은 내용 전부를 추가로)
  const diff: TextDiff & { note?: string } = { hunks: [], binary: false, truncated: false, add: 0, del: 0, header: [], note: '' };
  for (const op of ops) {
    if (op.kind === 'create' && op.content != null) {
      const l = op.content.split(/\r?\n/).map((x) => '+' + x);
      diff.hunks.push({ os: 0, ns: 1, ctx: '새 파일', l });
      diff.add += l.length;
    } else
      for (const hk of op.patch ?? []) {
        const l = hk.lines.filter((x) => /^[ +-\\]/.test(x));
        diff.hunks.push({ os: hk.oldStart, ns: hk.newStart, ctx: new Date(op.at).toTimeString().slice(0, 5), l });
        for (const x of l) x[0] === '+' ? diff.add++ : x[0] === '-' ? diff.del++ : 0;
      }
  }
  diff.note = cur.text == null ? '지금은 파일이 없어요 — 이 세션에서 고친 차례대로 보여요' : '그 뒤에 다른 곳에서도 고쳐 하나로 합치지 못했어요 — 이 세션에서 고친 차례대로 보여요';
  return { key, info: { ...base, st: cur.text == null ? 'D' : created ? 'A' : 'M', add: diff.add, del: diff.del, exact: false }, diff };
}

async function calcAll(jsonl: string, cwd: string) {
  const c = await opsOf(jsonl);
  const out: FileCalc[] = [];
  let hidden = 0;
  for (const [k, ops] of c.files) {
    if (inTemp(ops[0].file)) {
      hidden++;
      continue;
    }
    const st = fs.statSync(ops[0].file, { throwIfNoEntry: false });
    const key = `${ops.length}:${st?.size ?? -1}:${st?.mtimeMs ?? 0}`;
    let fc = c.calc.get(k);
    if (fc?.key !== key) {
      fc = (await calcFile(ops, cwd).catch(() => null)) ?? undefined;
      if (fc) c.calc.set(k, fc);
      else c.calc.delete(k);
    }
    if (!fc) {
      hidden++;
      continue;
    }
    if (fc.info.exact && !fc.info.add && !fc.info.del && !fc.diff.binary) {
      hidden++; // 고쳤다가 되돌려 지금은 같음
      continue;
    }
    out.push(fc);
  }
  return { out, hidden };
}

export async function sessionChanges(jsonl: string, cwd: string) {
  const { out, hidden } = await calcAll(jsonl, cwd);
  const files = out.map((f) => f.info).sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, hidden, add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) };
}

export async function sessionChangeDiff(jsonl: string, cwd: string, file: string) {
  const { out } = await calcAll(jsonl, cwd);
  const k = keyOf(file);
  return out.find((f) => keyOf(f.info.path) === k) ?? null;
}
