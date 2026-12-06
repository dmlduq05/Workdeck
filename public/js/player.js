// 음악·소리 재생기: 화면 아래 미니 플레이어(#player). 탭·화면을 옮기거나 뷰어를 닫아도 계속 재생하고,
// 반복(한 곡·전체·끔), 이전/다음, 구간 이동, 잠금 화면·이어폰 조작(Media Session)을 지원한다.
// 곡 = { name, url, note? }. 공유 파일·채팅 첨부·대화 속 [share:…] 미리보기가 모두 여기로 재생한다.
import { $, el, icon, store } from './core.js';

const REPEAT = ['all', 'one', 'off'];
const REPEAT_LABEL = { all: '전체 반복', one: '한 곡 반복', off: '반복 안 함' };
const P = { audio: null, queue: [], i: -1, repeat: REPEAT.includes(store.get('pcr-repeat')) ? store.get('pcr-repeat') : 'all', seeking: false };

const cur = () => P.queue[P.i] || null;
const time = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');

// 재생 상태가 바뀔 때마다 알림 → 다른 곳(대화 속 재생 버튼·뷰어)이 자기 버튼 모양을 맞춘다
function emit() {
  const c = cur();
  window.dispatchEvent(new CustomEvent('player', { detail: { url: c?.url || null, playing: !!c && !P.audio.paused } }));
}
export const isPlaying = (url) => !!P.audio && cur()?.url === url && !P.audio.paused;

/** 곡 재생. 같은 곡이면 일시정지/이어서 재생을 바꾼다. queue = 이전/다음으로 넘길 목록(없으면 이 곡만). */
export function playTrack(track, queue) {
  init();
  const c = cur();
  if (c && c.url === track.url) return toggle();
  P.queue = queue?.length ? queue : [track];
  P.i = Math.max(0, P.queue.findIndex((t) => t.url === track.url));
  load(true);
}

export function toggle() {
  if (!cur()) return;
  if (P.audio.paused) P.audio.play().catch(() => {});
  else P.audio.pause();
}

function load(play) {
  const c = cur();
  if (!c) return;
  P.audio.src = c.url;
  applyRepeat();
  if (play) P.audio.play().catch(() => {});
  $('#player').classList.remove('hidden');
  $('#player-title').textContent = c.name;
  $('#player-time').textContent = '0:00';
  $('#player-seek').value = 0;
  $('#player-prev').disabled = $('#player-next').disabled = P.queue.length < 2;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: c.name.replace(/\.[^.]+$/, ''),
      artist: c.note || 'Workdeck',
      artwork: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
  emit();
}

function step(d) {
  if (P.queue.length < 2) return void (P.audio.currentTime = 0);
  P.i = (P.i + d + P.queue.length) % P.queue.length;
  load(true);
}

// 한 곡 반복은 audio.loop(끊김 없이 이어짐). 곡이 하나뿐이면 전체 반복도 같은 것.
function applyRepeat() {
  P.audio.loop = P.repeat === 'one' || (P.repeat === 'all' && P.queue.length < 2);
  const b = $('#player-repeat');
  b.classList.toggle('on', P.repeat !== 'off');
  b.replaceChildren(icon(P.repeat === 'one' ? 'repeat-one' : 'repeat'));
  b.setAttribute('aria-label', REPEAT_LABEL[P.repeat]);
  b.title = REPEAT_LABEL[P.repeat];
}

function close() {
  P.audio.pause();
  P.audio.removeAttribute('src');
  P.audio.load();
  P.queue = [];
  P.i = -1;
  $('#player').classList.add('hidden');
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  emit();
}

function init() {
  if (P.audio) return;
  P.audio = new Audio();
  P.audio.preload = 'auto';
  const a = P.audio;
  const seek = $('#player-seek');
  a.addEventListener('play', () => ($('#player-play').replaceChildren(icon('pause')), emit()));
  a.addEventListener('pause', () => ($('#player-play').replaceChildren(icon('play-fill')), emit()));
  a.addEventListener('timeupdate', () => {
    if (!P.seeking && a.duration) seek.value = Math.round((a.currentTime / a.duration) * 1000);
    seek.style.setProperty('--p', seek.value / 10 + '%');
    $('#player-time').textContent = `${time(a.currentTime)} / ${time(a.duration)}`;
    if ('mediaSession' in navigator && a.duration && navigator.mediaSession.setPositionState) {
      try {
        navigator.mediaSession.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: a.playbackRate });
      } catch {}
    }
  });
  a.addEventListener('ended', () => {
    if (P.repeat === 'all' || P.i < P.queue.length - 1) step(1);
    else emit();
  });
  a.addEventListener('error', () => {
    if (a.getAttribute('src')) $('#player-time').textContent = '재생할 수 없는 파일입니다';
  });
  seek.addEventListener('input', () => {
    P.seeking = true;
    seek.style.setProperty('--p', seek.value / 10 + '%');
    if (a.duration) $('#player-time').textContent = `${time((seek.value / 1000) * a.duration)} / ${time(a.duration)}`;
  });
  seek.addEventListener('change', () => {
    if (a.duration) a.currentTime = (seek.value / 1000) * a.duration;
    P.seeking = false;
  });
  $('#player-play').onclick = toggle;
  $('#player-prev').onclick = () => (a.currentTime > 3 ? (a.currentTime = 0) : step(-1));
  $('#player-next').onclick = () => step(1);
  $('#player-close').onclick = close;
  $('#player-repeat').onclick = () => {
    P.repeat = REPEAT[(REPEAT.indexOf(P.repeat) + 1) % REPEAT.length];
    store.set('pcr-repeat', P.repeat);
    applyRepeat();
  };
  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const on = (k, f) => {
      try {
        ms.setActionHandler(k, f);
      } catch {}
    };
    on('play', () => a.play());
    on('pause', () => a.pause());
    on('previoustrack', () => step(-1));
    on('nexttrack', () => step(1));
    on('seekto', (d) => (a.currentTime = d.seekTime));
    on('seekbackward', (d) => (a.currentTime = Math.max(0, a.currentTime - (d.seekOffset || 10))));
    on('seekforward', (d) => (a.currentTime = Math.min(a.duration || 0, a.currentTime + (d.seekOffset || 10))));
  }
}

/** 둥근 재생/일시정지 버튼 — 대화 속 미리보기·첨부·뷰어에서 씀. 전역 재생기 상태를 따라 모양이 바뀐다. */
export function playButton(track, queue, cls = 'play-btn') {
  const b = el('button', cls);
  b.type = 'button';
  let seen = false;
  const draw = () => {
    if (b.isConnected) seen = true;
    else if (seen) return window.removeEventListener('player', draw); // 화면에서 빠진 버튼은 정리
    const on = isPlaying(track.url);
    b.replaceChildren(icon(on ? 'pause' : 'play-fill'));
    b.classList.toggle('playing', on);
    b.setAttribute('aria-label', on ? '일시정지' : '재생');
  };
  draw();
  b.onclick = (e) => {
    e.stopPropagation();
    playTrack(track, typeof queue === 'function' ? queue() : queue);
  };
  window.addEventListener('player', draw);
  return b;
}
