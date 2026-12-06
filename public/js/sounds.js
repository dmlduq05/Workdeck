// 알림 소리 (더보기 › 알림 소리): Claude 작업이 끝나거나·물어보거나·멈추거나·승인을 기다리면 이 기기에서 짧게 소리를 낸다.
// 파일 없이 Web Audio 로 그 자리에서 합성한다 (Workdeck sounds.js 에서 가져옴). 앱이 열려 있는 기기에서만 난다 —
// 앱을 닫아 두었을 때의 푸시 알림 소리는 기기(iOS·Windows) 설정을 따른다. 설정은 기기마다(localStorage sounds).
import { $, el, icon, store } from './core.js';
import { registerView, setHeader, currentView } from './nav.js';
import { chatRunId } from './claude.js';

export const SOUND_TYPES = [
  ['claudeDone', 'Claude 작업 끝', 'success'],
  ['claudeQuestion', 'Claude 가 물어봄', 'bubble'],
  ['claudeError', 'Claude 작업이 멈춤', 'alert'],
  ['permission', 'Claude 승인 요청', 'ding'],
];
export const SOUNDS = [
  ['none', '없음'],
  ['success', '완료'],
  ['chime', '차임'],
  ['ding', '띵'],
  ['bell', '종'],
  ['marimba', '마림바'],
  ['bubble', '뽀글'],
  ['pop', '톡'],
  ['soft', '잔잔'],
  ['alert', '경고'],
];

const DEF = { on: true, volume: 0.6, quietWhenWatching: true, map: {} };
export const soundCfg = () => ({ ...DEF, ...(store.get('sounds', {}) || {}) });
export function setSoundCfg(patch) {
  const c = soundCfg();
  store.set('sounds', { ...c, ...patch, map: { ...c.map, ...(patch.map || {}) } });
}
export const soundOf = (type) => soundCfg().map[type] ?? SOUND_TYPES.find((t) => t[0] === type)?.[2] ?? 'none';

/* ---------- 합성 ---------- */
let ctx = null;
function ac() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}
// 브라우저는 사용자가 한 번 누르기 전엔 소리를 못 낸다 → 첫 입력 때 준비 (iOS 는 touchend 안에서 깨워야 한다)
for (const t of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(t, () => ac(), { once: true, capture: true, passive: true });

// 음 하나: 주파수 · 시작(초) · 길이 · 파형 · 크기
function tone(c, out, f, t0, dur, type = 'sine', gain = 1, glideTo = 0) {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur * 0.8);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(out);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}
// 종소리: 기본음 + 어긋난 배음
function bellTone(c, out, f, t0, dur, gain = 1) {
  for (const [mul, g] of [[1, 1], [2.76, 0.42], [5.4, 0.2], [8.9, 0.08]]) tone(c, out, f * mul, t0, dur / (mul > 1 ? 1.6 : 1), 'sine', gain * g);
}

const PRESET = {
  success: (c, o, t) => [523.25, 659.25, 783.99].forEach((f, i) => tone(c, o, f, t + i * 0.09, 0.32, 'triangle', 0.55)),
  chime: (c, o, t) => [[1046.5, 0], [1318.5, 0.13]].forEach(([f, d]) => bellTone(c, o, f, t + d, 0.9, 0.45)),
  ding: (c, o, t) => bellTone(c, o, 1318.5, t, 1.1, 0.6),
  bell: (c, o, t) => [[784, 0], [784, 0.42]].forEach(([f, d]) => bellTone(c, o, f, t + d, 1.4, 0.55)),
  marimba: (c, o, t) => [659.25, 880, 1174.66].forEach((f, i) => { tone(c, o, f, t + i * 0.11, 0.22, 'sine', 0.7); tone(c, o, f * 4, t + i * 0.11, 0.05, 'sine', 0.15); }),
  bubble: (c, o, t) => [0, 0.11].forEach((d, i) => tone(c, o, 420 + i * 160, t + d, 0.14, 'sine', 0.7, 900 + i * 300)),
  pop: (c, o, t) => tone(c, o, 620, t, 0.09, 'sine', 0.9, 1250),
  soft: (c, o, t) => [[440, 0], [554.37, 0.18]].forEach(([f, d]) => tone(c, o, f, t + d, 0.7, 'sine', 0.35)),
  alert: (c, o, t) => [0, 0.16].forEach((d) => tone(c, o, 349.23, t + d, 0.12, 'square', 0.22)),
};

let quietUntil = 0;
// 다시 붙을 때 지난 이벤트(진행 중 실행·승인 요청)가 한꺼번에 다시 오므로 잠깐 조용히
export const quietFor = (ms) => (quietUntil = Math.max(quietUntil, Date.now() + ms));
const lastAt = {};

export function playSound(name, volume) {
  if (!name || name === 'none' || !PRESET[name]) return;
  const c = ac();
  if (!c) return;
  const out = c.createGain();
  out.gain.value = Math.max(0, Math.min(1, volume ?? soundCfg().volume)) * 0.9;
  out.connect(c.destination);
  PRESET[name](c, out, c.currentTime + 0.02);
}

// 알림 종류로 울리기 (같은 종류는 1.5초에 한 번)
export function notifySound(type) {
  const cfg = soundCfg();
  if (!cfg.on || Date.now() < quietUntil) return;
  if (Date.now() - (lastAt[type] || 0) < 1500) return;
  lastAt[type] = Date.now();
  playSound(soundOf(type), cfg.volume);
}

// 실시간 이벤트(main.js 가 넘겨 줌) → 소리. 보고 있는 대화가 끝난 것은 (설정에 따라) 조용히.
export function onSoundEvent(ev) {
  const watching = () => !document.hidden && document.hasFocus() && currentView() === 'claude-chat' && ev.runId && chatRunId() === ev.runId;
  if (ev.type === 'result') {
    if (soundCfg().quietWhenWatching && watching()) return;
    const asking = ev.subtype === 'success' && /[?？]\s*$/.test(String(ev.text || '').trim());
    return notifySound(ev.subtype !== 'success' ? 'claudeError' : asking ? 'claudeQuestion' : 'claudeDone');
  }
  if (ev.type === 'error') {
    if (soundCfg().quietWhenWatching && watching()) return;
    return notifySound('claudeError');
  }
  if (ev.type === 'permission') {
    // 고르는 질문(AskUserQuestion)은 '물어봄', 도구 승인은 '승인 요청'. 보고 있는 대화여도 손이 필요하니 울린다
    return notifySound(ev.toolName === 'AskUserQuestion' ? 'claudeQuestion' : 'permission');
  }
}

/* ---------- 설정 화면 ---------- */

function render() {
  const box = $('#sounds');
  const cfg = soundCfg();
  box.replaceChildren();
  const section = (title, ...rows) => {
    const h = el('div', 'section-head');
    h.appendChild(el('span', null, title));
    const g = el('div', 'group');
    g.append(...rows);
    box.append(h, g);
    return g;
  };
  const row = (title, sub, control, iconName, tone) => {
    const r = el('div', 'row has-icon setting-row');
    if (iconName) {
      const ic = el('span', 'row-icon ' + (tone || 'amber'));
      ic.appendChild(icon(iconName));
      r.appendChild(ic);
    }
    const main = el('span', 'row-main');
    main.appendChild(el('span', 'row-title', title));
    if (sub) main.appendChild(el('span', 'row-sub', sub));
    r.appendChild(main);
    const wrap = el('div', 'setting-control');
    wrap.appendChild(control);
    r.appendChild(wrap);
    return r;
  };
  const toggle = (on, fn) => {
    const b = el('button', 'switch' + (on ? ' on' : ''));
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(on));
    b.appendChild(el('i'));
    b.onclick = () => {
      const v = !b.classList.contains('on');
      b.classList.toggle('on', v);
      b.setAttribute('aria-checked', String(v));
      fn(v);
    };
    return b;
  };
  const vol = el('div', 'range');
  const input = el('input');
  input.type = 'range';
  input.min = '0';
  input.max = '100';
  input.step = '5';
  input.value = String(Math.round(cfg.volume * 100));
  const out = el('span', 'range-val', input.value + '%');
  input.oninput = () => {
    out.textContent = input.value + '%';
    setSoundCfg({ volume: Number(input.value) / 100 });
  };
  input.onchange = () => playSound(soundOf('claudeDone'), Number(input.value) / 100);
  vol.append(input, out);
  section(
    '소리',
    row('소리 켜기', '앱이 열려 있을 때만 나요', toggle(cfg.on, (v) => setSoundCfg({ on: v })), 'volume', 'amber'),
    row('크기', null, vol, 'bell', 'blue'),
    row('보고 있는 대화는 조용히', '지금 보고 있는 대화가 끝난 건 소리를 내지 않아요', toggle(cfg.quietWhenWatching, (v) => setSoundCfg({ quietWhenWatching: v })), 'eye', 'violet'),
  );
  const kinds = SOUND_TYPES.map(([type, label]) => {
    const sel = el('select', 'input sound-sel');
    sel.setAttribute('aria-label', label + ' 소리');
    for (const [k, l] of SOUNDS) {
      const o = el('option', null, l);
      o.value = k;
      o.selected = soundOf(type) === k;
      sel.appendChild(o);
    }
    sel.onchange = () => {
      setSoundCfg({ map: { [type]: sel.value } });
      playSound(sel.value);
    };
    const play = el('button', 'icon-btn', null);
    play.appendChild(icon('play'));
    play.setAttribute('aria-label', '들어 보기');
    play.onclick = () => playSound(sel.value);
    const wrap = el('span', 'sound-pick');
    wrap.append(sel, play);
    return row(label, null, wrap);
  });
  section('종류마다', ...kinds);
  box.appendChild(el('p', 'footnote', '다시 연결할 때 몰려오는 지난 알림은 소리 없이 지나가요. 아이폰은 무음 모드면 나지 않아요.'));
}

registerView('sounds', {
  enter() {
    setHeader({});
    render();
  },
});
