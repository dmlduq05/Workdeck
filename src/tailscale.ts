// Tailscale 연결 상태 (더보기 → Tailscale 연결 방법 화면의 "지금 상태" 확인용).
// 로그인한 기기에서는 /api/tailscale, 로그인 전에는 이 컴퓨터 자신(localhost 직접 접속)에서만 /api/tailscale/public 으로 볼 수 있다.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import express from 'express';
import type { Request, Router } from 'express';
import { config, isMac, machine } from './config.ts';

// Windows: PATH → 기본 설치 위치 (작업 스케줄러로 뜬 서버는 PATH 가 오래됐을 수 있음)
// macOS: 맥 앱(App Store·공식) 안의 CLI → Homebrew (LaunchAgent 의 PATH 는 짧다)
const CANDIDATES = () =>
  isMac
    ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']
    : [
        ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'tailscale.exe')),
        path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
        'C:\\Program Files\\Tailscale\\tailscale.exe',
      ];
export const tailscaleExe = () => CANDIDATES().find((p) => fs.existsSync(p)) ?? 'tailscale';

const ts = (args: string[]) =>
  new Promise<string | null>((resolve) => execFile(tailscaleExe(), args, { timeout: 8000, windowsHide: true }, (err, out) => resolve(err ? null : out)));

type Check = { ok: boolean | null; label: string; detail?: string };

export async function tailscaleStatus() {
  const raw = await ts(['status', '--json']);
  let st: any = null;
  try {
    st = raw ? JSON.parse(raw) : null;
  } catch {}
  const installed = raw != null || CANDIDATES().some((p) => fs.existsSync(p));
  const running = st?.BackendState === 'Running';
  const dnsName = String(st?.Self?.DNSName ?? '').replace(/\.$/, '');
  const magicDNS = st?.CurrentTailnet?.MagicDNSEnabled ?? null;
  const https = Array.isArray(st?.CertDomains) ? st.CertDomains.length > 0 : null;

  let serve: any = null;
  if (running) {
    try {
      serve = JSON.parse((await ts(['serve', 'status', '--json'])) || '{}');
    } catch {}
  }
  const want = `127.0.0.1:${config.port}`;
  const serving = serve
    ? Object.values<any>(serve.Web ?? {}).some((w) => Object.values<any>(w?.Handlers ?? {}).some((h) => String(h?.Proxy ?? '').includes(want)))
    : null;
  const expectOrigin = dnsName ? `https://${dnsName}` : '';

  const peers = Object.values<any>(st?.Peer ?? {})
    // 아이폰은 HostName 이 'localhost' 로 오므로 MagicDNS 이름(첫 마디)을 먼저 쓴다
    .map((p) => ({ name: String(p.DNSName ?? '').split('.')[0] || String(p.HostName ?? ''), os: String(p.OS ?? ''), online: !!p.Online }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));

  const checks: Check[] = [
    { ok: installed, label: `${machine}에 Tailscale 설치`, detail: installed ? '' : `${machine}에 Tailscale 앱이 없습니다` },
    { ok: installed ? running : null, label: 'Tailscale 로그인·연결', detail: running ? st?.CurrentTailnet?.Name ?? '' : st?.BackendState ?? '' },
    { ok: running ? magicDNS : null, label: 'MagicDNS 켜짐' },
    { ok: running ? https : null, label: 'HTTPS 인증서 켜짐' },
    { ok: running ? serving : null, label: `tailscale serve (443 → ${config.port})` },
    {
      ok: running && dnsName ? config.origin === expectOrigin : null,
      label: '앱 접속 주소',
      detail: config.origin === expectOrigin ? config.origin : `서버 주소 ${config.origin} / Tailscale 주소 ${expectOrigin || '없음'}`,
    },
    { ok: running ? peers.some((p) => p.online && /ios|android/i.test(p.os)) : null, label: '같은 계정의 폰이 온라인' },
  ];

  return {
    installed,
    running,
    tailnet: st?.CurrentTailnet?.Name ?? null,
    dnsName,
    ips: st?.Self?.TailscaleIPs ?? [],
    origin: config.origin,
    expectOrigin,
    port: config.port,
    peers,
    checks,
  };
}

// tailscale serve 를 거치지 않은 이 컴퓨터 자신의 요청만
function isLocalDirect(req: Request) {
  if (req.headers['x-forwarded-for'] || req.headers['tailscale-user-login']) return false;
  const ip = req.socket.remoteAddress ?? '';
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
}

export function tailscaleRouter(): Router {
  const r = express.Router();
  r.get('/', async (_req, res) => {
    res.json(await tailscaleStatus());
  });
  return r;
}

export function tailscalePublicRouter(): Router {
  const r = express.Router();
  r.get('/', async (req, res) => {
    if (!isLocalDirect(req)) return void res.status(403).json({ error: `${machine}에서 http://localhost:${config.port} 로 열었을 때만 볼 수 있습니다` });
    const s = await tailscaleStatus();
    res.json({ ...s, peers: [] });
  });
  return r;
}
