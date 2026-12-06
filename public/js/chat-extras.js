// Claude 대화 화면 다듬기 (workdeck 에서 옮겨 옴) — claude.js 가 쓰는 작은 도구들:
// 날짜·시각 표시 · 세션마다 쓰다 만 글 · 이어진 도구 묶기 · 펼친 도구 칸 접기 · 이 세션의 토큰
import { $, el, icon, api, store, fmt, sheet } from './core.js';

/* ---------- 날짜 · 시각 ---------- */

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
// 카톡처럼 "오후 3:07"
export const ampm = (t) => {
  const d = new Date(t);
  const h = d.getHours();
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${pad(d.getMinutes())}`;
};
const WD = '일월화수목금토';
// 날짜 구분선: 오늘 · 어제 · 11월 10일 월요일 (해가 다르면 앞에 연도)
export function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (ymd(d) === ymd(now)) return '오늘';
  if (ymd(d) === ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return '어제';
  return (d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '년 ' : '') + `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일`;
}

/* ---------- 쓰다 만 글 (세션마다) ---------- */
// 다른 세션을 보러 가도, 앱을 내렸다 와도 입력창의 글이 남는다. 이 기기(localStorage)에만, 최근 30개. 보내면 지운다.
// 키: 세션 ID · 세션 ID 가 아직 없는 실행은 'run:<runId>' · 새 세션 화면은 'new'
const DRAFT_MAX = 30;
const DRAFT_STORE = 'claudeDrafts';
const drafts = store.get(DRAFT_STORE, {}) || {};
export const draftKey = (c) => (c ? c.sessionId || (c.runId ? 'run:' + c.runId : 'new') : '');
export const draftOf = (key) => (key && drafts[key]?.t) || '';
export function writeDraft(key, text) {
  if (!key) return;
  if (String(text || '').trim()) drafts[key] = { t: text, at: Date.now() };
  else if (drafts[key]) delete drafts[key];
  else return;
  for (const k of Object.keys(drafts).sort((a, b) => drafts[b].at - drafts[a].at).slice(DRAFT_MAX)) delete drafts[k];
  store.set(DRAFT_STORE, drafts);
}
// 새 세션이 세션 ID 를 받으면 그 이름으로 옮긴다
export function rekeyDraft(from, to) {
  if (!from || !to || from === to || !drafts[from]) return;
  drafts[to] = drafts[from];
  delete drafts[from];
  store.set(DRAFT_STORE, drafts);
}

/* ---------- 이어지는 도구 묶기 ---------- */
// 도구 호출이 두 개 이상 이어지면 한 줄("도구 6개 · Read 3 · Grep 2 · Bash")로 접는다. 긴 작업 기록이 도구 칸으로 뒤덮이지 않게.
// 진행 중에는 지금 도는 도구가 그 줄에 보인다. 누르면 펼쳐서 하나씩 (각 도구 칸은 전처럼 다시 펼쳐 입출력).
// host: 그리는 곳(#chat 또는 이전 메시지를 끼울 DocumentFragment), place: 묶을 앞 칸이 없을 때 놓는 함수
export function placeTool(t, host, place, strip) {
  const tail = host.id === 'chat' ? host.querySelector(':scope > .perm[data-req], :scope > .msg.user.queued, :scope > .queued-atts') : null;
  const prev = tail ? tail.previousElementSibling : host.lastElementChild;
  if (prev?.classList.contains('tool-group')) {
    prev.querySelector('.tg-body').appendChild(t);
    updateGroup(prev, strip);
    return;
  }
  if (prev?.classList.contains('tool')) {
    const g = toolGroup();
    prev.replaceWith(g);
    g.querySelector('.tg-body').append(prev, t);
    if (prev.classList.contains('open')) g.classList.add('open');
    updateGroup(g, strip);
    return;
  }
  place(t);
}

function toolGroup() {
  const g = el('div', 'tool-group');
  const head = el('button', 'tg-head');
  head.append(el('span', 'tg-icons'), el('span', 'tg-title'), el('span', 'tg-arg'), el('span', 'tg-state'), icon('chevron', 'tg-chev'));
  head.onclick = () => {
    g.classList.toggle('open');
    head.setAttribute('aria-expanded', String(g.classList.contains('open')));
  };
  head.setAttribute('aria-expanded', 'false');
  g.append(head, el('div', 'tg-media'), el('div', 'tg-body'));
  return g;
}

// 묶음 머리 줄: 도는 중이면 그 도구·인자·"n개째", 끝나면 "도구 n개 · Read 3 · Bash 2", 오류 수. 접힌 동안 묶음 안 그림은 한 줄로.
export function updateGroup(g, strip) {
  const tools = [...g.querySelectorAll(':scope > .tg-body > .tool')];
  const running = tools.filter((t) => !t.classList.contains('done') && !t.classList.contains('error'));
  const errors = tools.filter((t) => t.classList.contains('error')).length;
  const counts = new Map();
  for (const t of tools) counts.set(t.dataset.name, (counts.get(t.dataset.name) || 0) + 1);
  const head = g.querySelector('.tg-head');
  const now = running.at(-1);
  const ic = now ? now.dataset.icon : 'list';
  const ics = head.querySelector('.tg-icons');
  if (ics.dataset.icon !== ic) {
    ics.dataset.icon = ic;
    ics.replaceChildren(icon(ic));
  }
  head.querySelector('.tg-title').textContent = now ? now.dataset.name : `도구 ${tools.length}개`;
  head.querySelector('.tg-arg').textContent = now
    ? `${now._arg || ''}${tools.length > 1 ? ` · ${tools.indexOf(now) + 1}개째` : ''}`
    : [...counts].map(([n, k]) => (k > 1 ? `${n} ${k}` : n)).join(' · ');
  const st = head.querySelector('.tg-state');
  if (now) st.replaceChildren(el('span', 'spinner'));
  else if (errors) st.replaceChildren(icon('x'), el('span', null, String(errors)));
  else st.replaceChildren(icon('check'));
  g.classList.toggle('running', !!now);
  g.classList.toggle('has-error', !now && errors > 0);
  const urls = tools.flatMap((t) => t._images || []);
  const media = g.querySelector('.tg-media');
  if (strip && media.dataset.n !== String(urls.length)) {
    media.dataset.n = String(urls.length);
    media.replaceChildren(...(urls.length ? [strip(urls)] : []));
  }
}

// 펼친 도구 칸·묶음은 다른 곳을 누르면 접는다 (workdeck 사용자 요청 "접힌 거 열어서 보다가 다른 부분 클릭하면 닫히도록").
// - 펼친 칸 안(입출력 글·그림)이나 같은 묶음 안의 다른 도구를 누르면 그대로 — 다른 도구를 펼치면 앞에 펼친 것만 접힌다
// - 스크롤(끌기)은 click 이 안 나서 그대로, 끌어서 글을 골랐으면 그대로
// - 위에 뜬 시트·사진 보기·재생기·알림을 누를 때는 그대로
// - click 으로 (누른 칸의 펼치기가 먼저 돈 뒤 다른 것을 접는다). document 가 아니라 #app 에 단다:
//   iOS Safari 는 그냥 글·빈 곳을 누르면 document 까지 click 을 안 보낸다(조상 요소에 듣는 이가 있어야 보냄)
function closeTool(o) {
  o.classList.remove('open');
  if (o.classList.contains('tool-group')) {
    o.querySelector(':scope > .tg-head')?.setAttribute('aria-expanded', 'false');
    o.querySelectorAll('.tool.open').forEach((t) => t.classList.remove('open'));
  }
}
export function initToolCollapse() {
  const root = $('#app') || document.body;
  root.addEventListener('click', (e) => {
    const open = document.querySelectorAll('#chat .tool.open, #chat .tool-group.open');
    if (!open.length) return;
    const t = e.target;
    if (!(t instanceof Element) || !t.isConnected) return;
    if (t.closest('.sheet, .sheet-backdrop, #viewer, .viewer, #player, .player, #toast')) return;
    if (String(getSelection() || '').trim() && !t.closest('button')) return;
    for (const o of open) if (!o.contains(t)) closeTool(o);
  });
}

/* ---------- 이 세션의 토큰 (대화 머리 [토큰 113.7M]) ---------- */
// 서브에이전트 포함. 머리를 그릴 때마다 묻지 않고 15초에 한 번까지 — 턴이 끝나면 바로 다시(force)
export const tokTotal = (t) => t.input + t.cacheWrite + t.cacheRead + t.output;
export function loadTokens(c, force, onChange) {
  if (!c?.sessionId || c.tokBusy) return;
  if (!force && c.tokFor === c.sessionId && Date.now() - (c.tokAt || 0) < 15_000) return;
  c.tokBusy = true;
  c.tokAt = Date.now();
  const id = c.sessionId;
  api(`/api/claude/sessions/${id}/tokens`)
    .then((t) => {
      const was = c.tok && c.tokFor === id ? tokTotal(c.tok) : -1;
      c.tok = t;
      c.tokFor = id;
      if (was !== tokTotal(t)) onChange?.();
    })
    .catch(() => {})
    .finally(() => (c.tokBusy = false));
}
export function tokenChip(c) {
  const t = c?.tok && c.tokFor === c.sessionId ? c.tok : null;
  if (!t || !tokTotal(t)) return null;
  const b = el('button', 'nav-tok', `토큰 ${fmt.num(tokTotal(t))}`);
  b.type = 'button';
  b.title = '이 세션이 쓴 토큰 자세히';
  b.onclick = (e) => {
    e.stopPropagation();
    tokenSheet(c);
  };
  return b;
}
function tokenSheet(c) {
  const t = c.tok;
  if (!t) return;
  const g = el('div', 'group tok-list');
  const line = (label, value, sub) => {
    const r = el('div', 'row');
    const m = el('span', 'row-main');
    m.appendChild(el('span', 'row-title', label));
    if (sub) m.appendChild(el('span', 'row-sub', sub));
    r.append(m, el('span', 'row-end tok-val', value));
    return r;
  };
  g.append(
    line('전체', fmt.num(tokTotal(t)), `응답 ${t.messages.toLocaleString()}번`),
    line('출력', fmt.num(t.output), 'Claude 가 쓴 글·도구 호출·생각'),
    line('입력', fmt.num(t.input + t.cacheWrite), `새로 읽음 ${fmt.num(t.input)} · 캐시에 씀 ${fmt.num(t.cacheWrite)}`),
    line('캐시 읽기', fmt.num(t.cacheRead), '앞선 대화를 다시 읽은 몫 (훨씬 싸게 계산돼요)'),
  );
  if (t.context) g.appendChild(line('지금 대화 길이', fmt.num(t.context), '다음 요청이 읽을 양 · /compact 로 줄여요'));
  if (t.subagents) g.appendChild(line('서브에이전트', fmt.num(tokTotal(t.sub)), `${t.subagents}개 · 전체에 포함`));
  const body = el('div', 'menu-sheet');
  body.append(g, el('p', 'footnote', '이 PC 의 대화 기록 기준이에요.'));
  sheet({ title: '이 세션의 토큰', message: c.title || '', body });
}
