// 홈: 인사 + 오늘 날짜, 카드(오늘 일정 · 할 일 · Claude · 컴퓨터 상태 · 최근 뉴스 · 최근 노트). 카드를 누르면 그 기능으로.
// 보고 있는 동안 30초마다, 그리고 플래너가 바뀌면(SSE) 다시 그린다.
import { $, el, icon, api, toastError, fmt } from './core.js';
import { registerView, setHeader, push, goTab, currentView } from './nav.js';
import { skeletonRows, pullToRefresh } from './fx.js';
import { openChat } from './claude.js';
import { openNews } from './news.js';
import { holidayOf } from './holidays.js';
import { P, loadPlanner, fetchRange, onPlanner, savePlan, todayStr, eventRow, todoRow, sortTodos, openPlan, WD, colorOf } from './planner.js';
import { clawd } from './mascot.js';
import { noteCard, sortNotes } from './notes.js';

const H = { tiles: {}, live: null, pc: null, news: null, today: null, built: false, timer: 0, cards: {}, line: 0, forceScene: null, machine: /Mac/.test(navigator.platform) ? '맥' : 'PC' };
// 장면 미리보기(점검용): ?scene=morning|day|evening|night
try {
  const q = new URLSearchParams(location.search).get('scene');
  if (['morning', 'day', 'evening', 'night'].includes(q)) H.forceScene = q;
} catch {}

const STATUS = { busy: ['작업 중', 'busy'], waiting: ['승인 대기', 'warn'], idle: ['대기 중', 'idle'], shell: ['명령 실행 중', 'busy'], unknown: ['열림', 'idle'] };

// 시간대 장면: 아침(5~11) · 낮(11~17) · 저녁(17~21) · 밤(21~5). 배경·픽셀 Claude 동작·인사가 바뀐다.
// 그림: AI 로 만든 배경(public/hero/bg-*.webp) + 픽셀 Claude(public/hero/clawd.png, js/mascot.js), 움직임은 CSS (화면 꾸미기의 '움직임 줄이기'면 멈춤)
function sceneOf(h) {
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'day';
  if (h >= 17 && h < 21) return 'evening';
  return 'night';
}
const SCENE = {
  morning: { greet: '좋은 아침이에요', blink: true, lines: ['오늘도 같이 힘내 봐요!', '상쾌한 아침이에요 ☀️', '물 한 잔 마시고 시작해요'] },
  day: { greet: '좋은 오후예요', blink: true, lines: ['열심히 하는 중이에요 💻', '잠깐 스트레칭 어때요?', '맡길 일 있으면 말해 주세요!'] },
  evening: { greet: '좋은 저녁이에요', blink: true, lines: ['오늘 하루도 수고했어요', '저녁은 맛있게 드셨어요?', '천천히 마무리해요 📖'] },
  night: { greet: '편안한 밤 보내세요', blink: false, lines: ['쿨쿨… 내일 봐요 💤', '늦었어요, 푹 자요', '꿈에서 만나요 🌙'] },
};

// 카드 뼈대: 머리(아이콘 · 제목 · 보조 글 · 더 보기) + 몸통
function card(key, { title, iconName, tone, onOpen, wide = false }) {
  const c = el('section', 'home-card home-card-' + key + (wide ? ' wide' : ''));
  const head = el('button', 'hc-head');
  // 보편적인 선 아이콘 (연한 색 네모 + 색 아이콘). Claude 만 픽셀 마스코트
  const ic = el('span', key === 'claude' ? 'hc-mascot' : 'row-icon ' + tone);
  ic.appendChild(key === 'claude' ? clawd('hc-clawd') : icon(iconName));
  const sub = el('span', 'hc-sub');
  head.append(ic, el('span', 'hc-title', title), sub, icon('chevron', 'hc-chev'));
  head.onclick = onOpen;
  const body = el('div', 'hc-body');
  body.appendChild(skeletonRows(2, false));
  c.append(head, body);
  H.cards[key] = { c, sub, body };
  return c;
}

function build() {
  const box = $('#home');
  const hero = el('div', 'home-hero');
  const sky = el('div', 'hero-sky');
  const fx = el('div', 'hero-fx');
  fx.setAttribute('aria-hidden', 'true');
  // 장면 장식: 구름 2 · 별 6 · Z 3 (장면마다 CSS 로 보이는 것만 보인다)
  for (let i = 0; i < 2; i++) fx.appendChild(el('i', 'cloud c' + i));
  for (let i = 0; i < 6; i++) fx.appendChild(el('i', 'star s' + i));
  for (let i = 0; i < 3; i++) fx.appendChild(el('i', 'zz z' + i, 'z'));
  fx.appendChild(el('i', 'glow'));
  const text = el('div', 'hero-text');
  text.append(el('div', 'home-greet'), el('div', 'home-date'), el('div', 'home-sum'));
  const talk = el('div', 'hero-talk');
  talk.appendChild(el('div', 'hero-bubble'));
  const mascot = el('button', 'hero-mascot');
  mascot.setAttribute('aria-label', 'Claude');
  mascot.appendChild(clawd('hero-clawd'));
  // 픽셀 Claude 를 누르면 깡충 뛰고 다른 말을 한다
  mascot.onclick = () => {
    mascot.classList.remove('hop');
    void mascot.offsetWidth;
    mascot.classList.add('hop');
    const s = SCENE[hero.dataset.scene] || SCENE.day;
    H.line = (H.line + 1) % s.lines.length;
    const b = hero.querySelector('.hero-bubble');
    b.textContent = s.lines[H.line];
    b.classList.remove('pop');
    void b.offsetWidth;
    b.classList.add('pop');
  };
  mascot.addEventListener('animationend', (e) => e.animationName === 'hero-hop' && mascot.classList.remove('hop'));
  hero.append(sky, fx, text, talk, mascot);
  // 한눈에 보는 숫자 타일 4개 (누르면 그 화면으로)
  const tiles = el('div', 'home-tiles');
  const tile = (key, iconName, tone, label, onOpen) => {
    const t = el('button', 'home-tile tile-' + key);
    const ic = el('span', iconName === 'clawd' ? 'tile-ic mascot' : 'tile-ic row-icon ' + tone);
    ic.appendChild(iconName === 'clawd' ? clawd('tile-clawd') : icon(iconName));
    const txt = el('span', 'tile-txt');
    txt.append(el('b', 'tile-n', '–'), el('span', 'tile-label', label));
    t.append(ic, txt);
    t.onclick = onOpen;
    H.tiles[key] = t;
    return t;
  };
  tiles.append(
    tile('events', 'calendar', 'blue', '오늘 일정', () => openPlan(todayStr(), 'cal')),
    tile('todos', 'list', 'amber', '남은 할 일', () => openPlan(null, 'todo')),
    tile('claude', 'clawd', '', 'Claude 작업 중', () => goTab('claude')),
    tile('done', 'check', 'green', '오늘 완료', () => openPlan(null, 'todo')),
  );
  const next = el('section', 'home-next hidden');
  const grid = el('div', 'home-grid');
  grid.append(
    card('events', { title: '오늘 일정', iconName: 'calendar', tone: 'blue', onOpen: () => openPlan(todayStr(), 'cal') }),
    card('todos', { title: '할 일', iconName: 'check', tone: 'green', onOpen: () => openPlan(null, 'todo') }),
    card('claude', { title: 'Claude', iconName: 'spark', tone: 'accent', onOpen: () => goTab('claude') }),
    card('pc', { title: H.machine + ' 상태', iconName: 'activity', tone: 'violet', onOpen: () => goTab('status') }),
    card('news', { title: '최근 뉴스', iconName: 'news', tone: 'amber', onOpen: () => (H.news?.[0] ? openNews(H.news[0].id) : goTab('news')) }),
    card('notes', { title: '최근 노트', iconName: 'note', tone: 'red', onOpen: () => goTab('notes') }),
  );
  box.replaceChildren(hero, tiles, next, grid);
  H.built = true;
}

/* ---------- 그리기 ---------- */

function drawHero() {
  const now = new Date();
  const box = $('#home .home-hero');
  if (!box) return;
  const scene = H.forceScene || sceneOf(now.getHours());
  const s = SCENE[scene];
  if (box.dataset.scene !== scene) {
    box.dataset.scene = scene;
    box.querySelector('.hero-sky').style.backgroundImage = `url(/hero/bg-${scene}.webp)`;
    // 낮에는 열심히 걷고(일하는 중), 나머지 장면은 제자리에서 깜빡인다
    box.querySelector('.hero-clawd').classList.toggle('busy', scene === 'day');
    H.line = Math.floor(Math.random() * s.lines.length);
    box.querySelector('.hero-bubble').textContent = s.lines[H.line];
  }
  box.querySelector('.home-greet').textContent = s.greet;
  const hol = holidayOf(todayStr());
  box.querySelector('.home-date').textContent = `${now.getMonth() + 1}월 ${now.getDate()}일 ${WD[now.getDay()]}요일` + (hol ? ` · ${hol}` : '');
  const bits = [];
  if (H.today) bits.push(H.today.length ? `오늘 일정 ${H.today.length}개` : '오늘은 일정이 없어요');
  const open = P.data?.todos.filter((t) => !t.done) || [];
  if (P.data) bits.push(open.length ? `할 일 ${open.length}개 남음` : '할 일을 모두 끝냈어요');
  const busy = H.live?.filter((l) => l.status === 'busy' || l.status === 'waiting').length;
  if (busy) bits.push(`Claude ${busy}개 작업 중`);
  box.querySelector('.home-sum').textContent = bits.join(' · ');
  drawTiles();
  drawNext();
}

function setTile(key, n, sub, hot) {
  const t = H.tiles[key];
  if (!t) return;
  const b = t.querySelector('.tile-n');
  const v = n == null ? '–' : String(n);
  if (b.textContent !== v) {
    b.textContent = v;
    b.classList.remove('bump');
    void b.offsetWidth;
    b.classList.add('bump');
  }
  t.querySelector('.tile-label').textContent = sub;
  t.classList.toggle('hot', !!hot);
}

function drawTiles() {
  const t = todayStr();
  setTile('events', H.today ? H.today.length : null, '오늘 일정');
  if (P.data) {
    const open = P.data.todos.filter((x) => !x.done);
    const late = open.filter((x) => x.due && x.due < t).length;
    setTile('todos', open.length, late ? `할 일 · 밀린 ${late}` : '남은 할 일', late > 0);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    setTile('done', P.data.todos.filter((x) => x.done && x.doneAt >= start.getTime()).length, '오늘 완료');
  }
  if (H.live) {
    const busy = H.live.filter((l) => l.status === 'busy' || l.status === 'shell').length;
    const wait = H.live.filter((l) => l.status === 'waiting').length;
    setTile('claude', busy + wait, wait ? `승인 대기 ${wait}` : busy ? 'Claude 작업 중' : 'Claude 쉬는 중');
    H.tiles.claude?.querySelector('.clawd')?.classList.toggle('busy', busy > 0);
    H.cards.claude?.c.querySelector('.clawd')?.classList.toggle('busy', busy > 0);
  }
}

// 다음 일정: 지금 진행 중이거나 다음에 시작할 오늘 일정 하나를 크게 (몇 분 뒤 / 진행 중)
const toMin = (hm) => (hm ? +hm.slice(0, 2) * 60 + +hm.slice(3, 5) : null);
function drawNext() {
  const box = $('#home .home-next');
  if (!box || !H.today) return;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  const t = todayStr();
  const list = H.today.filter((o) => !o.allDay && o.start && o.occ === t);
  const pick = list.find((o) => {
    const s = toMin(o.start);
    const e = toMin(o.end) ?? s + 60;
    return e > cur;
  });
  if (!pick) return box.classList.add('hidden');
  box.classList.remove('hidden');
  const s = toMin(pick.start);
  const left = s - cur;
  const when = left <= 0 ? '진행 중' : left < 60 ? `${left}분 뒤` : `${Math.floor(left / 60)}시간 ${left % 60 ? (left % 60) + '분 ' : ''}뒤`;
  const head = el('div', 'hn-head');
  const ic = el('span', 'row-icon blue hn-ic');
  ic.appendChild(icon('calendar'));
  head.append(ic, el('span', 'hn-title', '다음 일정'));
  const go = el('span', 'hn-go', '일정');
  go.appendChild(icon('chevron'));
  head.appendChild(go);
  const time = el('div', 'hn-time');
  time.append(el('b', null, pick.start), el('span', 'hn-end', pick.end ? '~ ' + pick.end : ''), el('span', 'hn-when' + (left <= 0 ? ' now' : left <= 15 ? ' soon' : ''), when));
  const name = el('div', 'hn-name c-' + colorOf(pick), pick.title);
  const parts = [head, time, name];
  if (pick.note) parts.push(el('div', 'hn-note', pick.note.split(/\r?\n/)[0]));
  box.replaceChildren(...parts);
  box.onclick = () => push('plan-edit', { id: pick.id });
  box.querySelector('.hn-go').onclick = (e) => {
    e.stopPropagation();
    openPlan(t, 'cal');
  };
}

function emptyLine(text, action) {
  const r = el('div', 'hc-empty');
  r.appendChild(el('span', null, text));
  if (action) {
    const b = el('button', 'btn soft sm');
    b.append(icon('plus'), document.createTextNode(action.label));
    b.onclick = action.onClick;
    r.appendChild(b);
  }
  return r;
}

function drawEvents() {
  const k = H.cards.events;
  if (!k || !H.today) return;
  k.sub.textContent = H.today.length ? `${H.today.length}개` : '';
  if (!H.today.length) return k.body.replaceChildren(emptyLine('오늘 일정이 없어요', { label: '추가', onClick: () => push('plan-edit', { date: todayStr() }) }));
  const g = el('div', 'hc-list');
  const nowHm = new Date().toTimeString().slice(0, 5);
  for (const o of H.today.slice(0, 5)) {
    const r = eventRow(o, todayStr());
    // 이미 끝난 일정은 흐리게
    if (!o.allDay && o.occEnd === o.occ && (o.end || o.start) < nowHm) r.classList.add('past');
    g.appendChild(r);
  }
  const add = el('button', 'hc-more');
  add.append(icon('plus'), document.createTextNode(H.today.length > 5 ? `일정 추가 · 외 ${H.today.length - 5}개` : '일정 추가'));
  add.onclick = () => push('plan-edit', { date: todayStr() });
  k.body.replaceChildren(g, add);
}

function drawTodos() {
  const k = H.cards.todos;
  if (!k || !P.data) return;
  const t = todayStr();
  const open = sortTodos(P.data.todos.filter((x) => !x.done)).sort((a, b) => {
    // 오늘까지(지난 것 포함) → 날짜 있는 것 → 날짜 없는 것
    const r = (x) => (x.due && x.due <= t ? 0 : x.due ? 1 : 2);
    return r(a) - r(b);
  });
  k.sub.textContent = open.length ? `${open.length}개 남음` : '';
  const g = el('div', 'hc-list');
  for (const x of open.slice(0, 5)) g.appendChild(todoRow(x, { swipe: false }));
  const form = el('form', 'hc-add');
  const input = el('input', 'hc-add-input');
  input.placeholder = '빠른 추가';
  input.maxLength = 200;
  input.enterKeyHint = 'done';
  input.autocomplete = 'off';
  const prev = $('#home .hc-add-input');
  const focused = prev && document.activeElement === prev;
  if (prev) input.value = prev.value;
  const go = el('button', 'hc-add-go');
  go.setAttribute('aria-label', '추가');
  go.appendChild(icon('plus'));
  form.append(input, go);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title) return input.focus();
    input.value = '';
    try {
      await savePlan('todos', null, { title });
    } catch (err) {
      input.value = title;
      toastError(err);
    }
  };
  const parts = [];
  if (open.length) parts.push(g);
  else parts.push(emptyLine(P.data.todos.length ? '모두 끝냈어요 🎉' : '할 일이 없어요'));
  if (open.length > 5) {
    const more = el('button', 'hc-more', `외 ${open.length - 5}개 더 보기`);
    more.onclick = () => openPlan(null, 'todo');
    parts.push(more);
  }
  parts.push(form);
  k.body.replaceChildren(...parts);
  if (focused) input.focus();
}

function drawClaude() {
  const k = H.cards.claude;
  if (!k || !H.live) return;
  k.sub.textContent = H.live.length ? `${H.live.length}개 열림` : '';
  const parts = [];
  if (!H.live.length) parts.push(emptyLine('지금 열린 세션이 없어요'));
  else {
    const g = el('div', 'hc-list');
    for (const l of H.live.slice(0, 4)) {
      const r = el('button', 'row hc-sess');
      const main = el('span', 'row-main');
      main.appendChild(el('span', 'row-title', l.title || '새 세션'));
      main.appendChild(el('span', 'row-sub', [fmt.base(l.cwd), l.source === 'terminal' ? '터미널' : l.source === 'remote' ? '앱에서 실행' : ''].filter(Boolean).join(' · ')));
      const [label, cls] = STATUS[l.status] || [l.status || '열림', 'idle'];
      const pill = el('span', 'pill ' + cls);
      pill.append(el('span', 'dot'), document.createTextNode(label));
      r.append(main, pill);
      r.onclick = () => openChat({ sessionId: l.sessionId, cwd: l.cwd, title: l.title, runId: l.runId });
      g.appendChild(r);
    }
    parts.push(g);
  }
  const nb = el('button', 'btn primary hc-new');
  nb.append(icon('plus'), document.createTextNode('새 세션'));
  nb.onclick = () => openChat({});
  parts.push(nb);
  k.body.replaceChildren(...parts);
}

function meter(label, value, text, level) {
  const m = el('div', 'hc-stat' + (level ? ' ' + level : ''));
  m.append(el('span', 'hc-stat-label', label), el('b', 'hc-stat-val', text));
  const bar = el('span', 'hc-bar');
  const fill = el('i');
  fill.style.width = Math.max(0, Math.min(100, value ?? 0)) + '%';
  bar.appendChild(fill);
  m.appendChild(bar);
  return m;
}

function drawPc() {
  const k = H.cards.pc;
  if (!k || (!H.pc && !H.pcError)) return;
  if (!H.pc) return k.body.replaceChildren(emptyLine('상태를 읽지 못했어요'));
  const cpu = H.pc.cpu?.usage ?? 0;
  const mem = H.pc.memory ? Math.round((1 - H.pc.memory.free / H.pc.memory.total) * 100) : 0;
  const g = H.pc.gpus?.[0];
  const lv = (v) => (v >= 90 ? 'hot' : v >= 70 ? 'warm' : '');
  const row = el('div', 'hc-stats');
  row.append(meter('CPU', cpu, cpu + '%', lv(cpu)), meter('메모리', mem, mem + '%', lv(mem)));
  if (g && g.temp != null) row.appendChild(meter('GPU', g.temp, g.temp + '°C', g.level === 'critical' ? 'hot' : g.level === 'warning' ? 'warm' : ''));
  else if (H.pc.battery) row.appendChild(meter('배터리', H.pc.battery.percent, H.pc.battery.percent + '%', H.pc.battery.percent <= 20 && !H.pc.battery.ac ? 'hot' : ''));
  const up = H.pc.uptimeSec ? Math.floor(H.pc.uptimeSec / 3600) : null;
  k.sub.textContent = H.pc.hostname || '';
  const foot = el('div', 'hc-foot', up != null ? `켜진 지 ${up >= 48 ? Math.floor(up / 24) + '일' : up + '시간'}` + (g ? ` · ${g.name.replace(/^NVIDIA (GeForce )?/, '')} ${g.util ?? 0}%` : '') : '');
  k.body.replaceChildren(row, foot);
}

function drawNews() {
  const k = H.cards.news;
  if (!k || !H.news) return;
  const r = H.news[0];
  if (!r) return k.body.replaceChildren(H.newsHasSources ? emptyLine('아직 브리핑이 없어요') : emptyLine('관심 주제를 골라 보세요', { label: '고르기', onClick: () => goTab('news') }));
  k.sub.textContent = r.label;
  const g = el('div', 'hc-list');
  r.headlines.slice(0, 3).forEach((h, i) => {
    const b = el('button', 'row hc-news');
    b.append(el('span', 'hc-news-n', String(i + 1)), el('span', 'row-title wrap', h));
    b.onclick = () => openNews(r.id);
    g.appendChild(b);
  });
  k.body.replaceChildren(g);
}

function drawNotes() {
  const k = H.cards.notes;
  if (!k || !P.data) return;
  const list = sortNotes(P.data.notes).slice(0, 2);
  k.sub.textContent = P.data.notes.length ? `${P.data.notes.length}개` : '';
  const add = el('button', 'hc-more');
  add.append(icon('plus'), document.createTextNode('새 노트'));
  add.onclick = () => push('note-edit', {});
  if (!list.length) return k.body.replaceChildren(emptyLine('아직 노트가 없어요', { label: '새 노트', onClick: () => push('note-edit', {}) }));
  const g = el('div', 'hc-notes');
  list.forEach((n) => g.appendChild(noteCard(n)));
  k.body.replaceChildren(g, add);
}

function drawPlanner() {
  drawTodos();
  drawNotes();
  drawHero();
}

/* ---------- 불러오기 ---------- */

async function loadToday() {
  const t = todayStr();
  try {
    H.today = await fetchRange(t, t);
  } catch {
    H.today = H.today || [];
  }
  drawEvents();
  drawHero();
}

async function refresh() {
  if (!H.built) build();
  drawHero();
  const jobs = [
    loadPlanner().then(loadToday).catch((e) => {
      toastError(e);
      H.today = H.today || [];
      drawEvents();
    }),
    api('/api/claude/live').then((d) => {
      H.live = d;
      drawClaude();
      drawHero();
    }).catch(() => {
      H.live = H.live || [];
      drawClaude();
    }),
    api('/api/pc/status').then((s) => {
      H.pc = s;
      H.machine = s.platform === 'darwin' ? '맥' : 'PC';
      const t = H.cards.pc?.c.querySelector('.hc-title');
      if (t) t.textContent = H.machine + ' 상태';
      drawPc();
    }).catch(() => {
      H.pcError = true;
      drawPc();
    }),
    api('/api/news').then((d) => {
      H.news = d.reports || [];
      H.newsHasSources = d.hasSources;
      drawNews();
    }).catch(() => {
      H.news = H.news || [];
      drawNews();
    }),
  ];
  await Promise.allSettled(jobs);
}

registerView('home', {
  enter() {
    setHeader({ title: '홈' });
    refresh();
    clearInterval(H.timer);
    H.timer = setInterval(() => !document.hidden && currentView() === 'home' && refresh(), 30_000);
  },
  leave() {
    clearInterval(H.timer);
  },
});

// 플래너가 바뀌면 (내가 고쳤거나 다른 기기에서) 할 일·노트·오늘 일정만 다시
onPlanner(() => {
  if (!H.built) return;
  drawPlanner();
  if (currentView() === 'home') loadToday();
  else H.today = null;
});

document.addEventListener('visibilitychange', () => !document.hidden && currentView() === 'home' && refresh());

export function initHome() {
  const sc = $('#home')?.closest('.scroll');
  if (sc) pullToRefresh(sc, refresh);
}
