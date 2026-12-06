// 화면 마감용 공통 효과: 스켈레톤, 빈 화면, 당겨서 새로고침, 줄 밀어서 버튼 보이기.
import { el, icon } from './core.js';

/* ---------- 스켈레톤 ---------- */

// 목록을 불러오는 동안 회색 줄이 반짝이며 자리를 잡아 둔다.
export function skeletonRows(n = 4, withIcon = true) {
  const f = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const r = el('div', 'row skeleton' + (withIcon ? ' has-icon' : ''));
    if (withIcon) r.appendChild(el('span', 'sk sk-icon'));
    const m = el('span', 'row-main');
    const t = el('span', 'sk sk-line');
    t.style.width = 45 + ((i * 37) % 40) + '%';
    const s = el('span', 'sk sk-line sm');
    s.style.width = 25 + ((i * 23) % 30) + '%';
    m.append(t, s);
    r.appendChild(m);
    f.appendChild(r);
  }
  return f;
}

export function skeletonTiles(n = 6) {
  const f = document.createDocumentFragment();
  for (let i = 0; i < n; i++) f.appendChild(el('div', 'share-tile sk sk-tile'));
  return f;
}

// 빨리 끝나는 요청에서는 깜빡이지 않게, 잠깐 기다렸다가 그래도 안 끝났으면 스켈레톤을 넣는다.
export function skeletonAfter(container, make, ms = 160) {
  const t = setTimeout(() => container.replaceChildren(make()), ms);
  return () => clearTimeout(t);
}

/* ---------- 빈 화면 · 오류 ---------- */

// 목록 안에 들어가는 한 줄짜리 빈 표시 (아이콘 + 글 + 선택 버튼)
export function emptyRow(iconName, text, action) {
  const r = el('div', 'row empty-row');
  const ic = el('span', 'empty-ic');
  ic.appendChild(icon(iconName));
  r.append(ic, el('span', 'empty-text', text));
  if (action) {
    const b = el('button', 'btn soft sm', action.label);
    b.onclick = action.onClick;
    r.appendChild(b);
  }
  return r;
}

/* ---------- 당겨서 새로고침 ---------- */

export function pullToRefresh(scroller, onRefresh) {
  const ind = el('div', 'ptr');
  const spin = el('span', 'ptr-icon');
  spin.appendChild(icon('arrow-up'));
  ind.appendChild(spin);
  scroller.prepend(ind);
  const MAX = 90;
  const TRIGGER = 64;
  let y0 = null;
  let pull = 0;
  let busy = false;
  const set = (h, anim) => {
    ind.style.transition = anim ? 'height .25s ease' : 'none';
    ind.style.height = h + 'px';
    spin.style.transform = `rotate(${h >= TRIGGER ? 0 : 180}deg)`;
    spin.style.opacity = Math.min(1, h / TRIGGER);
  };
  scroller.addEventListener('touchstart', (e) => {
    y0 = !busy && scroller.scrollTop <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null;
    pull = 0;
  }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    const dy = e.touches[0].clientY - y0;
    if (dy <= 0 || scroller.scrollTop > 0) {
      if (pull) set(0, false);
      pull = 0;
      return;
    }
    e.preventDefault(); // 기본 튕김 대신 새로고침 표시를 내린다
    pull = Math.min(MAX, dy * 0.5);
    set(pull, false);
  }, { passive: false });
  scroller.addEventListener('touchcancel', () => {
    if (y0 == null) return;
    y0 = null;
    set(0, true);
  });
  scroller.addEventListener('touchend', async () => {
    if (y0 == null) return;
    y0 = null;
    if (pull < TRIGGER) return set(0, true);
    busy = true;
    ind.classList.add('loading');
    set(48, true);
    try {
      // 요청이 멈춰도 표시가 영영 돌지 않게 15초에서 끊는다
      await Promise.race([onRefresh(), new Promise((r) => setTimeout(r, 15_000))]);
    } catch {}
    busy = false;
    ind.classList.remove('loading');
    set(0, true);
  });
}

/* ---------- 줄 밀어서 버튼 보이기 (메일 앱처럼) ---------- */

let openSwipe = null; // 한 번에 하나만 열어 둔다
let dragging = false;
let idleCbs = [];
const closeOpen = () => openSwipe?.close();
// 목록이 주기적으로 다시 그려지면 열어 둔 줄이 닫혀 버린다. 열려 있거나 미는 중이면 다시 그리기를 미룬다.
export const swipeActive = () => !!openSwipe || dragging;
export function whenSwipeIdle(cb) {
  if (!swipeActive()) return cb();
  if (!idleCbs.includes(cb)) idleCbs.push(cb);
}
function swipeIdle() {
  if (swipeActive()) return;
  const cbs = idleCbs;
  idleCbs = [];
  cbs.forEach((cb) => cb());
}
document.addEventListener('touchstart', (e) => {
  if (openSwipe && !openSwipe.wrap.contains(e.target)) closeOpen();
}, { passive: true });
// 앱을 내리면 열린 줄을 닫고 밀기 상태를 푼다 (돌아왔을 때 목록이 멈춰 있지 않게)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  dragging = false;
  if (openSwipe) closeOpen();
  else setTimeout(swipeIdle, 0);
});

// actions: [{ label, icon, tone: 'amber'|'red'|..., onClick }]
export function swipeRow(row, actions) {
  const wrap = el('div', 'swipe');
  const tray = el('div', 'swipe-actions');
  for (const a of actions) {
    const b = el('button', 'swipe-btn ' + (a.tone || ''));
    b.append(icon(a.icon), el('span', null, a.label));
    b.onclick = (e) => {
      e.stopPropagation();
      api.close();
      a.onClick();
    };
    tray.appendChild(b);
  }
  wrap.append(tray, row);
  const W = 76 * actions.length;
  let x0 = null;
  let y0 = 0;
  let base = 0;
  let pos = 0;
  let mode = null; // null(아직 모름) | 'h'(가로로 미는 중) | 'v'(세로 스크롤)
  const move = (x, anim) => {
    row.style.transition = anim ? 'transform .25s cubic-bezier(.2,.8,.2,1)' : 'none';
    row.style.transform = x ? `translateX(${x}px)` : '';
    pos = x;
    wrap.classList.toggle('open', x < 0);
  };
  const api = {
    wrap,
    close() {
      move(0, true);
      if (openSwipe === api) openSwipe = null;
      setTimeout(swipeIdle, 260); // 닫히는 애니메이션이 끝난 뒤
    },
  };
  row.addEventListener('touchstart', (e) => {
    x0 = e.touches[0].clientX;
    y0 = e.touches[0].clientY;
    base = pos;
    mode = null;
  }, { passive: true });
  row.addEventListener('touchmove', (e) => {
    if (x0 == null) return;
    const dx = e.touches[0].clientX - x0;
    const dy = e.touches[0].clientY - y0;
    if (!mode && Math.abs(dx) + Math.abs(dy) > 8) {
      mode = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
      if (mode === 'h') dragging = true;
    }
    if (mode !== 'h') return;
    e.preventDefault();
    let x = base + dx;
    if (x > 0) x = 0;
    if (x < -W) x = -W - (-W - x) * 0.3; // 끝을 넘으면 고무줄처럼
    move(x, false);
  }, { passive: false });
  // 터치가 취소되면(앱 전환 등) touchend 가 오지 않아 "미는 중" 이 남아 목록이 영영 안 그려진다. 닫고 푼다.
  row.addEventListener('touchcancel', () => {
    if (x0 == null) return;
    x0 = null;
    if (mode !== 'h') return;
    dragging = false;
    api.close();
  });
  row.addEventListener('touchend', () => {
    if (x0 == null) return;
    x0 = null;
    if (mode !== 'h') return;
    dragging = false;
    if (pos < -W / 2) {
      if (openSwipe && openSwipe !== api) closeOpen();
      openSwipe = api;
      move(-W, true);
    } else api.close();
  });
  // 열려 있을 때 줄을 누르면 닫기만 한다 (대화가 열리지 않게)
  row.addEventListener('click', (e) => {
    if (pos < 0) {
      e.stopImmediatePropagation();
      e.preventDefault();
      api.close();
    }
  }, true);
  return wrap;
}
