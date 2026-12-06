import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 앱 버전 (package.json) — 설정 › 정보, GET /api/version, 나중에 자동 업데이트가 이 값과 최신 릴리스를 비교한다.
const pkg = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: string };
  } catch {
    return {};
  }
})();

// 폰에서 접속하는 주소. Tailscale 을 켜면 https://<컴퓨터이름>.<tailnet>.ts.net (start.ps1 / start.sh 가 자동으로 정해 WD_ORIGIN 으로 넘긴다).
// 패스키는 이 주소의 호스트명(RP ID)에 묶이므로, 바꾸면 패스키를 다시 등록해야 한다.
const port = Number(process.env.WD_PORT ?? 8787);
const origin = process.env.WD_ORIGIN ?? `http://localhost:${port}`;

export const isWin = process.platform === 'win32';
export const isMac = process.platform === 'darwin';
// 화면 글에 쓰는 이 컴퓨터의 이름 ("PC" / "맥")
export const machine = isMac ? '맥' : 'PC';

export const config = {
  appName: 'Workdeck',
  version: String(pkg.version ?? '0.0.0'),
  // 새 버전을 내려받을 GitHub 릴리스 저장소 (자동 업데이트가 쓴다). 여기 한 곳에만 둔다.
  releaseRepo: 'dmlduq05/Workdeck',
  root,
  port,
  // 외부 노출은 tailscale serve 가 담당한다. 서버 자체는 절대 0.0.0.0 에 바인딩하지 않는다.
  host: '127.0.0.1',
  origin,
  rpID: new URL(origin).hostname,
  secureCookie: origin.startsWith('https://'),
  sessionTtlMs: 12 * 60 * 60 * 1000,
  // 테스트에서 실제 패스키/로그를 건드리지 않도록 바꿀 수 있게 둔다.
  dataDir: process.env.WD_DATA_DIR ?? path.join(root, 'data'),
  shareDir: process.env.WD_SHARE_DIR ?? path.join(root, 'share'),
  publicDir: path.join(root, 'public'),
  defaultCwd: process.env.WD_DEFAULT_CWD ?? os.homedir(),
  // 테스트 전용: 시작 도우미·온보딩·오류 안내 화면을 보려고 상태를 꾸민다
  // (noclaude | nologin | installfail | limit | network). 실제 설치·로그인은 하지 않고 흉내만 낸다.
  fakeSetup: process.env.WD_FAKE_SETUP ?? '',
};

// 테스트 전용: Claude Code 가 로그인 정보를 둘 폴더를 바꾼다. 이 서버가 띄우는 모든 claude(대화·로그인·상태 확인)가 따른다.
// 개발 PC 의 진짜 로그인을 건드리지 않고 로그인 흐름을 시험할 때 쓴다 (WD_CLAUDE_CONFIG_DIR=<임시 폴더>).
if (process.env.WD_CLAUDE_CONFIG_DIR) process.env.CLAUDE_CONFIG_DIR = path.resolve(process.env.WD_CLAUDE_CONFIG_DIR);

fs.mkdirSync(config.dataDir, { recursive: true });
