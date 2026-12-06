import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

// 공유 폴더: 폰 웹앱의 "공유" 화면과 Claude 세션(MCP 도구 workdeck-share)이 함께 쓰는 폴더.
// 서버(src/share.ts)와 MCP 서버(src/mcp-share.ts)가 모두 이 파일을 쓴다.
export const shareDir = config.shareDir;
fs.mkdirSync(shareDir, { recursive: true });

const notesFile = path.join(shareDir, '.notes.json');
const runtimeFile = path.join(config.dataDir, 'runtime.json');

export type Kind = 'image' | 'video' | 'audio' | 'text' | 'pdf' | 'file';
export type SharedFile = { name: string; size: number; mtime: number; kind: Kind; note?: string; path: string };

const TEXT_EXT =
  /\.(txt|md|markdown|log|json|jsonl|csv|tsv|js|mjs|cjs|ts|tsx|jsx|py|ps1|psm1|sh|bat|cmd|html|htm|css|scss|xml|yaml|yml|ini|toml|cfg|conf|c|h|cpp|hpp|cs|java|kt|go|rs|gd|gdshader|glsl|hlsl|shader|sql|lua|rb|php|swift|dart|vue|svelte|env|gitignore)$/i;

export function kindOf(name: string): Kind {
  if (/\.(png|jpe?g|gif|webp|avif|bmp|svg|heic|heif)$/i.test(name)) return 'image';
  if (/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(name)) return 'video';
  if (/\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(name)) return 'audio';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (TEXT_EXT.test(name)) return 'text';
  return 'file';
}

// Windows 파일 이름으로 안전하게 (폴더 구분자·예약 문자 제거, 숨김 파일 금지)
export function safeName(name: string) {
  const n = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(-120);
  return n || 'file';
}

// 같은 이름이 있으면 "이름 (2).확장자" 처럼 번호를 붙인다.
export function uniqueName(name: string) {
  const base = safeName(name);
  if (!fs.existsSync(path.join(shareDir, base))) return base;
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!fs.existsSync(path.join(shareDir, n))) return n;
  }
}

// 공유 폴더 안의 파일만 가리키게 한다 (../ 등으로 밖을 못 나감).
export function resolveShared(name: string) {
  if (!name || name !== safeName(name)) return null;
  const p = path.join(shareDir, name);
  return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ? p : null;
}

export function readNotes(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(notesFile, 'utf8'));
  } catch {
    return {};
  }
}

export function setNote(name: string, note?: string) {
  const notes = readNotes();
  if (note) notes[name] = note.slice(0, 1000);
  else delete notes[name];
  fs.writeFileSync(notesFile, JSON.stringify(notes, null, 2));
}

export function listShared(): SharedFile[] {
  const notes = readNotes();
  const out: SharedFile[] = [];
  for (const d of fs.readdirSync(shareDir, { withFileTypes: true })) {
    if (!d.isFile() || d.name.startsWith('.')) continue;
    const p = path.join(shareDir, d.name);
    const st = fs.statSync(p, { throwIfNoEntry: false });
    if (!st) continue;
    out.push({ name: d.name, size: st.size, mtime: st.mtimeMs, kind: kindOf(d.name), note: notes[d.name], path: p });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

export function removeShared(name: string) {
  const p = resolveShared(name);
  if (!p) return false;
  fs.rmSync(p);
  setNote(name);
  return true;
}

// 서버가 시작할 때 접속 주소를 남겨 두면, MCP 서버가 폰에서 열 링크를 만들 수 있다.
export function writeRuntime() {
  fs.writeFileSync(runtimeFile, JSON.stringify({ origin: config.origin, pid: process.pid }));
}
export function shareLink(name: string) {
  let origin = config.origin;
  try {
    origin = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')).origin || origin;
  } catch {}
  return `${origin}/?share=${encodeURIComponent(name)}`;
}
