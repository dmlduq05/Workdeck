// 맞춤 뉴스: 사용자가 고른 주제(키워드 → Google 뉴스 검색)와 RSS 피드를 모아 Claude 가 하루치 브리핑으로 정리한다.
// 데이터: data/news/config.json(소스·예약), data/news/reports/<YYYY-MM-DD>/report.json + img/
// 리포트 형식은 화면(public/js/news.js)이 그대로 읽는다. 새 리포트가 생기면 폰에 알린다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import type { Router } from 'express';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { config } from './config.ts';
import { audit } from './audit.ts';
import { notify } from './push.ts';
import { broadcast, cleanEnv } from './claude.ts';

const NEWS_DIR = path.join(config.dataDir, 'news');
const REPORTS = path.join(NEWS_DIR, 'reports');
const CONFIG = path.join(NEWS_DIR, 'config.json');
const WORK = path.join(NEWS_DIR, 'claude-work'); // 빈 폴더에서 Claude 를 돌려 다른 CLAUDE.md 를 읽지 않게
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KEEP_DAYS = 120;
fs.mkdirSync(REPORTS, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

/* ---------- 설정 ---------- */

export type Source = {
  id: string;
  name: string;
  type: 'topic' | 'rss';
  query?: string; // topic: 검색어 (Google 뉴스)
  url?: string; // rss: 피드 주소
  lang?: 'ko' | 'en'; // topic: 한국 뉴스 / 영어권 뉴스
  category: string;
  enabled: boolean;
  focus?: string; // Claude 에게 줄 관심사 한 줄
  max?: number;
};
type NewsConfig = {
  sources: Source[];
  schedule: { enabled: boolean; hour: number; minute: number };
  lookbackHours: number;
  model: string;
  deep: boolean; // 중요한 기사는 Claude 가 원문을 읽고 요약 (느리고 사용량이 더 듦)
  interests: string; // 전체 관심사 (선택)
};
const DEFAULTS: NewsConfig = {
  sources: [],
  schedule: { enabled: true, hour: 8, minute: 0 },
  lookbackHours: 24,
  model: 'sonnet',
  deep: false,
  interests: '',
};

const readJson = <T>(p: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

function loadConfig(): NewsConfig {
  const c = readJson<Partial<NewsConfig>>(CONFIG) ?? {};
  return { ...DEFAULTS, ...c, schedule: { ...DEFAULTS.schedule, ...c.schedule }, sources: Array.isArray(c.sources) ? c.sources : [] };
}
let cfg = loadConfig();
const saveConfig = () => fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2));
// 시작 도우미용: 주제나 피드를 하나라도 켜 두었는가
export const newsConfigured = () => cfg.sources.some((s) => s.enabled);

const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

function cleanSource(s: Partial<Source>): Source | null {
  const type = s.type === 'rss' ? 'rss' : 'topic';
  const name = str(s.name, 40) || str(s.query, 40);
  if (!name) return null;
  const out: Source = {
    id: str(s.id || name, 40).replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'src',
    name,
    type,
    category: str(s.category, 20) || (type === 'topic' ? name : '뉴스'),
    enabled: s.enabled !== false,
  };
  if (type === 'topic') {
    out.query = str(s.query || name, 120);
    out.lang = s.lang === 'en' ? 'en' : 'ko';
  } else {
    const url = str(s.url, 500);
    if (!/^https?:\/\/[^\s]+$/.test(url)) return null;
    out.url = url;
  }
  if (s.focus) out.focus = str(s.focus, 200);
  if (s.max) out.max = Math.min(50, Math.max(3, Number(s.max) || 15));
  return out;
}

/* ---------- 피드 읽기 ---------- */

type FeedItem = { title: string; link: string; published: string; snippet: string; outlet: string; image?: string };

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e.toLowerCase()] ?? m),
  );
const unCdata = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const text = (html: string) =>
  decode(decode(unCdata(html)).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
const tag = (block: string, name: string) => block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))?.[1] ?? '';
const attr = (el: string, name: string) => decode(el.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] ?? '');

function parseFeed(xml: string): FeedItem[] {
  const feedTitle = text(tag(xml.replace(/<(item|entry)\b[\s\S]*$/i, ''), 'title'));
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  return blocks.map((b) => {
    let link = text(tag(b, 'link'));
    if (!link) {
      const links = b.match(/<link\b[^>]*>/gi) ?? [];
      const alt = links.find((l) => !/rel=/i.test(l) || /rel=["']alternate/i.test(l)) ?? links[0] ?? '';
      link = attr(alt, 'href');
    }
    const rawDesc = tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded') || tag(b, 'content');
    let image =
      attr(b.match(/<media:thumbnail\b[^>]*>/i)?.[0] ?? '', 'url') ||
      attr((b.match(/<media:content\b[^>]*>/gi) ?? []).find((m) => /medium=["']image|type=["']image/i.test(m) || /\.(jpe?g|png|webp)/i.test(m)) ?? '', 'url') ||
      attr((b.match(/<enclosure\b[^>]*>/gi) ?? []).find((m) => /type=["']image/i.test(m)) ?? '', 'url');
    if (!image) image = decode(decode(unCdata(rawDesc))).match(/<img[^>]+src=["']([^"']+)["']/i)?.[1] ?? '';
    let title = text(tag(b, 'title'));
    const outlet = text(tag(b, 'source')) || feedTitle;
    // Google 뉴스 제목은 "제목 - 언론사"
    if (outlet && title.endsWith(' - ' + outlet)) title = title.slice(0, -(outlet.length + 3));
    let snippet = text(rawDesc);
    if (snippet.startsWith(title)) snippet = snippet.slice(title.length).replace(new RegExp('^\\s*' + outlet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '').trim();
    const date = text(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'));
    const t = Date.parse(date);
    return {
      title,
      link,
      published: Number.isFinite(t) ? new Date(t).toISOString() : '',
      snippet: snippet.slice(0, 500),
      outlet,
      ...(/^https?:\/\//.test(image) ? { image } : {}),
    };
  });
}

function feedUrl(s: Source) {
  if (s.type === 'rss') return s.url!;
  const loc = s.lang === 'en' ? 'hl=en-US&gl=US&ceid=US:en' : 'hl=ko&gl=KR&ceid=KR:ko';
  const days = Math.max(1, Math.ceil(cfg.lookbackHours / 24));
  return `https://news.google.com/rss/search?q=${encodeURIComponent(`${s.query} when:${days}d`)}&${loc}`;
}

async function fetchText(url: string) {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Workdeck-News/1.0', Accept: 'application/rss+xml, application/xml, text/xml, */*' }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) {
      last = e;
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
  }
  throw last;
}

// 화면 CSP 가 바깥 이미지를 막으므로 썸네일은 리포트 폴더에 받아 둔다
async function saveImage(url: string, dir: string) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
    const type = r.headers.get('content-type') ?? '';
    const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /jpe?g/.test(type) ? 'jpg' : '';
    if (!r.ok || !ext) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 2000 || buf.length > 3 * 1024 * 1024) return null; // 1px 추적 이미지나 너무 큰 것은 버림
    const name = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16) + '.' + ext;
    fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'img', name), buf);
    return 'img/' + name;
  } catch {
    return null;
  }
}

/* ---------- Claude 정리 ---------- */

type Story = { category: string; headline: string; summary: string; tags: string[]; refs: number[] };
type Digest = { overview: string; picks: number[]; stories: Story[] };

const SCHEMA = {
  type: 'object',
  properties: {
    overview: { type: 'string', description: '오늘 브리핑 머리말: 가장 중요한 흐름 3~5문장' },
    picks: { type: 'array', items: { type: 'integer' }, description: '꼭 읽어야 할 이야기(stories 의 0부터 시작하는 번호) 최대 3개' },
    stories: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '기사들의 카테고리 이름을 그대로' },
          headline: { type: 'string', description: '한국어 헤드라인 (40자 안쪽)' },
          summary: { type: 'string', description: '한국어 요약 3~5문장. 무슨 일이 있었고 왜 중요한지' },
          tags: { type: 'array', items: { type: 'string' }, description: '키워드 1~4개' },
          refs: { type: 'array', items: { type: 'integer' }, description: '이 이야기에 해당하는 기사 번호들' },
        },
        required: ['category', 'headline', 'summary', 'tags', 'refs'],
      },
    },
  },
  required: ['overview', 'picks', 'stories'],
} as const;

type Collected = FeedItem & { n: number; source: Source };

async function digest(items: Collected[], onStep: (s: string) => void): Promise<{ d: Digest; cost: number }> {
  const bySource = new Map<string, Source>();
  for (const x of items) bySource.set(x.source.id, x.source);
  const focus = [...bySource.values()].filter((s) => s.focus).map((s) => `- ${s.category}: ${s.focus}`);
  const lines = items.map(
    (x) => `[${x.n}] (${x.source.category}) ${x.title}${x.outlet ? ` — ${x.outlet}` : ''}${x.published ? ` · ${x.published.slice(0, 16)}` : ''}${x.snippet ? `\n    ${x.snippet.slice(0, 300)}` : ''}${cfg.deep ? `\n    ${x.link}` : ''}`,
  );
  const prompt = [
    '아래는 사용자가 고른 주제와 피드에서 모은 최근 기사 목록이다. 개인 맞춤 뉴스 브리핑을 만들어라.',
    '- 같은 사건을 다룬 기사들은 하나의 이야기(story)로 묶고 refs 에 번호를 모두 넣는다.',
    '- 카테고리가 다른 기사는 섞지 않는다. 광고·홍보성·내용 없는 기사, 중복은 버려도 된다.',
    '- 영어 기사도 한국어로 쓴다. 제목·요약은 사실만, 과장 없이. 모르는 내용은 지어내지 않는다.',
    '- 이야기는 중요한 순서로, 카테고리마다 많아야 8개.',
    cfg.deep ? '- 중요한 이야기 몇 개는 WebFetch 로 원문을 읽고 더 정확하게 요약해도 된다 (전부 읽지는 말 것).' : '- 제목과 발췌만 보고 정리한다. 여러 언론의 제목을 함께 보면 내용을 더 정확히 알 수 있다.',
    cfg.interests ? `\n사용자 관심사: ${cfg.interests}` : '',
    focus.length ? '카테고리별 관심사:\n' + focus.join('\n') : '',
    '\n기사 목록:',
    ...lines,
  ]
    .filter(Boolean)
    .join('\n');

  onStep('Claude 가 정리하는 중');
  const web = cfg.deep ? ['WebFetch', 'WebSearch'] : [];
  const q = query({
    prompt,
    options: {
      cwd: WORK,
      model: cfg.model || undefined,
      tools: web,
      allowedTools: web,
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      settingSources: [],
      persistSession: false,
      maxTurns: cfg.deep ? 40 : 6,
      outputFormat: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> },
      systemPrompt: '너는 개인 뉴스 편집자다. 주어진 기사 목록을 한국어 브리핑으로 정리하고, 요청한 JSON 형식으로만 답한다.',
      env: cleanEnv(),
    },
  });
  for await (const m of q) {
    if (m.type === 'assistant' && cfg.deep) {
      const used = m.message.content.find((b) => b.type === 'tool_use');
      if (used) onStep('원문 읽는 중');
    }
    if (m.type === 'result') {
      if (m.subtype !== 'success') throw new Error('Claude 정리 실패: ' + m.subtype);
      const d = (m.structured_output ?? JSON.parse(m.result)) as Digest;
      return { d, cost: m.total_cost_usd ?? 0 };
    }
  }
  throw new Error('Claude 가 답하지 않았습니다');
}

/* ---------- 리포트 만들기 ---------- */

type Status = { running: boolean; step?: string; startedAt?: string; error?: string; lastRun?: string };
let status: Status = { running: false };
const setStatus = (s: Partial<Status>) => {
  status = { ...status, ...s };
  broadcast({ type: 'news', status });
};

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const pad = (n: number) => String(n).padStart(2, '0');
const dayId = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

async function build() {
  const now = new Date();
  const id = dayId(now);
  const dir = path.join(REPORTS, id);
  const sources = cfg.sources.filter((s) => s.enabled);
  if (!sources.length) throw new Error('켜진 소스가 없습니다');
  const since = Date.now() - cfg.lookbackHours * 3600_000;

  setStatus({ step: '기사 모으는 중' });
  const errors: string[] = [];
  const all: Collected[] = [];
  const seen = new Set<string>();
  await Promise.all(
    sources.map(async (s) => {
      try {
        const list = parseFeed(await fetchText(feedUrl(s)))
          .filter((x) => x.title && x.link)
          .filter((x) => !x.published || Date.parse(x.published) >= since)
          .slice(0, s.max ?? (s.type === 'topic' ? 15 : 20));
        for (const x of list) all.push({ ...x, n: 0, source: s });
      } catch (e) {
        errors.push(`${s.name}: ${String((e as Error).message ?? e).slice(0, 80)}`);
      }
    }),
  );
  // 같은 기사(주소·제목) 정리, 소스 순서 유지
  const order = new Map(sources.map((s, i) => [s.id, i]));
  all.sort((a, b) => order.get(a.source.id)! - order.get(b.source.id)! || b.published.localeCompare(a.published));
  const items: Collected[] = [];
  for (const x of all) {
    const key = x.link.replace(/[?#].*$/, '') + '|' + x.title.replace(/\s+/g, '').toLowerCase();
    const tkey = x.source.category + '|' + x.title.replace(/\s+/g, '').toLowerCase();
    if (seen.has(key) || seen.has(tkey)) continue;
    seen.add(key);
    seen.add(tkey);
    items.push({ ...x, n: items.length });
  }

  let d: Digest = { overview: '', picks: [], stories: [] };
  let cost = 0;
  if (items.length) ({ d, cost } = await digest(items.slice(0, 200), (step) => setStatus({ step })));

  setStatus({ step: '이미지 받는 중' });
  const tmp = dir + '.tmp-' + process.pid;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const cats = new Set(sources.map((s) => s.category));
  const stories = d.stories
    .map((st, i) => ({ st, i, refs: st.refs.map((n) => items[n]).filter(Boolean) }))
    .filter((x) => x.refs.length);
  const out = await Promise.all(
    stories.map(async ({ st, i, refs }) => {
      const first = refs[0];
      const img = refs.find((r) => r.image)?.image;
      return {
        id: `${id}-${i}`,
        category: cats.has(st.category) ? st.category : first.source.category,
        sourceName: first.outlet || first.source.name,
        kind: 'article',
        title: first.title,
        url: first.link,
        published: refs.map((r) => r.published).filter(Boolean).sort().at(-1) || now.toISOString(),
        headline: st.headline,
        summary: st.summary,
        tags: st.tags.slice(0, 4),
        thumb: img ? await saveImage(img, tmp) : null,
        related: refs.map((r) => ({ title: r.title, url: r.link, source: r.outlet || r.source.name, published: r.published })),
      };
    }),
  );
  const picks = d.picks.map((p) => stories.findIndex((s) => s.i === p)).filter((k) => k >= 0).map((k) => out[k].id);

  const report = {
    id,
    label: `${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일 (${WD[now.getDay()]})`,
    period: { start: new Date(since).toISOString(), end: now.toISOString() },
    partial: false,
    generatedAt: now.toISOString(),
    overview: d.overview,
    picks,
    sources: sources.map((s) => ({ id: s.id, name: s.name, count: items.filter((x) => x.source.id === s.id).length })),
    articles: items.length,
    errors,
    cost,
    items: out,
  };
  fs.writeFileSync(path.join(tmp, 'report.json'), JSON.stringify(report, null, 2));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  return report;
}

async function runNow(why: string) {
  if (status.running) throw Object.assign(new Error('이미 만드는 중입니다'), { status: 409 });
  setStatus({ running: true, step: '시작', startedAt: new Date().toISOString(), error: undefined });
  audit('news_run', { why });
  try {
    const r = await build();
    setStatus({ running: false, step: undefined, lastRun: new Date().toISOString() });
    prune();
    notify({
      title: `📰 ${r.label.replace(/^\d{4}년 /, '')} 뉴스`,
      body: r.items.slice(0, 3).map((x) => x.headline).join(' · ') || '새 기사가 없습니다',
      tag: 'news',
      url: '/?news=' + r.id,
    }).catch(() => {});
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    console.error('뉴스 만들기 실패', e);
    setStatus({ running: false, step: undefined, error: msg, lastRun: new Date().toISOString() });
  }
}

function prune() {
  const cut = dayId(new Date(Date.now() - KEEP_DAYS * 86400_000));
  for (const d of fs.readdirSync(REPORTS)) {
    if (DAY_RE.test(d) ? d < cut : /\.tmp-/.test(d)) fs.rmSync(path.join(REPORTS, d), { recursive: true, force: true });
  }
}

// 1분마다: 예약 시각이 지났는데 오늘 리포트가 없으면 만든다 (PC가 잠들어 있었으면 깨어난 뒤에)
let lastAuto = '';
function tick() {
  const s = cfg.schedule;
  if (!s.enabled || status.running || !cfg.sources.some((x) => x.enabled)) return;
  const now = new Date();
  const id = dayId(now);
  if (lastAuto === id) return;
  if (now.getHours() * 60 + now.getMinutes() < s.hour * 60 + s.minute) return;
  const rep = readJson<{ generatedAt: string }>(path.join(REPORTS, id, 'report.json'));
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), s.hour, s.minute).getTime();
  if (rep && Date.parse(rep.generatedAt) >= due) return;
  lastAuto = id; // 실패해도 하루 한 번만 자동으로 시도
  runNow('schedule');
}

/* ---------- 읽기 ---------- */

type Report = { id: string; label: string; generatedAt: string; picks?: string[]; items: { id: string; thumb?: string | null; headline: string }[] };

function readReports() {
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(REPORTS).filter((d) => DAY_RE.test(d));
  } catch {}
  return dirs
    .map((d) => readJson<Report & Record<string, unknown>>(path.join(REPORTS, d, 'report.json')))
    .filter((r): r is Report & Record<string, unknown> => !!r)
    .sort((a, b) => b.id.localeCompare(a.id));
}

function listReports() {
  return readReports().map((r) => ({
    id: r.id,
    month: r.id.slice(0, 7),
    label: r.label,
    period: r.period,
    generatedAt: r.generatedAt,
    count: r.items.length,
    headlines: r.items.slice(0, 3).map((x) => x.headline),
  }));
}

const publicConfig = () => ({ ...cfg });

export function newsRouter(): Router {
  const r = express.Router();
  setInterval(tick, 60_000).unref();
  setTimeout(tick, 15_000).unref();

  r.get('/', (_req, res) => {
    res.json({ reports: listReports(), status, available: true, hasSources: cfg.sources.some((s) => s.enabled) });
  });

  // 한 달 치 리포트 전체 (ym = 2026-10)
  r.get('/month/:ym', (req, res) => {
    if (!/^\d{4}-\d{2}$/.test(req.params.ym)) return void res.status(404).json({ error: 'not found' });
    res.json({ reports: readReports().filter((x) => x.id.startsWith(req.params.ym)) });
  });

  r.get('/sources', (_req, res) => {
    res.json(publicConfig());
  });

  // 소스 목록과 설정 (보낸 항목만 바꾼다)
  r.put('/sources', (req, res) => {
    const b = req.body ?? {};
    if (b.sources !== undefined) {
      if (!Array.isArray(b.sources)) return void res.status(400).json({ error: 'sources 가 필요합니다' });
      const clean = b.sources.slice(0, 60).map(cleanSource);
      if (clean.some((s: Source | null) => !s)) return void res.status(400).json({ error: '이름이나 주소가 올바르지 않습니다' });
      const ids = new Set<string>();
      for (const s of clean as Source[]) {
        let id = s.id;
        for (let i = 2; ids.has(id); i++) id = `${s.id}-${i}`;
        s.id = id;
        ids.add(id);
      }
      cfg.sources = clean as Source[];
    }
    if (b.schedule && typeof b.schedule === 'object') {
      cfg.schedule = {
        enabled: b.schedule.enabled !== false,
        hour: Math.min(23, Math.max(0, Math.floor(Number(b.schedule.hour ?? cfg.schedule.hour)) || 0)),
        minute: Math.min(59, Math.max(0, Math.floor(Number(b.schedule.minute ?? cfg.schedule.minute)) || 0)),
      };
      lastAuto = '';
    }
    if (b.lookbackHours !== undefined) cfg.lookbackHours = Math.min(168, Math.max(6, Math.floor(Number(b.lookbackHours)) || 24));
    if (b.deep !== undefined) cfg.deep = !!b.deep;
    if (b.interests !== undefined) cfg.interests = str(b.interests, 300);
    if (b.model !== undefined && /^[\w.\-[\]]{0,60}$/.test(String(b.model))) cfg.model = String(b.model);
    saveConfig();
    audit('news_config', { sources: cfg.sources.length });
    res.json({ ok: true, ...publicConfig() });
  });

  // 지금 만들기: 오늘 브리핑을 새로 만든다 (이미 있으면 바꿈)
  r.post('/run', (_req, res) => {
    if (status.running) return void res.status(409).json({ error: '이미 만드는 중입니다' });
    if (!cfg.sources.some((s) => s.enabled)) return void res.status(400).json({ error: '먼저 주제나 피드를 추가하세요' });
    runNow('manual');
    res.json({ ok: true });
  });

  // 소스 미리 보기: 지금 이 주제·피드에서 어떤 기사가 잡히는지
  r.post('/preview', async (req, res) => {
    const s = cleanSource(req.body ?? {});
    if (!s) return void res.status(400).json({ error: '이름이나 주소가 올바르지 않습니다' });
    try {
      const list = parseFeed(await fetchText(feedUrl(s))).filter((x) => x.title).slice(0, 8);
      res.json({ items: list.map((x) => ({ title: x.title, outlet: x.outlet, published: x.published })) });
    } catch (e) {
      res.status(400).json({ error: '피드를 읽지 못했습니다: ' + String((e as Error).message ?? e) });
    }
  });

  r.delete('/:id', (req, res) => {
    if (!DAY_RE.test(req.params.id)) return void res.status(404).json({ error: 'not found' });
    fs.rmSync(path.join(REPORTS, req.params.id), { recursive: true, force: true });
    res.json({ ok: true });
  });

  r.get('/:id', (req, res) => {
    if (!DAY_RE.test(req.params.id)) return void res.status(404).json({ error: 'not found' });
    const rep = readJson<Report>(path.join(REPORTS, req.params.id, 'report.json'));
    if (!rep) return void res.status(404).json({ error: '리포트가 없습니다' });
    res.json(rep);
  });

  r.get('/:id/img/:file', (req, res) => {
    const { id, file } = req.params;
    if (!DAY_RE.test(id) || !/^[\w.-]+\.(jpg|png|webp)$/.test(file)) return void res.status(404).end();
    res.setHeader('Cache-Control', 'private, max-age=604800');
    res.sendFile(path.join(REPORTS, id, 'img', file), (err) => err && !res.headersSent && res.status(404).end());
  });

  return r;
}
