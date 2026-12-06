// 화면 꾸미기 (더보기 → 화면 꾸미기 · 넓은 화면은 사이드바 아래): 밝기·테마 7개·강조 색·배경 그림·글자 크기·간격·아이콘·
// 모서리·대화 배경·말풍선·움직임, 탭 구성(보일 탭·순서), 넓은 화면의 목록·뷰어·사이드바. 값은 theme.js 의 window.pcrAppearance 가
// 저장·적용한다 (기기마다). 넓은 화면에서는 세션 목록과 오른쪽 뷰어 가장자리를 끌어 너비를 바꿀 수 있다.
// 이 화면에서 바꾼 값은 다시 그리지 않고 표시만 제자리에서 고친다 — 끌던 슬라이더·열린 색 고르개가 사라지지 않게.
import { $, el, icon, toast, toastError, api, confirmSheet } from './core.js';
import { registerView, setHeader, goTab, isDesk } from './nav.js';
import { clawd } from './mascot.js';
import { TAB_SPR, sprite } from './sprites.js';
import { toggleSidebar, keyLabel } from './keys.js';

const A = () => window.pcrAppearance;

const THEMES = [
  ['deck', 'Deck'],
  ['ocean', 'Ocean'],
  ['forest', 'Forest'],
  ['sakura', 'Sakura'],
  ['sunset', 'Sunset'],
  ['mono', 'Mono'],
  ['retro', 'Retro'],
];
// 강조 색 10개 (코랄 = 예전 기본색)
const SWATCHES = [
  ['#d9734f', '코랄'],
  ['#6d5dfc', '보라'],
  ['#0a7cff', '파랑'],
  ['#06aed5', '청록'],
  ['#14a05a', '초록'],
  ['#84cc16', '연두'],
  ['#f2a60c', '노랑'],
  ['#e5484d', '빨강'],
  ['#e5508f', '분홍'],
  ['#8b5cf6', '라벤더'],
];
const SCALES = [
  [0.92, '작게'],
  [1, '보통'],
  [1.08, '크게'],
  [1.16, '아주 크게'],
];
const RADII = [
  ['square', '각지게'],
  ['round', '둥글게'],
  ['rounder', '더 둥글게'],
];
const CHATBG = [
  ['none', '없음'],
  ['soft', '은은한 빛'],
  ['dots', '점'],
  ['grid', '모눈'],
];
const BUBBLES = [
  ['accent', '강조 색'],
  ['dark', '먹색'],
];
const BUILTIN = [
  ['hero-morning', '아침'],
  ['hero-day', '낮'],
  ['hero-evening', '저녁'],
  ['hero-night', '밤'],
];
// 탭바에서 빼지 못하는 탭 (Claude 는 첫 화면, 더보기는 숨긴 탭으로 가는 길)
const FIXED = new Set(['claude', 'more']);

/* ---------- 탭 구성 ---------- */

let tabOrder = []; // 원래 HTML 순서 (처음 한 번)
function tabButtons() {
  return [...document.querySelectorAll('.tabbar button[data-tab]')];
}
function tabLabel(id) {
  return tabButtons().find((b) => b.dataset.tab === id)?.querySelector(':scope > span:last-child')?.textContent || id;
}
function tabIcon(id) {
  return tabButtons().find((b) => b.dataset.tab === id)?.querySelector('use')?.getAttribute('href')?.slice(3) || 'grid';
}
// Claude 탭은 픽셀 마스코트를 탭 막대에 끼운다 (나머지 탭의 픽셀 그림은 index.html 에 img.spr 로 있다)
function emojiIcon(id, cls = '') {
  return id === 'claude' ? clawd(cls) : null;
}
function addTabEmoji() {
  for (const b of tabButtons()) {
    const box = b.querySelector('.tab-icon');
    if (!box || box.querySelector('.emoji-ic, .clawd')) continue;
    const e = emojiIcon(b.dataset.tab, 'tab-emoji');
    if (e) box.prepend(e);
  }
}
function rowIcon(id) {
  const ic = el('span', 'row-icon accent');
  ic.appendChild(icon(tabIcon(id)));
  const e = emojiIcon(id, 'row-emoji');
  if (e) ic.appendChild(e);
  else if (TAB_SPR[id]) ic.dataset.spr = TAB_SPR[id];
  return ic;
}

// 기본 탭바: 자주 쓰는 다섯 개만. 나머지(뉴스·유튜브·전략·상태·파일·터미널 등)는 더보기 맨 위 "탭" 묶음으로 간다.
const DEFAULT_SHOWN = ['home', 'claude', 'plan', 'notes', 'more'];

// 저장된 구성: [{ id, show }] (순서 = 배열 순서). 저장에 없는 탭은 기본 순서·기본 보임 규칙으로 붙인다.
function tabConfig() {
  const saved = A().get().tabs;
  const list = Array.isArray(saved) ? saved.filter((t) => tabOrder.includes(t.id)) : [];
  const preferred = [...DEFAULT_SHOWN.filter((id) => tabOrder.includes(id)), ...tabOrder.filter((id) => !DEFAULT_SHOWN.includes(id))];
  for (const id of preferred) if (!list.some((t) => t.id === id)) list.push({ id, show: DEFAULT_SHOWN.includes(id) });
  // 더보기는 항상 맨 끝
  const more = list.findIndex((t) => t.id === 'more');
  if (more >= 0 && more !== list.length - 1) list.push(...list.splice(more, 1));
  return list.map((t) => ({ ...t, show: FIXED.has(t.id) ? true : t.show !== false }));
}
function applyTabs() {
  const bar = $('.tabbar');
  if (!bar) return;
  addTabEmoji();
  const btns = new Map(tabButtons().map((b) => [b.dataset.tab, b]));
  for (const t of tabConfig()) {
    const b = btns.get(t.id);
    if (!b) continue;
    b.classList.toggle('hidden', !t.show);
    bar.appendChild(b); // 순서대로 다시 붙인다
  }
  renderHiddenTabs();
}
// 숨긴 탭은 더보기 맨 위에 바로가기로
function renderHiddenTabs() {
  const more = document.querySelector('.view[data-view="more"] .pad');
  if (!more) return;
  let box = $('#hidden-tabs');
  const hidden = tabConfig().filter((t) => !t.show);
  if (!hidden.length) return box?.remove(), $('#hidden-tabs-head')?.remove();
  if (!box) {
    const head = el('div', 'section-head');
    head.id = 'hidden-tabs-head';
    head.appendChild(el('span', null, '탭'));
    box = el('div', 'group');
    box.id = 'hidden-tabs';
    more.prepend(head, box);
  }
  box.replaceChildren(
    ...hidden.map((t) => {
      const r = el('button', 'row nav has-icon');
      r.append(rowIcon(t.id), el('span', 'row-main', null));
      r.querySelector('.row-main').appendChild(el('span', 'row-title', tabLabel(t.id)));
      r.appendChild(icon('chevron', 'chev'));
      r.onclick = () => goTab(t.id);
      return r;
    }),
  );
}

/* ---------- 작은 부품 ---------- */

function seg(options, value, onPick, key) {
  const s = el('div', 'segmented');
  if (key) s.dataset.seg = key;
  for (const [v, label, spr] of options) {
    const b = el('button', String(v) === String(value) ? 'active' : '');
    b.dataset.k = String(v);
    if (spr) b.appendChild(spr.startsWith('spr:') ? sprite(spr.slice(4), 'sm', 'always') : icon(spr));
    b.appendChild(document.createTextNode(label));
    b.onclick = () => {
      onPick(v);
      [...s.children].forEach((c) => c.classList.toggle('active', c === b));
    };
    s.appendChild(b);
  }
  return s;
}

function row(title, sub, control, iconName, tone) {
  const r = el('div', 'row has-icon setting-row');
  const ic = el('span', 'row-icon ' + (tone || 'violet'));
  ic.appendChild(icon(iconName));
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title', title));
  if (sub) main.appendChild(el('span', 'row-sub', sub));
  r.append(ic, main);
  if (control) {
    const wrap = el('div', 'setting-control');
    wrap.appendChild(control);
    r.appendChild(wrap);
  }
  return r;
}

function head(title, count) {
  const h = el('div', 'section-head');
  h.appendChild(el('span', null, title));
  if (count) h.appendChild(el('span', 'count', count));
  return h;
}

function section(title, ...rows) {
  const f = document.createDocumentFragment();
  const g = el('div', 'group');
  g.append(...rows.filter(Boolean));
  f.append(head(title), g);
  return f;
}

function toggle(on, onChange) {
  const b = el('button', 'switch' + (on ? ' on' : ''));
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(on));
  b.appendChild(el('i'));
  b.onclick = () => {
    const v = !b.classList.contains('on');
    b.classList.toggle('on', v);
    b.setAttribute('aria-checked', String(v));
    onChange(v);
  };
  return b;
}

function range(min, max, value, onChange, fmt, step = 10) {
  const w = el('div', 'range');
  const input = el('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(Math.min(max, Math.max(min, value)));
  const out = el('span', 'range-val', fmt(Number(input.value)));
  input.oninput = () => {
    out.textContent = fmt(Number(input.value));
    onChange(Number(input.value));
  };
  w.append(input, out);
  return w;
}

/* ---------- 테마 카드 ---------- */

// 미리보기 색: 그 테마의 지금 밝기 (theme.js 의 SKINS 와 css/themes.css 의 값)
function themeVars(key) {
  const [l, d] = A().skins[key] || A().skins.deck;
  const dark = document.documentElement.dataset.theme === 'dark';
  const retro = key === 'retro';
  return {
    '--tp-bg': retro ? (dark ? '#17142a' : '#f6f0e2') : dark ? '#0d0d12' : '#f6f6f9',
    '--tp-side': retro ? (dark ? '#211d38' : '#efe6d2') : dark ? '#15151c' : '#ececf2',
    '--tp-card': retro ? (dark ? '#2a2545' : '#fffaf0') : dark ? '#1e1e27' : '#ffffff',
    '--tp-line': dark ? 'rgba(255,255,255,.14)' : 'rgba(20,18,40,.12)',
    '--tp-accent': dark ? d : l,
  };
}
function themeCard(key, name) {
  const card = el('button', 'theme-card');
  card.dataset.skin = key;
  const prev = el('div', 'theme-prev');
  const side = el('div', 'tp-side');
  for (let i = 0; i < 4; i++) side.appendChild(el('i'));
  const main = el('div', 'tp-main');
  const c1 = el('div', 'tp-card');
  c1.append(el('i'), el('i'), el('i'));
  const c2 = el('div', 'tp-card');
  c2.append(el('i'), el('i'));
  main.append(c1, c2);
  prev.append(side, main);
  const nm = el('div', 'theme-name');
  nm.append(el('span', 'dot'), name);
  card.append(prev, nm);
  card.onclick = () => {
    A().set({ theme: key, accent: '' });
    paint();
  };
  return card;
}

/* ---------- 배경 그림 ---------- */

let bgList = null;
const bgCfg = () => ({ id: '', dim: 0.55, blur: 0, ...(A().get().bg || {}) });
const setBg = (patch) => A().set({ bg: { ...bgCfg(), ...patch } });

// 폰 사진은 크다 → 긴 변 2560px 로 줄여 JPEG 로 올린다 (HEIC 도 Safari 가 그려 주므로 여기서 바뀐다)
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error('그림을 읽지 못했어요'));
      i.src = url;
    });
    const k = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.86));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function bgPicker() {
  const box = el('div', 'group bg-pick');
  const grid = el('div', 'bg-grid');
  const sliders = el('div', 'bg-sliders');
  const tile = (id, title, src, onPick) => {
    const t = el('button', 'bg-tile');
    t.type = 'button';
    t.dataset.bg = id;
    t.title = title;
    if (src) {
      const img = el('img');
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      t.appendChild(img);
    }
    t.onclick = onPick || (() => (setBg({ id }), paintBg()));
    return t;
  };
  const paintBg = () => {
    const cur = bgCfg().id || '';
    grid.querySelectorAll('.bg-tile[data-bg]').forEach((t) => t.classList.toggle('on', t.dataset.bg === cur));
    sliders.classList.toggle('hidden', !cur);
  };
  const draw = () => {
    grid.replaceChildren();
    const none = tile('', '배경 그림 없음');
    none.classList.add('none');
    none.append(icon('x'), el('span', null, '없음'));
    grid.appendChild(none);
    for (const [id, label] of BUILTIN) grid.appendChild(tile(id, label + ' 그림', A().builtinBg[id]));
    for (const it of bgList?.items ?? []) {
      const t = tile(it.id, '올린 그림', '/api/bg/' + it.id);
      const del = el('span', 'bg-del');
      del.setAttribute('role', 'button');
      del.setAttribute('aria-label', '지우기');
      del.appendChild(icon('x'));
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!(await confirmSheet('배경 그림 지우기', '이 그림을 컴퓨터 보관함에서 지울까요? 다른 기기에서 쓰고 있어도 없어져요.', { ok: '지우기', danger: true }))) return;
        await api('/api/bg/' + it.id, { method: 'DELETE' }).catch(toastError);
        if (bgCfg().id === it.id) setBg({ id: '' });
        bgList = await api('/api/bg').catch(() => bgList);
        draw();
      };
      t.appendChild(del);
      grid.appendChild(t);
    }
    const file = el('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.hidden = true;
    const add = tile('+', '그림 올리기', null, () => file.click());
    delete add.dataset.bg;
    add.classList.add('add');
    add.append(icon('plus'), el('span', null, '올리기'));
    file.onchange = async () => {
      const f = file.files?.[0];
      if (!f) return;
      add.classList.add('busy');
      try {
        const blob = await shrinkImage(f);
        const res = await fetch('/api/bg', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob, credentials: 'same-origin' });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || '올리지 못했어요');
        bgList = await api('/api/bg');
        setBg({ id: j.id });
        toast('배경으로 썼어요');
      } catch (e) {
        toastError(e);
      }
      draw();
    };
    grid.append(add, file);
    paintBg();
  };
  const cur = bgCfg();
  const sl = (label, ctl) => {
    const r = el('div', 'bg-sl');
    r.append(el('span', null, label), ctl);
    return r;
  };
  sliders.append(
    sl('덮개', range(0, 90, Math.round(cur.dim * 100), (v) => setBg({ dim: v / 100 }), (v) => v + '%', 5)),
    sl('흐리게', range(0, 24, cur.blur, (v) => setBg({ blur: v }), (v) => v + 'px', 1)),
  );
  box.append(grid, sliders, el('div', 'row-sub bg-hint', '덮개는 그림 위를 바탕색으로 덮는 정도예요 — 라이트는 밝게, 다크는 어둡게 덮여 글자가 잘 읽혀요.'));
  draw();
  if (!bgList) api('/api/bg').then((d) => ((bgList = d), draw())).catch(() => {});
  return box;
}

/* ---------- 설정 화면 ---------- */

// 선택 표시만 지금 값에 맞춘다 (요소는 그대로)
function paint() {
  const box = $('#appearance');
  if (!box?.firstChild) return;
  const a = A().get();
  for (const card of box.querySelectorAll('.theme-card[data-skin]')) {
    const on = card.dataset.skin === a.theme;
    card.classList.toggle('on', on);
    const prev = card.querySelector('.theme-prev');
    for (const [k, v] of Object.entries(themeVars(card.dataset.skin))) prev.style.setProperty(k, v);
    card.querySelector('.dot').style.setProperty('--tp-accent', themeVars(card.dataset.skin)['--tp-accent']);
    const nm = card.querySelector('.theme-name');
    const chk = nm.querySelector('.ic');
    if (on && !chk) nm.appendChild(icon('check'));
    else if (!on && chk) chk.remove();
  }
  const acc = (a.accent || '').toLowerCase();
  box.querySelectorAll('.swatches [data-accent]').forEach((b) => b.classList.toggle('on', b.dataset.accent === acc));
  const custom = box.querySelector('.accent-custom');
  if (custom) custom.classList.toggle('on', !!acc && !SWATCHES.some(([c]) => c === acc));
  const vals = { mode: window.pcrTheme.get(), density: a.density, icons: a.icons, scale: String(a.scale), radius: a.radius, chatbg: a.chatbg, bubble: a.bubble };
  for (const s of box.querySelectorAll('.segmented[data-seg]')) for (const b of s.children) b.classList.toggle('active', b.dataset.k === String(vals[s.dataset.seg]));
  const side = box.querySelector('[data-sw="sidebar"]');
  if (side) {
    side.classList.toggle('on', !!a.navCollapsed);
    side.setAttribute('aria-checked', String(!!a.navCollapsed));
  }
}

function render() {
  const box = $('#appearance');
  const a = A().get();
  box.replaceChildren();

  // 미리 보기: 지금 설정이 대화에서 어떻게 보이는지
  const prev = el('div', 'look-preview');
  const chat = el('div', 'look-chat');
  const u = el('div', 'msg user');
  u.appendChild(el('span', 'msg-text', '오늘 일정 정리해 줘'));
  const as = el('div', 'msg assistant');
  as.appendChild(el('p', null, '네! 오전엔 회의, 오후엔 리뷰가 있어요.'));
  const chip = el('span', 'pill accent');
  chip.append(el('span', 'dot'), '작업 중');
  chat.append(u, as, chip);
  prev.appendChild(chat);
  box.appendChild(prev);

  // 밝기 · 테마
  const modeSeg = seg(
    [
      ['system', '자동'],
      ['light', '라이트', 'sun'],
      ['dark', '다크', 'moon'],
    ],
    window.pcrTheme.get(),
    (v) => (window.pcrTheme.set(v), paint()),
    'mode',
  );
  box.append(section('테마', row('밝기', '자동은 기기 설정(낮·밤)을 따라가요', modeSeg, 'moon')));
  const themes = el('div', 'themes');
  for (const [k, name] of THEMES) themes.appendChild(themeCard(k, name));
  box.append(themes);

  // 강조 색
  const accRow = el('div', 'accent-row');
  const sw = el('div', 'swatches');
  const none = el('button', 'chip', '테마 기본');
  none.dataset.accent = '';
  none.onclick = () => (A().set({ accent: '' }), paint());
  sw.appendChild(none);
  for (const [c, label] of SWATCHES) {
    const b = el('button', 'swatch');
    b.style.setProperty('--sw', c);
    b.dataset.accent = c;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.onclick = () => (A().set({ accent: c }), paint());
    sw.appendChild(b);
  }
  const customWrap = el('label', 'accent-custom');
  customWrap.title = '직접 고르기';
  const custom = el('input');
  custom.type = 'color';
  custom.setAttribute('aria-label', '강조 색 직접 고르기');
  custom.value = /^#[0-9a-f]{6}$/i.test(a.accent) ? a.accent : A().skins[a.theme]?.[document.documentElement.dataset.theme === 'dark' ? 1 : 0] || '#6d5dfc';
  let colorT = 0;
  custom.oninput = () => {
    clearTimeout(colorT);
    colorT = setTimeout(() => (A().set({ accent: custom.value.toLowerCase() }), paint()), 90);
  };
  customWrap.appendChild(custom);
  sw.appendChild(customWrap);
  accRow.appendChild(sw);
  const accGroup = el('div', 'group');
  accGroup.appendChild(accRow);
  box.append(head('강조 색'), accGroup);

  // 배경 그림
  box.append(head('배경 그림'), bgPicker());

  // 읽기 편하게
  box.append(
    section(
      '읽기 편하게',
      row('글자 크기', null, seg(SCALES, a.scale, (v) => A().set({ scale: v }), 'scale'), 'edit', 'blue'),
      row('간격', '촘촘하게 하면 한 화면에 더 많이 보여요', seg([['cozy', '여유'], ['compact', '촘촘']], a.density, (v) => A().set({ density: v }), 'density'), 'layers', 'green'),
      row('아이콘', '픽셀 아이콘은 Aseprite 로 찍은 16px 그림이에요', seg([['pixel', '픽셀', 'spr:home'], ['line', '선', 'home']], a.icons, (v) => A().set({ icons: v }), 'icons'), 'grid', 'amber'),
      row('모서리', a.theme === 'retro' ? 'Retro 테마는 늘 각지게' : null, seg(RADII, a.radius, (v) => A().set({ radius: v }), 'radius'), 'grid', 'violet'),
      row('움직임 줄이기', '화면 전환·효과를 거의 없애요', toggle(a.motion === 'reduce', (on) => A().set({ motion: on ? 'reduce' : 'full' })), 'bolt', 'red'),
    ),
  );
  box.append(
    section(
      '대화',
      row('대화 배경', null, seg(CHATBG, a.chatbg, (v) => A().set({ chatbg: v }), 'chatbg'), 'image', 'amber'),
      row('내 말풍선', null, seg(BUBBLES, a.bubble, (v) => A().set({ bubble: v }), 'bubble'), 'chat', 'violet'),
    ),
  );

  // 탭 구성
  const tabsBox = el('div', 'group tab-config');
  const drawTabs = () => {
    tabsBox.replaceChildren();
    const cfg = tabConfig();
    cfg.forEach((t, i) => {
      const r = el('div', 'row has-icon tab-row' + (t.show ? '' : ' off'));
      const ic = rowIcon(t.id);
      const main = el('span', 'row-main');
      main.appendChild(el('span', 'row-title', tabLabel(t.id)));
      if (FIXED.has(t.id)) main.appendChild(el('span', 'row-sub', '항상 보임'));
      r.append(ic, main);
      const tools = el('span', 'tab-tools');
      const move = (d) => {
        const j = i + d;
        if (j < 0 || j >= cfg.length || cfg[j].id === 'more' || t.id === 'more') return;
        [cfg[i], cfg[j]] = [cfg[j], cfg[i]];
        A().set({ tabs: cfg });
        applyTabs();
        drawTabs();
      };
      if (t.id !== 'more') {
        const up = el('button', 'icon-btn', null);
        up.appendChild(icon('chevron'));
        up.classList.add('up');
        up.setAttribute('aria-label', '위로');
        up.disabled = i === 0;
        up.onclick = () => move(-1);
        const down = el('button', 'icon-btn', null);
        down.appendChild(icon('chevron'));
        down.classList.add('down');
        down.setAttribute('aria-label', '아래로');
        down.disabled = i >= cfg.length - 2;
        down.onclick = () => move(1);
        tools.append(up, down);
      }
      if (!FIXED.has(t.id)) {
        tools.appendChild(
          toggle(t.show, (on) => {
            cfg[i].show = on;
            A().set({ tabs: cfg });
            applyTabs();
            r.classList.toggle('off', !on);
          }),
        );
      }
      r.appendChild(tools);
      tabsBox.appendChild(r);
    });
  };
  drawTabs();
  box.append(head('탭 구성', '숨긴 탭은 더보기에 · 넓은 화면 사이드바도 같은 순서'), tabsBox);

  // 넓은 화면 너비
  const listRange = range(260, 560, a.listW || 360, (v) => A().set({ listW: v }), (v) => v + 'px');
  const sideDefault = Math.round(Math.min(860, Math.max(420, innerWidth * 0.42)));
  const sideRange = range(360, Math.max(600, Math.round(innerWidth * 0.75)), a.sideW || sideDefault, (v) => A().set({ sideW: v }), (v) => v + 'px');
  const sideSw = toggle(!!a.navCollapsed, (on) => toggleSidebar(on));
  sideSw.dataset.sw = 'sidebar';
  box.append(
    section(
      '넓은 화면 (PC·맥)',
      row('사이드바 접기', `${keyLabel('sidebar') || 'Ctrl+B'} 로도 접고 펴요 · 오른쪽 경계를 끌어 너비도 바꿔요`, sideSw, 'sidebar', 'violet'),
      row('세션 목록 너비', '목록 오른쪽 가장자리를 끌어도 바뀌어요', listRange, 'list', 'blue'),
      row('뷰어 너비', '뷰어 왼쪽 가장자리를 끌어도 바뀌어요', sideRange, 'expand', 'green'),
    ),
  );

  const reset = el('button', 'btn ghost wide', '처음 설정으로');
  reset.onclick = () => {
    const keep = A().reset();
    if (keep?.tabs) A().set({ tabs: keep.tabs }); // 탭 구성은 그대로 둔다
    applyTabs();
    render();
    toast('처음 설정으로 돌렸어요 (탭 구성은 그대로)');
  };
  box.append(reset, el('p', 'footnote', '화면 설정은 기기마다 따로 저장돼요.'));
  paint();
}

registerView('appearance', {
  enter() {
    setHeader({});
    render();
  },
});

/* ---------- 넓은 화면: 끌어서 너비 바꾸기 ---------- */

function dragHandle(cls, onMove) {
  const h = el('div', 'resize-handle ' + cls);
  h.setAttribute('aria-hidden', 'true');
  h.addEventListener('pointerdown', (e) => {
    if (!isDesk()) return;
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('resizing');
    const move = (ev) => onMove(ev.clientX);
    const up = () => {
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      h.removeEventListener('pointercancel', up);
      document.documentElement.classList.remove('resizing');
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
  });
  // 두 번 누르면 기본 너비로
  h.addEventListener('dblclick', () => onMove(null));
  return h;
}

function initResize() {
  const views = $('.views');
  if (views && !views.querySelector('.resize-handle.list')) {
    views.appendChild(
      dragHandle('list', (x) => {
        if (x == null) return A().set({ listW: 360 });
        const left = views.getBoundingClientRect().left;
        A().set({ listW: Math.round(Math.min(560, Math.max(260, x - left))) });
      }),
    );
  }
  const viewer = $('#viewer');
  if (viewer && !viewer.querySelector('.resize-handle.side')) {
    viewer.appendChild(
      dragHandle('side', (x) => {
        if (x == null) return A().set({ sideW: 0 });
        A().set({ sideW: Math.round(Math.min(innerWidth * 0.75, Math.max(360, innerWidth - x))) });
      }),
    );
  }
}

export function initAppearance() {
  tabOrder = tabButtons().map((b) => b.dataset.tab);
  applyTabs();
  initResize();
  // 다른 곳(검색 팔레트·단축키)에서 바꿔도 이 화면이 열려 있으면 표시를 맞춘다
  window.addEventListener('appearance-change', () => requestAnimationFrame(paint));
  window.addEventListener('sidebar-change', paint);
}
