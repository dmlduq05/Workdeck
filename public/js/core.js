// 화면 전체에서 쓰는 작은 도구들. 서버에서 온 문자열은 모두 textContent 로만 넣는다.

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const NS = 'http://www.w3.org/2000/svg';
export function icon(name, cls = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

export function iconButton(name, label, onClick, cls = 'icon-btn') {
  const b = el('button', cls);
  b.setAttribute('aria-label', label);
  b.appendChild(icon(name));
  b.onclick = onClick;
  return b;
}

export function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show ' + kind;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = 'toast ' + kind), 2600);
}
export const toastError = (e) => toast(e?.message || String(e), 'err');

// iOS 는 앱을 내렸다 오면 진행 중이던 요청이 영영 끝나지 않을 때가 있다 (버튼이 계속 눌린 채로 멈춤). 시간 제한을 둔다.
export async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: opts.body ? { 'Content-Type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: AbortSignal.timeout(opts.timeout ?? 30_000),
    });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error('응답이 없습니다. 다시 시도해 주세요');
    throw e;
  }
  if (res.status === 401 && !path.startsWith('/api/auth')) {
    window.dispatchEvent(new Event('auth-required'));
    throw new Error('로그인이 필요합니다');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// localStorage 는 사파리 사생활 보호 모드 등에서 실패할 수 있다.
export const store = {
  get(k, d = null) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

/* ---------- 바텀 시트 ---------- */

let openSheet = null;

export function sheet({ title, message, body, actions = [] }) {
  openSheet?.(null);
  return new Promise((resolve) => {
    const back = el('div', 'sheet-backdrop');
    const panel = el('div', 'sheet');
    panel.appendChild(el('div', 'sheet-handle'));
    if (title) panel.appendChild(el('div', 'sheet-title', title));
    if (message) panel.appendChild(el('div', 'sheet-message', message));
    if (body) panel.appendChild(body);
    const close = (v) => {
      if (openSheet !== close) return;
      openSheet = null;
      back.classList.remove('open');
      setTimeout(() => back.remove(), 260);
      resolve(v);
    };
    if (actions.length) {
      const row = el('div', 'sheet-actions');
      for (const a of actions) {
        const b = el('button', 'btn ' + (a.kind || ''), a.label);
        b.onclick = () => close(typeof a.value === 'function' ? a.value() : a.value);
        row.appendChild(b);
      }
      panel.appendChild(row);
    }
    back.appendChild(panel);
    back.onclick = (e) => e.target === back && close(null);
    document.body.appendChild(back);
    openSheet = close;
    requestAnimationFrame(() => requestAnimationFrame(() => back.classList.add('open')));
  });
}
export const closeSheet = (v = null) => openSheet?.(v);

export function confirmSheet(title, message, { ok = '확인', danger = false } = {}) {
  return sheet({
    title,
    message,
    actions: [
      { label: '취소', kind: 'soft', value: false },
      { label: ok, kind: danger ? 'danger' : 'primary', value: true },
    ],
  }).then(Boolean);
}

/* ---------- 형식 ---------- */

export const fmt = {
  bytes(n) {
    if (!n) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return (n / 1024 ** i).toFixed(i > 1 ? 1 : 0) + ' ' + u[i];
  },
  rel(ms) {
    if (!ms) return '';
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return '방금';
    if (s < 3600) return Math.floor(s / 60) + '분 전';
    if (s < 86400) return Math.floor(s / 3600) + '시간 전';
    if (s < 172800) return '어제';
    const d = new Date(ms);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return (sameYear ? '' : d.getFullYear() + '. ') + `${d.getMonth() + 1}월 ${d.getDate()}일`;
  },
  dur(ms) {
    const s = Math.round(ms / 1000);
    if (s < 60) return s + '초';
    const m = Math.floor(s / 60);
    return m < 60 ? `${m}분 ${s % 60}초` : `${Math.floor(m / 60)}시간 ${m % 60}분`;
  },
  num(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
    return String(n ?? 0);
  },
  base(p) {
    if (!p) return '';
    const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
    return parts[parts.length - 1] || p;
  },
};

export function autoGrow(t) {
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.38) + 'px';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('복사했습니다');
  } catch {
    toast('복사하지 못했습니다', 'err');
  }
}

// 이 앱이 도는 컴퓨터를 부르는 말 ("PC" / "맥"). main.js 가 /api/claude/config 의 platform 을 <html data-platform> 에 붙인다.
export const M = () => (document.documentElement.dataset.platform === 'darwin' ? '맥' : 'PC');
