// 픽셀 아이콘 (16px, public/sprites). 탭 막대·사이드바·홈 타일·더보기 줄·빈 화면·묶음 머리에 붙인다.
// 크기는 theme.js 의 --sp-* (기기 화면 배율의 정수배). 화면 꾸미기 › 아이콘 '선' 이면 원래 선 아이콘(svg)이 보인다.
// 화면 코드를 고치지 않으려고, 이미 있는 요소에 data-spr 을 붙이면 CSS(themes.css [data-spr])가 그림으로 바꾼다.
import { el } from './core.js';

// 탭 → 그림 (Claude 는 픽셀 Claude 마스코트 js/mascot.js 를 그대로 쓴다)
export const TAB_SPR = {
  home: 'home',
  plan: 'schedule',
  notes: 'note',
  news: 'news',
  status: 'pc',
  more: 'more',
};

export function sprite(name, size = 'md', cls = '') {
  const img = el('img', `spr spr-${size}${cls ? ' ' + cls : ''}`);
  img.src = `/sprites/${name}.png`;
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  return img;
}

// 선택자 → 그림. 화면이 다시 그려져도 붙도록 #app 아래 변화를 보고 다시 붙인다.
const RULES = [
  // 홈 숫자 타일 · 카드 머리
  ['.home-tile.tile-events .tile-ic', 'schedule'],
  ['.home-tile.tile-todos .tile-ic', 'note'],
  ['.home-tile.tile-done .tile-ic', 'tasks'],
  ['.home-card-events > .hc-head > .row-icon', 'schedule'],
  ['.home-card-todos > .hc-head > .row-icon', 'tasks'],
  ['.home-card-pc > .hc-head > .row-icon', 'pc'],
  ['.home-card-news > .hc-head > .row-icon', 'news'],
  ['.home-card-notes > .hc-head > .row-icon', 'note'],
  ['.home-next .hn-ic', 'bell'],
  // 더보기
  ['.row[data-push="share"] > .row-icon', 'link'],
  ['.row[data-push="devices"] > .row-icon', 'phone'],
  ['.row[data-push="setup"] > .row-icon', 'rocket'],
  ['.row[data-push="tailscale"] > .row-icon', 'link'],
  ['#pair-admin-row > .row-icon', 'phone'],
  ['#about-info > .row > .row-icon', 'logo'],
  ['#update-slot .row-icon', 'rocket'], // 업데이트 줄 (js/update.js)
  ['.row[data-push="appearance"] > .row-icon', 'palette'],
  ['.row[data-push="sounds"] > .row-icon', 'bell'],
  ['.row[data-push="shortcuts"] > .row-icon', 'keyboard'],
  ['.row[data-push="usage"] > .row-icon', 'chart'],
  // 빈 화면
  ['.empty-state .big-icon:has(use[href="#i-share"])', 'link'],
  ['.empty-state .big-icon', 'empty'],
  ['.empty-row .empty-ic', 'empty'],
];
// 묶음 머리 글자 → 그림 (더보기 · 화면 꾸미기 · 소리 · 단축키)
const HEADS = {
  연결: 'phone',
  파일: 'link',
  정보: 'logo',
  알림: 'bell',
  뉴스: 'news',
  화면: 'palette',
  테마: 'palette',
  강조색: 'sun',
  '강조 색': 'sun',
  '배경 그림': 'moon',
  '읽기 편하게': 'coffee',
  '글자·모양': 'coffee',
  대화: 'claude',
  '탭 구성': 'more',
  '넓은 화면 (PC·맥)': 'laptop',
  소리: 'bell',
  단축키: 'keyboard',
  탭: 'more',
};

function decorate(root) {
  for (const [sel, name] of RULES) {
    for (const n of root.querySelectorAll(sel)) if (!n.dataset.spr) n.dataset.spr = name;
  }
  for (const h of root.querySelectorAll('.view[data-view="more"] .section-head, .view[data-view="appearance"] .section-head, .view[data-view="sounds"] .section-head, .view[data-view="shortcuts"] .section-head')) {
    if (h.dataset.spr) continue;
    const name = HEADS[h.firstElementChild?.textContent?.trim()];
    if (name) h.dataset.spr = name;
  }
}

export function initSprites() {
  const app = document.getElementById('app');
  if (!app) return;
  decorate(app);
  let raf = 0;
  new MutationObserver((list) => {
    // 대화·터미널이 흘러 들어오는 동안은 볼 것이 없다
    if (raf || list.every((m) => m.target.closest?.('#chat, #term-out, .composer-wrap'))) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      decorate(app);
    });
  }).observe(app, { childList: true, subtree: true });
}
