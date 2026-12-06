// 시작 도우미: 처음 쓰는 사람이 무엇이 준비됐고 무엇이 남았는지 한눈에 보고, 버튼 하나로 채우게 한다.
// 더보기 맨 위에서 열고, 처음 로그인했을 때와 Claude 설치·로그인이 빠졌을 때는 저절로 연다.
// 처음 한 번은 앱 소개(3장)를 먼저 보여 준다.
import { $, el, icon, api, toast, toastError, store, sheet, closeSheet, M } from './core.js';
import { registerView, setHeader, push, goTab, currentView } from './nav.js';
import { pushStatus, enablePush } from './push.js';

let cache = null; // { at, p }
export function setupStatus(force = false) {
  if (force || !cache || Date.now() - cache.at > 5000) {
    const p = api('/api/setup/status', { timeout: 40_000 });
    cache = { at: Date.now(), p };
    p.catch(() => (cache = null));
  }
  return cache.p;
}

// 이게 빠지면 Claude 를 쓸 수 없다
const critical = (s) => [!s.claude.installed && 'claude', !s.login.loggedIn && 'login'].filter(Boolean);

/* ---------- 설치·로그인 (Claude 대화의 오류 카드에서도 쓴다) ---------- */

// 이 컴퓨터에 Claude Code 를 설치하고 진행 상황을 시트에 보여 준다.
export async function installSheet() {
  const body = el('div', 'setup-job');
  const state = el('div', 'setup-job-state');
  const log = el('pre', 'setup-log');
  body.append(state, log);
  const draw = (j) => {
    const done = j.state === 'done';
    const failed = j.state === 'failed';
    state.replaceChildren(
      done ? icon('check') : failed ? icon('alert') : el('span', 'spinner'),
      el('span', null, done ? '설치를 마쳤어요! 이제 로그인만 하면 돼요.' : failed ? '설치하지 못했어요.' : `${M()}에 설치하는 중… (1~3분)`),
    );
    state.className = 'setup-job-state ' + (done ? 'ok' : failed ? 'bad' : '');
    log.textContent = (j.log || []).join('\n');
    log.scrollTop = log.scrollHeight;
  };
  let j;
  try {
    j = await api('/api/setup/claude-install', { body: {} });
  } catch (e) {
    return toastError(e);
  }
  draw(j);
  const poll = setInterval(async () => {
    if (!body.isConnected) return clearInterval(poll);
    j = await api('/api/setup/claude-install').catch(() => j);
    draw(j);
    if (j.state !== 'running') {
      clearInterval(poll);
      setupStatus(true).then(refreshAll, () => {});
    }
  }, 1500);
  const v = await sheet({
    title: 'Claude Code 설치',
    message: `공식 설치 프로그램을 ${M()}에서 실행해요. 이 창을 닫아도 설치는 계속돼요.`,
    body,
    actions: [{ label: '닫기', kind: 'soft', value: 'close' }, { label: '로그인하기', kind: 'primary', value: 'login' }],
  });
  clearInterval(poll);
  if (v === 'login') loginSheet();
}

// 컴퓨터 화면에 로그인 창을 띄우고, 로그인될 때까지 지켜본다 (최대 10분).
export async function loginSheet() {
  let r;
  try {
    r = await api('/api/setup/claude-login', { body: {} });
  } catch (e) {
    return toastError(e);
  }
  const body = el('div', 'setup-job');
  const state = el('div', 'setup-job-state');
  state.append(el('span', 'spinner'), el('span', null, '로그인을 기다리는 중…'));
  const steps = el('ol', 'setup-steps');
  for (const t of [`${M()} 화면에 "Claude 로그인" 창이 떴어요`, `곧 ${M()} 브라우저가 열려요. Claude 계정으로 로그인하세요`, '"Authorize(허용)" 를 누르면 끝! 여기에 ✓ 가 뜨면 창을 닫으세요']) steps.appendChild(el('li', null, t));
  body.append(steps, state);
  const started = Date.now();
  const poll = setInterval(async () => {
    if (!body.isConnected || Date.now() - started > 10 * 60_000) return clearInterval(poll);
    const s = await setupStatus(true).catch(() => null);
    if (s?.login.loggedIn) {
      clearInterval(poll);
      state.className = 'setup-job-state ok';
      state.replaceChildren(icon('check'), el('span', null, '로그인됐어요! 이제 Claude 를 쓸 수 있어요.'));
      refreshAll(s);
      setTimeout(() => body.isConnected && closeSheet(), 1600);
    }
  }, 4000);
  await sheet({ title: `${M()} 화면을 확인하세요`, message: r.message, body, actions: [{ label: '닫기', kind: 'soft', value: null }] });
  clearInterval(poll);
}

/* ---------- 체크리스트 화면 ---------- */

function item({ state, iconName, color, title, desc, action, actionLabel = '지금 하기', optional = false, must = false, extra }) {
  const box = el('div', 'setup-item ' + state);
  const mark = el('span', 'setup-mark');
  mark.appendChild(state === 'ok' ? icon('check') : state === 'bad' ? el('b', null, '!') : el('b', null, '–'));
  const ri = el('span', 'row-icon ' + color);
  ri.appendChild(icon(iconName));
  const main = el('div', 'setup-main');
  const t = el('div', 'setup-title', title);
  if (optional) t.appendChild(el('span', 'pill idle', '선택'));
  main.append(t, el('div', 'setup-desc', desc));
  if (extra) main.appendChild(extra);
  if (state !== 'ok' && action) {
    // Claude 를 쓰는 데 꼭 필요한 것만 눈에 띄는 버튼으로
    const b = el('button', 'btn setup-go ' + (must ? 'primary' : 'soft'), actionLabel);
    b.onclick = async () => {
      b.disabled = true;
      try {
        await action();
      } catch (e) {
        toastError(e);
      }
      b.disabled = false;
    };
    main.appendChild(b);
  }
  box.append(ri, main, mark);
  return box;
}

async function render(force = false) {
  const box = $('#setup-guide');
  if (!box.childNodes.length) box.appendChild(el('p', 'footnote', '확인하는 중…'));
  let s, ps;
  try {
    [s, ps] = await Promise.all([setupStatus(force), pushStatus().catch(() => ({ supported: false, on: false }))]);
  } catch (e) {
    box.replaceChildren(el('p', 'footnote', '상태를 확인하지 못했어요: ' + e.message));
    return;
  }
  const missing = critical(s);
  const todo = missing.length + (s.tailscale.running && s.tailscale.https ? 0 : 1) + (ps.on || !ps.supported ? 0 : 1);

  const head = el('div', 'setup-hero' + (missing.length ? ' warn' : ''));
  const hi = el('div', 'setup-hero-icon');
  hi.appendChild(icon(todo ? 'list' : 'check'));
  head.append(
    hi,
    el('h2', null, todo ? `${todo}가지만 더 하면 돼요` : '준비 완료!'),
    el('p', null, missing.length ? `Claude 를 쓰려면 아래 ! 표시를 먼저 해결하세요. 버튼을 누르면 ${M()}에서 바로 진행돼요.` : todo ? '지금도 쓸 수 있어요. 남은 것도 해 두면 더 편해요.' : '모든 준비가 끝났어요. Claude 탭에서 새 세션을 시작해 보세요.'),
  );

  const list = el('div', 'setup-list');
  list.append(
    item({
      state: s.node.ok ? 'ok' : 'bad',
      iconName: 'monitor',
      color: 'blue',
      title: `${M()} 서버`,
      desc: s.node.ok ? `켜져 있어요 · Node ${s.node.version}` : `Node ${s.node.version} 은 너무 오래됐어요. ${M()}에서 설치 파일을 다시 실행하세요.`,
    }),
    item({
      state: s.claude.installed ? 'ok' : 'bad',
      iconName: 'spark',
      color: 'accent',
      title: 'Claude Code 설치',
      desc: s.claude.installed ? `설치돼 있어요${s.claude.version ? ' · ' + s.claude.version.replace(/\s*\(.*\)/, '') : ''}` : `Claude 가 ${M()}에서 일하려면 필요해요. 누르면 ${M()}에 바로 설치해요 (1~3분).`,
      action: installSheet,
      actionLabel: '지금 설치하기',
      must: true,
    }),
    item({
      state: s.login.loggedIn ? 'ok' : 'bad',
      iconName: 'key',
      color: 'green',
      title: 'Claude 로그인',
      desc: s.login.loggedIn
        ? s.login.email ? `${s.login.email} 계정으로 로그인됐어요` : '로그인돼 있어요'
        : s.claude.installed ? `${M()} 화면에 로그인 창을 띄워요. ${M()} 앞에서 브라우저로 Claude 계정에 로그인하세요.` : '먼저 위에서 Claude Code 를 설치하세요.',
      action: s.claude.installed ? loginSheet : null,
      actionLabel: `${M()}에서 로그인하기`,
      must: true,
    }),
    item({
      state: s.tailscale.running && s.tailscale.https ? 'ok' : 'bad',
      iconName: 'shield',
      color: 'blue',
      title: '밖에서도 연결 (Tailscale)',
      desc: s.tailscale.running && s.tailscale.https
        ? '집 밖에서도 폰으로 안전하게 들어올 수 있어요'
        : !s.tailscale.installed ? `${M()}에 Tailscale 이 없어요. 연결 방법을 따라 설치하세요.` : !s.tailscale.running ? `${M()}의 Tailscale 이 꺼져 있거나 로그인이 필요해요.` : 'HTTPS 주소가 아직 없어요. 연결 방법의 3단계를 확인하세요.',
      action: () => push('tailscale'),
      actionLabel: '연결 방법 보기',
    }),
    item({
      state: ps.on ? 'ok' : ps.supported ? 'bad' : 'na',
      iconName: 'bell',
      color: 'amber',
      title: '이 기기로 알림 받기',
      desc: ps.on ? 'Claude 가 일을 마치면 폰으로 알려 드려요' : ps.note || 'Claude 가 일을 마치거나 질문하면 폰으로 알려 드려요.',
      action: ps.supported && !ps.denied ? () => enablePush().then(() => (toast('알림을 켰습니다'), render(true))) : null,
      actionLabel: '알림 켜기',
    }),
    item({
      state: s.news.configured ? 'ok' : 'na',
      iconName: 'news',
      color: 'violet',
      title: '맞춤 뉴스',
      optional: true,
      desc: s.news.configured ? '매일 정한 시각에 브리핑을 받아요' : '관심 주제를 고르면 매일 Claude 가 소식을 정리해 드려요.',
      action: () => goTab('news'),
      actionLabel: '주제 고르기',
    }),
  );

  const again = el('button', 'btn ghost wide', '앱 소개 다시 보기');
  again.onclick = () => openWelcome();
  const parts = [head, list, again];
  if (s.fake) parts.push(el('p', 'footnote', `테스트 모드 (${s.fake}) · 실제로 설치·로그인하지 않습니다`));
  box.replaceChildren(...parts);
}

registerView('setup', {
  enter() {
    setHeader({ actions: [] });
    render(true);
  },
});

/* ---------- 더보기 줄 · Claude 목록 띠 ---------- */

// 상태가 바뀌면 열려 있는 화면들을 다시 그린다
function refreshAll(s) {
  if (currentView() === 'setup') render();
  if (s) drawHints(s);
}

function drawHints(s) {
  const n = critical(s).length;
  const badge = $('#setup-badge');
  badge.textContent = n ? '!' : '';
  badge.classList.toggle('hidden', !n);
  $('#setup-sub').textContent = n ? (s.claude.installed ? 'Claude 로그인이 필요해요' : 'Claude 설치가 필요해요') : 'Claude 설치·로그인, 연결, 알림 준비 상태';
  const ban = $('#setup-banner');
  ban.replaceChildren();
  if (!n) return;
  const b = el('button', 'banner warn setup-banner');
  const ri = el('span', 'row-icon');
  ri.appendChild(icon('alert'));
  const main = el('div', 'banner-main');
  main.append(
    el('div', 'banner-title', s.claude.installed ? 'Claude 로그인이 필요해요' : 'Claude 가 아직 설치되지 않았어요'),
    el('div', null, `탭하면 시작 도우미가 ${M()}에서 바로 해결해 드려요`),
  );
  b.append(ri, main);
  b.onclick = () => push('setup');
  ban.appendChild(b);
}

/* ---------- 앱 소개 (처음 한 번) ---------- */

const SLIDES = () => [
  ['spark', 'accent', '폰으로 Claude 에게 일 맡기기', `${M()}에 있는 Claude 에게 말로 부탁하세요. 파일을 읽고, 고치고, 정리까지 해 줘요. 다 되면 알림으로 알려 드려요.`],
  ['news', 'violet', '매일 맞춤 뉴스', '관심 주제를 골라 두면 Claude 가 하루치 소식을 짧게 정리해 드려요.'],
  ['calendar', 'green', '일정·할 일·노트', '오늘 일정과 할 일, 메모를 한곳에서. 폰과 컴퓨터에서 똑같이 보여요.'],
  ['activity', 'accent', `${M()} 상태 한눈에`, 'CPU·메모리·배터리를 보고, 잠자기 막기나 화면 끄기도 폰에서 할 수 있어요.'],
];

export function openWelcome() {
  return new Promise((resolve) => {
    const ov = el('div', 'welcome');
    const skip = el('button', 'welcome-skip', '건너뛰기');
    const track = el('div', 'welcome-track');
    const slides = SLIDES();
    for (const [ic, color, title, text] of slides) {
      const s = el('div', 'welcome-slide');
      const art = el('div', 'welcome-art ' + color);
      art.appendChild(icon(ic));
      s.append(art, el('h2', null, title), el('p', null, text));
      track.appendChild(s);
    }
    const dots = el('div', 'welcome-dots');
    slides.forEach(() => dots.appendChild(el('i')));
    const next = el('button', 'btn primary lg wide');
    const foot = el('div', 'welcome-foot');
    foot.append(dots, next);
    ov.append(skip, track, foot);
    document.body.appendChild(ov);
    const idx = () => Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    const draw = () => {
      const i = idx();
      [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
      next.textContent = i === slides.length - 1 ? '시작하기' : '다음';
    };
    const close = () => {
      store.set('welcomed', true);
      ov.classList.add('out');
      setTimeout(() => ov.remove(), 220);
      resolve();
    };
    track.addEventListener('scroll', () => requestAnimationFrame(draw), { passive: true });
    next.onclick = () => {
      const i = idx();
      if (i >= slides.length - 1) return close();
      track.scrollTo({ left: (i + 1) * track.clientWidth, behavior: 'smooth' });
    };
    skip.onclick = close;
    draw();
  });
}

/* ---------- 시작할 때 ---------- */

// 처음이면 소개 → 도우미. 그 뒤에도 Claude 설치·로그인이 빠져 있으면 도우미를 연다. 도우미를 열었으면 true.
export async function onboard({ fresh = false } = {}) {
  if (!store.get('welcomed', false)) {
    await openWelcome();
    fresh = true;
  }
  const s = await setupStatus().catch(() => null);
  if (s) drawHints(s);
  if (fresh || (s && critical(s).length)) {
    push('setup');
    return true;
  }
  return false;
}
