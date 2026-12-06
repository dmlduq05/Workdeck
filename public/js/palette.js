// 검색·명령 팔레트 (Ctrl+K · 사이드바 검색 · 폰은 탭 첫 화면 위 돋보기). 화면 이동 · 명령 · Claude 세션을 한 칸에서 찾는다.
// 한글 초성 검색 지원 (예: "ㅇㅈ" → 일정). 두 글자 이상이면 Claude 세션 전체 기록에서도 찾는다 (/api/claude/sessions?q=).
import { $, el, icon, api, toast } from './core.js';
import { goTab, push } from './nav.js';
import { openChat, openSession } from './claude.js';
import { keyLabel, showHints, toggleSidebar, showShortcuts, visibleTabs } from './keys.js';
import { TAB_SPR, sprite } from './sprites.js';

// 바꾼 단축키를 그대로 보여 준다 (표시를 끄면 · 키보드 없는 폰이면 숨김)
const kk = (id) => (showHints() && matchMedia('(hover: hover) and (pointer: fine)').matches ? keyLabel(id) : '');
// 픽셀 그림 → 같은 뜻의 선 아이콘
const SPR_LINE = { claude: 'spark', palette: 'palette', logo: 'grid', chart: 'chart', link: 'share', note: 'note', keyboard: 'keyboard', bell: 'bell', ai: 'list', phone: 'key', news: 'news', home: 'home', schedule: 'calendar', pc: 'activity', folder: 'folder', rocket: 'check', more: 'grid' };

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const chosung = (s) =>
  [...s]
    .map((c) => {
      const code = c.charCodeAt(0) - 0xac00;
      return code >= 0 && code < 11172 ? CHO[Math.floor(code / 588)] : c;
    })
    .join('');
const isCho = (q) => /^[ㄱ-ㅎ\s]+$/.test(q);

// 점수: 앞에서 맞음 > 포함 > 낱말 모두 > 글자 순서. 초성만 치면 초성끼리
function score(text, q) {
  const ql = (q || '').toLowerCase().trim();
  if (!ql) return 1;
  const t = text.toLowerCase();
  if (isCho(ql)) {
    const i = chosung(text).indexOf(ql.replace(/\s+/g, ''));
    return i < 0 ? 0 : 60 - Math.min(i, 30);
  }
  const i = t.indexOf(ql);
  if (i === 0) return 100;
  if (i > 0) return 80 - Math.min(i, 40);
  const words = ql.split(/\s+/);
  if (words.length > 1 && words.every((w) => t.includes(w))) return 50;
  let k = 0;
  for (const ch of t) if (ch === ql[k]) k++;
  return k === ql.length ? 20 : 0;
}

function highlight(text, q) {
  const span = el('span', 'pal-title');
  const ql = (q || '').trim().toLowerCase();
  const i = ql && !isCho(ql) ? text.toLowerCase().indexOf(ql) : -1;
  if (i < 0) span.textContent = text;
  else {
    const m = el('mark', null, text.slice(i, i + ql.length));
    span.append(text.slice(0, i), m, text.slice(i + ql.length));
  }
  return span;
}

const S = { items: [], sel: 0, q: '', sessions: [], seq: 0, searching: false };
const A = () => window.pcrAppearance;
const SKIN_NAME = { deck: 'Deck', ocean: 'Ocean', forest: 'Forest', sakura: 'Sakura', sunset: 'Sunset', mono: 'Mono', retro: 'Retro' };

function commands() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const desk = matchMedia('(min-width: 1000px)').matches;
  return [
    { g: '명령', title: '새 Claude 세션', sub: kk('newSession'), spr: 'claude', run: () => (goTab('claude'), openChat({})) },
    { g: '명령', title: dark ? '라이트 모드로' : '다크 모드로', sub: '화면 밝기', ic: dark ? 'sun' : 'moon', run: () => window.pcrTheme.set(dark ? 'light' : 'dark') },
    { g: '명령', title: '밝기 자동 (기기 설정 따라)', sub: '화면 밝기', ic: 'moon', run: () => window.pcrTheme.set('system') },
    ...Object.entries(SKIN_NAME).map(([k, name]) => ({ g: '명령', title: `테마: ${name}`, sub: '화면 꾸미기', spr: 'palette', run: () => A().set({ theme: k, accent: '' }) })),
    { g: '명령', title: A().get().icons === 'line' ? '아이콘: 픽셀로' : '아이콘: 선으로', sub: '화면 꾸미기', spr: 'logo', run: () => A().set({ icons: A().get().icons === 'line' ? 'pixel' : 'line' }) },
    ...(desk ? [{ g: '명령', title: '사이드바 접기/펴기', sub: kk('sidebar'), ic: 'sidebar', run: () => toggleSidebar() }] : []),
    { g: '명령', title: 'Claude 사용량', sub: '토큰 · 한도', spr: 'chart', run: () => (goTab('claude'), push('usage')) },
    { g: '명령', title: '공유 폴더', sub: 'Claude 가 보낸 그림·영상·문서', spr: 'link', run: () => (goTab('more'), push('share')) },
    { g: '명령', title: '새 노트', sub: '노트', spr: 'note', run: () => (goTab('notes'), setTimeout(() => $('#btn-new-note')?.click(), 60)) },
    { g: '명령', title: '단축키 보기', sub: kk('help'), spr: 'keyboard', run: () => showShortcuts() },
    { g: '명령', title: '화면 새로 고침', sub: '', ic: 'refresh', run: () => location.reload() },
  ];
}

function screens() {
  const tabs = [...document.querySelectorAll('.tabbar button[data-tab]')].map((b) => ({ id: b.dataset.tab, label: b.querySelector(':scope > span:last-child')?.textContent || b.dataset.tab }));
  const vis = visibleTabs().map((t) => t.id);
  const subs = [
    ['appearance', '화면 꾸미기', 'palette'],
    ['sounds', '알림 소리', 'bell'],
    ['shortcuts', '단축키', 'keyboard'],
    ['share', '공유 폴더', 'link'],
    ['setup', '시작 도우미', 'rocket'],
    ['tailscale', 'Tailscale 연결 방법', 'link'],
    ['devices', '등록된 기기', 'phone'],
  ];
  return [
    ...tabs.map((t) => {
      const n = vis.indexOf(t.id);
      return { g: '화면', title: t.label, sub: n >= 0 && n < 9 ? kk('tab.' + (n + 1)) : '더보기 안', spr: t.id === 'claude' ? 'claude' : TAB_SPR[t.id], run: () => goTab(t.id) };
    }),
    ...subs.map(([v, label, spr]) => ({ g: '화면', title: `더보기 › ${label}`, sub: '', spr, run: () => (goTab('more'), push(v)) })),
  ];
}

let searchT = 0;
function searchSessions(q, seq) {
  clearTimeout(searchT);
  S.searching = true;
  searchT = setTimeout(async () => {
    try {
      const d = await api('/api/claude/sessions?limit=8&q=' + encodeURIComponent(q));
      if (seq !== S.seq) return;
      S.sessions = d.sessions || [];
    } catch {
      if (seq !== S.seq) return;
      S.sessions = [];
    }
    S.searching = false;
    draw();
  }, 180);
}

const stripEmo = (t) => String(t ?? '').replace(/\[emo:\s*[\w-]+\s*\]/g, '').trim();

function build() {
  const q = S.q;
  const out = [];
  const add = (list, limit) => {
    const scored = list.map((x) => ({ x, s: score(x.title + ' ' + (x.sub || ''), q) })).filter((y) => y.s > 0);
    scored.sort((a, b) => b.s - a.s);
    out.push(...scored.slice(0, limit).map((y) => y.x));
  };
  add(screens(), q ? 8 : 6);
  add(commands(), q ? 8 : 5);
  if (q.trim().length >= 2 && !isCho(q)) {
    out.push(
      ...S.sessions.slice(0, 8).map((s) => ({
        g: 'Claude 세션',
        title: stripEmo(s.customTitle || s.summary || s.firstPrompt || '(제목 없음)').slice(0, 90) || '(제목 없음)',
        sub: [s.cwd?.split(/[\\/]/).pop(), s.gitBranch].filter(Boolean).join(' · '),
        spr: 'claude',
        run: () => openSession(s.sessionId),
      })),
    );
  }
  S.items = out;
  S.sel = Math.min(S.sel, Math.max(0, out.length - 1));
}

function draw() {
  build();
  const list = $('#palette-list');
  list.replaceChildren();
  if (!S.items.length) {
    list.appendChild(el('div', 'pal-empty', S.searching ? '찾는 중…' : '찾는 게 없어요'));
    return;
  }
  let g = '';
  S.items.forEach((x, i) => {
    if (x.g !== g) {
      g = x.g;
      list.appendChild(el('div', 'pal-group', g));
    }
    const b = el('button', 'pal-item' + (i === S.sel ? ' sel' : ''));
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(i === S.sel));
    const ic = el('span', 'pal-ic');
    if (x.spr) ic.appendChild(sprite(x.spr, 'md'));
    ic.appendChild(icon(x.ic || SPR_LINE[x.spr] || 'chevron')); // 화면 꾸미기 › 아이콘 '선' 일 때
    const main = el('span', 'pal-main');
    main.appendChild(highlight(x.title, S.q));
    if (x.sub) main.appendChild(el('span', 'pal-sub', x.sub));
    b.append(ic, main);
    b.onmousemove = () => {
      if (S.sel === i) return;
      S.sel = i;
      list.querySelectorAll('.pal-item').forEach((n, k) => n.classList.toggle('sel', k === i));
    };
    b.onclick = () => pick(i);
    list.appendChild(b);
  });
  if (S.q.trim().length >= 2 && !isCho(S.q) && S.searching) list.appendChild(el('div', 'pal-more', 'Claude 세션 찾는 중…'));
  list.querySelector('.pal-item.sel')?.scrollIntoView({ block: 'nearest' });
}

function pick(i) {
  const x = S.items[i];
  if (!x) return;
  closePalette(false);
  setTimeout(() => {
    try {
      x.run();
    } catch (e) {
      toast(e.message || String(e), 'err');
    }
  }, 30);
}

let opener = null; // 그냥 닫으면 포커스를 돌려줄 곳

export function openPalette() {
  const p = $('#palette');
  if (!p.classList.contains('hidden')) return closePalette();
  const a = document.activeElement;
  opener = a && a !== document.body && !p.contains(a) ? a : null;
  p.classList.remove('hidden');
  S.q = '';
  S.sel = 0;
  S.sessions = [];
  S.seq++;
  const inp = $('#palette-q');
  inp.value = '';
  draw();
  inp.focus();
}

export function closePalette(restore = true) {
  const p = $('#palette');
  if (p.classList.contains('hidden')) return;
  const had = p.contains(document.activeElement);
  p.classList.add('hidden');
  $('#palette-q').blur();
  // 숨긴 칸에 있던 포커스는 body 로 떨어진다 → 열기 전 자리로 (마우스 기기만: 폰에서 입력 칸으로 돌리면 키보드가 뜬다)
  if (restore && had && opener?.isConnected && matchMedia('(hover: hover) and (pointer: fine)').matches) opener.focus({ preventScroll: true });
  opener = null;
}

export function initPalette() {
  const inp = $('#palette-q');
  inp.oninput = () => {
    S.q = inp.value;
    S.sel = 0;
    S.seq++;
    if (S.q.trim().length >= 2 && !isCho(S.q)) searchSessions(S.q.trim(), S.seq);
    else {
      S.sessions = [];
      S.searching = false;
    }
    draw();
  };
  inp.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = S.items.length;
      if (!n) return;
      S.sel = (S.sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      draw();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(S.sel);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  };
  $('#palette').addEventListener('pointerdown', (e) => e.target.id === 'palette' && closePalette());
  $('#palette-x').onclick = () => closePalette();
  // 목록 줄을 눌러 포커스가 입력 칸 밖에 있어도 Esc 로 닫히게
  $('#palette').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.target === inp) return;
    e.preventDefault();
    closePalette();
  });
}
