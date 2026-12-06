// Claude 사용량 대시보드: 플랜 한도(구독 % — Claude Code /usage 와 같은 값, API 키면 토큰), 기간 합계, 일별 출력 토큰, 모델·폴더별 비율.
import { $, el, icon, iconButton, api, toastError, store, fmt, M } from './core.js';
import { registerView, setHeader } from './nav.js';

const NS = 'http://www.w3.org/2000/svg';
const RATE_LABEL = {
  five_hour: '5시간 한도',
  seven_day: '주간 한도',
  seven_day_opus: '주간 한도 (Opus)',
  seven_day_sonnet: '주간 한도 (Sonnet)',
  seven_day_overage_included: '주간 한도 (추가 포함)',
  overage: '추가 사용량',
};
const MODEL_NAME = (m) =>
  m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1').replace(/^\w/, (c) => c.toUpperCase());

let days = store.get('usageDays', 14);
let data = null;

async function load() {
  const box = $('#usage');
  if (!data) {
    const sp = el('div', 'msg meta');
    sp.append(el('span', 'spinner'), '기록을 모으는 중 (처음에는 몇 초 걸립니다)');
    box.replaceChildren(sp);
  }
  const planP = loadPlan(fresh).catch(() => {});
  fresh = false;
  try {
    data = await api('/api/claude/usage?days=' + days);
  } catch (e) {
    return toastError(e);
  }
  render();
  await planP;
}
let fresh = false;
// 플랜 값만 새로 받으면 그 카드만 바꾼다
window.addEventListener('plan-usage', () => {
  const old = document.querySelector('#usage .usage-plan');
  if (old && data) old.replaceWith(planCard());
});

function render() {
  const box = $('#usage');
  box.replaceChildren();

  // 기간
  const seg = el('div', 'segmented');
  for (const d of [7, 14, 30]) {
    const b = el('button', d === days ? 'active' : '', `${d}일`);
    b.onclick = () => {
      days = d;
      store.set('usageDays', d);
      load();
    };
    seg.appendChild(b);
  }
  box.appendChild(seg);

  box.appendChild(planCard());

  // 합계 타일
  const t = data.total;
  const today = data.days.at(-1) || {};
  const tiles = el('div', 'usage-tiles');
  const tile = (label, value, sub) => {
    const x = el('div', 'usage-tile');
    x.append(el('div', 'usage-tile-label', label), el('div', 'usage-tile-val', value));
    if (sub) x.appendChild(el('div', 'usage-tile-sub', sub));
    return x;
  };
  tiles.append(
    tile('출력 토큰', fmt.num(t.output), `오늘 ${fmt.num(today.output || 0)}`),
    tile('응답 수', fmt.num(t.messages), `오늘 ${fmt.num(today.messages || 0)}`),
    tile('입력 (캐시 제외)', fmt.num(t.input + t.cacheWrite), `캐시 쓰기 ${fmt.num(t.cacheWrite)}`),
    tile('캐시 읽기', fmt.num(t.cacheRead), '재사용된 문맥'),
  );
  box.appendChild(tiles);

  box.appendChild(el('div', 'section-head', `일별 출력 토큰`));
  box.appendChild(dailyChart());

  box.appendChild(el('div', 'section-head', '모델별 (출력 토큰)'));
  box.appendChild(shareList(data.models.map((m) => ({ label: MODEL_NAME(m.model), value: m.output, sub: `${fmt.num(m.messages)}회` }))));
  box.appendChild(el('div', 'section-head', '폴더별 (출력 토큰)'));
  box.appendChild(shareList(data.projects.map((p) => ({ label: p.project, value: p.output, sub: `${fmt.num(p.messages)}회` }))));

  // 표로 보기 (색 없이 숫자 확인)
  const det = el('details', 'usage-table');
  det.appendChild(el('summary', null, '일별 표로 보기'));
  const tbl = el('table');
  const hr = el('tr');
  for (const h of ['날짜', '출력', '입력', '캐시 읽기', '응답']) hr.appendChild(el('th', null, h));
  tbl.appendChild(hr);
  for (const d of [...data.days].reverse()) {
    const tr = el('tr');
    for (const v of [d.day.slice(5), fmt.num(d.output), fmt.num(d.input + d.cacheWrite), fmt.num(d.cacheRead), d.messages]) tr.appendChild(el('td', null, String(v)));
    tbl.appendChild(tr);
  }
  det.appendChild(tbl);
  box.appendChild(det);
  box.appendChild(el('p', 'footnote', `${M()} 의 모든 Claude Code 기록(${fmt.rel(data.scannedAt)} 집계) 기준 · 토큰 수는 API 사용량과 같은 기준이며, 구독 요금과는 별개입니다`));
}

// 플랜 사용량: 구독(claude.ai) 로그인은 Claude Code 의 /usage 와 같은 % (서버가 3분마다 새로 묻는다).
// API 키(콘솔·회사 관리 키) 로그인은 한도 % 가 아예 없다 → 오늘·이번 주·전체 토큰으로 대신한다.
const LIMIT_LABEL = {
  ...RATE_LABEL,
  five_hour: '5시간 (지금 세션)',
  seven_day: '이번 주 (모든 모델)',
  seven_day_opus: '이번 주 (Opus)',
  seven_day_sonnet: '이번 주 (Sonnet)',
  seven_day_oauth_apps: '이번 주 (다른 앱)',
};
export const limitLabel = (l) => (l.type === 'model' ? `이번 주 (${l.label})` : LIMIT_LABEL[l.type] || l.type);
const SHORT = { five_hour: '5시간', seven_day: '이번 주' };
const PLAN_NAME = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise' };
const levelOf = (pct) => (pct >= 90 ? 'hot' : pct >= 75 ? 'warn' : 'ok');
const tokSum = (t) => (t ? t.input + t.cacheWrite + t.cacheRead + t.output : 0);

let plan = store.get('planUsage', null);
let planLoading = null;
// 목록 위 한 줄과 이 화면이 같이 쓴다. 받으면 'plan-usage' 이벤트로 알린다.
export function loadPlan(fresh = false) {
  planLoading ??= api('/api/claude/plan' + (fresh ? '?fresh=1' : ''))
    .then((p) => {
      plan = p;
      store.set('planUsage', p);
      window.dispatchEvent(new Event('plan-usage'));
      return p;
    })
    .finally(() => (planLoading = null));
  return planLoading;
}

const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function resetText(at) {
  const ms = at - Date.now();
  if (!(ms > 0)) return '초기화됨 (새 값 대기)';
  const d = new Date(at);
  const when = ms < 20 * 3600_000 ? hm(d) : `${d.getMonth() + 1}/${d.getDate()}(${'일월화수목금토'[d.getDay()]}) ${hm(d)}`;
  return `${untilText(ms)} 후 초기화 · ${when}`;
}

function planCard() {
  const card = el('div', 'usage-plan');
  const head = el('div', 'usage-plan-head');
  const p = plan;
  head.append(el('span', 'usage-plan-title', p?.plan ? `플랜 사용량 · ${PLAN_NAME[p.plan] || p.plan}` : '플랜 사용량'));
  card.appendChild(head);
  if (!p) {
    const sp = el('div', 'usage-plan-empty');
    sp.append(el('span', 'spinner'), ' Claude 에게 묻는 중…');
    card.appendChild(sp);
    return card;
  }
  if (!p.limits.length) {
    if (p.kind === 'api') {
      card.appendChild(el('div', 'usage-plan-empty', `API 키 로그인${p.org ? ` (${p.org})` : ''}이에요. 쓴 만큼 요금이 나가는 방식이라 5시간·주간 한도(%)가 없어요. 대신 토큰 사용량을 보여 드려요.`));
      card.appendChild(tokenTiles(p.tokens));
    } else card.appendChild(el('div', 'usage-plan-empty', p.error ? `한도를 받지 못했어요 — ${p.error}` : '한도 값을 받지 못했어요. 잠시 뒤 새로고침해 보세요.'));
    head.appendChild(el('span', 'usage-plan-at', `${fmt.rel(p.at)} 기준`));
    return card;
  }
  for (const l of p.limits) {
    const pct = Math.round(l.utilization);
    const level = levelOf(pct);
    const row = el('div', 'usage-rate');
    const top = el('div', 'usage-rate-top');
    top.append(el('span', 'usage-rate-label', limitLabel(l)));
    if (level !== 'ok') {
      const b = el('span', 'gpu-badge ' + level);
      b.append(icon('alert'), level === 'hot' ? (pct >= 100 ? '한도 도달' : '거의 다 씀') : '주의');
      top.appendChild(b);
    }
    top.appendChild(el('span', 'usage-rate-val', pct + '%'));
    const m = el('div', 'meter' + (level === 'ok' ? '' : ' ' + level));
    const f = el('i');
    f.style.width = Math.min(100, pct) + '%';
    m.appendChild(f);
    row.append(top, m);
    if (l.resetsAt) row.appendChild(el('div', 'usage-rate-sub', resetText(l.resetsAt)));
    card.appendChild(row);
  }
  const x = p.extra;
  if (x?.enabled && x.used != null) {
    const cur = x.currency === 'USD' || !x.currency ? '$' : x.currency + ' ';
    const money = (v) => cur + (v / 100).toFixed(2); // 센트 단위
    card.appendChild(el('div', 'usage-rate-sub', `추가 사용량 ${money(x.used)}${x.limit != null ? ` / ${money(x.limit)}` : ''}${x.utilization != null ? ` (${Math.round(x.utilization)}%)` : ''}`));
  }
  head.appendChild(el('span', 'usage-plan-at', p.source === 'events' ? `실행 중 받은 값 · ${fmt.rel(p.at)}` : `${fmt.rel(p.at)} 기준`));
  return card;
}

function tokenTiles(t) {
  const tiles = el('div', 'usage-tiles three');
  if (!t) return tiles;
  const tile = (label, v, sub) => {
    const x = el('div', 'usage-tile');
    x.append(el('div', 'usage-tile-label', label), el('div', 'usage-tile-val', fmt.num(tokSum(v))), el('div', 'usage-tile-sub', sub));
    return x;
  };
  const since = t.since ? `${Number(t.since.slice(5, 7))}/${Number(t.since.slice(8))}부터 남은 기록` : '남은 기록';
  tiles.append(tile('오늘', t.today, `출력 ${fmt.num(t.today.output)}`), tile('이번 주', t.week, `월요일부터 · 출력 ${fmt.num(t.week.output)}`), tile('전체', t.all, since));
  return tiles;
}

// Claude 목록 위 한 줄: 구독이면 5시간·이번 주 %, API 키면 이번 주·전체 토큰. 누르면 사용량 화면.
export function planStrip(onOpen) {
  const p = plan;
  if (!p) return null;
  const b = el('button', 'plan-strip');
  b.type = 'button';
  b.onclick = onOpen;
  const ic = el('span', 'ps-ic');
  ic.appendChild(icon('chart'));
  const main = el('span', 'ps-main');
  if (p.limits.length) {
    const pick = ['five_hour', 'seven_day'].map((k) => p.limits.find((l) => l.type === k)).filter(Boolean);
    const line = el('span', 'ps-line');
    for (const l of pick.length ? pick : p.limits.slice(0, 2)) {
      const pct = Math.round(l.utilization);
      const it = el('span', 'ps-item');
      const m = el('span', 'meter ps-meter' + (levelOf(pct) === 'ok' ? '' : ' ' + levelOf(pct)));
      const f = el('i');
      f.style.width = Math.min(100, pct) + '%';
      m.appendChild(f);
      it.append(el('span', 'ps-label', SHORT[l.type] || limitLabel(l)), el('b', 'ps-val', pct + '%'), m);
      line.appendChild(it);
    }
    main.appendChild(line);
    b.title = p.limits.map((l) => `${limitLabel(l)} ${Math.round(l.utilization)}%`).join('\n');
  } else if (p.tokens) {
    const t = p.tokens;
    const line = el('span', 'ps-line');
    line.append(el('span', 'ps-label', '이번 주'), el('b', 'ps-val', fmt.num(tokSum(t.week))), el('span', 'ps-label', '· 전체'), el('b', 'ps-val', fmt.num(tokSum(t.all))), el('span', 'ps-label', '토큰'));
    main.append(line, el('span', 'ps-sub', p.kind === 'api' ? 'API 키 로그인 — 한도(%)가 없는 방식이에요' : '한도 값을 아직 못 받았어요'));
  } else return null;
  b.append(ic, main, icon('chevron', 'chev'));
  return b;
}

function untilText(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}시간 ${m % 60}분` : `${Math.floor(h / 24)}일 ${h % 24}시간`;
}

// 일별 막대 (한 계열이라 범례 없음, 제목이 계열 이름). 막대를 누르면 그날 내역이 위에 뜬다.
function dailyChart() {
  const wrap = el('div', 'usage-chart');
  const tip = el('div', 'usage-tip', '막대를 누르면 그날 내역을 봅니다');
  wrap.appendChild(tip);
  const W = 340;
  const H = 150;
  const padL = 34;
  const padB = 20;
  const padT = 8;
  const padR = 12; // 마지막 날짜 글자가 잘리지 않게
  const vals = data.days.map((d) => d.output);
  const max = niceMax(Math.max(1, ...vals));
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'usage-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '일별 출력 토큰 막대 그래프');
  const plotH = H - padB - padT;
  const n = vals.length;
  const slot = (W - padL - padR) / n;
  const gap = 2;
  const bw = Math.max(2, slot - gap);
  // 가로 눈금 (옅게)
  for (const f of [0, 0.5, 1]) {
    const y = padT + plotH * (1 - f);
    const ln = document.createElementNS(NS, 'line');
    ln.setAttribute('x1', String(padL));
    ln.setAttribute('x2', String(W - padR));
    ln.setAttribute('y1', String(y));
    ln.setAttribute('y2', String(y));
    ln.setAttribute('class', f === 0 ? 'axis' : 'grid');
    svg.appendChild(ln);
    const tx = document.createElementNS(NS, 'text');
    tx.setAttribute('x', String(padL - 6));
    tx.setAttribute('y', String(y + 3.5));
    tx.setAttribute('text-anchor', 'end');
    tx.setAttribute('class', 'tick-label');
    tx.textContent = fmt.num(Math.round(max * f));
    svg.appendChild(tx);
  }
  const bars = [];
  data.days.forEach((d, i) => {
    const x = padL + i * slot + gap / 2;
    const h = (d.output / max) * plotH;
    const y = padT + plotH - h;
    if (h > 0) {
      // 위쪽만 둥근 막대 (바닥에 붙음)
      const r = Math.min(4, bw / 2, h);
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${y + h} Z`);
      p.setAttribute('class', 'bar');
      svg.appendChild(p);
      bars.push(p);
    } else bars.push(null);
    // 날짜 (몇 개만)
    const every = n > 20 ? 7 : n > 10 ? 3 : 1;
    if ((n - 1 - i) % every === 0) {
      const tx = document.createElementNS(NS, 'text');
      tx.setAttribute('x', String(x + bw / 2));
      tx.setAttribute('y', String(H - 5));
      tx.setAttribute('text-anchor', 'middle');
      tx.setAttribute('class', 'tick-label');
      tx.textContent = `${Number(d.day.slice(5, 7))}/${Number(d.day.slice(8))}`;
      svg.appendChild(tx);
    }
    // 누르기 쉬운 넓은 영역
    const hit = document.createElementNS(NS, 'rect');
    hit.setAttribute('x', String(padL + i * slot));
    hit.setAttribute('y', String(padT));
    hit.setAttribute('width', String(slot));
    hit.setAttribute('height', String(plotH + padB));
    hit.setAttribute('class', 'hit');
    hit.addEventListener('click', () => {
      bars.forEach((b, j) => b?.classList.toggle('dim', j !== i));
      tip.replaceChildren(
        el('b', null, `${Number(d.day.slice(5, 7))}월 ${Number(d.day.slice(8))}일`),
        document.createTextNode(` · 출력 ${fmt.num(d.output)} · 입력 ${fmt.num(d.input + d.cacheWrite)} · 캐시 읽기 ${fmt.num(d.cacheRead)} · 응답 ${d.messages}회`),
      );
    });
    svg.appendChild(hit);
  });
  wrap.appendChild(svg);
  return wrap;
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

// 비율 막대 목록 (한 가지 색, 이름·값은 글자색)
function shareList(items) {
  const g = el('div', 'group usage-share');
  const total = items.reduce((a, b) => a + b.value, 0) || 1;
  const max = Math.max(1, ...items.map((i) => i.value));
  for (const it of items) {
    const row = el('div', 'usage-share-row');
    const top = el('div', 'usage-share-top');
    top.append(el('span', 'usage-share-label', it.label), el('span', 'usage-share-val', `${fmt.num(it.value)} · ${Math.round((it.value / total) * 100)}%`));
    const bar = el('div', 'usage-share-bar');
    const f = el('i');
    f.style.width = ((it.value / max) * 100).toFixed(1) + '%';
    bar.appendChild(f);
    row.append(top, bar);
    if (it.sub) row.appendChild(el('div', 'usage-share-sub', it.sub));
    g.appendChild(row);
  }
  if (!items.length) g.appendChild(el('div', 'row empty', '기록이 없습니다'));
  return g;
}

registerView('usage', {
  enter() {
    setHeader({ actions: [iconButton('refresh', '새로고침', () => ((fresh = true), load()))] });
    load();
  },
});
