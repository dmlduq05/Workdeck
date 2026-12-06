// 작은 zip 읽기 (자동 업데이트가 릴리스 zip 을 푼다). Node 에는 zip 이 없어 직접 읽는다.
// 저장(0)·deflate(8) 만, zip64·암호화는 받지 않는다. 경로 밖으로 나가는 이름(.. · 절대 경로 · 드라이브)은 거부한다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export type ZipEntry = { name: string; dir: boolean; mode: number; data?: Buffer };

const MAX_TOTAL = 400 * 1024 * 1024; // 풀었을 때 400MB 넘으면 이상한 파일

export function readZip(buf: Buffer): ZipEntry[] {
  // 끝 부분(End of central directory)을 찾는다 — 주석이 붙어 있을 수 있어 뒤에서부터 찾는다
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip 파일이 아니에요');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error('zip64 는 지원하지 않아요');
  if (cdOff + cdSize > buf.length) throw new Error('zip 파일이 잘렸어요');
  const out: ZipEntry[] = [];
  let p = cdOff;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 목차가 깨졌어요');
    const madeBy = buf.readUInt16LE(p + 4) >> 8; // 3 = Unix
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const ext = buf.readUInt32LE(p + 38);
    const loff = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw new Error('암호가 걸린 zip 이에요');
    // 비트 11 = UTF-8 이름. 아니어도 우리 릴리스는 UTF-8 로 만든다.
    const name = rawName.toString('utf8').replace(/\\/g, '/');
    if (!safeName(name)) throw new Error('zip 안에 이상한 경로가 있어요: ' + name);
    const dir = name.endsWith('/');
    const unixMode = madeBy === 3 ? (ext >>> 16) & 0o777 : 0;
    if (madeBy === 3 && ((ext >>> 16) & 0o170000) === 0o120000) throw new Error('zip 안에 링크가 있어요: ' + name);
    if (dir) {
      out.push({ name, dir, mode: unixMode || 0o755 });
      continue;
    }
    if (buf.readUInt32LE(loff) !== 0x04034b50) throw new Error('zip 파일 머리가 깨졌어요');
    const start = loff + 30 + buf.readUInt16LE(loff + 26) + buf.readUInt16LE(loff + 28);
    const comp = buf.subarray(start, start + csize);
    total += usize;
    if (total > MAX_TOTAL) throw new Error('zip 이 너무 커요');
    let data: Buffer;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) data = zlib.inflateRawSync(comp, { maxOutputLength: usize + 1 });
    else throw new Error('지원하지 않는 압축 방식이에요 (' + method + ')');
    if (data.length !== usize || zlib.crc32(data) !== crc) throw new Error('zip 안의 파일이 깨졌어요: ' + name);
    out.push({ name, dir, mode: unixMode || 0o644, data });
  }
  return out;
}

function safeName(name: string) {
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('\0')) return false;
  return !name.split('/').some((s) => s === '..');
}

// 모두 맨 위 폴더 하나(Workdeck/) 안에 있으면 그 폴더를 벗겨서 dest 에 푼다. 실행 권한(0755)은 macOS 에서 살린다.
export function extractZip(buf: Buffer, dest: string) {
  const entries = readZip(buf);
  const tops = new Set(entries.map((e) => e.name.split('/')[0]));
  const strip = tops.size === 1 && entries.every((e) => e.name.includes('/')) ? [...tops][0] + '/' : '';
  fs.mkdirSync(dest, { recursive: true });
  const root = path.resolve(dest);
  let files = 0;
  for (const e of entries) {
    const rel = strip ? e.name.slice(strip.length) : e.name;
    if (!rel) continue;
    const to = path.resolve(root, rel);
    if (to !== root && !to.startsWith(root + path.sep)) throw new Error('zip 안에 이상한 경로가 있어요: ' + e.name);
    if (e.dir) {
      fs.mkdirSync(to, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, e.data!);
    if (process.platform !== 'win32') fs.chmodSync(to, e.mode & 0o111 ? 0o755 : 0o644);
    files++;
  }
  return files;
}
