import { $, el, icon, iconButton, api, toast, toastError, store, fmt, autoGrow, sheet, closeSheet, confirmSheet, copyText, M } from './core.js';
import { playButton } from './player.js';
import { renderMarkdown } from './markdown.js';
import { clawd } from './mascot.js';
import { loadPlan, planStrip } from './usage.js';
import { openChanges, changesSummary } from './changes.js';
import { pickSessionIcon, iconImg } from './session-icon.js';
import { openMenu } from './list-menu.js';
import { syncProgress, hideProgress, onActivity, newTurn as progressNewTurn, toolLabel } from './chat-progress.js';
import { ymd, ampm, dayLabel, draftKey, draftOf, writeDraft, rekeyDraft, placeTool, updateGroup, initToolCollapse, loadTokens, tokenChip } from './chat-extras.js';
import { skeletonRows, emptyRow, swipeRow, pullToRefresh, swipeActive, whenSwipeIdle } from './fx.js';
import { registerView, push, setHeader, currentView, back, isSplit } from './nav.js';

// 세션 목록이 화면에 보이는가 (목록 화면이거나, 넓은 화면에서 대화 옆에 떠 있을 때)
const listVisible = () => currentView() === 'claude-list' || isSplit();
import { pickFolder } from './folder-picker.js';
import { onShareEvent } from './share.js';
import { onNewsEvent } from './news.js';
import { installSheet, loginSheet } from './setup.js';
import { getHistory, putHistory, appendHistory, dropHistory } from './cache.js';

const STATUS = {
  busy: ['작업 중', 'busy'],
  waiting: ['승인 대기', 'warn'],
  idle: ['대기 중', 'idle'],
  shell: ['명령 실행 중', 'busy'],
  unknown: ['열림', 'idle'],
};

const TOOL_ICON = {
  Bash: 'terminal', PowerShell: 'terminal', BashOutput: 'terminal', KillShell: 'terminal',
  Read: 'file', Write: 'edit', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  Grep: 'search', Glob: 'search', WebFetch: 'globe', WebSearch: 'globe',
  Task: 'bot', Agent: 'bot', TodoWrite: 'list', AskUserQuestion: 'question', ExitPlanMode: 'map',
};

const S = {
  live: [],
  recent: [],
  hasMore: false,
  filter: '',
  runs: new Map(), // runId -> { sessionId, cwd, prompt, busy } (서버에 떠 있는 세션 프로세스)
  sent: new Set(), // 이 기기에서 보낸 메시지 id (다른 기기에서 보낸 것만 따로 그리기 위해)
  sending: new Set(), // 보내는 중인 대화(draftKey). 그 대화에서만 보내기를 막는다 — 응답을 기다리는 동안 다른 대화는 보낼 수 있게
  unseen: 0, // 위를 보는 사이 새로 온 답변 수 (맨 아래로 버튼 숫자)
  scrollPos: new Map(), // 세션 ID -> { top, near } (같은 세션을 다시 열면 보던 자리로)
  pending: new Map(), // requestId -> permission 이벤트
  chat: null, // 지금 보고 있는 대화
  atts: [], // 입력창에 올려 둔 첨부 파일
  defaultCwd: '',
  prefs: { pins: [], snippets: [], notify: {}, sessionIcons: {} }, // 서버에 저장되는 설정 (기기끼리 공유)
  pinInfo: new Map(), // 고정한 세션 중 최근 목록에 없는 것의 정보
  search: null, // 서버 검색 결과 (검색어가 있을 때)
  models: null,
  model: store.get('model', ''), // '' = 기본
  effort: store.get('effort', ''),
  folders: [], // 목록 위 폴더 칩 (서버가 최근에 쓴 순서로 보냄)
  folder: '', // 고른 폴더 (cwd, '' = 전체)
  listSig: '', // 마지막으로 그린 목록의 내용 (같으면 다시 그리지 않는다 — 5초마다 갱신)
  renaming: null, // 이름을 바로 바꾸는 중인 세션 (그동안 목록을 다시 그리지 않음)
};

const HAS_MOUSE = matchMedia('(hover: hover) and (pointer: fine)').matches;

const EFFORT_LABEL = { '': '기본', low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대' };

/* ---------- 목록 ---------- */

// 제목에는 이모티콘 코드를 빼고 보여 준다
const stripEmo = (t) => String(t ?? '').replace(/\[emo:\s*[\w-]+\s*\]/g, '').trim();
const titleOf = (s) => stripEmo(s.customTitle || s.summary || s.firstPrompt || s.title) || '(제목 없음)';
const normDir = (p) => String(p ?? '').replace(/[\\/]+$/, '').toLowerCase();
const liveOf = (sessionId) => sessionId && S.live.find((l) => l.sessionId === sessionId);
const terminalLive = (sessionId) => {
  const l = liveOf(sessionId);
  return l && l.source === 'terminal' ? l : null;
};
const runOfSession = (sessionId) => sessionId && [...S.runs].find(([, r]) => r.sessionId === sessionId)?.[0];

// 탭 바의 픽셀 Claude: 작업 중인 세션이 있으면 걷는다
export function markClawdBusy(live) {
  const busy = (live || []).some((l) => l.status === 'busy' || l.status === 'shell');
  document.querySelectorAll('.tabbar .clawd').forEach((c) => c.classList.toggle('busy', busy));
}

export async function loadLive() {
  const asked = Date.now();
  try {
    S.live = await api('/api/claude/live');
    S.liveLoaded = true;
    S.liveAt = asked;
  } catch {
    return;
  }
  markClawdBusy(S.live);
  if (listVisible()) renderLists();
  if (currentView() === 'claude-chat') {
    renderBanner();
    syncQueue(); // 대기 말풍선을 서버 대기열과 맞춘다
    updateProgress();
  }
}

let recentTok = 0;
async function loadRecent(more = false) {
  const tok = ++recentTok; // 폴더를 빨리 바꿔 응답 순서가 뒤바뀌어도 마지막 것만 쓴다
  try {
    const offset = more ? S.recent.length : 0;
    const dir = S.folder ? '&cwd=' + encodeURIComponent(S.folder) : '';
    const data = await api(`/api/claude/sessions?limit=50&offset=${offset}${dir}`);
    if (tok !== recentTok) return;
    S.recent = more ? S.recent.concat(data.sessions) : data.sessions;
    S.hasMore = data.hasMore;
    if (data.folders) S.folders = data.folders;
    S.recentError = false;
  } catch (e) {
    if (tok !== recentTok) return;
    S.recentError = true;
    toastError(e);
  }
  S.recentLoaded = true;
  renderLists();
}

function statusPill(status) {
  const [label, cls] = STATUS[status] || [status, 'idle'];
  const p = el('span', 'pill ' + cls);
  p.title = label;
  // 작업 중이면 걷는 픽셀 Claude (mascot.js), 나머지는 점
  p.appendChild(cls === 'busy' ? clawd('busy') : el('span', 'dot'));
  p.appendChild(document.createTextNode(label));
  return p;
}

// 폴더 칩: 전체 · client_1 · client_2 … (세션이 두 폴더 이상에 있을 때만, 서버가 최근에 쓴 순서로 보냄)
function renderFolders() {
  const box = $('#claude-folders');
  if (!box) return;
  const list = S.folders.slice();
  // 고른 폴더가 목록 밖이면 앞에 붙여 둔다
  if (S.folder && !list.some((f) => normDir(f.cwd) === normDir(S.folder))) list.unshift({ cwd: S.folder, n: 0 });
  box.classList.toggle('hidden', list.length < 2);
  const names = list.map((f) => fmt.base(f.cwd));
  const label = (f, i) => {
    // 이름이 겹치면(client_1 이 두 드라이브에) 위 폴더를 붙인다
    if (names.filter((n) => n === names[i]).length < 2) return names[i];
    return f.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2).join('\\');
  };
  const chip = (text, cwd, title) => {
    const on = normDir(cwd) === normDir(S.folder);
    const b = el('button', 'chip folder-chip' + (on ? ' on' : ''));
    if (cwd) b.appendChild(icon('folder'));
    b.appendChild(el('span', null, text));
    b.title = title || text;
    b.setAttribute('aria-pressed', String(on));
    b.onclick = () => setFolder(on ? '' : cwd);
    return b;
  };
  box.replaceChildren(chip('전체', ''), ...list.map((f, i) => chip(label(f, i), f.cwd, `${f.cwd}${f.n ? ` · 세션 ${f.n}개` : ''}`)));
}

function setFolder(cwd) {
  if (normDir(cwd) === normDir(S.folder)) return;
  S.folder = cwd;
  S.recentLoaded = false; // 그 폴더의 세션을 받는 동안 스켈레톤
  S.search = null;
  renderLists();
  loadRecent();
  if (S.filter) onSearch($('#session-search').value);
}

// 목록 줄. 기록이 있는 세션은 왼쪽으로 밀면 아이콘·즐겨찾기·삭제 버튼이 나온다 (열려 있는 세션은 삭제할 때 먼저 끄고 지운다).
function sessionRow(p) {
  const row = sessionRowInner(p);
  if (!p.id) return row;
  const fav = isPinned(p.id);
  const actions = [
    { label: '아이콘', icon: 'smile', tone: 'violet', onClick: () => changeIcon(p.id, p.title) },
    { label: fav ? '해제' : '즐겨찾기', icon: 'star', tone: 'amber', onClick: () => togglePin(p.id) },
    { label: '삭제', icon: 'trash', tone: 'red', onClick: () => deleteSession(p.id, p.title, liveOf(p.id) || null) },
  ];
  return swipeRow(row, actions);
}

function sessionRowInner({ id, title, cwd, when, branch, status, source, waiting, preview, onClick }) {
  // 넓은 화면에서 지금 오른쪽에 열린 대화는 목록에서 표시해 둔다
  const current = isSplit() && currentView() === 'claude-chat' && id && S.chat?.sessionId === id;
  const row = el('button', 'row session has-icon' + (waiting ? ' waiting' : '') + (current ? ' current' : ''));
  const fav = !!id && isPinned(id);
  const glyph = source === 'terminal' ? 'terminal' : status ? 'spark' : fav ? 'star' : 'chat';
  const pet = id && S.prefs.sessionIcons?.[id];
  const ri = el('span', 'row-icon ' + (pet ? 'pet' : status ? 'accent' : fav ? 'amber' : ''));
  // 정해 둔 아이콘(캐릭터·올린 그림)이 있으면 그것을 (작업 중·즐겨찾기는 오른쪽 표시가 보여 준다)
  ri.appendChild(pet ? iconImg(pet, glyph) : icon(glyph));
  if (id && HAS_MOUSE) {
    // 넓은 화면: 아이콘을 누르면 바꾸기 (폰은 줄 밀기 › 아이콘 · 세션 메뉴 — 줄을 열려다 잘못 누르지 않게)
    ri.classList.add('pick');
    ri.title = '아이콘 바꾸기';
    ri.onclick = (e) => {
      e.stopPropagation();
      changeIcon(id, title);
    };
  }
  row.appendChild(ri);
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title wrap', stripEmo(title) || '이모티콘'));
  if (preview) main.appendChild(el('span', 'row-preview', preview)); // 마지막 답변 한 줄
  const sub = el('span', 'row-sub');
  const bits = [fmt.base(cwd), source === 'terminal' ? '터미널' : source === 'remote' ? '앱에서 실행' : '', branch, when].filter(Boolean);
  bits.forEach((b, i) => {
    if (i) sub.appendChild(el('span', 'sep', '·'));
    sub.appendChild(el('span', null, b));
  });
  main.appendChild(sub);
  row.appendChild(main);
  const end = el('span', 'row-end');
  if (waiting) end.appendChild(statusPill('waiting'));
  else if (status) end.appendChild(statusPill(status));
  if (id) {
    // 별을 누르면 즐겨찾기 추가/해제 (줄 전체 누르기와 구분)
    const star = el('span', 'star-btn' + (fav ? ' on' : ''));
    star.setAttribute('role', 'button');
    star.setAttribute('aria-label', fav ? '즐겨찾기 해제' : '즐겨찾기에 추가');
    star.appendChild(icon('star'));
    star.onclick = (e) => {
      e.stopPropagation();
      togglePin(id);
    };
    end.appendChild(star);
  } else end.appendChild(icon('chevron', 'chev'));
  row.appendChild(end);
  row.onclick = (e) => {
    // 넓은 화면: 이미 열어 둔(오른쪽에 보이는) 세션 줄을 한 번 더 누르면 이름 바꾸기 (탐색기처럼).
    // 두 번 빠르게 누름(더블클릭의 두 번째)·방금 연 줄은 빼서, 다른 세션을 열려다 이름 바꾸기가 뜨지 않게
    const isCur = id && HAS_MOUSE && isSplit() && currentView() === 'claude-chat' && S.chat?.sessionId === id;
    if (isCur && e.detail <= 1 && performance.now() - (S.rowOpenedAt || 0) > 600) return startRename(id);
    if (!isCur) S.rowOpenedAt = performance.now();
    onClick?.(e);
  };
  if (id) {
    row.dataset.sid = id;
    row._title = stripEmo(title) || '';
    // 넓은 화면: 오른쪽 클릭(또는 Shift+F10·메뉴 키) → 이 세션 메뉴. 폰은 줄 밀기·세션 메뉴 그대로
    row.addEventListener('contextmenu', (e) => {
      if (!HAS_MOUSE) return e.preventDefault(); // 폰: 길게 누르기는 아래에서 (iOS 기본 메뉴는 막는다)
      e.preventDefault();
      rowMenu(e, row, { id, title, onClick });
    });
    // 폰·태블릿: 줄을 꾹 누르면(0.5초, 손가락이 거의 안 움직이면) 같은 메뉴를 아래 시트로. 줄 밀기와는 움직임으로 갈린다
    if (!HAS_MOUSE) {
      let t = 0, sx = 0, sy = 0, fired = false;
      const cancel = () => {
        clearTimeout(t);
        t = 0;
        row.classList.remove('pressing');
      };
      row.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1 || e.target.closest('.star-btn, .sess-icon-btn, .swipe-actions')) return;
        fired = false;
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
        row.classList.add('pressing');
        t = setTimeout(() => {
          t = 0;
          row.classList.remove('pressing');
          if (swipeActive()) return;
          fired = true;
          navigator.vibrate?.(12);
          rowSheetMenu({ id, title, onClick });
        }, 500);
      }, { passive: true });
      row.addEventListener('touchmove', (e) => {
        if (t && Math.hypot(e.touches[0].clientX - sx, e.touches[0].clientY - sy) > 8) cancel();
      }, { passive: true });
      // 길게 눌러 메뉴를 띄웠으면 손을 뗄 때 생기는 누르기(click)를 없앤다 — 안 그러면 그 누르기가
      // 방금 뜬 시트의 바깥(배경)을 눌러 시트가 바로 닫히거나 세션이 열린다
      row.addEventListener('touchend', (e) => {
        cancel();
        if (fired) {
          fired = false;
          e.preventDefault();
        }
      }, { passive: false });
      row.addEventListener('touchcancel', cancel);
    }
  }
  return row;
}

// 폰에서 줄을 꾹 눌렀을 때의 세션 메뉴 (넓은 화면의 오른쪽 클릭 메뉴와 같은 항목)
async function rowSheetMenu(p) {
  const live = liveOf(p.id) || null;
  const name = stripEmo(p.title || '');
  const g = el('div', 'group');
  g.append(
    menuRow('chat', 'accent', '열기', 'open'),
    menuRow('edit', 'violet', '이름 바꾸기', 'rename'),
    menuRow('smile', 'violet', '아이콘 바꾸기', 'icon'),
    menuRow('star', 'amber', isPinned(p.id) ? '즐겨찾기 해제' : '즐겨찾기에 추가', 'pin'),
    menuRow('code', 'green', '이번 세션 변경', 'changes'),
    menuRow('copy', 'green', '세션 ID 복사', 'copy'),
  );
  g.appendChild(menuRow('trash', 'red', live ? '세션 끝내고 삭제' : '세션 삭제', 'delete', true));
  const body = el('div', 'menu-sheet');
  body.appendChild(g);
  const v = await sheet({ title: name || '세션', body });
  if (v === 'open') p.onClick?.();
  else if (v === 'rename') startRename(p.id);
  else if (v === 'icon') changeIcon(p.id, p.title);
  else if (v === 'pin') togglePin(p.id);
  else if (v === 'changes') openChanges(p.id, name);
  else if (v === 'copy') copyText(p.id);
  else if (v === 'delete') deleteSession(p.id, p.title, live);
}

// 세션 줄의 오른쪽 클릭 메뉴 (js/list-menu.js)
function rowMenu(e, row, p) {
  const live = liveOf(p.id) || null;
  const fav = isPinned(p.id);
  const name = stripEmo(p.title || '');
  row.classList.add('ctx-on');
  // Shift+F10 · 메뉴 키: Chrome 은 키보드로 연 메뉴에도 줄 자리 좌표를 넣으므로 좌표가 아니라 버튼(마우스 오른쪽 = 2)으로 가린다
  const keyboard = e.pointerType === '' || e.button !== 2 || (!e.clientX && !e.clientY);
  openMenu(
    keyboard ? { rect: row.getBoundingClientRect() } : { x: e.clientX, y: e.clientY },
    [
      { icon: 'chat', label: '열기', hint: 'Enter', onClick: p.onClick },
      '-',
      { icon: 'edit', label: '이름 바꾸기', hint: 'F2', onClick: () => startRename(p.id) },
      { icon: 'smile', label: '아이콘 바꾸기', onClick: () => changeIcon(p.id, p.title) },
      { icon: 'star', label: fav ? '즐겨찾기 해제' : '즐겨찾기에 추가', onClick: () => togglePin(p.id) },
      { icon: 'code', label: '이번 세션 변경', onClick: () => openChanges(p.id, name) },
      { icon: 'copy', label: '세션 ID 복사', onClick: () => copyText(p.id) },
      '-',
      { icon: 'trash', label: live ? '세션 끝내고 삭제' : '세션 삭제', danger: true, onClick: () => deleteSession(p.id, p.title, live) },
    ],
    { keyboard, onClose: () => row.classList.remove('ctx-on') },
  );
}

// 세션 이름 바꾸기 (서버 → 목록·대화 머리에 바로 반영). 바꿨으면 true
async function renameSessionTo(id, t) {
  try {
    await api(`/api/claude/sessions/${id}/rename`, { body: { title: t } });
  } catch (e) {
    toastError(e);
    return false;
  }
  for (const s of [...S.recent, ...(S.search || [])]) if (s.sessionId === id) s.customTitle = t;
  const pi = S.pinInfo.get(id);
  if (pi) pi.customTitle = t;
  for (const l of S.live) if (l.sessionId === id) l.title = t;
  if (S.chat?.sessionId === id) {
    S.chat.title = t;
    if (currentView() === 'claude-chat') renderHeader();
  }
  toast('이름을 바꿨어요');
  return true;
}

// F2 · 메뉴 › 이름 바꾸기: 넓은 화면은 줄 위에서 바로(탐색기처럼 — Enter 저장 · Esc 취소 · 다른 곳 누르면 저장), 아니면 시트
async function startRename(id) {
  if (S.renaming) return;
  const row = [...document.querySelectorAll(`.row.session[data-sid="${CSS.escape(id)}"]`)].find((r) => r.getClientRects().length);
  const wrap = row?.parentElement;
  const t = row?.querySelector('.row-title');
  const cur = row?._title ?? (S.chat?.sessionId === id ? stripEmo(S.chat.title || '') : '');
  if (!HAS_MOUSE || !row || !wrap || !t || getComputedStyle(wrap).position === 'static') {
    const v = await textSheet('이름 바꾸기', cur, '세션 이름');
    if (v && v !== cur) {
      await renameSessionTo(id, v);
      renderLists(true);
    }
    return;
  }
  row.scrollIntoView({ block: 'nearest' });
  const wr = wrap.getBoundingClientRect();
  const tr = t.getBoundingClientRect();
  const mr = row.querySelector('.row-main').getBoundingClientRect();
  const inp = el('input', 'row-rename');
  inp.value = cur;
  inp.maxLength = 120;
  inp.setAttribute('aria-label', '세션 이름');
  inp.style.left = Math.round(mr.left - wr.left - 9) + 'px';
  inp.style.top = Math.round(tr.top - wr.top - 6) + 'px';
  inp.style.width = Math.round(mr.width + 18) + 'px';
  S.renaming = id;
  wrap.appendChild(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    inp.remove();
    S.renaming = null;
    if (save && v && v !== cur) await renameSessionTo(id, v);
    renderLists(true);
    // 키보드로 이어서 쓰게 그 줄로 포커스를 돌려준다
    document.querySelector(`.row.session[data-sid="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation(); // 전체 단축키(Esc 등)로 새지 않게
    if (e.isComposing || e.keyCode === 229) return; // 한글 조합 중 Enter 는 글자 확정
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  inp.addEventListener('blur', () => finish(true));
  for (const ev of ['pointerdown', 'click', 'dblclick', 'contextmenu']) inp.addEventListener(ev, (e) => e.stopPropagation());
}

// F2: 목록에서 포커스한 줄, 없으면 열어 둔 대화의 세션
function onRenameKey(e) {
  if (e.key !== 'F2' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const v = currentView();
  if ((v !== 'claude-list' && v !== 'claude-chat') || S.renaming) return;
  if (document.querySelector('.sheet-backdrop, .ctx-menu, .chg-pop-back')) return;
  const focused = document.activeElement?.closest?.('.row.session[data-sid]')?.dataset.sid;
  const id = focused || (v === 'claude-chat' || isSplit() ? S.chat?.sessionId : null);
  if (!id) return;
  e.preventDefault();
  startRename(id);
}

function matches(...texts) {
  if (!S.filter) return true;
  return texts.some((t) => t && String(t).toLowerCase().includes(S.filter));
}

async function loadPrefs() {
  try {
    S.prefs = { sessionIcons: {}, ...(await api('/api/prefs')) };
  } catch {
    return;
  }
  // 고정했지만 최근 목록에 없는 세션은 따로 정보를 받아 온다.
  const known = new Set(S.recent.map((x) => x.sessionId));
  await Promise.all(
    S.prefs.pins
      .filter((id) => !known.has(id) && !S.pinInfo.has(id))
      .map((id) => api(`/api/claude/sessions/${id}/info`).then((i) => S.pinInfo.set(id, i)).catch(() => S.pinInfo.set(id, null))),
  );
  if (listVisible()) renderLists();
}

async function savePrefs(patch) {
  try {
    S.prefs = { sessionIcons: {}, ...(await api('/api/prefs', { method: 'PATCH', body: patch })) };
  } catch (e) {
    toastError(e);
  }
}

const isPinned = (id) => S.prefs.pins.includes(id);

// 세션 아이콘 바꾸기 (줄 밀기 › 아이콘 · 세션 메뉴 · 오른쪽 클릭 메뉴 · 넓은 화면은 아이콘 누르기) — js/session-icon.js
async function changeIcon(id, title) {
  const cur = S.prefs.sessionIcons?.[id] || '';
  const v = await pickSessionIcon({ title: stripEmo(title || ''), current: cur });
  if (v === null || v === cur) return;
  await savePrefs({ sessionIcons: { [id]: v } });
  toast(v ? '아이콘을 바꿨어요' : '기본 아이콘으로 돌렸어요');
  if (listVisible()) renderLists();
}

async function togglePin(id) {
  const pins = isPinned(id) ? S.prefs.pins.filter((x) => x !== id) : [id, ...S.prefs.pins];
  await savePrefs({ pins });
  toast(isPinned(id) ? '⭐ 즐겨찾기에 추가했습니다' : '즐겨찾기에서 뺐습니다');
  renderLists();
  loadPrefs();
}

let searchTimer = null;
function onSearch(q) {
  S.filter = q.trim().toLowerCase();
  clearTimeout(searchTimer);
  if (!S.filter) {
    S.search = null;
    return renderLists();
  }
  renderLists();
  // 전체 기록 검색은 서버에서 한다 (최근 50개 밖도 찾음). 폴더를 골랐으면 그 폴더 안에서
  searchTimer = setTimeout(async () => {
    const q = S.filter;
    const dir = S.folder;
    try {
      const data = await api('/api/claude/sessions?limit=50&q=' + encodeURIComponent(q) + (dir ? '&cwd=' + encodeURIComponent(dir) : ''));
      if (S.filter === q && S.folder === dir) {
        S.search = data.sessions;
        renderLists();
      }
    } catch {}
  }, 280);
}

const inFolder = (cwd) => !S.folder || normDir(cwd) === normDir(S.folder);

// 목록을 그린다. 열린 세션은 5초마다 다시 받으므로, 보이는 내용이 그대로면 DOM 을 건드리지 않는다
// (다시 만들면 마우스를 올린 줄·누르던 줄이 깜빡인다).
// 한 목록: 열린 세션(작업 중·대기)과 최근 세션을 합쳐 "마지막으로 일을 시작했거나 끝낸 때" 순으로 (workdeck 에서 가져옴).
// 작업 중·대기 중은 줄의 표시(오른쪽 알약)로만 보인다. 즐겨찾기는 위에 따로.
function renderLists(force = false) {
  if (swipeActive()) return whenSwipeIdle(renderLists); // 밀어서 연 줄을 닫지 않게 끝난 뒤에 그린다
  if (S.renaming) return; // 이름을 바로 바꾸는 중 — 입력칸이 사라지지 않게. 끝나면 startRename 이 다시 그린다
  const waitingRuns = new Set([...S.pending.values()].map((p) => p.runId));
  const source = S.filter && S.search ? S.search : S.recent;
  const byId = new Map(source.map((s) => [s.sessionId, s]));
  for (const s of S.recent) if (!byId.has(s.sessionId)) byId.set(s.sessionId, s);
  const liveById = new Map(S.live.filter((l) => l.sessionId).map((l) => [l.sessionId, l]));
  // 순서 = 마지막으로 일을 시작했거나 끝낸 때 중 늦은 것. 시작 = turnAt, 끝 = doneAt (서버).
  // 작업 중인 세션은 대화 파일 시각을 안 쓴다 (일하는 동안 파일이 계속 바뀌어 줄이 들썩이지 않게 시작한 때로 고정).
  const doneKey = (l, s) => {
    const t = Math.max(l?.turnAt || 0, l?.doneAt || 0);
    if (l && (l.status === 'busy' || l.status === 'waiting' || l.status === 'shell')) return Math.max(t, l.updatedAt || 0) || l.startedAt || s?.lastModified || 0;
    return Math.max(t, s?.lastModified || 0, l?.updatedAt || 0) || l?.startedAt || 0;
  };
  const rowOf = (l, s) => {
    const key = doneKey(l, s);
    const title = s ? titleOf(s) : l.title || '새 세션';
    const base = {
      key,
      title,
      id: l?.sessionId || s?.sessionId,
      cwd: l?.cwd || s?.cwd,
      branch: s?.gitBranch,
      when: fmt.rel(key),
      preview: l?.lastReply || s?.lastReply,
      open: { sessionId: l?.sessionId || s?.sessionId, cwd: l?.cwd || s?.cwd, title },
    };
    if (l) Object.assign(base, { status: l.status, source: l.source, waiting: !!(l.runId && waitingRuns.has(l.runId)), open: { ...base.open, runId: l.runId } });
    return base;
  };
  const shown = (r) => inFolder(r.cwd) && (S.filter && S.search ? true : matches(r.title, r.cwd, r.branch));

  const pinRows = S.prefs.pins
    .map((id) => {
      const s = byId.get(id) || S.pinInfo.get(id);
      const l = liveById.get(id);
      return s || l ? rowOf(l, s) : null;
    })
    .filter((r) => r && inFolder(r.cwd) && matches(r.title, r.cwd, r.branch));
  const pinIds = new Set(pinRows.map((r) => r.id));

  const rows = [];
  const seen = new Set();
  for (const l of S.live) {
    if (l.sessionId && (seen.has(l.sessionId) || (pinIds.has(l.sessionId) && !S.filter))) continue;
    if (l.sessionId) seen.add(l.sessionId);
    const r = rowOf(l, l.sessionId ? byId.get(l.sessionId) : null);
    if (inFolder(r.cwd) && matches(r.title, r.cwd, r.branch)) rows.push(r);
  }
  for (const s of source) {
    if (seen.has(s.sessionId) || (pinIds.has(s.sessionId) && !S.filter)) continue;
    seen.add(s.sessionId);
    const r = rowOf(null, s);
    if (shown(r)) rows.push(r);
  }
  rows.sort((a, b) => b.key - a.key);

  const current = isSplit() && currentView() === 'claude-chat' ? S.chat?.sessionId || '' : '';
  const sig = JSON.stringify([
    pinRows, rows, current, S.filter, !!S.search, S.folder, S.folders, S.liveLoaded, S.recentLoaded, S.recentError, S.hasMore,
    [...S.pending.keys()], S.prefs.pins, S.prefs.sessionIcons, // 아이콘을 바꾸면 다시 그리게 (서명에 없으면 저장만 되고 목록은 그대로)
  ]);
  if (!force && sig === S.listSig) return;
  S.listSig = sig;

  renderApprovals();
  renderFolders();
  const row = (r) => sessionRow({ ...r, onClick: () => openChat(r.open) });

  const pinned = $('#pinned-list');
  pinned.replaceChildren(...pinRows.map(row));
  $('#pinned-head').classList.toggle('hidden', !pinRows.length);
  pinned.classList.toggle('hidden', !pinRows.length);

  const narrowed = S.filter || S.folder;
  const recent = $('#recent-list');
  recent.replaceChildren(...rows.map(row));
  if ((!S.recentLoaded || !S.liveLoaded) && !S.filter && !rows.length) recent.appendChild(skeletonRows(5));
  else if (S.filter && !S.search) recent.appendChild(skeletonRows(2));
  else if (!rows.length) {
    recent.appendChild(
      S.recentError && !S.filter
        ? emptyRow('alert', '목록을 불러오지 못했습니다', { label: '다시 시도', onClick: () => loadRecent() })
        : emptyRow(narrowed ? 'search' : 'chat', narrowed ? '일치하는 세션이 없습니다' : '아직 세션이 없습니다'),
    );
  }
  recent.previousElementSibling.firstElementChild.textContent = S.filter ? '검색 결과 (전체 기록)' : S.folder ? `최근 세션 · ${fmt.base(S.folder)}` : '최근 세션';
  $('#recent-more').classList.toggle('hidden', !S.hasMore || !!S.filter);
}

function renderApprovals() {
  const box = $('#approvals');
  box.replaceChildren();
  for (const p of S.pending.values()) {
    const run = S.runs.get(p.runId);
    const b = el('button', 'approval');
    const ri = el('span', 'row-icon');
    ri.appendChild(icon('bell'));
    b.appendChild(ri);
    const main = el('span', 'row-main');
    main.appendChild(el('span', 'row-title', permTitle(p)));
    main.appendChild(el('span', 'row-sub', (fmt.base(run?.cwd) || '') + ' · 탭해서 확인'));
    b.appendChild(main);
    b.appendChild(icon('chevron', 'chev'));
    b.onclick = () => openChat({ sessionId: run?.sessionId, cwd: run?.cwd, title: run?.prompt, runId: p.runId });
    box.appendChild(b);
  }
  const badge = $('#tab-badge');
  badge.textContent = String(S.pending.size);
  badge.classList.toggle('hidden', !S.pending.size);
}

registerView('claude-list', {
  enter() {
    setHeader({
      // 폰에서는 당겨서 새로고침, 마우스가 있는 기기에서만 새로고침 버튼
      actions: [iconButton('chart', '사용량', () => push('usage')), ...(HAS_MOUSE ? [iconButton('refresh', '새로고침', () => (loadLive(), loadRecent()))] : [])],
    });
    renderLists(true);
    loadLive();
    loadRecent().then(loadPrefs);
    renderPlanStrip();
    loadPlan().catch(() => {});
  },
});

// 목록 위 한 줄: 플랜 사용량(구독 %) 또는 이번 주·전체 토큰 → 누르면 사용량 화면
function renderPlanStrip() {
  const box = $('#plan-strip');
  if (!box) return;
  const b = planStrip(() => push('usage'));
  box.replaceChildren(...(b ? [b] : []));
}
window.addEventListener('plan-usage', renderPlanStrip);

/* ---------- 대화 ---------- */

export function openChat(p) {
  push('claude-chat', p);
}

// 지금 열어 둔 대화를 다시 연 것인가 (넓은 화면에서 같은 줄을 또 누름, 폰에서 목록에 갔다가 같은 세션으로 돌아옴)
function sameChat(p) {
  const c = S.chat;
  if (!c || c.stale || p.fresh || !$('#chat').childElementCount) return false;
  if (p.sessionId) return p.sessionId === c.sessionId;
  return !!p.runId && p.runId === c.runId;
}

// 같은 대화로 돌아오면 다시 그리지 않고 보던 자리 그대로 (그 사이 PC 에서 이어진 것만 받아 붙인다)
function resumeChat(p) {
  const c = S.chat;
  if (p.draft) {
    $('#prompt').value = p.draft;
    autoGrow($('#prompt'));
  }
  renderHeader();
  renderComposer();
  renderBanner();
  const chat = $('#chat');
  if (c.wasNear) chat.scrollTop = chat.scrollHeight;
  else if (c.scrollTop != null) chat.scrollTop = c.scrollTop;
  if (!c.runId && c.sessionId) catchUp(c);
}

// 보던 자리 기억 (다른 세션을 보고 와서 다시 열면 그 자리로)
function rememberScroll(c = S.chat) {
  if (!c?.sessionId || !$('#chat').childElementCount) return;
  const chat = $('#chat');
  c.wasNear = isNearBottom();
  c.scrollTop = chat.scrollTop;
  S.scrollPos.set(c.sessionId, { top: chat.scrollTop, near: c.wasNear });
  if (S.scrollPos.size > 40) S.scrollPos.delete(S.scrollPos.keys().next().value);
}

registerView('claude-chat', {
  enter(p) {
    if (p && sameChat(p)) resumeChat(p);
    else if (p) startChat(p);
    else if (S.chat && $('#chat').childElementCount) resumeChat({});
    else renderHeader();
    S.chatShown = true;
    startPoll();
    // 넓은 화면: 옆의 세션 목록도 채우고(대화로 바로 들어온 경우) 지금 대화를 표시한다
    if (isSplit()) {
      if (!S.recentLoaded) {
        loadLive();
        loadRecent().then(loadPrefs);
      } else renderLists();
    }
  },
  leave() {
    stopPoll();
    pickEmo(null);
    closeEmoPanel();
    saveDraft();
    rememberScroll();
    S.chatShown = false;
  },
});

/* ---------- 이모티콘 판 (카톡처럼) ---------- */

async function emoList() {
  if (!S.emoList) S.emoList = await api('/api/claude/emoticons').catch(() => []);
  return S.emoList;
}

async function toggleEmoPanel() {
  const panel = $('#emo-panel');
  if (!panel.classList.contains('hidden')) return closeEmoPanel();
  $('#prompt').blur(); // 화면 키보드 대신 이모티콘 판
  const list = await emoList();
  panel.replaceChildren();
  if (!list.length) panel.appendChild(el('div', 'emo-empty', '이모티콘이 없습니다'));
  for (const e of list) {
    const b = el('button', 'emo-cell' + (S.emo === e.name ? ' on' : ''));
    b.setAttribute('aria-label', e.name);
    const img = el('img');
    img.src = `/emoticons/${e.name}.png`;
    img.alt = '';
    img.draggable = false;
    b.appendChild(img);
    // 한 번 누르면 미리보기, 같은 걸 한 번 더 누르면 바로 보낸다
    b.onclick = () => (S.emo === e.name ? send() : pickEmo(e.name));
    panel.appendChild(b);
  }
  panel.classList.remove('hidden');
  $('#btn-emo').classList.add('on');
  scrollDown(true);
}

function closeEmoPanel() {
  $('#emo-panel').classList.add('hidden');
  $('#btn-emo').classList.remove('on');
}

function pickEmo(name) {
  S.emo = name;
  const box = $('#emo-preview');
  box.replaceChildren();
  box.classList.toggle('hidden', !name);
  document.querySelectorAll('#emo-panel .emo-cell').forEach((c) => c.classList.toggle('on', c.getAttribute('aria-label') === name));
  if (name) {
    const img = el('img');
    img.src = `/emoticons/${name}.png`;
    img.alt = '';
    img.onclick = () => send();
    box.append(img, iconButton('x', '이모티콘 빼기', () => pickEmo(null), 'icon-btn emo-x'));
  }
  updateSend();
}

function startChat(p) {
  saveDraft(); // 보던 대화에 쓰다 만 글은 그 세션 몫으로 남긴다
  if (S.chatShown) rememberScroll(); // 넓은 화면에서 다른 세션으로 바꿀 때
  if (S.chat?.stream) stopStream(S.chat.stream);
  const runId = p.runId || runOfSession(p.sessionId) || null;
  S.chat = {
    sessionId: p.sessionId || S.runs.get(runId)?.sessionId || null,
    cwd: p.cwd || store.get('lastCwd', '') || S.defaultCwd,
    title: p.title || '',
    runId,
    busy: !!(runId && S.runs.get(runId)?.busy),
    fresh: !!p.fresh, // PC 에서 막 띄워서 아직 기록이 없는 세션
    total: 0,
    start: 0, // 화면에 그린 첫 메시지의 위치 (그 앞은 "이전 메시지 더 보기")
    stream: null,
    tools: new Map(),
    orphans: new Map(), // 결과는 받았는데 도구 칸이 아직 없는 것 (이전 메시지를 나중에 불러올 때 맞춰 준다)
    lastDay: '', // 마지막으로 그린 날짜 구분선
    turn: null, // 기록을 그리는 동안 지금 턴 { at, last, reply } (턴 걸린 시간)
  };
  hideProgress(); // 다른 대화의 진행 표시를 남기지 않는다 (작업 중이면 updateSend 가 다시 띄움)
  S.unseen = 0;
  drawUnseen();
  $('#chat').replaceChildren();
  // draft: 다른 탭(유튜브 등)에서 미리 써 둔 첫 메시지 — 보내기 전에 고칠 수 있게 입력창에만 넣는다. 없으면 이 세션에 쓰다 만 글
  $('#prompt').value = p.draft || draftOf(draftKey(S.chat));
  autoGrow($('#prompt'));
  clearAttachments();
  renderHeader();
  renderComposer();
  renderBanner();
  if (!S.chat.sessionId) {
    if (!runId) renderNewSession();
    renderPendingCards();
    return;
  }
  loadHistory();
}

// PC 에서 막 띄운 세션: 아직 대화 기록 파일이 없다. PC 에서 입력하면 여기에도 따라 보인다.
function freshNotice() {
  const box = el('div', 'empty-state');
  const bi = el('div', 'big-icon');
  bi.appendChild(icon('terminal'));
  box.append(
    bi,
    el('h2', null, `${M()} 에서 새 세션을 열었습니다`),
    el('p', null, `${M()} 의 터미널 창에서 입력하면 대화가 여기에도 따라 보입니다. 폰에서 원본에 바로 말하려면 위의 "Claude 앱에서 열기" 를 누르세요.`),
  );
  $('#chat').appendChild(box);
}

function renderHeader() {
  const c = S.chat;
  if (!c) return;
  const tl = terminalLive(c.sessionId);
  const running = c.runId ? (c.busy ? '작업 중' : '연결됨') : tl ? STATUS[tl.status]?.[0] : '';
  setHeader({
    title: stripEmo(c.title) || (c.sessionId ? '세션' : '새 세션'),
    sub: [fmt.base(c.cwd), running].filter(Boolean).join(' · '),
    actions: c.sessionId ? [iconButton('more', '세션 메뉴', sessionMenu)] : [],
  });
  // [토큰 113.7M] — 이 세션이 쓴 토큰 (누르면 자세히). 머리 아래 줄 끝에 붙인다
  const tok = tokenChip(c);
  if (tok) $('#nav-sub').append($('#nav-sub').textContent ? ' · ' : '', tok);
  loadTokens(c, false, () => S.chat === c && currentView() === 'claude-chat' && renderHeader());
}

export function menuRow(iconName, color, label, value, danger = false) {
  const b = el('button', 'row nav');
  const ri = el('span', 'row-icon ' + color);
  ri.appendChild(icon(iconName));
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title' + (danger ? ' danger-text' : ''), label));
  b.append(ri, main);
  b.onclick = () => closeSheet(value);
  return b;
}

async function sessionMenu() {
  const c = S.chat;
  if (!c?.sessionId) return;
  const id = c.sessionId;
  const open = !!c.runId || !!liveOf(id);
  const top = el('div', 'group');
  top.append(
    menuRow('plus', 'accent', '새 세션 (이 폴더)', 'new-here'),
    menuRow('terminal', 'violet', `${M()} 에서 새 세션 띄우기`, 'launch-pc'),
  );
  top.lastChild.querySelector('.row-main').appendChild(el('span', 'row-sub', '터미널 창 · 승인 없이 · Remote Control'));
  // 이번 세션 변경: 줄 설명에 "파일 6개 · +98 −3" 을 나중에 채운다 (긴 세션은 처음 몇 초)
  const chg = menuRow('code', 'green', '이번 세션 변경', 'changes');
  const chgSub = el('span', 'row-sub', 'Edit·Write 로 고친 파일');
  chg.querySelector('.row-main').appendChild(chgSub);
  changesSummary(id)
    .then((d) => (chgSub.textContent = d.files.length ? `파일 ${d.files.length}개 · +${fmt.num(d.add)} −${fmt.num(d.del)}` : '고친 파일이 없어요'))
    .catch(() => {});
  const g = el('div', 'group');
  g.append(
    chg,
    menuRow('refresh', 'blue', '다시 불러오기', 'reload'),
    menuRow('edit', 'violet', '이름 바꾸기', 'rename'),
    menuRow('smile', 'violet', '아이콘 바꾸기', 'icon'),
    menuRow('star', 'amber', isPinned(id) ? '즐겨찾기 해제' : '즐겨찾기에 추가', 'pin'),
    menuRow('copy', 'green', '세션 ID 복사', 'copy'),
  );
  g.appendChild(menuRow('trash', 'red', open ? '세션 끝내고 삭제' : '세션 삭제', 'delete', true));
  const body = el('div', 'menu-sheet');
  body.append(top, g);
  const v = await sheet({ title: c.title || '세션', message: c.cwd, body });
  // 대화 화면은 상태를 하나만 쓰므로, 화면을 쌓지 않고 지금 화면을 새 세션으로 바꾼다 (뒤로 가면 목록).
  if (v === 'new-here') startChat({ cwd: c.cwd });
  else if (v === 'launch-pc') launchOnPc(c.cwd);
  else if (v === 'reload') loadHistory(true);
  else if (v === 'copy') copyText(id);
  else if (v === 'pin') togglePin(id);
  else if (v === 'changes') openChanges(id, stripEmo(c.title || ''));
  else if (v === 'icon') changeIcon(id, c.title);
  else if (v === 'rename') {
    const t = await textSheet('이름 바꾸기', stripEmo(c.title || ''), '세션 이름');
    if (!t) return;
    if (await renameSessionTo(id, t)) renderLists(true);
  } else if (v === 'delete') {
    if (await deleteSession(id, c.title, open ? liveOf(id) || { source: 'remote' } : null)) back();
  }
}

// 세션 기록 지우기 (세션 메뉴와 목록 줄 밀기에서 같이 쓴다). 지웠으면 true.
// live: 지금 열려 있는 세션이면 그 정보 (source 'terminal' = PC 터미널, 'remote' = 앱에서 실행 중). 먼저 끝내고 지운다.
async function deleteSession(id, title, live = null) {
  const name = title ? `'${stripEmo(title).slice(0, 40)}'` : '이 세션';
  const msg = live
    ? (live.source === 'terminal'
        ? `${name} 은(는) ${M()} 의 터미널에서 열려 있습니다. 그 Claude 를 끄고(터미널 창의 작업이 멈춥니다) 대화 기록 파일을 지웁니다. 되돌릴 수 없습니다.`
        : `${name} 은(는) 앱에서 실행 중입니다. 하던 작업을 멈추고 대화 기록 파일을 지웁니다. 되돌릴 수 없습니다.`)
    : `${name} 의 대화 기록 파일을 지웁니다. 되돌릴 수 없습니다.`;
  if (!(await confirmSheet(live ? '세션 끝내고 삭제' : '세션 삭제', msg, { ok: '삭제', danger: true }))) return false;
  try {
    if (live) toast('세션을 끝내는 중…');
    await api(`/api/claude/sessions/${id}${live ? '?force=1' : ''}`, { method: 'DELETE', timeout: 60_000 });
    S.live = S.live.filter((x) => x.sessionId !== id);
    loadLive();
    dropHistory(id);
    if (isPinned(id)) await savePrefs({ pins: S.prefs.pins.filter((x) => x !== id) });
    S.recent = S.recent.filter((x) => x.sessionId !== id);
    if (S.search) S.search = S.search.filter((x) => x.sessionId !== id);
    toast('삭제했습니다');
    if (listVisible()) renderLists();
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

// PC 에 새 Claude Code 창(승인 없이, Remote Control 켬)을 띄우고 앱에서 바로 연다.
async function launchOnPc(cwd) {
  if (!cwd) return toast('작업 폴더를 알 수 없습니다', 'err');
  toast(`${M()} 에서 새 세션을 띄우는 중…`);
  try {
    const r = await api('/api/claude/launch', { body: { cwd } });
    await loadLive();
    const p = { sessionId: r.sessionId, cwd: r.cwd, title: `${M()} 새 세션 · ` + fmt.base(r.cwd), fresh: true };
    if (currentView() === 'claude-chat') startChat(p);
    else openChat(p);
    toast(r.started ? `${M()} 에 새 Claude 창을 띄웠습니다` : `${M()} 에 창을 띄웠습니다 (등록 대기 중)`);
  } catch (e) {
    toastError(e);
  }
}

// 글 한 줄(또는 여러 줄)을 받는 시트
function textSheet(title, value = '', placeholder = '', multiline = false) {
  const inp = el(multiline ? 'textarea' : 'input', 'input');
  inp.value = value || '';
  inp.placeholder = placeholder;
  if (multiline) inp.rows = 5;
  setTimeout(() => inp.focus(), 280);
  return sheet({
    title,
    body: inp,
    actions: [
      { label: '취소', kind: 'soft', value: null },
      { label: '확인', kind: 'primary', value: () => inp.value.trim() || null },
    ],
  });
}

/* ---------- 모델 · 사고 수준 ---------- */

async function loadModels() {
  if (S.models) return S.models;
  try {
    S.models = (await api('/api/claude/models')).models;
  } catch (e) {
    toastError(e);
    S.models = [];
  }
  return S.models;
}

function modelLabel() {
  const m = S.models?.find((x) => x.value === S.model);
  const name = !S.model ? '기본 모델' : m ? m.name : S.model;
  return S.effort ? `${name} · ${EFFORT_LABEL[S.effort]}` : name;
}

async function chooseModel() {
  const models = await loadModels();
  const body = el('div', 'model-sheet');
  const list = el('div', 'group');
  // 별칭(opus, sonnet…)이 항상 최신 버전을 가리키므로 위에, 버전 고정 모델은 아래 접어 둔다.
  const main = models.filter((m) => !/^claude-/.test(m.value));
  const old = models.filter((m) => /^claude-/.test(m.value));
  const row = (m) => {
    const b = el('button', 'row nav' + ((m.value === 'default' ? '' : m.value) === S.model ? ' sel' : ''));
    const mainEl = el('span', 'row-main');
    mainEl.append(el('span', 'row-title', m.name), el('span', 'row-sub', m.desc));
    b.appendChild(mainEl);
    if ((m.value === 'default' ? '' : m.value) === S.model) b.appendChild(icon('check', 'check'));
    b.onclick = () => {
      S.model = m.value === 'default' ? '' : m.value;
      store.set('model', S.model);
      closeSheet(true);
    };
    return b;
  };
  main.forEach((m) => list.appendChild(row(m)));
  body.appendChild(list);
  if (old.length) {
    const more = el('details', 'old-models');
    more.appendChild(el('summary', null, `이전 모델 ${old.length}개`));
    const g = el('div', 'group');
    old.forEach((m) => g.appendChild(row(m)));
    more.appendChild(g);
    body.appendChild(more);
  }
  body.appendChild(el('div', 'label', '사고 수준'));
  const seg = el('div', 'segmented effort-seg');
  for (const e of ['', 'low', 'medium', 'high', 'xhigh', 'max']) {
    const b = el('button', e === S.effort ? 'active' : '', EFFORT_LABEL[e]);
    b.onclick = () => {
      S.effort = e;
      store.set('effort', e);
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      renderComposer();
    };
    seg.appendChild(b);
  }
  body.appendChild(seg);
  body.appendChild(el('p', 'footnote', '높을수록 깊게 생각하지만 느리고 비쌉니다. 폰에서 여는 세션은 항상 승인 없이 실행됩니다.'));
  await sheet({ title: '모델', body });
  renderComposer();
}

/* ---------- 자주 쓰는 프롬프트 ---------- */

async function openSnippets() {
  if (!S.prefs.snippets) await loadPrefs();
  const body = el('div');
  const list = el('div', 'group');
  const draw = () => {
    list.replaceChildren();
    for (const sn of S.prefs.snippets) {
      const r = el('div', 'row has-icon snippet-row');
      const b = el('button', 'row-main');
      b.append(el('span', 'row-title', sn.title || sn.text.split('\n')[0]), el('span', 'row-sub', sn.text.replace(/\s+/g, ' ').slice(0, 90)));
      b.onclick = () => {
        insertPrompt(sn.text);
        closeSheet();
      };
      const del = iconButton('trash', '삭제', async () => {
        await savePrefs({ snippets: S.prefs.snippets.filter((x) => x.id !== sn.id) });
        draw();
      }, 'icon-btn danger');
      r.append(b, del);
      list.appendChild(r);
    }
    if (!S.prefs.snippets.length) list.appendChild(el('div', 'row empty', '저장한 프롬프트가 없습니다'));
  };
  draw();
  body.appendChild(list);
  const cur = $('#prompt').value.trim();
  const v = await sheet({
    title: '자주 쓰는 프롬프트',
    message: '누르면 입력창에 넣습니다',
    body,
    actions: [{ label: cur ? '지금 입력한 글 저장' : '새로 만들기', kind: 'soft', value: 'add' }],
  });
  if (v !== 'add') return;
  const text = cur || (await textSheet('프롬프트 내용', '', '예: 변경 사항을 검토하고 커밋 메시지를 제안해줘', true));
  if (!text) return;
  const title = await textSheet('이름 (선택)', text.split('\n')[0].slice(0, 30), '목록에 보일 이름');
  await savePrefs({ snippets: [...S.prefs.snippets, { id: Date.now().toString(36), title: title || '', text }] });
  toast('저장했습니다');
}

function insertPrompt(text) {
  const p = $('#prompt');
  p.value = p.value.trim() ? p.value.replace(/\s*$/, '\n') + text : text;
  autoGrow(p);
  updateSend();
  p.focus();
}

// 기록 전체를 다시 그린다 (start: 첫 메시지의 위치 → 그 앞은 "이전 메시지 더 보기").
// close: 마지막 턴의 걸린 시간을 지금 붙일지 (캐시를 먼저 그릴 때는 서버의 새 메시지를 받은 뒤에)
function renderHistory(c, start, messages, total, close = true) {
  const chat = $('#chat');
  chat.replaceChildren();
  c.tools = new Map();
  c.orphans = new Map();
  c.lastDay = '';
  c.turn = null;
  c.start = start;
  c.renderedAt = performance.now();
  if (start > 0) chat.appendChild(olderButton(start));
  renderMessages(c, messages);
  c.firstIsPrompt = messages.length ? isPrompt(messages[0]) : false;
  if (close) closeFinalTurn(c);
  c.total = total;
  if (!total && (c.fresh || terminalLive(c.sessionId))) freshNotice();
  // 불러오는 사이 흘러들어온 답변은 맨 아래에 다시 붙인다.
  if (c.stream) place(c.stream.el);
  if (!c.title) {
    const first = messages.find((m) => m.type === 'user' && typeof m.message?.content === 'string');
    if (first) c.title = first.message.content.slice(0, 60);
    renderHeader();
  }
}

// 새로 받은 기록 메시지를 아래에 이어 붙인다 (캐시 뒤의 새 메시지, PC 터미널 세션 따라가기)
function appendStored(c, data) {
  const near = isNearBottom();
  $('#chat .empty-state')?.remove();
  renderMessages(c, data.messages);
  if (c.stream) place(c.stream.el); // 기다리는 카드·대기열보다 위
  c.total = data.total;
  if (near) scrollDown(true);
  appendHistory(c.sessionId, data);
}

// 처음 그린 뒤 자리: 이 세션을 전에 보다가 위쪽에 있었으면 그 자리, 아니면 맨 아래
function restoreScroll(c) {
  const pos = c.sessionId && S.scrollPos.get(c.sessionId);
  if (pos && !pos.near) {
    const chat = $('#chat');
    requestAnimationFrame(() => S.chat === c && (chat.scrollTop = pos.top));
  } else scrollDown(true);
}

async function loadHistory(force = false) {
  const c = S.chat;
  const chat = $('#chat');
  // 캐시가 있으면 바로 그리고, 서버에서는 그 뒤에 생긴 메시지만 받는다.
  let cached = force ? null : await getHistory(c.sessionId);
  if (S.chat !== c) return;
  // 메시지 시각(ts)이 생기기 전의 캐시는 한 번 통째로 다시 받는다 (보낸 시각·날짜 구분선이 안 보이므로)
  if (cached?.messages.length && !cached.messages.some((m) => m.ts)) cached = null;
  if (cached) {
    renderHistory(c, cached.start, cached.messages, cached.total, false);
    renderPendingCards();
    loadLive(); // 대기열 맞추기 (syncQueue)
    if (force) scrollDown(true);
    else restoreScroll(c);
  } else {
    const spin = el('div', 'msg meta');
    spin.append(el('span', 'spinner'), '불러오는 중');
    chat.replaceChildren(spin);
  }
  try {
    const q = cached ? `?since=${cached.total}` : '';
    const data = await api(`/api/claude/sessions/${c.sessionId}/messages${q}`);
    if (S.chat !== c) return;
    if (cached && data.start === cached.total) {
      // 이어 붙이기 (새 메시지가 없으면 아무것도 안 바뀜)
      if (data.messages.length) appendStored(c, data);
      closeFinalTurn(c);
    } else {
      // 처음이거나, 기록이 바뀌어(압축 등) 이어 붙일 수 없을 때
      const near = !cached || isNearBottom();
      renderHistory(c, data.start ?? Math.max(0, data.total - data.messages.length), data.messages, data.total);
      putHistory(c.sessionId, data.total, data.start ?? 0, data.messages);
      renderPendingCards();
      loadLive(); // 대기열 맞추기 (syncQueue)
      if (force || !cached) (force ? scrollDown(true) : restoreScroll(c));
      else if (near) scrollDown(true);
    }
  } catch (e) {
    if (cached) return closeFinalTurn(c); // 캐시는 이미 보이고 있으니 조용히 넘어간다
    chat.replaceChildren();
    if (c.fresh || terminalLive(c.sessionId)) freshNotice();
    else addMeta('기록을 불러오지 못했습니다: ' + e.message, 'err');
    renderPendingCards();
  }
}

/* ---------- 이전 메시지 더 보기 ---------- */
// 처음엔 최근 300개(서버 기본). 맨 위 버튼을 누르거나 위로 끝까지 올리면 그 앞의 200개를 받아 위에 끼운다. 보던 자리는 그대로.
const OLDER_PAGE = 200;
let olderIO = null;
function olderButton(n) {
  const b = el('button', 'older-btn');
  b.append(icon('clock'), el('span', null, '이전 메시지 더 보기'), el('span', 'older-n', `${n.toLocaleString()}개`));
  b.onclick = () => loadOlder(b);
  // 위로 끝까지 올리면 저절로 불러온다 (처음 그린 직후 잠깐은 빼고 — 아직 맨 아래로 내려가기 전이라 버튼이 보임)
  olderIO ??= new IntersectionObserver(
    (entries) => {
      const c = S.chat;
      for (const e of entries) {
        const chat = $('#chat');
        if (e.isIntersecting && c && performance.now() - (c.renderedAt || 0) > 900 && chat.scrollHeight > chat.clientHeight + 50) loadOlder(e.target);
      }
    },
    { root: $('#chat'), rootMargin: '400px 0px 0px 0px' },
  );
  requestAnimationFrame(() => b.isConnected && olderIO.observe(b));
  return b;
}

async function loadOlder(btn) {
  const c = S.chat;
  if (!c?.sessionId || !c.start || btn.classList.contains('loading') || !btn.isConnected) return;
  btn.classList.add('loading');
  btn.querySelector('.ic')?.replaceWith(el('span', 'spinner'));
  try {
    const d = await api(`/api/claude/sessions/${c.sessionId}/messages?before=${c.start}&limit=${OLDER_PAGE}`);
    if (S.chat !== c || !btn.isConnected) return;
    olderIO?.unobserve(btn);
    const chat = $('#chat');
    const frag = document.createDocumentFragment();
    if (d.start > 0) frag.appendChild(olderButton(d.start));
    const st = { lastDay: '', turn: null };
    sink = frag;
    try {
      renderMessages(st, d.messages);
      if (c.firstIsPrompt) endTurn(st); // 원래 맨 위가 내 메시지면 불러온 부분의 마지막 턴은 여기서 끝난 것
    } finally {
      sink = null;
    }
    // 뒤쪽에 결과가 없는(이 범위 밖에서 끝난) 도구는 끝난 것으로 둔다
    frag.querySelectorAll('.tool:not(.done):not(.error)').forEach((t) => markTool(t, false));
    frag.querySelectorAll('.tool-group').forEach((g) => updateGroup(g, imageStrip));
    // 이어지는 곳의 날짜 구분선이 같은 날이면 뺀다
    const next = btn.nextElementSibling;
    const dupSep = next?.classList.contains('day-sep') && next.dataset.day === st.lastDay ? next : null;
    // 보던 자리: 화면 위쪽에 걸린 첫 줄(빼는 것 말고)을 기준으로, 끼운 뒤 그만큼 되돌린다 (지울 것을 먼저 정하고 그 밖에서 기준을 고른다)
    const top = chat.getBoundingClientRect().top;
    const anchor = [...chat.children].find((x) => x !== btn && x !== dupSep && x.getBoundingClientRect().bottom > top);
    const y0 = anchor?.getBoundingClientRect().top ?? 0;
    dupSep?.remove();
    btn.replaceWith(frag);
    if (anchor) chat.scrollTop += anchor.getBoundingClientRect().top - y0;
    c.start = d.start;
    c.renderedAt = performance.now(); // 위에 끼운 것은 "새 메시지" 가 아니다 (맨 아래로 점) + 연달아 저절로 불러오지 않게
    if (d.messages.length) c.firstIsPrompt = isPrompt(d.messages[0]);
  } catch (e) {
    toastError(e);
    btn.classList.remove('loading');
    btn.querySelector('.spinner')?.replaceWith(icon('clock'));
  }
}

/* ---------- 날짜 구분선 · 턴 걸린 시간 · 보낸 시각 ---------- */

let sink = null; // 이전 메시지를 불러올 때 그리는 곳 (DocumentFragment). null 이면 #chat
let curTs = 0; // 지금 그리는 기록 메시지의 시각 (내 말풍선 옆 시각)

// 내가 보낸 말(턴의 시작)인가. 도구 결과·명령 출력·시스템 태그·이전 대화 요약은 아니다.
function isPrompt(m) {
  if (m?.type !== 'user' || m.parent_tool_use_id) return false;
  const c = m.message?.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) && !c.some((b) => b.type === 'tool_result') ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
  if (!text.trim()) return Array.isArray(c) && c.some((b) => b.type === 'image');
  if (/<command-name>/.test(text)) return true;
  return !/^\s*<[\w-]+>/.test(text) && !text.startsWith('Caveat:') && !text.startsWith('This session is being continued from a previous conversation');
}

// st: 그리는 상태 (지금 대화 S.chat, 또는 이전 메시지를 끼울 때 따로 만든 것) — lastDay · turn
function renderMessages(st, list) {
  for (const m of list) {
    if (m.parent_tool_use_id) continue;
    const prompt = isPrompt(m);
    if (prompt) endTurn(st);
    if (m.ts && (prompt || !st.lastDay)) dayMark(st, m.ts);
    curTs = m.ts || -1; // -1: 기록인데 시각을 모름 (지금 시각을 붙이지 않게)
    try {
      renderStored(m);
    } finally {
      curTs = 0;
    }
    if (prompt) st.turn = m.ts ? { at: m.ts, last: m.ts, reply: false } : null;
    else if (st.turn && m.ts) {
      st.turn.last = m.ts;
      if (m.type === 'assistant') st.turn.reply = true;
    }
  }
}

// 턴이 끝난 자리에 걸린 시간을 작게 (✓ 2분 21초). 실시간 턴은 'result' 이벤트가 "완료 · 12초 · 토큰" 을 따로 붙인다
function endTurn(st) {
  const t = st.turn;
  st.turn = null;
  if (!t?.reply || t.last - t.at < 1000) return;
  const m = addMeta(fmt.dur(t.last - t.at), 'turn');
  m.prepend(icon('check'));
  m.title = `${ampm(t.at)} – ${ampm(t.last)}`;
}
// 어디에서도 열려 있지 않은 세션이면 마지막 턴도 끝난 것
function closeFinalTurn(c) {
  if (S.chat === c && !c.runId && !terminalLive(c.sessionId)) endTurn(c);
}

function dayMark(st, ts) {
  const day = ymd(ts);
  if (day === st.lastDay) return;
  st.lastDay = day;
  const sep = el('div', 'day-sep');
  sep.dataset.day = day;
  sep.appendChild(el('span', null, dayLabel(ts)));
  place(sep);
}

// PC 에서 열린 세션은 진행 상황을 주기적으로 따라간다.
let pollTimer = null;
async function catchUp(c) {
  try {
    const data = await api(`/api/claude/sessions/${c.sessionId}/messages?since=${c.total}`);
    if (S.chat !== c || !data.messages.length) return;
    if (data.start !== c.total) return; // 기록이 바뀌었다(압축 등) → 다음에 열 때 통째로
    appendStored(c, data);
    loadTokens(c, false, () => S.chat === c && renderHeader());
  } catch {}
}
function startPoll() {
  stopPoll();
  pollTimer = setInterval(() => {
    const c = S.chat;
    if (!c?.sessionId || c.runId || !terminalLive(c.sessionId) || document.hidden) return;
    catchUp(c);
  }, 4000);
}
function stopPoll() {
  clearInterval(pollTimer);
}

function isNearBottom() {
  const chat = $('#chat');
  return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 140;
}
// 맨 아래로 버튼: 아래로 내릴 게 있을 때만 보이고, 위를 보는 사이 새 메시지가 오면 점(도구 진행) 또는 숫자(새 답변)를 단다.
const farFromBottom = () => {
  const chat = $('#chat');
  return chat.scrollHeight - chat.scrollTop - chat.clientHeight > 300;
};
function drawUnseen() {
  const btn = $('#btn-bottom');
  if (S.unseen > 0) btn.dataset.count = S.unseen > 99 ? '99+' : String(S.unseen);
  else delete btn.dataset.count;
  btn.setAttribute('aria-label', S.unseen ? `맨 아래로 · 새 답변 ${S.unseen}개` : '맨 아래로');
}
// 실시간으로 새 답변·메시지가 왔을 때 (기록을 그릴 때는 세지 않는다)
function bumpUnseen() {
  if (!farFromBottom()) return;
  S.unseen++;
  drawUnseen();
}
function initToBottom() {
  const chat = $('#chat');
  const btn = $('#btn-bottom');
  let raf = 0;
  const update = () => {
    raf = 0;
    const show = farFromBottom();
    btn.classList.toggle('hidden', !show);
    if (!show) {
      btn.classList.remove('new');
      if (S.unseen) {
        S.unseen = 0;
        drawUnseen();
      }
    }
  };
  // 스크롤마다 레이아웃을 읽지 않게 한 프레임에 한 번
  chat.addEventListener('scroll', () => (raf ||= requestAnimationFrame(update)), { passive: true });
  new MutationObserver(() => {
    if (sink) return;
    if (farFromBottom() && performance.now() - (S.chat?.renderedAt || 0) > 900) btn.classList.add('new');
    raf ||= requestAnimationFrame(update);
  }).observe(chat, { childList: true });
  // 아주 멀면 거의 끝까지 바로 옮기고 마지막만 부드럽게. 내려가는 사이 그림이 로드돼 길이가 늘면 끝에 한 번 더 맞춘다.
  btn.onclick = () => {
    const end = () => chat.scrollHeight - chat.clientHeight;
    if (end() - chat.scrollTop > 1500) chat.scrollTop = end() - 600;
    chat.scrollTo({ top: end(), behavior: 'smooth' });
    setTimeout(() => (chat.scrollTop = end()), 450);
  };
}

function scrollDown(force = false) {
  const chat = $('#chat');
  if (force || isNearBottom()) requestAnimationFrame(() => (chat.scrollTop = chat.scrollHeight));
}

// 대화 맨 아래 묶음: 답을 기다리는 승인·질문 카드 → 그 아래 대기열 말풍선. 다른 것(기록 따라잡기·내 말·흘러오는 답변·도구)은
// 그 묶음 위에 붙인다. 앱을 다시 열면 서버가 기다리는 질문을 먼저 보내 카드가 먼저 그려지는데, 그 뒤에 따라잡은 기록이
// 카드 아래에 붙어 순서가 뒤집혀 보였다(workdeck §19 #114).
function place(node) {
  if (sink) return void sink.appendChild(node);
  const tail = document.querySelector('#chat > .perm[data-req], #chat > .msg.user.queued, #chat > .queued-atts'); // 문서 순서로 먼저 나오는 것
  if (tail) tail.before(node);
  else $('#chat').appendChild(node);
}
// 대기 말풍선은 맨 끝, 나머지는 place
const out = (node, queued = false) => (queued && !sink ? $('#chat').appendChild(node) : place(node));

function addMeta(text, kind = '') {
  const m = el('div', 'msg meta ' + kind, text);
  place(m);
  return m;
}

const EMO_RE = /\[emo:\s*([\w-]+)\s*\]/g;

// ts: 보낸 시각 (기록이면 그 메시지의 시각, 지금 보낸 것이면 지금). 말풍선 왼쪽 아래에 작게 보인다 (카톡처럼).
function addUser(raw, queued = false, qid = null, ts = curTs || Date.now()) {
  if (queued && qid) {
    const dup = document.querySelector(`#chat .msg.user.queued[data-qid="${qid}"]`);
    if (dup) return dup;
    if (goneQids.has(qid)) return addUser(raw, false, null, ts); // 그사이 이미 넘겨짐
  }
  const { text: full, atts } = splitAttachments(raw);
  let attBox = null;
  if (atts.length) {
    attBox = attachmentsEl(atts);
    if (queued) attBox.classList.add('queued-atts'); // 대기 말풍선과 함께 맨 아래
    out(attBox, queued);
  }
  // 카톡처럼: 이모티콘은 말풍선 밖에 크게, 글이 있으면 글은 말풍선으로
  const emos = [...full.matchAll(EMO_RE)].map((x) => x[1]);
  const text = full.replace(EMO_RE, '').trim();
  if (text || emos.length) {
    const m = el('div', 'msg user' + (queued ? ' queued' : '') + (text ? (emos.length ? ' mixed' : '') : ' sticker-only'));
    m._raw = raw;
    m._atts = attBox;
    if (ts > 0) {
      m.dataset.time = ampm(ts);
      m.title = new Date(ts).toLocaleString('ko-KR');
    }
    if (text) m.appendChild(el('span', 'msg-text', text));
    for (const name of emos) {
      const img = el('img', 'emo-sticker');
      img.src = `/emoticons/${name.toLowerCase()}.png`;
      img.alt = '';
      img.draggable = false;
      img.onerror = () => img.remove();
      m.appendChild(img);
    }
    if (queued) {
      m.dataset.qid = qid || '';
      m._qAt = Date.now();
      m.appendChild(el('span', 'queued-tag', '대기 중 · 눌러서 수정·취소'));
    } else addUserActs(m);
    out(m, queued);
    return m;
  }
}

/* ---------- 대기열 맞추기 ---------- */

const goneQids = new Set(); // 넘겨졌거나 취소된 대기 메시지
const drawnSent = new Set(); // 넘겨질 때(queue_sent) 말풍선이 없어 그때 그린 것 — 보낸 응답이 늦게 와도 또 그리지 않게
// 대기열(서버가 들고 있는, 아직 Claude 에게 안 넘긴 메시지)을 화면과 맞춘다. 대기열은 대화 기록에 없어서
// 대화를 다시 그리면(다시 열기·앱으로 돌아와 다시 맞추기·다시 불러오기) 말풍선이 사라졌고, 다른 기기에서 보낸 것은
// 그 순간의 알림(user_message)을 놓치면 안 보이다가 차례가 와서 보내진 뒤에야 보였다 (workdeck §19 #101).
// - 서버 대기열에 있는데 화면에 없으면 맨 아래에 그린다
// - 화면에는 '대기 중' 인데 서버 대기열에 없으면 이미 넘겨진 것(알림을 놓침) → 보통 말풍선으로. 단 목록을 물은 뒤에 생긴 말풍선은 건드리지 않는다
// - 오래된 목록(8초 넘음)으로는 안 맞추고, 이미 넘겨졌거나 취소된 것(goneQids)은 다시 그리지 않는다
function syncQueue(c = S.chat) {
  if (!c || S.chat !== c || sink || !S.liveLoaded || Date.now() - (S.liveAt || 0) > 8000) return;
  if (!c.runId && !c.sessionId) return;
  const l = S.live.find((x) => x.source === 'remote' && ((c.runId && x.runId === c.runId) || (c.sessionId && x.sessionId === c.sessionId)));
  const queue = Array.isArray(l?.queue) ? l.queue : [];
  const chat = $('#chat');
  const shown = new Map([...chat.querySelectorAll(':scope > .msg.user.queued[data-qid]')].map((m) => [m.dataset.qid, m]));
  const want = new Set(queue.map((q) => q.id));
  for (const [qid, m] of shown) if (!want.has(qid) && (m._qAt || 0) < (S.liveAt || 0)) dequeue(qid);
  let added = 0;
  // 넘겼지만 Claude 가 아직 처리를 시작하지 않은 메시지(l.sending): 세션을 새로 띄우는 동안(5~15초) 기록 파일에 없어서, 그사이
  // 대화를 다시 그리면 내 말풍선이 빠졌다 → 마지막 내 말풍선이 그 글이 아니면 대기 말풍선 앞에 그린다.
  // 나중에 기록에서 같은 글이 이어 붙으면 renderUserText 가 이 말풍선을 걷는다(dropPendingSent)
  const sending = l?.sending?.text?.trim();
  if (sending && !c.stream) {
    const mine = [...chat.querySelectorAll(':scope > .msg.user:not(.queued)')].pop();
    if ((mine?._raw ?? '').trim() !== sending) {
      const before = new Set(chat.children);
      const m = addUser(l.sending.text, false, null, l.sending.at || Date.now());
      if (m) m._pendingSent = [...chat.children].filter((n) => !before.has(n));
      added++;
    }
  }
  for (const q of queue)
    if (!shown.has(q.id) && !goneQids.has(q.id)) {
      addUser(q.text, true, q.id, q.at || Date.now());
      added++;
    }
  if (added) scrollDown();
}

// syncQueue 가 그려 둔 '아직 기록에 없던 내 메시지' 를, 기록에서 같은 글이 이어 붙을 때 걷는다 (두 번 보이지 않게)
function dropPendingSent(text) {
  if (sink) return; // 위쪽에 끼우는 이전 메시지는 상관없다
  const t = text.trim();
  for (const m of document.querySelectorAll('#chat > .msg.user')) if (m._pendingSent && (m._raw ?? '').trim() === t) m._pendingSent.forEach((n) => n.remove());
}

/* ---------- 오류 안내 ---------- */

// 실행 오류를 처음 쓰는 사람도 알 수 있는 말로 바꾼다. code 는 SDK 가 붙여 주는 오류 종류 (있으면).
export function friendlyError(message = '', code = '') {
  const m = String(message);
  const pc = M();
  if (/ENOENT|executable not found|is not recognized as|command not found/i.test(m))
    return { kind: 'install', title: 'Claude 가 설치되어 있지 않아요', desc: `${pc}에 Claude Code 가 없어서 일을 시작하지 못했어요. 아래 버튼을 누르면 ${pc}에 바로 설치해요 (1~3분).` };
  if (/^(authentication_failed|oauth_org_not_allowed)$/.test(code) || /not logged in|\/login|invalid api key|authenticat|credentials?\b|oauth|unauthori[sz]ed|\b401\b/i.test(m))
    return { kind: 'login', title: 'Claude 로그인이 필요해요', desc: `${pc}의 Claude 가 로그인되어 있지 않거나 로그인이 만료됐어요. 버튼을 누르면 ${pc} 화면에 로그인 창이 떠요. ${pc} 앞에서 로그인한 뒤 다시 보내세요.` };
  if (code === 'rate_limit' || /usage limit|rate.?limit|hit your limit|limit reached|\b429\b/i.test(m)) {
    const epoch = m.match(/\|(\d{10})\b/);
    const at = epoch ? new Date(Number(epoch[1]) * 1000).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : m.match(/resets?\s+(?:at\s+)?([^·|\n]+)/i)?.[1].trim();
    return { kind: 'limit', title: '사용 한도에 닿았어요', desc: '정해진 시간 동안 쓸 수 있는 양을 다 썼어요. 잠시 쉬었다가 다시 보내 주세요.' + (at ? `\n다시 쓸 수 있는 시각: ${at}` : '') };
  }
  if (code === 'billing_error' || /credit balance|billing|payment/i.test(m))
    return { kind: 'other', title: '요금제·결제를 확인해 주세요', desc: 'Claude 계정의 구독이나 결제에 문제가 있어요. claude.ai 의 설정에서 확인하세요.' };
  if (/^(overloaded|server_error)$/.test(code) || /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network|fetch failed|connection error|socket hang up|overloaded|\b50[0-9]\b|\b529\b/i.test(m))
    return { kind: 'network', title: '연결이 잠깐 끊겼어요', desc: '인터넷이나 Claude 서버가 잠시 불안정했어요. 조금 뒤에 다시 보내 보세요.' };
  return { kind: 'other', title: '문제가 생겨 멈췄어요', desc: '다시 보내 보고, 계속 같으면 아래 자세한 내용을 확인하세요.' };
}

function addErrorCard(message, code) {
  const f = friendlyError(message, code);
  const card = el('div', 'msg err-card err-' + f.kind);
  const head = el('div', 'err-head');
  const ri = el('span', 'row-icon');
  ri.appendChild(icon(f.kind === 'login' ? 'key' : f.kind === 'install' ? 'download' : f.kind === 'limit' ? 'clock' : f.kind === 'network' ? 'globe' : 'alert'));
  head.append(ri, el('b', null, f.title));
  card.append(head, el('p', null, f.desc));
  const acts = el('div', 'err-actions');
  const btn = (label, fn, kind = 'primary') => {
    const b = el('button', 'btn sm ' + kind, label);
    b.onclick = fn;
    acts.appendChild(b);
  };
  if (f.kind === 'login') btn(`${M()}에서 로그인하기`, loginSheet);
  else if (f.kind === 'install') btn(`${M()}에 설치하기`, installSheet);
  else if (f.kind === 'limit') btn('사용량 보기', () => push('usage'), 'soft');
  if (f.kind !== 'install' && f.kind !== 'limit') btn('다시 보내기', retryLast, f.kind === 'login' ? 'soft' : 'primary');
  card.appendChild(acts);
  const more = el('details', 'err-detail');
  more.append(el('summary', null, '자세한 내용'), el('pre', null, String(message || code)));
  card.appendChild(more);
  place(card);
  scrollDown(true);
}

// 마지막으로 보낸 내 메시지를 다시 보낸다
function retryLast() {
  const mine = [...document.querySelectorAll('#chat .msg.user')].filter((m) => m._raw);
  const t = mine.at(-1)?._raw;
  if (!t) return toast('다시 보낼 메시지가 없습니다');
  send(t);
}

/* ---------- 내 메시지: 복사 · 고쳐 쓰기 · 다시 보내기 ---------- */

// 마우스가 있으면 말풍선에 올렸을 때 왼쪽에 작은 버튼, 터치는 길게 누르면 메뉴 (initLongPress)
function addUserActs(m) {
  if (!HAS_MOUSE || m.querySelector('.msg-acts')) return;
  const box = el('span', 'msg-acts');
  box.append(
    iconButton('copy', '복사', (e) => (e.stopPropagation(), copyText(m._raw)), 'icon-btn sm'),
    iconButton('edit', '고쳐 쓰기 (입력창에 넣기)', (e) => (e.stopPropagation(), editPrompt(m._raw)), 'icon-btn sm'),
    iconButton('refresh', '다시 보내기', (e) => (e.stopPropagation(), resendPrompt(m._raw)), 'icon-btn sm'),
  );
  box.querySelectorAll('button').forEach((b) => (b.title = b.getAttribute('aria-label')));
  m.appendChild(box);
}

function editPrompt(raw, focus = true) {
  const { text } = splitAttachments(raw || '');
  const p = $('#prompt');
  // 쓰던 글이 있으면 지우지 않고 아래에 붙인다
  p.value = p.value.trim() ? p.value.replace(/\s*$/, '\n') + text : text;
  autoGrow(p);
  updateSend();
  saveDraftSoon();
  if (!focus) return;
  p.focus();
  p.setSelectionRange(p.value.length, p.value.length);
}

async function resendPrompt(raw) {
  if (!raw) return;
  if (!(await confirmSheet('다시 보내기', splitAttachments(raw).text.slice(0, 200) || '같은 메시지를 한 번 더 보내요.', { ok: '보내기' }))) return;
  send(raw);
}

async function userMenu(m) {
  const g = el('div', 'group');
  g.append(menuRow('copy', 'green', '복사', 'copy'), menuRow('edit', 'violet', '고쳐 쓰기', 'edit'), menuRow('refresh', 'blue', '다시 보내기', 'resend'));
  g.children[1].querySelector('.row-main').appendChild(el('span', 'row-sub', '입력창에 넣어 고친 뒤 보내요'));
  const v = await sheet({ title: '내 메시지', body: g });
  if (v === 'copy') copyText(m._raw || m.textContent);
  else if (v === 'edit') editPrompt(m._raw);
  else if (v === 'resend') resendPrompt(m._raw);
}

// 내가 보낸 메시지 (빈 입력창에서 ↑ = 마지막 것 불러오기)
const myPrompts = () => [...document.querySelectorAll('#chat .msg.user:not(.queued)')].filter((m) => m._raw);

// 서버가 대기 메시지를 Claude 에게 넘겼다
function dequeue(qid) {
  const q = qid ? document.querySelector(`#chat .msg.user.queued[data-qid="${qid}"]`) : document.querySelector('#chat .msg.user.queued');
  if (!q) return;
  q.classList.remove('queued');
  delete q.dataset.qid;
  q.querySelector('.queued-tag')?.remove();
  q._atts?.classList.remove('queued-atts');
  addUserActs(q);
  // 넘겨진 말풍선은 남은 대기 말풍선·기다리는 카드보다 위로 (그 자리 그대로면 대기열 사이에 끼어 보임)
  const tail = document.querySelector('#chat > .perm[data-req], #chat > .msg.user.queued, #chat > .queued-atts');
  if (tail && tail.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING) {
    if (q._atts?.isConnected) tail.before(q._atts);
    tail.before(q);
  }
}

/* ---------- 쓰다 만 글 ---------- */
let draftTimer = null;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  if (S.chat) writeDraft(draftKey(S.chat), $('#prompt').value);
}
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 400);
}

// 대기 메시지: 수정 / 취소 / 복사
async function queueMenu(m) {
  const c = S.chat;
  const qid = m.dataset.qid;
  if (!c?.runId || !qid) return;
  const g = el('div', 'group');
  g.append(menuRow('edit', 'violet', '수정', 'edit'), menuRow('copy', 'green', '복사', 'copy'), menuRow('x', 'red', '보내기 취소', 'cancel', true));
  const v = await sheet({ title: '대기 중인 메시지', message: '아직 Claude 에게 넘어가지 않았습니다', body: g });
  if (!m.dataset.qid) return toast('이미 처리되기 시작했습니다');
  if (v === 'copy') return copyText(m._raw || m.querySelector('.msg-text').textContent);
  if (v === 'cancel') {
    api(`/api/claude/queue/${c.runId}/${qid}`, { body: { action: 'cancel' } }).catch(toastError);
  } else if (v === 'edit') {
    const t = await textSheet('메시지 수정', m._raw || m.querySelector('.msg-text').textContent, '', true);
    if (!t) return;
    api(`/api/claude/queue/${c.runId}/${qid}`, { body: { action: 'edit', text: t } }).catch(toastError);
  }
}

/* ---------- 첨부 파일 ---------- */

// 보낼 때 메시지 끝에 붙이는 목록. 기록을 다시 열 때도 이 형식을 읽어 미리보기를 그린다.
const ATT_HEAD = '[첨부 파일]';
const KIND_LABEL = { image: '이미지', video: '영상', audio: '소리', pdf: 'PDF', file: '파일' };

function kindOf(name) {
  if (/\.(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i.test(name)) return 'image';
  if (/\.(mp4|mov|m4v|webm|avi|mkv|3gp)$/i.test(name)) return 'video';
  if (/\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(name)) return 'audio';
  if (/\.pdf$/i.test(name)) return 'pdf';
  return 'file';
}

function uploadUrl(p) {
  const m = p.match(/[\\/]uploads[\\/](\d{4}-\d{2}-\d{2})[\\/]([^\\/]+)$/);
  return m ? `/api/claude/uploads/${m[1]}/${encodeURIComponent(m[2])}` : null;
}

function withAttachments(text, atts) {
  if (!atts.length) return text;
  const lines = atts.map((a) => `- ${a.path} (${KIND_LABEL[a.kind]}, ${fmt.bytes(a.size)})`);
  return (text || '첨부한 파일을 확인해줘.') + '\n\n' + ATT_HEAD + '\n' + lines.join('\n');
}

function splitAttachments(raw) {
  const i = raw.lastIndexOf(ATT_HEAD);
  if (i < 0) return { text: raw, atts: [] };
  const lines = raw.slice(i + ATT_HEAD.length).trim().split('\n');
  if (!lines.length || !lines.every((l) => l.startsWith('- '))) return { text: raw, atts: [] };
  const atts = lines.map((l) => {
    const p = (l.match(/^- (.+?) \([^()]*\)$/) || [0, l.slice(2)])[1];
    const name = p.split(/[\\/]/).pop().replace(/^[0-9a-f]{8}-/, '');
    return { path: p, name, kind: kindOf(name), url: uploadUrl(p) };
  });
  return { text: raw.slice(0, i).trim(), atts };
}

function attachmentsEl(atts) {
  const box = el('div', 'msg msg-atts');
  for (const a of atts) {
    if ((a.kind === 'image' || a.kind === 'video') && a.url) {
      const link = el('a', 'media');
      link.href = a.url;
      link.target = '_blank';
      if (a.kind === 'image') {
        const img = el('img');
        img.src = a.url;
        img.alt = a.name;
        img.loading = 'lazy';
        link.appendChild(img);
      } else {
        const v = el('video');
        v.src = a.url + '#t=0.1';
        v.muted = true;
        v.playsInline = true;
        v.preload = 'metadata';
        link.append(v, el('span', 'att-badge', '영상'));
      }
      box.appendChild(link);
    } else if (a.kind === 'audio' && a.url) {
      // 올린 음악은 바로 재생(미니 재생기). 이전/다음 = 이 메시지의 다른 소리 첨부
      const d = el('span', 'doc audio');
      const q = atts.filter((x) => x.kind === 'audio' && x.url).map((x) => ({ name: x.name, url: x.url }));
      d.append(playButton({ name: a.name, url: a.url }, q), el('span', null, a.name));
      box.appendChild(d);
    } else {
      const d = el(a.url ? 'a' : 'span', 'doc');
      if (a.url) {
        d.href = a.url;
        d.target = '_blank';
      }
      d.append(icon('file'), el('span', null, a.name));
      box.appendChild(d);
    }
  }
  return box;
}

// 입력창 위 대기열. 고르는 즉시 PC 로 올리고, 다 올라가야 보낼 수 있다.
function addFiles(files) {
  for (const file of files) {
    const a = { file, name: file.name, size: file.size, kind: kindOf(file.name), status: 'uploading', progress: 0 };
    a.el = attachmentTile(a);
    S.atts.push(a);
    $('#attach-tray').appendChild(a.el);
    upload(a);
  }
  updateSend();
}

function attachmentTile(a) {
  const t = el('div', 'att uploading' + (a.kind === 'image' || a.kind === 'video' ? '' : ' file'));
  if (a.kind === 'image') {
    a.preview = URL.createObjectURL(a.file);
    const img = el('img');
    img.src = a.preview;
    img.alt = a.name;
    t.appendChild(img);
  } else if (a.kind === 'video') {
    a.preview = URL.createObjectURL(a.file);
    const v = el('video');
    v.src = a.preview + '#t=0.1';
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';
    t.append(v, el('span', 'att-badge', '영상'));
  } else {
    t.append(icon('file'), el('span', 'att-name', a.name), el('span', 'att-size', fmt.bytes(a.size)));
  }
  const prog = el('div', 'att-prog');
  prog.appendChild(el('i'));
  const x = el('button', 'att-x');
  x.setAttribute('aria-label', '첨부 빼기');
  x.appendChild(icon('x'));
  x.onclick = () => removeAttachment(a);
  t.append(prog, x);
  return t;
}

function upload(a) {
  const xhr = new XMLHttpRequest();
  a.xhr = xhr;
  xhr.open('POST', '/api/claude/upload?name=' + encodeURIComponent(a.name));
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  const bar = a.el.querySelector('.att-prog i');
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) bar.style.width = Math.round((e.loaded / e.total) * 100) + '%';
  };
  const finish = (ok, msg) => {
    a.status = ok ? 'done' : 'error';
    a.el.classList.remove('uploading');
    a.el.classList.toggle('error', !ok);
    a.el.querySelector('.att-prog').classList.toggle('hidden', ok);
    if (!ok && msg) toast(`${a.name}: ${msg}`, 'err');
    updateSend();
  };
  xhr.onload = () => {
    if (xhr.status === 401) window.dispatchEvent(new Event('auth-required'));
    let data = {};
    try {
      data = JSON.parse(xhr.responseText);
    } catch {}
    if (xhr.status === 200 && data.path) {
      Object.assign(a, { path: data.path, size: data.size, url: data.url });
      finish(true);
    } else finish(false, data.error || '올리지 못했습니다');
  };
  xhr.onerror = () => finish(false, '연결이 끊겼습니다');
  xhr.send(a.file);
}

function removeAttachment(a) {
  if (a.status === 'uploading') a.xhr?.abort();
  if (a.preview) URL.revokeObjectURL(a.preview);
  a.el.remove();
  S.atts = S.atts.filter((x) => x !== a);
  updateSend();
}

function clearAttachments() {
  for (const a of [...S.atts]) removeAttachment(a);
}

function addAssistant(text) {
  const m = el('div', 'msg assistant');
  m._raw = text;
  renderMarkdown(m, text);
  place(m);
  return m;
}

// 저장된 기록의 메시지 한 개를 그린다.
function renderStored(m) {
  if (m.parent_tool_use_id) return;
  // /compact 경계: 앞의 대화는 그대로 두고 구분선만 넣는다
  if (m.type === 'system') {
    if (m.message?.subtype === 'compact_boundary') addMeta('— 여기서 대화를 정리했습니다 (compact) —', 'compact');
    return;
  }
  const content = m.message?.content;
  if (m.type === 'user') {
    if (typeof content === 'string') return renderUserText(content);
    if (!Array.isArray(content)) return;
    const texts = [];
    for (const b of content) {
      if (b.type === 'text') texts.push(b.text);
      else if (b.type === 'tool_result') {
        const rt = resultText(b.content);
        finishTool(b.tool_use_id, !!b.is_error, rt, resultImages(b.content));
        const reply = chatReplyOf(rt); // 질문 중에 채팅으로 쓴 글 → 내 말풍선
        if (reply) renderUserText(reply);
      } else if (b.type === 'image') {
        if (b.url) place(imageStrip([b.url], 'user-images'));
        else texts.push('[이미지]');
      }
    }
    if (texts.length) renderUserText(texts.join('\n'));
  } else if (m.type === 'assistant' && Array.isArray(content)) {
    for (const b of content) {
      if (b.type === 'text' && b.text) addAssistant(b.text);
      else if (b.type === 'tool_use') addTool(b.id, b.name, b.input);
    }
  }
}

function renderUserText(text) {
  // Claude Code 가 기록에 남기는 명령/시스템 태그는 짧게 표시한다.
  const cmd = text.match(/<command-name>([^<]+)<\/command-name>/);
  if (cmd) return addMeta(cmd[1].trim());
  if (/^\s*<[\w-]+>/.test(text) || text.startsWith('Caveat:')) return;
  // compact 뒤에 Claude Code 가 넣는 긴 요약은 내 말풍선이 아니라 한 줄로 (누르면 펼쳐 보기)
  if (text.startsWith('This session is being continued from a previous conversation')) {
    const m = addMeta('📝 이전 대화 요약 · 눌러서 보기', 'compact-summary');
    m.onclick = () => {
      if (m.querySelector('.summary-body')) return m.querySelector('.summary-body').remove();
      const body = el('div', 'summary-body md');
      renderMarkdown(body, text);
      m.appendChild(body);
    };
    return;
  }
  if (!text.trim()) return;
  dropPendingSent(text);
  addUser(text);
}

function resultText(c) {
  if (typeof c === 'string') return c;
  // 이미지는 글 대신 그림으로 보여 주므로 뺀다 (주소가 없는 옛 기록만 [image])
  if (Array.isArray(c)) return c.map((x) => (x.type === 'text' ? x.text : x.type === 'image' && x.url ? '' : `[${x.type}]`)).filter(Boolean).join('\n');
  return '';
}
const resultImages = (c) => (Array.isArray(c) ? c.filter((x) => x.type === 'image' && x.url).map((x) => x.url) : []);

// 도구가 본 그림 등: 작은 그림 줄. 누르면 사진 뷰어로 크게 (좌우 가장자리 밀기로 넘김)
function imageStrip(urls, cls = '') {
  const box = el('div', 'img-strip ' + cls);
  const files = urls.map((u, i) => ({ name: `이미지 ${i + 1}`, kind: 'image', url: u, dl: u, size: 0, mtime: 0 }));
  for (const f of files) {
    const img = el('img');
    img.src = f.url;
    img.alt = '';
    img.loading = 'lazy';
    img.onclick = (e) => {
      e.stopPropagation();
      import('./share.js').then((m) => m.showFile(f, files));
    };
    box.appendChild(img);
  }
  if (files.length > 1) {
    const save = el('button', 'btn soft sm strip-save');
    save.append(icon('download'), `${files.length}장 저장`);
    save.onclick = (e) => {
      e.stopPropagation();
      import('./share.js').then((m) => m.saveFiles(files.map((f, i) => ({ url: f.url, name: `image-${i + 1}.${f.url.split('.').pop()}` }))));
    };
    box.appendChild(save);
  }
  return box;
}

function toolArg(name, i = {}) {
  if (name === 'TodoWrite' && Array.isArray(i.todos)) return `할 일 ${i.todos.length}개`;
  if (name === 'AskUserQuestion') return i.questions?.[0]?.question || '';
  const v = i.command || i.file_path || i.notebook_path || i.path || i.pattern || i.url || i.query || i.description || i.prompt || '';
  return String(v).split('\n')[0];
}

function addTool(id, name, input) {
  const t = el('div', 'tool');
  const label = toolLabel(name);
  t.dataset.name = label;
  t.dataset.icon = TOOL_ICON[name] || (name.startsWith('mcp__') ? 'globe' : 'bolt');
  t._arg = toolArg(name, input);
  const head = el('button', 'tool-head');
  head.appendChild(icon(t.dataset.icon));
  head.appendChild(el('span', 'tool-name', label));
  head.appendChild(el('span', 'tool-arg', t._arg));
  const st = el('span', 'tool-state');
  st.appendChild(el('span', 'spinner'));
  head.appendChild(st);
  t.appendChild(head);
  const body = el('div', 'tool-body');
  body.appendChild(el('div', 'label', '입력'));
  body.appendChild(el('pre', 'pre', input?.command ?? JSON.stringify(input, null, 2)));
  t._raw = input?.command ?? input?.file_path ?? JSON.stringify(input, null, 2);
  t.appendChild(body);
  head.onclick = () => t.classList.toggle('open');
  // 이어진 도구는 한 줄로 묶는다 (chat-extras.js placeTool)
  placeTool(t, sink || $('#chat'), place, imageStrip);
  if (id) {
    S.chat?.tools.set(id, t);
    // 결과를 먼저 받아 둔 도구 (이전 메시지를 위에 불러왔을 때)
    const o = S.chat?.orphans.get(id);
    if (o) {
      S.chat.orphans.delete(id);
      finishTool(id, o.isError, o.text, o.images);
    }
  }
  return t;
}

function markTool(t, isError) {
  t.classList.add(isError ? 'error' : 'done');
  t.querySelector('.tool-state').replaceChildren(icon(isError ? 'x' : 'check'));
}

// 선택지 질문에 채팅으로 답한 것: 서버(answerByChat)가 질문을 거두며 이 표시 + 사용자 글을 도구 결과로 넘긴다.
// 질문 칸은 오류 대신 "채팅으로 답했어요", 기록을 다시 그릴 때는 그 글을 내 말풍선으로 (실시간은 user_message 로 이미 그림)
const CHAT_REPLY = '[사용자가 선택지 대신 채팅으로 답함]';
function chatReplyOf(text) {
  const i = (text || '').indexOf(CHAT_REPLY);
  if (i < 0) return null;
  const rest = text.slice(i + CHAT_REPLY.length).replace(/^\r?\n/, '');
  const j = rest.lastIndexOf('\n\n(The user did not pick an option');
  return (j >= 0 ? rest.slice(0, j) : rest).trim();
}

const DISCUSS = '[사용자가 같이 논의하기를 고름]'; // 카드의 [같이 논의하기] (서버 discussMessage)
function finishTool(id, isError, text, images = []) {
  if (chatReplyOf(text) != null) {
    isError = false;
    text = '채팅으로 답했어요';
  } else if ((text || '').includes(DISCUSS)) {
    isError = false;
    text = '같이 논의하기를 골랐어요';
  }
  const t = S.chat?.tools.get(id);
  if (!t) {
    // 도구 칸이 아직 없다 (화면에 그린 범위 앞에서 시작한 도구) → 이전 메시지를 불러오면 맞춰 준다
    if (S.chat && id) {
      S.chat.orphans.set(id, { isError, text, images });
      if (S.chat.orphans.size > 400) S.chat.orphans.delete(S.chat.orphans.keys().next().value);
    }
    return;
  }
  markTool(t, isError);
  // 그림은 카드를 펼치지 않아도 보이게 카드 아래에 붙인다 (묶음이 접혀 있으면 묶음 줄 아래에 한 줄로)
  if (images.length && !t.querySelector(':scope > .img-strip')) {
    t._images = images;
    t.appendChild(imageStrip(images));
  }
  if (text) {
    const body = t.querySelector('.tool-body');
    body.appendChild(el('div', 'label', isError ? '오류' : '결과'));
    body.appendChild(el('pre', 'pre', text.length > 4000 ? text.slice(0, 4000) + '\n…' : text));
  }
  const g = t.closest('.tool-group');
  if (g) updateGroup(g, imageStrip);
}

/* ---------- 흘러오는 답변 ---------- */
// 글자 조각(delta)이 올 때마다 그리지 않고 화면 한 프레임에 한 번만, 마크다운으로 바로 그린다 (쓰는 중에도 표·목록·코드가 모양을 갖춤).
// 답이 길수록 다시 그리는 간격을 늘린다. [share:…] 미리보기·이모티콘은 답이 끝난 뒤에 붙인다(그리는 중에 그림을 매번 다시 받지 않게).
function liveText(s) {
  return s
    .replace(/\[(?:share|post):\s*([^\]\n]+?)\s*\]/g, '`📎 $1`')
    .replace(/\[emo:\s*[\w-]+\s*\]/g, '')
    .replace(/\[(?:emo|share|post)(?::[^\]\n]*)?$/, ''); // 아직 덜 온 코드
}
function streamCaret(root) {
  let t = root.lastElementChild;
  for (;;) {
    const k = t?.lastElementChild;
    if (t && /^(UL|OL|BLOCKQUOTE)$/.test(t.tagName) && k) t = k;
    else if (t?.tagName === 'LI' && k && /^(UL|OL|P)$/.test(k.tagName)) t = k;
    else break;
  }
  if (t?.classList.contains('codeblock')) t = t.querySelector('pre');
  else if (t && !/^(P|LI|H\d|BLOCKQUOTE)$/.test(t.tagName)) t = null;
  (t || root).appendChild(el('span', 'stream-caret'));
}
function drawStream(s) {
  s.timer = 0;
  s.raf = 0;
  if (S.chat?.stream !== s) return;
  const near = isNearBottom();
  s.el.replaceChildren();
  renderMarkdown(s.el, liveText(s.text));
  streamCaret(s.el);
  s.drawnAt = performance.now();
  if (near) {
    const chat = $('#chat');
    chat.scrollTop = chat.scrollHeight;
  }
}
function scheduleStream(s) {
  if (s.timer || s.raf) return;
  const gap = s.text.length > 20000 ? 400 : s.text.length > 6000 ? 150 : 50;
  const wait = gap - (performance.now() - (s.drawnAt || 0));
  if (wait > 0) s.timer = setTimeout(() => (s.raf = requestAnimationFrame(() => drawStream(s))), wait);
  else s.raf = requestAnimationFrame(() => drawStream(s));
}
function stopStream(s) {
  clearTimeout(s.timer);
  cancelAnimationFrame(s.raf);
  s.timer = s.raf = 0;
}

// 실행 중 답변이 글자 단위로 흘러오는 말풍선
function appendDelta(text) {
  const c = S.chat;
  if (!c.stream) {
    c.stream = { el: el('div', 'msg assistant streaming'), text: '', timer: 0, raf: 0, drawnAt: 0 };
    place(c.stream.el);
  }
  c.stream.text += text;
  scheduleStream(c.stream);
}

function finalizeText(text) {
  const c = S.chat;
  const near = isNearBottom();
  if (c.stream) {
    stopStream(c.stream);
    c.stream.el.className = 'msg assistant';
    c.stream.el.replaceChildren();
    c.stream.el._raw = text;
    renderMarkdown(c.stream.el, text);
    c.stream = null;
  } else addAssistant(text);
  if (near) scrollDown(true);
}

function endStream() {
  const c = S.chat;
  if (c?.stream) finalizeText(c.stream.text);
}

// 진행 표시(입력칸 위 한 줄 — chat-progress.js): 보고 있는 대화가 작업 중이면 띄운다
function updateProgress() {
  const c = S.chat;
  const busy = !!(c?.runId && c.busy) && currentView() === 'claude-chat';
  const l = busy ? S.live.find((x) => x.runId === c.runId) : null;
  syncProgress(busy ? c.runId : null, busy, l?.turnMs != null ? l.turnMs + (Date.now() - (S.liveAt || Date.now())) : undefined);
}

/* ---------- 새 세션 ---------- */

function recentFolders() {
  const seen = new Set();
  const list = [];
  for (const f of [store.get('lastCwd', ''), S.defaultCwd, ...S.live.map((l) => l.cwd), ...S.recent.map((s) => s.cwd)]) {
    if (f && !seen.has(f.toLowerCase())) {
      seen.add(f.toLowerCase());
      list.push(f);
    }
  }
  return list.slice(0, 8);
}

function renderNewSession() {
  const box = el('div', 'empty-state new-session');
  // 픽셀 Claude 가 손 흔들며 맞는다 (이모티콘 그림이 없으면 예전 아이콘)
  const mascot = el('img', 'mascot px');
  mascot.src = '/emoticons/px-hello.png';
  mascot.alt = '';
  mascot.onerror = () => {
    const bi = el('div', 'big-icon');
    bi.appendChild(icon('spark'));
    mascot.replaceWith(bi);
  };
  box.appendChild(mascot);
  box.appendChild(el('h2', null, '무엇을 함께 해 볼까요?'));
  box.appendChild(el('p', null, '작업할 폴더를 고르고 메시지를 보내면 새 세션이 시작돼요'));
  const pick = el('div', 'folder-pick');
  pick.appendChild(el('div', 'label', '작업 폴더'));
  const chips = el('div', 'folder-chips');
  const draw = () => {
    chips.replaceChildren();
    for (const f of recentFolders()) {
      const ch = el('button', 'chip' + (f === S.chat.cwd ? ' accent' : ''));
      ch.appendChild(icon('folder'));
      ch.appendChild(el('span', null, fmt.base(f)));
      ch.title = f;
      ch.onclick = () => setCwd(f).then(draw);
      chips.appendChild(ch);
    }
    const other = el('button', 'chip accent');
    other.appendChild(icon('search'));
    other.appendChild(el('span', null, '폴더 찾기'));
    other.onclick = () => chooseFolder().then(draw);
    chips.appendChild(other);
  };
  draw();
  pick.appendChild(chips);
  box.appendChild(pick);
  $('#chat').replaceChildren(box);
}

async function setCwd(f) {
  S.chat.cwd = f;
  renderComposer();
  renderHeader();
}

async function chooseFolder() {
  const v = await pickFolder({ title: '작업 폴더 선택', start: S.chat.cwd, recent: recentFolders() });
  if (v) await setCwd(v);
}

/* ---------- 입력창 ---------- */

function renderComposer() {
  const c = S.chat;
  $('#btn-model').replaceChildren(icon('cube'), el('span', null, modelLabel()));
  const cb = $('#btn-cwd');
  cb.replaceChildren(icon('folder'), el('span', null, fmt.base(c?.cwd) || '폴더'));
  cb.classList.toggle('hidden', !!c?.sessionId);
  updateSend();
}

function updateSend() {
  const c = S.chat;
  const b = $('#btn-send');
  // PC 의 Claude Code 처럼: 작업 중에도 보내면 대기열에 들어가고, 중단 버튼은 따로 있다.
  const busy = !!(c?.runId && c.busy);
  $('#btn-stop').classList.toggle('hidden', !busy);
  const uploading = S.atts.some((a) => a.status === 'uploading');
  const ready = S.atts.some((a) => a.status === 'done');
  // 보내는 중(그 대화만)에는 다시 못 보낸다 — 흐리게 깜빡이는 보내기 버튼
  const sending = !!c && S.sending.has(draftKey(c));
  b.classList.toggle('sending', sending);
  b.disabled = sending || uploading || (!$('#prompt').value.trim() && !ready && !S.emo);
  const tl = c && !c.runId && terminalLive(c.sessionId);
  // 이 대화에 선택지 질문이 떠 있으면 여기에 쓴 글은 그대로 내 말로 간다 (서버 /send → answerByChat — 질문은 거둠)
  const asking = !!c && [...S.pending.values()].some((p) => p.toolName === 'AskUserQuestion' && belongsToChat(p));
  // 안내 문구는 폰에서도 한 줄에 들게 짧게 (두 줄로 넘치면 iOS 가 빈 입력창을 두 줄로 늘린다 — workdeck §19 #106)
  $('#prompt').placeholder = asking ? '질문에 글로 답하기' : busy ? '작업 중 · 보내면 대기' : tl ? '보내면 복제본으로 이어가요' : 'Claude 에게 메시지';
  autoGrow($('#prompt')); // 안내 문구 길이가 바뀌면 높이도 다시 맞춘다
  updateProgress(); // 입력칸 위 진행 표시 (작업 중일 때만 — 걷는 픽셀 Claude 가 맨 앞에)
}

function stop() {
  const c = S.chat;
  if (!c?.runId) return;
  $('#btn-stop').disabled = true;
  api('/api/claude/interrupt', { body: { runId: c.runId } })
    .then(() => toast('중단했습니다'))
    .catch(toastError)
    .finally(() => ($('#btn-stop').disabled = false));
}

// direct: 입력창 대신 이 글을 그대로 보낸다 (내 메시지 "다시 보내기", 질문 카드의 "같이 논의하기"). 입력창·첨부는 건드리지 않는다.
// 보내는 중(S.sending)에는 다시 보내지 않는다 — 버튼을 끄는 것만으로는 응답을 기다리는 사이 다른 알림(실행 시작 등)이
// updateSend 로 버튼을 다시 켜서, 느린 연결에서 같은 메시지가 두세 번 들어갔다(workdeck §19 #107). 서버도 clientId 로 거른다.
// 막는 건 그 대화만 (한 대화의 보내기가 오래 걸려도 다른 대화는 보낼 수 있게 — #113)
async function send(direct) {
  const c = S.chat;
  const key = draftKey(c);
  if (!c || S.sending.has(key)) return;
  const again = typeof direct === 'string';
  if (!again && S.atts.some((a) => a.status === 'uploading')) return toast('파일을 올리는 중입니다');
  const typed = [$('#prompt').value.trim(), S.emo ? `[emo:${S.emo}]` : ''].filter(Boolean).join('\n');
  const prompt = again ? direct.trim() : withAttachments(typed, S.atts.filter((a) => a.status === 'done'));
  if (!prompt) return;
  S.sending.add(key);
  updateSend();
  const clientId = Math.random().toString(36).slice(2);
  S.sent.add(clientId);
  try {
    const r = await api('/api/claude/send', {
      body: { prompt, sessionId: c.sessionId, runId: c.runId || undefined, cwd: c.cwd, model: S.model || undefined, effort: S.effort || undefined, clientId },
    });
    if (S.chat !== c) {
      // 기다리는 사이 다른 대화로 감: 떠날 때 저장된 이 글(쓰다 만 글)은 이미 보냈으니 지운다 (안 그러면 돌아왔을 때 또 보내게 됨)
      if (!again) {
        writeDraft(key, '');
        if (draftKey(S.chat) === key && $('#prompt').value.trim() === typed) {
          $('#prompt').value = '';
          autoGrow($('#prompt'));
        }
      }
      return;
    }
    if (!c.sessionId) {
      $('#chat').replaceChildren();
      c.lastDay = '';
      store.set('lastCwd', c.cwd);
      c.title = stripEmo(prompt).slice(0, 60) || '이모티콘';
    }
    c.runId = r.runId;
    c.busy = true;
    if (!S.runs.has(r.runId)) S.runs.set(r.runId, { sessionId: r.forked ? null : c.sessionId, cwd: c.cwd, prompt, busy: true });
    if (r.forked) addMeta(`${M()} 에서 열려 있는 세션이라 복제본으로 이어갑니다`);
    endStream();
    if (!r.queued) {
      endTurn(c); // 기록에서 이어진 턴이 있으면 여기서 끝
      dayMark(c, Date.now());
    }
    // 질문에 채팅으로 답했으면 그 질문 카드를 먼저 걷는다(곧 서버가 permission_resolved 로도 지움) — 내 말이 카드 위에 끼지 않게
    if (r.answered) for (const p of S.pending.values()) if (p.toolName === 'AskUserQuestion' && belongsToChat(p)) document.querySelector(`[data-req="${p.requestId}"]`)?.remove();
    if (!(r.queued && r.qid && drawnSent.has(r.qid))) addUser(prompt, r.queued, r.qid, Date.now());
    if (!again) {
      clearAttachments();
      pickEmo(null);
      closeEmoPanel();
      $('#prompt').value = '';
      autoGrow($('#prompt'));
      clearTimeout(draftTimer);
      writeDraft(key, '');
    }
    renderHeader();
    renderBanner();
    scrollDown(true);
  } catch (e) {
    toastError(e);
  } finally {
    S.sending.delete(key);
    updateSend();
  }
}

/* ---------- 배너 (PC 에서 열린 세션, 다른 세션의 승인 요청) ---------- */

function renderBanner() {
  const box = $('#chat-banner');
  box.replaceChildren();
  const c = S.chat;
  if (!c) return;
  const tl = !c.runId && terminalLive(c.sessionId);
  if (tl) {
    const b = el('div', 'banner');
    const ri = el('span', 'row-icon');
    ri.appendChild(icon('terminal'));
    b.appendChild(ri);
    const main = el('div', 'banner-main');
    const t = el('div', 'banner-title', `${M()} 터미널에서 열린 세션`);
    t.appendChild(statusPill(tl.status));
    main.appendChild(t);
    main.appendChild(
      el('div', null, '여기서 보내면 원본은 그대로 두고 복제본으로 이어집니다. 원본에 바로 말하려면 Claude 앱에서 여세요.'),
    );
    if (tl.bridgeSessionId) {
      const acts = el('div', 'banner-actions');
      const a = el('a', 'btn sm primary');
      a.href = 'https://claude.ai/code/' + encodeURIComponent(tl.bridgeSessionId);
      a.target = '_blank';
      a.rel = 'noopener';
      a.append(icon('external'), 'Claude 앱에서 열기');
      acts.appendChild(a);
      main.appendChild(acts);
    }
    b.appendChild(main);
    box.appendChild(b);
  }
  const others = [...S.pending.values()].filter((p) => !belongsToChat(p));
  if (others.length) {
    const b = el('button', 'banner warn');
    const ri = el('span', 'row-icon');
    ri.appendChild(icon('bell'));
    b.appendChild(ri);
    const main = el('div', 'banner-main');
    main.appendChild(el('div', 'banner-title', `다른 세션이 승인을 기다립니다 (${others.length})`));
    main.appendChild(el('div', null, permTitle(others[0]) + ' · 탭해서 이동'));
    b.appendChild(main);
    b.onclick = () => {
      const run = S.runs.get(others[0].runId);
      startChat({ sessionId: run?.sessionId, cwd: run?.cwd, title: run?.prompt, runId: others[0].runId });
    };
    box.appendChild(b);
  }
}

/* ---------- 승인 ---------- */

function belongsToChat(p) {
  const c = S.chat;
  if (!c) return false;
  if (c.runId && p.runId === c.runId) return true;
  const run = S.runs.get(p.runId);
  return !!(c.sessionId && run?.sessionId === c.sessionId);
}

function permTitle(p) {
  if (p.toolName === 'AskUserQuestion') return 'Claude 의 질문';
  if (p.toolName === 'ExitPlanMode') return '계획 승인 요청';
  return p.title || `${p.toolName} 실행 허용?`;
}

function renderPendingCards() {
  if (!S.chat) return;
  for (const p of S.pending.values()) {
    if (belongsToChat(p) && !document.querySelector(`[data-req="${p.requestId}"]`)) {
      endStream();
      // 카드는 맨 아래(대기열 말풍선이 있으면 그 위) — 그 뒤에 오는 것은 place 가 카드 위에 붙인다
      const card = permissionCard(p);
      const q = document.querySelector('#chat > .msg.user.queued, #chat > .queued-atts');
      if (q) q.before(card);
      else $('#chat').appendChild(card);
      scrollDown(true);
    }
  }
}

function permissionCard(ev) {
  const card = el('div', 'perm');
  card.dataset.req = ev.requestId;
  const head = el('div', 'perm-head');
  const ri = el('span', 'row-icon');
  ri.appendChild(icon(ev.toolName === 'AskUserQuestion' ? 'question' : ev.toolName === 'ExitPlanMode' ? 'map' : 'shield'));
  head.appendChild(ri);
  head.appendChild(el('div', 'perm-title', permTitle(ev)));
  if (ev.toolName !== 'AskUserQuestion') head.appendChild(el('span', 'pill', ev.toolName));
  card.appendChild(head);

  const input = ev.input || {};
  if (ev.toolName === 'AskUserQuestion' && Array.isArray(input.questions)) return questionCard(card, ev, input.questions);

  if (ev.toolName === 'ExitPlanMode' && input.plan) {
    const plan = el('div', 'perm-plan');
    renderMarkdown(plan, input.plan);
    card.appendChild(plan);
  } else {
    if (input.file_path) card.appendChild(el('div', 'perm-path', input.file_path));
    const detail =
      input.command ??
      input.new_string ??
      input.content ??
      (input.edits ? input.edits.map((e) => e.new_string).join('\n···\n') : null) ??
      (input.file_path ? null : JSON.stringify(input, null, 2));
    if (detail) {
      const d = el('div', 'perm-detail');
      d.appendChild(el('pre', 'pre', String(detail).slice(0, 6000)));
      card.appendChild(d);
    }
    if (input.description) card.appendChild(el('div', 'row-sub', input.description));
  }
  const row = el('div', 'perm-actions');
  const mk = (label, cls, decision) => {
    const b = el('button', 'btn ' + cls, label);
    b.onclick = () => decide(card, ev.requestId, decision);
    row.appendChild(b);
  };
  mk('거부', 'danger-soft', 'deny');
  mk('항상 허용', 'soft', 'always');
  mk(ev.toolName === 'ExitPlanMode' ? '계획대로 진행' : '허용', 'primary', 'allow');
  card.appendChild(row);
  return card;
}

// Claude 의 선택지 질문 (AskUserQuestion) — PC 의 Claude Code 처럼: 머리표 · 질문 · 선택지(설명 포함) · 직접 입력 · "여러 개 고를 수 있어요"
// · [같이 논의하기] → [건너뛰기] [답변 보내기]. 카드 대신 아래 입력창에 그냥 써도 된다 (그 글은 내 말 그대로 가고 질문은 거둠 — 서버 answerByChat)
function questionCard(card, ev, questions) {
  const answers = {};
  const customs = []; // 질문마다 '직접 입력' 칸
  // 지역 이름을 send 로 짓지 않는다 — 모듈의 send()(채팅 보내기)를 가려 [같이 논의하기]가 깨졌다 (workdeck §19 #125)
  const submit = el('button', 'btn primary wide', '답변 보내기');
  const check = () => (submit.disabled = questions.some((q) => !answers[q.question]));
  for (const q of questions) {
    const box = el('div', 'q');
    if (q.header || q.multiSelect) {
      const tags = el('div', 'q-tags');
      if (q.header) tags.appendChild(el('span', 'pill accent', q.header));
      if (q.multiSelect) tags.appendChild(el('span', 'q-multi', '여러 개 고를 수 있어요'));
      box.appendChild(tags);
    }
    box.appendChild(el('div', 'q-text', q.question));
    const picked = new Set();
    const opts = [];
    for (const o of q.options || []) {
      const b = el('button', 'q-opt');
      b.appendChild(el('span', 'l', o.label));
      if (o.description) b.appendChild(el('span', 'd', o.description));
      b.onclick = () => {
        if (q.multiSelect) picked.has(o.label) ? picked.delete(o.label) : picked.add(o.label);
        else {
          picked.clear();
          picked.add(o.label);
        }
        opts.forEach(([lb, btn]) => btn.classList.toggle('sel', picked.has(lb)));
        custom.value = '';
        autoGrow(custom);
        if (picked.size) answers[q.question] = [...picked].join(', ');
        else delete answers[q.question];
        check();
      };
      opts.push([o.label, b]);
      box.appendChild(b);
    }
    // 직접 입력: 길게 쓰면 늘어나는 칸. Enter = 답변 보내기(아직 안 고른 질문이 있으면 그 칸으로), Shift+Enter = 줄 바꿈,
    // 한글 조합 중 Enter(isComposing · Safari keyCode 229)는 글자 확정
    const custom = el('textarea', 'input q-custom');
    custom.rows = 1;
    custom.placeholder = '직접 입력';
    custom.oninput = () => {
      autoGrow(custom);
      if (custom.value.trim()) {
        picked.clear();
        opts.forEach(([, btn]) => btn.classList.remove('sel'));
        answers[q.question] = custom.value.trim();
      } else delete answers[q.question];
      check();
    };
    custom.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!submit.disabled) return submit.click();
      const next = questions.findIndex((x) => !answers[x.question]);
      customs[next]?.focus();
    };
    customs.push(custom);
    box.appendChild(custom);
    card.appendChild(box);
  }
  // 같이 논의하기 — Claude Code 터미널의 "Chat about this" 처럼 고르지 않고 더 이야기한다.
  // 칸에 쓴 글이 있으면 그 글을 채팅으로 보낸다(서버 answerByChat: 질문을 거두고 보통 메시지로 — 글 속 질문에 먼저 답함),
  // 없으면 질문을 거두며 "무엇을 짚고 싶은지 먼저 물어라"(서버 discussMessage — CLI 문구 그대로)
  const talk = el('button', 'q-opt q-discuss');
  const tl = el('span', 'l');
  tl.append(icon('chat'), '같이 논의하기');
  talk.append(tl, el('span', 'd', '고르기 전에 더 이야기해요'));
  talk.onclick = () => {
    const typed = customs.map((x) => x.value.trim()).filter(Boolean).join('\n');
    if (!typed) return decide(card, ev.requestId, 'discuss', { answers });
    card.querySelectorAll('button, textarea').forEach((b) => (b.disabled = true));
    send(typed);
  };
  card.appendChild(talk);
  check();
  submit.onclick = () => decide(card, ev.requestId, 'allow', { answers });
  const row = el('div', 'perm-actions');
  row.style.gridTemplateColumns = '1fr 2fr';
  const skip = el('button', 'btn danger-soft', '건너뛰기');
  skip.onclick = () => decide(card, ev.requestId, 'deny', { message: '사용자가 질문에 답하지 않았습니다.' });
  row.append(skip, submit);
  card.appendChild(row);
  card.appendChild(el('div', 'q-hint', '아래 입력창에 써서 보내도 돼요'));
  return card;
}

async function decide(card, requestId, decision, extra = {}) {
  card.querySelectorAll('button, textarea').forEach((b) => (b.disabled = true));
  try {
    await api('/api/claude/permission', { body: { requestId, decision, ...extra } });
  } catch (e) {
    toastError(e);
    card.querySelectorAll('button, textarea').forEach((b) => (b.disabled = false));
  }
}

/* ---------- 실시간 이벤트 ---------- */

const isMine = (ev) => S.chat && ev.runId && ev.runId === S.chat.runId;
// 지금 열린 대화의 실행 ID (sounds.js: 보고 있는 대화가 끝난 건 조용히)
export const chatRunId = () => S.chat?.runId || null;

export function onEvent(ev) {
  const inChat = currentView() === 'claude-chat';
  switch (ev.type) {
    case 'run_started': {
      S.runs.set(ev.runId, { sessionId: ev.sessionId || null, cwd: ev.cwd, prompt: ev.prompt || '', busy: ev.busy !== false, wasBusy: ev.busy !== false });
      const c = S.chat;
      if (c && c.runId === ev.runId) c.busy = ev.busy !== false;
      if (c && !c.runId && ev.sessionId && ev.sessionId === c.sessionId) {
        c.runId = ev.runId;
        c.busy = ev.busy !== false;
        updateSend();
        renderHeader();
      }
      loadLive();
      break;
    }
    case 'session': {
      const run = S.runs.get(ev.runId);
      if (run) run.sessionId = ev.sessionId;
      if (isMine(ev) && S.chat.sessionId !== ev.sessionId) {
        S.chat.sessionId = ev.sessionId;
        rekeyDraft('run:' + ev.runId, ev.sessionId); // 첫 답을 기다리며 써 둔 글
        renderComposer();
        renderHeader();
        renderBanner();
      }
      break;
    }
    case 'run_state': {
      const run = S.runs.get(ev.runId);
      if (run) run.busy = ev.busy;
      if (ev.busy && !run?.wasBusy) progressNewTurn(ev.runId); // 새 턴: 진행 표시 시간을 처음부터
      if (run) run.wasBusy = ev.busy;
      if (isMine(ev)) {
        S.chat.busy = ev.busy;
        updateSend();
        renderHeader();
      }
      break;
    }
    case 'activity':
      onActivity(ev); // 입력칸 위 진행 표시 (chat-progress.js — 실행마다 기억, 보고 있는 대화면 바로 그림)
      break;
    case 'user_message':
      // 다른 기기(또는 PC 브라우저)에서 같은 세션에 보낸 메시지
      if (isMine(ev) && !S.sent.has(ev.clientId)) {
        endStream();
        // 질문에 채팅으로 답한 글이면 질문 카드를 먼저 걷는다 (곧 permission_resolved 도 옴 — 그 글이 카드 위에 끼지 않게)
        if (ev.answered) for (const p of S.pending.values()) if (p.toolName === 'AskUserQuestion' && belongsToChat(p)) document.querySelector(`[data-req="${p.requestId}"]`)?.remove();
        addUser(ev.text, ev.queued, ev.qid, Date.now());
        bumpUnseen();
        scrollDown();
      }
      break;
    case 'queue_sent':
      if (ev.qid) goneQids.add(ev.qid);
      if (isMine(ev)) {
        // 그 대기 말풍선이 없으면(알림을 놓친 기기) 보낸 글로 그린다 — 남은 대기 말풍선 위에
        if (ev.qid && !document.querySelector(`#chat .msg.user.queued[data-qid="${ev.qid}"]`) && ev.text) {
          endStream();
          addUser(ev.text, false, null, Date.now());
          drawnSent.add(ev.qid);
          scrollDown();
        } else dequeue(ev.qid);
      }
      break;
    case 'queue_update':
      if (ev.action === 'cancel' && ev.qid) goneQids.add(ev.qid);
      if (isMine(ev)) {
        const m = document.querySelector(`#chat .msg.user.queued[data-qid="${ev.qid}"]`);
        if (m && ev.action === 'cancel') {
          m._atts?.remove();
          m.remove();
          toast('보내기를 취소했습니다');
        } else if (m && ev.action === 'edit') {
          m._raw = ev.text;
          m.querySelector('.msg-text').textContent = splitAttachments(ev.text).text;
        }
      }
      break;
    case 'notice':
      if (isMine(ev)) addMeta(ev.text);
      break;
    case 'delta':
      if (isMine(ev)) appendDelta(ev.text);
      break;
    case 'text':
      if (isMine(ev)) {
        finalizeText(ev.text);
        bumpUnseen();
      }
      break;
    case 'tool_use':
      if (isMine(ev)) {
        endStream();
        addTool(ev.id, ev.name, ev.input);
        scrollDown();
      }
      break;
    case 'tool_result':
      if (isMine(ev)) finishTool(ev.id, ev.isError, ev.text, ev.images || []);
      break;
    case 'permission':
      S.pending.set(ev.requestId, ev);
      renderApprovals();
      if (inChat) {
        renderPendingCards();
        renderBanner();
        updateSend(); // 입력칸 안내: 질문이 떠 있으면 "질문에 글로 답하기"
      } else if (listVisible()) renderLists();
      break;
    case 'permission_resolved':
      S.pending.delete(ev.requestId);
      document.querySelector(`[data-req="${ev.requestId}"]`)?.remove();
      renderApprovals();
      if (inChat) {
        renderBanner();
        updateSend();
      } else if (listVisible()) renderLists();
      break;
    case 'result':
      if (isMine(ev)) {
        endStream();
        if (ev.subtype === 'success') {
          const bits = ['완료'];
          if (ev.durationMs) bits.push(fmt.dur(ev.durationMs));
          if (ev.tokens) bits.push(`토큰 ${fmt.num(ev.tokens.input)} → ${fmt.num(ev.tokens.output)}`);
          if (ev.costUsd != null) bits.push('$' + ev.costUsd.toFixed(ev.costUsd < 1 ? 3 : 2));
          const m = addMeta(bits.join(' · '), 'ok');
          m.prepend(icon('check'));
        } else addMeta(ev.subtype === 'error_during_execution' ? '중단됨' : '종료: ' + ev.subtype, 'err');
        S.chat.turn = null; // 이 턴은 위의 "완료" 가 닫았다 (다음에 보낼 때 ✓ 시간을 또 붙이지 않게)
        syncTotal(S.chat);
        const c = S.chat;
        setTimeout(() => loadTokens(c, true, () => S.chat === c && renderHeader()), 1200); // 기록 파일에 마지막 응답이 써진 뒤
        scrollDown();
      }
      else if (ev.subtype === 'success' && !document.hidden) {
        // 다른 세션이 끝난 것은 짧게 알려 준다. (앱을 닫아 두었으면 푸시 알림이 간다)
        const run = S.runs.get(ev.runId);
        toast('✅ 완료: ' + (run?.prompt || '다른 세션').slice(0, 30));
      }
      break;
    case 'error':
      if (isMine(ev)) addErrorCard(ev.message, ev.code);
      break;
    case 'share':
      onShareEvent(ev);
      break;
    case 'news':
      onNewsEvent(ev);
      break;
    case 'run_ended': {
      S.runs.delete(ev.runId);
      if (isMine(ev)) {
        endStream();
        S.chat.runId = null;
        S.chat.busy = false;
        document.querySelectorAll('#chat .msg.user.queued').forEach(() => dequeue());
        if (ev.sessionId) S.chat.sessionId = ev.sessionId;
        syncTotal(S.chat);
        updateSend();
        renderHeader();
        renderComposer();
        renderBanner();
      }
      loadLive();
      break;
    }
  }
}

// 실행이 끝난 뒤 기록 개수를 맞춰 두어야 PC 쪽 진행을 이어서 따라갈 수 있다.
async function syncTotal(c) {
  if (!c?.sessionId) return;
  try {
    const cached = await getHistory(c.sessionId);
    const since = cached ? cached.total : c.total;
    const d = await api(`/api/claude/sessions/${c.sessionId}/messages?since=${since}`);
    c.total = d.total;
    if (cached || d.start === 0) appendHistory(c.sessionId, d);
    else dropHistory(c.sessionId); // 캐시가 없던 세션: 다음에 열 때 통째로 받는다
  } catch {}
}

// 놓친 이벤트를 이어 줄 수 없을 때(서버 재시작, 아주 오래 비움): 보고 있는 대화를 기록에서 다시 그린다.
export async function resyncChat() {
  const c = S.chat;
  if (!c) return;
  if (c.stream) stopStream(c.stream);
  c.stream = null;
  // 서버가 다시 켜졌으면 이 대화가 붙어 있던 실행은 없어졌다 → "작업 중"·중단 버튼이 남아 있던 것을 푼다.
  // (살아 있는 실행은 연결 인사로 run_started 가 다시 오고 /live 에도 있다)
  await loadLive();
  if (S.chat !== c) return;
  const lostRun = !!c.runId && !S.runs.has(c.runId) && !S.live.some((l) => l.runId === c.runId);
  // 그 실행의 대기열(아직 Claude 에게 안 넘어간 메시지)도 함께 사라졌다 → 입력창으로 되살린다
  const lost = lostRun ? [...document.querySelectorAll('#chat > .msg.user.queued')].map((m) => m._raw).filter(Boolean) : [];
  if (lostRun) {
    c.runId = null;
    c.busy = false;
    if (lost.length) editPrompt(lost.join('\n\n'), false);
    updateSend();
    renderHeader();
    renderComposer();
    renderBanner();
  }
  if (c.sessionId) {
    // 다른 화면에 있으면 지금 다시 그리지 않고, 이 대화로 돌아올 때 새로 그린다
    if (currentView() !== 'claude-chat') c.stale = true;
    else await loadHistory(true);
  }
  if (lostRun && S.chat === c) {
    addMeta(lost.length ? `${M()} 의 서버가 다시 시작돼 실행이 끊겼어요. 보내지 못한 메시지 ${lost.length}개는 입력창에 넣어 뒀어요.` : `${M()} 의 서버가 다시 시작돼 실행이 끊겼어요. 보내면 이어서 해요.`, 'err');
    scrollDown(true);
  }
}

export function onReconnect() {
  // 서버가 재시작됐을 수 있으므로 상태를 다시 받는다. (진행 중 실행과 승인은 연결 직후 서버가 다시 보낸다)
  S.runs.clear();
  S.pending.clear();
  document.querySelectorAll('[data-req]').forEach((n) => n.remove());
  renderApprovals();
}

/* ---------- 초기화 ---------- */

export function initClaude({ defaultCwd }) {
  S.defaultCwd = defaultCwd || '';
  const input = $('#attach-input');
  $('#btn-attach').onclick = () => input.click();
  input.onchange = () => {
    addFiles([...input.files]);
    input.value = '';
  };
  // PC·맥: 파일을 대화 화면에 끌어다 놓거나, 복사한 이미지를 붙여 넣으면 첨부한다.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dragDepth = 0;
  const dropOff = () => ((dragDepth = 0), document.body.classList.remove('drop-ready'));
  document.addEventListener('dragenter', (e) => {
    if (currentView() !== 'claude-chat' || !hasFiles(e)) return;
    dragDepth++;
    document.body.classList.add('drop-ready');
  });
  document.addEventListener('dragleave', () => {
    if (dragDepth && --dragDepth === 0) dropOff();
  });
  document.addEventListener('dragover', (e) => {
    if (currentView() === 'claude-chat' && hasFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (currentView() !== 'claude-chat' || !hasFiles(e)) return;
    e.preventDefault();
    dropOff();
    if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]);
  });
  $('#prompt').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    // 붙여 넣은 스크린샷은 이름이 모두 image.png 라 시각을 붙인다
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    addFiles(files.map((f, i) => (/^image\.\w+$/.test(f.name) ? new File([f], `paste-${stamp}${i ? '-' + i : ''}.${f.name.split('.').pop()}`, { type: f.type }) : f)));
  });
  $('#session-search').oninput = (e) => onSearch(e.target.value);
  document.addEventListener('keydown', onRenameKey); // F2 = 세션 이름 바로 바꾸기 (넓은 화면)
  $('#btn-model').onclick = chooseModel;
  $('#btn-snippets').onclick = openSnippets;
  $('#btn-slash').onclick = openCommands;
  initLongPress();
  loadModels().then(() => renderComposer());
  loadPrefs();
  $('#recent-more').onclick = () => loadRecent(true);
  pullToRefresh($('.view[data-view="claude-list"] .scroll'), () => Promise.all([loadLive(), loadRecent().then(loadPrefs)]));
  $('#btn-new-session').onclick = () => openChat({});
  $('#btn-send').onclick = send;
  $('#btn-emo').onclick = toggleEmoPanel;
  initToBottom();
  initToolCollapse(); // 펼친 도구 칸·묶음은 다른 곳을 누르면 접는다 (chat-extras.js)
  $('#prompt').addEventListener('focus', closeEmoPanel); // 글을 쓰려고 하면 판을 닫는다
  $('#btn-stop').onclick = stop;
  const prompt = $('#prompt');
  prompt.oninput = () => {
    autoGrow(prompt);
    updateSend();
    slashPopup();
    saveDraftSoon(); // 쓰다 만 글은 세션마다 남긴다
  };
  // 앱을 내리거나 닫기 직전에도 쓰던 글을 남긴다 (iOS 는 내린 앱을 그대로 끝내기도 한다)
  document.addEventListener('visibilitychange', () => document.hidden && draftTimer && saveDraft());
  window.addEventListener('pagehide', () => draftTimer && saveDraft());
  // 실제 키보드(맥·PC)에서는 Enter 로 보내고 Shift+Enter 로 줄을 바꾼다. 폰 화면 키보드의 Enter 는 줄바꿈 그대로.
  // 한글 조합 중 Enter(isComposing, Safari 는 keyCode 229)는 글자 확정이므로 보내지 않는다.
  prompt.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    // 빈 입력창에서 ↑ = 마지막으로 보낸 메시지를 불러와 고쳐 쓰기 (터미널의 Claude Code 처럼). 입력창 안에서만.
    if (e.key === 'ArrowUp' && !prompt.value && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const last = myPrompts().at(-1);
      if (last) {
        e.preventDefault();
        editPrompt(last._raw);
      }
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!$('#btn-send').disabled) send();
  });
  $('#btn-cwd').onclick = async () => {
    await chooseFolder();
    if (!S.chat.sessionId && !S.chat.runId) renderNewSession();
  };
  // 이 화면이 보일 때만 열린 세션 목록을 갱신한다.
  setInterval(() => {
    if (!document.hidden && (listVisible() || currentView() === 'claude-chat')) loadLive();
  }, 5000);
}

/* ---------- 슬래시 명령 ---------- */

// 자주 쓰는 것을 위에 둔다. 나머지는 Claude Code 가 알려 주는 전체 목록(스킬 포함).
const COMMON_CMDS = ['compact', 'context', 'usage', 'clear', 'recap', 'code-review', 'simplify', 'security-review', 'init', 'model', 'effort', 'rename'];
let commands = null;
async function loadCommands() {
  if (commands) return commands;
  try {
    commands = (await api('/api/claude/commands')).commands.filter((c) => !c.name.startsWith('__') && !/^\(removed\)|^Renamed/.test(c.desc));
  } catch (e) {
    toastError(e);
    commands = [];
  }
  return commands;
}

// 앞글자가 맞는 것 → 자주 쓰는 것 → 나머지 순
function cmdScore(c, q) {
  const i = COMMON_CMDS.indexOf(c.name);
  return (c.name.toLowerCase().startsWith(q) ? 0 : 1000) + (i >= 0 ? i : 100);
}

function useCommand(c) {
  const p = $('#prompt');
  p.value = '/' + c.name + (c.hint ? ' ' : '');
  autoGrow(p);
  updateSend();
  $('#slash-pop').classList.add('hidden');
  p.focus();
  if (c.hint) toast(`/${c.name} ${c.hint}`);
}

function cmdRow(c, onPick) {
  const b = el('button', 'cmd-row');
  const top = el('span', 'cmd-name', '/' + c.name);
  if (c.hint) top.appendChild(el('span', 'cmd-hint', ' ' + c.hint.slice(0, 40)));
  b.append(top, el('span', 'cmd-desc', c.desc));
  b.onclick = () => onPick(c);
  return b;
}

// 입력창이 "/" 로 시작하면 위에 후보를 띄운다.
async function slashPopup() {
  const pop = $('#slash-pop');
  const v = $('#prompt').value;
  const m = v.match(/^\/([\w:-]*)$/);
  if (!m) return pop.classList.add('hidden');
  const list = await loadCommands();
  const q = m[1].toLowerCase();
  const hits = list
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => cmdScore(a, q) - cmdScore(b, q))
    .slice(0, 8);
  pop.replaceChildren(...hits.map((c) => cmdRow(c, useCommand)));
  pop.classList.toggle('hidden', !hits.length);
}

async function openCommands() {
  const list = await loadCommands();
  const body = el('div', 'cmd-sheet');
  const search = el('input', 'input');
  search.placeholder = '명령 검색';
  const box = el('div', 'cmd-list');
  const draw = () => {
    const q = search.value.trim().toLowerCase().replace(/^\//, '');
    box.replaceChildren();
    const pick = (c) => {
      closeSheet();
      useCommand(c);
    };
    const common = q ? [] : COMMON_CMDS.map((n) => list.find((c) => c.name === n)).filter(Boolean);
    if (common.length) {
      box.appendChild(el('div', 'label', '자주 쓰는 명령'));
      common.forEach((c) => box.appendChild(cmdRow(c, pick)));
      box.appendChild(el('div', 'label', '전체'));
    }
    list.filter((c) => !q || c.name.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q)).forEach((c) => box.appendChild(cmdRow(c, pick)));
  };
  search.oninput = draw;
  draw();
  body.append(search, box);
  sheet({ title: '슬래시 명령', message: '누르면 입력창에 넣습니다. 보내면 지금 세션에서 실행됩니다', body });
}

/* ---------- 길게 눌러 복사 ---------- */

// 말풍선·도구 칸을 꾹 누르면 원문을 복사한다. iOS 는 손을 뗄 때(사용자 동작) 복사해야 허용되므로 pointerup 에서 복사한다.
function initLongPress() {
  const chat = $('#chat');
  let timer = null;
  let target = null;
  let fired = false;
  let sx = 0;
  let sy = 0;
  const reset = () => {
    clearTimeout(timer);
    target?.classList.remove('pressing');
    target = null;
  };
  chat.addEventListener('pointerdown', (e) => {
    // iOS 는 길게 누른 뒤 click 을 안 보낼 때가 있다 → 남은 fired 가 다음 탭의 click 을 삼켰다. 새 누름마다 푼다.
    fired = false;
    const t = e.target.closest('.msg.user, .msg.assistant, .tool');
    if (!t || e.target.closest('a, img, video, button.tool-head ~ *, .codeblock-head button, .msg-acts')) return; // 그림은 iOS 기본 메뉴(사진 앱에 저장)에 맡긴다
    reset();
    target = t;
    fired = false;
    sx = e.clientX;
    sy = e.clientY;
    timer = setTimeout(() => {
      fired = true;
      target?.classList.add('pressing');
    }, 450);
  });
  chat.addEventListener('pointermove', (e) => {
    if (target && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) reset();
  });
  chat.addEventListener('pointercancel', reset);
  chat.addEventListener('pointerup', () => {
    const t = target;
    if (!t) return;
    if (fired) {
      if (t.classList.contains('queued') && t.dataset.qid) queueMenu(t);
      // 터치: 내 메시지는 복사 · 고쳐 쓰기 · 다시 보내기 메뉴 (마우스는 말풍선 옆 버튼이 있다)
      else if (!HAS_MOUSE && t.classList.contains('user') && t._raw) userMenu(t);
      else copyText(t._raw || t.textContent);
    }
    reset();
  });
  // 길게 누른 뒤의 click(도구 칸 펼치기 등)과 iOS 기본 메뉴는 막는다.
  chat.addEventListener('click', (e) => {
    if (fired) {
      e.stopPropagation();
      e.preventDefault();
      fired = false;
      return;
    }
    const q = e.target.closest('.msg.user.queued');
    if (q?.dataset.qid) queueMenu(q);
  }, true);
  chat.addEventListener('contextmenu', (e) => !HAS_MOUSE && e.target.closest('.msg, .tool') && e.preventDefault()); // 마우스 오른쪽 메뉴(고른 글 복사)는 그대로
}

// 알림을 눌러 들어왔을 때: 세션 정보(작업 폴더)를 받아서 연다.
export async function openSession(sessionId) {
  try {
    const info = await api(`/api/claude/sessions/${sessionId}/info`);
    openChat({ sessionId, cwd: info.cwd, title: titleOf(info) });
  } catch (e) {
    // 막 시작한 세션은 기록 파일이 아직 없어 정보가 404 다 → 열린 세션 목록의 것으로 연다
    if (!S.live.some((l) => l.sessionId === sessionId)) await loadLive();
    const l = S.live.find((x) => x.sessionId === sessionId);
    if (l) openChat({ sessionId, cwd: l.cwd, title: l.title, runId: l.runId });
    else toastError(e);
  }
}

// 파일 탭에서 "이 폴더에서 Claude" 를 눌렀을 때
export function newSessionIn(cwd) {
  openChat({ cwd });
}
