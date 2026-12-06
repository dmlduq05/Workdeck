// 웹 푸시 켜기/끄기와 "지금 앱을 보고 있음" 신호.
import { $, el, icon, api, toast, toastError, store, M } from './core.js';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

let reg = null;
let sub = null;
let publicKey = null; // 미리 받아 둔다: iOS 는 누른 직후에 바로 subscribe 해야 해서 그 사이에 네트워크를 기다리면 안 된다.

async function registration() {
  reg ??= await navigator.serviceWorker.ready;
  return reg;
}

function keyBytes(base64url) {
  const s = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function currentSub() {
  if (!supported()) return null;
  sub = await (await registration()).pushManager.getSubscription();
  return sub;
}

async function loadKey() {
  publicKey ??= (await api('/api/push/key')).publicKey;
  return publicKey;
}

// 반드시 사용자가 누른 버튼 안에서 불러야 한다 (iOS 규칙). subscribe 가 권한 요청까지 한 번에 띄운다.
export async function enablePush() {
  if (!supported()) throw new Error(isIOS() && !standalone() ? '홈 화면에 추가한 앱에서만 알림을 받을 수 있습니다' : '이 브라우저는 알림을 지원하지 않습니다');
  const r = reg || (await registration());
  const key = publicKey || (await loadKey());
  try {
    sub = (await r.pushManager.getSubscription()) || (await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  } catch (e) {
    if (Notification.permission === 'denied') throw new Error('알림 권한이 꺼져 있습니다. 설정 앱 > 알림 > Workdeck 에서 켜 주세요');
    throw e;
  }
  await api('/api/push/subscribe', { body: { subscription: sub.toJSON(), device: deviceName() } });
  store.set('pushAsked', true);
  presence();
}

export async function disablePush() {
  const s = await currentSub();
  if (s) {
    await api('/api/push/unsubscribe', { body: { endpoint: s.endpoint } }).catch(() => {});
    await s.unsubscribe().catch(() => {});
  }
  sub = null;
}

function deviceName() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : '기기';
}

// 앱이 화면에 떠 있는 동안에는 그 기기로 푸시를 보내지 않게 서버에 알린다.
function presence() {
  if (!sub) return;
  api('/api/push/presence', { body: { endpoint: sub.endpoint, visible: !document.hidden } }).catch(() => {});
}

/* ---------- 더보기 > 알림 ---------- */

export async function renderPushSettings() {
  const box = $('#push-settings');
  box.replaceChildren();
  const s = await currentSub().catch(() => null);
  let on = false;
  if (s) on = (await api('/api/push/key?endpoint=' + encodeURIComponent(s.endpoint)).catch(() => ({}))).subscribed;
  const prefs = await api('/api/prefs').catch(() => null);

  const row = (iconName, color, title, sub, end) => {
    const r = el('div', 'row has-icon');
    const ri = el('span', 'row-icon ' + color);
    ri.appendChild(icon(iconName));
    const main = el('span', 'row-main');
    main.appendChild(el('span', 'row-title', title));
    if (sub) main.appendChild(el('span', 'row-sub', sub));
    r.append(ri, main, end);
    return r;
  };
  const toggle = (checked, onChange, disabled = false) => {
    const t = el('button', 'switch' + (checked ? ' on' : ''));
    t.setAttribute('role', 'switch');
    t.setAttribute('aria-checked', String(checked));
    t.disabled = disabled;
    t.appendChild(el('i'));
    t.onclick = async () => {
      t.disabled = true;
      try {
        await onChange(!checked);
      } catch (e) {
        toastError(e);
      }
      renderPushSettings();
    };
    return t;
  };

  let note = '';
  if (!supported()) note = isIOS() && !standalone() ? '공유 > 홈 화면에 추가 로 연 앱에서 켤 수 있습니다' : '이 브라우저는 지원하지 않습니다';
  else if (Notification.permission === 'denied') note = '알림 권한이 꺼져 있습니다 (설정 앱에서 켜기)';
  box.appendChild(
    row('bell', 'amber', '이 기기로 알림 받기', note || (on ? '작업이 끝나면 알려 드려요' : '꺼짐'), toggle(on, (v) => (v ? enablePush().then(() => toast('알림을 켰습니다')) : disablePush()), !supported())),
  );
  if (on && prefs) {
    const setNotify = (k) => (v) => api('/api/prefs', { method: 'PATCH', body: { notify: { ...prefs.notify, [k]: v } } });
    box.appendChild(row('spark', 'accent', '폰에서 시킨 작업', '완료·질문·오류', toggle(prefs.notify.remote, setNotify('remote'))));
    box.appendChild(row('terminal', 'blue', `${M()} 터미널 세션`, `${M()} 에서 돌던 Claude 가 끝나면`, toggle(prefs.notify.terminal, setNotify('terminal'))));
    const test = el('button', 'row nav');
    const ri = el('span', 'row-icon green');
    ri.appendChild(icon('check'));
    const main = el('span', 'row-main');
    main.append(el('span', 'row-title', '테스트 알림 보내기'), el('span', 'row-sub', '앱을 닫으면 바로 도착합니다'));
    test.append(ri, main);
    test.onclick = async () => {
      try {
        await api('/api/push/presence', { body: { endpoint: sub.endpoint, visible: false } });
        await api('/api/push/test', { body: { endpoint: sub.endpoint } });
        toast('보냈습니다');
      } catch (e) {
        toastError(e);
      }
    };
    box.appendChild(test);
  }
}

export async function initPush() {
  if (!supported()) return;
  loadKey().catch(() => {});
  await currentSub().catch(() => null);
  if (sub) {
    // 서버를 옮겼거나 구독 목록이 지워졌어도 다시 맞춘다.
    api('/api/push/subscribe', { body: { subscription: sub.toJSON(), device: deviceName() } }).catch(() => {});
    presence();
  }
  document.addEventListener('visibilitychange', presence);
  setInterval(() => !document.hidden && presence(), 30_000);
}

// 시작 도우미용: 이 기기로 알림을 받고 있는가 (못 켜는 경우 그 이유도)
export async function pushStatus() {
  if (!supported()) return { supported: false, on: false, note: isIOS() && !standalone() ? 'Safari 공유 버튼 → 홈 화면에 추가 로 연 앱에서 켤 수 있어요' : '이 브라우저는 알림을 지원하지 않아요' };
  if (Notification.permission === 'denied') return { supported: true, on: false, denied: true, note: '알림 권한이 꺼져 있어요. 폰 설정 앱 → 알림에서 켜 주세요' };
  const s = await currentSub().catch(() => null);
  const on = s ? !!(await api('/api/push/key?endpoint=' + encodeURIComponent(s.endpoint)).catch(() => ({}))).subscribed : false;
  return { supported: true, on };
}

// 처음 한 번만 켜기를 권한다. iOS 는 버튼을 눌러야 권한을 물을 수 있어 시트로 묻는다.
export function shouldOfferPush() {
  return supported() && Notification.permission === 'default' && !store.get('pushAsked', false);
}
