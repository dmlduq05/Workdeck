// Claude 답변용 작은 마크다운 렌더러. HTML 문자열을 만들지 않고 DOM 노드로만 조립해서 주입을 원천 차단한다.
import { el, icon, copyText } from './core.js';
import { shareEmbed, shareAlbum } from './share.js';

const BLOCK_START = /^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\|)/;

export function renderMarkdown(container, src) {
  container.classList.add('md');
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/);
    if (fence) {
      const close = new RegExp('^\\s*' + fence[1][0] + '{' + fence[1].length + ',}\\s*$');
      const buf = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) buf.push(lines[i++]);
      i++;
      container.appendChild(codeBlock(buf.join('\n'), fence[2]));
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const e = el('h' + Math.min(6, h[1].length + 2));
      inline(e, h[2].replace(/\s#+\s*$/, ''));
      container.appendChild(e);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      container.appendChild(el('hr'));
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      container.appendChild(table(rows));
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      const q = el('blockquote');
      renderMarkdown(q, buf.join('\n'));
      q.classList.remove('md');
      container.appendChild(q);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      i = list(container, lines, i);
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !(buf.length && BLOCK_START.test(lines[i]))) buf.push(lines[i++]);
    const p = el('p');
    inline(p, buf.join('\n'));
    container.appendChild(p);
  }
  groupAlbums(container);
}

// 그림 공유([share:a.png])가 2장 이상 이어지면 카톡처럼 한 묶음(격자)으로 합친다.
// 1) 한 문단 안에서 줄바꿈만 사이에 두고 이어진 그림들  2) 그림만 있는 문단이 빈 줄을 사이에 두고 이어진 경우
function groupAlbums(container) {
  const isImg = (n) => n.nodeType === 1 && n.classList.contains('share-embed') && n.classList.contains('image');
  const isGap = (n) => (n.nodeType === 3 && !n.textContent.trim()) || (n.nodeType === 1 && n.tagName === 'BR');
  for (const p of container.querySelectorAll(':scope > p')) {
    const nodes = [...p.childNodes];
    for (let i = 0; i < nodes.length; ) {
      if (!isImg(nodes[i])) {
        i++;
        continue;
      }
      const run = [nodes[i]];
      let j = i + 1;
      let last = i;
      while (j < nodes.length && (isImg(nodes[j]) || isGap(nodes[j]))) {
        if (isImg(nodes[j])) {
          run.push(nodes[j]);
          last = j;
        }
        j++;
      }
      if (run.length >= 2) {
        nodes[i].before(shareAlbum(run.map((n) => n.dataset.name)));
        for (let k = i; k <= last; k++) nodes[k].remove();
        // 묶음 바로 앞의 줄바꿈은 지운다 (설명 글과 묶음 사이 빈 줄이 생기지 않게)
        const prev = p.querySelector('.share-album')?.previousSibling;
        if (prev?.nodeType === 1 && prev.tagName === 'BR') prev.remove();
      }
      i = last + 1;
    }
  }
  groupAlbumParagraphs(container);
}

function groupAlbumParagraphs(container) {
  const imageNames = (p) => {
    if (p.tagName !== 'P') return null;
    const names = [];
    for (const c of p.childNodes) {
      if (c.nodeType === 3 && !c.textContent.trim()) continue;
      if (c.nodeType === 1 && c.tagName === 'BR') continue;
      if (c.nodeType === 1 && c.classList.contains('share-embed') && c.classList.contains('image')) names.push(c.dataset.name);
      else return null;
    }
    return names.length ? names : null;
  };
  let run = [];
  const flush = () => {
    const names = run.flatMap((x) => x.names);
    if (names.length >= 2) {
      run[0].p.replaceWith(shareAlbum(names));
      for (const x of run.slice(1)) x.p.remove();
    }
    run = [];
  };
  for (const p of [...container.children]) {
    const names = imageNames(p);
    if (names) run.push({ p, names });
    else flush();
  }
  flush();
}

function list(container, lines, i) {
  const base = lines[i].match(/^(\s*)/)[1].length;
  const ordered = /^\s*\d/.test(lines[i]);
  const root = el(ordered ? 'ol' : 'ul');
  if (ordered) root.start = parseInt(lines[i].trim(), 10) || 1;
  let li = null;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // 빈 줄 다음에 같은 목록이 이어지면 계속한다.
      if (i + 1 < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i + 1])) {
        i++;
        continue;
      }
      break;
    }
    const m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    const indent = line.match(/^(\s*)/)[1].length;
    // 바깥 단계로 돌아갔거나 같은 단계에서 목록 종류(번호/글머리)가 바뀌면 이 목록을 끝낸다.
    if (m && (indent < base || (indent <= base + 1 && /^\d/.test(m[2]) !== ordered))) break;
    if (m && indent <= base + 1) {
      li = el('li');
      const task = m[3].match(/^\[([ xX])\]\s+(.*)$/);
      inline(li, task ? (task[1] === ' ' ? '☐ ' : '☑ ') + task[2] : m[3]);
      root.appendChild(li);
      i++;
    } else if (m && indent > base && li) {
      i = list(li, lines, i);
    } else if (indent > base && li) {
      li.appendChild(document.createTextNode(' '));
      inline(li, line.trim());
      i++;
    } else break;
  }
  container.appendChild(root);
  return i;
}

function table(rows) {
  const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const wrap = el('div', 'table-wrap');
  const t = el('table');
  const head = el('tr');
  for (const c of cells(rows[0])) inline(head.appendChild(el('th')), c);
  t.appendChild(el('thead')).appendChild(head);
  const body = t.appendChild(el('tbody'));
  for (const r of rows.slice(2)) {
    const tr = el('tr');
    for (const c of cells(r)) inline(tr.appendChild(el('td')), c);
    body.appendChild(tr);
  }
  wrap.appendChild(t);
  return wrap;
}

export function codeBlock(code, lang = '') {
  const box = el('div', 'codeblock');
  const head = el('div', 'codeblock-head');
  head.appendChild(el('span', null, lang || 'code'));
  const copy = el('button');
  copy.append(icon('copy'), '복사');
  copy.onclick = () => copyText(code);
  head.appendChild(copy);
  box.appendChild(head);
  const pre = el('pre');
  highlight(pre, code, lang);
  box.appendChild(pre);
  return box;
}

/* ---------- 코드 색칠 ---------- */
// 언어별 문법 분석 대신 주석·문자열·숫자·키워드만 칠하는 가벼운 방식. 이것도 DOM 노드로만 만든다.

const KEYWORDS = new Set(
  (
    'abstract and as async await break case catch class const continue def default del delete do elif else enum export extends ' +
    'false finally fn for foreach from func function go if impl import in instanceof interface is lambda let loop match mod module ' +
    'mut namespace new nil None none not null of or package pass private protected pub public raise readonly return self static struct ' +
    'super switch this throw True False true try type typeof undefined use using var void while with yield ' +
    'param begin process end elseif then fi done esac local echo' // PowerShell / 셸
  ).split(' '),
);
const SQL_WORDS = new Set(
  'select from where insert into update set values join left right inner outer on group by order limit create table drop alter index primary key and or not null as distinct having count delete'.split(' '),
);
const HASH_LANGS = /^(py|python|sh|bash|zsh|shell|console|ps1|powershell|pwsh|yaml|yml|toml|rb|ruby|r|dockerfile|makefile|ini|conf|gitignore)$/;
const SLASH_LANGS = /^(js|jsx|mjs|cjs|ts|tsx|javascript|typescript|json|jsonc|c|h|cpp|cc|hpp|cs|csharp|java|kt|kotlin|go|rust|rs|swift|php|dart|scala|css|scss|less|glsl|hlsl|shader|gdscript|gd)$/;
const STRINGS = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|` + '`(?:[^`\\\\]|\\\\.)*`';
const REST = String.raw`\b(0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b|(\$?[A-Za-z_][\w]*)`;

function highlight(pre, code, lang) {
  const L = (lang || '').toLowerCase();
  const hash = HASH_LANGS.test(L);
  const slash = SLASH_LANGS.test(L);
  const sql = /^(sql|sqlite|psql|mysql)$/.test(L);
  if ((!hash && !slash && !sql) || code.length > 30_000) {
    pre.textContent = code;
    return;
  }
  const comments = [];
  if (slash) comments.push(String.raw`\/\/[^\n]*`, String.raw`\/\*[\s\S]*?\*\/`);
  if (/^(ps1|powershell|pwsh)$/.test(L)) comments.push(String.raw`<#[\s\S]*?#>`);
  if (hash) comments.push(String.raw`#[^\n]*`);
  if (sql) comments.push(String.raw`--[^\n]*`);
  const re = new RegExp(`(${comments.join('|')})|(${STRINGS})|${REST}`, 'gi');
  let last = 0;
  const add = (cls, t) => {
    if (!t) return;
    pre.appendChild(cls ? el('span', cls, t) : document.createTextNode(t));
  };
  for (let m; (m = re.exec(code)); ) {
    if (m.index > last) add(null, code.slice(last, m.index));
    if (m[1]) add('tok-c', m[1]);
    else if (m[2]) add('tok-s', m[2]);
    else if (m[3]) add('tok-n', m[3]);
    else if (m[4]) {
      const w = m[4];
      const kw = sql ? SQL_WORDS.has(w.toLowerCase()) : KEYWORDS.has(w);
      add(w.startsWith('$') ? 'tok-v' : kw ? 'tok-k' : null, w);
    }
    last = re.lastIndex;
  }
  add(null, code.slice(last));
}

// 인라인: `코드`, **굵게**, *기울임*, ~~취소선~~, [링크](https://...), 맨 URL, 줄바꿈,
// [share:파일이름] (공유 폴더 파일을 그 자리에 이미지·영상·파일 카드로 보여 준다)
const INLINE =
  /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])|\[(?:share|post):\s*([^\]\n]+?)\s*\]|\[emo:\s*([\w-]+)\s*\]/g;

// [emo:이름] 이모티콘 (앱에서 연 세션만 쓴다). 한 줄에 그것만 있으면 크게, 문장 속이면 글자 크기 정도로.
const EMO_ONLY = /^\[emo:\s*[\w-]+\s*\]$/;
function emoticon(name, big) {
  const img = el('img', 'emo' + (big ? ' big' : ''));
  img.src = `/emoticons/${name.toLowerCase()}.png`;
  img.alt = '';
  img.draggable = false;
  img.onerror = () => img.remove(); // 없는 이름이면 조용히 뺀다
  return img;
}

export function inline(parent, text) {
  // 굵게 안의 기울임처럼 재귀로 들어가므로 호출마다 정규식(lastIndex)을 따로 쓴다.
  const re = new RegExp(INLINE.source, 'g');
  let last = 0;
  for (let m; (m = re.exec(text)); ) {
    let start = m.index;
    if (m[10] !== undefined) {
      start += m[9].length; // 기울임 앞의 경계 문자는 일반 텍스트로 둔다
    }
    if (start > last) addText(parent, text.slice(last, start));
    if (m[1]) parent.appendChild(el('code', null, m[2]));
    else if (m[3] !== undefined || m[4] !== undefined) inline(parent.appendChild(el('strong')), m[3] ?? m[4]);
    else if (m[5] !== undefined) inline(parent.appendChild(el('del')), m[5]);
    else if (m[6] !== undefined) parent.appendChild(link(m[6], m[7]));
    else if (m[8] !== undefined) parent.appendChild(link(m[8], m[8]));
    else if (m[10] !== undefined) inline(parent.appendChild(el('em')), m[10]);
    else if (m[11] !== undefined) parent.appendChild(shareEmbed(m[11]));
    else if (m[12] !== undefined) parent.appendChild(emoticon(m[12], EMO_ONLY.test(text.trim())));
    last = re.lastIndex;
  }
  if (last < text.length) addText(parent, text.slice(last));
}

function link(label, href) {
  const a = el('a', null, label);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  // 공유 폴더 링크(Claude 의 share_file 결과)는 새 창 대신 앱 안의 뷰어로 연다.
  try {
    const u = new URL(href);
    if (u.origin === location.origin && u.searchParams.get('share')) {
      a.onclick = (e) => {
        e.preventDefault();
        import('./share.js').then((m) => m.openShared(u.searchParams.get('share')));
      };
    }
  } catch {}
  return a;
}

function addText(parent, s) {
  const parts = s.split('\n');
  parts.forEach((p, i) => {
    if (i) parent.appendChild(el('br'));
    if (p) parent.appendChild(document.createTextNode(p));
  });
}
