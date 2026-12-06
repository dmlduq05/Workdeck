import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Request, Response, NextFunction, Router } from 'express';
import express from 'express';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { config, machine } from './config.ts';
import { audit } from './audit.ts';
import { pairGrantOk, usePairGrant, cleanupOldSetupCode, isPcLocal } from './pair.ts';

type StoredCredential = {
  id: string;
  publicKey: string; // base64url
  counter: number;
  transports?: string[];
  name: string;
  createdAt: string;
};

const credFile = path.join(config.dataDir, 'credentials.json');
const COOKIE = 'wd_session';

function loadCreds(): StoredCredential[] {
  try {
    return JSON.parse(fs.readFileSync(credFile, 'utf8'));
  } catch {
    return [];
  }
}

function saveCreds(creds: StoredCredential[]) {
  fs.writeFileSync(credFile, JSON.stringify(creds, null, 2));
}

let creds = loadCreds();

// 로그인 세션. 서버를 재시작해도 유지되도록 토큰의 해시만 파일에 남긴다 (파일이 새도 쿠키를 만들 수 없음).
const sessionFile = path.join(config.dataDir, 'sessions.json');
const hash = (token: string) => crypto.createHash('sha256').update(token).digest('base64url');
const sessionStore = new Map<string, number>(loadSessions()); // sha256(token) -> expiresAt

function loadSessions(): [string, number][] {
  try {
    const now = Date.now();
    return Object.entries(JSON.parse(fs.readFileSync(sessionFile, 'utf8')) as Record<string, number>).filter(([, exp]) => exp > now);
  } catch {
    return [];
  }
}

function saveSessions() {
  fs.writeFile(sessionFile, JSON.stringify(Object.fromEntries(sessionStore)), () => {});
}

const sessions = {
  get: (token: string) => sessionStore.get(hash(token)),
  set(token: string, exp: number) {
    sessionStore.set(hash(token), exp);
    saveSessions();
  },
  delete(token: string) {
    if (sessionStore.delete(hash(token))) saveSessions();
  },
  clear() {
    sessionStore.clear();
    saveSessions();
  },
};
// pairId: QR 페어링 허가로 시작한 등록이면 그 요청 (등록이 끝나면 허가를 써 버린다)
const challenges = new Map<string, { challenge: string; expiresAt: number; pairId?: string }>();

// 새 기기 등록은 이 컴퓨터 화면의 QR 페어링(pair.ts)으로만 한다. 컴퓨터에서 [허용] 해야 등록 허가가 생긴다.
export function initAuth() {
  cleanupOldSetupCode();
}

export const deviceCount = () => creds.length;

function newFlow(challenge: string, pairId?: string) {
  const id = crypto.randomBytes(16).toString('base64url');
  challenges.set(id, { challenge, expiresAt: Date.now() + 5 * 60_000, pairId });
  return id;
}

function takeFlow(id: unknown) {
  if (typeof id !== 'string') return null;
  const f = challenges.get(id);
  challenges.delete(id);
  if (!f || f.expiresAt < Date.now()) return null;
  return f;
}

// local: 이 컴퓨터 자신(http://127.0.0.1)에서 Workdeck 바로 가기로 연 세션 — http 라 Secure 를 못 붙이고, 오래(1년) 유지한다
function issueSession(res: Response, local = false) {
  const token = crypto.randomBytes(32).toString('base64url');
  const ttl = local ? LOCAL_TTL : config.sessionTtlMs;
  sessions.set(token, Date.now() + ttl);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: local ? false : config.secureCookie,
    sameSite: 'strict',
    maxAge: ttl,
    path: '/',
  });
}

/* ---------- 이 컴퓨터에서 직접 쓰기 (Workdeck 바로 가기) ----------
   설치한 컴퓨터 자신에서는 패스키 없이 앱 전체를 쓴다.
   설치 프로그램이 만든 바로 가기(Windows: 바탕 화면·시작 메뉴 Workdeck, macOS: ~/Applications/Workdeck.app)가
   이 컴퓨터만 아는 열쇠(data/local-key.txt, 권한 600)를 붙여
   http://127.0.0.1:<포트>/local-login?k=… 를 연다. 프록시(tailscale serve)를 거친 요청·다른 호스트 이름은 거절한다. */
const LOCAL_TTL = 365 * 24 * 60 * 60 * 1000;
const localKeyFile = path.join(config.dataDir, 'local-key.txt');
function loadLocalKey() {
  try {
    const k = fs.readFileSync(localKeyFile, 'utf8').trim();
    if (k.length >= 32) return k;
  } catch {}
  const k = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(localKeyFile, k, { mode: 0o600 });
  return k;
}
const LOCAL_KEY = loadLocalKey();

export function localLoginRouter(): Router {
  const r = express.Router();
  r.get('/local-login', (req, res) => {
    const k = Buffer.from(String(req.query.k ?? ''));
    const key = Buffer.from(LOCAL_KEY);
    if (!isPcLocal(req) || k.length !== key.length || !crypto.timingSafeEqual(k, key)) {
      audit('local_login_denied', { ip: req.ip });
      res.status(403).type('text/plain; charset=utf-8').send(`이 ${machine}의 Workdeck 바로 가기에서만 열 수 있습니다.`);
      return;
    }
    issueSession(res, true);
    audit('local_login', { ip: req.ip });
    res.redirect('/');
  });
  return r;
}

function readCookie(req: { headers: { cookie?: string } }, name: string) {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function isAuthed(req: { headers: { cookie?: string } }) {
  const token = readCookie(req, COOKIE);
  if (!token) return false;
  const exp = sessions.get(token);
  if (!exp || exp < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

// 상태를 바꾸는 요청은 우리 페이지에서 온 것만 받는다 (SameSite=Strict 쿠키와 이중 방어).
export function originGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const local = isPcLocal(req) && [`http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`].includes(String(req.headers.origin));
  if (req.headers.origin !== config.origin && !local) {
    res.status(403).json({ error: 'bad origin' });
    return;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (isAuthed(req)) return next();
  res.status(401).json({ error: 'unauthorized' });
}

// 무차별 대입 방지: 실패할수록 응답을 늦춘다.
let authFailures = 0;
const penalty = () => new Promise((r) => setTimeout(r, Math.min(30_000, 500 * 2 ** authFailures)));

export function authRouter(): Router {
  const r = express.Router();

  r.get('/state', (req, res) => {
    res.json({ authed: isAuthed(req), hasCredentials: creds.length > 0 });
  });

  r.post('/register/options', async (req, res) => {
    const authed = isAuthed(req);
    // 로그인한 기기에서 "이 기기로 패스키 추가" 이거나, 컴퓨터가 허용한 QR 페어링이어야 한다
    const pairId = authed ? undefined : String(req.body?.pairId ?? '');
    if (!authed && !pairGrantOk(pairId, req.body?.pairSecret)) {
      await penalty();
      audit('register_denied', { ip: req.ip });
      res.status(401).json({ error: `${machine}에서 허용한 기기만 등록할 수 있어요. ${machine}의 기기 연결 화면에서 QR 을 다시 찍어 주세요.` });
      return;
    }
    const options = await generateRegistrationOptions({
      rpName: config.appName,
      rpID: config.rpID,
      userName: 'owner',
      attestationType: 'none',
      excludeCredentials: creds.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
    res.json({ flow: newFlow(options.challenge, pairId), options });
  });

  r.post('/register/verify', async (req, res) => {
    const flow = takeFlow(req.body?.flow);
    // 허가는 등록 직전에 한 번 더 본다 (그사이 다른 탭이 써 버렸을 수 있다)
    if (!flow || (flow.pairId && !pairGrantOk(flow.pairId, req.body?.pairSecret))) {
      res.status(400).json({ error: '요청이 만료되었습니다. 다시 시도하세요.' });
      return;
    }
    try {
      const v = await verifyRegistrationResponse({
        response: req.body.response,
        expectedChallenge: flow.challenge,
        expectedOrigin: config.origin,
        expectedRPID: config.rpID,
        requireUserVerification: true,
      });
      if (!v.verified || !v.registrationInfo) throw new Error('not verified');
      const c = v.registrationInfo.credential;
      creds.push({
        id: c.id,
        publicKey: isoBase64URL.fromBuffer(c.publicKey),
        counter: c.counter,
        transports: c.transports,
        name: String(req.body?.name || '내 기기').slice(0, 40),
        createdAt: new Date().toISOString(),
      });
      saveCreds(creds);
      if (flow.pairId) usePairGrant(flow.pairId);
      audit('passkey_registered', { ip: req.ip, credId: c.id, paired: !!flow.pairId });
      issueSession(res);
      res.json({ ok: true });
    } catch (e) {
      audit('passkey_register_failed', { ip: req.ip, error: String(e) });
      res.status(400).json({ error: '패스키 등록에 실패했습니다.' });
    }
  });

  r.post('/login/options', async (req, res) => {
    const options = await generateAuthenticationOptions({
      rpID: config.rpID,
      allowCredentials: creds.map((c) => ({ id: c.id, transports: c.transports })),
      userVerification: 'required',
    });
    res.json({ flow: newFlow(options.challenge), options });
  });

  r.post('/login/verify', async (req, res) => {
    const challenge = takeFlow(req.body?.flow)?.challenge;
    const cred = creds.find((c) => c.id === req.body?.response?.id);
    if (!challenge || !cred) {
      await penalty();
      authFailures++;
      res.status(401).json({ error: '로그인에 실패했습니다.' });
      return;
    }
    try {
      const v = await verifyAuthenticationResponse({
        response: req.body.response,
        expectedChallenge: challenge,
        expectedOrigin: config.origin,
        expectedRPID: config.rpID,
        requireUserVerification: true,
        credential: {
          id: cred.id,
          publicKey: isoBase64URL.toBuffer(cred.publicKey),
          counter: cred.counter,
          transports: cred.transports,
        },
      });
      if (!v.verified) throw new Error('not verified');
      cred.counter = v.authenticationInfo.newCounter;
      saveCreds(creds);
      authFailures = 0;
      audit('login', { ip: req.ip, credId: cred.id });
      issueSession(res);
      res.json({ ok: true });
    } catch (e) {
      authFailures++;
      audit('login_failed', { ip: req.ip, error: String(e) });
      await penalty();
      res.status(401).json({ error: '로그인에 실패했습니다.' });
    }
  });

  r.post('/logout', (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) sessions.delete(token);
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  r.get('/devices', requireAuth, (_req, res) => {
    res.json(creds.map(({ id, name, createdAt }) => ({ id, name, createdAt })));
  });

  r.delete('/devices/:id', requireAuth, (req, res) => {
    if (creds.length <= 1) {
      res.status(400).json({ error: '마지막 기기는 삭제할 수 없습니다.' });
      return;
    }
    creds = creds.filter((c) => c.id !== req.params.id);
    saveCreds(creds);
    // 분실 기기 차단: 모든 로그인 세션을 끊고 지금 요청한 기기만 다시 로그인시킨다.
    sessions.clear();
    issueSession(res);
    audit('passkey_removed', { credId: req.params.id });
    res.json({ ok: true });
  });

  return r;
}
