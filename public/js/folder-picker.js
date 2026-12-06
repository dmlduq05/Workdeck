// 이 컴퓨터의 폴더를 직접 둘러보고 고르는 바텀 시트. 고른 경로(문자열) 또는 취소 시 null 을 돌려준다.
// Windows: C:\Users\이름\... — 처음에는 홈 폴더에서 시작하고, 드라이브 맨 위에서 위로 가면 드라이브 목록이 나온다.
// macOS: /Users/이름/... — 처음에는 홈 폴더, 맨 위는 /.
import { el, icon, api, sheet, fmt, toastError, M } from './core.js';

export function pickFolder({ title = '폴더 선택', start = '', recent = [], allowNone = false, noneLabel = '' } = {}) {
  const mac = M() === '맥';
  let current = '';
  let home = '';
  const body = el('div', 'picker');

  if (recent.length) {
    const row = el('div', 'chip-row picker-recent');
    for (const f of recent) {
      const c = el('button', 'chip');
      c.append(icon('clock'), el('span', null, fmt.base(f)));
      c.title = f;
      c.onclick = () => go(f);
      row.appendChild(c);
    }
    body.appendChild(row);
  }

  const bar = el('div', 'pathbar picker-bar');
  const up = el('button', 'icon-btn');
  up.setAttribute('aria-label', '상위 폴더');
  up.appendChild(icon('arrow-up'));
  const crumbs = el('div', 'crumbs');
  bar.append(up, crumbs);
  body.appendChild(bar);

  const list = el('div', 'group picker-list');
  body.appendChild(list);

  const chosen = el('div', 'picker-chosen');
  body.appendChild(chosen);

  // Windows: null = 드라이브 목록
  const parentOf = (p) => {
    if (mac) {
      const s = p.replace(/\/+$/, '');
      const i = s.lastIndexOf('/');
      return i > 0 ? s.slice(0, i) : '/';
    }
    const s = p.replace(/[\\/]+$/, '');
    if (/^[A-Za-z]:$/.test(s)) return null;
    const i = s.lastIndexOf('\\');
    return i > 2 ? s.slice(0, i) : s.slice(0, 2) + '\\';
  };
  const joinPath = (dir, name) => (mac ? dir.replace(/\/$/, '') + '/' + name : dir ? dir.replace(/\\?$/, '\\') + name : name);
  up.onclick = () => go(parentOf(current));

  function crumb(label, target) {
    crumbs.appendChild(el('span', 'sep', '›'));
    const b = el('button', null, label);
    b.onclick = () => go(target);
    crumbs.appendChild(b);
  }

  function drawCrumbs() {
    crumbs.replaceChildren();
    const h = el('button');
    h.setAttribute('aria-label', '홈 폴더');
    h.appendChild(icon('home'));
    h.onclick = () => go(home);
    crumbs.appendChild(h);
    if (mac) {
      // 홈 폴더 안이면 홈 다음부터, 아니면 / 부터 보여 준다
      const inHome = home && (current === home || current.startsWith(home + '/'));
      let acc = inHome ? home : '';
      for (const part of (inHome ? current.slice(home.length) : current).split('/').filter(Boolean)) {
        acc = acc.replace(/\/$/, '') + '/' + part;
        crumb(part, acc);
      }
    } else {
      const d = el('button');
      d.setAttribute('aria-label', '드라이브 목록');
      d.appendChild(icon('drive'));
      d.onclick = () => go(null);
      crumbs.appendChild(d);
      let acc = '';
      for (const part of current.replace(/\\$/, '').split('\\').filter(Boolean)) {
        acc = acc ? acc.replace(/\\?$/, '\\') + part : part + '\\';
        crumb(part, acc);
      }
    }
    requestAnimationFrame(() => (crumbs.scrollLeft = crumbs.scrollWidth));
    up.disabled = !current || current === '/';
    chosen.replaceChildren();
    if (current) chosen.append(icon('folder'), el('span', null, current));
    else chosen.appendChild(el('span', 'muted', mac ? '폴더를 고르세요' : '드라이브를 고르세요'));
    selectBtn && (selectBtn.disabled = !current);
  }

  async function go(p) {
    list.replaceChildren(el('div', 'row empty', '불러오는 중'));
    try {
      const data = await api(p === null ? '/api/pc/dirs?drives=1' : '/api/pc/dirs?path=' + encodeURIComponent(p || ''));
      current = data.path;
      home = data.home || home;
      drawCrumbs();
      list.replaceChildren();
      for (const e of data.entries) {
        const full = joinPath(current, e.name);
        const row = el('button', 'row has-icon');
        const ri = el('span', 'row-icon amber');
        ri.appendChild(icon(current || mac ? 'folder' : 'drive'));
        const main = el('span', 'row-main');
        main.appendChild(el('span', 'row-title', e.name));
        row.append(ri, main, icon('chevron', 'chev'));
        row.onclick = () => go(full);
        list.appendChild(row);
      }
      if (!data.entries.length) list.appendChild(el('div', 'row empty', '하위 폴더가 없습니다'));
      list.scrollTop = 0;
    } catch (e) {
      toastError(e);
      if (mac ? p && p !== '/' && p !== home : p !== null && p !== home) go(mac ? parentOf(p) : p ? parentOf(p) : null);
    }
  }

  const actions = [{ label: '취소', kind: 'soft', value: null }];
  if (allowNone) actions.push({ label: noneLabel || '선택 안 함', kind: 'soft', value: '' });
  actions.push({ label: allowNone ? '선택' : '이 폴더 선택', kind: 'primary', value: () => current || null });
  const done = sheet({ title, body, actions });
  // 시트의 마지막 버튼(선택)을 현재 위치에 따라 켜고 끈다.
  const selectBtn = [...document.querySelectorAll('.sheet-actions .btn')].at(-1);
  go(start);
  return done;
}
