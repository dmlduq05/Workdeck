// 자동 업데이트 화면: 새 버전 알림 팝업(픽셀 Claude 스티커) · 받는 중(%) · 다시 켜지는 동안 기다렸다가 새로 고침 · 결과.
// 더보기 › 정보의 #update-slot 줄도 여기서 그린다. 서버는 src/update.ts (GET /api/update · POST /api/update/apply).
import { $, el, icon, api, store, fmt, toast, toastError } from './core.js';
import { renderMarkdown } from './markdown.js';

const RECHECK_MS = 3 * 60 * 60 * 1000; // 열어 둔 동안에도 3시간마다 한 번 본다
const SNOOZE_MS = 24 * 60 * 60 * 1000; // [나중에] → 그 버전은 이 기기에서 하루 동안 다시 묻지 않는다
const WAIT_NEW_MS = 150 * 1000; // 이만큼 지나도 새 버전이 안 뜨면 "오래 걸려요"

let info = null; // 마지막 GET /api/update
let lastCheck = 0;
let modal = null; // 열린 팝업 { root, set(state) }
let polling = 0;

const sticker = (name, cls = '') => {
  const img = el('img', 'upd-sticker ' + cls);
  img.src = `/emoticons/${name}.png`;
  img.alt = '';
  img.draggable = false;
  return img;
};

/* ---------- 확인 ---------- */

async function load(force = false) {
  info = await api('/api/update' + (force ? '?force=1' : ''), { timeout: 20_000 });
  lastCheck = Date.now();
  renderUpdateRow();
  return info;
}

const snoozed = (v) => {
  const s = store.get('updSnooze', null);
  return s && s.version === v && Date.now() < s.until;
};

// 앱을 열 때(그리고 열어 둔 동안 몇 시간마다) 새 버전이 있으면 팝업
async function maybeOffer() {
  const i = await load().catch(() => null);
  if (!i) return;
  // 지난 업데이트 결과(축하·되돌림)를 먼저 보여 주고, 닫으면 이어서 새 버전 안내
  if (await showResult(i)) await whenQuiet();
  if (i.job && i.job.phase !== 'error') return openModal(i.job.phase === 'restarting' ? 'restarting' : 'progress');
  if (!i.available || snoozed(i.latest.version) || modal) return;
  await whenQuiet();
  if (!modal) openModal('offer');
}

// 처음 소개·온보딩 팝업·다른 시트가 떠 있으면 닫힐 때까지 기다린다
async function whenQuiet() {
  for (let k = 0; k < 600 && document.querySelector('.welcome, .ob-back, .sheet-backdrop, .upd-backdrop'); k++) await new Promise((r) => setTimeout(r, 1000));
}

// 업데이트 뒤 다시 열렸을 때: 축하 / 되돌림 안내. 보여 줬으면 true.
async function showResult(i) {
  const pend = store.get('updPending', null);
  const last = i.last;
  const seen = store.get('updSeen', []);
  if (pend) {
    if (i.current === pend.to) {
      store.set('updPending', null);
      markSeen(last?.id || pend.id);
      openModal('done', { from: pend.from, to: pend.to });
      return true;
    }
    if (last && last.id === pend.id && (last.phase === 'rolled-back' || last.phase === 'failed')) {
      store.set('updPending', null);
      markSeen(last.id);
      openModal(last.phase, { error: last.error, from: last.from, to: last.to });
      return true;
    }
    if (Date.now() - pend.at > 30 * 60 * 1000) store.set('updPending', null);
  }
  // 다른 기기에서 한 업데이트 결과도 하루 안이면 한 번 알려 준다
  if (last && last.id && !seen.includes(last.id) && Date.now() - last.at < SNOOZE_MS) {
    markSeen(last.id);
    if (last.phase === 'ok' && i.current === last.to) return openModal('done', { from: last.from, to: last.to }), true;
    if (last.phase === 'rolled-back' || last.phase === 'failed') return openModal(last.phase, { error: last.error, from: last.from, to: last.to }), true;
  }
  return false;
}
function markSeen(id) {
  if (!id) return;
  store.set('updSeen', [...store.get('updSeen', []).filter((x) => x !== id), id].slice(-10));
}

/* ---------- 팝업 ---------- */

function openModal(state, extra = {}) {
  if (!modal) {
    const back = el('div', 'upd-backdrop');
    const card = el('div', 'upd-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    back.appendChild(card);
    document.body.appendChild(back);
    requestAnimationFrame(() => requestAnimationFrame(() => back.classList.add('open')));
    back.onclick = (e) => e.target === back && modal?.dismissable && closeModal();
    modal = { back, card, state: null, dismissable: true };
  }
  draw(state, extra);
}

function closeModal() {
  if (!modal) return;
  const { back } = modal;
  modal = null;
  clearInterval(polling);
  polling = 0;
  back.classList.remove('open');
  setTimeout(() => back.remove(), 240);
}

function draw(state, extra = {}) {
  const { card } = modal;
  modal.state = state;
  modal.dismissable = !['progress', 'restarting'].includes(state);
  card.replaceChildren();
  card.className = 'upd-card ' + state;
  const v = info?.latest?.version || extra.to || '';
  const head = (name, title, sub, cls) => {
    const art = el('div', 'upd-art');
    art.appendChild(sticker(name, cls));
    card.append(art, el('h2', 'upd-title', title));
    if (sub) card.appendChild(el('p', 'upd-sub', sub));
  };
  const actions = (...btns) => {
    const row = el('div', 'upd-actions');
    for (const [label, kind, fn] of btns) {
      const b = el('button', 'btn lg ' + kind, label);
      b.onclick = fn;
      row.appendChild(b);
    }
    card.appendChild(row);
  };

  if (state === 'offer') {
    const l = info.latest;
    head('px-yay', `새 버전 v${l.version} 이 나왔어요!`, `지금 쓰는 버전은 v${info.current}` + (l.publishedAt ? ` · ${fmt.rel(Date.parse(l.publishedAt))} 공개` : ''), 'hop');
    if (l.notes) card.appendChild(notesBox(l.notes));
    if (info.blocked) {
      card.appendChild(el('p', 'upd-note', info.blocked));
      actions(['확인', 'primary', later]);
    } else if (!l.hasAsset) {
      card.appendChild(el('p', 'upd-note', '릴리스 파일이 없어요. 잠시 뒤에 다시 확인해 주세요.'));
      actions(['나중에', 'soft', later]);
    } else {
      actions(['나중에', 'soft', later], ['지금 업데이트', 'primary', () => apply(false)]);
    }
    return;
  }
  if (state === 'busy') {
    head('px-think', 'Claude 가 아직 일하고 있어요', `${extra.busy || 1}개 세션이 일하는 중이에요. 지금 업데이트하면 대답이 중간에 끊겨요. 일이 끝나면 바로 업데이트할까요?`);
    actions(['취소', 'soft', closeModal], ['끝나면 업데이트', 'primary', () => apply(true)]);
    return;
  }
  if (state === 'progress') {
    const j = extra.job || info?.job || {};
    const titles = {
      waiting: ['px-coffee', 'Claude 가 일을 마치면 바로 업데이트할게요', `일하는 세션 ${j.busy || 1}개 · 이 창은 닫아도 돼요`],
      downloading: ['px-study', `새 버전 v${j.to || v} 을 받는 중…`, ''],
      checking: ['px-think', '받은 파일을 확인하는 중…', ''],
      preparing: ['px-fix', '필요한 패키지를 받는 중…', '처음 한 번은 1~2분 걸릴 수 있어요'],
    };
    const [name, title, sub] = titles[j.phase] || titles.downloading;
    head(name, title, sub, j.phase === 'waiting' ? '' : 'wobble');
    const bar = el('div', 'upd-bar' + (j.phase === 'downloading' ? '' : ' indet'));
    const fill = el('i');
    if (j.phase === 'downloading') fill.style.width = (j.pct || 0) + '%';
    bar.appendChild(fill);
    card.appendChild(bar);
    if (j.phase === 'downloading') card.appendChild(el('p', 'upd-pct', `${j.pct || 0}%` + (info?.latest?.size ? ` · ${fmt.bytes(info.latest.size)}` : '')));
    if (j.phase === 'waiting') {
      modal.dismissable = true;
      actions(['닫기', 'soft', closeModal], ['업데이트 취소', 'danger-soft', cancel]);
    } else actions(['취소', 'soft', cancel]);
    startPolling();
    return;
  }
  if (state === 'restarting') {
    head('px-sleep', '업데이트하는 중…', '잠깐 꺼졌다 켜져요. 이 화면을 그대로 두세요.', 'doze');
    const bar = el('div', 'upd-bar indet');
    bar.appendChild(el('i'));
    card.appendChild(bar);
    if (extra.slow) card.appendChild(el('p', 'upd-note', '생각보다 오래 걸리고 있어요. 계속 기다리는 중이에요… (90초가 지나면 이전 버전으로 되돌려요)'));
    waitForNewVersion(extra.to || info?.job?.to || v, extra.from || info?.current);
    return;
  }
  if (state === 'done') {
    card.appendChild(confetti());
    head('px-celebrate', '', '새로워진 Workdeck 을 즐겨 주세요!', 'hop');
    const t = card.querySelector('.upd-title');
    t.append(el('span', 'upd-ver', `v${extra.from} → v${extra.to} `), el('span', null, '으로 업데이트했어요 🎉'));
    actions(['좋아요', 'primary', closeModal]);
    return;
  }
  if (state === 'error' || state === 'rolled-back' || state === 'failed') {
    const msg =
      state === 'rolled-back'
        ? `v${extra.to} 이 제대로 켜지지 않아서 이전 버전(v${extra.from})으로 되돌렸어요.`
        : state === 'failed'
          ? '업데이트가 끝나지 못했어요. 컴퓨터에서 설치 프로그램을 다시 실행하면 고쳐져요.'
          : '업데이트하지 못했어요. 지금 버전은 그대로예요.';
    // 방금 실패한 버전은 하루 동안 다시 권하지 않는다 (같은 실패를 되풀이하지 않게)
    if (state !== 'error' && extra.to) store.set('updSnooze', { version: extra.to, until: Date.now() + SNOOZE_MS });
    head('px-fix', state === 'rolled-back' ? '업데이트를 되돌렸어요' : '앗, 업데이트하지 못했어요', msg);
    if (extra.error) card.appendChild(el('p', 'upd-note' + (state === 'error' ? '' : ' mono'), extra.error));
    if (state === 'error') actions(['닫기', 'soft', () => api('/api/update/cancel', { body: {} }).catch(() => {}).then(closeModal)], ['다시 시도', 'primary', () => apply(false)]);
    else actions(['확인', 'primary', extra.reload ? () => location.reload() : closeModal]); // 서버가 다시 켜졌으니 화면도 새로
  }
}

// 바뀐 점 (릴리스 본문 마크다운) — 길면 접어 둔다
function notesBox(src) {
  const box = el('div', 'upd-notes');
  const body = el('div', 'upd-notes-body');
  renderMarkdown(body, src);
  const toggle = el('button', 'upd-notes-toggle');
  const lbl = el('span', null, '무엇이 바뀌었나요');
  toggle.append(lbl, icon('chevron', 'chev'));
  box.append(toggle, body);
  const open = (v) => {
    box.classList.toggle('open', v);
    toggle.setAttribute('aria-expanded', String(v));
  };
  toggle.onclick = () => open(!box.classList.contains('open'));
  open(src.length < 280); // 짧으면 펼쳐서
  return box;
}

function confetti() {
  const c = el('div', 'upd-confetti');
  c.setAttribute('aria-hidden', 'true');
  for (let k = 0; k < 18; k++) {
    const p = el('i');
    p.style.setProperty('--x', ((k * 37) % 100) + '%');
    p.style.setProperty('--d', ((k * 53) % 700) + 'ms');
    p.style.setProperty('--h', String((k * 47) % 360));
    c.appendChild(p);
  }
  return c;
}

function later() {
  if (info?.latest) store.set('updSnooze', { version: info.latest.version, until: Date.now() + SNOOZE_MS });
  closeModal();
}

async function apply(whenIdle) {
  const version = info?.latest?.version;
  try {
    const r = await fetch('/api/update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ version, whenIdle }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 409 && d.error === 'busy') return draw('busy', { busy: d.busy });
    if (!r.ok) throw new Error(d.error || r.statusText);
    store.set('updPending', { id: d.job.id, from: d.job.from, to: d.job.to, at: Date.now() });
    info = { ...info, job: d.job };
    draw('progress', { job: d.job });
  } catch (e) {
    draw('error', { error: e.message, to: version });
  }
}

async function cancel() {
  await api('/api/update/cancel', { body: {} }).catch(() => {});
  store.set('updPending', null);
  closeModal();
  toast('업데이트를 취소했어요');
  load().catch(() => {});
}

// 받는 중·기다리는 중: 1초마다 진행 상황
function startPolling() {
  if (polling) return;
  polling = setInterval(async () => {
    if (!modal) return clearInterval(polling);
    const r = await api('/api/update/job', { timeout: 5000 }).catch(() => null);
    if (!r || !modal) return;
    const j = r.job;
    info = { ...info, job: j };
    if (!j) {
      // 기다리던 작업이 없어졌다 (다른 기기에서 취소 등)
      if (modal.state === 'progress') closeModal();
      return;
    }
    if (j.phase === 'error') {
      clearInterval(polling);
      polling = 0;
      store.set('updPending', null);
      return draw('error', { error: j.error, to: j.to });
    }
    if (j.phase === 'restarting') {
      clearInterval(polling);
      polling = 0;
      return draw('restarting', { from: j.from, to: j.to });
    }
    if (modal.state === 'progress') draw('progress', { job: j });
  }, 1000);
}

// 서버가 꺼졌다 켜지는 동안 /api/version (로그인 없이) 을 본다. 새 버전이 보이면 새로 고침 → 축하 팝업.
let waiting = false;
async function waitForNewVersion(to, from) {
  if (waiting) return;
  waiting = true;
  const t0 = Date.now();
  let sawDown = false;
  let slowShown = false;
  while (modal?.state === 'restarting') {
    await new Promise((r) => setTimeout(r, 1500));
    let v = null;
    try {
      const r = await fetch('/api/version', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (r.ok) v = (await r.json()).version;
    } catch {}
    if (!v) sawDown = true;
    if (v === to) {
      location.reload();
      return;
    }
    // 이전 버전으로 다시 켜졌다 → 되돌림. 서버가 남긴 결과를 보여 준다.
    if (v === from && sawDown) {
      const r = await api('/api/update/job', { timeout: 5000 }).catch(() => null);
      const last = r?.last;
      if (last && (last.phase === 'rolled-back' || last.phase === 'failed')) {
        waiting = false;
        store.set('updPending', null);
        markSeen(last.id);
        return draw(last.phase, { error: last.error, from: last.from, to: last.to, reload: true });
      }
    }
    if (!slowShown && Date.now() - t0 > WAIT_NEW_MS) {
      slowShown = true;
      waiting = false;
      return draw('restarting', { to, from, slow: true });
    }
  }
  waiting = false;
}

/* ---------- 더보기 › 정보 ---------- */

export function renderUpdateRow() {
  const slot = $('#update-slot');
  if (!slot) return;
  slot.replaceChildren();
  const row = el('div', 'row has-icon upd-row');
  const ri = el('span', 'row-icon green');
  ri.appendChild(icon('refresh'));
  const main = el('span', 'row-main');
  const title = el('span', 'row-title');
  const sub = el('span', 'row-sub');
  main.append(title, sub);
  row.append(ri, main);
  slot.appendChild(row);
  const i = info;
  const btn = (label, kind, fn) => {
    const b = el('button', 'btn sm ' + kind, label);
    b.onclick = (e) => {
      e.stopPropagation();
      fn(b);
    };
    row.appendChild(b);
    return b;
  };
  const checkNow = async (b) => {
    b.disabled = true;
    b.textContent = '확인 중…';
    await load(true).catch(toastError);
    if (info && !info.available && !info.error) toast('최신 버전이에요');
  };
  if (!i) {
    title.textContent = '업데이트 확인 중…';
    return;
  }
  if (i.job && i.job.phase !== 'error') {
    ri.className = 'row-icon accent';
    title.textContent = i.job.phase === 'waiting' ? `v${i.job.to} 업데이트 대기 중` : `v${i.job.to} 으로 업데이트하는 중…`;
    sub.textContent = i.job.phase === 'waiting' ? 'Claude 가 일을 마치면 시작해요' : i.job.phase === 'downloading' ? `받는 중 ${i.job.pct || 0}%` : '잠깐 꺼졌다 켜져요';
    row.classList.add('tap');
    row.onclick = () => openModal(i.job.phase === 'restarting' ? 'restarting' : 'progress', { job: i.job, to: i.job.to, from: i.job.from });
    return;
  }
  if (i.available) {
    ri.className = 'row-icon accent';
    ri.replaceChildren(icon('download'));
    title.textContent = `새 버전 v${i.latest.version} 이 있어요`;
    sub.textContent = i.blocked || '눌러서 바뀐 점 보기';
    row.classList.add('tap');
    row.onclick = () => openModal('offer');
    if (!i.blocked) btn('업데이트', 'primary', () => openModal('offer'));
    return;
  }
  const ago = i.checkedAt ? fmt.rel(i.checkedAt) + ' 확인' : '';
  if (i.error && !i.checkedAt) {
    ri.className = 'row-icon red';
    ri.replaceChildren(icon('alert'));
    title.textContent = '업데이트를 확인하지 못했어요';
    sub.textContent = i.error === 'rate-limit' ? '잠시 뒤에 다시 확인할게요' : '인터넷 연결을 확인해 주세요';
  } else {
    title.textContent = '최신 버전이에요';
    sub.textContent =
      [ago, i.error === 'offline' ? '방금은 연결되지 않았어요' : i.error === 'rate-limit' ? '잠시 뒤 다시 확인해요' : ''].filter(Boolean).join(' · ') || '새 버전이 나오면 알려 드릴게요';
  }
  if (i.blocked) sub.textContent = i.blocked;
  btn('지금 확인', 'soft', checkNow);
}

/* ---------- 시작 ---------- */

export function initUpdate() {
  maybeOffer();
  // 열어 둔 채로 오래 있으면: 다시 볼 때·3시간마다
  const again = () => !document.hidden && Date.now() - lastCheck > RECHECK_MS && maybeOffer();
  document.addEventListener('visibilitychange', again);
  setInterval(again, 30 * 60 * 1000);
}

// 더보기를 열 때 (pc.js)
export function refreshUpdateRow() {
  if (!info || Date.now() - lastCheck > 60_000) load().catch(() => renderUpdateRow());
  else renderUpdateRow();
}
