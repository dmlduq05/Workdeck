import path from 'node:path';
import express from 'express';
import { config } from './config.ts';
import './ffmpeg.ts'; // PATH 에 ffmpeg 를 먼저 넣어 둔다 (Claude 세션이 영상 첨부를 볼 때 씀)
import { initAuth, authRouter, requireAuth, originGuard, deviceCount, localLoginRouter } from './auth.ts';
import { pairAdminRouter, pairRouter } from './pair.ts';
import { pcRouter } from './pc.ts';
import { claudeRouter } from './claude.ts';
import { prefsRouter } from './prefs.ts';
import { sessionIconsRouter } from './session-icons.ts';
import { pushRouter } from './push.ts';
import { shareRouter } from './share.ts';
import { newsRouter } from './news.ts';
import { plannerRouter } from './planner.ts';
import { bgRouter } from './bg.ts';
import { tailscalePublicRouter, tailscaleRouter } from './tailscale.ts';
import { setupRouter } from './setup.ts';
import { updateRouter } from './update.ts';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // tailscale serve 가 앞단 프록시

app.use((_req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  );
  next();
});

app.use(express.json({ limit: '1mb' }));

// 앱 버전 (로그인 없이) — 설정 › 정보. 업데이트 중인 화면이 새 버전이 떴는지 이것으로 본다 (src/update.ts).
app.get('/api/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ name: config.appName, version: config.version, repo: config.releaseRepo, platform: process.platform });
});

// 이 컴퓨터 자신만 쓰는 기기 연결 화면 (자기 Origin 검사를 따로 하므로 originGuard 보다 먼저)
app.use(pairAdminRouter({ deviceCount }));
// 이 컴퓨터에서 Workdeck 바로 가기로 열 때 (패스키 없이, 이 컴퓨터 자신에서만)
app.use(localLoginRouter());
app.use('/api', originGuard);
app.use('/api/pair', pairRouter());
app.use('/api/auth', authRouter());
app.use('/api/tailscale/public', tailscalePublicRouter());
app.use('/api/tailscale', requireAuth, tailscaleRouter());
app.use('/api/setup', requireAuth, setupRouter());
app.use('/api/update', requireAuth, updateRouter()); // 자동 업데이트 (GitHub 릴리스)
app.use('/api/pc', requireAuth, pcRouter());
app.use('/api/claude', requireAuth, claudeRouter());
app.use('/api/prefs/session-icons', requireAuth, sessionIconsRouter()); // 세션 아이콘으로 올린 그림
app.use('/api/prefs', requireAuth, prefsRouter());
app.use('/api/push', requireAuth, pushRouter());
app.use('/api/share', requireAuth, shareRouter());
app.use('/api/news', requireAuth, newsRouter());
app.use('/api/planner', requireAuth, plannerRouter());
app.use('/api/bg', requireAuth, bgRouter()); // 화면 꾸미기 › 배경 그림

app.get('/vendor/simplewebauthn.js', (_req, res) => {
  res.sendFile(path.join(config.root, 'node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js'));
});
app.get('/pair', (_req, res) => res.sendFile(path.join(config.publicDir, 'pair.html')));
app.use(express.static(config.publicDir));

// 기본 오류 페이지는 스택 트레이스(내부 경로)를 노출하므로 짧은 JSON으로 바꾼다.
app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err.status ?? 500).json({ error: err.status === 400 ? 'bad request' : 'server error' });
});

initAuth();
app.listen(config.port, config.host, () => {
  console.log(`${config.appName} ${config.version} 서버: http://${config.host}:${config.port}`);
  console.log(`접속 주소(ORIGIN): ${config.origin}`);
  console.log(`기기 연결 (이 컴퓨터에서만): http://127.0.0.1:${config.port}/pair-admin`);
});
