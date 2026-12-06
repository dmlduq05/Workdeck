// 일정 탭: 달력(월 보기 · 날짜별 일정) | 할 일. 일정 편집 화면(plan-edit), 할 일 편집 시트.
// 데이터는 서버 /api/planner (data/planner.json). 다른 기기에서 바꾸면 SSE 'planner' 로 다시 받는다.
import { $, el, icon, iconButton, api, toast, toastError, store, sheet, closeSheet, confirmSheet } from './core.js';
import { registerView, setHeader, push, back, goTab, currentView } from './nav.js';
import { skeletonRows, pullToRefresh, swipeRow, whenSwipeIdle } from './fx.js';
import { holidayOf } from './holidays.js';

/* ---------- 날짜 도구 ---------- */

export const WD = ['일', '월', '화', '수', '목', '금', '토'];
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = () => ymd(new Date());
export const parseDay = (s) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
export const addDays = (s, n) => {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
export const dayLabel = (s) => {
  const d = parseDay(s);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
};
const shortDay = (s) => {
  const d = parseDay(s);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return (sameYear ? '' : d.getFullYear() + '. ') + `${d.getMonth() + 1}월 ${d.getDate()}일`;
};
// '15:30' → '오후 3:30'
export function hm(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${pad(m)}`;
}

export const COLORS = [['accent', '기본'], ['blue', '파랑'], ['green', '초록'], ['amber', '노랑'], ['red', '빨강'], ['violet', '보라']];
const REMINDS = [[null, '없음'], [0, '정시'], [10, '10분 전'], [30, '30분 전'], [60, '1시간 전'], [1440, '하루 전']];
const REPEATS = [['none', '안 함'], ['daily', '매일'], ['weekly', '매주'], ['monthly', '매월'], ['yearly', '매년']];
const REPEAT_LABEL = { daily: '매일', weekly: '매주', monthly: '매월', yearly: '매년' };
const PRIORITY = [[0, '보통'], [1, '중요'], [2, '긴급']];

/* ---------- 데이터 ---------- */

export const P = { data: null, error: null };
const subs = new Set();
export const onPlanner = (fn) => subs.add(fn);
const emit = () => subs.forEach((f) => f());
const rangeCache = new Map();
let inflight = null;

export function loadPlanner() {
  inflight ??= api('/api/planner')
    .then((d) => {
      P.data = d;
      P.error = null;
      rangeCache.clear();
      emit();
      return d;
    })
    .catch((e) => {
      P.error = e;
      throw e;
    })
    .finally(() => (inflight = null));
  return inflight;
}

// 기간 안의 일정 (반복은 회차별로 펼친 것, occ = 그 회차 시작일)
export function fetchRange(from, to) {
  const k = from + '|' + to;
  if (!rangeCache.has(k)) {
    rangeCache.set(k, api(`/api/planner/range?from=${from}&to=${to}`).then((d) => d.events).catch((e) => {
      rangeCache.delete(k);
      throw e;
    }));
  }
  return rangeCache.get(k);
}

export async function savePlan(kind, id, body) {
  const item = await api(id ? `/api/planner/${kind}/${id}` : `/api/planner/${kind}`, { method: id ? 'PATCH' : 'POST', body });
  if (P.data) {
    const list = P.data[kind];
    const i = list.findIndex((x) => x.id === item.id);
    if (i >= 0) list[i] = item;
    else list.push(item);
  }
  if (kind === 'events') rangeCache.clear();
  emit();
  return item;
}

export async function removePlan(kind, id) {
  await api(`/api/planner/${kind}/${id}`, { method: 'DELETE' });
  if (P.data) P.data[kind] = P.data[kind].filter((x) => x.id !== id);
  if (kind === 'events') rangeCache.clear();
  emit();
}

// 다른 기기·탭에서 바뀌었다 (main.js 가 SSE 를 받아 알려 준다)
let sseTimer = 0;
window.addEventListener('pcr-planner', () => {
  clearTimeout(sseTimer);
  sseTimer = setTimeout(() => loadPlanner().catch(() => {}), 250);
});

/* ---------- 공용 조각 ---------- */

export const colorOf = (x) => x?.color || 'accent';

// 한 날짜의 일정 줄 (홈 카드 · 달력 아래 목록)
export function eventRow(o, day) {
  const row = el('button', 'row pl-ev');
  const time = el('span', 'pl-ev-time');
  const multi = o.occEnd && o.occEnd !== o.occ;
  if (o.allDay || (multi && day && day !== o.occ)) time.appendChild(el('b', null, '종일'));
  else {
    time.appendChild(el('b', null, hm(o.start)));
    if (o.end) time.appendChild(el('span', null, hm(o.end)));
  }
  row.append(time, el('span', 'pl-ev-bar c-' + colorOf(o)));
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title', o.title));
  const bits = [];
  if (multi) bits.push(`${shortDay(o.occ)} – ${shortDay(o.occEnd)}`);
  if (o.repeat) bits.push(REPEAT_LABEL[o.repeat]);
  if (o.remind != null) bits.push('🔔 ' + (REMINDS.find((r) => r[0] === o.remind)?.[1] ?? o.remind + '분 전'));
  if (o.note) bits.push(o.note.split('\n')[0]);
  if (bits.length) main.appendChild(el('span', 'row-sub', bits.join(' · ')));
  row.appendChild(main);
  row.onclick = () => push('plan-edit', { id: o.id });
  return row;
}

export function dueLabel(due) {
  if (!due) return '';
  const t = todayStr();
  if (due === t) return '오늘';
  if (due === addDays(t, 1)) return '내일';
  if (due < t) return '지남 · ' + shortDay(due);
  return shortDay(due) + ` (${WD[parseDay(due).getDay()]})`;
}

export function sortTodos(list) {
  return [...list].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.due || '9999').localeCompare(b.due || '9999') || a.createdAt - b.createdAt);
}

// 할 일 한 줄: 동그라미를 누르면 완료(애니메이션 뒤 저장), 줄을 누르면 편집
export function todoRow(t, { swipe = true } = {}) {
  const row = el('div', 'row pl-todo tap' + (t.done ? ' done' : '') + (t.priority ? ' p' + t.priority : ''));
  const check = el('button', 'pl-check');
  check.setAttribute('aria-label', t.done ? '완료 취소' : '완료');
  const ring = el('span', 'pl-ring');
  ring.appendChild(icon('check'));
  check.appendChild(ring);
  check.onclick = (e) => {
    e.stopPropagation();
    if (row.classList.contains('checking')) return;
    row.classList.add('checking');
    row.classList.toggle('done', !t.done);
    if (!t.done && navigator.vibrate) navigator.vibrate(8);
    setTimeout(() => savePlan('todos', t.id, { done: !t.done }).catch((err) => {
      row.classList.remove('checking');
      row.classList.toggle('done', t.done);
      toastError(err);
    }), t.done ? 120 : 420);
  };
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title wrap', t.title));
  const sub = el('span', 'row-sub');
  if (t.priority) sub.appendChild(el('span', 'pl-prio p' + t.priority, t.priority === 2 ? '긴급' : '중요'));
  if (t.due) sub.appendChild(el('span', 'pl-due' + (!t.done && t.due < todayStr() ? ' late' : t.due === todayStr() ? ' today' : ''), dueLabel(t.due)));
  if (t.note) {
    const n = el('span', 'pl-note-hint');
    n.append(icon('snippet'), document.createTextNode(t.note.split('\n')[0]));
    sub.appendChild(n);
  }
  if (sub.childNodes.length) main.appendChild(sub);
  row.append(check, main);
  row.onclick = () => editTodo(t);
  if (!swipe) return row;
  return swipeRow(row, [{ label: '삭제', icon: 'trash', tone: 'red', onClick: () => removePlan('todos', t.id).catch(toastError) }]);
}

// 선택 버튼 묶음 (색·반복·알림·중요도 등): 하나를 고르면 onPick
function options(list, cur, onPick, cls = '') {
  const box = el('div', 'pl-opts ' + cls);
  for (const [v, label] of list) {
    const b = el('button', 'pl-opt' + (v === cur ? ' on' : ''), label);
    b.type = 'button';
    b.onclick = () => {
      box.querySelectorAll('.pl-opt').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onPick(v);
    };
    box.appendChild(b);
  }
  return box;
}

function swatches(cur, onPick) {
  const box = el('div', 'pl-swatches');
  for (const [v, label] of COLORS) {
    const b = el('button', 'pl-swatch c-' + v + (v === (cur || 'accent') ? ' on' : ''));
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.appendChild(icon('check'));
    b.onclick = () => {
      box.querySelectorAll('.pl-swatch').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onPick(v);
    };
    box.appendChild(b);
  }
  return box;
}
export { swatches as colorSwatches };

function switchBtn(on, onToggle) {
  const b = el('button', 'switch' + (on ? ' on' : ''));
  b.type = 'button';
  b.setAttribute('role', 'switch');
  b.appendChild(el('i'));
  b.onclick = () => {
    on = !on;
    b.classList.toggle('on', on);
    onToggle(on);
  };
  return b;
}

const field = (label, child) => {
  const f = el('div', 'pl-field');
  f.appendChild(el('div', 'pl-label', label));
  f.appendChild(child);
  return f;
};

/* ---------- 할 일 편집 시트 ---------- */

export async function editTodo(t) {
  const f = { title: t.title, due: t.due || '', priority: t.priority || 0, note: t.note || '' };
  const body = el('div', 'pl-sheet');
  const title = el('input', 'input');
  title.value = f.title;
  title.maxLength = 200;
  title.placeholder = '할 일';
  title.oninput = () => (f.title = title.value);
  body.appendChild(title);

  const due = el('input', 'input pl-date');
  due.type = 'date';
  due.value = f.due;
  const quick = el('div', 'pl-opts');
  const t0 = todayStr();
  const QUICK = [[t0, '오늘'], [addDays(t0, 1), '내일'], [addDays(t0, 7), '다음 주'], ['', '없음']];
  const drawQuick = () => quick.querySelectorAll('.pl-opt').forEach((b, i) => b.classList.toggle('on', QUICK[i][0] === f.due));
  for (const [v, label] of QUICK) {
    const b = el('button', 'pl-opt', label);
    b.type = 'button';
    b.onclick = () => {
      f.due = v;
      due.value = v;
      drawQuick();
    };
    quick.appendChild(b);
  }
  drawQuick();
  due.onchange = () => {
    f.due = due.value;
    drawQuick();
  };
  const dueBox = el('div', 'pl-stack');
  dueBox.append(quick, due);
  body.appendChild(field('마감일', dueBox));
  body.appendChild(field('중요도', options(PRIORITY, f.priority, (v) => (f.priority = v))));
  const note = el('textarea', 'input pl-textarea');
  note.rows = 3;
  note.maxLength = 5000;
  note.placeholder = '메모';
  note.value = f.note;
  note.oninput = () => (f.note = note.value);
  body.appendChild(field('메모', note));

  const r = await sheet({
    title: '할 일 편집',
    body,
    actions: [
      { label: '삭제', kind: 'danger-soft', value: 'delete' },
      { label: '저장', kind: 'primary', value: 'save' },
    ],
  });
  try {
    if (r === 'delete') await removePlan('todos', t.id);
    else if (r === 'save') {
      if (!f.title.trim()) return toast('제목을 입력하세요', 'err');
      await savePlan('todos', t.id, { title: f.title, due: f.due || null, priority: f.priority, note: f.note });
    }
  } catch (e) {
    toastError(e);
  }
}

/* ---------- 일정 탭 ---------- */

const now0 = new Date();
const C = {
  mode: store.get('planMode', 'cal'), // 'cal' | 'todo'
  y: now0.getFullYear(),
  m: now0.getMonth(),
  sel: todayStr(),
  slide: '', // 달 넘김 애니메이션 방향
  draft: '', // 할 일 입력창
  draftDue: '', // '' | 'today' | 'tomorrow'
  doneOpen: store.get('planDoneOpen', false),
};

// 알림·홈에서 열기: date 를 주면 그 날로
export function openPlan(date, mode = 'cal') {
  C.mode = mode;
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    C.sel = date;
    const d = parseDay(date);
    C.y = d.getFullYear();
    C.m = d.getMonth();
  }
  goTab('plan');
  if (currentView() === 'plan') renderPlan();
}

function planHeader() {
  const add = iconButton('plus', C.mode === 'cal' ? '일정 추가' : '할 일 추가', () => {
    if (C.mode === 'cal') push('plan-edit', { date: C.sel });
    else $('#pl-todo-input')?.focus();
  });
  setHeader({ title: '일정', actions: [add] });
}

function renderPlan() {
  const box = $('#plan');
  if (!box) return;
  planHeader();
  const focused = document.activeElement?.id === 'pl-todo-input';
  const seg = el('div', 'segmented pl-seg');
  for (const [v, label] of [['cal', '달력'], ['todo', '할 일']]) {
    const b = el('button', C.mode === v ? 'active' : '', label);
    b.onclick = () => {
      if (C.mode === v) return;
      C.mode = v;
      store.set('planMode', v);
      renderPlan();
    };
    seg.appendChild(b);
  }
  const body = el('div', 'pl-body');
  box.replaceChildren(seg, body);
  if (C.mode === 'cal') renderCalendar(body);
  else renderTodos(body);
  if (focused) $('#pl-todo-input')?.focus();
}

/* ---------- 달력 ---------- */

function monthGrid() {
  const first = new Date(C.y, C.m, 1);
  const days = new Date(C.y, C.m + 1, 0).getDate();
  const rows = Math.ceil((first.getDay() + days) / 7);
  const from = ymd(new Date(C.y, C.m, 1 - first.getDay()));
  return { from, to: addDays(from, rows * 7 - 1), n: rows * 7 };
}

function shiftMonth(d) {
  const t = new Date(C.y, C.m + d, 1);
  C.y = t.getFullYear();
  C.m = t.getMonth();
  const today = todayStr();
  C.sel = today.slice(0, 7) === ymd(t).slice(0, 7) ? today : ymd(t);
  C.slide = d > 0 ? 'next' : 'prev';
  renderPlan();
}

function renderCalendar(body) {
  const { from, to, n } = monthGrid();
  const today = todayStr();
  const wrap = el('div', 'pl-cal-layout');
  const cal = el('div', 'pl-cal');

  const head = el('div', 'pl-cal-head');
  head.appendChild(iconButton('back', '이전 달', () => shiftMonth(-1)));
  head.appendChild(el('div', 'pl-cal-title', `${C.y}년 ${C.m + 1}월`));
  head.appendChild(iconButton('chevron', '다음 달', () => shiftMonth(1)));
  const tb = el('button', 'btn soft sm pl-today-btn', '오늘');
  tb.onclick = () => {
    const t = new Date();
    const d = (t.getFullYear() - C.y) * 12 + t.getMonth() - C.m;
    C.sel = todayStr();
    if (d) shiftMonth(d);
    else renderPlan();
  };
  head.appendChild(tb);
  cal.appendChild(head);

  const wk = el('div', 'pl-wk');
  WD.forEach((w, i) => wk.appendChild(el('span', i === 0 ? 'sun' : i === 6 ? 'sat' : '', w)));
  cal.appendChild(wk);

  const grid = el('div', 'pl-grid' + (C.slide ? ' slide-' + C.slide : ''));
  C.slide = '';
  const cells = new Map();
  for (let i = 0; i < n; i++) {
    const d = addDays(from, i);
    const dt = parseDay(d);
    const hol = holidayOf(d);
    const cls = ['pl-day'];
    if (dt.getMonth() !== C.m) cls.push('out');
    if (dt.getDay() === 0 || hol) cls.push('sun');
    else if (dt.getDay() === 6) cls.push('sat');
    if (d === today) cls.push('today');
    if (d === C.sel) cls.push('sel');
    const c = el('button', cls.join(' '));
    c.setAttribute('aria-label', dayLabel(d) + (hol ? ' ' + hol : ''));
    const num = el('span', 'pl-num', String(dt.getDate()));
    c.appendChild(num);
    if (hol) c.appendChild(el('span', 'pl-hol', hol));
    const evs = el('span', 'pl-evs');
    c.appendChild(evs);
    c.onclick = () => {
      if (C.sel === d) return;
      C.sel = d;
      if (dt.getMonth() !== C.m) {
        C.slide = dt < new Date(C.y, C.m, 1) ? 'prev' : 'next';
        C.y = dt.getFullYear();
        C.m = dt.getMonth();
        return renderPlan();
      }
      grid.querySelectorAll('.pl-day.sel').forEach((x) => x.classList.remove('sel'));
      c.classList.add('sel');
      drawAgenda();
    };
    cells.set(d, evs);
    grid.appendChild(c);
  }
  // 좌우로 밀어서 달 넘기기
  let x0 = null;
  let y0 = 0;
  grid.addEventListener('touchstart', (e) => {
    x0 = e.touches.length === 1 && e.touches[0].clientX > 24 ? e.touches[0].clientX : null;
    y0 = e.touches[0].clientY;
  }, { passive: true });
  grid.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
  });
  cal.appendChild(grid);
  wrap.appendChild(cal);

  const agenda = el('div', 'pl-agenda');
  wrap.appendChild(agenda);
  body.appendChild(wrap);

  let byDay = null;
  function drawAgenda() {
    const d = C.sel;
    const hol = holidayOf(d);
    const head = el('div', 'pl-ag-head');
    const t = el('div', 'pl-ag-title');
    t.appendChild(el('span', null, d === todayStr() ? '오늘 · ' + dayLabel(d) : dayLabel(d)));
    if (hol) t.appendChild(el('span', 'pl-hol-pill', hol));
    head.appendChild(t);
    const add = el('button', 'btn soft sm');
    add.append(icon('plus'), document.createTextNode('일정'));
    add.onclick = () => push('plan-edit', { date: d });
    head.appendChild(add);
    const list = el('div', 'group pl-ag-list');
    if (!byDay) list.appendChild(skeletonRows(2, false));
    else {
      const evs = byDay.get(d) || [];
      for (const o of evs) list.appendChild(eventRow(o, d));
      const todos = sortTodos((P.data?.todos || []).filter((x) => x.due === d && !x.done));
      for (const x of todos) list.appendChild(todoRow(x, { swipe: false }));
      if (!evs.length && !todos.length) {
        const empty = el('button', 'row pl-empty');
        empty.append(el('span', 'pl-empty-ic'), el('span', null, '일정이 없어요 · 눌러서 추가'));
        empty.firstChild.appendChild(icon('calendar'));
        empty.onclick = () => push('plan-edit', { date: d });
        list.appendChild(empty);
      }
    }
    agenda.replaceChildren(head, list);
  }
  drawAgenda();

  fetchRange(from, to).then((events) => {
    byDay = new Map();
    for (const o of events) {
      for (let d = o.occ < from ? from : o.occ; d <= o.occEnd && d <= to; d = addDays(d, 1)) {
        if (!byDay.has(d)) byDay.set(d, []);
        byDay.get(d).push(o);
      }
    }
    // 여러 날 일정 → 하루 종일 → 시간 순
    const rank = (o) => (o.occEnd !== o.occ ? 0 : o.allDay ? 1 : 2);
    for (const list of byDay.values()) list.sort((a, b) => rank(a) - rank(b) || (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title));
    for (const [d, list] of byDay) {
      const box = cells.get(d);
      if (!box) continue;
      const max = list.length > 3 ? 2 : 3;
      for (const o of list.slice(0, max)) {
        const b = el('span', 'pl-chip c-' + colorOf(o) + (o.occ < d ? ' cont-l' : '') + (o.occEnd > d ? ' cont-r' : ''), o.title);
        box.appendChild(b);
      }
      if (list.length > max) box.appendChild(el('span', 'pl-more', '+' + (list.length - max)));
    }
    drawAgenda();
  }).catch((e) => {
    byDay = new Map();
    drawAgenda();
    toastError(e);
  });
}

/* ---------- 할 일 ---------- */

function renderTodos(body) {
  const todos = P.data?.todos;
  // 입력줄: 할 일 + 마감(없음 → 오늘 → 내일 순서로 바뀌는 칩) + 추가
  const bar = el('form', 'pl-addbar');
  const input = el('input', 'pl-add-input');
  input.id = 'pl-todo-input';
  input.placeholder = '할 일 추가';
  input.maxLength = 200;
  input.enterKeyHint = 'done';
  input.autocomplete = 'off';
  input.value = C.draft;
  input.oninput = () => (C.draft = input.value);
  const DUE = { '': '날짜 없음', today: '오늘', tomorrow: '내일' };
  const dueBtn = el('button', 'pl-due-chip' + (C.draftDue ? ' on' : ''));
  dueBtn.type = 'button';
  dueBtn.append(icon('calendar'), el('span', null, DUE[C.draftDue]));
  dueBtn.onclick = () => {
    C.draftDue = C.draftDue === '' ? 'today' : C.draftDue === 'today' ? 'tomorrow' : '';
    dueBtn.classList.toggle('on', !!C.draftDue);
    dueBtn.lastChild.textContent = DUE[C.draftDue];
    input.focus();
  };
  const go = el('button', 'pl-add-go');
  go.setAttribute('aria-label', '추가');
  go.appendChild(icon('arrow-up'));
  bar.append(icon('plus', 'pl-add-ic'), input, dueBtn, go);
  bar.onsubmit = async (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title) return input.focus();
    const due = C.draftDue === 'today' ? todayStr() : C.draftDue === 'tomorrow' ? addDays(todayStr(), 1) : null;
    go.disabled = true;
    try {
      C.draft = '';
      input.value = '';
      await savePlan('todos', null, { title, due });
    } catch (err) {
      C.draft = title;
      input.value = title;
      toastError(err);
    }
    go.disabled = false;
  };
  body.appendChild(bar);

  if (!todos) {
    const g = el('div', 'group');
    g.appendChild(skeletonRows(4, false));
    body.appendChild(g);
    return;
  }
  const t = todayStr();
  const open = todos.filter((x) => !x.done);
  const groups = [
    ['오늘', 'today', sortTodos(open.filter((x) => x.due && x.due <= t))],
    ['예정', 'upcoming', sortTodos(open.filter((x) => x.due && x.due > t)).sort((a, b) => a.due.localeCompare(b.due))],
    ['날짜 없음', 'nodate', sortTodos(open.filter((x) => !x.due))],
  ];
  for (const [label, key, list] of groups) {
    if (!list.length) continue;
    const h = el('div', 'section-head pl-sec-' + key);
    h.append(el('span', null, label), el('span', 'count', String(list.length)));
    const g = el('div', 'group pl-todos');
    list.forEach((x) => g.appendChild(todoRow(x)));
    body.append(h, g);
  }
  if (!open.length) {
    const e = el('div', 'pl-allclear');
    const ic = el('span', 'pl-allclear-ic');
    ic.appendChild(icon('check'));
    e.append(ic, el('b', null, todos.length ? '모두 끝냈어요!' : '할 일이 없어요'), el('span', null, todos.length ? '오늘도 수고했어요 🎉' : '위에 적어서 추가해 보세요'));
    body.appendChild(e);
  }
  const done = todos.filter((x) => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  if (done.length) {
    const h = el('button', 'section-head pl-done-head' + (C.doneOpen ? ' open' : ''));
    h.append(icon('chevron'), el('span', null, '완료'), el('span', 'count', String(done.length)));
    h.onclick = () => {
      C.doneOpen = !C.doneOpen;
      store.set('planDoneOpen', C.doneOpen);
      renderPlan();
    };
    body.appendChild(h);
    if (C.doneOpen) {
      const g = el('div', 'group pl-todos');
      done.slice(0, 100).forEach((x) => g.appendChild(todoRow(x)));
      body.appendChild(g);
      const clr = el('button', 'btn ghost sm pl-clear', '완료한 항목 지우기');
      clr.onclick = async () => {
        if (!(await confirmSheet('완료한 할 일 지우기', `${done.length}개를 지웁니다.`, { ok: '지우기', danger: true }))) return;
        try {
          await api('/api/planner/todos/clear-done', { body: {} });
          await loadPlanner();
        } catch (e) {
          toastError(e);
        }
      };
      body.appendChild(clr);
    }
  }
}

registerView('plan', {
  enter() {
    renderPlan();
    loadPlanner().catch(toastError);
  },
});

onPlanner(() => {
  if (currentView() === 'plan') whenSwipeIdle(renderPlan);
});

/* ---------- 일정 편집 ---------- */

registerView('plan-edit', {
  enter(p) {
    if (p) renderEditor(p);
  },
});

async function renderEditor(p) {
  const box = $('#plan-edit');
  if (!P.data) {
    box.replaceChildren(skeletonRows(3, false));
    await loadPlanner().catch(toastError);
  }
  const cur = p.id ? P.data?.events.find((e) => e.id === p.id) : null;
  if (p.id && !cur) {
    toast('일정을 찾을 수 없습니다', 'err');
    return back();
  }
  const date = p.date || todayStr();
  // 새 일정의 기본 시간: 오늘이면 다음 정각, 아니면 오전 9시 · 1시간
  const h = date === todayStr() ? Math.min(23, new Date().getHours() + 1) : 9;
  const F = cur
    ? { ...cur, endDate: cur.endDate || cur.date, start: cur.start || pad(h) + ':00', end: cur.end || pad(Math.min(23, h + 1)) + ':00' }
    : { title: '', date, endDate: date, allDay: false, start: pad(h) + ':00', end: pad(Math.min(23, h + 1)) + ':00', color: 'accent', repeat: 'none', remind: null, note: '' };
  F.repeat ||= 'none';

  const save = async () => {
    if (!F.title.trim()) {
      toast('제목을 입력하세요', 'err');
      return title.focus();
    }
    const endDate = F.endDate > F.date ? F.endDate : null;
    if (!F.allDay && !endDate && F.end && F.end < F.start) return toast('끝나는 시간이 시작보다 빠릅니다', 'err');
    const body = {
      title: F.title, date: F.date, endDate, allDay: F.allDay, start: F.allDay ? null : F.start, end: F.allDay ? null : F.end || null,
      color: F.color, repeat: F.repeat, remind: F.remind, note: F.note,
    };
    saveBtn.disabled = true;
    try {
      await savePlan('events', cur?.id, body);
      C.sel = F.date;
      const d = parseDay(F.date);
      C.y = d.getFullYear();
      C.m = d.getMonth();
      C.mode = 'cal';
      toast(cur ? '일정을 바꿨어요' : '일정을 추가했어요');
      back();
    } catch (e) {
      toastError(e);
    }
    saveBtn.disabled = false;
  };

  setHeader({ title: cur ? '일정 편집' : '새 일정', actions: [iconButton('check', '저장', save, 'icon-btn accent-btn')] });

  const form = el('form', 'pl-editor');
  form.onsubmit = (e) => {
    e.preventDefault();
    save();
  };

  const tcard = el('div', 'pl-card pl-title-card');
  const dot = el('span', 'pl-title-dot c-' + F.color);
  const title = el('input', 'pl-title-input');
  title.placeholder = '일정 제목';
  title.maxLength = 200;
  title.value = F.title;
  title.oninput = () => (F.title = title.value);
  tcard.append(dot, title);
  form.appendChild(tcard);

  // 날짜·시간
  const when = el('div', 'pl-card');
  const adRow = el('div', 'pl-line');
  adRow.append(el('span', 'pl-line-label', '하루 종일'));
  adRow.appendChild(switchBtn(F.allDay, (on) => {
    F.allDay = on;
    form.classList.toggle('all-day', on);
  }));
  form.classList.toggle('all-day', F.allDay);
  const dateIn = (v, on) => {
    const i = el('input', 'pl-in');
    i.type = 'date';
    i.value = v;
    i.required = true;
    i.onchange = () => on(i.value);
    return i;
  };
  const timeIn = (v, on) => {
    const i = el('input', 'pl-in pl-time');
    i.type = 'time';
    i.value = v;
    i.step = 300;
    i.onchange = () => on(i.value);
    return i;
  };
  const endDateIn = dateIn(F.endDate, (v) => (F.endDate = v));
  const endTimeIn = timeIn(F.end, (v) => (F.end = v));
  const sRow = el('div', 'pl-line');
  sRow.append(el('span', 'pl-line-label', '시작'), dateIn(F.date, (v) => {
    // 시작을 옮기면 끝도 같은 길이만큼 따라간다
    const span = Math.max(0, Math.round((parseDay(F.endDate) - parseDay(F.date)) / 86_400_000));
    F.date = v || F.date;
    F.endDate = addDays(F.date, span);
    endDateIn.value = F.endDate;
  }), timeIn(F.start, (v) => {
    if (!v) return;
    // 끝 시간도 같은 길이만큼
    const toMin = (s) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
    const len = F.end ? toMin(F.end) - toMin(F.start) : 60;
    F.start = v;
    const e = Math.min(23 * 60 + 55, toMin(v) + Math.max(0, len));
    F.end = pad(Math.floor(e / 60)) + ':' + pad(e % 60);
    endTimeIn.value = F.end;
  }));
  const eRow = el('div', 'pl-line');
  eRow.append(el('span', 'pl-line-label', '종료'), endDateIn, endTimeIn);
  when.append(adRow, sRow, eRow);
  form.appendChild(when);

  const look = el('div', 'pl-card pl-pad');
  look.appendChild(field('색', swatches(F.color, (v) => {
    F.color = v;
    dot.className = 'pl-title-dot c-' + v;
  })));
  look.appendChild(field('반복', options(REPEATS, F.repeat, (v) => (F.repeat = v))));
  const rem = field('알림', options(REMINDS, F.remind ?? null, (v) => (F.remind = v)));
  rem.appendChild(el('div', 'pl-hint', '하루 종일 일정은 그날 오전 9시를 기준으로 알려요. 알림 켜기는 더보기 › 알림에서.'));
  look.appendChild(rem);
  if (cur?.repeat) look.appendChild(el('div', 'pl-hint', '반복 일정은 모든 회차가 함께 바뀝니다.'));
  form.appendChild(look);

  const note = el('textarea', 'input pl-textarea');
  note.placeholder = '메모';
  note.rows = 3;
  note.maxLength = 5000;
  note.value = F.note || '';
  note.oninput = () => (F.note = note.value);
  form.appendChild(note);

  const saveBtn = el('button', 'btn primary lg wide', cur ? '저장' : '일정 추가');
  saveBtn.type = 'submit';
  form.appendChild(saveBtn);
  if (cur) {
    const del = el('button', 'btn danger-soft wide', '일정 삭제');
    del.type = 'button';
    del.onclick = async () => {
      if (!(await confirmSheet('일정 삭제', `"${cur.title}"${cur.repeat ? ' (반복 전체)' : ''}을(를) 지울까요?`, { ok: '삭제', danger: true }))) return;
      try {
        await removePlan('events', cur.id);
        back();
      } catch (e) {
        toastError(e);
      }
    };
    form.appendChild(del);
  }
  box.replaceChildren(form);
  if (!cur) setTimeout(() => title.focus({ preventScroll: true }), 350);
}

export function initPlanner() {
  const sc = $('#plan')?.closest('.scroll');
  if (sc) pullToRefresh(sc, () => loadPlanner());
}
