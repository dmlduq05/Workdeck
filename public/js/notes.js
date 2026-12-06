// 노트 탭: 카드 그리드(고정 먼저, 검색) + 편집 화면(note-edit: 제목 · 마크다운 본문, 보기/편집, 0.8초 뒤 자동 저장).
import { $, el, icon, iconButton, toast, toastError, fmt, sheet, confirmSheet } from './core.js';
import { registerView, setHeader, push, back, currentView } from './nav.js';
import { skeletonTiles, pullToRefresh } from './fx.js';
import { renderMarkdown } from './markdown.js';
import { P, loadPlanner, savePlan, removePlan, onPlanner, colorSwatches } from './planner.js';

const N = { q: '', cur: null, dirty: false, timer: 0, saving: null, mode: 'edit' };

// 미리보기용: 마크다운 기호를 걷어 낸 한두 줄
export function notePreview(body, max = 160) {
  return String(body || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export const noteTitle = (n) => n.title || notePreview(n.body, 40) || '제목 없음';

export function sortNotes(list) {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}

export function noteCard(n) {
  const c = el('button', 'note-card c-' + (n.color || 'none') + (n.pinned ? ' pinned' : ''));
  const top = el('span', 'note-card-top');
  top.appendChild(el('span', 'note-card-title', noteTitle(n)));
  if (n.pinned) top.appendChild(icon('pin', 'note-pin'));
  c.appendChild(top);
  const pv = n.title ? notePreview(n.body) : notePreview(n.body).slice(40);
  if (pv) c.appendChild(el('span', 'note-card-body', pv));
  c.appendChild(el('span', 'note-card-time', fmt.rel(n.updatedAt)));
  c.onclick = () => push('note-edit', { id: n.id });
  return c;
}

/* ---------- 목록 ---------- */

function renderList() {
  const box = $('#notes');
  if (!box) return;
  const search = $('#notes-search');
  const grid = el('div', 'note-wrap');
  if (!P.data) {
    const g = el('div', 'note-grid');
    g.appendChild(skeletonTiles(4));
    grid.appendChild(g);
    box.replaceChildren(grid);
    return;
  }
  const q = N.q.trim().toLowerCase();
  const all = sortNotes(P.data.notes);
  const list = q ? all.filter((n) => (n.title + '\n' + n.body).toLowerCase().includes(q)) : all;
  if (!list.length) {
    const e = el('div', 'pl-allclear');
    const ic = el('span', 'pl-allclear-ic');
    ic.appendChild(icon(q ? 'search' : 'note'));
    e.append(ic, el('b', null, q ? '찾는 노트가 없어요' : '아직 노트가 없어요'), el('span', null, q ? '다른 말로 찾아 보세요' : '떠오른 생각을 적어 두세요'));
    if (!q) {
      const b = el('button', 'btn primary', '새 노트');
      b.onclick = () => push('note-edit', {});
      e.appendChild(b);
    }
    grid.appendChild(e);
  } else {
    const pinned = q ? [] : list.filter((n) => n.pinned);
    const rest = q ? list : list.filter((n) => !n.pinned);
    for (const [label, part] of [['고정됨', pinned], [pinned.length ? '노트' : '', rest]]) {
      if (!part.length) continue;
      if (label) grid.appendChild(el('div', 'section-head', label));
      const g = el('div', 'note-grid');
      part.forEach((n) => g.appendChild(noteCard(n)));
      grid.appendChild(g);
    }
  }
  box.replaceChildren(grid);
  if (search && search.value !== N.q) search.value = N.q;
}

registerView('notes', {
  enter() {
    setHeader({ title: '노트' });
    renderList();
    loadPlanner().catch(toastError);
  },
});

onPlanner(() => {
  if (currentView() === 'notes') renderList();
});

/* ---------- 편집 ---------- */

const setStatus = (s) => {
  if (currentView() === 'note-edit') $('#nav-sub').textContent = s;
};

function schedule() {
  N.dirty = true;
  setStatus('편집 중…');
  clearTimeout(N.timer);
  N.timer = setTimeout(flush, 800);
}

// 바뀐 것을 저장한다. 저장 중이면 끝난 뒤 한 번 더.
async function flush() {
  clearTimeout(N.timer);
  if (N.saving) {
    await N.saving.catch(() => {});
    if (!N.dirty) return;
  }
  const n = N.cur;
  if (!n || !N.dirty) return;
  if (!n.id && !n.title.trim() && !n.body.trim()) {
    N.dirty = false;
    return setStatus('');
  }
  N.dirty = false;
  setStatus('저장 중…');
  const body = { title: n.title, body: n.body, pinned: n.pinned, color: n.color || null };
  N.saving = savePlan('notes', n.id, body)
    .then((saved) => {
      if (N.cur === n) {
        n.id = saved.id;
        n.updatedAt = saved.updatedAt;
        if (!N.dirty) setStatus('저장됨');
      }
    })
    .catch((e) => {
      N.dirty = true;
      setStatus('저장 못 함');
      toastError(e);
    })
    .finally(() => (N.saving = null));
  return N.saving;
}

function grow(t) {
  t.style.height = 'auto';
  t.style.height = t.scrollHeight + 'px';
}

function editorHeader() {
  const n = N.cur;
  const pin = iconButton('pin', n.pinned ? '고정 해제' : '고정', () => {
    n.pinned = !n.pinned;
    schedule();
    editorHeader();
    toast(n.pinned ? '맨 위에 고정했어요' : '고정을 풀었어요');
  }, 'icon-btn' + (n.pinned ? ' on' : ''));
  const view = iconButton(N.mode === 'edit' ? 'eye' : 'edit', N.mode === 'edit' ? '보기' : '편집', () => {
    N.mode = N.mode === 'edit' ? 'view' : 'edit';
    drawMode();
    editorHeader();
  });
  const more = iconButton('more-v', '메뉴', noteMenu);
  setHeader({ title: '노트', actions: [view, pin, more] });
  setStatus(N.dirty ? '편집 중…' : n.id ? '저장됨' : '');
}

async function noteMenu() {
  const n = N.cur;
  const body = el('div', 'pl-sheet');
  const f = el('div', 'pl-field');
  f.appendChild(el('div', 'pl-label', '색'));
  f.appendChild(colorSwatches(n.color || 'accent', (v) => {
    n.color = v;
    paintColor();
    schedule();
  }));
  body.appendChild(f);
  const r = await sheet({
    title: '노트',
    body,
    actions: [
      { label: '노트 삭제', kind: 'danger-soft', value: 'delete' },
      { label: '닫기', kind: 'soft', value: null },
    ],
  });
  if (r !== 'delete') return;
  if (!(await confirmSheet('노트 삭제', `"${n.title || '제목 없음'}"을(를) 지울까요? 되돌릴 수 없어요.`, { ok: '삭제', danger: true }))) return;
  clearTimeout(N.timer);
  N.dirty = false;
  try {
    if (n.id) await removePlan('notes', n.id);
    N.cur = null;
    toast('노트를 지웠어요');
    back();
  } catch (e) {
    toastError(e);
  }
}

function paintColor() {
  const ed = $('#note-edit .note-editor');
  if (ed) ed.dataset.color = N.cur?.color || 'none';
}

function drawMode() {
  const ed = $('#note-edit .note-editor');
  if (!ed) return;
  ed.classList.toggle('viewing', N.mode === 'view');
  const pv = ed.querySelector('.note-preview');
  if (N.mode === 'view') {
    pv.replaceChildren();
    if (N.cur.body.trim()) renderMarkdown(pv, N.cur.body);
    else pv.appendChild(el('p', 'note-empty', '내용이 없어요. 편집을 눌러 적어 보세요.'));
  } else {
    const ta = ed.querySelector('.note-body');
    requestAnimationFrame(() => grow(ta));
  }
}

function renderEditor(p) {
  const src = p.id ? P.data?.notes.find((x) => x.id === p.id) : null;
  if (p.id && !src) {
    toast('노트를 찾을 수 없습니다', 'err');
    return back();
  }
  N.cur = src ? { ...src } : { id: null, title: '', body: '', pinned: false, color: undefined, updatedAt: Date.now() };
  N.dirty = false;
  N.mode = src && src.body.trim() ? 'view' : 'edit';
  const n = N.cur;

  const ed = el('div', 'note-editor');
  const title = el('textarea', 'note-title');
  title.rows = 1;
  title.placeholder = '제목';
  title.maxLength = 200;
  title.value = n.title;
  title.oninput = () => {
    n.title = title.value.replace(/\n/g, ' ');
    if (title.value !== n.title) title.value = n.title;
    grow(title);
    schedule();
  };
  title.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (N.mode === 'view') {
        N.mode = 'edit';
        drawMode();
        editorHeader();
      }
      ta.focus();
    }
  };
  const meta = el('div', 'note-meta', src ? '수정 ' + fmt.rel(src.updatedAt) + ' · 만든 날 ' + new Date(src.createdAt).toLocaleDateString('ko-KR') : '새 노트');
  const ta = el('textarea', 'note-body');
  ta.placeholder = '내용을 적어 보세요 (마크다운: # 제목, - 목록, **굵게**, `코드`)';
  ta.value = n.body;
  ta.oninput = () => {
    n.body = ta.value;
    grow(ta);
    schedule();
  };
  const pv = el('div', 'note-preview');
  // 보기 화면을 누르면(링크 말고) 편집으로
  pv.ondblclick = () => {
    N.mode = 'edit';
    drawMode();
    editorHeader();
    ta.focus();
  };
  ed.append(title, meta, ta, pv);
  $('#note-edit').replaceChildren(ed);
  paintColor();
  editorHeader();
  drawMode();
  requestAnimationFrame(() => grow(title));
  if (!src) setTimeout(() => title.focus({ preventScroll: true }), 350);
}

registerView('note-edit', {
  async enter(p) {
    if (!p) return editorHeader();
    if (!P.data) {
      $('#note-edit').replaceChildren();
      await loadPlanner().catch(toastError);
    }
    renderEditor(p);
  },
  leave() {
    flush();
  },
});

document.addEventListener('visibilitychange', () => document.hidden && N.dirty && flush());

export function initNotes() {
  const s = $('#notes-search');
  if (s) {
    let t = 0;
    s.oninput = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        N.q = s.value;
        renderList();
      }, 150);
    };
  }
  $('#btn-new-note')?.addEventListener('click', () => push('note-edit', {}));
  const sc = $('#notes')?.closest('.scroll');
  if (sc) pullToRefresh(sc, () => loadPlanner());
}
