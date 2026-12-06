// 진행 표시 (Claude 대화 입력칸 위 한 줄): PowerShell 의 Claude Code 처럼 지금 하는 일을 보여 준다.
//   [걷는 픽셀 Claude] ✳ 생각하는 중 — (생각 글 끝부분)          12초 · ↓1.2k 토큰
//   답을 쓰는 중 · Write 준비하는 중 · 12.4KB 쓰는 중 · PowerShell 실행 중 · Sleep 15 · 8초째 · 에이전트 작업 중 · Grep · 도구 3번
// 서버 activity 이벤트(claude.ts activity())를 받아 그린다. 걸린 시간은 서버가 준 since(이번 턴 ms)를 기준으로 이 기기에서 1초마다 센다.
// 실행(runId)마다 마지막 활동을 기억해 두므로 대화를 바꾸면 그 대화 것이 바로 보인다.
// (예전의 입력창 위 '작업 중' 픽셀 Claude 알약(.clawd-walker)을 이 줄 맨 앞으로 합쳤다)
import { $, el } from './core.js';
import { clawd } from './mascot.js';

const seen = new Map(); // runId -> { ev, got(받은 시각) }
const P = { runId: null, ev: null, at: 0, tokens: 0, timer: 0, toolAt: 0, toolKey: '' };

const fmtTok = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10_000 ? 0 : 1) + 'k' : String(n));
const fmtDur = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
};
export const toolLabel = (name) => (String(name || '').startsWith('mcp__') ? name.split('__').slice(1).join(' · ') : name || '');

function box() {
  let b = $('#live-act');
  if (b) return b;
  const wrap = $('#prompt')?.closest('.composer-wrap');
  if (!wrap) return null;
  b = el('div', 'live-act hidden');
  b.id = 'live-act';
  b.setAttribute('role', 'status');
  b.setAttribute('aria-live', 'polite');
  b.append(clawd('busy la-clawd'), el('span', 'la-label'), el('span', 'la-text'), el('span', 'la-meta'));
  const tools = wrap.querySelector('.composer-tools');
  if (tools) tools.before(b);
  else wrap.prepend(b);
  return b;
}

function parts(ev) {
  const t = toolLabel(ev?.name);
  switch (ev?.kind) {
    case 'thinking':
      return ['✳ 생각하는 중', ev.text ? '— ' + ev.text : ''];
    case 'writing':
      return ['답을 쓰는 중', ''];
    case 'tool_input':
      return [`${t || '도구'} 준비하는 중`, ev.bytes >= 1024 ? `${(ev.bytes / 1024).toFixed(1)}KB 쓰는 중` : ''];
    case 'tool_run': {
      const secs = Math.max(ev.secs || 0, Math.floor((Date.now() - P.toolAt) / 1000));
      return [`${t || '도구'} 실행 중`, [ev.desc, secs >= 2 ? `${secs}초째` : ''].filter(Boolean).join(' · ')];
    }
    case 'sub':
      return ['에이전트 작업 중', [ev.desc, t && !String(ev.desc || '').startsWith(t) ? t : '', ev.tools ? `도구 ${ev.tools}번` : ''].filter(Boolean).join(' · ')];
    default:
      return ['작업 중', ''];
  }
}

function paint() {
  const b = box();
  if (!b || !P.runId) return;
  const [label, text] = parts(P.ev);
  b.children[1].textContent = label;
  b.children[2].textContent = text && !text.startsWith('— ') ? '· ' + text : text;
  b.children[3].textContent = [fmtDur(Date.now() - P.at), P.tokens ? `↓${fmtTok(P.tokens)} 토큰` : ''].filter(Boolean).join(' · ');
  b.dataset.kind = P.ev?.kind || 'busy';
  b.classList.remove('hidden');
}

function apply(ev, got = Date.now()) {
  // 도구 실행 시간은 이 기기에서 센다 (같은 도구가 이어지는 동안은 처음 시각 그대로)
  const key = ev?.kind === 'tool_run' ? ev.name + '|' + (ev.desc || '') : '';
  if (key && key !== P.toolKey) P.toolAt = got - (ev.secs || 0) * 1000;
  P.toolKey = key;
  P.ev = ev;
  if (ev?.since != null) P.at = got - ev.since;
  else if (!P.at) P.at = Date.now();
  if (ev?.tokens) P.tokens = ev.tokens;
}

// 서버의 activity 이벤트 (어느 대화 것이든 기억해 둔다)
export function onActivity(ev) {
  if (!ev?.runId) return;
  seen.set(ev.runId, { ev, got: Date.now() });
  if (seen.size > 40) seen.delete(seen.keys().next().value);
  if (ev.runId === P.runId) {
    apply(ev);
    paint();
  }
}

// 새 턴이 시작됨 (쉬다가 작업 중): 시간을 처음부터
export function newTurn(runId) {
  seen.delete(runId);
  if (runId === P.runId) {
    Object.assign(P, { ev: null, at: Date.now(), tokens: 0, toolAt: 0, toolKey: '' });
    paint();
  }
}

// 보고 있는 대화가 작업 중인가에 맞춰 줄을 띄우거나 숨긴다. turnMs: /live 가 알려 준 이번 턴 경과(ms) — 아직 활동을 못 받았을 때
export function syncProgress(runId, busy, turnMs) {
  if (!runId || !busy) return hideProgress();
  if (P.runId !== runId) {
    clearInterval(P.timer);
    Object.assign(P, { runId, ev: null, at: 0, tokens: 0, timer: 0, toolAt: 0, toolKey: '' });
    const s = seen.get(runId);
    if (s) apply(s.ev, s.got);
  }
  if (!P.at) P.at = Date.now() - (turnMs || 0);
  else if (turnMs != null && !P.ev) P.at = Math.min(P.at, Date.now() - turnMs);
  paint();
  if (!P.timer) P.timer = setInterval(paint, 1000);
}

export function hideProgress() {
  clearInterval(P.timer);
  Object.assign(P, { runId: null, ev: null, at: 0, tokens: 0, timer: 0, toolAt: 0, toolKey: '' });
  box()?.classList.add('hidden');
}
