// 공유 폴더: PC 의 share 폴더에 있는 이미지·영상·문서를 보고, 폰에서 파일을 올린다.
// Claude 세션은 MCP 도구(pc-share)로 이 폴더에 파일을 넣고, 그러면 폰에 알림이 온다.
import { $, el, icon, iconButton, api, toast, toastError, fmt, confirmSheet, copyText, sheet, closeSheet, M } from './core.js';
import { registerView, setHeader, currentView, push } from './nav.js';
import { renderMarkdown, codeBlock } from './markdown.js';
import { skeletonTiles, pullToRefresh } from './fx.js';
import { playTrack, playButton } from './player.js';

const S = { files: [], filter: 'all', dir: '', open: null };
const KIND_ICON = { image: 'image', video: 'play', audio: 'music', text: 'file', pdf: 'file', file: 'file' };
const FILTERS = [['all', '전체'], ['image', '이미지'], ['video', '영상'], ['audio', '소리'], ['text', '문서'], ['file', '기타']];
const MAIN_KINDS = ['image', 'video', 'audio', 'text'];
const fileUrl = (name, dl = false) => '/api/share/file/' + encodeURIComponent(name) + (dl ? '?download=1' : '');
// 뷰어는 공유 파일과 PC 파일(파일 탭) 둘 다 연다. PC 파일은 f.url(보기)·f.dl(내려받기)·f.path 를 가진다.
const viewUrl = (f) => f.url || fileUrl(f.name);
const dlUrl = (f) => f.dl || fileUrl(f.name, true);
const withQ = (u, q) => u + (u.includes('?') ? '&' : '?') + q;

// 서버 share-store.ts 의 kindOf 와 같은 규칙
const TEXT_EXT =
  /\.(txt|md|markdown|log|json|jsonl|csv|tsv|js|mjs|cjs|ts|tsx|jsx|py|ps1|psm1|sh|bat|cmd|html|htm|css|scss|xml|yaml|yml|ini|toml|cfg|conf|c|h|cpp|hpp|cs|java|kt|go|rs|gd|gdshader|glsl|hlsl|shader|sql|lua|rb|php|swift|dart|vue|svelte|env|gitignore)$/i;
export function kindOf(name) {
  if (/\.(png|jpe?g|gif|webp|avif|bmp|svg|heic|heif)$/i.test(name)) return 'image';
  if (/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(name)) return 'video';
  if (/\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(name)) return 'audio';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (TEXT_EXT.test(name)) return 'text';
  return 'file';
}

// 홈 화면 앱(iOS)에서 파일 주소로 이동하면 뒤로 갈 방법이 없는 화면에 갇힌다.
// 공유 시트(파일에 저장 등)로 넘기고, 안 되면 내려받기 링크를 쓴다.
let ready = null; // 받아 둔 파일. 받는 사이 누른 효력이 끝나면 공유 시트가 거부되므로 한 번 더 누르면 바로 연다.
export function saveFile(url, name) {
  return saveFiles([{ url, name }]);
}

// 여러 파일을 한 번에: iOS 는 공유 창 하나에 다 담아 "이미지 N개 저장" 한 번으로 사진 앱에 들어간다.
// iOS 는 누른 뒤 몇 초 안에만 공유 창을 열어 준다. 큰 파일(영상)은 받는 동안 그 시간이 지나 버리므로,
// 받는 진행을 보여 주고 다 받으면 "저장하기" 버튼을 한 번 더 누르게 한다 (그 누름으로 공유 창이 열린다).
const isIOS = () => !!navigator.canShare && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;

async function fetchWithProgress(items, onProgress, signal) {
  const total = { got: 0, size: 0 };
  const files = await Promise.all(
    items.map(async ({ url, name }) => {
      const res = await fetch(url, { credentials: 'same-origin', signal });
      if (!res.ok) throw Object.assign(new Error('파일을 받지 못했습니다 (' + res.status + ')'), { name: 'HttpError' });
      total.size += Number(res.headers.get('content-length')) || 0;
      const reader = res.body.getReader();
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total.got += value.length;
        onProgress(total.got, total.size);
      }
      const type = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
      return new File(chunks, name, { type });
    }),
  );
  return files;
}

async function shareFiles(files) {
  if (!navigator.canShare({ files })) throw Object.assign(new Error('이 파일은 공유 창으로 저장할 수 없습니다'), { name: 'HttpError' });
  await navigator.share({ files });
}

export async function saveFiles(items) {
  if (!items.length) return;
  const key = items.map((x) => x.url).join('|');
  if (isIOS()) {
    // 이미 받아 둔 것이면 바로 공유 창
    if (ready?.key === key) {
      try {
        return await shareFiles(ready.files);
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    const abort = new AbortController();
    let files = null;
    let sheetOpen = false;
    const bar = el('div', 'dl-bar');
    bar.appendChild(el('i'));
    const label = el('div', 'dl-label', '받는 중…');
    const go = el('button', 'btn primary wide dl-go hidden');
    go.append(icon('download'), '저장하기');
    const body = el('div', 'dl-sheet');
    body.append(bar, label, go);
    const names = items.length > 1 ? `${items.length}개 파일` : items[0].name;
    const progress = (got, size) => {
      const pct = size ? Math.min(100, Math.round((got / size) * 100)) : 0;
      bar.firstChild.style.width = (size ? pct : 30) + '%';
      label.textContent = size ? `${fmt.bytes(got)} / ${fmt.bytes(size)} · ${pct}%` : `${fmt.bytes(got)} 받음`;
    };
    // 작은 파일은 금방 끝나니 시트 없이 바로 공유 창 (1.2초 넘게 걸리면 진행 시트를 띄운다)
    const openSheet = () => {
      if (sheetOpen) return;
      sheetOpen = true;
      sheet({ title: '내려받기', message: names, body, actions: [{ label: '취소', kind: 'soft', value: 'cancel' }] }).then((v) => {
        sheetOpen = false;
        if (v === 'cancel' || (v === null && !files)) abort.abort();
      });
    };
    const timer = setTimeout(() => !files && openSheet(), 1200);
    try {
      files = await fetchWithProgress(items, progress, abort.signal);
    } catch (e) {
      clearTimeout(timer);
      if (sheetOpen) closeSheet();
      if (e.name !== 'AbortError') toast(e.message, 'err');
      return;
    }
    clearTimeout(timer);
    ready = { key, files };
    if (!sheetOpen) {
      // 빨리 끝났으면 누른 효력이 남아 있어 바로 열린다. 아니면 시트의 저장 버튼으로.
      try {
        return await shareFiles(files);
      } catch (e) {
        if (e.name === 'AbortError') return;
        if (e.name !== 'NotAllowedError') return toast(e.message, 'err');
        openSheet();
      }
    }
    bar.firstChild.style.width = '100%';
    label.textContent = `다 받았습니다 · ${fmt.bytes(files.reduce((s, f) => s + f.size, 0))}`;
    go.classList.remove('hidden');
    go.onclick = async () => {
      try {
        await shareFiles(files);
        closeSheet();
      } catch (e) {
        if (e.name !== 'AbortError') toast(e.message, 'err');
      }
    };
    return;
  }
  // 컴퓨터: 여러 개면 폴더를 한 번만 골라 그 폴더에 한꺼번에 (파일마다 저장 창이 뜨지 않게 — 카톡 "묶음사진 전체저장")
  if (items.length > 1 && window.showDirectoryPicker) return saveToFolder(items);
  // 하나이거나 폴더 고르기를 못 쓰는 브라우저: 하나씩 내려받기
  for (const [i, { url, name }] of items.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 350));
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}

// 고른 폴더에 다 쓰기. 같은 이름이 있으면 "이름 (1).png" 처럼 비켜 간다. 폴더는 다음에도 같은 곳에서 시작(id)
async function saveToFolder(items) {
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'workdeck-save', mode: 'readwrite', startIn: 'pictures' });
  } catch (e) {
    if (e.name === 'AbortError') return;
    toast('폴더를 열 수 없어 하나씩 내려받아요', 'err');
    for (const { url, name } of items) {
      const a = el('a');
      a.href = url;
      a.download = name;
      a.click();
      await new Promise((r) => setTimeout(r, 350));
    }
    return;
  }
  const bar = el('div', 'dl-bar');
  bar.appendChild(el('i'));
  const label = el('div', 'dl-label', `0 / ${items.length}`);
  const body = el('div', 'dl-sheet');
  body.append(bar, label);
  let cancelled = false;
  sheet({ title: `'${dir.name}' 폴더에 저장`, body, actions: [{ label: '그만', kind: 'soft', value: 'cancel' }] }).then((v) => {
    if (v === 'cancel') cancelled = true;
  });
  const free = async (name) => {
    const dot = name.lastIndexOf('.');
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    for (let n = 0; n < 500; n++) {
      const cand = n ? `${base} (${n})${ext}` : name;
      try {
        await dir.getFileHandle(cand);
      } catch {
        return cand; // 없으면 이 이름
      }
    }
    return `${base} (${Date.now()})${ext}`;
  };
  let ok = 0;
  for (const [i, { url, name }] of items.entries()) {
    if (cancelled) break;
    label.textContent = `${i + 1} / ${items.length} · ${name}`;
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(res.status);
      const blob = await res.blob();
      const fh = await dir.getFileHandle(await free(name.replace(/[\\/:*?"<>|]/g, '_')), { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
      ok++;
    } catch (e) {
      toast(`${name}: 저장하지 못했어요`, 'err');
    }
    bar.firstChild.style.width = Math.round(((i + 1) / items.length) * 100) + '%';
  }
  closeSheet();
  if (ok) toast(`${ok}개를 '${dir.name}' 폴더에 저장했어요`);
}

async function load() {
  try {
    const d = await api('/api/share');
    S.files = d.files;
    S.dir = d.dir;
  } catch (e) {
    toastError(e);
  }
  S.loaded = true;
  render();
}

function visible() {
  if (S.filter === 'all') return S.files;
  if (S.filter === 'file') return S.files.filter((f) => !MAIN_KINDS.includes(f.kind));
  return S.files.filter((f) => f.kind === S.filter);
}

// 사진 확대: 두 손가락으로 벌리기/오므리기, 확대한 채 한 손가락으로 끌기, 두 번 톡(또는 더블클릭) = 2.5배 ↔ 원래대로,
// 마우스 휠 = 확대/축소. 확대 중에는 body.zoomed (가장자리 밀어 넘기기를 막는다). 화면 밖으로 너무 나가지 않게 가둔다.
// 돌리기(rot)·버튼 확대(img._zoom: by · fit · rotate)도 여기서 — 카톡 사진 보기의 도구 막대용.
function zoomable(img, box) {
  const MAX = 5;
  let s = 1, tx = 0, ty = 0, rot = 0, fit = 1;
  let pinch = null, pan = null, lastTap = 0, moved = false;
  // 옆으로 돌리면(90·270도) 가로세로가 바뀌므로 화면에 들어가게 줄인다
  const refit = () => {
    fit = rot % 180 && img.offsetWidth ? Math.min(box.clientWidth / img.offsetHeight, box.clientHeight / img.offsetWidth) : 1;
  };
  const apply = (anim) => {
    img.style.transition = anim ? 'transform .22s cubic-bezier(.2,.8,.2,1)' : 'none';
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${s * fit}) rotate(${rot}deg)`;
    box.classList.toggle('zoomed', s > 1.01);
  };
  // 이미지 중심(변환 전)의 화면 좌표: 확대는 중심 기준이라 중심은 이동(tx,ty)만큼만 움직인다
  const center = () => {
    const r = img.getBoundingClientRect();
    return { x: r.left + r.width / 2 - tx, y: r.top + r.height / 2 - ty };
  };
  const clamp = () => {
    const sw = rot % 180 ? img.offsetHeight : img.offsetWidth, sh = rot % 180 ? img.offsetWidth : img.offsetHeight;
    const w = sw * s * fit, h = sh * s * fit;
    const mx = Math.max(0, (w - box.clientWidth) / 2), my = Math.max(0, (h - box.clientHeight) / 2);
    tx = Math.min(mx, Math.max(-mx, tx));
    ty = Math.min(my, Math.max(-my, ty));
  };
  // 화면 점 (px,py) 를 고정한 채 배율을 ns 로
  const zoomAt = (ns, px, py) => {
    ns = Math.min(MAX, Math.max(1, ns));
    const c = center(), k = ns / s;
    tx = px - c.x - k * (px - c.x - tx);
    ty = py - c.y - k * (py - c.y - ty);
    s = ns;
    if (s <= 1.01) { s = 1; tx = 0; ty = 0; }
    clamp();
  };
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const mid = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });

  img.style.touchAction = 'none';
  img.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      const m = mid(e.touches);
      pinch = { d: dist(e.touches), s, m };
      pan = null;
    } else if (e.touches.length === 1) {
      pan = { x: e.touches[0].clientX, y: e.touches[0].clientY, tx, ty };
      moved = false;
    }
  }, { passive: true });
  img.addEventListener('touchmove', (e) => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      const m = mid(e.touches);
      // 두 손가락 가운데를 따라 움직이면서 확대
      tx += m.x - pinch.m.x;
      ty += m.y - pinch.m.y;
      pinch.m = m;
      zoomAt(pinch.s * (dist(e.touches) / pinch.d), m.x, m.y);
      apply(false);
    } else if (pan && e.touches.length === 1 && s > 1) {
      e.preventDefault();
      const dx = e.touches[0].clientX - pan.x, dy = e.touches[0].clientY - pan.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      tx = pan.tx + dx;
      ty = pan.ty + dy;
      clamp();
      apply(false);
    }
  }, { passive: false });
  img.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) pinch = null;
    if (e.touches.length === 1) pan = { x: e.touches[0].clientX, y: e.touches[0].clientY, tx, ty };
    if (e.touches.length) return;
    pan = null;
    // 두 번 톡
    const t = e.changedTouches[0];
    if (!moved && e.changedTouches.length === 1) {
      if (Date.now() - lastTap < 300) {
        if (s > 1) { s = 1; tx = 0; ty = 0; } else zoomAt(2.5, t.clientX, t.clientY);
        apply(true);
        lastTap = 0;
        e.preventDefault(); // 뒤따르는 click(더블클릭)으로 한 번 더 바뀌지 않게
        return;
      }
      lastTap = Date.now();
    }
    moved = false;
  });
  // 마우스: 더블클릭 · 휠 · 끌기
  img.addEventListener('dblclick', (e) => {
    if (s > 1) { s = 1; tx = 0; ty = 0; } else zoomAt(2.5, e.clientX, e.clientY);
    apply(true);
  });
  img.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(s * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
    apply(false);
  }, { passive: false });
  img.addEventListener('mousedown', (e) => {
    if (s <= 1 || e.button !== 0) return;
    e.preventDefault();
    const st = { x: e.clientX, y: e.clientY, tx, ty };
    img.style.cursor = 'grabbing';
    const mv = (ev) => { tx = st.tx + ev.clientX - st.x; ty = st.ty + ev.clientY - st.y; clamp(); apply(false); };
    const up = () => { img.style.cursor = ''; removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
    addEventListener('mousemove', mv);
    addEventListener('mouseup', up);
  });
  const mid0 = () => {
    const r = box.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  img._zoom = {
    by(k) {
      zoomAt(s * k, ...mid0());
      apply(true);
    },
    fit() {
      s = 1;
      tx = ty = 0;
      apply(true);
    },
    rotate() {
      rot = (rot + 90) % 360;
      s = 1;
      tx = ty = 0;
      refit();
      apply(true);
    },
  };
  apply(false);
}

function render() {
  const seg = $('#share-filter');
  seg.replaceChildren();
  for (const [k, label] of FILTERS) {
    const n = k === 'all' ? S.files.length : k === 'file' ? S.files.filter((f) => !MAIN_KINDS.includes(f.kind)).length : S.files.filter((f) => f.kind === k).length;
    const b = el('button', k === S.filter ? 'active' : '', n && k !== 'all' ? `${label} ${n}` : label);
    b.onclick = () => {
      S.filter = k;
      render();
    };
    seg.appendChild(b);
  }
  const grid = $('#share-grid');
  grid.replaceChildren();
  const list = visible();
  if (!S.loaded) grid.appendChild(skeletonTiles(6)); // 처음 불러오는 동안
  for (const f of list) grid.appendChild(tile(f));
  $('#share-empty').classList.toggle('hidden', !!list.length || !S.loaded);
  $('#share-dir').textContent = S.dir ? `${M()} 폴더: ${S.dir}` : '';
}

function tile(f) {
  const t = el('button', 'share-tile ' + f.kind);
  const thumb = el('span', 'share-thumb');
  if (f.kind === 'image') {
    const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = fileUrl(f.name) + '?t=' + Math.round(f.mtime);
    img.alt = '';
    thumb.appendChild(img);
  } else if (f.kind === 'video') {
    const v = el('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.src = fileUrl(f.name) + '#t=0.5';
    thumb.append(v, el('span', 'share-badge', '▶'));
  } else {
    thumb.appendChild(icon(KIND_ICON[f.kind]));
    thumb.appendChild(el('span', 'share-ext', (f.name.split('.').pop() || '').slice(0, 5).toUpperCase()));
  }
  t.appendChild(thumb);
  const cap = el('span', 'share-cap');
  cap.append(el('span', 'share-name', f.name), el('span', 'share-sub', f.note || `${fmt.bytes(f.size)} · ${fmt.rel(f.mtime)}`));
  t.appendChild(cap);
  t.onclick = () => openViewer(f.name);
  return t;
}

/* ---------- 소리 ---------- */

const track = (f) => ({ name: f.name, url: viewUrl(f), note: f.note });
// 이전/다음 곡 = 지금 보이는 목록(공유 폴더면 공유 폴더의 소리 파일들)
const audioQueue = (list) => (list || S.files).filter((x) => x.kind === 'audio').map(track);

/* ---------- 뷰어 ---------- */

export async function openViewer(name) {
  if (!S.files.some((f) => f.name === name)) await load();
  const f = S.files.find((x) => x.name === name);
  if (!f) return toast('공유 파일을 찾을 수 없습니다: ' + name, 'err');
  showFile(f, visible());
}

// list: 좌우로 넘길 목록 (같은 폴더의 파일들)
export async function showFile(f, list = [f]) {
  S.open = f;
  S.list = list;
  $('#viewer-delete').classList.toggle('hidden', !!f.url);
  const v = $('#viewer');
  v.classList.remove('hidden');
  document.body.classList.add('viewer-open');
  $('#viewer-title').textContent = f.name;
  $('#viewer-sub').textContent = [fmt.bytes(f.size), new Date(f.mtime).toLocaleString('ko-KR'), f.note].filter(Boolean).join(' · ');
  const body = $('#viewer-body');
  body.replaceChildren();
  body.className = 'viewer-body ' + f.kind;
  body.scrollTop = 0;
  const i = list.findIndex((x) => x.name === f.name);
  $('#viewer-prev').disabled = i <= 0;
  $('#viewer-next').disabled = i < 0 || i >= list.length - 1;
  renderAlbum(list, i, f);

  if (f.kind === 'image') {
    const img = el('img', 'viewer-img');
    img.src = withQ(viewUrl(f), 't=' + Math.round(f.mtime));
    img.alt = f.name;
    img.draggable = false;
    body.appendChild(img);
    zoomable(img, body);
  } else if (f.kind === 'video') {
    const vid = el('video', 'viewer-video');
    vid.controls = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vid.src = viewUrl(f);
    body.appendChild(vid);
  } else if (f.kind === 'audio') {
    // 재생은 화면 아래 미니 재생기가 맡는다 — 뷰어를 닫아도 계속 들림
    const t = track(f);
    const box = el('div', 'viewer-audio');
    const art = el('div', 'big-art');
    art.appendChild(icon('music'));
    box.append(art, el('div', 'viewer-title', f.name), playButton(t, () => audioQueue(list)), el('div', 'hint', '닫아도 화면 아래 재생기에서 계속 재생됩니다'));
    body.appendChild(box);
    if (!document.querySelector('#player:not(.hidden)') || $('#player-title').textContent !== f.name) playTrack(t, audioQueue(list));
  } else if (f.kind === 'text') {
    const spin = el('div', 'viewer-loading');
    spin.appendChild(el('span', 'spinner'));
    body.appendChild(spin);
    try {
      if (f.size > 3 * 1024 * 1024) throw new Error('파일이 커서 미리 볼 수 없습니다 (3MB 초과). 내려받아 보세요.');
      const res = await fetch(viewUrl(f), { credentials: 'same-origin' });
      const txt = await res.text();
      if (S.open !== f) return;
      body.replaceChildren();
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (ext === 'md' || ext === 'markdown') {
        const md = el('div', 'viewer-md');
        renderMarkdown(md, txt);
        body.appendChild(md);
      } else if (['txt', 'log', 'csv', 'tsv'].includes(ext)) {
        body.appendChild(el('pre', 'viewer-pre', txt));
      } else body.appendChild(codeBlock(txt, ext === 'ps1' ? 'powershell' : ext));
    } catch (e) {
      body.replaceChildren(el('div', 'viewer-msg', e.message));
    }
  } else {
    const box = el('div', 'viewer-msg');
    const big = el('div', 'big-icon');
    big.appendChild(icon('file'));
    const a = el('a', 'btn primary');
    a.href = '#';
    a.onclick = (e) => (e.preventDefault(), saveFile(dlUrl(f), f.name));
    a.append(icon('download'), '내려받기');
    box.append(big, el('div', null, f.kind === 'pdf' ? 'PDF 는 내려받아서 봅니다' : '미리 볼 수 없는 파일입니다'), a);
    body.appendChild(box);
  }
}

/* ---------- 묶음 사진 (카톡 사진 보기처럼) ---------- */
// 넘길 목록이 모두 사진이고 2장 이상이면: 양옆 화살표 · n/N · 아래 썸네일 줄 · 모아 보기(격자) · 저장 메뉴(묶음 전체 / 이 사진만)
const isAlbum = (list) => list.length > 1 && list.every((x) => x.kind === 'image');
// 저장 이름: 공유 파일은 그 이름, 대화 속 그림("이미지 1")은 주소의 확장자를 붙여 image-1.png
function saveName(f, i) {
  if (/\.[a-z0-9]{2,5}$/i.test(f.name)) return f.name;
  const ext = (dlUrl(f).split('?')[0].split('.').pop() || 'png').slice(0, 5);
  return `image-${i + 1}.${ext}`;
}
function renderAlbum(list, i, f) {
  const album = isAlbum(list);
  const v = $('#viewer');
  v.classList.toggle('album', album);
  for (const b of v.querySelectorAll('.img-only')) b.classList.toggle('hidden', f.kind !== 'image');
  $('#viewer-gridbtn').classList.toggle('hidden', !album);
  $('#viewer-count').classList.toggle('hidden', !album);
  $('#viewer-aprev').classList.toggle('hidden', !album);
  $('#viewer-anext').classList.toggle('hidden', !album);
  $('#viewer-thumbs').classList.toggle('hidden', !album);
  if (!album) return $('#viewer-grid').classList.add('hidden');
  $('#viewer-count').textContent = `${i + 1} / ${list.length}`;
  $('#viewer-aprev').disabled = i <= 0;
  $('#viewer-anext').disabled = i >= list.length - 1;
  const strip = $('#viewer-thumbs');
  // 같은 묶음이면 썸네일을 다시 만들지 않고 고른 것만 바꾼다
  if (strip._list !== list) {
    strip._list = list;
    strip.replaceChildren(
      ...list.map((x, k) => {
        const b = el('button', 'vthumb');
        b.setAttribute('aria-label', `${k + 1}번째 사진`);
        const im = el('img');
        im.src = viewUrl(x);
        im.alt = '';
        im.loading = 'lazy';
        im.draggable = false;
        b.appendChild(im);
        b.onclick = () => showFile(x, list);
        return b;
      }),
    );
    $('#viewer-grid').classList.add('hidden');
  }
  strip.querySelectorAll('.vthumb').forEach((b, k) => b.classList.toggle('on', k === i));
  strip.children[i]?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
}

// 모아 보기: 묶음 전체를 격자로. 누르면 그 사진으로
function toggleGrid() {
  const g = $('#viewer-grid');
  if (!g.classList.contains('hidden')) return g.classList.add('hidden');
  const list = S.list || [];
  g.replaceChildren(
    ...list.map((x) => {
      const b = el('button', 'vgrid-tile' + (x === S.open ? ' on' : ''));
      const im = el('img');
      im.src = viewUrl(x);
      im.alt = '';
      im.loading = 'lazy';
      b.appendChild(im);
      b.onclick = () => {
        g.classList.add('hidden');
        showFile(x, list);
      };
      return b;
    }),
  );
  g.classList.remove('hidden');
}

// 저장: 묶음이면 "묶음 사진 전체 저장 / 이 사진만 저장" 을 고른다 (PC 는 버튼 옆 작은 메뉴, 폰은 아래 시트)
async function downloadMenu(btn) {
  const f = S.open;
  if (!f) return;
  const list = S.list || [f];
  const one = () => saveFile(dlUrl(f), saveName(f, list.indexOf(f)));
  if (!isAlbum(list)) return one();
  const all = () => saveFiles(list.map((x, k) => ({ url: dlUrl(x), name: saveName(x, k) })));
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const { openMenu } = await import('./list-menu.js');
    openMenu({ rect: btn.getBoundingClientRect() }, [
      { icon: 'download', label: `묶음 사진 전체 저장 (${list.length}장)`, onClick: all },
      { icon: 'image', label: '이 사진만 저장', onClick: one },
    ]);
    return;
  }
  const g = el('div', 'group');
  const row = (ic, label, v) => {
    const b = el('button', 'row nav');
    const ri = el('span', 'row-icon accent');
    ri.appendChild(icon(ic));
    b.append(ri, el('span', 'row-title', label));
    b.onclick = () => closeSheet(v);
    return b;
  };
  g.append(row('download', `묶음 사진 전체 저장 (${list.length}장)`, 'all'), row('image', '이 사진만 저장', 'one'));
  const body = el('div', 'menu-sheet');
  body.appendChild(g);
  const v = await sheet({ title: '저장', body });
  if (v === 'all') all();
  else if (v === 'one') one();
}

function closeViewer() {
  $('#viewer').classList.add('hidden');
  $('#viewer-grid').classList.add('hidden');
  document.body.classList.remove('viewer-open');
  $('#viewer-body').replaceChildren(); // 영상 재생 멈춤
  S.open = null;
}

function step(d) {
  const list = S.list || [];
  const i = list.indexOf(S.open);
  const n = list[i + d];
  if (n) showFile(n, list);
}

async function deleteOpen() {
  const f = S.open;
  if (!f || !(await confirmSheet('공유 파일 삭제', `'${f.name}' 을(를) ${M()} 공유 폴더에서 지웁니다.`, { ok: '삭제', danger: true }))) return;
  try {
    await api('/api/share/' + encodeURIComponent(f.name), { method: 'DELETE' });
    closeViewer();
    toast('삭제했습니다');
    load();
  } catch (e) {
    toastError(e);
  }
}

/* ---------- 올리기 ---------- */

function uploadFiles(files) {
  const list = [...files];
  if (!list.length) return;
  let done = 0;
  const bar = $('#share-progress');
  bar.classList.remove('hidden');
  const next = () => {
    const file = list[done];
    if (!file) {
      bar.classList.add('hidden');
      toast(`${list.length}개를 공유 폴더에 올렸습니다`);
      return load();
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/share/upload?name=' + encodeURIComponent(file.name));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) bar.firstElementChild.style.width = Math.round(((done + e.loaded / e.total) / list.length) * 100) + '%';
    };
    xhr.onload = () => {
      if (xhr.status === 401) window.dispatchEvent(new Event('auth-required'));
      if (xhr.status !== 200) toast(`${file.name}: 올리지 못했습니다`, 'err');
      done++;
      next();
    };
    xhr.onerror = () => {
      toast('연결이 끊겼습니다', 'err');
      bar.classList.add('hidden');
    };
    xhr.send(file);
  };
  next();
}

/* ---------- 등록 ---------- */

registerView('share', {
  enter() {
    setHeader({
      actions: [
        ...(matchMedia('(hover: hover) and (pointer: fine)').matches ? [iconButton('refresh', '새로고침', load)] : []),
        iconButton('plus', '파일 올리기', () => $('#share-input').click()),
      ],
    });
    load();
  },
});

// 서버가 공유 폴더 변화를 알려 줄 때
/* ---------- 대화 속 미리보기: Claude 답변의 [share:파일이름] ---------- */

let metaLoad = null;
async function shareMeta(name) {
  const find = () => S.files.find((f) => f.name === name);
  if (find()) return find();
  // 방금 공유된 파일일 수 있으니 목록을 다시 받는다 (여러 미리보기가 한 번만 요청하게 묶는다)
  metaLoad ||= api('/api/share')
    .then((d) => {
      S.files = d.files;
      S.dir = d.dir;
    })
    .catch(() => {})
    .finally(() => setTimeout(() => (metaLoad = null), 2000));
  await metaLoad;
  return find();
}

// 카톡처럼 여러 장을 한 묶음으로: 격자 + "전체 저장". 누르면 이 묶음 안에서 넘겨 보는 뷰어.
export function shareAlbum(names) {
  const box = el('div', 'share-album');
  const grid = el('div', 'album-grid ' + (names.length === 2 ? 'n2' : names.length === 4 ? 'n4' : 'many'));
  const MAX = 9;
  names.slice(0, MAX).forEach((name, i) => {
    const t = el('button', 'album-tile');
    const img = el('img');
    img.src = fileUrl(name);
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = () => t.classList.add('broken');
    t.appendChild(img);
    if (i === MAX - 1 && names.length > MAX) t.appendChild(el('span', 'album-more', '+' + (names.length - MAX + 1)));
    t.onclick = () => openAlbum(names, i);
    grid.appendChild(t);
  });
  const foot = el('div', 'album-foot');
  foot.appendChild(el('span', 'album-count', `사진 ${names.length}장`));
  const save = el('button', 'btn soft sm');
  save.append(icon('download'), '전체 저장');
  save.onclick = () => saveFiles(names.map((n) => ({ url: fileUrl(n, true), name: n })));
  foot.appendChild(save);
  box.append(grid, foot);
  return box;
}

async function openAlbum(names, i) {
  await shareMeta(names[0]);
  const list = names.map((n) => S.files.find((f) => f.name === n)).filter(Boolean);
  const f = S.files.find((x) => x.name === names[i]) || list[0];
  if (f) showFile(f, list);
}

export function shareEmbed(name) {
  const kind = kindOf(name);
  const box = el('span', 'share-embed ' + kind);
  box.dataset.name = name;
  const open = () => openViewer(name);
  const missing = () => {
    box.className = 'share-embed missing';
    box.replaceChildren(icon('file'), el('span', null, '공유 폴더에 없는 파일: ' + name));
  };
  if (kind === 'image') {
    const img = el('img', 'share-embed-media');
    img.alt = name;
    img.loading = 'lazy';
    img.src = fileUrl(name);
    img.onclick = open;
    img.onerror = missing;
    box.appendChild(img);
  } else if (kind === 'video') {
    const m = el(kind, 'share-embed-media');
    m.controls = true;
    m.playsInline = true;
    m.preload = 'metadata';
    m.src = fileUrl(name) + (kind === 'video' ? '#t=0.1' : '');
    m.onerror = () => (m.remove(), box.classList.add('nomedia')); // 재생할 수 없는 형식이면 카드만 남긴다 (파일이 없는지는 목록으로 판단)
    box.appendChild(m);
  }
  const cap = el('span', 'share-embed-cap');
  const ic = el('span', 'share-embed-icon');
  ic.appendChild(icon(KIND_ICON[kind]));
  const txt = el('span', 'share-embed-text');
  const sub = el('span', 'share-embed-sub', kind === 'file' || kind === 'pdf' ? '' : '눌러서 크게 보기');
  txt.append(el('span', 'share-embed-name', name), sub);
  if (kind === 'audio') {
    // 소리는 카드의 재생 버튼으로 바로 재생(미니 재생기). 이전/다음 = 공유 폴더의 소리 파일들
    sub.textContent = '';
    cap.append(playButton({ name, url: fileUrl(name) }, () => audioQueue()), txt, iconButton('download', '내려받기', (e) => (e.stopPropagation(), saveFile(fileUrl(name, true), name))));
  } else cap.append(ic, txt, iconButton('download', '내려받기', (e) => (e.stopPropagation(), saveFile(fileUrl(name, true), name))));
  cap.onclick = open;
  box.appendChild(cap);
  shareMeta(name).then((f) => {
    if (!f) return missing();
    sub.textContent = [fmt.bytes(f.size), f.note].filter(Boolean).join(' · ');
  });
  return box;
}

export function onShareEvent(ev) {
  if (currentView() === 'share') load();
  else if (ev.added?.length && !document.hidden) toast('📎 새 공유 파일: ' + ev.added[0]);
}

// 알림이나 대화 속 링크로 들어왔을 때
export function openShared(name) {
  if (currentView() !== 'share') push('share');
  openViewer(name);
}

export function initShare() {
  pullToRefresh($('.view[data-view="share"] .scroll'), load);
  $('#share-input').onchange = (e) => {
    uploadFiles(e.target.files);
    e.target.value = '';
  };
  $('#viewer-close').onclick = closeViewer;
  // 그림·영상 바깥의 검은 곳을 누르면 닫기 (workdeck). 그림은 제 크기 상자(max 100%)라 바깥 = viewer-body 자체.
  // 확대 중(두 번 톡·두 손가락)·글·PDF 등은 그대로, 그림에서 누르기 시작해 밖에서 뗀 것(끌기)도 그대로. 가장자리 밀어 넘기기는 click 이 안 남
  const vbody = $('#viewer-body');
  vbody.addEventListener('pointerdown', (e) => (vbody._downBg = e.target === vbody && !vbody.classList.contains('zoomed')));
  vbody.addEventListener('click', (e) => {
    if (e.target !== vbody || !vbody._downBg || vbody.classList.contains('zoomed')) return;
    if (!vbody.classList.contains('image') && !vbody.classList.contains('video')) return;
    closeViewer();
  });
  $('#viewer-prev').onclick = () => step(-1);
  $('#viewer-next').onclick = () => step(1);
  $('#viewer-delete').onclick = deleteOpen;
  $('#viewer-download').onclick = (e) => downloadMenu(e.currentTarget);
  $('#viewer-aprev').onclick = () => step(-1);
  $('#viewer-anext').onclick = () => step(1);
  $('#viewer-gridbtn').onclick = toggleGrid;
  const z = (fn) => () => $('#viewer-body .viewer-img')?._zoom?.[fn]?.();
  $('#viewer-zoomin').onclick = () => $('#viewer-body .viewer-img')?._zoom?.by(1.4);
  $('#viewer-zoomout').onclick = () => $('#viewer-body .viewer-img')?._zoom?.by(1 / 1.4);
  $('#viewer-fit').onclick = z('fit');
  $('#viewer-rotate').onclick = z('rotate');
  $('#viewer-copy').onclick = () => S.open && copyText(S.open.path || (S.open.note ? `${S.open.name} — ${S.open.note}` : S.open.name));
  // 이미지 넘기기는 화면 가장자리에서 시작한 밀기만 받는다 (가운데서 살짝 밀린 것으로 넘어가지 않게).
  // 왼쪽 끝에서 오른쪽으로 → 이전, 오른쪽 끝에서 왼쪽으로 → 다음. 확대 중이 아닐 때만.
  const EDGE = 32;
  let sx = null;
  let sy = 0;
  let side = 0; // -1 왼쪽 끝에서 시작, 1 오른쪽 끝에서 시작
  const body = $('#viewer-body');
  body.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || body.classList.contains('zoomed') || !body.classList.contains('image')) return (sx = null);
    const x = e.touches[0].clientX;
    side = x <= EDGE ? -1 : x >= innerWidth - EDGE ? 1 : 0;
    if (!side) return (sx = null);
    sx = x;
    sy = e.touches[0].clientY;
  }, { passive: true });
  body.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = Math.abs(e.changedTouches[0].clientY - sy);
    if (dy < 80 && side === -1 && dx > 70) step(-1);
    else if (dy < 80 && side === 1 && dx < -70) step(1);
    sx = null;
  }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if ($('#viewer').classList.contains('hidden')) return;
    if (e.key === 'Escape') {
      if (!$('#viewer-grid').classList.contains('hidden')) return $('#viewer-grid').classList.add('hidden');
      closeViewer();
    }
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  });
}
