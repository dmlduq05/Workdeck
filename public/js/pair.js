// 폰 쪽 기기 연결 (/pair?t=…): Safari 확인 → 컴퓨터의 허용 기다리기 → 패스키 만들기 → 홈 화면에 추가 안내.
import { $, el, icon, api, copyText } from './core.js';

const { startRegistration } = window.SimpleWebAuthnBrowser;
const box = $('#pair');
const t = new URLSearchParams(location.search).get('t') || '';

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
// 아이폰의 다른 브라우저·앱 안 브라우저는 홈 화면 앱과 알림을 못 쓴다
const notSafari = isIOS && (/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo|Whale|KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\/|DaumApps|SamsungBrowser/.test(navigator.userAgent) || !/Safari\//.test(navigator.userAgent));
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function screen(iconName, kind, title, text, ...rest) {
  const art = el('div', 'pair-art ' + kind);
  art.append(icon(iconName));
  box.replaceChildren(art, el('h1', 'pair-title', title));
  if (text) box.append(el('p', 'login-sub pair-sub', text));
  box.append(...rest.filter(Boolean));
}

function steps(items) {
  const ol = el('ol', 'pair-steps');
  for (const [ic, b, s] of items) {
    const li = el('li');
    const i = el('span', 'pair-step-icon');
    i.append(icon(ic));
    const m = el('div');
    m.append(el('b', null, b));
    if (s) m.append(el('span', null, s));
    li.append(i, m);
    ol.append(li);
  }
  return ol;
}

const guessName = () => {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || isIOS ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : '내 기기';
  return `${kind} (${new Date().toLocaleDateString('ko-KR')})`;
};

/* ---------- Safari 로 열기 ---------- */

function needSafari() {
  const url = location.href;
  const go = el('a', 'btn primary lg wide', 'Safari 로 열기');
  go.href = 'x-safari-' + url;
  const cp = el('button', 'btn ghost wide');
  cp.append(icon('copy'), '주소 복사');
  cp.onclick = () => copyText(url);
  screen(
    'compass',
    'blue',
    'Safari 로 열어 주세요',
    '홈 화면 앱 설치와 알림은 아이폰의 Safari 에서만 돼요. 아래 버튼을 누르거나, 주소를 복사해 Safari 에 붙여 넣으세요.',
    go,
    cp,
  );
}

/* ---------- 오류 ---------- */

function problem(e) {
  if (e.code === 'not_tailnet') {
    return screen('shield', 'amber', 'Tailscale 을 켜 주세요', e.message, steps([
      ['shield', '폰의 Tailscale 앱을 열고 스위치를 켜요', '"Connected" 가 보여야 해요'],
      ['monitor', '컴퓨터와 같은 계정인지 확인해요', '다른 계정이면 컴퓨터를 찾을 수 없어요'],
      ['check', '컴퓨터 화면의 QR 을 다시 찍어요', ''],
    ]));
  }
  screen('alert', 'amber', e.code === 'expired' || e.code === 'used' || e.code === 'gone' ? 'QR 을 다시 찍어 주세요' : '연결하지 못했어요', e.message);
}

async function call(path, opts) {
  const res = await fetch(path, {
    method: opts ? 'POST' : 'GET',
    headers: opts ? { 'Content-Type': 'application/json' } : {},
    body: opts ? JSON.stringify(opts) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { code: data.code });
  return data;
}

/* ---------- 컴퓨터의 허용 기다리기 → 패스키 ---------- */

function waiting(p) {
  const s = el('div', 'offline-status');
  s.append(el('span', 'spinner'), el('span', null, '컴퓨터의 대답을 기다리는 중…'));
  screen('monitor', 'accent', '컴퓨터에서 [허용] 을 눌러 주세요', `컴퓨터 화면에 "이 기기를 허용할까요?" 가 떴어요. 이 ${p.device} 가 맞으면 [허용] 을 누르세요.`, s);
}

function makePasskey(p) {
  const name = el('input', 'input');
  name.placeholder = '기기 이름 (예: 내 아이폰)';
  name.maxLength = 40;
  name.value = guessName();
  const err = el('p', 'login-error');
  const b = el('button', 'btn primary lg wide');
  b.append(icon('key'), '패스키 만들기');
  b.onclick = async () => {
    b.disabled = true;
    err.textContent = '';
    try {
      const { flow, options } = await api('/api/auth/register/options', { body: { pairId: p.id, pairSecret: p.secret } });
      const response = await startRegistration({ optionsJSON: options });
      await api('/api/auth/register/verify', { body: { flow, response, name: name.value.trim() || guessName(), pairSecret: p.secret } });
      done();
    } catch (e) {
      err.textContent = e.name === 'NotAllowedError' ? '취소했어요. 다시 눌러 주세요.' : e.message;
    }
    b.disabled = false;
  };
  const form = el('div', 'login-form');
  form.append(name, b, el('p', 'hint', 'Face ID(지문)로 이 기기만의 열쇠를 만들어요. 비밀번호는 필요 없어요.'), err);
  screen('check', 'green', '컴퓨터가 허용했어요!', '마지막으로 이 기기의 로그인 열쇠(패스키)를 만들어요.', form);
}

function done() {
  if (standalone) {
    const go = el('a', 'btn primary lg wide', '앱 시작하기');
    go.href = '/';
    return screen('check', 'green', '연결 완료!', '이제 이 기기에서 Workdeck 을 쓸 수 있어요.', go);
  }
  const open = el('a', 'btn ghost wide', '홈 화면에 추가하지 않고 바로 쓰기');
  open.href = '/';
  screen(
    'check',
    'green',
    '연결 완료! 이제 앱으로 만들어요',
    isIOS ? '홈 화면에 추가하면 앱처럼 열리고 알림도 받을 수 있어요.' : '브라우저 메뉴의 "홈 화면에 추가"(앱 설치)로 앱처럼 쓸 수 있어요.',
    steps(
      isIOS
        ? [
            ['share-ios', '아래(아이패드는 위) 공유 버튼을 눌러요', '네모에서 화살표가 나오는 모양'],
            ['plus-sq', '"홈 화면에 추가" 를 눌러요', '안 보이면 목록을 아래로 내려요'],
            ['home', '홈 화면의 아이콘으로 열어요', '처음 한 번 Face ID 로 로그인해요'],
            ['bell', '시작 도우미에서 알림을 켜요', 'Claude 가 일을 마치면 알려 드려요'],
          ]
        : [
            ['plus-sq', '브라우저 메뉴(⋮) → "홈 화면에 추가"', ''],
            ['home', '홈 화면의 아이콘으로 열어요', ''],
            ['bell', '시작 도우미에서 알림을 켜요', ''],
          ],
    ),
    open,
  );
}

/* ---------- 시작 ---------- */

async function run() {
  if (!t) return screen('alert', 'amber', 'QR 로 열어 주세요', '컴퓨터의 "기기 연결" 화면에 나온 QR 을 폰 카메라로 찍으면 이 화면이 열려요.');
  if (notSafari) return needSafari();
  let p;
  try {
    p = await call('/api/pair/start', { t });
  } catch (e) {
    return problem(e);
  }
  for (;;) {
    if (p.state === 'approved') return makePasskey(p);
    if (p.state === 'done') return done();
    if (p.state === 'denied') return screen('x', 'red', '컴퓨터에서 거절했어요', '내 기기가 맞다면 컴퓨터 화면에서 새 QR 을 만들고 다시 찍어 주세요.');
    if (p.state === 'expired') return screen('alert', 'amber', '시간이 지났어요', '컴퓨터 화면에서 새 QR 을 만들고 다시 찍어 주세요.');
    if (!$('.pair-art.accent')) waiting(p);
    await new Promise((r) => setTimeout(r, 1500));
    try {
      p = { ...p, ...(await call(`/api/pair/status?id=${encodeURIComponent(p.id)}&secret=${encodeURIComponent(p.secret)}`)) };
    } catch (e) {
      return problem(e);
    }
  }
}
run();
