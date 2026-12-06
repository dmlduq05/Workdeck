import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Router } from 'express';
import { audit } from './audit.ts';
import { notify } from './push.ts';
import { broadcast } from './claude.ts';
import { shareDir, listShared, resolveShared, uniqueName, removeShared, writeRuntime, kindOf, setNote } from './share-store.ts';

const MAX_UPLOAD = 2 * 1024 ** 3;
const KIND_LABEL = { image: '이미지', video: '영상', audio: '소리', text: '문서', pdf: 'PDF', file: '파일' };

// 공유 폴더에 새 파일이 생기면(Claude 도구, 탐색기에서 넣기 등) 폰에 알린다. 폰에서 올린 건 알리지 않는다.
function watchShare() {
  let known = new Set(listShared().map((f) => f.name));
  const fromPhone = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  const scan = () => {
    timer = null;
    const files = listShared();
    const now = new Set(files.map((f) => f.name));
    const added = files.filter((f) => !known.has(f.name) && !fromPhone.has(f.name));
    const removed = [...known].some((n) => !now.has(n));
    known = now;
    for (const n of fromPhone) if (now.has(n)) fromPhone.delete(n);
    if (added.length || removed) broadcast({ type: 'share', added: added.map((f) => f.name) });
    if (added.length) {
      const first = added[0];
      notify({
        title: added.length === 1 ? `📎 ${first.name}` : `📎 공유 파일 ${added.length}개`,
        body: first.note || (added.length === 1 ? `새 ${KIND_LABEL[first.kind]}이 공유되었습니다` : added.map((f) => f.name).join(', ')),
        tag: 'share',
        url: '/?share=' + encodeURIComponent(first.name),
      }).catch(() => {});
    }
  };
  try {
    // 큰 파일은 복사하는 동안 여러 번 이벤트가 오므로 잠잠해질 때까지 기다린다.
    fs.watch(shareDir, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(scan, 1500);
    });
  } catch (e) {
    console.error('공유 폴더 감시 실패', e);
  }
  return (name: string) => fromPhone.add(name);
}

export function shareRouter(): Router {
  const r = express.Router();
  writeRuntime();
  const markFromPhone = watchShare();

  r.get('/', (_req, res) => {
    res.json({ dir: shareDir, files: listShared().map(({ path: _p, ...f }) => f) });
  });

  // 파일 보기. 문서는 항상 일반 텍스트로 보내서(HTML 등) 우리 주소에서 실행되지 않게 한다.
  r.get('/file/:name', (req, res) => {
    const p = resolveShared(req.params.name);
    if (!p) {
      res.status(404).json({ error: '파일이 없습니다' });
      return;
    }
    const kind = kindOf(p);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (req.query.download) res.attachment(path.basename(p));
    else if (kind === 'text') res.type('text/plain; charset=utf-8');
    else if (kind === 'file') res.attachment(path.basename(p));
    res.sendFile(p, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  });

  r.post('/upload', (req, res) => {
    if (Number(req.headers['content-length'] || 0) > MAX_UPLOAD) {
      res.status(413).json({ error: '파일이 너무 큽니다 (최대 2GB)' });
      return;
    }
    const name = uniqueName(String(req.query.name ?? ''));
    markFromPhone(name);
    const file = path.join(shareDir, name);
    const out = fs.createWriteStream(file);
    const fail = () => {
      out.destroy();
      fs.rm(file, { force: true }, () => {});
    };
    req.on('aborted', fail);
    out.on('error', () => {
      fail();
      if (!res.headersSent) res.status(500).json({ error: '저장하지 못했습니다' });
    });
    out.on('finish', () => {
      audit('share_upload', { name });
      res.json({ name });
    });
    req.pipe(out);
  });

  r.post('/:name/note', (req, res) => {
    if (!resolveShared(req.params.name)) {
      res.status(404).json({ error: '파일이 없습니다' });
      return;
    }
    setNote(req.params.name, String(req.body?.note ?? '').trim() || undefined);
    res.json({ ok: true });
  });

  r.delete('/:name', (req, res) => {
    if (!removeShared(req.params.name)) {
      res.status(404).json({ error: '파일이 없습니다' });
      return;
    }
    audit('share_delete', { name: req.params.name });
    res.json({ ok: true });
  });

  return r;
}
