// 배경 그림 보관함 (화면 꾸미기 › 배경 그림). 어떤 그림을 쓸지·덮개·흐림은 기기마다(화면 쪽 localStorage),
// 올린 그림 파일만 여기(data/bg) 모아 둔다. 화면이 올리기 전에 긴 변 2560px JPEG 로 줄여서 보낸다. (Workdeck settings.ts 에서 가져옴)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express, { type Router } from 'express';
import { config } from './config.ts';

const BG_DIR = path.join(config.dataDir, 'bg');
const ID = /^[0-9a-f]{16}\.(jpg|png|webp)$/;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_FILES = 24;

function list() {
  let files: string[] = [];
  try {
    files = fs.readdirSync(BG_DIR).filter((f) => ID.test(f));
  } catch {}
  return files
    .map((f) => {
      const st = fs.statSync(path.join(BG_DIR, f));
      return { id: f, size: st.size, at: st.mtimeMs };
    })
    .sort((a, b) => b.at - a.at);
}

export function bgRouter(): Router {
  const r = express.Router();
  r.get('/', (_req, res) => {
    res.json({ items: list() });
  });
  r.post('/', express.raw({ type: Object.keys(EXT), limit: '12mb' }), (req, res) => {
    const ext = EXT[String(req.headers['content-type'] || '').split(';')[0].trim()];
    const body = req.body as Buffer;
    if (!ext || !Buffer.isBuffer(body) || body.length < 100) {
      res.status(400).json({ error: '그림 파일(JPEG·PNG·WebP)만 올릴 수 있어요' });
      return;
    }
    fs.mkdirSync(BG_DIR, { recursive: true });
    // 너무 많이 쌓이지 않게 (오래된 것부터 지움)
    const old = list().reverse();
    while (old.length >= MAX_FILES) fs.rmSync(path.join(BG_DIR, old.shift()!.id), { force: true });
    const id = crypto.randomBytes(8).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(BG_DIR, id), body);
    res.json({ id });
  });
  r.get('/:id', (req, res) => {
    if (!ID.test(req.params.id)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); // 이름이 올릴 때마다 새로 생기므로 오래 둬도 된다
    res.sendFile(path.join(BG_DIR, req.params.id), { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });
  r.delete('/:id', (req, res) => {
    if (!ID.test(req.params.id)) {
      res.status(404).end();
      return;
    }
    fs.rmSync(path.join(BG_DIR, req.params.id), { force: true });
    res.json({ ok: true });
  });
  return r;
}
