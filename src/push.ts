import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Router } from 'express';
import webpush from 'web-push';
import type { PushSubscription } from 'web-push';
import { config } from './config.ts';
import { audit } from './audit.ts';

// 웹 푸시. iOS 는 홈 화면에 추가한 앱(16.4+)에서만 받을 수 있다.
type Sub = PushSubscription & { device: string; createdAt: string };

const keyFile = path.join(config.dataDir, 'vapid.json');
const subFile = path.join(config.dataDir, 'push-subs.json');

function loadKeys(): { publicKey: string; privateKey: string } {
  try {
    return JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  } catch {
    const keys = webpush.generateVAPIDKeys();
    fs.writeFileSync(keyFile, JSON.stringify(keys, null, 2));
    return keys;
  }
}

const keys = loadKeys();
// Apple 은 subject 가 실제 https 주소나 mailto 여야 받아 준다.
webpush.setVapidDetails(config.origin.startsWith('https://') ? config.origin : 'mailto:pc-remote@example.com', keys.publicKey, keys.privateKey);

let subs: Sub[] = (() => {
  try {
    return JSON.parse(fs.readFileSync(subFile, 'utf8'));
  } catch {
    return [];
  }
})();
const saveSubs = () => fs.writeFileSync(subFile, JSON.stringify(subs, null, 2));

// 앱을 보고 있는 기기에는 푸시를 보내지 않는다 (화면에 바로 보이므로). 기기가 주기적으로 알려 준다.
const visible = new Map<string, number>(); // endpoint -> 마지막으로 "보고 있음" 을 알린 시각

export type PushMessage = { title: string; body: string; tag?: string; url?: string };

export async function notify(msg: PushMessage) {
  const now = Date.now();
  const targets = subs.filter((s) => !(now - (visible.get(s.endpoint) ?? 0) < 45_000));
  await Promise.all(
    targets.map((s) =>
      webpush
        // topic 헤더는 쓰지 않는다: Apple 이 BadWebPushTopic 으로 거절해 아이폰 알림이 안 갔다. 같은 세션 알림 바꿔치기는 payload 의 tag 로 폰이 한다.
        .sendNotification(s, JSON.stringify(msg), { TTL: 3600, urgency: 'high' })
        .catch((e: { statusCode?: number; body?: string }) => {
          // 만료되었거나 취소된 구독은 지운다.
          if (e.statusCode === 404 || e.statusCode === 410) {
            subs = subs.filter((x) => x.endpoint !== s.endpoint);
            saveSubs();
          } else console.error('push 실패', e.statusCode, e.body);
        }),
    ),
  );
}

export function pushRouter(): Router {
  const r = express.Router();

  r.get('/key', (req, res) => {
    const endpoint = String(req.query.endpoint ?? '');
    res.json({ publicKey: keys.publicKey, subscribed: !!endpoint && subs.some((s) => s.endpoint === endpoint), devices: subs.length });
  });

  r.post('/subscribe', (req, res) => {
    const s = req.body?.subscription;
    if (!s?.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) {
      res.status(400).json({ error: 'bad subscription' });
      return;
    }
    subs = subs.filter((x) => x.endpoint !== s.endpoint);
    subs.push({
      endpoint: s.endpoint,
      keys: { p256dh: String(s.keys.p256dh), auth: String(s.keys.auth) },
      device: String(req.body?.device ?? '').slice(0, 80),
      createdAt: new Date().toISOString(),
    });
    saveSubs();
    audit('push_subscribe', { device: req.body?.device });
    res.json({ ok: true });
  });

  r.post('/unsubscribe', (req, res) => {
    subs = subs.filter((x) => x.endpoint !== req.body?.endpoint);
    saveSubs();
    res.json({ ok: true });
  });

  r.post('/presence', (req, res) => {
    const endpoint = String(req.body?.endpoint ?? '');
    if (endpoint) {
      if (req.body?.visible) visible.set(endpoint, Date.now());
      else visible.delete(endpoint);
    }
    res.json({ ok: true });
  });

  r.post('/test', async (req, res) => {
    const endpoint = String(req.body?.endpoint ?? '');
    const s = subs.find((x) => x.endpoint === endpoint);
    if (!s) {
      res.status(404).json({ error: '이 기기는 알림이 꺼져 있습니다' });
      return;
    }
    try {
      await webpush.sendNotification(s, JSON.stringify({ title: 'Workdeck', body: '알림이 잘 도착했습니다 👍', tag: 'test' }));
      res.json({ ok: true });
    } catch (e) {
      res.status(502).json({ error: '보내지 못했습니다: ' + ((e as { statusCode?: number }).statusCode ?? e) });
    }
  });

  return r;
}
