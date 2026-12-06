// 첫 화면이 그려지기 전에 밝기·테마·강조 색·글자 크기·간격·아이콘·배경 그림을 정한다 (깜빡임 방지).
// 모듈이 아닌 일반 스크립트로 <head> 에서 바로 실행된다. 설정 화면은 js/appearance.js, 색·모양은 css/themes.css.
//   <html data-theme="light|dark"(밝기) data-skin="deck|ocean|…"(테마) data-density data-radius data-chatbg data-bubble data-motion>
//   + class custom-accent(강조 색 직접) · line-icons(선 아이콘) · has-bg(배경 그림) · reduce-motion · theme-anim(바꾸는 0.45초)
(function () {
  var root = document.documentElement;
  var pref = 'system';
  try {
    pref = JSON.parse(localStorage.getItem('theme')) || 'system';
  } catch (e) {}
  var mq = window.matchMedia('(prefers-color-scheme: dark)');

  // 테마 7개: [이름, 라이트 강조, 다크 강조, 라이트 종이, 다크 종이]. css/themes.css 와 같은 값 (상태 표시줄 색에만 쓴다)
  var SKINS = {
    deck: ['#6d5dfc', '#8c80ff', '#f6f6f9', '#0c0c11'],
    ocean: ['#0a7cff', '#3f9bff', '#f6f6f9', '#0c0c11'],
    forest: ['#14a05a', '#3dd68c', '#f6f6f9', '#0c0c11'],
    sakura: ['#e5508f', '#ff7fb3', '#f6f6f9', '#0c0c11'],
    sunset: ['#f2661c', '#ff8a42', '#f6f6f9', '#0c0c11'],
    mono: ['#1d1b26', '#f1f0f6', '#f6f6f9', '#0c0c11'],
    retro: ['#ff5a6e', '#ff6f80', '#f6f0e2', '#17142a'],
  };
  // 예전 강조 색 이름(2026-11 이전 화면 꾸미기) → 새 테마. coral 은 예전 기본값이라 "고른 적 없음" 으로 본다
  var OLD_ACCENT = { ocean: 'ocean', mint: 'forest', lavender: 'deck', cherry: 'sakura', sunset: 'sunset', mono: 'mono' };

  var DEF = {
    v: 2,
    theme: 'deck',
    accent: '', // '' = 테마 기본, '#rrggbb' = 직접
    scale: 1,
    radius: 'round',
    density: 'cozy',
    icons: 'pixel',
    chatbg: 'none',
    bubble: 'accent',
    motion: 'full',
    bg: null, // { id: 'hero-day' | '<16hex>.jpg', dim: 0~0.9, blur: 0~24 }
    listW: 360,
    sideW: 0,
    navW: 0, // 넓은 화면 사이드바 너비 (0 = 기본)
    navCollapsed: false,
    tabs: null,
  };
  var look = Object.assign({}, DEF);
  try {
    var saved = JSON.parse(localStorage.getItem('appearance')) || {};
    if (!saved.v) {
      // 예전 저장값 옮기기: 강조 색 이름 → 테마, 예전 기본값(coral·먹색 말풍선)은 새 기본으로
      if (saved.accent && OLD_ACCENT[saved.accent]) saved.theme = OLD_ACCENT[saved.accent];
      if (typeof saved.accent === 'string' && !/^#[0-9a-f]{6}$/i.test(saved.accent)) saved.accent = '';
      if (saved.bubble === 'dark') delete saved.bubble;
      saved.v = 2;
    }
    look = Object.assign({}, DEF, saved);
    if (!SKINS[look.theme]) look.theme = 'deck';
  } catch (e) {}

  var dark = false;
  var lastColor = '';
  // 상태 표시줄 색 ≈ 화면 바탕 (강조 색 3~4% + 종이). iOS 는 meta 의 content 만 바꾸면 반영을 안 하거나
  // 일부만 다시 칠해서(검은 띠 오른쪽이 하얗게 남는 등) 태그를 통째로 새로 넣는다. 뷰어·원격 화면처럼 검은 화면에서는 검게.
  function mix(a, b, t) {
    var out = '#';
    for (var i = 1; i < 7; i += 2) {
      var v = Math.round(parseInt(a.substr(i, 2), 16) * t + parseInt(b.substr(i, 2), 16) * (1 - t));
      out += (v < 16 ? '0' : '') + v.toString(16);
    }
    return out;
  }
  function barColor() {
    var s = SKINS[look.theme] || SKINS.deck;
    var acc = /^#[0-9a-f]{6}$/i.test(look.accent || '') ? look.accent : dark ? s[1] : s[0];
    return mix(acc, dark ? s[3] : s[2], dark ? 0.04 : 0.03);
  }
  function paintStatus() {
    var b = document.body;
    var immersive = b && (b.classList.contains('viewer-open') || !!document.querySelector('.app.immersive'));
    var color = immersive ? '#050608' : barColor();
    if (color === lastColor) return;
    lastColor = color;
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) {
      m.remove();
    });
    var meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = color;
    document.head.appendChild(meta);
  }

  function apply() {
    var theme = pref === 'light' || pref === 'dark' ? pref : mq.matches ? 'dark' : 'light';
    root.setAttribute('data-theme', theme);
    dark = theme === 'dark';
    lastColor = '';
    paintStatus();
  }

  // 기본 배경 그림 (홈 히어로 장면) — 올린 그림은 서버 보관함(/api/bg)
  var BUILTIN_BG = { 'hero-morning': '/hero/bg-morning.webp', 'hero-day': '/hero/bg-day.webp', 'hero-evening': '/hero/bg-evening.webp', 'hero-night': '/hero/bg-night.webp' };
  function bgUrl(id) {
    if (BUILTIN_BG[id]) return BUILTIN_BG[id];
    if (/^[0-9a-f]{16}\.(jpg|png|webp)$/.test(id || '')) return '/api/bg/' + id;
    return '';
  }

  function applyLook() {
    var r = root;
    r.removeAttribute('data-accent'); // 예전 강조 색 이름 방식 (style.css 의 :root[data-accent] 규칙을 끈다)
    r.setAttribute('data-skin', look.theme || 'deck');
    var custom = /^#[0-9a-f]{6}$/i.test(look.accent || '');
    r.classList.toggle('custom-accent', custom);
    if (custom) r.style.setProperty('--accent-custom', look.accent);
    else r.style.removeProperty('--accent-custom');
    r.setAttribute('data-radius', look.radius || 'round');
    r.setAttribute('data-density', look.density || 'cozy');
    r.setAttribute('data-chatbg', look.chatbg || 'none');
    r.setAttribute('data-bubble', look.bubble || 'accent');
    r.setAttribute('data-motion', look.motion || 'full');
    r.classList.toggle('reduce-motion', look.motion === 'reduce');
    r.classList.toggle('line-icons', look.icons === 'line');
    r.style.zoom = look.scale && look.scale !== 1 ? String(look.scale) : '';
    r.style.setProperty('--list-w', (look.listW || 360) + 'px');
    if (look.sideW) r.style.setProperty('--side-w', look.sideW + 'px');
    else r.style.removeProperty('--side-w');
    if (look.navW) r.style.setProperty('--nav-w-user', look.navW + 'px');
    else r.style.removeProperty('--nav-w-user');
    r.classList.toggle('side-collapsed', !!look.navCollapsed);
    var bg = look.bg || {};
    var url = bgUrl(bg.id);
    r.classList.toggle('has-bg', !!url);
    if (url) {
      r.style.setProperty('--bg-image', 'url("' + url + '")');
      r.style.setProperty('--bg-dim', String(bg.dim == null ? 0.55 : bg.dim));
      r.style.setProperty('--bg-blur', (bg.blur || 0) + 'px');
    } else ['--bg-image', '--bg-dim', '--bg-blur'].forEach(function (k) { r.style.removeProperty(k); });
    lastColor = '';
    paintStatus();
  }

  // 테마를 바꿀 때 모든 색이 한 번에 0.4초에 걸쳐 넘어가게
  var animTimer = 0;
  function themeAnim() {
    if (look.motion === 'reduce') return;
    root.classList.add('theme-anim');
    clearTimeout(animTimer);
    animTimer = setTimeout(function () {
      root.classList.remove('theme-anim');
    }, 450);
  }

  /* 픽셀 아이콘 크기: 기기 화면 배율(devicePixelRatio)의 정수배만 쓴다 — 16px 그림을 1.6배처럼 어중간하게 키우면
     픽셀 굵기가 들쭉날쭉해진다. 목표(CSS px)에 가장 가까운 "기기 픽셀 16의 배수" 로. 이모티콘(32px 그림)도 같은 규칙. */
  function spriteScale() {
    var dpr = window.devicePixelRatio || 1;
    var z = parseFloat(root.style.zoom) || 1; // 글자 크기(html zoom)도 곱해진다
    var st = root.style;
    function size(target, unit) {
      unit = unit || 16;
      var px = dpr * z;
      return (Math.max(1, Math.round((target * px) / unit)) * unit) / px;
    }
    st.setProperty('--sp-sm', size(16) + 'px');
    st.setProperty('--sp-md', size(24) + 'px');
    st.setProperty('--sp-lg', size(32) + 'px');
    st.setProperty('--sp-xl', size(48) + 'px');
    st.setProperty('--sp-xxl', size(64) + 'px');
    // 픽셀 Claude(clawd.png 16×10 칸): 가로 16px 의 정수배
    st.setProperty('--clawd-w', size(28) + 'px');
    // 이모티콘(32×32 픽셀 그림): 글 속 · 이모티콘 판 · 크게(답변) · 내가 보낸 것
    st.setProperty('--emo-sm', size(28, 32) + 'px');
    st.setProperty('--emo-md', size(64, 32) + 'px');
    st.setProperty('--emo-lg', size(104, 32) + 'px');
    st.setProperty('--emo-xl', size(120, 32) + 'px');
  }

  applyLook();
  apply();
  spriteScale();
  mq.addEventListener('change', apply);
  try {
    matchMedia('(resolution: ' + window.devicePixelRatio + 'dppx)').addEventListener('change', spriteScale);
  } catch (e) {}
  window.addEventListener('resize', spriteScale); // 브라우저 확대(Ctrl +/-)도 배율을 바꾼다

  // 뷰어(body.viewer-open)·원격 화면(.app.immersive)이 열리고 닫힐 때 다시 칠한다
  document.addEventListener('DOMContentLoaded', function () {
    var mo = new MutationObserver(paintStatus);
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
    paintStatus();
  });
  // 홈 화면 앱이 백그라운드에서 돌아오면 iOS 가 색을 잃는 경우가 있어 다시 넣는다
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      lastColor = '';
      paintStatus();
    }
  });

  function save() {
    try {
      localStorage.setItem('appearance', JSON.stringify(look));
    } catch (e) {}
  }

  window.pcrAppearance = {
    defaults: DEF,
    skins: SKINS,
    bgUrl: bgUrl,
    builtinBg: BUILTIN_BG,
    get: function () {
      return Object.assign({}, look);
    },
    set: function (patch) {
      var colorish = 'theme' in patch || 'accent' in patch || 'bg' in patch;
      look = Object.assign({}, look, patch);
      save();
      if (colorish) themeAnim();
      applyLook();
      if ('scale' in patch) spriteScale();
      window.dispatchEvent(new Event('appearance-change'));
    },
    reset: function () {
      var keep = { tabs: look.tabs };
      look = Object.assign({}, DEF);
      try {
        localStorage.removeItem('appearance');
      } catch (e) {}
      themeAnim();
      applyLook();
      spriteScale();
      window.dispatchEvent(new Event('appearance-change'));
      return keep;
    },
  };

  window.pcrTheme = {
    get: function () {
      return pref;
    },
    set: function (p) {
      pref = p;
      try {
        localStorage.setItem('theme', JSON.stringify(p));
      } catch (e) {}
      themeAnim();
      apply();
      window.dispatchEvent(new Event('appearance-change'));
    },
  };
})();

// 홈 화면 앱(standalone) 화면 진단: iOS 일부 버전은 상태 표시줄 아래까지 그리는 모드(black-translucent)에서
// 웹뷰 높이를 상태 표시줄만큼 짧게 잡아 아래가 잘린다. 그래서 상태 표시줄 모드를 default 로 쓰고, 값만 기록해 둔다.
(function () {
  var root = document.documentElement;
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (!standalone) return;
  function fit() {
    var portrait = window.matchMedia('(orientation: portrait)').matches;
    var full = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    var probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:env(safe-area-inset-top);visibility:hidden';
    var probe2 = document.createElement('div');
    probe2.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom);visibility:hidden';
    document.body.append(probe, probe2);
    root.dataset.vh = window.innerHeight + '/' + full + ' st' + probe.offsetHeight + ' sb' + probe2.offsetHeight;
    probe.remove();
    probe2.remove();
  }
  window.addEventListener('resize', fit);
  document.addEventListener('DOMContentLoaded', fit);
})();
