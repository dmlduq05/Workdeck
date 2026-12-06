// 세션 아이콘 (Claude 세션 목록 줄 앞의 그림).
// 프리셋 = 앱의 16px 픽셀 아이콘(/sprites/<이름>.png, 정수배로 키움), 또는 직접 올린 그림
// (96px 정사각 PNG 로 줄여 서버 data/session-icons 에, 기기끼리 공유). 어느 세션이 무엇을 쓰는지는 설정(prefs) sessionIcons.
import { el, icon, api, toast, toastError, sheet, closeSheet, confirmSheet } from './core.js';

// 프리셋: 앱의 16px 픽셀 아이콘 (public/sprites). 값은 'p:<이름>'
export const PETS = [
  ['claude', 'Claude'], ['rocket', '로켓'], ['ai', 'AI'], ['laptop', '노트북'], ['pc', '컴퓨터'], ['phone', '폰'],
  ['folder', '폴더'], ['note', '노트'], ['tasks', '할 일'], ['schedule', '일정'], ['news', '뉴스'], ['chart', '차트'],
  ['link', '연결'], ['bell', '알림'], ['keyboard', '키보드'], ['palette', '팔레트'], ['coffee', '커피'], ['sun', '해'],
  ['moon', '달'], ['settings', '설정'], ['home', '집'], ['logo', 'Workdeck'],
];
const PRESET = new Set(PETS.map(([k]) => k));

export function iconSrc(v) {
  if (typeof v !== 'string') return null;
  // 프리셋은 지금 목록에 있는 것만 — 예전 프리셋(뺀 것)을 쓰던 세션은 기본 아이콘으로(없는 그림을 받으러 가지 않게)
  if (/^p:[a-z]{2,12}$/.test(v)) return PRESET.has(v.slice(2)) ? `/sprites/${v.slice(2)}.png` : null;
  if (/^c:[0-9a-f]{16}$/.test(v)) return `/api/prefs/session-icons/${v.slice(2)}.png`;
  return null;
}

// 줄 앞에 넣을 그림. 그림을 못 불러오면(지워진 그림 등) fallback 아이콘으로 바꾼다
export function iconImg(v, fallback = 'chat') {
  const src = iconSrc(v);
  if (!src) return icon(fallback);
  const img = el('img', 'pet-img' + (v.startsWith('p:') ? ' hd crisp' : ''));
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  img.onerror = () => img.replaceWith(icon(fallback));
  // 작은 그림(픽셀 아트를 그대로 올림 등)은 흐리게 늘리지 않고 계단 그대로
  img.onload = () => img.naturalWidth <= 64 && img.classList.add('crisp');
  img.src = src;
  return img;
}

// 올린 그림 → 작은 정사각 PNG (가운데를 잘라서). 화면에서는 32px(아이폰 3배 = 96 기기 픽셀)이라 96px 이면 충분하다.
// 용량을 작게(서버 한도 48KB · 모두 1MB — src/session-icons.ts ICON_LIMIT): 사진처럼 무늬가 많아 48KB 를 넘으면 64px 로 한 번 더 줄인다.
// 작은 그림(픽셀 아트)은 계단 그대로 키운다
const MAX_BYTES = 48 * 1024;
async function toPng(file) {
  const bmp = await createImageBitmap(file);
  try {
    const side = Math.min(bmp.width, bmp.height);
    let blob = null;
    for (const N of [96, 64]) {
      const n = Math.min(N, Math.max(side, 16)); // 작은 그림을 괜히 키우지 않는다(16px 보다 작으면 16 으로)
      const cv = document.createElement('canvas');
      cv.width = cv.height = n;
      const g = cv.getContext('2d');
      g.imageSmoothingEnabled = side > n;
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, n, n);
      blob = await new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('그림을 읽지 못했어요'))), 'image/png'));
      if (blob.size <= MAX_BYTES) break;
    }
    return blob;
  } finally {
    bmp.close?.();
  }
}

async function upload(file) {
  if (!/^image\//.test(file.type || '') && !/\.(png|jpe?g|gif|webp|bmp|heic)$/i.test(file.name || '')) throw new Error('그림 파일만 올릴 수 있어요');
  const png = await toPng(file).catch(() => {
    throw new Error('이 그림은 읽지 못했어요 (PNG·JPG 로 올려 주세요)');
  });
  const res = await fetch('/api/prefs/session-icons', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png, credentials: 'same-origin' });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || '올리지 못했어요');
  return d.id;
}

// 고르기 시트. 고른 값('p:…' | 'c:…'), 기본으로 = '', 닫음 = null
export async function pickSessionIcon({ title = '', current = '' } = {}) {
  const body = el('div', 'pet-picker');
  const tile = (v, label) => {
    const b = el('button', 'pet-tile' + (v === current ? ' on' : ''));
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    if (v === current) b.setAttribute('aria-pressed', 'true');
    b.appendChild(iconImg(v, 'image'));
    b.onclick = () => closeSheet(v);
    return b;
  };

  body.appendChild(el('div', 'pet-gh', '아이콘'));
  const presets = el('div', 'pet-grid');
  for (const [k, label] of PETS) presets.appendChild(tile('p:' + k, label));
  body.appendChild(presets);

  body.appendChild(el('div', 'pet-gh', '내 그림'));
  const mine = el('div', 'pet-grid');
  // [올리기] — 사진·PNG 를 고르면 바로 이 세션 아이콘으로
  const add = el('label', 'pet-tile pet-add');
  add.title = '그림 올리기';
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.hidden = true;
  input.onchange = async () => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    add.classList.add('busy');
    try {
      const id = await upload(f);
      closeSheet('c:' + id);
    } catch (e) {
      toastError(e);
    } finally {
      add.classList.remove('busy');
    }
  };
  add.append(icon('plus'), el('span', null, '올리기'), input);
  mine.appendChild(add);
  body.appendChild(mine);
  const note = el('p', 'pet-note', '정사각으로 잘라 작게(96px) 줄여 둬요. 직접 그린 아이콘·사진 같은 PNG·JPG 를 올리면 돼요.');
  body.appendChild(note);

  // 올려 둔 그림 (모서리 × 로 지우기 — 확인 시트가 뜨면서 이 시트는 닫힌다)
  const fill = async () => {
    let items = [];
    try {
      const d = await api('/api/prefs/session-icons');
      items = d.items || [];
      // 얼마나 쓰는지 (한도: 장 수 · 전체 크기)
      if (d.limit) {
        const kb = (n) => (!n ? '0KB' : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + 'KB' : (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + 'MB');
        note.textContent += ` 지금 ${items.length}/${d.limit.files}장 · ${kb(d.used || 0)} / ${kb(d.limit.total)}.`;
      }
    } catch {}
    for (const it of items) {
      const v = 'c:' + it.id;
      const t = tile(v, '올린 그림');
      const x = el('span', 'pet-del');
      x.setAttribute('role', 'button');
      x.setAttribute('aria-label', '이 그림 지우기');
      x.appendChild(icon('x'));
      x.onclick = async (e) => {
        e.stopPropagation();
        if (!(await confirmSheet('그림 지우기', '이 그림을 쓰던 세션은 기본 아이콘으로 돌아가요.', { ok: '지우기', danger: true }))) return;
        try {
          await api('/api/prefs/session-icons/' + it.id, { method: 'DELETE' });
          toast('지웠어요');
        } catch (err) {
          toastError(err);
        }
      };
      t.appendChild(x);
      mine.appendChild(t);
    }
  };
  fill();

  const actions = current ? [{ label: '기본 아이콘으로', value: '' }] : [];
  const done = sheet({ title: '세션 아이콘', message: title || undefined, body, actions });
  body.closest('.sheet')?.classList.add('pet-sheet');
  return done;
}
