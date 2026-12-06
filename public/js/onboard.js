// 온보딩 팝업: 개발자가 아니어도 앱 안에서 Claude Code 설치 → 로그인 → (선택) 폰 연결 → 완료까지 한 번에.
// 처음 열었을 때와 Claude 를 쓸 수 없을 때(설치·로그인이 빠짐) 저절로 뜬다. "나중에"를 누르면 이 기기에서 하루 동안 다시 띄우지 않는다.
// 더보기 › 시작 도우미, Claude 목록의 안내 띠, 대화의 오류 카드에서도 연다.
// 서버: /api/setup/status · claude-install · claude-login(start/code/cancel) · claude-login-window (src/setup.ts). 모양: css/onboard.css
import { el, icon, api, toast, toastError, store, copyText, M } from './core.js';
import { push, goTab } from './nav.js';
import { pushStatus, enablePush } from './push.js';
import { clawd } from './mascot.js';
import { setupStatus, refreshHints } from './setup.js';

const STEPS = [
  ['install', '설치'],
  ['login', '로그인'],
  ['phone', '폰 연결'],
  ['done', '완료'],
];
const LATER_KEY = 'onboardLater';
const DAY = 24 * 60 * 60 * 1000;

// "나중에"를 누른 지 하루가 안 됐으면 저절로 띄우지 않는다 (기기마다 따로)
export const snoozed = () => Date.now() - (store.get(LATER_KEY, 0) || 0) < DAY;

let open = null; // 지금 열린 팝업 { close, go }

// 픽셀 Claude 스티커 (public/emoticons/px-*.png). 그림이 없으면 걷는 마스코트로.
function sticker(name, cls = '') {
  const img = el('img', 'ob-sticker ' + cls);
  img.src = `/emoticons/px-${name}.png`;
  img.alt = '';
  img.onerror = () => img.replaceWith(clawd('ob-clawd'));
  return img;
}

// 작은 축하: 꽃가루가 한 번 터진다 (움직임 줄이기를 켠 기기에서는 생략)
function confetti(host) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = el('div', 'ob-confetti');
  const colors = ['var(--accent)', 'var(--green)', 'var(--amber)', 'var(--violet)', 'var(--blue)'];
  for (let i = 0; i < 26; i++) {
    const p = el('i');
    p.style.setProperty('--x', `${Math.round((Math.random() - 0.5) * 320)}px`);
    p.style.setProperty('--y', `${Math.round(-90 - Math.random() * 150)}px`);
    p.style.setProperty('--r', `${Math.round(Math.random() * 720 - 360)}deg`);
    p.style.setProperty('--d', `${(Math.random() * 0.25).toFixed(2)}s`);
    p.style.setProperty('--c', colors[i % colors.length]);
    box.appendChild(p);
  }
  host.appendChild(box);
  setTimeout(() => box.remove(), 1800);
}

// 고른 걸 다시 고르지 않게 짧은 텍스트 조각들
const planName = (a) => {
  if (!a) return '';
  if (a.method === 'api-key') return 'API 키';
  if (a.method === 'console' || (!a.plan && /console/i.test(a.method))) return 'API (Console)';
  return a.plan ? `Claude ${a.plan[0].toUpperCase()}${a.plan.slice(1)}` : 'Claude 계정';
};
const ver = (v) => (v || '').replace(/\s*\(.*\)/, '');

function codeLine(text) {
  const row = el('div', 'ob-codeline');
  const code = el('code', null, text);
  const b = el('button', 'btn sm soft', '복사');
  b.prepend(icon('copy'));
  b.onclick = () => copyText(text);
  row.append(code, b);
  return row;
}

// 직접 설치하는 법 (자동 설치가 안 될 때)
function manualInstall() {
  const d = el('details', 'ob-manual');
  d.appendChild(el('summary', null, '직접 설치하는 법'));
  const mac = M() === '맥';
  const ol = el('ol', 'ob-steps');
  ol.append(
    el('li', null, mac ? '맥에서 터미널을 열어요 (Spotlight 에서 "터미널" 검색).' : 'PC에서 시작 메뉴를 열고 "PowerShell" 을 검색해 열어요.'),
    el('li', null, '아래 한 줄을 붙여 넣고 Enter 를 눌러요.'),
  );
  d.append(ol, codeLine(mac ? 'curl -fsSL https://claude.ai/install.sh | bash' : 'irm https://claude.ai/install.ps1 | iex'));
  const tail = el('p', 'ob-fine');
  const a = el('a', null, '공식 설치 안내');
  a.href = 'https://docs.claude.com/en/docs/claude-code/setup';
  a.target = '_blank';
  a.rel = 'noopener';
  tail.append('다 되면 아래 "다시 확인"을 눌러요. 더 자세한 건 ', a, ' 를 보세요.');
  d.appendChild(tail);
  return d;
}

function logBox(lines, openNow = false) {
  const d = el('details', 'ob-log');
  d.open = openNow;
  d.appendChild(el('summary', null, '자세히 보기'));
  const pre = el('pre', 'setup-log', (lines || []).join('\n'));
  d.appendChild(pre);
  requestAnimationFrame(() => (pre.scrollTop = pre.scrollHeight));
  return d;
}

/* ---------- 팝업 ---------- */

// step: 'install' | 'login' | 'phone' | 'done' (없으면 아직 안 된 첫 단계)
export async function openOnboarding({ step, status, fresh = false } = {}) {
  if (open) {
    if (step) open.go(step);
    return open.done;
  }
  const back = el('div', 'ob-back');
  const box = el('div', 'ob');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Claude 준비 도우미');
  const top = el('div', 'ob-top');
  const dots = el('ol', 'ob-dots');
  for (const [, label] of STEPS) {
    const li = el('li');
    li.append(el('i'), el('span', null, label));
    dots.appendChild(li);
  }
  const x = el('button', 'icon-btn ob-x');
  x.setAttribute('aria-label', '닫기');
  x.appendChild(icon('x'));
  top.append(dots, x);
  const body = el('div', 'ob-body');
  const foot = el('div', 'ob-foot');
  box.append(top, body, foot);
  back.appendChild(box);
  document.body.appendChild(back);
  requestAnimationFrame(() => requestAnimationFrame(() => back.classList.add('open')));

  let s = status || null; // /api/setup/status
  let cur = '';
  let timer = null; // 지금 단계의 폴링
  let gen = 0; // 단계가 바뀌면 지난 폴링 결과는 버린다
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));

  const stopPoll = () => (clearTimeout(timer), (timer = null));
  const ok = { install: () => s?.claude.installed, login: () => s?.login.loggedIn };
  const blocked = () => !s || !s.claude.installed || !s.login.loggedIn;

  const close = (later = false) => {
    stopPoll();
    gen++;
    if (later && blocked()) store.set(LATER_KEY, Date.now());
    else if (!blocked()) store.set(LATER_KEY, 0);
    document.removeEventListener('keydown', onKey);
    back.classList.remove('open');
    setTimeout(() => back.remove(), 240);
    open = null;
    refreshHints();
    resolveDone();
  };
  const onKey = (e) => e.key === 'Escape' && close(true);
  document.addEventListener('keydown', onKey);
  x.onclick = () => close(true);

  function drawDots() {
    const i = STEPS.findIndex(([k]) => k === cur);
    [...dots.children].forEach((li, k) => {
      const key = STEPS[k][0];
      const passed = key === 'install' ? ok.install() : key === 'login' ? ok.login() : k < i;
      li.className = (k === i ? 'on ' : '') + (passed && k !== i ? 'ok' : '');
      li.firstChild.replaceChildren(passed && k !== i ? icon('check') : '');
    });
  }

  // 단계 화면 한 장: 그림 · 제목 · 글 · 내용 · 아래 버튼들
  function page({ art, title, text, content = [], actions = [] }) {
    const hero = el('div', 'ob-hero');
    if (art) hero.appendChild(art);
    const h = el('h2', null, title);
    h.id = 'ob-title';
    hero.appendChild(h);
    if (text) hero.appendChild(el('p', null, text));
    const card = el('div', 'ob-page');
    card.append(hero, ...content.filter(Boolean));
    body.replaceChildren(card);
    body.scrollTop = 0;
    foot.replaceChildren();
    for (const a of actions.filter(Boolean)) {
      const b = el(a.href ? 'a' : 'button', 'btn lg ' + (a.kind || 'soft') + (a.grow ? ' grow' : ''), a.label);
      if (a.href) Object.assign(b, { href: a.href, target: '_blank', rel: 'noopener' });
      if (a.icon) b.prepend(icon(a.icon));
      if (a.onClick)
        b.onclick = async () => {
          b.disabled = true;
          try {
            await a.onClick();
          } catch (e) {
            toastError(e);
          }
          b.disabled = false;
        };
      foot.appendChild(b);
    }
    return card;
  }
  const later = () => ({ label: blocked() ? '나중에' : '닫기', kind: 'ghost', onClick: () => close(true) });

  async function refreshStatus() {
    s = await setupStatus(true);
    refreshHints(s);
    return s;
  }

  function go(step) {
    stopPoll();
    gen++;
    cur = step;
    drawDots();
    box.dataset.step = step;
    ({ install: stepInstall, login: stepLogin, phone: stepPhone, done: stepDone })[step]();
  }
  const next = (from) => go(STEPS[STEPS.findIndex(([k]) => k === from) + 1][0]);

  /* ----- 1. Claude Code 설치 ----- */
  async function stepInstall(job) {
    const g = gen;
    if (!job) job = await api('/api/setup/claude-install').catch(() => ({ state: 'idle' }));
    if (g !== gen) return;
    if (job.state === 'running') return drawInstall(job, g);
    if (s?.claude.installed) {
      const card = page({
        art: sticker('done'),
        title: 'Claude Code 가 준비돼 있어요',
        text: `${M()}에 Claude Code${s.claude.version ? ' ' + ver(s.claude.version) : ''} 가 설치돼 있어요.`,
        actions: [later(), { label: '다음', kind: 'primary', grow: true, onClick: () => next('install') }],
      });
      if (job.state === 'done' && Date.now() - job.startedAt < 15 * 60_000) confetti(card);
      return;
    }
    if (job.state === 'failed') return drawInstall(job, g);
    page({
      art: sticker('hello'),
      title: 'Claude Code 를 설치할게요',
      text: `Claude 가 ${M()}에서 파일을 읽고 고치려면 "Claude Code" 라는 프로그램이 필요해요. 버튼을 누르면 ${M()}에 알아서 설치해요 (1~3분).`,
      content: [manualInstall()],
      actions: [later(), { label: '설치하기', kind: 'primary', grow: true, icon: 'download', onClick: startInstall }],
    });
  }

  async function startInstall() {
    const j = await api('/api/setup/claude-install', { body: {} });
    if (j.state === 'done') {
      await refreshStatus();
      return go('install');
    }
    drawInstall(j, gen);
  }

  function drawInstall(job, g) {
    if (job.state === 'running') {
      const bar = el('div', 'ob-bar');
      bar.appendChild(el('i'));
      const last = el('div', 'ob-lastline', (job.log || []).at(-1) || '');
      page({
        art: clawd('ob-clawd busy'),
        title: `${M()}에 설치하는 중…`,
        text: '보통 1~3분 걸려요. 이 창을 닫아도 설치는 계속돼요.',
        content: [bar, last, logBox(job.log)],
        actions: [{ label: '닫아 두기', kind: 'ghost', onClick: () => close(false) }],
      });
      timer = setTimeout(async () => {
        const j = await api('/api/setup/claude-install').catch(() => job);
        if (g !== gen) return;
        if (j.state === 'running') return drawInstall(j, g);
        await refreshStatus().catch(() => {});
        if (g !== gen) return;
        if (j.state === 'done') return stepInstall(j);
        drawInstall(j, g);
      }, 1200);
      return;
    }
    // 실패
    const why = el('div', 'ob-note bad');
    why.append(icon('alert'), el('span', null, job.reason || '설치하지 못했어요. 다시 시도해 주세요.'));
    page({
      art: sticker('think'),
      title: '설치하지 못했어요',
      content: [why, manualInstall(), logBox(job.log)],
      actions: [
        { label: '다시 확인', kind: 'soft', onClick: async () => (await refreshStatus(), go('install')) },
        { label: '다시 시도', kind: 'primary', grow: true, icon: 'refresh', onClick: startInstall },
      ],
    });
  }

  /* ----- 2. 로그인 ----- */
  let method = store.get('onboardMethod', 'claudeai');

  async function stepLogin(j) {
    const g = gen;
    if (!s?.claude.installed) {
      return page({
        art: sticker('think'),
        title: '먼저 Claude Code 를 설치해요',
        text: '로그인은 Claude Code 를 설치한 다음에 할 수 있어요.',
        actions: [{ label: '설치 단계로', kind: 'primary', grow: true, onClick: () => go('install') }],
      });
    }
    if (!j) j = await api('/api/setup/claude-login').catch(() => ({ state: 'idle' }));
    if (g !== gen) return;
    if (['starting', 'waiting', 'checking'].includes(j.state)) return drawLogin(j, g);
    if (s.login.loggedIn) return drawLoggedIn(j.state === 'done' && Date.now() - j.startedAt < 15 * 60_000 ? j.account : null);
    if (j.state === 'failed' && Date.now() - j.startedAt < 15 * 60_000) return drawLogin(j, g);
    drawChoose();
  }

  function drawChoose() {
    const opts = el('div', 'ob-choices');
    opts.setAttribute('role', 'radiogroup');
    const sync = () => {
      for (const c of opts.children) c.setAttribute('aria-checked', String(c.dataset.v === method));
    };
    const mk = (value, title, desc, badge) => {
      const b = el('button', 'ob-choice');
      b.setAttribute('role', 'radio');
      b.dataset.v = value;
      const head = el('div', 'ob-choice-title', title);
      if (badge) head.appendChild(el('span', 'pill accent', badge));
      const main = el('span', 'ob-choice-main');
      main.append(head, el('div', 'ob-choice-desc', desc));
      b.append(el('span', 'ob-radio'), main);
      b.onclick = () => {
        method = value;
        store.set('onboardMethod', value);
        sync();
      };
      opts.appendChild(b);
    };
    mk('claudeai', '구독 (Claude Pro · Max)', 'claude.ai 에서 매달 내는 요금제가 있으면 이걸로 해요. 대부분 이거예요.', '추천');
    mk('console', 'API 키 (Console)', '개발자용 Anthropic Console 계정으로, 쓴 만큼 따로 결제해요.');
    sync();
    page({
      art: sticker('hello'),
      title: 'Claude 계정으로 로그인해요',
      text: s.here
        ? `${M()} 브라우저에 로그인 페이지가 열려요. 로그인하고 [승인]만 누르면 끝나요.`
        : '로그인 페이지를 이 기기에서 열어 로그인하고, 나오는 코드를 붙여 넣으면 끝나요.',
      content: [opts],
      actions: [later(), { label: '로그인 시작', kind: 'primary', grow: true, icon: 'key', onClick: startLogin }],
    });
  }

  async function startLogin() {
    const j = await api('/api/setup/claude-login/start', { body: { method } });
    drawLogin(j, gen);
  }

  async function cancelLogin() {
    await api('/api/setup/claude-login/cancel', { body: {} }).catch(() => {});
    drawChoose();
  }

  const left = (j) => {
    const ms = Math.max(0, (j.expiresAt || 0) - Date.now());
    return `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  };

  function drawLogin(j, g) {
    const poll = (ms = 1500) => {
      timer = setTimeout(async () => {
        const n = await api('/api/setup/claude-login').catch(() => null);
        if (g !== gen) return;
        if (!n) return poll(3000);
        if (n.state === 'done') {
          await refreshStatus().catch(() => {});
          if (g !== gen) return;
          return drawLoggedIn(n.account);
        }
        // 입력 중인 코드를 날리지 않게, 상태가 바뀔 때만 다시 그린다 (남은 시간은 그 자리에서)
        if (n.state !== j.state || n.url !== j.url || n.id !== j.id) return drawLogin(n, g);
        const t = body.querySelector('.ob-left');
        if (t) t.textContent = left(n);
        poll();
      }, ms);
    };

    if (j.state === 'starting') {
      page({
        art: clawd('ob-clawd busy'),
        title: '로그인 준비 중…',
        text: '잠깐만요, 로그인 주소를 받아 오고 있어요.',
        actions: [{ label: '취소', kind: 'ghost', onClick: cancelLogin }],
      });
      return poll(800);
    }

    if (j.state === 'failed' || j.state === 'cancelled') {
      const why = el('div', 'ob-note bad');
      why.append(icon('alert'), el('span', null, j.error || '로그인을 마치지 못했어요.'));
      return page({
        art: sticker('think'),
        title: '로그인하지 못했어요',
        content: [why, otherWay(), j.log?.length ? logBox(j.log) : null],
        actions: [later(), { label: '다시 하기', kind: 'primary', grow: true, icon: 'refresh', onClick: () => drawChoose() }],
      });
    }

    // waiting · checking
    const checking = j.state === 'checking';
    const wait = el('div', 'ob-wait');
    wait.append(el('span', 'spinner'), el('span', null, checking ? '코드를 확인하는 중…' : '로그인을 기다리는 중…'));
    if (!checking) wait.append(el('span', 'ob-left', left(j)));

    const steps = el('ol', 'ob-steps big');
    const openBtn = el('a', 'btn primary', j.local ? '로그인 페이지 다시 열기' : '로그인 페이지 열기');
    openBtn.prepend(icon('external'));
    Object.assign(openBtn, { href: j.url || '#', target: '_blank', rel: 'noopener' });
    const copyBtn = el('button', 'btn soft', '주소 복사');
    copyBtn.prepend(icon('copy'));
    copyBtn.onclick = () => copyText(j.url);
    const linkRow = el('div', 'ob-row');
    linkRow.append(openBtn, copyBtn);

    const form = el('form', 'ob-code');
    const input = el('input', 'input');
    Object.assign(input, { placeholder: '코드 붙여 넣기', autocomplete: 'off', spellcheck: false, name: 'code' });
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('aria-label', '로그인 코드');
    const send = el('button', 'btn primary', '확인');
    send.type = 'submit';
    form.append(input, send);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      send.disabled = true;
      try {
        const n = await api('/api/setup/claude-login/code', { body: { code: input.value } });
        stopPoll();
        drawLogin(n, g);
      } catch (err) {
        toastError(err);
        send.disabled = false;
      }
    };
    if (checking) input.disabled = send.disabled = true;

    const li = (title, ...rest) => {
      const x = el('li');
      x.append(el('b', null, title), ...rest);
      return x;
    };
    if (j.local) {
      steps.append(
        li(`${M()} 브라우저에 로그인 페이지가 열렸어요`, el('span', null, '안 보이면 아래 버튼으로 다시 열어요.'), linkRow),
        li('Claude 계정으로 로그인하고 [승인]을 눌러요', el('span', null, '그러면 여기가 저절로 넘어가요.')),
        li('코드가 보이면 붙여 넣어요', el('span', null, '페이지에 코드가 나오면 복사해서 아래에 넣어요.'), form),
      );
    } else {
      steps.append(
        li('로그인 페이지를 열어요', el('span', null, '이 기기 브라우저에서 열려요.'), linkRow),
        li('Claude 계정으로 로그인하고 [승인]을 눌러요', el('span', null, `${M()}에는 아무것도 안 떠도 괜찮아요.`)),
        li('나온 코드를 복사해서 붙여 넣어요', form),
      );
    }
    page({
      art: clawd('ob-clawd'),
      title: j.method === 'console' ? 'Console 계정으로 로그인' : 'Claude 계정으로 로그인',
      content: [steps, wait],
      actions: [{ label: '취소', kind: 'ghost', onClick: cancelLogin }],
    });
    poll();
  }

  // 앱 안 로그인이 안 될 때: 컴퓨터 화면에 로그인 창(PowerShell / 터미널)을 띄운다
  function otherWay() {
    const d = el('details', 'ob-manual');
    d.appendChild(el('summary', null, `다른 방법: ${M()} 화면에서 로그인`));
    d.appendChild(el('p', 'ob-fine', `${M()} 앞에 있다면, ${M()} 화면에 로그인 창을 띄워 브라우저로 로그인할 수도 있어요. 다 되면 여기가 저절로 넘어가요.`));
    const b = el('button', 'btn soft', `${M()}에 로그인 창 띄우기`);
    b.prepend(icon('monitor'));
    b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api('/api/setup/claude-login-window', { body: {} });
        toast(r.message);
        const g = gen;
        const t0 = Date.now();
        const tick = async () => {
          if (g !== gen || Date.now() - t0 > 10 * 60_000) return;
          const n = await refreshStatus().catch(() => null);
          if (g !== gen) return;
          if (n?.login.loggedIn) return drawLoggedIn(n.login);
          timer = setTimeout(tick, 4000);
        };
        timer = setTimeout(tick, 4000);
      } catch (e) {
        toastError(e);
      }
      b.disabled = false;
    };
    d.appendChild(b);
    return d;
  }

  function drawLoggedIn(acc) {
    const a = acc || s.login;
    const who = el('div', 'ob-account');
    const av = el('span', 'ob-avatar', (a.email || 'C')[0].toUpperCase());
    const main = el('div', 'ob-account-main');
    main.append(el('b', null, a.email || '로그인돼 있어요'), el('span', null, planName(a)));
    who.append(av, main);
    const card = page({
      art: sticker(acc ? 'yay' : 'done'),
      title: acc ? '로그인됐어요!' : '이미 로그인돼 있어요',
      text: acc ? '이제 Claude 에게 일을 맡길 수 있어요.' : '',
      content: [who],
      actions: [later(), { label: '다음', kind: 'primary', grow: true, onClick: () => next('login') }],
    });
    if (acc) confetti(card);
  }

  /* ----- 3. 폰에서도 쓰기 (선택) ----- */
  function stepPhone() {
    const ts = s?.tailscale || {};
    const ready = ts.running && ts.https;
    if (!s?.here) {
      return page({
        art: sticker('love'),
        title: '벌써 폰에서 쓰고 있어요',
        text: `지금 이 기기로 ${M()}에 연결돼 있어요. 다른 기기를 더 연결하려면 ${M()}에서 더보기 › 폰 연결(QR)을 열어요.`,
        actions: [{ label: '다음', kind: 'primary', grow: true, onClick: () => next('phone') }],
      });
    }
    const st = el('div', 'ob-note ' + (ready ? 'ok' : ''));
    st.append(icon(ready ? 'check' : 'shield'), el('span', null, ready ? 'Tailscale 이 켜져 있어요. 폰만 연결하면 돼요.' : !ts.installed ? `${M()}에 Tailscale 이 아직 없어요.` : 'Tailscale 연결을 마저 해야 해요.'));
    const why = el('ul', 'ob-bullets');
    why.append(
      el('li', null, `Tailscale 은 내 ${M()}와 폰 사이만 잇는 무료 앱이에요.`),
      el('li', null, '집 밖에서도 폰으로 Claude 에게 일을 시키고, 다 되면 알림을 받아요.'),
      el('li', null, '내 기기끼리만 이어져서 다른 사람은 들어올 수 없어요.'),
    );
    const row = el('div', 'ob-row');
    const guide = el('button', 'btn soft', '연결 방법 보기');
    guide.prepend(icon('shield'));
    guide.onclick = () => (close(false), push('tailscale'));
    const qr = el('a', 'btn soft', '폰 연결 (QR)');
    qr.prepend(icon('grid'));
    Object.assign(qr, { href: '/pair-admin', target: '_blank', rel: 'noopener' });
    row.append(guide, qr);
    page({
      art: sticker('idea'),
      title: '폰에서도 쓰기',
      text: '필요할 때만 해도 돼요. 건너뛰어도 이 컴퓨터에서는 바로 쓸 수 있어요.',
      content: [why, st, row],
      actions: [
        { label: '건너뛰기', kind: 'ghost', onClick: () => next('phone') },
        { label: '다음', kind: 'primary', grow: true, onClick: () => next('phone') },
      ],
    });
  }

  /* ----- 4. 완료 ----- */
  async function stepDone() {
    const g = gen;
    const ready = !blocked();
    const extra = [];
    const ps = await pushStatus().catch(() => null);
    if (g !== gen) return;
    if (ready && ps?.supported && !ps.on && !ps.denied) {
      const b = el('button', 'btn soft wide', '알림도 켜기');
      b.prepend(icon('bell'));
      b.onclick = () => enablePush().then(() => (toast('알림을 켰어요'), b.remove()), toastError);
      extra.push(b);
    }
    const card = page({
      art: sticker(ready ? 'celebrate' : 'think', 'big'),
      title: ready ? '준비 끝!' : '조금 남았어요',
      text: ready ? 'Claude 에게 무엇이든 부탁해 보세요. 파일 정리, 글쓰기, 코드 고치기까지 도와줘요.' : '설치와 로그인을 마쳐야 Claude 를 쓸 수 있어요.',
      content: extra,
      actions: ready
        ? [{ label: '닫기', kind: 'ghost', onClick: () => close(false) }, { label: '새 세션 시작하기', kind: 'primary', grow: true, icon: 'plus', onClick: newSession }]
        : [{ label: '돌아가기', kind: 'primary', grow: true, onClick: () => go(s?.claude.installed ? 'login' : 'install') }],
    });
    if (ready) confetti(card);
  }

  async function newSession() {
    close(false);
    goTab('claude');
    const { openChat } = await import('./claude.js');
    openChat({});
  }

  open = { go, done, close };
  // 처음 단계 고르기: 진행 중인 설치·로그인이 있으면 그 자리, 아니면 아직 안 된 첫 단계
  page({ art: clawd('ob-clawd busy'), title: '확인하는 중…', text: `${M()}의 Claude 상태를 보고 있어요.` });
  try {
    if (!s) await refreshStatus();
  } catch (e) {
    page({ art: sticker('think'), title: '상태를 확인하지 못했어요', text: e.message, actions: [{ label: '닫기', kind: 'ghost', onClick: () => close(false) }] });
    return done;
  }
  const [ij, lj] = await Promise.all([api('/api/setup/claude-install').catch(() => null), api('/api/setup/claude-login').catch(() => null)]);
  if (!open) return done;
  const auto = ij?.state === 'running' ? 'install' : ['starting', 'waiting', 'checking'].includes(lj?.state) ? 'login' : !s.claude.installed ? 'install' : !s.login.loggedIn ? 'login' : fresh ? 'phone' : 'done';
  go(step && !(step === 'login' && !s.claude.installed) ? step : auto);
  return done;
}

export const onboardingOpen = () => !!open;
