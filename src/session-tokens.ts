import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

// 세션 하나가 쓴 토큰 (대화 머리의 [토큰 113.7M] 버튼 → 자세히 시트). 서브에이전트 기록(<세션>/subagents/*.jsonl)도 더한다.
// 세션 기록은 수십 MB 까지 커지므로 파일마다 읽은 위치를 기억해 두고 새로 붙은 부분만 읽는다 (서버가 켜져 있는 동안).
// (workdeck usage.ts sessionTokens 에서 옮겨 옴 — 사용량 화면(usage.ts)과는 따로 둔다)

export type Sums = { input: number; output: number; cacheRead: number; cacheWrite: number; messages: number };
type Tally = { offset: number; lastId: string; sums: Sums; context: number; used: number };

const zero = (): Sums => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0 });
const add = (a: Sums, b: Partial<Sums>) => {
  a.input += b.input ?? 0;
  a.output += b.output ?? 0;
  a.cacheRead += b.cacheRead ?? 0;
  a.cacheWrite += b.cacheWrite ?? 0;
  a.messages += b.messages ?? 0;
};

const tallies = new Map<string, Tally>();
const TALLY_MAX = 200; // 기억해 두는 파일 수 (오래 안 본 것부터 비움)

async function tally(file: string) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  let t = tallies.get(file);
  if (!t || st.size < t.offset) {
    t = { offset: 0, lastId: '', sums: zero(), context: 0, used: 0 };
    tallies.set(file, t);
    if (tallies.size > TALLY_MAX) {
      const oldest = [...tallies.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      tallies.delete(oldest[0]);
    }
  }
  t.used = Date.now();
  if (st.size === t.offset) return t;
  const stream = fs.createReadStream(file, { start: t.offset, end: st.size - 1, encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let consumed = t.offset;
  let complete = t.offset;
  try {
    for await (const line of rl) {
      consumed += Buffer.byteLength(line, 'utf8') + 1;
      if (consumed > st.size) break; // 아직 쓰이는 마지막 줄 (다음에 다시 읽는다)
      complete = consumed;
      if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
      let e: { type?: string; isSidechain?: boolean; message?: { id?: string; model?: string; usage?: Record<string, number> } };
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const u = e.message?.usage;
      // 한 응답이 블록마다 같은 usage 로 여러 줄 기록된다 → 같은 id 는 한 번만
      if (e.type !== 'assistant' || !u || !e.message?.id || e.message.id === t.lastId || e.message.model === '<synthetic>') continue;
      t.lastId = e.message.id;
      const s = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, messages: 1 };
      add(t.sums, s);
      if (!e.isSidechain) t.context = s.input + s.cacheRead + s.cacheWrite; // 마지막 응답이 본 대화 길이
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  t.offset = complete;
  return t;
}

function listJsonl(dir: string) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

// { input, output, cacheRead, cacheWrite, messages(응답 수), context(지금 대화 길이), sub(서브에이전트 합), subagents(개수) }
// 합계(input…messages)는 서브에이전트 포함.
export async function sessionTokens(file: string) {
  const main = await tally(file);
  if (!main) return null;
  const subs = listJsonl(path.join(file.replace(/\.jsonl$/, ''), 'subagents'));
  const sub = zero();
  for (const f of subs) {
    const t = await tally(f).catch(() => null);
    if (t) add(sub, t.sums);
  }
  const total = zero();
  add(total, main.sums);
  add(total, sub);
  return { ...total, context: main.context, sub, subagents: subs.length };
}
