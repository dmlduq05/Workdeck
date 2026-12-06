import { $, api, toastError, confirmSheet, store, M } from './core.js';
import { initNav, goTab } from './nav.js';
import { initClaude, onEvent, onReconnect, loadLive, openSession, resyncChat } from './claude.js';
import { initPc } from './pc.js';
import { initShare, openShared } from './share.js';
import { initNews, openNews } from './news.js';
import { initHome } from './home.js';
import { initPlanner, openPlan } from './planner.js';
import { initNotes } from './notes.js';
import './usage.js';
import { initPush, enablePush, shouldOfferPush } from './push.js';
import { openGuideOverlay } from './tailscale.js';
import { onboard } from './setup.js';
import { initUpdate } from './update.js';
import { initAppearance } from './appearance.js';
import { initSprites } from './sprites.js';
import { initSidebar } from './sidebar.js';
import { initPalette } from './palette.js';
import { initKeys } from './keys.js';
import { onSoundEvent, quietFor } from './sounds.js';

const { startRegistration, startAuthentication } = window.SimpleWebAuthnBrowser;

/* ---------- 로그인 ---------- */

async function showLogin() {
  es?.close();
  es = null;
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  const st = await api('/api/auth/state').catch(() => ({ hasCredentials: true }));
  $('#setup').classList.toggle('hidden', st.hasCredentials);
  $('#signin').classList.toggle('hidden', !st.hasCredentials);
  // 이 컴퓨터 자신(127.0.0.1)에서는 패스키 대신 Workdeck 바로 가기로 들어온다
  if (IS_LOCAL && !$('#local-hint')) {
    const p = document.createElement('p');
    p.id = 'local-hint';
    p.className = 'footnote';
    p.textContent =
      M() === '맥'
        ? '이 맥에서는 Launchpad(또는 응용 프로그램 폴더)의 "Workdeck" 앱으로 열면 로그인 없이 바로 들어옵니다.'
        : '이 PC 에서는 바탕 화면이나 시작 메뉴의 "Workdeck" 아이콘으로 열면 로그인 없이 바로 들어옵니다.';
    $('#login .login-inner')?.appendChild(p);
  }
}

// 로그인한 기기에서 "이 기기로 패스키 추가" (새 기기 등록은 컴퓨터의 기기 연결 화면 → /pair 에서 한다)
async function register() {
  const { flow, options } = await api('/api/auth/register/options', { body: {} });
  const response = await startRegistration({ optionsJSON: options });
  const name = guessDevice();
  await api('/api/auth/register/verify', { body: { flow, response, name } });
}

function guessDevice() {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows PC' : /Mac/.test(ua) ? 'Mac' : '내 기기';
  return `${kind} (${new Date().toLocaleDateString('ko-KR')})`;
}

async function withBusy(btn, fn) {
  $('#login-error').textContent = '';
  btn.disabled = true;
  try {
    await fn();
    enterApp();
  } catch (e) {
    $('#login-error').textContent = e.name === 'NotAllowedError' ? '취소했습니다' : e.message;
  }
  btn.disabled = false;
}

$('#btn-login').onclick = (e) =>
  withBusy(e.currentTarget, async () => {
    const { flow, options } = await api('/api/auth/login/options', { body: {} });
    const response = await startAuthentication({ optionsJSON: options });
    await api('/api/auth/login/verify', { body: { flow, response } });
  });

window.addEventListener('auth-required', showLogin);

/* ---------- 실시간 연결 ---------- */

let es = null;
let everOpened = false;
// 마지막으로 받은 이벤트 번호와 서버 실행 ID. 다시 붙을 때 그 뒤의 이벤트를 서버가 다시 보내 준다.
let lastSeq = 0;
let serverBoot = '';

function connectEvents() {
  es?.close();
  const q = lastSeq ? `?since=${lastSeq}&boot=${encodeURIComponent(serverBoot)}` : '';
  es = new EventSource('/api/claude/events' + q);
  es.onopen = () => {
    quietFor(2500); // 다시 붙으면 지난 이벤트가 한꺼번에 다시 온다 — 그 소리는 내지 않는다
    $('#conn').classList.add('on');
    $('#offline-bar').classList.add('hidden');
    if (everOpened) onReconnect();
    everOpened = true;
  };
  es.onerror = async () => {
    $('#conn').classList.remove('on');
    // 로그인이 만료되면 EventSource 는 조용히 재시도만 하므로 직접 확인한다.
    const st = await authState().catch(() => null);
    if (st && !st.authed) return showLogin();
    // 컴퓨터에 닿지 않으면 위에 띠를 띄운다. EventSource 가 알아서 다시 붙으면 onopen 에서 내린다.
    if (!st) $('#offline-bar').classList.remove('hidden');
  };
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'hello') {
      if (ev.boot !== serverBoot) lastSeq = 0; // 서버가 다시 켜졌다 (번호가 처음부터 다시 시작)
      serverBoot = ev.boot;
      return;
    }
    if (m.lastEventId) lastSeq = Math.max(lastSeq, Number(m.lastEventId) || 0);
    // 놓친 이벤트를 다 이어 줄 수 없을 때: 보고 있는 대화를 기록에서 다시 그린다
    if (ev.type === 'resync') return resyncChat();
    // 할 일·일정·노트가 바뀜 → planner.js 가 다시 받는다
    if (ev.type === 'planner') return window.dispatchEvent(new Event('pcr-planner'));
    onSoundEvent(ev); // 알림 소리 (js/sounds.js)
    onEvent(ev);
    window.dispatchEvent(new CustomEvent('pcr-event', { detail: ev })); // 사이드바 '지금' 칸 (js/sidebar.js)
  };
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('#app').classList.contains('hidden')) return;
  // iOS 는 앱을 내린 동안 연결을 얼려 두고, 돌아와도 열린 것처럼 보이지만 아무것도 오지 않는 경우가 있다.
  // 항상 새로 붙고, 그동안 놓친 이벤트는 서버가 번호를 보고 다시 보낸다.
  if (es) connectEvents();
  loadLive();
});

/* ---------- 시작 ---------- */

let started = false;

async function enterApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  connectEvents();
  if (!started) {
    started = true;
    const cfg = await api('/api/claude/config').catch(() => ({}));
    if (cfg.platform) document.documentElement.dataset.platform = cfg.platform;
    initClaude({ defaultCwd: cfg.defaultCwd });
    // 화면 문제를 원격으로 진단할 수 있게 크기 정보를 함께 보여 준다.
    $('#about').textContent = (cfg.hostname ? `${cfg.hostname} 에 연결됨` : '') + ` · 화면 ${innerWidth}×${innerHeight} (${document.documentElement.dataset.vh || 'browser'})`;
    // 알림을 눌러 열었으면 그 세션으로 바로 간다. 아니면 홈에서 시작.
    const qs = new URLSearchParams(location.search);
    const sid = qs.get('session');
    goTab(sid ? 'claude' : 'home');
    initPush();
    const shared = qs.get('share');
    const news = qs.get('news');
    const tab = qs.get('tab');
    if (sid || shared || news || tab) history.replaceState(null, '', '/');
    if (sid) openSession(sid);
    else if (shared) openShared(shared);
    else if (news) openNews(news);
    else if (tab) openTab(tab, qs);
    // 처음이거나 Claude 설치·로그인이 빠졌으면 온보딩 팝업부터 (setup.js onboard → onboard.js, 마지막 단계에 알림 켜기도 있다)
    else onboard().then((shown) => shown || offerPush());
    // 새 버전이 있으면 알림 팝업 (소개·도우미·다른 시트가 닫힌 뒤). 업데이트 뒤 다시 열렸으면 축하 팝업.
    initUpdate();
  }
}

async function offerPush() {
  if (!shouldOfferPush()) return;
  // iOS 는 사용자가 버튼을 눌러야 권한을 물을 수 있어서 먼저 시트로 확인을 받는다.
  if (await confirmSheet('알림 받기', 'Claude 가 작업을 마치거나 질문하면 폰으로 알려 드릴게요. 앱을 닫아 두어도 옵니다.', { ok: '알림 켜기' })) {
    enablePush().catch(toastError);
  } else store.set('pushAsked', true);
}

// 앱이 열린 상태에서 알림을 누르면 서비스 워커가 알려 준다.
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type !== 'open') return;
  const qs = new URL(e.data.url, location.origin).searchParams;
  if (!started) return;
  if (qs.get('session')) openSession(qs.get('session'));
  else if (qs.get('share')) openShared(qs.get('share'));
  else if (qs.get('news')) openNews(qs.get('news'));
  else if (qs.get('tab')) openTab(qs.get('tab'), qs);
});

// 딥 링크 /?tab=<탭> (일정 알림은 /?tab=plan&date=YYYY-MM-DD)
function openTab(tab, qs) {
  if (tab === 'plan') openPlan(qs.get('date'));
  else if (document.querySelector(`.tabbar button[data-tab="${CSS.escape(tab)}"]`)) goTab(tab);
}

$('#btn-logout').onclick = async () => {
  if (!(await confirmSheet('로그아웃', '다시 들어오려면 패스키가 필요합니다.', { ok: '로그아웃', danger: true }))) return;
  await api('/api/auth/logout', { body: {} }).catch(toastError);
  showLogin();
};

function initTheme() {
  const buttons = [...document.querySelectorAll('[data-theme-pref]')];
  const draw = () => buttons.forEach((b) => b.classList.toggle('active', b.dataset.themePref === window.pcrTheme.get()));
  buttons.forEach((b) => {
    b.onclick = () => {
      window.pcrTheme.set(b.dataset.themePref);
      draw();
    };
  });
  draw();
}

initNav();
initPc({ register });
initAppearance();
initSidebar();
initPalette();
initKeys();
initSprites();
fitToKeyboard();

// iOS 홈 화면 앱은 화면 키보드가 올라와도 화면 크기가 줄지 않고 아래를 덮는다 (입력창이 키보드 뒤로 숨음).
// 키보드가 떠 있는 동안 앱을 실제로 보이는 영역(visualViewport)에 맞춘다.
function fitToKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const app = $('#app');
  let raf = 0;
  const apply = () => {
    raf = 0;
    const open = window.innerHeight - vv.height > 120; // 120px 넘게 가려지면 키보드
    document.documentElement.classList.toggle('kb-open', open);
    if (open) {
      // 글자 크기 설정(html zoom)만큼 나눠야 실제 보이는 영역과 맞는다
      const z = parseFloat(document.documentElement.style.zoom) || 1;
      app.style.top = vv.offsetTop / z + 'px';
      app.style.height = vv.height / z + 'px';
      app.style.bottom = 'auto';
    } else {
      app.style.top = app.style.height = app.style.bottom = '';
    }
    // 키보드가 열릴 때 대화가 맨 아래 근처였으면 계속 맨 아래가 보이게
    const chat = $('#chat');
    if (open && chat && chat.scrollHeight - chat.scrollTop - chat.clientHeight < 200) chat.scrollTop = chat.scrollHeight;
  };
  const schedule = () => raf || (raf = requestAnimationFrame(apply));
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
}
initShare();
initNews();
initHome();
initPlanner();
initNotes();
initTheme();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

/* ---------- 컴퓨터 연결 확인 ---------- */

// 서버(컴퓨터)에 닿는지 확인한다. Tailscale 은 컴퓨터 쪽 서버가 꺼져 있으면 502 를 돌려준다.
async function authState() {
  const res = await fetch('/api/auth/state', { credentials: 'same-origin', cache: 'no-store' });
  if (res.status >= 500) throw new Error('server ' + res.status);
  return res.json();
}

// 연결 방법 안내 (로그인 화면·연결 중 화면의 버튼)
document.querySelectorAll('[data-guide]').forEach((b) => (b.onclick = openGuideOverlay));

// 이 컴퓨터 자신에서 연 화면 (Workdeck 바로 가기): 폰 연결(QR) 메뉴를 보여 준다
const IS_LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname);
if (IS_LOCAL) $('#pair-admin-row')?.classList.remove('hidden');

// 어느 컴퓨터(Windows/macOS)에서 도는지 먼저 안다 — 화면 글의 "PC"/"맥" (로그인 없이 되는 /api/version)
fetch('/api/version', { cache: 'no-store' })
  .then((r) => r.json())
  .then((v) => v.platform && (document.documentElement.dataset.platform = v.platform))
  .catch(() => {});

// 첫 화면: 컴퓨터가 켜지는 중이면 로그인 화면 대신 "연결하는 중" 을 보여 주고 계속 다시 시도한다.
async function boot() {
  let tries = 0;
  let wake = null;
  $('#offline-retry').onclick = () => wake?.();
  for (;;) {
    try {
      const st = await authState();
      $('#offline').classList.add('hidden');
      if (st.authed) enterApp();
      else showLogin();
      return;
    } catch {
      tries++;
      $('#offline').classList.remove('hidden');
      $('#login').classList.add('hidden');
      $('#app').classList.add('hidden');
      $('#offline-msg').textContent = tries === 1 ? '다시 연결하는 중…' : `다시 연결하는 중… (${tries}번째)`;
      await new Promise((r) => {
        wake = r;
        setTimeout(r, Math.min(10_000, 2000 + tries * 500));
      });
    }
  }
}
boot();
