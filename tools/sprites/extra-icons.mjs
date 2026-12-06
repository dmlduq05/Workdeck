// 폴더·노트 16px 픽셀 아이콘 (나머지 public/sprites/*.png 는 Aseprite 로 그린 그림).
// 같은 팔레트·같은 격자 규칙(16×16 글자, k = 외곽선)으로 적고 PNG(1x)로 쓴다: node tools/sprites/extra-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../public/sprites');

// 다른 픽셀 아이콘과 같은 팔레트 (밝은 쪽 소문자 / 어두운 쪽 대문자)
const PAL = {
  k: '#231c35', w: '#ffffff', l: '#f3efe6', g: '#c9c3d9', G: '#8d85a8', d: '#4a4266', D: '#332c4c',
  r: '#ff5a6e', R: '#c4344d', n: '#ffb0c4', o: '#ff9346', O: '#d8642a', y: '#ffd447', Y: '#e09b26',
  e: '#5fe08a', E: '#25a864', c: '#5fd3ff', C: '#2b8fe0', p: '#a98bff', P: '#6b4ee6', t: '#c0875a', T: '#7e5233', s: '#ffe1b8',
};

const ICONS = {
  folder: [
    '................',
    '................',
    '..kkkkk.........',
    '.kyyyyyk........',
    '.kyyyyyykkkkkkk.',
    '.kYYYYYYYYYYYYk.',
    '.kkkkkkkkkkkkkk.',
    '.kywyyyyyyyyyyk.',
    '.kyyyyyyyyyyyyk.',
    '.kyyyyyyyyyyyyk.',
    '.kyyyyyyyyyyyyk.',
    '.kyyyyyyyyyyyyk.',
    '.kYYYYYYYYYYYYk.',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  note: [
    '................',
    '..kkkkkkkkkkkk..',
    '..kyyyyyyyyyyk..',
    '..kYYYYYYYYYYk..',
    '..kkkkkkkkkkkk..',
    '..kllllllllllk..',
    '..klGGGGGGGGlk..',
    '..kllllllllllk..',
    '..klGGGGGGGGlk..',
    '..kllllllllllk..',
    '..klGGGGGllllk..',
    '..kllllllllllk..',
    '..kllllllllllk..',
    '..kgggggggggGk..',
    '..kkkkkkkkkkkk..',
    '................',
  ],
};

function png(rows) {
  const W = 16, H = 16;
  if (rows.length !== H || rows.some((r) => r.length !== W)) throw new Error('16×16 이 아님: ' + rows.map((r) => r.length).join(','));
  const raw = Buffer.alloc((W * 4 + 1) * H);
  rows.forEach((row, y) => {
    raw[y * (W * 4 + 1)] = 0; // 필터 없음
    [...row].forEach((ch, x) => {
      const o = y * (W * 4 + 1) + 1 + x * 4;
      if (ch === '.') return;
      const hex = PAL[ch];
      if (!hex) throw new Error('팔레트에 없는 글자: ' + ch);
      raw[o] = parseInt(hex.slice(1, 3), 16);
      raw[o + 1] = parseInt(hex.slice(3, 5), 16);
      raw[o + 2] = parseInt(hex.slice(5, 7), 16);
      raw[o + 3] = 255;
    });
  });
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // 비트 깊이
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

for (const [name, rows] of Object.entries(ICONS)) {
  fs.writeFileSync(path.join(OUT, name + '.png'), png(rows));
  console.log('sprites/' + name + '.png');
}
