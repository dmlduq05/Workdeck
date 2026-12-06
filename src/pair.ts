// 기기 연결 (QR 페어링): 이 컴퓨터 화면에서 QR 을 찍고, 컴퓨터에서 [허용] 을 눌러야 패스키를 만들 수 있다.
//  - 컴퓨터 쪽 화면(/pair-admin)과 그 API 는 컴퓨터 자신(127.0.0.1 로 직접 연 브라우저)만 쓸 수 있다.
//  - 폰 쪽(/pair?t=…)은 tailscale serve 를 거쳐 tailnet 기기에서 온 요청만 받는다.
//  - QR 토큰은 한 번만 쓰이고 10분 뒤 만료된다. 컴퓨터가 허용하면 그 요청에 묶인 일회용 허가가 생기고,
//    auth.ts 의 패스키 등록이 이 허가를 확인한 뒤 써 버린다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import qrcode from 'qrcode-generator';
import { config, machine } from './config.ts';
import { audit } from './audit.ts';
import { tailscaleStatus, tailscaleExe } from './tailscale.ts';

const TTL = 10 * 60_000;
const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

/* ---------- 요청이 어디서 왔나 ---------- */

// Tailscale 주소 대역 (100.64.0.0/10, fd7a:115c:a1e0::/48)
export function isTailnetIp(ip: string) {
  const v = ip.replace(/^::ffff:/, '');
  const m = v.match(/^100\.(\d+)\./);
  if (m) return Number(m[1]) >= 64 && Number(m[1]) <= 127;
  return /^fd7a:115c:a1e0:/i.test(v);
}

// tailscale serve 를 거쳐 들어온 tailnet 기기의 IP. 아니면 null.
// serve 는 이 컴퓨터 안에서 127.0.0.1 로 넘겨 주며 X-Forwarded-For 에 상대 주소를 붙인다.
export function tailnetClient(req: Pick<Request, 'headers' | 'socket'>) {
  if (!LOOPBACK.includes(req.socket.remoteAddress ?? '')) return null;
  const xff = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  return xff && isTailnetIp(xff) ? xff.replace(/^::ffff:/, '') : null;
}

// 이 컴퓨터 자신이 127.0.0.1(또는 localhost)로 직접 연 요청인가. 프록시를 거쳤거나 다른 이름(DNS 리바인딩)으로 오면 아니다.
export function isPcLocal(req: Pick<Request, 'headers' | 'socket'>) {
  if (req.headers['x-forwarded-for'] || req.headers['tailscale-user-login']) return false;
  if (!LOOPBACK.includes(req.socket.remoteAddress ?? '')) return false;
  return [`127.0.0.1:${config.port}`, `localhost:${config.port}`].includes(String(req.headers.host ?? ''));
}
const localOrigins = () => [`http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`];

function pcOnly(req: Request, res: Response, next: NextFunction) {
  if (!isPcLocal(req)) return void res.status(403).json({ error: `${machine}에서 http://127.0.0.1:${config.port}/pair-admin 으로 열었을 때만 쓸 수 있습니다` });
  // 다른 사이트가 이 컴퓨터의 브라우저를 시켜 허용을 누르게 하지 못하게
  if (req.method !== 'GET' && !localOrigins().includes(String(req.headers.origin ?? ''))) return void res.status(403).json({ error: 'bad origin' });
  next();
}

/* ---------- 토큰 · 요청 ---------- */

type Token = { value: string; expiresAt: number; usedBy?: string };
type PairReq = {
  id: string;
  secret: string;
  token: string;
  ip: string;
  ua: string;
  device: string;
  browser: string;
  tsName?: string;
  tsOs?: string;
  tsUser?: string;
  state: 'pending' | 'approved' | 'denied' | 'done';
  createdAt: number;
  expiresAt: number;
};

let token: Token | null = null;
const reqs = new Map<string, PairReq>();

function freshToken() {
  token = { value: crypto.randomBytes(18).toString('base64url'), expiresAt: Date.now() + TTL };
  return token;
}
function currentToken() {
  if (!token || token.expiresAt < Date.now() || token.usedBy) return freshToken();
  return token;
}
function sweep() {
  const now = Date.now();
  for (const [id, r] of reqs) if (r.expiresAt < now - 60_000) reqs.delete(id);
}

export function deviceOf(ua: string) {
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android 폰' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : '기기';
  const browser = /KAKAOTALK/.test(ua) ? '카카오톡' : /NAVER/.test(ua) ? '네이버 앱' : /CriOS|Chrome\//.test(ua) && !/Edg/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /EdgiOS|Edg\//.test(ua) ? 'Edge' : /Safari\//.test(ua) ? 'Safari' : '브라우저';
  return { device, browser };
}

// 폰의 Tailscale 기기 이름·계정 (tailscale whois)
function whois(r: PairReq) {
  if (config.fakeSetup) return;
  execFile(tailscaleExe(), ['whois', '--json', r.ip], { timeout: 8000, windowsHide: true }, (err, out) => {
    if (err) return;
    try {
      const w = JSON.parse(out);
      r.tsName = String(w?.Node?.ComputedName || w?.Node?.Hostinfo?.Hostname || '').replace(/\..*$/, '') || undefined;
      r.tsOs = w?.Node?.Hostinfo?.OS || undefined;
      r.tsUser = w?.UserProfile?.LoginName || undefined;
    } catch {}
  });
}

// auth.ts 가 패스키 등록 전에 확인하고(허용됐나), 등록이 끝나면 써 버린다
const safeEq = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function pairGrantOk(id: unknown, secret: unknown) {
  const r = typeof id === 'string' ? reqs.get(id) : undefined;
  return !!r && typeof secret === 'string' && safeEq(secret, r.secret) && r.state === 'approved' && r.expiresAt > Date.now();
}
export function usePairGrant(id: string) {
  const r = reqs.get(id);
  if (r) r.state = 'done';
  freshToken(); // 다음 기기는 새 QR 로
}

/* ---------- QR ---------- */

export function pairLink(t: string) {
  const link = `${config.origin}/pair?t=${t}`;
  // 아이폰 카메라로 찍으면 기본 브라우저가 Chrome 이어도 Safari 로 열린다 (홈 화면 앱·알림은 Safari 에서만)
  const qrText = config.origin.startsWith('https://') ? 'x-safari-' + link : link;
  return { link, qrText };
}

// 칸 배열('1' = 검은 칸)로 돌려준다. 화면이 SVG 로 그린다.
export function qrRows(text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const rows: string[] = [];
  for (let r = 0; r < n; r++) {
    let s = '';
    for (let c = 0; c < n; c++) s += qr.isDark(r, c) ? '1' : '0';
    rows.push(s);
  }
  return rows;
}

/* ---------- 라우터 ---------- */

// Tailscale 상태는 몇 초 기억해 둔다 (기기 연결 화면이 2초마다 묻는다)
let tsCache: { at: number; p: ReturnType<typeof tailscaleStatus> } | null = null;
const tsStatus = () => {
  if (!tsCache || Date.now() - tsCache.at > 5000) tsCache = { at: Date.now(), p: tailscaleStatus() };
  return tsCache.p;
};

const view = (r: PairReq) => ({
  id: r.id,
  state: r.state,
  device: r.device,
  browser: r.browser,
  ip: r.ip,
  tsName: r.tsName,
  tsOs: r.tsOs,
  tsUser: r.tsUser,
  createdAt: r.createdAt,
});

// 컴퓨터 화면(/pair-admin)과 그 API. server.ts 가 originGuard 보다 먼저 붙인다 (자기 Origin 검사를 따로 한다).
export function pairAdminRouter({ deviceCount }: { deviceCount: () => number }): Router {
  const r = express.Router();
  const dir = path.join(config.root, 'pair');
  r.get('/pair-admin', pcOnly, (_req, res) => res.sendFile(path.join(dir, 'admin.html')));
  r.get('/pair-admin/admin.js', pcOnly, (_req, res) => res.type('text/javascript').sendFile(path.join(dir, 'admin.js')));

  r.get('/api/pair-admin/state', pcOnly, async (req, res) => {
    sweep();
    const t = currentToken();
    const { link, qrText } = pairLink(t.value);
    const ts = req.query.ts === '0' ? null : await tsStatus().catch(() => null);
    res.json({
      app: config.appName,
      origin: config.origin,
      https: config.origin.startsWith('https://'),
      link,
      qrText,
      qr: qrRows(qrText),
      expiresAt: t.expiresAt,
      tokenUsed: !!t.usedBy,
      devices: deviceCount(),
      tailscale: ts,
      requests: [...reqs.values()].filter((x) => x.state !== 'done' || Date.now() - x.createdAt < 5 * 60_000).map(view).reverse(),
      fake: config.fakeSetup || undefined,
    });
  });

  r.post('/api/pair-admin/token', pcOnly, (_req, res) => {
    freshToken();
    res.json({ ok: true });
  });

  r.post('/api/pair-admin/decide', pcOnly, (req, res) => {
    const p = reqs.get(String(req.body?.id ?? ''));
    if (!p || p.state !== 'pending' || p.expiresAt < Date.now()) return void res.status(404).json({ error: '이미 처리했거나 만료된 요청입니다' });
    p.state = req.body?.allow === true ? 'approved' : 'denied';
    // 허용하면 그때부터 10분 안에 패스키를 만들어야 한다
    p.expiresAt = Date.now() + TTL;
    audit(p.state === 'approved' ? 'pair_approved' : 'pair_denied', { ip: p.ip, device: p.device, tsName: p.tsName });
    res.json({ ok: true, state: p.state });
  });

  // tailscale serve 다시 켜기 (승인 대기로 멈출 수 있어 1분까지만 기다린다)
  r.post('/api/pair-admin/serve', pcOnly, (_req, res) => {
    if (config.fakeSetup) return void res.json({ ok: true, fake: true });
    const p = spawn(tailscaleExe(), ['serve', '--bg', '--https=443', `http://127.0.0.1:${config.port}`], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const kill = setTimeout(() => p.kill(), 60_000);
    p.on('error', (e) => (out += e.message));
    p.on('close', (code) => {
      clearTimeout(kill);
      tsCache = null;
      audit('pair_serve', { code });
      res.json({ ok: code === 0, output: out.slice(-1500) });
    });
  });
  return r;
}

// 폰 쪽 API (/api/pair). 상태를 바꾸는 요청은 server.ts 의 originGuard 도 거친다.
export function pairRouter(): Router {
  const r = express.Router();
  const notTailnet = (res: Response) =>
    res.status(403).json({ code: 'not_tailnet', error: `Tailscale 로 연결된 기기에서만 연결할 수 있어요. 폰의 Tailscale 을 켜고, ${machine}와 같은 계정인지 확인하세요.` });

  r.post('/start', (req, res) => {
    const ip = tailnetClient(req);
    if (!ip) return void notTailnet(res);
    const t = String(req.body?.t ?? '');
    if (!token || !safeEq(t, token.value) || token.expiresAt < Date.now())
      return void res.status(410).json({ code: 'expired', error: `QR 이 만료됐어요. ${machine} 화면에서 [새 QR 만들기] 를 누르고 다시 찍어 주세요.` });
    // 한 번 찍힌 QR 은 그 기기만 이어 쓸 수 있다 (페이지를 새로 고쳐도 같은 요청)
    if (token.usedBy && token.usedBy !== ip) return void res.status(410).json({ code: 'used', error: `이미 다른 기기가 쓴 QR 이에요. ${machine} 화면에서 새 QR 을 만들어 주세요.` });
    sweep();
    let p = [...reqs.values()].find((x) => x.token === t && x.ip === ip);
    if (!p) {
      const ua = String(req.headers['user-agent'] ?? '').slice(0, 300);
      p = {
        id: crypto.randomBytes(9).toString('base64url'),
        secret: crypto.randomBytes(24).toString('base64url'),
        token: t,
        ip,
        ua,
        ...deviceOf(ua),
        state: 'pending',
        createdAt: Date.now(),
        expiresAt: Date.now() + TTL,
      };
      token.usedBy = ip;
      reqs.set(p.id, p);
      whois(p);
      audit('pair_request', { ip, device: p.device, browser: p.browser });
    }
    res.json({ id: p.id, secret: p.secret, state: p.state, device: p.device });
  });

  r.get('/status', (req, res) => {
    if (!tailnetClient(req)) return void notTailnet(res);
    const p = reqs.get(String(req.query.id ?? ''));
    if (!p || !safeEq(String(req.query.secret ?? ''), p.secret)) return void res.status(404).json({ code: 'gone', error: '요청을 찾을 수 없어요. QR 을 다시 찍어 주세요.' });
    res.json({ state: p.expiresAt < Date.now() && p.state !== 'done' ? 'expired' : p.state });
  });
  return r;
}

// 예전 버전이 남긴 8자리 코드 파일은 지운다
export function cleanupOldSetupCode() {
  fs.rmSync(path.join(config.dataDir, 'setup-code.txt'), { force: true });
}
