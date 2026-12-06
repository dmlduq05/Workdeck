// 이번 세션 변경 (Claude 대화 › 세션 메뉴 › 이번 세션 변경): 이 세션이 Edit·Write 로 고친 파일(서브에이전트 포함)과
// 파일별 diff — 세션 전 원본 대비(서버 changes.ts). diff 모양은 workdeck Git 화면(git.js diffBody)을 이 파일로 옮겨 쓴다.
// 화면을 옮기지 않고 대화 위에 큰 팝업으로 연다(사용자 요청 2026-11-16): 넓은 화면은 왼쪽 파일 목록 + 오른쪽 diff,
// 폰은 꽉 찬 팝업에서 목록 → 누르면 diff(‹ 로 목록). ✕ · Esc · 바깥 누르기로 닫는다. (workdeck 에서 가져옴)
import { icon, iconButton, api, fmt, copyText } from './core.js';
import { isDesk } from './nav.js';

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const syncBack = () => {};

// h('div.a.b', { attr }, ...자식) — 작은 요소 만들기 (서버 글은 글자로만 넣는다)
function h(sel, attrs, ...kids) {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    kids.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

/* ---------- diff 모양 (workdeck git.js 의 stMark · statMini · diffBody) ---------- */
const ST = { A: ['추가', 'add'], M: ['수정', 'mod'], D: ['삭제', 'del'] };
function stMark(st) {
  const [label, cls] = ST[st] ?? [st, 'mod'];
  return h('span.gst.s-' + cls, { title: label }, st === '?' ? '+' : st);
}

function statMini(f) {
  if (f.bin) return h('span.gsm', h('span.gsm-bin', 'BIN'));
  if (f.add == null) return null;
  const tot = f.add + f.del;
  const a = tot ? Math.round((f.add / tot) * 5) : 0;
  return h(
    'span.gsm',
    f.add ? h('b.n-add', '+' + fmt.num(f.add)) : null,
    f.del ? h('b.n-del', '−' + fmt.num(f.del)) : null,
    h('span.gsm-bar', ...Array.from({ length: 5 }, (_, i) => h('i' + (!tot ? '' : i < a ? '.a' : '.d')))),
  );
}

function headerNote(header) {
  const om = header.find((x) => x.startsWith('old mode '));
  const nm = header.find((x) => x.startsWith('new mode '));
  if (om && nm) return `권한만 바뀌었어요 (${om.slice(9)} → ${nm.slice(9)})`;
  if (header.some((x) => x === 'similarity index 100%')) return '이름만 바뀌었어요 (내용 같음)';
  if (header.some((x) => x.startsWith('new file mode'))) return '빈 파일이 추가됐어요';
  if (header.some((x) => x.startsWith('deleted file mode'))) return '빈 파일이 지워졌어요';
  return '';
}

function diffNote(ic, text, sub) {
  return h('div.gdiff-note', h('span.row-icon', icon(ic)), h('div', h('b', text), sub ? h('small', sub) : null));
}

// Claude '이번 세션 변경'(changes.js)도 같은 모양으로 쓴다
function diffBody(d) {
  if (!d) return h('div.gdiff-load', h('span.spinner'), '불러오는 중');
  if (d.error) return diffNote('alert', '보여 줄 수 없어요', d.error);
  if (d.lfs) {
    const sz = (n) => (n == null ? '없음' : fmt.bytes(n));
    const change = d.lfs.old != null && d.lfs.new != null ? `${sz(d.lfs.old)} → ${sz(d.lfs.new)}` : d.lfs.old != null ? `${sz(d.lfs.old)} (지움)` : sz(d.lfs.new);
    return diffNote('cube', d.note || 'LFS 파일 (바이너리)', `크기 ${change}`);
  }
  if (d.dir) return h('div.gdiff-dir', diffNote('folder', '새 폴더', `안에 ${d.size}개`), h('div.gdiff-ents', ...d.entries.map((e) => h('span', e))));
  if (d.tooBig) return diffNote('file', '파일이 커서 내용은 생략했어요', fmt.bytes(d.size));
  if (d.binary) return diffNote('image', '바이너리 파일이라 내용은 못 보여 줘요', d.note || (d.size ? fmt.bytes(d.size) : ''));
  if (!d.hunks.length) return diffNote('check', headerNote(d.header) || '내용 변화가 없어요');
  return diffLines(d);
}

// 짝지은 -/+ 줄의 앞뒤 같은 부분을 빼고 가운데만 진하게 (단어 단위 비슷하게)
function pairMarks(lines) {
  const marks = new Map();
  for (let i = 0; i < lines.length; ) {
    if (lines[i][0] !== '-') {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j][0] === '-') j++;
    let k = j;
    while (k < lines.length && lines[k][0] === '+') k++;
    for (let m = 0; m < Math.min(j - i, k - j); m++) {
      const a = lines[i + m].slice(1);
      const b = lines[j + m].slice(1);
      if (a.length > 600 || b.length > 600) continue;
      let p = 0;
      while (p < a.length && p < b.length && a[p] === b[p]) p++;
      let s = 0;
      while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
      if (p + s < 3 || (a.length - p - s > a.length * 0.8 && b.length - p - s > b.length * 0.8)) continue;
      marks.set(i + m, [p, a.length - s]);
      marks.set(j + m, [p, b.length - s]);
    }
    i = Math.max(k, i + 1);
  }
  return marks;
}

function diffLines(d) {
  const box = h('div.gdiff' + (isDesk() ? '' : '.wrap'));
  const inner = h('div.gdiff-in');
  let maxN = 1;
  for (const hk of d.hunks) maxN = Math.max(maxN, hk.os + hk.l.length, hk.ns + hk.l.length);
  inner.style.setProperty('--dnw', String(maxN).length + 1.6 + 'ch');
  const frag = document.createDocumentFragment();
  for (const hk of d.hunks) {
    if (!d.untracked && !(hk.os === 0 && hk.ns === 1 && d.header?.[0] === 'new file')) frag.append(h('div.cdh', h('span.cdh-n', `@@ −${hk.os} +${hk.ns} @@`), hk.ctx ? h('span.cdh-ctx', hk.ctx) : null));
    const marks = pairMarks(hk.l);
    let o = hk.os;
    let n = hk.ns;
    hk.l.forEach((s, i) => {
      const c = s[0];
      if (c === '\\') return frag.append(h('div.cdl.nonl', h('span.cdn.o'), h('span.cdn.n'), h('span.cdt', '파일 끝에 줄바꿈 없음')));
      const t = s.slice(1);
      const mk = marks.get(i);
      const text = mk ? [t.slice(0, mk[0]), h('mark', t.slice(mk[0], mk[1])), t.slice(mk[1])] : t;
      frag.append(h('div.cdl' + (c === '+' ? '.add' : c === '-' ? '.del' : ''), h('span.cdn.o', c === '+' ? '' : String(o)), h('span.cdn.n', c === '-' ? '' : String(n)), h('span.cdt', text)));
      if (c !== '+') o++;
      if (c !== '-') n++;
    });
  }
  inner.append(frag);
  box.append(inner);
  if (d.truncated) box.append(h('div.gdiff-cut', icon('alert'), '너무 길어서 앞부분만 보여요'));
  return box;
}


const C = { sid: null, title: '', data: null, err: null, loading: false, file: null, diff: null, dseq: 0, lseq: 0, showDiff: false };
let M = null; // 떠 있는 팝업 { back, panel, opener }

export function openChanges(sessionId, title) {
  if (sessionId !== C.sid) {
    C.sid = sessionId;
    C.data = null;
    C.file = null;
    C.diff = null;
  }
  C.title = title || '';
  C.showDiff = false;
  open();
  load();
}

// 세션 메뉴의 줄에 "파일 3개 · +40 −2" 를 채우려고 (첫 번째는 큰 세션이면 몇 초 — 서버가 기억해 두어 다음엔 바로)
export async function changesSummary(sessionId) {
  const d = await api(`/api/claude/sessions/${sessionId}/changes`, { timeout: 60_000 });
  if (C.sid === sessionId) C.data = d;
  return d;
}

const isOpen = () => !!M;
const inDiff = () => !!M && !isDesk() && C.showDiff;

function open() {
  if (M) return draw();
  const back = h('div.chg-pop-back');
  const panel = h('div.chg-pop', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '이번 세션 변경', tabindex: '-1' });
  back.appendChild(panel);
  // 바깥(어두운 곳)을 누르면 닫기 — 안에서 시작해 밖에서 끝난 끌기(글 고르기)는 빼고
  back.addEventListener('pointerdown', (e) => (back._down = e.target === back));
  back.addEventListener('click', (e) => e.target === back && back._down && close());
  M = { back, panel, opener: document.activeElement };
  document.body.appendChild(back);
  document.addEventListener('keydown', onKey, true);
  draw();
  if (reducedMotion()) back.classList.add('in');
  else requestAnimationFrame(() => back.classList.add('in'));
  panel.focus({ preventScroll: true });
  syncBack();
}

export function close() {
  if (!M) return;
  const { back, opener } = M;
  M = null;
  document.removeEventListener('keydown', onKey, true);
  back.classList.remove('in');
  setTimeout(() => back.remove(), reducedMotion() ? 0 : 220);
  if (opener?.isConnected && isDesk()) opener.focus?.({ preventScroll: true });
  syncBack();
}

function onKey(e) {
  if (e.key !== 'Escape' || e.isComposing) return;
  const pal = document.getElementById('palette');
  if (pal && !pal.classList.contains('hidden')) return; // 위에 뜬 검색 팔레트 몫 (있으면)
  e.stopPropagation();
  e.preventDefault();
  if (inDiff()) backToList();
  else close();
}

function backToList() {
  C.showDiff = false;
  draw();
  syncBack();
}


const isAbs = (p) => /^[A-Za-z]:\//.test(p) || p.startsWith('/');
function splitPath(p) {
  const i = p.lastIndexOf('/');
  return { dir: i >= 0 ? p.slice(0, i + 1) : '', name: i >= 0 ? p.slice(i + 1) : p };
}

async function load(force = false) {
  const sid = C.sid;
  const seq = ++C.lseq;
  C.loading = true;
  C.err = null;
  if (force) C.data = null;
  draw();
  try {
    const d = await api(`/api/claude/sessions/${sid}/changes`, { timeout: 60_000 });
    if (seq !== C.lseq) return;
    C.data = d;
    // 넓은 화면은 첫 파일(또는 보던 파일)을 바로 연다
    const keep = C.file && d.files.find((f) => f.path === C.file.path);
    if (isDesk() && d.files.length) openFile(keep || d.files.find((f) => !isAbs(f.rel)) || d.files[0]);
  } catch (e) {
    if (seq !== C.lseq) return;
    C.err = e.message;
  } finally {
    if (seq === C.lseq) C.loading = false;
  }
  draw();
}

async function openFile(f) {
  C.file = f;
  C.diff = null;
  const seq = ++C.dseq;
  if (!isDesk() && !C.showDiff) {
    C.showDiff = true;
    syncBack();
  }
  draw();
  try {
    const d = await api(`/api/claude/sessions/${C.sid}/changes/diff?path=${encodeURIComponent(f.path)}`, { timeout: 60_000 });
    if (seq !== C.dseq) return;
    C.diff = d;
  } catch (e) {
    if (seq !== C.dseq) return;
    C.diff = { error: e.message };
  }
  draw();
}

function fileRow(f) {
  const { dir, name } = splitPath(f.rel);
  const b = h(
    'button.gfr' + (isDesk() && C.file?.path === f.path ? '.on' : ''),
    { title: f.path, onclick: () => openFile(f), 'data-track': 'chg-file' },
    stMark(f.st),
    h('span.gfn', h('span.gfn-name', name), dir ? h('span.gfn-dir', '‎' + dir + '‎') : null),
    f.exact ? null : h('span.tag', { title: '그 뒤 다른 곳에서도 고쳐 하나로 합치지 못했어요 — 고친 차례대로 보여요' }, '차례대로'),
    f.agent ? h('span.tag', '서브에이전트') : null,
    statMini(f),
    isDesk() ? null : icon('chevron', 'chev'),
  );
  return b;
}

function listPane() {
  const d = C.data;
  if (!d) {
    if (C.err) return h('div.chg-list', h('div.chg-msg', icon('alert'), h('b', '불러오지 못했어요'), h('small', C.err), h('button.btn.sm', { onclick: () => load(true) }, '다시')));
    return h('div.chg-list', h('div.chg-msg', h('span.spinner'), h('span', '이 세션 기록에서 고친 파일을 찾는 중…'), h('small', '긴 세션은 처음에 몇 초 걸려요')));
  }
  const here = d.files.filter((f) => !isAbs(f.rel));
  const away = d.files.filter((f) => isAbs(f.rel));
  const group = (title, files) => (files.length ? [h('div.chg-gh', h('span', title), h('span.chg-gn', String(files.length))), h('div.chg-files', ...files.map(fileRow))] : []);
  const foot = h(
    'p.chg-foot',
    'Edit·Write 로 고친 것만 보여요 — Bash·스크립트로 바꾼 파일은 빠져요.',
    d.hidden ? ` 고쳤다가 되돌린 파일·임시 파일 ${d.hidden}개는 뺐어요.` : '',
  );
  if (!d.files.length) return h('div.chg-list', h('div.chg-msg', icon('check'), h('b', '이 세션에서 고친 파일이 없어요')), foot);
  return h('div.chg-list', ...group(d.cwd ? `이 폴더 · ${d.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop()}` : '이 폴더', here), ...group('다른 곳', away), foot);
}

const counts = (d) => (d && !d.error && (d.add || d.del) ? h('span.gsm', d.add ? h('b.n-add', '+' + fmt.num(d.add)) : null, d.del ? h('b.n-del', '−' + fmt.num(d.del)) : null) : null);

function diffHead(f, d) {
  const { dir, name } = splitPath(f.rel);
  return h(
    'div.gdh',
    stMark(f.st),
    h('div.gdh-path', { title: f.path }, h('b', name), dir ? h('span', '‎' + dir + '‎') : null),
    counts(d),
    h('div.gdh-tools', iconButton('copy', '경로 복사', () => copyText(f.path, '경로를 복사했어요'), 'icon-btn sm')),
  );
}

function diffPane() {
  const f = C.file;
  if (!f) return h('div.chg-diff', h('div.chg-msg', icon('file'), h('span', '파일을 고르면 이 세션에서 바뀐 부분을 보여 줘요')));
  const d = C.diff;
  const note = d?.note ? h('div.chg-note', icon('alert'), h('span', d.note)) : null;
  return h('div.chg-diff', isDesk() ? diffHead(f, d) : h('div.gdm-strip', stMark(f.st), h('span.gdm-old', f.rel), h('span.gb-sp'), counts(d)), note, diffBody(d));
}

function head() {
  const d = C.data;
  if (inDiff() && C.file) {
    const { name } = splitPath(C.file.rel);
    return h('div.chg-pop-head',
      iconButton('back', '목록으로', backToList),
      h('div.chg-pop-titles', h('div.chg-pop-title', name), h('div.chg-pop-sub', '이번 세션 변경')),
      iconButton('copy', '경로 복사', () => copyText(C.file.path, '경로를 복사했어요')),
      iconButton('x', '닫기', close),
    );
  }
  const sub = [C.title, d ? `파일 ${d.files.length}개` : '', d && (d.add || d.del) ? `+${fmt.num(d.add)} −${fmt.num(d.del)}` : ''].filter(Boolean).join(' · ');
  return h('div.chg-pop-head',
    h('div.chg-pop-titles', h('div.chg-pop-title', '이번 세션 변경'), sub ? h('div.chg-pop-sub', sub) : null),
    iconButton('refresh', '새로 고침', () => load(true)),
    iconButton('x', '닫기', close),
  );
}

function draw() {
  if (!M) return;
  const desk = isDesk();
  M.panel.classList.toggle('desk2', desk);
  const body = h('div.chg-pop-body' + (desk ? '.desk2' : ''), ...(desk ? [listPane(), diffPane()] : [inDiff() ? diffPane() : listPane()]));
  M.panel.replaceChildren(head(), body);
}

// 넓은 화면 ↔ 폰 폭이 바뀌면 다시 그린다 (목록+diff / 목록만)
window.addEventListener('layout-change', () => {
  if (!M) return;
  if (isDesk()) C.showDiff = false;
  draw();
});
