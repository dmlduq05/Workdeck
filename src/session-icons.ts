import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import type { Router } from 'express';
import { config } from './config.ts';
import { getPrefs, patchPrefs } from './prefs.ts';

// 세션 아이콘으로 올린 그림 (Claude 세션 목록 줄 앞 — workdeck 에서 가져옴). 화면이 96px 정사각 PNG 로 줄여서 보낸다.
// 이름 = 내용 해시라 같은 그림을 또 올려도 하나만 남는다. 어느 세션이 쓰는지는 설정 sessionIcons('c:<id>').
// 용량을 작게 묶는다: 한 장 48KB · 한 변 128px 까지, 쓰는 것까지 합쳐 24장 · 모두 1MB.
// 꽉 차면 안 쓰는 것 중 오래된 것부터 지우고, 모두 쓰는 중이면 거절(409).
const ICON_DIR = path.join(config.dataDir, 'session-icons');
const ICON_ID = /^[0-9a-f]{16}$/;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const ICON_LIMIT = { bytes: 48 * 1024, side: 128, files: 24, total: 1024 * 1024 };

function iconFiles() {
  let names: string[] = [];
  try {
    names = fs.readdirSync(ICON_DIR).filter((f) => f.endsWith('.png') && ICON_ID.test(f.slice(0, -4)));
  } catch {}
  return names.map((f) => {
    const st = fs.statSync(path.join(ICON_DIR, f));
    return { f, id: f.slice(0, -4), size: st.size, at: st.mtimeMs };
  });
}

// 세션을 지우면 그 세션의 아이콘 설정도 뺀다
export function forgetSessionIcon(sessionId: string) {
  if (getPrefs().sessionIcons?.[sessionId]) patchPrefs({ sessionIcons: { [sessionId]: '' } });
}

export function sessionIconsRouter(): Router {
  const r = express.Router();
  r.get('/', (_req, res) => {
    const files = iconFiles().sort((a, b) => b.at - a.at);
    res.json({ items: files.map(({ id, size, at }) => ({ id, size, at })), used: files.reduce((n, x) => n + x.size, 0), limit: ICON_LIMIT });
  });
  r.post('/', express.raw({ type: 'image/png', limit: '64kb' }), (req, res) => {
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length < 60 || !body.subarray(0, 8).equals(PNG_SIG)) return void res.status(400).json({ error: 'PNG 그림만 올릴 수 있어요' });
    if (body.length > ICON_LIMIT.bytes) return void res.status(413).json({ error: `그림이 너무 커요 (${Math.round(ICON_LIMIT.bytes / 1024)}KB 까지)` });
    // 크기(IHDR 의 너비·높이) — 화면이 줄여 보내지 않은 큰 그림은 받지 않는다
    const w = body.readUInt32BE(16);
    const hgt = body.readUInt32BE(20);
    if (body.toString('latin1', 12, 16) !== 'IHDR' || !w || !hgt || w > ICON_LIMIT.side || hgt > ICON_LIMIT.side) {
      return void res.status(400).json({ error: `${ICON_LIMIT.side}px 까지의 정사각 그림만 받아요` });
    }
    fs.mkdirSync(ICON_DIR, { recursive: true });
    const id = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16);
    const file = path.join(ICON_DIR, id + '.png');
    if (fs.existsSync(file)) {
      fs.utimesSync(file, new Date(), new Date()); // 다시 올리면 목록 맨 앞으로
      return void res.json({ id });
    }
    // 자리 만들기: 장 수·전체 크기를 넘으면 어느 세션도 안 쓰는 것 중 오래된 것부터 지운다
    const usedIds = new Set(Object.values(getPrefs().sessionIcons ?? {}).filter((v) => v.startsWith('c:')).map((v) => v.slice(2)));
    const files = iconFiles();
    let count = files.length;
    let total = files.reduce((n, x) => n + x.size, 0);
    const spare = files.filter((x) => !usedIds.has(x.id)).sort((a, b) => a.at - b.at);
    while ((count + 1 > ICON_LIMIT.files || total + body.length > ICON_LIMIT.total) && spare.length) {
      const x = spare.shift()!;
      fs.rmSync(path.join(ICON_DIR, x.f), { force: true });
      count--;
      total -= x.size;
    }
    if (count + 1 > ICON_LIMIT.files || total + body.length > ICON_LIMIT.total) {
      return void res.status(409).json({ error: `내 그림이 꽉 찼어요 (${ICON_LIMIT.files}장 · ${Math.round(ICON_LIMIT.total / 1024 / 1024)}MB) — 안 쓰는 그림을 지워 주세요` });
    }
    fs.writeFileSync(file, body);
    res.json({ id });
  });
  r.get('/:id', (req, res) => {
    const id = req.params.id.replace(/\.png$/, '');
    if (!ICON_ID.test(id)) return void res.status(404).end();
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); // 이름이 내용 해시
    res.sendFile(path.join(ICON_DIR, id + '.png'), (err) => err && !res.headersSent && res.status(404).end());
  });
  r.delete('/:id', (req, res) => {
    const id = req.params.id;
    if (!ICON_ID.test(id)) return void res.status(404).end();
    fs.rmSync(path.join(ICON_DIR, id + '.png'), { force: true });
    // 이 그림을 쓰던 세션은 기본 아이콘으로
    const drop = Object.entries(getPrefs().sessionIcons ?? {}).filter(([, v]) => v === 'c:' + id).map(([k]) => [k, '']);
    if (drop.length) patchPrefs({ sessionIcons: Object.fromEntries(drop) });
    res.json({ ok: true, reset: drop.length });
  });
  return r;
}
