// 탭마다 화면 스택을 따로 두는 간단한 내비게이션. (iOS 탭 앱과 같은 동작)
import { $, $$ } from './core.js';

const VIEWS = {
  home: { tab: 'home', title: '홈' },
  plan: { tab: 'plan', title: '일정' },
  'plan-edit': { tab: 'plan', title: '' },
  notes: { tab: 'notes', title: '노트' },
  'note-edit': { tab: 'notes', title: '' },
  'claude-list': { tab: 'claude', title: 'Claude' },
  'claude-chat': { tab: 'claude', title: '', hideTabbar: true },
  usage: { tab: 'claude', title: 'Claude 사용량' },
  news: { tab: 'news', title: '뉴스' },
  'news-article': { tab: 'news', title: '' },
  status: { tab: 'status', title: '상태' },
  more: { tab: 'more', title: '더보기' },
  share: { tab: 'more', title: '공유 폴더' },
  setup: { tab: 'more', title: '시작 도우미' },
  tailscale: { tab: 'more', title: 'Tailscale 연결 방법' },
  devices: { tab: 'more', title: '등록된 기기' },
  appearance: { tab: 'more', title: '화면 꾸미기' },
  sounds: { tab: 'more', title: '알림 소리' },
  shortcuts: { tab: 'more', title: '단축키' },
};

const handlers = {};
const stacks = { home: ['home'], plan: ['plan'], notes: ['notes'], claude: ['claude-list'], news: ['news'], status: ['status'], more: ['more'] };
let currentTab = 'claude';
let current = null;

export const currentView = () => current;
export const currentTabName = () => currentTab;
export const viewTitle = (id) => VIEWS[id]?.title || '';
// 화면을 보일 때마다 (사이드바 선택 표시)
const showListeners = [];
export const onShow = (fn) => showListeners.push(fn);
export function registerView(id, h) {
  handlers[id] = h;
}

/* ---------- 화면 이동 기록 (Alt+←/→, 마우스 뒤로·앞으로 버튼) ----------
   탭을 오간 것까지 브라우저처럼 한 줄로 기록한다. 탭 안의 화면 스택(back)과는 따로. */
const hist = [];
let hIdx = -1;
let replaying = false;
function record(id, params) {
  if (replaying) return;
  const cur = hist[hIdx];
  if (cur && cur.id === id && (params === undefined || JSON.stringify(cur.params ?? null) === JSON.stringify(params ?? null))) return;
  hist.splice(hIdx + 1);
  let p;
  try {
    p = params === undefined ? undefined : JSON.parse(JSON.stringify(params));
  } catch {
    p = undefined;
  }
  hist.push({ id, tab: VIEWS[id].tab, params: p });
  if (hist.length > 80) hist.shift();
  hIdx = hist.length - 1;
}
function replay(e, anim) {
  replaying = true;
  try {
    const s = stacks[e.tab];
    const i = s.lastIndexOf(e.id);
    if (i >= 0) stacks[e.tab] = s.slice(0, i + 1);
    else stacks[e.tab] = e.id === s[0] ? [e.id] : [s[0], e.id];
    currentTab = e.tab;
    show(e.id, e.params, anim);
  } finally {
    replaying = false;
  }
}
export function historyBack() {
  if (hIdx <= 0) return false;
  hIdx--;
  replay(hist[hIdx], 'pop');
  return true;
}
export function historyForward() {
  if (hIdx >= hist.length - 1) return false;
  hIdx++;
  replay(hist[hIdx], 'push');
  return true;
}

const section = (id) => document.querySelector(`.view[data-view="${id}"]`);

// anim: 'push'(오른쪽에서 들어옴) | 'pop'(뒤로, 왼쪽에서 돌아옴) | 'fade'(탭 바꾸기) | 'none'
function show(id, params, anim = 'fade') {
  record(id, params);
  if (current && current !== id) handlers[current]?.leave?.();
  const v = VIEWS[id];
  const changed = current !== id;
  current = id;
  $$('.view').forEach((x) => x.classList.toggle('active', x.dataset.view === id));
  const sec = section(id);
  if (sec && changed && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    sec.classList.remove('anim-push', 'anim-pop', 'anim-fade');
    if (anim !== 'none') {
      void sec.offsetWidth; // 같은 애니메이션을 다시 걸 수 있게
      sec.classList.add('anim-' + anim);
      sec.addEventListener('animationend', () => sec.classList.remove('anim-' + anim), { once: true });
    }
    // 탭을 바꿔 들어오면 목록이 순서대로 떠오른다 (css/themes.css .view.enter)
    if (anim === 'fade') {
      sec.classList.add('enter');
      clearTimeout(sec._enterT);
      sec._enterT = setTimeout(() => sec.classList.remove('enter'), 700);
    }
  }
  $('#app').classList.toggle('no-tabbar', !!v.hideTabbar);
  $$('.tabbar button, .side-nav button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === v.tab));
  $('#nav-back').classList.toggle('hidden', stacks[v.tab].length <= 1);
  $('#app').classList.toggle('at-root', stacks[v.tab].length <= 1);
  applyLayout();
  setHeader({ title: v.title });
  handlers[id]?.enter?.(params);
  for (const l of showListeners) l(id, v.tab);
}

// 지금 화면을 다시 연다
export function reenter() {
  if (current) show(current);
}

export function setHeader({ title, sub = '', actions = [] }) {
  if (title !== undefined) $('#nav-title').textContent = title;
  $('#nav-sub').textContent = sub;
  $('#nav-actions').replaceChildren(...actions);
}

export function goTab(tab) {
  // 이미 보고 있는 탭을 다시 누르면 첫 화면으로 돌아간다.
  if (tab === currentTab && current) stacks[tab] = [stacks[tab][0]];
  currentTab = tab;
  show(stacks[tab].at(-1));
}

/* ---------- 넓은 화면 (PC·맥) ---------- */
// 1000px 이상이면 탭바는 왼쪽 세로 막대가 되고, Claude 탭은 왼쪽에 세션 목록·오른쪽에 대화를 같이 띄운다.
const deskQuery = matchMedia('(min-width: 1000px)');
export const isDesk = () => deskQuery.matches;
export const isSplit = () => isDesk() && !!current && VIEWS[current]?.tab === 'claude';
function applyLayout() {
  document.documentElement.classList.toggle('desk', isDesk());
  const views = $('.views');
  views?.classList.toggle('split', isSplit());
  views?.classList.toggle('no-chat', isSplit() && current === 'claude-list');
}
deskQuery.addEventListener('change', () => {
  applyLayout();
  window.dispatchEvent(new Event('layout-change'));
});

export function push(id, params) {
  const tab = VIEWS[id].tab;
  if (tab !== currentTab) stacks[tab] = [stacks[tab][0]];
  // 같은 화면을 또 열면(대화 → 다른 대화) 쌓지 않고 바꾼다
  if (tab === currentTab && stacks[tab].at(-1) === id) {
    show(id, params, 'none');
    return;
  }
  stacks[tab].push(id);
  currentTab = tab;
  show(id, params, 'push');
}

export function back(anim = 'pop') {
  const s = stacks[currentTab];
  if (s.length > 1) {
    s.pop();
    show(s.at(-1), undefined, anim);
    return true;
  }
  return false;
}

export function initNav() {
  $$('.tabbar button').forEach((b) => (b.onclick = () => goTab(b.dataset.tab)));
  $('#nav-back').onclick = () => back();
  $$('[data-push]').forEach((b) => (b.onclick = () => push(b.dataset.push)));
  initEdgeBack();
}

// 화면 왼쪽 가장자리에서 오른쪽으로 밀면 지금 화면이 손가락을 따라 밀려나고 아래에 이전 화면이 보인다.
// 반 이상 밀거나 빠르게 튕기면 뒤로 간다. 원격 화면에서는 가장자리 밀기도 PC 조작이라 쓰지 않는다.
function initEdgeBack() {
  let drag = null;
  const reset = (d) => {
    for (const sec of [d.cur, d.prev]) {
      sec.style.transition = '';
      sec.style.transform = '';
    }
    d.cur.classList.remove('dragging');
    d.prev.classList.remove('peek');
  };
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    const s = stacks[currentTab];
    // 사진 뷰어가 떠 있으면 가장자리 밀기는 뷰어의 사진 넘기기다
    // 시트·검색 팔레트가 떠 있으면 가장자리 밀기를 받지 않는다
    if (t.clientX > 24 || s.length < 2 || e.touches.length > 1 || document.body.classList.contains('viewer-open') || document.querySelector('.sheet-backdrop, .palette:not(.hidden)')) return (drag = null);
    const cur = section(current);
    const prev = section(s.at(-2));
    if (!cur || !prev) return (drag = null);
    drag = { x0: t.clientX, y0: t.clientY, t0: Date.now(), dx: 0, mode: null, cur, prev, w: cur.offsetWidth || innerWidth };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const t = e.touches[0];
    const dx = t.clientX - drag.x0;
    const dy = t.clientY - drag.y0;
    if (!drag.mode && Math.abs(dx) + Math.abs(dy) > 8) {
      drag.mode = dx > Math.abs(dy) ? 'h' : 'v';
      if (drag.mode === 'h') {
        drag.cur.classList.add('dragging');
        drag.prev.classList.add('peek');
      }
    }
    if (drag.mode !== 'h') return;
    e.preventDefault();
    drag.dx = Math.max(0, dx);
    const p = drag.dx / drag.w;
    drag.cur.style.transition = drag.prev.style.transition = 'none';
    drag.cur.style.transform = `translateX(${drag.dx}px)`;
    drag.prev.style.transform = `translateX(${-30 * (1 - p)}%)`;
  }, { passive: false });
  // iOS 가 터치를 취소하면(앱 전환·알림 등) touchend 가 오지 않는다. 그때는 제자리로 되돌린다.
  const cancel = () => {
    const d = drag;
    drag = null;
    if (d) reset(d);
  };
  document.addEventListener('touchcancel', cancel);
  document.addEventListener('visibilitychange', () => document.hidden && cancel());
  document.addEventListener('touchend', () => {
    const d = drag;
    drag = null;
    if (!d || d.mode !== 'h') return;
    const v = d.dx / Math.max(1, Date.now() - d.t0); // px/ms
    const go = d.dx > d.w * 0.35 || (v > 0.5 && d.dx > 40);
    const ease = 'transform .22s cubic-bezier(.2,.8,.2,1)';
    d.cur.style.transition = d.prev.style.transition = ease;
    d.cur.style.transform = go ? `translateX(${d.w}px)` : '';
    d.prev.style.transform = go ? 'translateX(0)' : 'translateX(-30%)';
    setTimeout(() => {
      reset(d);
      if (go) back('none');
    }, 220);
  });
}
