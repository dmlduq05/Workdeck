// 상태 탭(이 컴퓨터의 CPU·메모리·그래픽카드·배터리·디스크·전원·잠자기 막기 — Windows·macOS), 더보기 탭(정보·버전), 등록된 기기.
import { $, $$, el, icon, iconButton, api, toast, toastError, confirmSheet, fmt, M } from './core.js';
import { registerView, setHeader } from './nav.js';
import { renderPushSettings } from './push.js';
import { refreshUpdateRow } from './update.js';

/* ---------- 상태 ---------- */

const NS = 'http://www.w3.org/2000/svg';
const R = 46;
const CIRC = 2 * Math.PI * R;

function gauge(box, { label, iconName, pct, sub }) {
  let g = box.querySelector('.gauge');
  if (!g) {
    g = el('div', 'gauge');
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 112 112');
    for (const cls of ['track', 'val']) {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('class', cls);
      c.setAttribute('cx', '56');
      c.setAttribute('cy', '56');
      c.setAttribute('r', String(R));
      if (cls === 'val') {
        c.setAttribute('stroke-dasharray', String(CIRC));
        c.setAttribute('stroke-dashoffset', String(CIRC));
      }
      svg.appendChild(c);
    }
    g.appendChild(svg);
    g.appendChild(el('div', 'gauge-num'));
    const lb = el('div', 'gauge-label');
    lb.append(icon(iconName), label);
    box.replaceChildren(g, lb, el('div', 'gauge-sub'));
  }
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  g.className = 'gauge' + (p >= 90 ? ' hot' : p >= 75 ? ' warn' : '');
  requestAnimationFrame(() => g.querySelector('.val').setAttribute('stroke-dashoffset', String(CIRC * (1 - p / 100))));
  const num = g.querySelector('.gauge-num');
  num.replaceChildren(el('span', null, String(p)), el('small', null, '%'));
  box.querySelector('.gauge-sub').textContent = sub;
}

function meterClass(p) {
  return 'meter' + (p >= 90 ? ' hot' : p >= 80 ? ' warn' : '');
}

function heroStat(name, text) {
  const s = el('span', 'hero-stat');
  s.append(icon(name), text);
  return s;
}

function meterRow(iconName, color, title, pct, sub, end, cls = meterClass(pct)) {
  const row = el('div', 'row has-icon');
  const ri = el('span', 'row-icon ' + color);
  ri.appendChild(icon(iconName));
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title', title));
  const m = el('div', cls);
  const fill = el('i');
  fill.style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + '%';
  m.appendChild(fill);
  main.append(m, el('span', 'row-sub', sub));
  row.append(ri, main, el('span', 'row-end', end));
  return row;
}

const BATT_STATE = { charging: '충전 중', discharging: '배터리 사용 중', charged: '충전 완료', 'finishing charge': '충전 마무리 중', 'AC attached': '전원 연결됨 (충전 안 함)' };

// NVIDIA 그래픽카드 (nvidia-smi 가 있을 때만). 사용률 막대 + 온도·VRAM·전력
function gpuRow(g) {
  const bits = [];
  if (g.temp != null) bits.push(g.temp + '°C');
  if (g.memTotal) bits.push(`VRAM ${fmt.bytes(g.memUsed * 1048576)} / ${fmt.bytes(g.memTotal * 1048576)}`);
  if (g.power != null) bits.push(Math.round(g.power) + 'W');
  const util = g.util ?? 0;
  const hot = g.level === 'critical' ? ' hot' : g.level === 'warning' ? ' warn' : '';
  return meterRow('gpu', hot ? 'red' : 'violet', g.name, util, bits.join(' · '), util + '%', 'meter' + hot);
}

function batteryRow(b) {
  const state = BATT_STATE[b.state] || b.state;
  const t = b.remainingMin != null && b.remainingMin > 0 ? ` · ${b.state === 'charging' ? '완충까지' : '남은 시간'} ${Math.floor(b.remainingMin / 60)}시간 ${b.remainingMin % 60}분` : '';
  const low = b.percent <= 20 && !b.ac;
  return meterRow('battery', low ? 'red' : 'green', '배터리', b.percent, state + t, b.percent + '%', 'meter batt' + (low ? ' hot' : b.ac ? ' ac' : ''));
}

let statusTimer = null;
let keepAwake = false;

async function loadStatus() {
  try {
    const s = await api('/api/pc/status');
    const h = Math.floor(s.uptimeSec / 3600);
    const top = el('div', 'hero-top');
    const hi = el('div', 'hero-icon');
    hi.appendChild(icon(s.battery ? 'laptop' : 'monitor'));
    const names = el('div');
    names.append(el('div', 'hero-name', s.hostname), el('div', 'hero-os', [s.os, s.model].filter(Boolean).join(' · ')));
    top.append(hi, names);
    const stats = el('div', 'hero-stats');
    stats.append(heroStat('clock', `켜진 지 ${h >= 24 ? Math.floor(h / 24) + '일 ' : ''}${h % 24}시간`), heroStat('cpu', `${s.cpu.cores}코어`));
    if (s.cpu.model) stats.append(heroStat('bolt', s.cpu.model.replace(/\s+/g, ' ').replace(/\(R\)|\(TM\)|CPU|Processor/gi, '').trim()));
    $('#hero').replaceChildren(top, stats);

    gauge($('#g-cpu'), { label: 'CPU', iconName: 'cpu', pct: s.cpu.usage, sub: '현재 사용률' });
    const used = s.memory.total - s.memory.free;
    gauge($('#g-mem'), { label: '메모리', iconName: 'memory', pct: (used / s.memory.total) * 100, sub: `${fmt.bytes(used)} / ${fmt.bytes(s.memory.total)}` });

    const gpus = s.gpus ?? [];
    $('#gpu-head').classList.toggle('hidden', !gpus.length);
    $('#gpus').replaceChildren(...gpus.map(gpuRow));

    $('#battery-head').classList.toggle('hidden', !s.battery);
    $('#battery').replaceChildren(...(s.battery ? [batteryRow(s.battery)] : []));

    const disks = $('#disks');
    disks.replaceChildren();
    for (const d of s.disks) {
      if (!d?.Size) continue;
      const pct = ((d.Size - d.FreeSpace) / d.Size) * 100;
      disks.appendChild(meterRow('drive', 'blue', d.DeviceID, pct, `${fmt.bytes(d.FreeSpace)} 남음 · 전체 ${fmt.bytes(d.Size)}`, Math.round(pct) + '%'));
    }
    keepAwake = s.keepAwake;
    renderAwake();
    // 이 컴퓨터에서 할 수 있는 전원 동작만 보인다 (맥에는 '잠금' 이 없다)
    const can = new Set(s.power || []);
    $$('[data-power]').forEach((b) => b.classList.toggle('hidden', !!s.power && !can.has(b.dataset.power)));
  } catch (e) {
    toastError(e);
  }
}

function renderAwake() {
  const box = $('#keep-awake');
  const row = el('div', 'row has-icon');
  const ri = el('span', 'row-icon amber');
  ri.appendChild(icon('coffee'));
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', '잠자기 막기'), el('span', 'row-sub', keepAwake ? '켜짐 · 저절로 잠들지 않음' : '꺼짐 · 잠들면 폰에서 연결 안 됨'));
  const t = el('button', 'switch' + (keepAwake ? ' on' : ''));
  t.setAttribute('role', 'switch');
  t.setAttribute('aria-checked', String(keepAwake));
  t.appendChild(el('i'));
  t.onclick = async () => {
    t.disabled = true;
    try {
      keepAwake = (await api('/api/pc/keep-awake', { body: { on: !keepAwake } })).keepAwake;
    } catch (e) {
      toastError(e);
    }
    renderAwake();
  };
  row.append(ri, main, t);
  box.replaceChildren(row);
}

registerView('status', {
  enter() {
    setHeader({ actions: [iconButton('refresh', '새로고침', loadStatus)] });
    loadStatus();
    clearInterval(statusTimer);
    statusTimer = setInterval(() => !document.hidden && loadStatus(), 4000);
  },
  leave() {
    clearInterval(statusTimer);
  },
});

const POWER_WIN = {
  lock: { label: '잠금', msg: 'PC 화면을 잠급니다. 실행 중인 프로그램과 이 앱은 그대로 동작합니다.' },
  displaysleep: { label: '화면 끄기', msg: 'PC의 모니터를 끕니다. 마우스를 움직이거나 키를 누르면 다시 켜집니다.' },
  sleep: { label: '잠자기', msg: 'PC가 잠들면 다시 깨울 때까지 이 앱도 연결되지 않습니다. (PC 앞에서 키보드·마우스·전원 버튼으로 깨워야 합니다)', danger: true },
  restart: { label: '재시작', msg: '5초 뒤 PC를 재시작합니다. 저장하지 않은 문서는 잃을 수 있습니다. 다시 켜지고 로그인하면 이 앱도 자동으로 켜집니다.', danger: true },
  shutdown: { label: '시스템 종료', msg: '5초 뒤 PC를 끕니다. 끄면 원격으로 다시 켤 수 없습니다.', danger: true },
};
const POWER_MAC = {
  displaysleep: { label: '화면 끄기', msg: '맥의 화면을 끕니다. 화면 잠금을 켜 두었다면 잠깁니다.' },
  sleep: { label: '잠자기', msg: '맥이 잠들면 다시 깨울 때까지 이 앱도 연결되지 않습니다. (전원에 연결돼 있고 "네트워크 접근 시 깨우기"가 켜져 있으면 깨어날 수도 있습니다)', danger: true },
  restart: { label: '재시작', msg: '맥을 바로 재시작합니다. 저장하지 않은 문서가 있으면 맥 화면에서 멈출 수 있습니다.', danger: true },
  shutdown: { label: '시스템 종료', msg: '맥을 끕니다. 끄면 원격으로 다시 켤 수 없습니다.', danger: true },
};

async function power(action) {
  const p = (M() === '맥' ? POWER_MAC : POWER_WIN)[action];
  if (!p) return;
  if (!(await confirmSheet(p.label + '할까요?', p.msg, { ok: p.label, danger: p.danger }))) return;
  try {
    const r = await api('/api/pc/power', { body: { action } });
    if (r.code !== 0) {
      // 맥: System Events 자동화를 아직 허용하지 않은 경우
      if (/-1743|not allowed|허용/i.test(r.stderr)) throw new Error('맥 화면에 뜬 "자동화" 허용 창에서 허용을 누른 뒤 다시 시도하세요 (시스템 설정 > 개인정보 보호 및 보안 > 자동화)');
      throw new Error(r.stderr || '실패했습니다');
    }
    toast('요청했습니다');
  } catch (e) {
    toastError(e);
  }
}

/* ---------- 더보기 ---------- */

// 정보: 앱 이름·버전 (GET /api/version). 그 아래 #update-slot 에 업데이트 줄 (js/update.js).
async function renderAbout() {
  const box = $('#about-info');
  if (!box) return;
  try {
    const v = await api('/api/version');
    $('#about-version').textContent = `버전 ${v.version}`;
    box.dataset.version = v.version;
  } catch {
    $('#about-version').textContent = '버전 정보를 읽지 못했어요';
  }
}

registerView('more', {
  enter() {
    renderPushSettings();
    renderAbout();
    refreshUpdateRow();
  },
});

/* ---------- 기기 ---------- */

async function loadDevices() {
  const list = $('#devices');
  try {
    const devs = await api('/api/auth/devices');
    list.replaceChildren();
    for (const d of devs) {
      const row = el('div', 'row has-icon');
      const ri = el('span', 'row-icon green');
      ri.appendChild(icon('key'));
      const main = el('span', 'row-main');
      main.appendChild(el('span', 'row-title', d.name));
      main.appendChild(el('span', 'row-sub', '등록 ' + new Date(d.createdAt).toLocaleDateString('ko-KR')));
      const del = iconButton('trash', '삭제', async () => {
        if (!(await confirmSheet(`'${d.name}' 삭제`, '이 기기의 패스키를 지우고 모든 로그인 세션을 끊습니다.', { ok: '삭제', danger: true }))) return;
        await api('/api/auth/devices/' + encodeURIComponent(d.id), { method: 'DELETE' }).catch(toastError);
        loadDevices();
      }, 'icon-btn danger');
      if (devs.length <= 1) del.disabled = true;
      row.append(ri, main, del);
      list.appendChild(row);
    }
  } catch (e) {
    toastError(e);
  }
}

registerView('devices', { enter: loadDevices });

/* ---------- 초기화 ---------- */

export function initPc({ register }) {
  $$('[data-power]').forEach((b) => (b.onclick = () => power(b.dataset.power)));
  $('#btn-add-device').onclick = async () => {
    try {
      await register();
      toast('패스키를 추가했습니다');
      loadDevices();
    } catch (e) {
      toastError(e);
    }
  };
}
