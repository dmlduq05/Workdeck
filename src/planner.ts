// 플래너: 할 일 · 일정(반복·알림) · 노트. data/planner.json 하나에 보관하고 메모리에 캐시한다.
// 바뀌면 SSE {type:'planner'} 로 열린 화면을 새로 그리게 하고, 일정 알림은 1분마다 확인해 웹 푸시로 보낸다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import type { Router, Request, Response } from 'express';
import { config } from './config.ts';
import { notify } from './push.ts';
import { broadcast } from './claude.ts';

const COLORS = ['accent', 'blue', 'green', 'amber', 'red', 'violet'] as const;
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;
type Color = (typeof COLORS)[number];
type Repeat = (typeof REPEATS)[number];

export type Todo = { id: string; title: string; done: boolean; due?: string; priority?: 0 | 1 | 2; note?: string; createdAt: number; doneAt?: number };
export type PlanEvent = {
  id: string; title: string; date: string; endDate?: string; start?: string; end?: string; allDay: boolean;
  color?: Color; note?: string; repeat?: Repeat; remind?: number | null; createdAt: number; updatedAt: number;
};
export type Note = { id: string; title: string; body: string; pinned: boolean; color?: Color; createdAt: number; updatedAt: number };
type Data = { todos: Todo[]; events: PlanEvent[]; notes: Note[]; sent: Record<string, number> };

const FILE = path.join(config.dataDir, 'planner.json');
const LIMIT = { title: 200, note: 5000, body: 200_000, items: 5000 };

/* ---------- 저장 ---------- */

let data: Data = load();
function load(): Data {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { todos: d.todos ?? [], events: d.events ?? [], notes: d.notes ?? [], sent: d.sent ?? {} };
  } catch {
    return { todos: [], events: [], notes: [], sent: {} };
  }
}
// 쓰다가 꺼져도 파일이 깨지지 않게 임시 파일에 쓰고 바꿔치기한다.
function save() {
  const tmp = FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, FILE);
}
function changed() {
  save();
  broadcast({ type: 'planner' });
}

/* ---------- 날짜 ---------- */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = 86_400_000;
// 날짜 계산은 UTC 자정 기준 숫자로 (서머타임·시간대 영향 없이)
const toDay = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const fromDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const validDate = (s: unknown): s is string => typeof s === 'string' && DATE_RE.test(s) && fromDay(toDay(s)) === s;
const localToday = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// 반복 일정을 [from, to] 안의 실제 날짜들로 펼친다. occ = 그 회차의 시작일, occEnd = 끝나는 날
export function expand(ev: PlanEvent, from: string, to: string) {
  const start = toDay(ev.date);
  const span = ev.endDate && ev.endDate > ev.date ? (toDay(ev.endDate) - start) / DAY : 0;
  const lo = toDay(from) - span * DAY; // 여러 날 일정은 시작이 범위 앞이어도 걸칠 수 있다
  const hi = toDay(to);
  const out: (PlanEvent & { occ: string; occEnd: string })[] = [];
  const add = (t: number) => {
    if (t >= lo && t <= hi && t >= start) out.push({ ...ev, occ: fromDay(t), occEnd: fromDay(t + span * DAY) });
  };
  const rep = ev.repeat ?? 'none';
  if (rep === 'none') add(start);
  else if (rep === 'daily' || rep === 'weekly') {
    const step = rep === 'daily' ? DAY : 7 * DAY;
    let t = start;
    if (t < lo) t += Math.ceil((lo - t) / step) * step;
    for (; t <= hi && out.length < 400; t += step) add(t);
  } else {
    const y0 = +ev.date.slice(0, 4);
    const m0 = +ev.date.slice(5, 7) - 1;
    const d0 = +ev.date.slice(8, 10);
    const yHi = new Date(hi).getUTCFullYear();
    const yLo = new Date(lo).getUTCFullYear();
    if (rep === 'yearly') {
      for (let y = Math.max(y0, yLo); y <= yHi; y++) {
        const t = Date.UTC(y, m0, d0);
        if (new Date(t).getUTCDate() === d0) add(t); // 2월 29일은 윤년에만
      }
    } else {
      let k = Math.max(0, (yLo - y0) * 12 + (new Date(lo).getUTCMonth() - m0) - 1);
      for (; out.length < 400; k++) {
        const t = Date.UTC(y0, m0 + k, d0);
        if (t > hi) break;
        if (new Date(t).getUTCDate() === d0) add(t); // 31일이 없는 달은 건너뛴다
      }
    }
  }
  return out;
}

/* ---------- 입력 정리 ---------- */

class Bad extends Error {}
const str = (v: unknown, max: number, name: string) => {
  const s = String(v ?? '').trim();
  if (s.length > max) throw new Bad(`${name}이(가) 너무 깁니다 (${max}자까지)`);
  return s;
};
const id = () => crypto.randomBytes(8).toString('base64url');
const has = (b: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(b, k);

function cleanTodo(b: Record<string, unknown>, cur?: Todo): Todo {
  const t: Todo = cur ? { ...cur } : { id: id(), title: '', done: false, createdAt: Date.now() };
  if (!cur || has(b, 'title')) t.title = str(b.title, LIMIT.title, '제목');
  if (!t.title) throw new Bad('제목을 입력하세요');
  if (has(b, 'done')) {
    const done = !!b.done;
    if (done && !t.done) t.doneAt = Date.now();
    if (!done) delete t.doneAt;
    t.done = done;
  }
  if (has(b, 'due')) {
    if (b.due == null || b.due === '') delete t.due;
    else if (validDate(b.due)) t.due = b.due;
    else throw new Bad('날짜 형식이 올바르지 않습니다');
  }
  if (has(b, 'priority')) {
    const p = Number(b.priority);
    if (p === 1 || p === 2) t.priority = p;
    else delete t.priority;
  }
  if (has(b, 'note')) {
    const n = str(b.note, LIMIT.note, '메모');
    if (n) t.note = n;
    else delete t.note;
  }
  return t;
}

function cleanEvent(b: Record<string, unknown>, cur?: PlanEvent): PlanEvent {
  const now = Date.now();
  const e: PlanEvent = cur ? { ...cur, updatedAt: now } : { id: id(), title: '', date: '', allDay: true, createdAt: now, updatedAt: now };
  if (!cur || has(b, 'title')) e.title = str(b.title, LIMIT.title, '제목');
  if (!e.title) throw new Bad('제목을 입력하세요');
  if (!cur || has(b, 'date')) {
    if (!validDate(b.date)) throw new Bad('날짜가 올바르지 않습니다');
    e.date = b.date;
  }
  if (has(b, 'endDate')) {
    if (b.endDate == null || b.endDate === '') delete e.endDate;
    else if (validDate(b.endDate)) e.endDate = b.endDate;
    else throw new Bad('끝나는 날짜가 올바르지 않습니다');
  }
  if (e.endDate && e.endDate <= e.date) delete e.endDate;
  if (e.endDate && toDay(e.endDate) - toDay(e.date) > 366 * DAY) throw new Bad('일정이 너무 깁니다 (1년까지)');
  if (has(b, 'allDay')) e.allDay = !!b.allDay;
  for (const k of ['start', 'end'] as const) {
    if (!has(b, k)) continue;
    const v = b[k];
    if (v == null || v === '') delete e[k];
    else if (typeof v === 'string' && TIME_RE.test(v)) e[k] = v;
    else throw new Bad('시간 형식이 올바르지 않습니다');
  }
  if (!e.allDay && !e.start) e.allDay = true;
  if (e.allDay) {
    delete e.start;
    delete e.end;
  }
  if (has(b, 'color')) {
    if (COLORS.includes(b.color as Color)) e.color = b.color as Color;
    else delete e.color;
  }
  if (has(b, 'repeat')) {
    if (REPEATS.includes(b.repeat as Repeat) && b.repeat !== 'none') e.repeat = b.repeat as Repeat;
    else delete e.repeat;
  }
  if (has(b, 'remind')) {
    const r = Number(b.remind);
    if (b.remind == null || b.remind === '' || !Number.isFinite(r) || r < 0) e.remind = null;
    else e.remind = Math.min(10_080, Math.round(r)); // 최대 1주 전
  }
  if (has(b, 'note')) {
    const n = str(b.note, LIMIT.note, '메모');
    if (n) e.note = n;
    else delete e.note;
  }
  return e;
}

function cleanNote(b: Record<string, unknown>, cur?: Note): Note {
  const now = Date.now();
  const n: Note = cur ? { ...cur } : { id: id(), title: '', body: '', pinned: false, createdAt: now, updatedAt: now };
  let touched = !cur;
  if (has(b, 'title')) {
    n.title = str(b.title, LIMIT.title, '제목');
    touched = true;
  }
  if (has(b, 'body')) {
    const body = String(b.body ?? '');
    if (body.length > LIMIT.body) throw new Bad('노트가 너무 깁니다');
    n.body = body;
    touched = true;
  }
  if (has(b, 'pinned')) n.pinned = !!b.pinned;
  if (has(b, 'color')) {
    if (COLORS.includes(b.color as Color)) n.color = b.color as Color;
    else delete n.color;
  }
  if (touched) n.updatedAt = now; // 고정·색만 바꾼 것은 "수정"으로 치지 않는다
  return n;
}

/* ---------- 알림 ---------- */

const afterText = (m: number) => {
  if (m === 0) return '지금 시작';
  if (m % 1440 === 0) return `${m / 1440}일 후`;
  if (m >= 60 && m % 60 === 0) return `${m / 60}시간 후`;
  return `${m}분 후`;
};

let lastCheck = Date.now() - 60_000;
export function checkReminders() {
  const now = Date.now();
  const since = Math.max(lastCheck, now - 5 * 60_000); // 서버가 잠깐 멈췄어도 5분 넘게 지난 알림은 보내지 않는다
  lastCheck = now;
  // 알림은 길어야 1주 전이므로 오늘 앞뒤로만 펼친다
  const from = localToday(-1);
  const to = localToday(8);
  let dirty = false;
  for (const ev of data.events) {
    if (ev.remind == null) continue;
    for (const o of expand(ev, from, to)) {
      const [hh, mm] = (ev.allDay ? '09:00' : ev.start || '09:00').split(':').map(Number);
      const startAt = new Date(+o.occ.slice(0, 4), +o.occ.slice(5, 7) - 1, +o.occ.slice(8, 10), hh, mm).getTime();
      const fireAt = startAt - ev.remind * 60_000;
      if (fireAt <= since || fireAt > now) continue;
      const key = `${ev.id}@${o.occ}@${ev.remind}`;
      if (data.sent[key]) continue;
      data.sent[key] = now;
      dirty = true;
      const time = ev.allDay ? '하루 종일' : ev.start;
      notify({
        title: `📅 ${ev.title}`,
        body: `${time} · ${afterText(ev.remind)}`,
        tag: 'event-' + ev.id,
        url: `/?tab=plan&date=${o.occ}`,
      }).catch(() => {});
    }
  }
  // 보낸 기록은 열흘이 지나면 지운다
  for (const [k, t] of Object.entries(data.sent)) {
    if (now - t > 10 * DAY) {
      delete data.sent[k];
      dirty = true;
    }
  }
  if (dirty) save();
}

/* ---------- 라우터 ---------- */

type Kind = 'todos' | 'events' | 'notes';
const cleaners = { todos: cleanTodo, events: cleanEvent, notes: cleanNote } as const;
const pub = () => ({ todos: data.todos, events: data.events, notes: data.notes });

function fail(res: Response, e: unknown) {
  if (e instanceof Bad) res.status(400).json({ error: e.message });
  else {
    console.error('planner', e);
    res.status(500).json({ error: '저장하지 못했습니다' });
  }
}

let timer: NodeJS.Timeout | null = null;
export function plannerRouter(): Router {
  const r = express.Router();
  if (!timer) {
    timer = setInterval(checkReminders, 60_000);
    timer.unref();
  }

  r.get('/', (_req, res) => res.json(pub()));

  // 기간 안의 일정 (반복은 회차마다 펼쳐서). from/to = YYYY-MM-DD, 최대 400일
  r.get('/range', (req, res) => {
    const { from, to } = req.query;
    if (!validDate(from) || !validDate(to) || to < from || toDay(to) - toDay(from) > 400 * DAY) {
      return void res.status(400).json({ error: '기간이 올바르지 않습니다' });
    }
    const events = data.events
      .flatMap((e) => expand(e, from, to))
      .sort((a, b) => a.occ.localeCompare(b.occ) || Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? ''));
    res.json({ from, to, events });
  });

  // 완료한 할 일 모두 지우기
  r.post('/todos/clear-done', (_req, res) => {
    const before = data.todos.length;
    data.todos = data.todos.filter((t) => !t.done);
    if (data.todos.length !== before) changed();
    res.json({ ok: true, removed: before - data.todos.length });
  });

  for (const kind of ['todos', 'events', 'notes'] as Kind[]) {
    const clean = cleaners[kind] as (b: Record<string, unknown>, cur?: unknown) => { id: string };
    const list = () => data[kind] as { id: string }[];
    const body = (req: Request) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    r.post('/' + kind, (req, res) => {
      try {
        if (list().length >= LIMIT.items) throw new Bad('항목이 너무 많습니다');
        const item = clean(body(req));
        list().push(item);
        changed();
        res.json(item);
      } catch (e) {
        fail(res, e);
      }
    });

    r.patch(`/${kind}/:id`, (req, res) => {
      const i = list().findIndex((x) => x.id === req.params.id);
      if (i < 0) return void res.status(404).json({ error: '찾을 수 없습니다' });
      try {
        const item = clean(body(req), list()[i]);
        item.id = list()[i].id;
        list()[i] = item;
        changed();
        res.json(item);
      } catch (e) {
        fail(res, e);
      }
    });

    r.delete(`/${kind}/:id`, (req, res) => {
      const i = list().findIndex((x) => x.id === req.params.id);
      if (i < 0) return void res.status(404).json({ error: '찾을 수 없습니다' });
      list().splice(i, 1);
      changed();
      res.json({ ok: true });
    });
  }

  return r;
}
