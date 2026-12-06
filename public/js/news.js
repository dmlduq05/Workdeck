// 맞춤 뉴스: 사용자가 고른 주제(키워드)·RSS 피드를 PC가 모아 Claude 가 하루치 브리핑으로 정리한다 (src/news.ts).
// 뉴스 탭 = 달 고르기 + 카테고리 + 날짜별 브리핑·이야기 카드, 카드를 누르면 기사 화면(요약 + 관련 기사 원문 링크).
import { $, el, icon, iconButton, api, toast, toastError, store, sheet, closeSheet } from './core.js';
import { registerView, setHeader, push, currentView, goTab } from './nav.js';
import { skeletonRows, pullToRefresh } from './fx.js';

// list: 리포트 요약 목록, month: '2026-10', reports: 그 달의 리포트 전체(최신 날 먼저), cat: 카테고리 필터
const S = { list: null, month: null, reports: [], cat: 'all', status: null, hasSources: true, focusDay: null };
const imgUrl = (rid, p) => (p ? `/api/news/${rid}/${p}` : '');
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const day = (iso) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
};
const hm = (iso) => {
  const d = new Date(iso);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const catOf = (x) => x.category || '기타';
const shown = (r) => r.items.filter((x) => S.cat === 'all' || catOf(x) === S.cat);
const findItem = (rid, id) => S.reports.find((r) => r.id === rid)?.items.find((x) => x.id === id);
const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/* ---------- 읽음 표시 (이 기기만) ---------- */

const readSet = new Set(store.get('newsRead', []));
function markRead(id) {
  if (readSet.has(id)) return;
  readSet.add(id);
  store.set('newsRead', [...readSet].slice(-800));
}

/* ---------- 불러오기 ---------- */

const months = () => [...new Set((S.list || []).map((r) => r.month))];

async function loadList() {
  const d = await api('/api/news');
  S.list = d.reports;
  S.status = d.status;
  S.hasSources = d.hasSources;
  if (!S.month || !months().includes(S.month)) S.month = months()[0] ?? null;
}

async function loadMonth(ym) {
  S.reports = ym ? (await api('/api/news/month/' + ym)).reports : [];
  if (S.cat !== 'all' && !S.reports.some((r) => r.items.some((x) => catOf(x) === S.cat))) S.cat = 'all';
}

// dayId: 알림으로 열 때 그날이 있는 달로 가서 그날까지 내린다
async function refresh(dayId) {
  try {
    await loadList();
    if (dayId) {
      const m = S.list.find((r) => r.id === dayId)?.month;
      if (m) S.month = m;
      S.focusDay = dayId;
    }
    await loadMonth(S.month);
  } catch (e) {
    toastError(e);
  }
  render();
}

/* ---------- 목록 화면 ---------- */

function render() {
  const box = $('#news');
  if (!box) return;
  if (!S.list) {
    box.replaceChildren(skeletonRows(4));
    return;
  }
  const parts = [];
  if (S.status?.running) parts.push(runningBar());
  else if (S.status?.error) parts.push(el('div', 'news-error', '마지막 만들기 실패: ' + S.status.error));
  if (!S.list.length) {
    parts.push(emptyState());
    box.replaceChildren(...parts);
    return;
  }
  parts.push(monthChips(), catChips());
  let any = false;
  for (const r of S.reports) {
    const items = shown(r);
    if (!items.length && S.cat !== 'all') continue;
    any = true;
    parts.push(daySection(r, items));
  }
  if (!any) parts.push(el('p', 'footnote', '이 달에 이 카테고리 기사가 없습니다'));
  box.replaceChildren(...parts);
  if (S.focusDay) {
    const w = box.querySelector(`[data-day="${S.focusDay}"]`);
    S.focusDay = null;
    requestAnimationFrame(() => w?.scrollIntoView({ block: 'start' }));
  }
}

function runningBar() {
  const b = el('div', 'news-running');
  b.append(el('span', 'spinner'), el('span', '', `뉴스 만드는 중 · ${S.status.step || ''}`));
  return b;
}

function chip(label, active, onClick, count) {
  const c = el('button', 'chip' + (active ? ' accent' : ''));
  c.appendChild(el('span', '', label));
  if (count != null) c.appendChild(el('span', 'news-chip-n', String(count)));
  c.onclick = onClick;
  return c;
}

function monthChips() {
  const row = el('div', 'chip-row news-chips');
  const thisYear = String(new Date().getFullYear());
  for (const m of months()) {
    const [y, mo] = m.split('-');
    const n = S.list.filter((r) => r.month === m).reduce((a, r) => a + r.count, 0);
    row.appendChild(
      chip((y === thisYear ? '' : y + '년 ') + `${+mo}월`, m === S.month, async () => {
        S.month = m;
        await loadMonth(m).catch(toastError);
        render();
        $('#news').closest('.scroll').scrollTop = 0;
      }, n),
    );
  }
  requestAnimationFrame(() => row.querySelector('.accent')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
  return row;
}

function catChips() {
  const counts = new Map();
  for (const r of S.reports) for (const x of r.items) counts.set(catOf(x), (counts.get(catOf(x)) || 0) + 1);
  const row = el('div', 'chip-row news-chips news-cats');
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const pick = (c) => () => {
    S.cat = c;
    render();
  };
  row.appendChild(chip('전체', S.cat === 'all', pick('all'), total));
  for (const [c, n] of [...counts].sort((a, b) => b[1] - a[1])) row.appendChild(chip(c, S.cat === c, pick(c), n));
  return row;
}

// 하루: 브리핑 카드 + 꼭 볼 이야기(큰 카드) + 나머지
function daySection(r, items) {
  const sec = el('div', 'news-week');
  sec.dataset.day = r.id;
  sec.appendChild(briefing(r, items.length));
  const picks = items.filter((x) => r.picks?.includes(x.id));
  const rest = items.filter((x) => !r.picks?.includes(x.id));
  for (const x of picks) sec.appendChild(heroCard(r, x));
  if (rest.length) {
    const list = el('div', 'news-list');
    for (const x of rest) list.appendChild(itemCard(r, x));
    sec.appendChild(list);
  }
  if (!r.items.length) sec.appendChild(el('p', 'footnote', '이 기간에 새 기사가 없었습니다'));
  if (r.errors?.length) sec.appendChild(el('p', 'footnote danger-text', '일부 실패: ' + r.errors.join(' / ')));
  return sec;
}

function briefing(r, n) {
  const c = el('div', 'news-brief');
  const top = el('div', 'news-brief-top');
  top.append(icon('news'), el('span', '', r.label.replace(/^\d{4}년 /, '')));
  c.append(top, el('div', 'news-brief-period', `${hm(r.generatedAt)} 정리 · 기사 ${r.articles ?? '?'}개 → 이야기 ${n}개`));
  if (r.overview) {
    // 길면 4줄까지만, 누르면 펼침
    const t = el('p', 'news-brief-text clamp', r.overview);
    t.onclick = () => t.classList.toggle('clamp');
    c.appendChild(t);
  }
  return c;
}

function thumb(r, x, cls) {
  const t = el('span', cls);
  if (x.thumb) {
    const img = el('img');
    img.decoding = 'async';
    img.alt = '';
    img.src = imgUrl(r.id, x.thumb);
    img.onerror = () => img.remove();
    t.appendChild(img);
  } else t.appendChild(icon('news'));
  return t;
}

function meta(x) {
  const m = el('span', 'news-meta');
  if (S.cat === 'all') m.append(el('span', 'news-cat', catOf(x)));
  m.append(el('span', 'news-src', x.sourceName));
  if (x.related?.length > 1) m.append(el('span', 'sep', '·'), el('span', '', `기사 ${x.related.length}개`));
  return m;
}

function heroCard(r, x) {
  const b = el('button', 'news-hero' + (readSet.has(x.id) ? ' read' : ''));
  if (x.thumb) b.appendChild(thumb(r, x, 'news-hero-img'));
  const body = el('span', 'news-hero-body');
  body.append(meta(x), el('span', 'news-headline', x.headline), el('span', 'news-snippet', x.summary));
  b.appendChild(body);
  b.onclick = () => openArticle(r.id, x.id);
  return b;
}

function itemCard(r, x) {
  const b = el('button', 'news-item' + (readSet.has(x.id) ? ' read' : ''));
  const top = el('span', 'news-item-top');
  if (x.thumb) top.appendChild(thumb(r, x, 'news-item-img'));
  const body = el('span', 'news-item-body');
  body.append(el('span', 'news-headline', x.headline), meta(x));
  top.appendChild(body);
  b.append(top, el('span', 'news-snippet two', x.summary));
  b.onclick = () => openArticle(r.id, x.id);
  return b;
}

function emptyState() {
  const e = el('div', 'empty-state');
  const bi = el('div', 'big-icon');
  bi.appendChild(icon('news'));
  if (!S.hasSources) {
    e.append(bi, el('h2', '', '어떤 뉴스를 볼까요?'), el('p', '', '관심 있는 주제(키워드)나 RSS 피드를 추가하면, 매일 정한 시각에 Claude 가 한눈에 보기 좋게 정리해 드립니다'));
    const b = el('button', 'btn primary', '주제 추가하기');
    b.onclick = openSources;
    e.appendChild(b);
  } else {
    e.append(bi, el('h2', '', '아직 뉴스가 없습니다'), el('p', '', '예약한 시각이 되면 자동으로 만들어집니다'));
    const b = el('button', 'btn primary', '지금 만들기');
    b.onclick = run;
    e.appendChild(b);
  }
  return e;
}

/* ---------- 기사 화면 ---------- */

let art = null; // { rid, id }

function openArticle(rid, id) {
  markRead(id);
  push('news-article', { rid, id });
}

function extLink(href, cls, ...children) {
  const a = el('a', cls);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.append(...children);
  return a;
}

function renderArticle() {
  const r = S.reports.find((x) => x.id === art?.rid);
  const x = findItem(art?.rid, art?.id);
  const box = $('#news-article');
  if (!x) {
    box.replaceChildren(el('p', 'footnote', '기사를 찾을 수 없습니다'));
    return;
  }
  const parts = [];
  if (x.thumb) parts.push(extLink(x.url, 'news-art-img', thumb(r, x, 'news-art-thumb')));

  const head = el('div', 'news-art-head');
  head.append(meta(x), el('h1', '', x.headline));
  if (x.title !== x.headline) head.appendChild(el('div', 'news-art-orig', x.title));
  parts.push(head);
  parts.push(el('p', 'news-art-text', x.summary));
  if (x.tags?.length) {
    const t = el('div', 'chip-row wrap');
    for (const tag of x.tags) t.appendChild(el('span', 'chip static', '#' + tag));
    parts.push(t);
  }
  parts.push(extLink(x.url, 'btn primary wide', icon('external'), '원문 보기'));

  const rel = (x.related || []).filter((y) => y.url !== x.url);
  if (rel.length) {
    parts.push(el('div', 'section-head', `같은 소식 다른 기사 ${rel.length}개`));
    const g = el('div', 'group');
    for (const y of rel) {
      const a = extLink(y.url, 'row nav');
      const main = el('span', 'row-main');
      main.append(el('span', 'row-title news-rel-title', y.title), el('span', 'row-sub', [y.source || host(y.url), y.published ? day(y.published) : ''].filter(Boolean).join(' · ')));
      a.append(main, icon('external', 'chev'));
      g.appendChild(a);
    }
    parts.push(g);
  }
  parts.push(articleNav(x));
  box.replaceChildren(...parts);
  box.closest('.scroll').scrollTop = 0;
}

// 이전/다음: 지금 목록(달·카테고리)에 보이는 순서
function articleNav(x) {
  const flat = S.reports.flatMap((r) => shown(r).map((y) => ({ rid: r.id, y })));
  const i = flat.findIndex((e) => e.y === x);
  const row = el('div', 'news-art-nav');
  for (const [j, label] of [[i - 1, '이전 이야기'], [i + 1, '다음 이야기']]) {
    const e = flat[j];
    const b = el('button', 'news-art-navbtn' + (e ? '' : ' blank'));
    if (e) {
      b.append(el('span', 'k', label), el('span', 'v', e.y.headline));
      b.onclick = () => {
        markRead(e.y.id);
        art = { rid: e.rid, id: e.y.id };
        setHeader({ title: catOf(e.y) });
        renderArticle();
      };
    }
    row.appendChild(b);
  }
  return row;
}

/* ---------- 소스·설정 ---------- */

async function run() {
  try {
    await api('/api/news/run', { body: {} });
    S.status = { running: true, step: '시작' };
    render();
    toast('뉴스를 만들기 시작했습니다. 다 되면 알려 드릴게요');
  } catch (e) {
    toastError(e);
  }
}

const save = (patch) => api('/api/news/sources', { method: 'PUT', body: patch });

// 한 번 눌러 추가하는 추천 주제
const PRESETS = [
  ['AI', 'AI 인공지능', 'ko'],
  ['애플', '애플 Apple', 'ko'],
  ['IT', 'IT 테크', 'ko'],
  ['경제', '경제', 'ko'],
  ['주식', '증시 주식', 'ko'],
  ['부동산', '부동산', 'ko'],
  ['과학', '과학', 'ko'],
  ['스포츠', '스포츠', 'ko'],
  ['영화·드라마', '영화 드라마', 'ko'],
  ['게임', '게임', 'ko'],
  ['Tech (영어)', 'technology', 'en'],
  ['AI (영어)', 'artificial intelligence', 'en'],
];

function seg(opts, state, onChange) {
  const s = el('div', 'segmented');
  for (const [k, label] of opts) {
    const b = el('button', state.v === k ? 'active' : '', label);
    b.onclick = () => {
      state.v = k;
      [...s.children].forEach((x) => x.classList.toggle('active', x === b));
      onChange?.(k);
    };
    s.appendChild(b);
  }
  return s;
}

function switchBtn(on, onChange) {
  const t = el('button', 'switch' + (on ? ' on' : ''));
  t.setAttribute('role', 'switch');
  t.setAttribute('aria-checked', String(on));
  t.appendChild(el('i'));
  t.onclick = () => {
    on = !on;
    t.classList.toggle('on', on);
    t.setAttribute('aria-checked', String(on));
    onChange(on);
  };
  return t;
}

function settingRow(iconName, color, title, sub, end) {
  const r = el('div', 'row has-icon');
  const ri = el('span', 'row-icon ' + color);
  ri.appendChild(icon(iconName));
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title', title));
  if (sub) main.appendChild(el('span', 'row-sub', sub));
  r.append(ri, main, end);
  return r;
}

async function openSources() {
  let cfg;
  try {
    cfg = await api('/api/news/sources');
  } catch (e) {
    return toastError(e);
  }
  const body = el('div', 'news-src-sheet');
  const apply = (d) => {
    cfg = d;
    S.hasSources = cfg.sources.some((s) => s.enabled);
  };

  // 소스 목록
  const list = el('div', 'group');
  const draw = () => {
    list.replaceChildren();
    for (const s of cfg.sources) {
      const row = el('div', 'row has-icon');
      const ic = el('span', 'row-icon ' + (s.type === 'topic' ? 'accent' : 'blue'));
      ic.appendChild(icon(s.type === 'topic' ? 'search' : 'news'));
      const main = el('span', 'row-main');
      const what = s.type === 'topic' ? `"${s.query}" · ${s.lang === 'en' ? '영어권' : '한국'} 뉴스` : `RSS · ${host(s.url)}`;
      main.append(el('span', 'row-title', s.name), el('span', 'row-sub', `${s.category} · ${what}${s.enabled === false ? ' · 꺼짐' : ''}`));
      const end = el('span', 'row-end');
      const tg = el('button', 'btn sm ' + (s.enabled === false ? 'soft' : 'on'), s.enabled === false ? '꺼짐' : '켜짐');
      tg.onclick = async () => {
        s.enabled = s.enabled === false;
        await save({ sources: cfg.sources }).then(apply, toastError);
        draw();
      };
      const del = iconButton('trash', '삭제', async () => {
        await save({ sources: cfg.sources.filter((y) => y !== s) }).then(apply, toastError);
        draw();
      });
      end.append(tg, del);
      row.append(ic, main, end);
      list.appendChild(row);
    }
    if (!cfg.sources.length) list.appendChild(el('div', 'row empty', '아직 없습니다. 아래에서 주제를 추가하세요'));
  };
  draw();

  // 추가
  const form = el('div', 'news-src-form');
  const type = { v: 'topic' };
  const lang = { v: 'ko' };
  const query = el('input', 'input');
  query.placeholder = '검색어 (예: 전기차 배터리, 손흥민, OpenAI)';
  const url = el('input', 'input hidden');
  url.placeholder = 'https://사이트/rss 주소';
  url.inputMode = 'url';
  url.autocapitalize = 'off';
  const name = el('input', 'input');
  name.placeholder = '이름 (선택, 비우면 검색어)';
  const category = el('input', 'input');
  category.placeholder = '카테고리 (선택, 예: IT, 경제, 취미)';
  const focus = el('input', 'input');
  focus.placeholder = '관심사 (선택, 예: 국내 기업 소식 위주로)';
  const langSeg = seg([['ko', '한국 뉴스'], ['en', '영어권 뉴스']], lang);
  const typeSeg = seg([['topic', '주제 (키워드)'], ['rss', 'RSS 피드']], type, (k) => {
    query.classList.toggle('hidden', k !== 'topic');
    langSeg.classList.toggle('hidden', k !== 'topic');
    url.classList.toggle('hidden', k !== 'rss');
    name.placeholder = k === 'topic' ? '이름 (선택, 비우면 검색어)' : '이름 (예: 블로터)';
  });
  const presets = el('div', 'chip-row wrap');
  for (const [label, q, lg] of PRESETS) {
    const b = el('button', 'chip', '+ ' + label);
    b.onclick = async () => {
      try {
        apply(await save({ sources: [...cfg.sources, { type: 'topic', name: label, query: q, lang: lg, category: label.replace(/ \(영어\)$/, '') }] }));
        draw();
        toast(`${label} 추가됨`);
      } catch (e) {
        toastError(e);
      }
    };
    presets.appendChild(b);
  }
  const preview = el('div', 'news-preview');
  const current = () => ({
    type: type.v,
    query: query.value.trim(),
    url: url.value.trim(),
    lang: lang.v,
    name: name.value.trim() || query.value.trim(),
    category: category.value.trim() || undefined,
    focus: focus.value.trim() || undefined,
  });
  const pv = el('button', 'btn soft', '미리 보기');
  pv.onclick = async () => {
    preview.replaceChildren(el('div', 'footnote', '불러오는 중…'));
    try {
      const d = await api('/api/news/preview', { body: current() });
      preview.replaceChildren(
        ...(d.items.length ? d.items.map((x) => el('div', 'news-preview-row', `${x.title}${x.outlet ? ' — ' + x.outlet : ''}`)) : [el('div', 'footnote', '지금은 잡히는 기사가 없습니다')]),
      );
    } catch (e) {
      preview.replaceChildren();
      toastError(e);
    }
  };
  const add = el('button', 'btn primary', '추가');
  add.onclick = async () => {
    const s = current();
    if (s.type === 'topic' ? !s.query : !s.url) return toast(s.type === 'topic' ? '검색어를 넣어 주세요' : 'RSS 주소를 넣어 주세요');
    try {
      apply(await save({ sources: [...cfg.sources, s] }));
      query.value = url.value = name.value = focus.value = category.value = '';
      preview.replaceChildren();
      draw();
      toast(`${s.name} 추가됨 · 다음 뉴스부터 들어갑니다`);
    } catch (e) {
      toastError(e);
    }
  };
  const btns = el('div', 'news-run-row');
  btns.append(pv, add);
  form.append(el('div', 'section-head', '추천 주제'), presets, el('div', 'section-head', '직접 추가'), typeSeg, query, url, langSeg, name, category, focus, btns, preview);

  // 설정
  const sets = el('div', 'group');
  const time = el('input', 'input news-time');
  time.type = 'time';
  time.value = `${String(cfg.schedule.hour).padStart(2, '0')}:${String(cfg.schedule.minute).padStart(2, '0')}`;
  time.onchange = async () => {
    const [h, m] = time.value.split(':').map(Number);
    await save({ schedule: { ...cfg.schedule, hour: h, minute: m } }).then((d) => (apply(d), toast(`매일 ${time.value} 에 만듭니다`)), toastError);
  };
  sets.append(
    settingRow('clock', 'amber', '매일 자동으로 만들기', '잠들어 있었으면 깨어난 뒤에', switchBtn(cfg.schedule.enabled, (on) => save({ schedule: { ...cfg.schedule, enabled: on } }).then(apply, toastError))),
    settingRow('bell', 'green', '만드는 시각', '다 되면 알림이 옵니다', time),
    settingRow('globe', 'violet', '원문 읽고 요약', '더 정확, 대신 느리고 사용량 ↑', switchBtn(cfg.deep, (on) => save({ deep: on }).then(apply, toastError))),
  );
  const look = { v: String(cfg.lookbackHours) };
  const lookSeg = seg([['12', '12시간'], ['24', '24시간'], ['48', '48시간'], ['168', '1주']], look, (k) => save({ lookbackHours: Number(k) }).then(apply, toastError));
  const interests = el('input', 'input');
  interests.placeholder = '전체 관심사 (선택, 예: 스타트업·투자, 정치 기사는 짧게)';
  interests.value = cfg.interests || '';
  interests.onchange = () => save({ interests: interests.value.trim() }).then((d) => (apply(d), toast('저장했습니다')), toastError);

  const runBtn = el('button', 'btn primary wide', '지금 만들기');
  runBtn.onclick = () => (closeSheet(), run());

  body.append(
    el('div', 'section-head', '내 주제·피드'),
    list,
    form,
    el('div', 'section-head', '설정'),
    sets,
    el('div', 'footnote left', '모을 기간'),
    lookSeg,
    interests,
    runBtn,
    el('p', 'footnote', '주제는 Google 뉴스 검색으로 모읍니다. 정리는 이 컴퓨터에 로그인한 Claude 구독을 씁니다.'),
  );
  await sheet({ title: '뉴스 설정', body });
  refresh();
}

/* ---------- 화면 등록 ---------- */

registerView('news', {
  enter(params) {
    setHeader({ actions: [iconButton('settings', '뉴스 설정', openSources)] });
    if (!S.list) render();
    refresh(params?.day);
  },
});

registerView('news-article', {
  enter(params) {
    if (params) art = params;
    const x = findItem(art?.rid, art?.id);
    setHeader({ title: x ? catOf(x) : '기사' });
    renderArticle();
  },
});

// 서버 알림: 진행 상황이 바뀌었거나 다 만들었을 때
export function onNewsEvent(ev) {
  const was = S.status?.running;
  S.status = ev.status;
  if (was && !ev.status?.running && ev.status?.error && currentView() === 'news') toastError(new Error('뉴스 만들기 실패: ' + ev.status.error));
  if (currentView() === 'news') {
    if (was && !ev.status?.running) refresh();
    else render();
  }
}

// 알림·딥 링크 /?news=<날짜>
export function openNews(dayId) {
  goTab('news');
  refresh(dayId);
}

export function initNews() {
  const sc = $('#news')?.closest('.scroll');
  if (sc) pullToRefresh(sc, () => refresh());
}
