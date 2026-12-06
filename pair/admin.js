// 컴퓨터 쪽 기기 연결 화면: ① 이 컴퓨터의 Tailscale ② 폰의 Tailscale ③ QR → 폰이 찍으면 [허용] / [거절].
// 2초마다 상태를 받아 바뀐 부분만 다시 그린다.
import { $, el, icon, toast, copyText } from '/js/core.js';

const NS = 'http://www.w3.org/2000/svg';

async function call(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function stepHead(n, title, sub, state) {
  const h = el('div', 'pa-step-head');
  const num = el('span', 'pa-num ' + (state || ''));
  num.append(state === 'ok' ? icon('check') : document.createTextNode(String(n)));
  const t = el('div');
  t.append(el('h2', null, title), el('p', null, sub));
  h.append(num, t);
  return h;
}

function check(ok, label, detail) {
  const r = el('div', 'pa-check ' + (ok === true ? 'ok' : ok === false ? 'bad' : 'na'));
  const dot = el('span', 'pa-dot');
  dot.append(ok === true ? icon('check') : ok === false ? icon('x') : document.createTextNode('–'));
  const m = el('div');
  m.append(el('b', null, label));
  if (detail) m.append(el('small', null, detail));
  r.append(dot, m);
  return r;
}

function linkBtn(href, label, kind = 'soft') {
  const a = el('a', 'btn sm ' + kind);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.append(icon('external'), label);
  return a;
}

/* ---------- ① 이 컴퓨터 ---------- */

function step1(s) {
  const ts = s.tailscale;
  const ok = !!ts?.running && s.https && ts.checks?.every((c) => c.ok !== false || /폰/.test(c.label));
  const box = $('#pa-step1');
  box.replaceChildren(stepHead(1, '이 컴퓨터의 Tailscale', '폰이 밖에서도 안전하게 이 컴퓨터를 찾아오는 길이에요.', ok ? 'ok' : ''));
  const list = el('div', 'pa-checks');
  if (!ts) list.append(check(null, '상태를 확인하는 중…'));
  // 마지막 항목(폰 온라인)은 ②에서 따로 보여 준다
  else for (const c of ts.checks.filter((c) => !/폰/.test(c.label))) list.append(check(c.ok, c.label, c.detail));
  box.append(list);
  const fix = el('div', 'pa-fix');
  if (ts && !ts.installed) {
    fix.append(el('p', null, 'Tailscale 이 없어요. 설치하고 로그인한 뒤 이 화면을 다시 보세요.'), linkBtn('https://tailscale.com/download', 'Tailscale 내려받기', 'primary'));
  } else if (ts && !ts.running) {
    fix.append(el('p', null, (/Mac/.test(navigator.platform) ? '메뉴 막대' : '작업 표시줄 오른쪽 아래') + '의 Tailscale 아이콘을 눌러 Log in 하세요. 로그인하면 여기가 저절로 바뀌어요.'));
  } else if (ts) {
    const c = Object.fromEntries(ts.checks.map((x) => [x.label, x.ok]));
    const dnsOff = Object.entries(c).some(([k, v]) => /MagicDNS|HTTPS/.test(k) && v === false);
    const serveOff = Object.entries(c).some(([k, v]) => /serve/.test(k) && v === false);
    if (dnsOff) {
      fix.append(
        el('p', null, 'Tailscale 관리 페이지의 DNS 메뉴에서 MagicDNS 와 HTTPS Certificates 를 켜 주세요 (한 번만).'),
        linkBtn('https://login.tailscale.com/admin/dns', '관리 페이지 열기', 'primary'),
      );
    }
    if (serveOff && !dnsOff) {
      const b = el('button', 'btn sm primary', 'tailscale serve 켜기');
      b.onclick = async () => {
        b.disabled = true;
        b.textContent = '켜는 중… (승인 링크가 나오면 열어 허용)';
        try {
          const r = await call('/api/pair-admin/serve', {});
          toast(r.ok ? '켰습니다' : '켜지 못했습니다: ' + (r.output || '').slice(-120), r.ok ? '' : 'err');
        } catch (e) {
          toast(e.message, 'err');
        }
        b.disabled = false;
      };
      fix.append(el('p', null, '폰이 들어올 https 주소를 이 컴퓨터로 이어 줘야 해요.'), b);
    }
    if (!s.https) fix.append(el('p', null, `지금 접속 주소가 ${s.origin} 이에요. Tailscale 이 연결된 뒤 설치 파일을 다시 실행하면 https 주소로 바뀌어요.`));
  }
  if (fix.childNodes.length) box.append(fix);
}

/* ---------- ② 폰 ---------- */

const MOBILE = /ios|android/i;
function step2(s) {
  const ts = s.tailscale;
  const peers = ts?.peers ?? [];
  const phoneOn = peers.some((p) => p.online && MOBILE.test(p.os));
  const box = $('#pa-step2');
  box.replaceChildren(stepHead(2, '폰에도 Tailscale', '폰과 이 컴퓨터가 같은 Tailscale 계정에 들어가 있어야 해요.', phoneOn ? 'ok' : ''));
  const how = el('ol', 'pa-how');
  for (const [b, t] of [
    ['App Store', '(안드로이드는 Play 스토어)에서 "Tailscale" 을 설치해요.'],
    ['같은 계정으로 로그인', ts?.tailnet ? `이 컴퓨터는 ${ts.tailnet} 계정이에요.` : '이 컴퓨터에 로그인한 계정과 똑같이.'],
    ['VPN 켜기', '앱 가운데 스위치를 켜서 "Connected" 가 되면 끝. 아이폰은 VPN 추가를 [허용] 하세요.'],
  ]) {
    const li = el('li');
    li.append(el('b', null, b), document.createTextNode(' ' + t));
    how.append(li);
  }
  box.append(how);
  box.append(el('div', 'pa-label', '이 계정에 연결된 기기'));
  const list = el('div', 'pa-peers');
  if (!peers.length) list.append(el('span', 'pa-empty', ts ? '아직 다른 기기가 없어요. 폰에서 로그인하면 여기에 나타나요.' : '확인하는 중…'));
  for (const p of peers) {
    const c = el('span', 'pa-peer' + (p.online ? ' on' : ''));
    c.append(icon(MOBILE.test(p.os) ? 'phone' : /mac/i.test(p.os) ? 'laptop' : 'monitor'), el('b', null, p.name), el('small', null, (p.os || '') + (p.online ? ' · 켜짐' : ' · 꺼짐')));
    list.append(c);
  }
  box.append(list);
  box.append(check(phoneOn || null, phoneOn ? '폰이 연결돼 있어요' : '폰이 아직 안 보여요', phoneOn ? '' : '폰에서 Tailscale 을 켜면 몇 초 뒤 ✓ 로 바뀌어요.'));
}

/* ---------- ③ QR ---------- */

function qrSvg(rows) {
  const n = rows.length;
  const m = 4; // 테두리 여백 (QR 규격)
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + m * 2} ${n + m * 2}`);
  svg.setAttribute('class', 'pa-qr');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', '#fff');
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < n; x++) if (row[x] === '1') d += `M${x + m} ${y + m}h1v1h-1z`;
  });
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}

let expiresAt = 0;
function step3(s) {
  const box = $('#pa-step3');
  expiresAt = s.expiresAt;
  box.replaceChildren(stepHead(3, '폰 카메라로 QR 찍기', '카메라 앱으로 찍고, 위에 뜨는 노란 알림을 누르세요. Safari 로 열려요.'));
  const wrap = el('div', 'pa-qr-wrap' + (s.tokenUsed ? ' used' : ''));
  wrap.append(qrSvg(s.qr));
  if (s.tokenUsed) wrap.append(el('div', 'pa-qr-cover', '이 QR 은 방금 찍혔어요'));
  box.append(wrap);
  const meta = el('div', 'pa-qr-meta');
  meta.append(el('span', 'pa-expire'));
  const again = el('button', 'btn sm soft');
  again.append(icon('refresh'), '새 QR 만들기');
  again.onclick = async () => {
    await call('/api/pair-admin/token', {}).catch((e) => toast(e.message, 'err'));
    poll();
  };
  meta.append(again);
  box.append(meta);
  box.append(el('div', 'pa-label', '카메라가 없는 기기(맥·태블릿)는 이 주소를 Safari 로 여세요'));
  const row = el('div', 'pa-link');
  row.append(el('code', null, s.link));
  const cp = el('button', 'icon-btn');
  cp.setAttribute('aria-label', '주소 복사');
  cp.append(icon('copy'));
  cp.onclick = () => copyText(s.link);
  row.append(cp);
  box.append(row);
  if (!s.https) box.append(el('p', 'pa-warn', '아직 https 주소가 아니라 폰에서는 열리지 않아요. ① 을 먼저 끝내세요.'));
  tick();
}

function tick() {
  const e = $('.pa-expire');
  if (!e) return;
  const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
  e.textContent = left ? `${Math.floor(left / 60)}분 ${String(left % 60).padStart(2, '0')}초 동안 쓸 수 있어요` : '만료됐어요. 새 QR 을 만드세요';
}
setInterval(tick, 1000);

/* ---------- 허용 ---------- */

function approvals(s) {
  const box = $('#pa-approve');
  box.replaceChildren();
  for (const r of s.requests) {
    const card = el('div', 'pa-req ' + r.state);
    const ic = el('span', 'pa-req-icon');
    ic.append(icon(r.state === 'done' ? 'check' : r.state === 'denied' ? 'x' : /iPhone|Android/.test(r.device) ? 'phone' : 'laptop'));
    const main = el('div', 'pa-req-main');
    const title =
      r.state === 'pending' ? '이 기기를 허용할까요?' : r.state === 'approved' ? '허용했어요 · 폰에서 패스키를 만들면 끝나요' : r.state === 'done' ? '연결 완료!' : '거절했어요';
    main.append(el('h3', null, title));
    const who = [r.tsName && `Tailscale 기기 "${r.tsName}"`, `${r.device} · ${r.browser}`, r.tsUser, r.ip].filter(Boolean);
    main.append(el('p', null, who.join('  ·  ')));
    if (r.state === 'pending') main.append(el('small', null, '방금 QR 을 찍은 내 폰이 맞을 때만 허용하세요.'));
    card.append(ic, main);
    if (r.state === 'pending') {
      const acts = el('div', 'pa-req-acts');
      const no = el('button', 'btn soft', '거절');
      const yes = el('button', 'btn primary', '허용');
      const decide = (allow) => async () => {
        no.disabled = yes.disabled = true;
        await call('/api/pair-admin/decide', { id: r.id, allow }).catch((e) => toast(e.message, 'err'));
        poll();
      };
      no.onclick = decide(false);
      yes.onclick = decide(true);
      acts.append(no, yes);
      card.append(acts);
    }
    box.append(card);
  }
}

/* ---------- 반복 ---------- */

const last = {};
function draw(key, data, fn) {
  const j = JSON.stringify(data);
  if (last[key] === j) return;
  last[key] = j;
  fn();
}

let timer = 0;
async function poll() {
  clearTimeout(timer);
  try {
    const s = await call('/api/pair-admin/state');
    $('#pa-title').textContent = `${s.app} 기기 연결`;
    draw('1', [s.tailscale?.checks, s.https, s.origin, s.tailscale?.running], () => step1(s));
    draw('2', [s.tailscale?.peers, s.tailscale?.tailnet], () => step2(s));
    draw('3', [s.qrText, s.tokenUsed, s.expiresAt], () => step3(s));
    draw('r', s.requests, () => approvals(s));
    $('#pa-foot').textContent = `등록된 기기 ${s.devices}대` + (s.fake ? ` · 테스트 모드 (${s.fake})` : '');
  } catch (e) {
    $('#pa-foot').textContent = '서버에 닿지 않아요: ' + e.message;
  }
  timer = setTimeout(poll, 2000);
}
poll();
