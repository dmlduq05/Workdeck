// 오른쪽 클릭 메뉴 (넓은 화면 — workdeck ctxmenu.js 에서 가져옴). 탐색기 메뉴처럼 누른 자리에 뜬다.
//   openMenu({x, y} | {rect}, items, {onClose}) — items: { icon, label, hint, danger, disabled, onClick } 또는 '-'(구분선)
//   닫기: 바깥 누르기 · Esc · 스크롤 · 창 크기 바꾸기 · 다른 창으로. ↑↓ 로 고르고 Enter. 키보드로 열면(Shift+F10) 첫 줄에 포커스.
import { el, icon } from './core.js';

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

let M = null; // { box, onClose, opener }

export const menuOpen = () => !!M;

export function closeMenu() {
  if (!M) return;
  const { box, onClose, opener } = M;
  M = null;
  document.removeEventListener('pointerdown', onDown, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('scroll', closeMenu, true);
  window.removeEventListener('resize', closeMenu);
  window.removeEventListener('blur', closeMenu);
  box.remove();
  if (opener?.isConnected && box.contains(document.activeElement || null)) opener.focus({ preventScroll: true });
  onClose?.();
}

function onDown(e) {
  if (M && !M.box.contains(e.target)) closeMenu();
}

function items() {
  return M ? [...M.box.querySelectorAll('.ctx-item:not(:disabled)')] : [];
}

function onKey(e) {
  if (!M) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    e.stopPropagation();
    const list = items();
    if (!list.length) return;
    const i = list.indexOf(document.activeElement);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    list[n].focus();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    closeMenu();
  }
}

export function openMenu(at, list, { onClose = null, keyboard = false } = {}) {
  closeMenu();
  const box = el('div', 'ctx-menu');
  box.setAttribute('role', 'menu');
  box.tabIndex = -1;
  for (const it of list) {
    if (it === '-') {
      box.appendChild(el('div', 'ctx-sep'));
      continue;
    }
    const b = el('button', 'ctx-item' + (it.danger ? ' danger' : ''));
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    b.append(it.icon ? icon(it.icon) : el('span', 'ctx-noicon'), el('span', 'ctx-label', it.label));
    if (it.hint) b.appendChild(el('kbd', 'ctx-hint', it.hint));
    b.onclick = (e) => {
      e.stopPropagation();
      closeMenu();
      it.onClick?.();
    };
    box.appendChild(b);
  }
  document.body.appendChild(box);
  M = { box, onClose, opener: document.activeElement };

  // 자리: 누른 곳(오른쪽 아래로 펼침), 화면 밖으로 나가면 반대쪽으로
  const W = window.innerWidth;
  const H = window.innerHeight;
  const bw = box.offsetWidth;
  const bh = box.offsetHeight;
  let x = at.rect ? at.rect.left + 12 : at.x;
  let y = at.rect ? at.rect.bottom - 4 : at.y;
  if (x + bw > W - 8) x = Math.max(8, (at.rect ? at.rect.right : x) - bw);
  if (y + bh > H - 8) y = Math.max(8, (at.rect ? at.rect.top : y) - bh);
  box.style.left = Math.round(x) + 'px';
  box.style.top = Math.round(y) + 'px';
  box.style.transformOrigin = `${x === at.x || at.rect ? 'left' : 'right'} ${y >= (at.y ?? 0) ? 'top' : 'bottom'}`;
  if (!reducedMotion()) requestAnimationFrame(() => box.classList.add('in'));
  else box.classList.add('in');

  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', closeMenu, true);
  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);
  (keyboard ? items()[0] : box)?.focus({ preventScroll: true });
}
