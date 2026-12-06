#!/usr/bin/env node
// 릴리스 도구 (관리자 전용). 새 버전을 GitHub 릴리스로 낸다 → 사용자 앱이 자동 업데이트로 받는다.
//
//   node tools/release.mjs 1.1.0 [--notes notes.md] [--draft] [--dry-run]
//
// 1) 확인: 버전 형식·지금보다 높은지·git 이 깨끗한지·태그가 없는지
// 2) package.json(+ package-lock.json) 버전 올리기, CHANGELOG.md 맨 위에 항목 추가, 커밋 "릴리스 vX.Y.Z" + 태그 vX.Y.Z
// 3) dist/Workdeck-vX.Y.Z.zip 만들기 — 맨 위 폴더 Workdeck/ 하나, git 에 올라간 파일만(node_modules·data·share·dist 없음),
//    macOS 스크립트(*.sh, *.command)는 실행 권한 0755 + LF, 파일 이름 UTF-8. sha256 계산.
// 4) git push + 태그 push, GitHub 릴리스 만들기(본문 = 바뀐 점 + "sha256: …"), zip 올리기, 공개(--draft 면 초안으로 둠)
// --dry-run: zip 만 만들고 나머지는 무엇을 할지 보여 주기만 한다 (git·GitHub 를 건드리지 않음).
// 토큰: 환경 변수 GITHUB_TOKEN, 없으면 git credential(github.com) 의 비밀번호.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = /releaseRepo:\s*'([^']+)'/.exec(fs.readFileSync(path.join(root, 'src', 'config.ts'), 'utf8'))?.[1] ?? 'dmlduq05/Workdeck';

/* ---------- 인자 ---------- */

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const version = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--notes' && args[i - 1] !== '--out');
const dryRun = flag('--dry-run');
const draft = flag('--draft');
const outDir = path.resolve(root, opt('--out') ?? 'dist');

function die(msg) {
  console.error('\n  [X] ' + msg + '\n');
  process.exit(1);
}
const say = (m) => console.log('  ' + m);
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gitOk = (...a) => {
  try {
    git(...a);
    return true;
  } catch {
    return false;
  }
};

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) die('사용법: node tools/release.mjs 1.1.0 [--notes notes.md] [--draft] [--dry-run]');
const pkgFile = path.join(root, 'package.json');
const lockFile = path.join(root, 'package-lock.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const cmp = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
if (cmp(version, pkg.version) < 0 || (cmp(version, pkg.version) === 0 && !flag('--same'))) die(`새 버전(${version})이 지금 버전(${pkg.version})보다 높아야 합니다.`);
const tag = 'v' + version;
const assetName = `Workdeck-${tag}.zip`;

console.log(`\n  Workdeck 릴리스 ${tag}${dryRun ? '  (연습 — 아무것도 올리지 않음)' : ''}${draft ? '  (초안)' : ''}\n`);

const dirty = git('status', '--porcelain');
if (dirty) {
  if (dryRun) say('[!] 커밋하지 않은 변경이 있습니다 (연습이라 계속합니다):\n' + dirty.split('\n').map((l) => '      ' + l).join('\n'));
  else die('커밋하지 않은 변경이 있습니다. 먼저 커밋하거나 치워 주세요:\n' + dirty);
}
if (gitOk('rev-parse', '-q', '--verify', 'refs/tags/' + tag)) die(`태그 ${tag} 가 이미 있습니다.`);
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') say(`[!] 지금 브랜치는 ${branch} 입니다 (보통 main 에서 냅니다).`);

/* ---------- 바뀐 점 ---------- */

let notes = '';
if (opt('--notes')) notes = fs.readFileSync(path.resolve(opt('--notes')), 'utf8').trim();
else {
  // 지난 태그 이후 커밋 제목들
  const last = (() => {
    try {
      return git('describe', '--tags', '--abbrev=0');
    } catch {
      return '';
    }
  })();
  const log = git('log', '--no-merges', '--format=- %s', ...(last ? [`${last}..HEAD`] : ['-20']));
  notes = log || '- 자잘한 개선';
}
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const changelogFile = path.join(root, 'CHANGELOG.md');
const oldLog = fs.existsSync(changelogFile) ? fs.readFileSync(changelogFile, 'utf8') : '# 변경 기록\n\nWorkdeck 의 버전별 바뀐 점. 새 버전은 앱이 알려 주고 [지금 업데이트] 로 받을 수 있어요.\n';
// 바뀐 점 안의 제목(## …)은 한 단계 내려서 버전 제목 아래에 들어가게
const entry = `## ${tag} — ${today}\n\n${notes.replace(/^(#{1,5}) /gm, '$1# ')}\n`;
const head = /^(# [^\n]*\n(?:\n(?!## )[^\n]*)*\n?)/.exec(oldLog)?.[1] ?? '';
const newLog = head.replace(/\n*$/, '\n\n') + entry + '\n' + oldLog.slice(head.length).replace(/^\n+/, '');

/* ---------- 버전 올리기 ---------- */

const bump = (file, fix) => {
  const raw = fs.readFileSync(file, 'utf8');
  const nl = raw.includes('\r\n') ? '\r\n' : '\n';
  const j = JSON.parse(raw);
  fix(j);
  return JSON.stringify(j, null, 2).replace(/\n/g, nl) + nl;
};
const newPkg = bump(pkgFile, (j) => (j.version = version));
const newLock = fs.existsSync(lockFile)
  ? bump(lockFile, (j) => {
      j.version = version;
      if (j.packages?.['']) j.packages[''].version = version;
    })
  : null;

if (dryRun) {
  say(`package.json 버전 ${pkg.version} → ${version} (연습: 파일은 그대로, zip 안에만)`);
  say('CHANGELOG.md 에 넣을 항목:\n' + entry.split('\n').map((l) => '      ' + l).join('\n'));
} else {
  fs.writeFileSync(pkgFile, newPkg);
  if (newLock) fs.writeFileSync(lockFile, newLock);
  fs.writeFileSync(changelogFile, newLog);
  git('add', 'package.json', 'CHANGELOG.md', ...(newLock ? ['package-lock.json'] : []));
  git('commit', '-m', `릴리스 ${tag}`);
  git('tag', '-a', tag, '-m', `Workdeck ${tag}`);
  say(`커밋·태그 ${tag} 만들었습니다.`);
}

/* ---------- zip ---------- */

// git 에 올라간 파일만 (node_modules·data·share·dist·.git 은 애초에 없다). -z: 한글 이름을 그대로 받는다.
const listed = git('ls-files', '-s', '-z')
  .split('\0')
  .filter(Boolean)
  .map((l) => {
    const m = /^(\d+) [0-9a-f]+ \d+\t(.*)$/s.exec(l);
    return { gitMode: m[1], name: m[2] };
  })
  .filter((f) => f.gitMode !== '120000' && f.gitMode !== '160000'); // 링크·서브모듈 없음
const override = { 'package.json': newPkg, ...(newLock ? { 'package-lock.json': newLock } : {}), 'CHANGELOG.md': newLog };
if (!listed.some((f) => f.name === 'CHANGELOG.md')) listed.push({ gitMode: '100644', name: 'CHANGELOG.md' });
const SKIP = /^(dist|data|share|node_modules)\//;
const files = listed.filter((f) => !SKIP.test(f.name)).sort((a, b) => (a.name < b.name ? -1 : 1));

const isScript = (n) => /\.(sh|command)$/.test(n);
let mtime = new Date();
try {
  mtime = new Date(Number(git('log', '-1', '--format=%ct')) * 1000);
} catch {}

const entries = [];
const dirs = new Set();
for (const f of files) {
  let data = f.name in override ? Buffer.from(override[f.name], 'utf8') : fs.readFileSync(path.join(root, f.name));
  const exec = f.gitMode === '100755' || isScript(f.name);
  if (isScript(f.name)) data = Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'), 'utf8'); // 맥 bash 는 CR 이 있으면 못 읽는다
  const parts = f.name.split('/');
  for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/') + '/');
  entries.push({ name: 'Workdeck/' + f.name, data, mode: exec ? 0o100755 : 0o100644 });
}
const dirEntries = ['Workdeck/', ...[...dirs].sort().map((d) => 'Workdeck/' + d)].map((name) => ({ name, data: Buffer.alloc(0), mode: 0o40755, dir: true }));

export function writeZip(list, when) {
  const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
  const dosDate = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of list) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = zlib.crc32(e.data);
    let method = 0;
    let body = e.data;
    if (!e.dir && e.data.length > 0) {
      const d = zlib.deflateRawSync(e.data, { level: 9 });
      if (d.length < e.data.length) {
        method = 8;
        body = d;
      }
    }
    const flags = 0x0800; // 비트 11: 이름이 UTF-8
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4); // 만든 곳: Unix(3) → 압축 프로그램이 권한(external attrs 상위 16비트)을 읽는다
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(((e.mode << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38); // 0x10 = MS-DOS 폴더 표시
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length, 8);
  end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  if (list.length > 0xffff || offset > 0xffffffff) throw new Error('zip 이 너무 큽니다');
  return Buffer.concat([...chunks, cd, end]);
}

const zip = writeZip([...dirEntries, ...entries], mtime);
fs.mkdirSync(outDir, { recursive: true });
const zipFile = path.join(outDir, assetName);
fs.writeFileSync(zipFile, zip);
const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
say(`zip: ${path.relative(root, zipFile)}  (${entries.length}개 파일, ${(zip.length / 1024 / 1024).toFixed(2)} MB)`);
say(`sha256: ${sha256}`);

const body = `${notes}\n\n---\nsha256: ${sha256}\n`;

if (dryRun) {
  say('');
  say('연습이라 여기까지. 실제로는 이어서:');
  say(`  git commit "릴리스 ${tag}" + git tag ${tag}`);
  say(`  git push origin ${branch} && git push origin ${tag}`);
  say(`  POST https://api.github.com/repos/${REPO}/releases  (tag ${tag}, ${draft ? '초안' : '공개'})`);
  say(`  업로드 ${assetName} → uploads.github.com, 본문:`);
  console.log(body.split('\n').map((l) => '        ' + l).join('\n'));
  process.exit(0);
}

/* ---------- 올리기 ---------- */

function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    const out = execFileSync('git', ['credential', 'fill'], { cwd: root, input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    const pw = /^password=(.*)$/m.exec(out)?.[1];
    if (pw) return pw.trim();
  } catch {}
  return '';
}

async function gh(method, url, data, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'workdeck-release', ...headers },
    body: data == null ? undefined : Buffer.isBuffer(data) ? data : JSON.stringify(data),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const tok = token();
const recover = `되돌리려면: git tag -d ${tag} && git reset --hard HEAD~1   (이미 push 했다면 GitHub 에서 태그·릴리스를 지우세요)`;
if (!tok) die('GitHub 토큰이 없습니다. GITHUB_TOKEN 을 설정하거나 git 으로 github.com 에 한 번 로그인해 두세요.\n  ' + recover);

try {
  git('push', 'origin', 'HEAD');
  git('push', 'origin', tag);
  say('push 했습니다.');
  // 초안으로 만들고 → 파일을 올리고 → 공개 (파일 없는 "최신 릴리스" 가 잠깐이라도 보이지 않게)
  const rel = await gh('POST', `https://api.github.com/repos/${REPO}/releases`, { tag_name: tag, name: `Workdeck ${tag}`, body, draft: true, prerelease: false });
  const up = await gh('POST', `https://uploads.github.com/repos/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(assetName)}`, zip, { 'Content-Type': 'application/zip' });
  if (up.size !== zip.length) throw new Error(`올린 파일 크기가 다릅니다 (${up.size} ≠ ${zip.length})`);
  say(`올렸습니다: ${up.browser_download_url}`);
  if (!draft) {
    const pub = await gh('PATCH', `https://api.github.com/repos/${REPO}/releases/${rel.id}`, { draft: false, make_latest: 'true' });
    say(`공개했습니다: ${pub.html_url}`);
  } else say(`초안으로 두었습니다: ${rel.html_url} (GitHub 에서 [Publish release] 를 누르면 사용자에게 알림이 갑니다)`);
} catch (e) {
  die(e.message + '\n  ' + recover);
}
console.log('');
