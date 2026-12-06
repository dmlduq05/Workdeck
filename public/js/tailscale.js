// 더보기 → Tailscale 연결 방법. 처음 설치하는 사람도 따라 할 수 있게 단계별로 안내하고,
// 로그인한 상태(또는 이 컴퓨터에서 localhost 로 연 경우)에는 지금 연결 상태를 바로 확인해 보여 준다.
// 로그인 화면의 "연결 방법" 버튼도 같은 안내를 덮개 화면으로 연다.
import { $, el, icon, api, toast, copyText, M } from './core.js';
import { registerView, setHeader } from './nav.js';

const OPEN_KEY = 'wd-guide-open';

/* ---------- 작은 조각 ---------- */

// 본문 문자열 안의 `코드` 와 **굵게** 를 그린다 (서버 값은 넣지 않으므로 안전하지만 textContent 로만 만든다)
function rich(text, cls = 'guide-p') {
  const p = el('p', cls);
  for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
    if (!part) continue;
    if (part.startsWith('`')) p.appendChild(el('code', null, part.slice(1, -1)));
    else if (part.startsWith('**')) p.appendChild(el('b', null, part.slice(2, -2)));
    else p.appendChild(document.createTextNode(part));
  }
  return p;
}

function cmd(text) {
  const box = el('div', 'guide-cmd');
  box.appendChild(el('code', null, text));
  const b = el('button', 'icon-btn');
  b.setAttribute('aria-label', '복사');
  b.appendChild(icon('copy'));
  b.onclick = () => copyText(text).then(() => toast('복사했습니다'));
  box.appendChild(b);
  return box;
}

function link(href, label) {
  const a = el('a', 'btn soft sm guide-link');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.append(icon('external'), label);
  return a;
}

function note(text, kind = '') {
  const n = el('div', 'guide-note ' + kind);
  n.append(icon(kind === 'warn' ? 'alert' : 'question'), rich(text, ''));
  return n;
}

// 접었다 펴는 단계 묶음. 펼친 상태는 이 기기에 기억한다.
function section(id, num, title, sub, steps, { open = false } = {}) {
  const saved = JSON.parse(localStorage.getItem(OPEN_KEY) || '{}');
  const isOpen = saved[id] ?? open;
  const card = el('div', 'guide-sec' + (isOpen ? ' open' : ''));
  const head = el('button', 'guide-sec-head');
  const n = el('span', 'guide-sec-num', num);
  const t = el('span', 'guide-sec-title');
  t.append(el('b', null, title), el('span', null, sub));
  head.append(n, t, icon('chevron', 'chev'));
  head.onclick = () => {
    card.classList.toggle('open');
    const s = JSON.parse(localStorage.getItem(OPEN_KEY) || '{}');
    s[id] = card.classList.contains('open');
    localStorage.setItem(OPEN_KEY, JSON.stringify(s));
  };
  const body = el('div', 'guide-sec-body');
  steps.forEach((st, i) => {
    const row = el('div', 'guide-step');
    row.appendChild(el('span', 'guide-step-n', String(i + 1)));
    const main = el('div', 'guide-step-main');
    main.appendChild(el('div', 'guide-step-title', st.title));
    for (const x of st.body) main.appendChild(typeof x === 'string' ? rich(x) : x);
    row.appendChild(main);
    body.appendChild(row);
  });
  card.append(head, body);
  return card;
}

/* ---------- 지금 상태 ---------- */

function statusCard(s) {
  const card = el('div', 'guide-status');
  const top = el('div', 'guide-status-top');
  const allOk = s.checks.every((c) => c.ok !== false);
  const ri = el('span', 'row-icon ' + (allOk ? 'green' : 'amber'));
  ri.appendChild(icon(allOk ? 'check' : 'alert'));
  const t = el('div');
  t.append(el('b', null, allOk ? '연결 준비가 끝났습니다' : '아직 확인할 것이 있습니다'), el('span', null, s.tailnet ? `tailnet: ${s.tailnet}` : 'Tailscale 에 연결되지 않음'));
  top.append(ri, t);
  card.appendChild(top);

  const list = el('div', 'guide-checks');
  for (const c of s.checks) {
    const r = el('div', 'guide-check ' + (c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'na'));
    r.appendChild(el('span', 'guide-check-dot', c.ok === true ? '✓' : c.ok === false ? '✕' : '–'));
    const m = el('span', 'guide-check-main');
    m.appendChild(el('span', null, c.label));
    if (c.detail) m.appendChild(el('small', null, c.detail));
    r.appendChild(m);
    list.appendChild(r);
  }
  card.appendChild(list);

  const addr = s.expectOrigin || (s.origin.startsWith('https://') ? s.origin : '');
  if (addr) {
    card.appendChild(el('div', 'guide-label', '폰에서 열 주소'));
    card.appendChild(cmd(addr));
  }
  if (s.peers?.length) {
    card.appendChild(el('div', 'guide-label', '같은 tailnet 의 기기'));
    const peers = el('div', 'guide-peers');
    for (const p of s.peers.slice(0, 12)) {
      const c = el('span', 'guide-peer' + (p.online ? ' on' : ''));
      c.append(el('i'), el('span', null, p.name), el('small', null, p.os));
      peers.appendChild(c);
    }
    card.appendChild(peers);
  }
  return card;
}

/* ---------- 본문 ---------- */


function guide(addr) {
  const mac = M() === '맥';
  const pc = M();
  const url = addr || `https://<${pc} 이름>.<tailnet 이름>.ts.net`;
  const installer = mac ? '설치.command' : '설치.bat';
  const parts = [];

  const intro = el('div', 'guide-intro');
  parts.push(intro);
  const bi = el('div', 'guide-intro-icon');
  bi.appendChild(icon('shield'));
  intro.append(
    bi,
    el('h2', null, `Tailscale 로 ${pc}와 폰 잇기`),
    rich(`Tailscale 은 내 기기들끼리만 쓰는 **개인 네트워크(tailnet)** 를 만들어 줍니다. ${pc}와 폰에 같은 계정으로 로그인하면, 집 밖에서도 폰에서 ${pc}의 Workdeck 을 열 수 있습니다. 공유기 설정·포트 개방·방화벽 규칙은 필요 없고, tailnet 밖의 사람은 주소를 알아도 들어올 수 없습니다.`),
  );

  parts.push(
    section('pc', '1', `${pc} 준비하기`, mac ? '터미널에 한 줄 · 약 10분' : '설치.bat 더블클릭 · 약 10분', [
      mac
        ? {
            title: '터미널에서 설치 시작',
            body: [
              '받은 Workdeck 폴더를 다운로드 폴더에 풀고, **터미널** 에 아래 한 줄을 붙여 넣습니다. 진행 상황이 `[1/6] Node.js 확인…` 처럼 나오고, 없는 프로그램은 알아서 설치합니다 (Node.js · Claude Code).',
              cmd('bash ~/Downloads/Workdeck*/install.sh'),
              note('**설치.command** 를 더블클릭하면 "악성 코드가 없음을 확인할 수 없습니다" 로 막힐 수 있습니다 (서명 없는 스크립트라 정상). 터미널로 한 번 설치하면 그 뒤로는 더블클릭으로 열립니다. Node.js 를 설치할 때는 맥 **로그인 암호** 를 묻습니다 (입력해도 화면에 안 보이는 게 정상).'),
            ],
          }
        : {
            title: '설치.bat 더블클릭',
            body: [
              '받은 Workdeck 폴더의 **설치.bat** 을 더블클릭합니다. 창에 `[1/6] Node.js 확인…` 처럼 진행 상황이 나오고, 없는 프로그램은 알아서 설치합니다 (Node.js · Claude Code · Tailscale).',
              note('"Windows 의 PC 보호" 창이 뜨면 **추가 정보 → 실행** 을, "이 앱이 디바이스를 변경하도록 허용할까요?" 창이 뜨면 **예** 를 누르세요.'),
            ],
          },
      {
        title: 'Claude 로그인 (건너뛰어도 돼요)',
        body: [`설치 중 **Claude 로그인** 창이 뜨면 Claude 계정(구독)으로 로그인합니다. 지금 건너뛰어도 나중에 앱의 **더보기 → 시작 도우미** 에서 할 수 있습니다.`],
      },
      {
        title: mac ? 'Tailscale 설치·로그인 · HTTPS 켜기' : 'Tailscale 로그인 · HTTPS 켜기',
        body: [
          mac
            ? 'Tailscale 이 없으면 **Mac App Store** 페이지가 열립니다. 설치한 뒤 메뉴 막대의 Tailscale 아이콘 → **Log in** (Google·Microsoft·Apple 등). **이 계정을 폰에서도 똑같이** 씁니다.'
            : '브라우저에 Tailscale 로그인 화면이 뜨면 Google·Microsoft·Apple 등 계정으로 로그인합니다. **이 계정을 폰에서도 똑같이** 씁니다.',
          ...(mac ? [link('https://apps.apple.com/app/tailscale/id1475387142', 'Mac App Store')] : []),
          '처음 한 번은 관리 페이지(DNS)에서 **MagicDNS** 와 **HTTPS Certificates → Enable HTTPS** 를 켜야 합니다. 설치 창이 페이지를 열어 주고, 켜질 때까지 기다립니다.',
          link('https://login.tailscale.com/admin/dns', '관리 페이지 → DNS 열기'),
          note('패스키(Face ID 로그인)와 알림은 https 주소에서만 되므로 꼭 필요합니다.'),
        ],
      },
      {
        title: 'Workdeck 이 열려요',
        body: [
          mac
            ? '설치가 끝나면 **Workdeck** 앱(응용 프로그램 폴더 · Launchpad · 데스크탑)이 열립니다. 이 맥에서는 로그인 없이 바로 씁니다. 폰은 **더보기 → 폰 연결 (QR)** 에서 연결합니다.'
            : '설치가 끝나면 **Workdeck** 창(바탕 화면 · 시작 메뉴 아이콘)이 열립니다. 이 PC 에서는 로그인 없이 바로 씁니다. 폰은 **더보기 → 폰 연결 (QR)** 에서 연결합니다.',
          note('`tailscale funnel` 은 쓰지 마세요. funnel 은 인터넷 전체에 공개합니다.', 'warn'),
        ],
      },
    ], { open: !addr }),
  );

  parts.push(
    section('phone', '2', '아이폰 연결하기', `QR 찍고 ${pc}에서 허용`, [
      {
        title: '폰에 Tailscale 설치 · 같은 계정으로 로그인',
        body: [
          `App Store(안드로이드는 Play 스토어)에서 **Tailscale** 을 설치하고 **${pc}와 같은 계정** 으로 로그인합니다. VPN 구성 추가를 **허용** 하고 가운데 스위치를 켜 **Connected** 로 만듭니다.`,
          link('https://apps.apple.com/app/tailscale/id1470499037', 'App Store'),
          link('https://play.google.com/store/apps/details?id=com.tailscale.ipn', 'Play 스토어'),
          `${pc}의 기기 연결 화면 ② 에 폰이 ✓ 로 나타나면 됩니다.`,
        ],
      },
      {
        title: '카메라로 QR 찍기',
        body: [`${pc}에서 Workdeck 의 **더보기 → 폰 연결 (QR)** 을 엽니다. 폰의 **카메라 앱** 으로 ${pc} 화면의 QR 을 찍고, 위에 뜨는 노란 알림을 누릅니다. **Safari** 로 열립니다 (안드로이드는 Chrome).`],
      },
      {
        title: `${pc}에서 허용 → 패스키 만들기`,
        body: [`${pc} 화면에 **"이 기기를 허용할까요?"** 가 뜨면 **허용** 을 누릅니다. 폰에서 **패스키 만들기** 를 누르고 Face ID(지문)로 확인하면 연결 끝입니다.`],
      },
      {
        title: '홈 화면에 추가 · 알림 켜기',
        body: [
          'Safari 의 **공유 버튼 → 홈 화면에 추가** 를 누르면 앱처럼 쓸 수 있습니다. 아이폰은 **홈 화면 앱에서만** 알림을 받을 수 있습니다.',
          '홈 화면 아이콘으로 열어 Face ID 로 로그인한 뒤, **시작 도우미** 에서 알림을 켜세요.',
          cmd(url),
        ],
      },
    ], { open: !addr }),
  );

  parts.push(
    section('more', '3', '다른 기기 추가하기', '아이패드 · 다른 폰 · 노트북', [
      {
        title: '그 기기에도 Tailscale',
        body: ['새 기기에도 Tailscale 을 설치하고 **같은 계정** 으로 로그인합니다.'],
      },
      {
        title: `${pc}의 기기 연결 화면에서 다시 한 번`,
        body: [
          `${pc}의 Workdeck 에서 **더보기 → 폰 연결 (QR)** 을 열고 새 기기로 QR 을 찍은 뒤 ${pc}에서 **허용** 하면 됩니다. 카메라가 없는 기기는 QR 아래의 주소를 복사해 Safari 로 여세요.`,
          '**같은 Apple ID 의 아이패드·맥** 은 iCloud 키체인으로 패스키가 따라오므로 **패스키로 로그인** 만 눌러도 됩니다.',
        ],
      },
      {
        title: '잃어버린 기기 막기',
        body: ['**더보기 → 등록된 기기** 에서 그 기기를 지우면 모든 로그인이 끊기고 지금 기기만 다시 로그인됩니다. Tailscale 관리 콘솔의 **Machines** 에서도 그 기기를 지우세요.', link('https://login.tailscale.com/admin/machines', '관리 콘솔 → Machines')],
      },
    ]),
  );

  const logDir = mac ? '~/Workdeck/data/' : '%LOCALAPPDATA%\\Programs\\Workdeck\\data\\';
  parts.push(
    section('trouble', '?', '문제 해결', '연결이 안 될 때', [
      {
        title: 'QR 을 찍었더니 Chrome(다른 앱)으로 열려요',
        body: ['화면의 **Safari 로 열기** 버튼을 누르거나, **주소 복사** 후 Safari 주소창에 붙여 넣으세요. 홈 화면 앱과 알림은 아이폰의 Safari 에서만 됩니다.'],
      },
      {
        title: 'QR 을 찍어도 페이지가 안 열려요',
        body: [
          `① 폰의 Tailscale 스위치가 켜져 있는지(**Connected**) ② 폰과 ${pc}가 **같은 계정** 인지 ③ ${pc}의 기기 연결 화면 ① 이 모두 ✓ 인지 확인하세요.`,
          `QR 은 **10분** 동안, **한 기기** 만 쓸 수 있습니다. 만료됐으면 ${pc}에서 **새 QR 만들기** 를 누르세요.`,
        ],
      },
      {
        title: '인증서 오류 · https 주소가 안 열려요',
        body: [
          `관리 콘솔 DNS 에서 **MagicDNS** 와 **HTTPS Certificates** 가 켜져 있는지 확인하고, **${installer}** 를 다시 실행하세요. 처음 열 때는 인증서를 받느라 10~30초 걸릴 수 있습니다.`,
          note(`방화벽 설정은 필요 없습니다. 서버는 ${pc} 안(127.0.0.1)에서만 열리고, 바깥 연결은 Tailscale 이 받아 넘겨 줍니다.`),
        ],
      },
      {
        title: `"${pc}에 연결하는 중" 에서 멈춤`,
        body: mac
          ? [
              '① 폰의 Tailscale 이 켜져 있는지 ② 맥이 **켜져 있고 잠자기** 상태가 아닌지 ③ 메뉴 막대의 Tailscale 이 연결돼 있는지 확인하세요.',
              '**상태 → 잠자기 막기** 를 켜고 전원을 연결해 두면 좋습니다. 덮개를 닫으면(외장 모니터 없이) 그래도 잠듭니다.',
            ]
          : [
              '① 폰의 Tailscale 이 켜져 있는지 ② PC가 **켜져 있고 잠자기** 상태가 아닌지 ③ PC 트레이의 Tailscale 이 연결돼 있는지 ④ PC에 **로그인** 돼 있는지 확인하세요 (서버는 Windows 에 로그인하면 켜집니다).',
              '**상태 → 잠자기 막기** 를 켜 두거나, **설정 → 시스템 → 전원** 에서 절전을 **안 함** 으로 바꾸세요.',
            ],
      },
      {
        title: '접속 주소가 바뀌었어요',
        body: [`패스키는 **접속 주소** 에 묶입니다. ${pc} 이름이나 tailnet 이름이 바뀌었다면 \`data/origin.txt\` 와 \`data/credentials.json\` 을 지우고 **${installer}** 를 다시 실행한 뒤, 기기 연결 화면에서 다시 연결하세요.`],
      },
      ...(mac
        ? [
            {
              title: '맥 화면에 "node 가 … 폴더에 접근하려고 합니다" 창',
              body: [
                'Claude 가 문서·데스크탑·다운로드 폴더에서 일하면 macOS 가 한 번 허락을 묻습니다. 맥 앞에서 **허용** 을 누르세요. 맥 앞에 없을 때 멈추지 않게 하려면 **시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한** 에 node 를 추가합니다.',
                cmd('which node'),
              ],
            },
          ]
        : []),
      {
        title: '알림이 안 와요',
        body: ['아이폰은 iOS 16.4 이상, **홈 화면에 추가한 앱** 에서만 알림이 옵니다. 설정 앱 → 알림 → Workdeck 이 켜져 있는지 보세요. 앱이 화면에 떠 있는 동안에는 알림을 보내지 않습니다.'],
      },
      {
        title: '그래도 안 되면',
        body: [`서버 기록은 Workdeck 설치 폴더의 \`data\` 안 \`server.log\`(서버) · \`service.log\`(자동 실행) 에 있습니다.`, cmd(logDir + 'server.log')],
      },
    ]),
  );
  return parts;
}

async function render(box, { publicMode = false } = {}) {
  let s = null;
  try {
    s = await api(publicMode ? '/api/tailscale/public' : '/api/tailscale', { timeout: 15_000 });
  } catch {}
  const addr = s?.expectOrigin || (s?.origin?.startsWith('https://') ? s.origin : '') || (location.protocol === 'https:' ? location.origin : '');
  const parts = [];
  if (s) {
    parts.push(el('div', 'section-head', '지금 상태'), statusCard(s));
  } else if (location.protocol === 'https:') {
    // 로그인 전, 폰에서 이미 이 주소로 들어왔다면 Tailscale 연결은 된 것이다
    parts.push(note(`지금 이 화면이 보인다면 Tailscale 연결은 잘 된 것입니다. ${M()}의 기기 연결 화면에서 QR 을 찍어 이 기기를 연결하세요.`));
  }
  parts.push(el('div', 'section-head', '연결 방법'), ...guide(addr));
  box.replaceChildren(...parts);
}

registerView('tailscale', {
  enter() {
    setHeader({ actions: [] });
    const box = $('#tailscale');
    if (!box.childNodes.length) box.appendChild(el('p', 'footnote', '불러오는 중…'));
    render(box);
  },
});

// 로그인 화면에서 여는 덮개 화면
export function openGuideOverlay() {
  let ov = $('#guide-overlay');
  if (!ov) {
    ov = el('div', 'guide-overlay');
    ov.id = 'guide-overlay';
    const bar = el('div', 'guide-overlay-bar');
    const close = el('button', 'icon-btn');
    close.setAttribute('aria-label', '닫기');
    close.appendChild(icon('x'));
    close.onclick = () => ov.classList.add('hidden');
    bar.append(el('b', null, 'Tailscale 연결 방법'), close);
    const sc = el('div', 'scroll pad');
    const box = el('div', 'guide');
    sc.appendChild(box);
    ov.append(bar, sc);
    document.body.appendChild(ov);
  }
  ov.classList.remove('hidden');
  render(ov.querySelector('.guide'), { publicMode: true });
}
