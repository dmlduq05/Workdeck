// 홈 화면 앱용 서비스 워커.
// 앱 화면 파일(html·css·js·아이콘)은 "네트워크 먼저, 안 되면 저장본" 으로 둔다. 컴퓨터가 켜지는 중이거나 꺼져 있어도
// 앱은 열리고 "컴퓨터에 연결하는 중" 화면을 보여 줄 수 있게. /api 응답(데이터)은 절대 저장하지 않는다.
const CACHE = 'wd-shell-v1';
const SHELL = ['/', '/style.css', '/manifest.webmanifest', '/icon-192.png', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// 컴퓨터가 아예 꺼져 있으면 응답이 한참 안 올 수 있어 화면 파일은 몇 초만 기다린다.
function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // 이 컴퓨터 전용 화면(바로 가기 로그인 · 기기 연결)은 저장하지 않는다
  if (url.pathname === '/local-login' || url.pathname.startsWith('/pair')) return;
  e.respondWith(
    (async () => {
      try {
        const res = await Promise.race([fetch(req), timeout(req.mode === 'navigate' ? 5000 : 8000)]);
        // 서버가 꺼져 있으면 Tailscale 이 502 를 준다 → 저장본을 쓴다
        if (res.status >= 500) throw new Error('server ' + res.status);
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      } catch (err) {
        const hit = (await caches.match(req)) || (req.mode === 'navigate' ? await caches.match('/') : null);
        if (hit) return hit;
        throw err;
      }
    })(),
  );
});

// 서버가 보낸 웹 푸시 (Claude 작업 완료 등)
self.addEventListener('push', (e) => {
  let msg = {};
  try {
    msg = e.data ? e.data.json() : {};
  } catch {
    msg = { body: e.data?.text() };
  }
  e.waitUntil(
    self.registration.showNotification(msg.title || 'Workdeck', {
      body: msg.body || '',
      tag: msg.tag || undefined,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: msg.url || '/' },
    }),
  );
});

// 알림을 누르면 열려 있는 앱으로 가서 그 세션을 연다. 없으면 새로 연다.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(
    (async () => {
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of list) {
        if ('focus' in c) {
          await c.focus();
          c.postMessage({ type: 'open', url });
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
