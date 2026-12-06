// 넓은 화면(1000px 이상) 왼쪽 사이드바: 로고·PC 이름 · 검색·명령(Ctrl+K) · 탭(선택 표시가 미끄러짐) ·
// 아래 '지금'(다음 일정 · Claude N개 작업 중) · 화면 꾸미기 · 연결 상태. Ctrl+B 로 접기(아이콘만), 오른쪽 경계를 끌어 너비 바꾸기
// (140px 보다 좁게 끌면 접힘, 두 번 누르면 기본값). 탭 버튼은 아래 탭 막대(.tabbar)를 보고 만든다 — 화면 꾸미기 › 탭 구성 그대로.
import { $, $$, el, api } from './core.js';
import { goTab, isDesk, onShow, currentTabName } from './nav.js';
import { TAB_SPR, sprite } from './sprites.js';
import { clawd } from './mascot.js';
import { fetchRange, todayStr, hm, openPlan } from './planner.js';
import { paintHints, toggleSidebar, visibleTabs } from './keys.js';

const A = () => window.pcrAppearance;
const NAV_MIN = 200;
const NAV_MAX = 380;
const NAV_DEF = 232;

/* ---------- 탭 버튼 ---------- */

let sig = '';
function build() {
  const nav = $('.side-nav');
  if (!nav) return;
  const tabs = visibleTabs();
  const s = tabs.map((t) => t.id + ':' + t.label).join('|');
  if (s === sig) return;
  sig = s;
  const ind = nav.querySelector('.side-ind');
  nav.replaceChildren(ind);
  tabs.forEach((t, i) => {
    const src = $(`.tabbar button[data-tab="${t.id}"]`);
    const b = el('button');
    b.dataset.tab = t.id;
    b.dataset.keyTitle = t.label;
    if (i < 9) b.dataset.keyFor = 'tab.' + (i + 1);
    b.title = t.label;
    const ic = el('span', 'nav-ic');
    if (t.id === 'claude') ic.appendChild(clawd('side-clawd'));
    else if (TAB_SPR[t.id]) ic.appendChild(sprite(TAB_SPR[t.id], 'md'));
    const line = src?.querySelector('svg.ic');
    if (line) ic.appendChild(line.cloneNode(true));
    const badge = el('span', 'nav-badge hidden');
    if (t.id === 'claude') badge.id = 'side-badge';
    b.append(ic, el('span', 'nav-label', t.label), badge);
    if (i < 9) {
      const k = el('kbd');
      k.dataset.key = 'tab.' + (i + 1);
      b.appendChild(k);
    }
    b.classList.toggle('active', t.id === currentTabName());
    b.onclick = () => goTab(t.id);
    nav.appendChild(b);
  });
  paintHints($('.sidebar'));
  syncBadge();
  requestAnimationFrame(moveIndicator);
}

// 선택 표시: 지금 탭 버튼 자리로 미끄러진다 (레이아웃이 적용된 뒤에 재야 높이가 0 이 아니다)
export function moveIndicator() {
  const nav = $('.side-nav');
  const ind = nav?.querySelector('.side-ind');
  if (!ind) return;
  const btn = nav.querySelector('button[data-tab].active');
  // 화면 꾸미기는 아래 버튼이 선택으로 보인다 (탭으로는 더보기 안이지만)
  if (!btn || !isDesk() || $('.side-settings')?.classList.contains('active')) return void (ind.style.opacity = '0');
  ind.style.opacity = '1';
  ind.style.transform = `translateY(${btn.offsetTop}px)`;
  ind.style.height = btn.offsetHeight + 'px';
}

// 탭 막대 Claude 배지(승인 대기 수) → 사이드바에도
function syncBadge() {
  const src = $('#tab-badge');
  const dst = $('#side-badge');
  if (!src || !dst) return;
  dst.textContent = src.textContent;
  dst.classList.toggle('hidden', src.classList.contains('hidden') || !src.textContent);
}

/* ---------- 아래 '지금' 칸 ---------- */

const NOW = { live: null, events: null, timer: 0 };
async function loadNow() {
  const [live, events] = await Promise.all([api('/api/claude/live').catch(() => NOW.live), fetchRange(todayStr(), todayStr()).catch(() => NOW.events)]);
  NOW.live = live;
  NOW.events = events;
  drawNow();
}
function drawNow() {
  const box = $('#side-now');
  if (!box) return;
  const rows = [];
  const nowHm = new Date().toTimeString().slice(0, 5);
  const next = (NOW.events || []).filter((o) => !o.allDay && o.start && (o.end || o.start) >= nowHm).sort((a, b) => a.start.localeCompare(b.start))[0];
  if (next) {
    const r = el('button', 'sn-row');
    const ic = el('span', 'sn-ic');
    ic.appendChild(sprite('schedule', 'sm', 'always'));
    const txt = el('span', 'sn-text');
    txt.append(el('b', 'sn-time', next.start <= nowHm ? '지금' : hm(next.start)), ' ' + next.title);
    r.append(ic, txt);
    r.title = `${hm(next.start)} ${next.title}`;
    r.onclick = () => openPlan(todayStr(), 'cal');
    rows.push(r);
  }
  const busy = (NOW.live || []).filter((l) => l.status === 'busy' || l.status === 'shell').length;
  const waiting = (NOW.live || []).filter((l) => l.status === 'waiting').length;
  if (busy || waiting) {
    const r = el('button', 'sn-row');
    const ic = el('span', 'sn-ic');
    const c = clawd('sn-clawd' + (busy ? ' busy' : ''));
    ic.appendChild(c);
    const bits = [];
    if (busy) bits.push(`Claude ${busy}개 작업 중`);
    if (waiting) bits.push(`${waiting}개 기다림`);
    r.append(ic, el('span', 'sn-text', bits.join(' · ')));
    r.onclick = () => goTab('claude');
    rows.push(r);
  }
  box.replaceChildren(...rows);
  if (rows.length) box.prepend(el('div', 'sn-head', '지금'));
  $$('.side-nav .side-clawd').forEach((n) => n.classList.toggle('busy', busy > 0));
  requestAnimationFrame(moveIndicator); // '지금' 칸 높이가 바뀌면 탭 버튼 자리는 그대로지만, 키 작은 화면에서는 스크롤이 생긴다
}
let nowT = 0;
const soon = () => {
  clearTimeout(nowT);
  nowT = setTimeout(loadNow, 700);
};

/* ---------- 연결 상태 · PC 이름 ---------- */

function syncConn() {
  const on = $('#conn')?.classList.contains('on');
  $('.side-conn-dot')?.classList.toggle('on', !!on);
  const l = $('#conn-label');
  if (l) l.textContent = on ? '연결됨' : '연결 끊김 · 다시 연결하는 중';
}

/* ---------- 너비 끌기 ---------- */

function initResize() {
  const h = $('.side-rz');
  if (!h) return;
  let lastDown = 0;
  h.addEventListener('pointerdown', (e) => {
    if (!isDesk()) return;
    e.preventDefault();
    // 두 번 누르면 기본값 (pointer capture 때문에 dblclick 이 안 올 수 있어 직접 잰다)
    if (Date.now() - lastDown < 350) {
      A().set({ navW: 0, navCollapsed: false });
      return void (lastDown = 0);
    }
    lastDown = Date.now();
    h.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('resizing');
    const left = $('.sidebar').getBoundingClientRect().left;
    const move = (ev) => {
      const w = Math.round(ev.clientX - left);
      if (w < 140) {
        if (!A().get().navCollapsed) A().set({ navCollapsed: true });
      } else A().set({ navCollapsed: false, navW: Math.min(NAV_MAX, Math.max(NAV_MIN, w)) });
      moveIndicator();
    };
    const up = () => {
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      h.removeEventListener('pointercancel', up);
      document.documentElement.classList.remove('resizing');
      window.dispatchEvent(new Event('resize'));
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
  });
}

export function initSidebar() {
  const side = $('.sidebar');
  if (!side) return;
  build();
  $('#side-toggle').onclick = () => toggleSidebar();
  $('#btn-palette').onclick = () => import('./palette.js').then((m) => m.openPalette());
  $('#btn-search')?.addEventListener('click', () => import('./palette.js').then((m) => m.openPalette()));
  onShow((id) => {
    $('.side-settings')?.classList.toggle('active', id === 'appearance');
    // 같은 탭 안에서 화면이 바뀌어도 선택 표시는 탭에
    requestAnimationFrame(moveIndicator);
  });
  window.addEventListener('appearance-change', () => requestAnimationFrame(() => (build(), moveIndicator())));
  window.addEventListener('layout-change', () => requestAnimationFrame(moveIndicator));
  window.addEventListener('resize', () => requestAnimationFrame(moveIndicator));
  window.addEventListener('keys-change', () => paintHints(side));
  side.addEventListener('transitionend', (e) => e.target === side && moveIndicator());
  // 배지·연결 상태는 원래 자리(탭 막대·상단 막대)를 따라간다
  const badge = $('#tab-badge');
  if (badge) new MutationObserver(syncBadge).observe(badge, { attributes: true, childList: true, characterData: true, subtree: true });
  const conn = $('#conn');
  if (conn) new MutationObserver(syncConn).observe(conn, { attributes: true, attributeFilter: ['class'] });
  syncConn();
  initResize();
  // 로그인해서 앱이 보이면 '지금' 칸을 채운다 (로그인 전에 API 를 부르면 401 → 로그인 화면이 다시 뜬다)
  const app = $('#app');
  let started = false;
  const start = () => {
    if (started || app.classList.contains('hidden')) return;
    started = true;
    loadNow();
    setInterval(() => !document.hidden && loadNow(), 60_000);
    api('/api/claude/config')
      .then((c) => {
        const host = $('#brand-host');
        if (host && c.hostname) host.textContent = c.hostname;
      })
      .catch(() => {});
  };
  new MutationObserver(start).observe(app, { attributes: true, attributeFilter: ['class'] });
  start();
  window.addEventListener('pcr-event', (e) => {
    const t = e.detail?.type;
    if (t === 'run_started' || t === 'run_ended' || t === 'run_state' || t === 'result') soon();
  });
  window.addEventListener('pcr-planner', soon);
  document.addEventListener('visibilitychange', () => !document.hidden && started && soon());
}
