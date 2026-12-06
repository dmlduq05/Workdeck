// 단축키 (PC·맥 키보드): 목록(기본값) · 바꾼 키(이 기기에 저장) · 누른 키 읽기 · 표시 · 단축키 보기(Ctrl+/) · 설정 화면.
// 키는 e.code 로 읽는다 — 한글 입력 상태에서도 Ctrl+K 같은 글자 키가 그대로 먹게 (e.key 는 'ㅏ'·'ㅅ' 이 된다). 맥의 ⌘ 는 Ctrl 로 친다.
// 이전·다음 화면(Alt+←/→ · 마우스 뒤로·앞으로 버튼)은 nav.js 의 화면 이동 기록을 따라간다.
import { $, $$, el, icon, store, sheet, closeSheet, toast, confirmSheet } from './core.js';
import { goTab, back, historyBack, historyForward, isDesk, registerView, setHeader, push } from './nav.js';
import { openChat } from './claude.js';

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// 탭 단축키는 자리 순서 (지금 탭 막대·사이드바에 보이는 순서로 1번째, 2번째 …)
export const ACTIONS = [
  { id: 'palette', label: '검색·명령', def: 'Ctrl+K', group: '전체' },
  { id: 'newSession', label: '새 Claude 세션', def: 'Ctrl+Alt+N', group: '전체' },
  { id: 'find', label: '목록에서 찾기', def: 'Ctrl+F', group: '전체', hint: '찾기 칸이 없는 화면은 브라우저 찾기' },
  { id: 'back', label: '이전 화면', def: 'Alt+←', group: '전체', hint: '마우스 뒤로 버튼도' },
  { id: 'forward', label: '다음 화면', def: 'Alt+→', group: '전체', hint: '마우스 앞으로 버튼도' },
  { id: 'sidebar', label: '사이드바 접기/펴기', def: 'Ctrl+B', group: '전체', hint: '넓은 화면' },
  { id: 'help', label: '단축키 보기', def: 'Ctrl+/', group: '전체' },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ id: 'tab.' + n, label: n + '번째 탭', def: 'Ctrl+' + n, group: '탭', tab: n })),
];
const BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));

// 브라우저가 먼저 가져가서 화면이 받을 수 없는 조합 (Chrome)
export const RESERVED = new Set(['Ctrl+N', 'Ctrl+Shift+N', 'Ctrl+T', 'Ctrl+Shift+T', 'Ctrl+W', 'Ctrl+Shift+W', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Q', 'Alt+F4', 'Ctrl+L', 'Ctrl+R']);

const CODE = {
  Slash: '/', Backslash: '\\', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
  Minus: '-', Equal: '=', Backquote: '`', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Enter: 'Enter', NumpadEnter: 'Enter', Space: 'Space', Escape: 'Esc', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
};
function keyName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return code.slice(6);
  if (/^F\d{1,2}$/.test(code)) return code;
  return CODE[code] || null;
}

// 누른 키 → 'Ctrl+Alt+N' 같은 글자. 수정 키만 누른 것이면 null.
export function comboOf(e) {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key)) return null;
  const k = keyName(e.code);
  if (!k) return null;
  const mods = [];
  if (e.ctrlKey || (IS_MAC && e.metaKey)) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, k].join('+');
}

const custom = () => store.get('keys', {}) || {};
export const bindingOf = (id) => (id in custom() ? custom()[id] : BY_ID[id]?.def) || '';
export function setBinding(id, combo) {
  const c = { ...custom() };
  if (combo === BY_ID[id]?.def) delete c[id];
  else c[id] = combo || ''; // '' = 끔
  store.set('keys', c);
  window.dispatchEvent(new Event('keys-change'));
}
export function resetBindings() {
  store.set('keys', {});
  window.dispatchEvent(new Event('keys-change'));
}
export const conflictOf = (id, combo) => (combo ? ACTIONS.find((b) => b.id !== id && bindingOf(b.id) === combo) || null : null);
const actionFor = (e) => {
  const c = comboOf(e);
  return c ? ACTIONS.find((a) => bindingOf(a.id) === c) || null : null;
};

// 화면에 보이는 글자: 'Ctrl+K' → ['Ctrl', 'K'] (맥은 ⌘ · ⌥ · ⇧)
export function keyParts(combo) {
  if (!combo) return [];
  return combo.split('+').map((p) => (IS_MAC ? { Ctrl: '⌘', Alt: '⌥', Shift: '⇧' }[p] || p : p));
}
export const keyLabel = (id) => keyParts(bindingOf(id)).join(IS_MAC ? '' : '+');
export const showHints = () => store.get('showKeys', true) !== false;

function kbds(combo) {
  const f = document.createDocumentFragment();
  for (const p of keyParts(combo)) f.appendChild(el('kbd', null, p));
  return f;
}

// 사이드바·툴팁의 단축키 표시를 지금 키에 맞춘다 (data-key 가 붙은 kbd · data-key-title 이 붙은 요소)
export function paintHints(root = document) {
  document.documentElement.classList.toggle('hide-keys', !showHints());
  for (const k of root.querySelectorAll('kbd[data-key]')) {
    const l = keyLabel(k.dataset.key);
    k.textContent = l;
    k.hidden = !l;
  }
  for (const n of root.querySelectorAll('[data-key-title]')) {
    const base = n.dataset.keyTitle;
    const l = keyLabel(n.dataset.keyFor || '');
    n.title = l && showHints() ? `${base} (${l})` : base;
  }
}

/* ---------- 탭 · 사이드바 ---------- */

// 지금 보이는 탭 순서 (화면 꾸미기 › 탭 구성 그대로)
export function visibleTabs() {
  return $$('.tabbar button[data-tab]:not(.hidden)').map((b) => ({ id: b.dataset.tab, label: b.querySelector(':scope > span:last-child')?.textContent || b.dataset.tab }));
}
export function toggleSidebar(on) {
  const A = window.pcrAppearance;
  const next = typeof on === 'boolean' ? on : !A.get().navCollapsed;
  A.set({ navCollapsed: next });
  window.dispatchEvent(new Event('sidebar-change'));
  setTimeout(() => window.dispatchEvent(new Event('resize')), 300);
}

/* ---------- 누른 키 처리 ---------- */

const typing = (e) => {
  const t = e.target;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};
const paletteOpen = () => !$('#palette')?.classList.contains('hidden');
const sheetUp = () => !!document.querySelector('.sheet-backdrop');
const viewerUp = () => document.body.classList.contains('viewer-open');
let capturing = false; // 설정에서 새 키를 받는 중

async function run(id) {
  if (id === 'palette') return (await import('./palette.js')).openPalette();
  if (id === 'newSession') {
    goTab('claude');
    return openChat({});
  }
  if (id === 'sidebar') return isDesk() ? toggleSidebar() : false;
  if (id === 'back') return historyBack() || back();
  if (id === 'forward') return historyForward();
  if (id === 'help') return showShortcuts();
  if (id === 'find') {
    const inp = document.querySelector('.view.active input[type="search"]');
    if (!inp) return false;
    inp.focus();
    inp.select?.();
    return;
  }
  if (id.startsWith('tab.')) {
    const t = visibleTabs()[Number(id.slice(4)) - 1];
    if (!t) return false;
    return goTab(t.id);
  }
  return false;
}

function onKey(e) {
  if (capturing || e.defaultPrevented) return;
  const a = actionFor(e);
  if (a) {
    const combo = bindingOf(a.id);
    // Ctrl/Alt 없는 키(사용자가 그렇게 바꾼 경우)는 입력 중이면 글자로 둔다
    if (!/Ctrl|Alt/.test(combo) && typing(e)) return;
    if (a.id !== 'palette' && (paletteOpen() || (sheetUp() && a.id !== 'help'))) return;
    if (a.id === 'find' && !document.querySelector('.view.active input[type="search"]')) return; // 브라우저 찾기 그대로
    if (a.id === 'sidebar' && !isDesk()) return;
    if (a.id.startsWith('tab.') && !visibleTabs()[Number(a.id.slice(4)) - 1]) return;
    e.preventDefault();
    run(a.id);
    return;
  }
  // Esc: 위에 뜬 것부터 닫고, 없으면 탭 안 이전 화면
  if (e.key === 'Escape' && !e.isComposing) {
    if (paletteOpen() || viewerUp()) return; // 팔레트·뷰어가 스스로 닫는다
    if (sheetUp()) {
      e.preventDefault();
      return closeSheet();
    }
    if (!typing(e) && back()) e.preventDefault();
  }
}

// 마우스 뒤로(3번)·앞으로(4번) 버튼 → 앱 안의 이전·다음 화면. 브라우저가 페이지를 떠나지 않게 기본 동작을 막는다.
function onMouse(e) {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  if (e.type !== 'mouseup') return;
  if (sheetUp()) return e.button === 3 && closeSheet();
  if (paletteOpen()) return e.button === 3 && import('./palette.js').then((m) => m.closePalette());
  if (e.button === 3) historyBack() || back();
  else historyForward();
}

/* ---------- 단축키 보기 (Ctrl+/) ---------- */

function actionLabel(a) {
  if (a.tab) return visibleTabs()[a.tab - 1]?.label || a.label;
  return a.label;
}
function grouped() {
  const out = [];
  for (const a of ACTIONS) {
    if (a.tab && !visibleTabs()[a.tab - 1]) continue; // 없는 자리 탭은 뺀다
    let g = out.find((x) => x.name === a.group);
    if (!g) out.push((g = { name: a.group, items: [] }));
    g.items.push(a);
  }
  return out;
}

export function showShortcuts() {
  const body = el('div', 'shortcuts');
  for (const g of grouped()) {
    body.appendChild(el('div', 'sc-group', g.name));
    for (const a of g.items) {
      const r = el('div', 'sc-row');
      const k = el('span', 'sc-keys');
      const b = bindingOf(a.id);
      if (b) k.appendChild(kbds(b));
      else k.appendChild(el('span', 'muted', '끔'));
      r.append(el('span', 'sc-label', actionLabel(a)), k);
      body.appendChild(r);
    }
  }
  const more = el('div', 'sc-row');
  more.append(el('span', 'sc-label', '마우스 뒤로·앞으로 버튼'), el('span', 'sc-keys muted', '이전·다음 화면'));
  body.appendChild(more);
  const edit = el('button', 'btn soft wide', '키 바꾸기');
  edit.onclick = () => {
    closeSheet();
    goTab('more');
    push('shortcuts');
  };
  body.appendChild(edit);
  sheet({ title: '단축키', body });
}

/* ---------- 설정 화면 (더보기 › 단축키) ---------- */

// 새 키 받기: 누른 조합을 보여 주고 [저장]. Esc = 취소, Backspace = 끄기
function captureKey(a) {
  return new Promise((resolve) => {
    let combo = bindingOf(a.id);
    const live = el('div', 'key-live');
    const msg = el('p', 'muted', '바꿀 키를 누르세요 · Esc 취소 · Backspace 끄기');
    const paint = () => {
      live.replaceChildren(combo ? kbds(combo) : el('span', 'muted', '끔'));
    };
    paint();
    const box = el('div', 'key-capture');
    box.append(el('b', null, actionLabel(a)), live, msg);
    capturing = true;
    const onDown = (e) => {
      if (e.key === 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return closeSheet(null);
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey) {
        combo = '';
        return paint();
      }
      const c = comboOf(e);
      if (!c) return;
      if (RESERVED.has(c)) {
        msg.textContent = `${keyParts(c).join('+')} 는 브라우저가 먼저 써서 고를 수 없어요`;
        return;
      }
      combo = c;
      msg.textContent = '이 키로 할까요?';
      paint();
    };
    document.addEventListener('keydown', onDown, true);
    sheet({
      title: '키 바꾸기',
      body: box,
      actions: [
        { label: '취소', kind: 'soft', value: null },
        { label: '저장', kind: 'primary', value: () => combo },
      ],
    }).then((v) => {
      document.removeEventListener('keydown', onDown, true);
      capturing = false;
      resolve(v);
    });
  });
}

function renderSettings() {
  const box = $('#shortcuts');
  box.replaceChildren();
  const showRow = el('div', 'row has-icon setting-row');
  const ic = el('span', 'row-icon blue');
  ic.appendChild(icon('keyboard'));
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', '단축키 표시'), el('span', 'row-sub', '사이드바·검색 창 옆에 키를 보여 줘요'));
  const sw = el('button', 'switch' + (showHints() ? ' on' : ''));
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(showHints()));
  sw.appendChild(el('i'));
  sw.onclick = () => {
    store.set('showKeys', !showHints());
    sw.classList.toggle('on', showHints());
    sw.setAttribute('aria-checked', String(showHints()));
    paintHints();
  };
  showRow.append(ic, main, sw);
  const head0 = el('div', 'section-head');
  head0.appendChild(el('span', null, '표시'));
  const g0 = el('div', 'group');
  g0.appendChild(showRow);
  box.append(head0, g0);

  for (const g of grouped()) {
    const head = el('div', 'section-head');
    head.appendChild(el('span', null, g.name === '전체' ? '단축키' : g.name));
    const grp = el('div', 'group');
    for (const a of g.items) {
      const r = el('div', 'row key-row');
      const m = el('span', 'row-main');
      m.appendChild(el('span', 'row-title', actionLabel(a)));
      if (a.hint) m.appendChild(el('span', 'row-sub', a.hint));
      const kb = el('button', 'key-btn');
      const cur = bindingOf(a.id);
      kb.appendChild(cur ? kbds(cur) : el('span', 'muted', '끔'));
      kb.setAttribute('aria-label', `${actionLabel(a)} 키 바꾸기`);
      kb.onclick = async () => {
        const c = await captureKey(a);
        if (c == null) return;
        const other = conflictOf(a.id, c);
        if (other) {
          if (!(await confirmSheet('키가 겹쳐요', `${keyParts(c).join('+')} 는 지금 '${actionLabel(other)}' 에 쓰고 있어요. 그쪽은 끄고 여기에 쓸까요?`, { ok: '바꾸기' }))) return;
          setBinding(other.id, '');
        }
        setBinding(a.id, c);
        renderSettings();
      };
      const end = el('span', 'key-end');
      end.appendChild(kb);
      if (cur !== a.def) {
        const rs = el('button', 'icon-btn', null);
        rs.appendChild(icon('restart'));
        rs.setAttribute('aria-label', '기본값으로');
        rs.title = '기본값 ' + keyParts(a.def).join('+');
        rs.onclick = () => {
          setBinding(a.id, a.def);
          renderSettings();
        };
        end.appendChild(rs);
      }
      r.append(m, end);
      grp.appendChild(r);
    }
    box.append(head, grp);
  }
  const reset = el('button', 'btn ghost wide', '모두 기본값으로');
  reset.onclick = () => {
    resetBindings();
    renderSettings();
    toast('단축키를 기본값으로 돌렸어요');
  };
  box.append(reset, el('p', 'footnote', '단축키는 이 기기에만 저장돼요. 화면 키보드(폰)에서는 쓰지 않아요.'));
}

registerView('shortcuts', {
  enter() {
    setHeader({});
    renderSettings();
  },
});

export function initKeys() {
  document.addEventListener('keydown', onKey);
  for (const t of ['mousedown', 'mouseup', 'auxclick']) window.addEventListener(t, onMouse, true);
  window.addEventListener('keys-change', () => paintHints());
  paintHints();
}
