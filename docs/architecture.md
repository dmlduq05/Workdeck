# 구조

Workdeck 은 사용자의 컴퓨터(Windows·macOS)에서 도는 작은 Node 서버 + 빌드 없는 웹앱(PWA)이다.
폰은 Tailscale 로 그 컴퓨터에 붙고, 컴퓨터 자신은 바로 가기(`/local-login`)로 연다.

```
 폰 (Safari 홈 화면 앱)                       컴퓨터 (Windows / macOS)
 ┌──────────────┐   tailnet(WireGuard)   ┌─────────────────────────────────────────────┐
 │ https://<컴퓨터>.<tailnet>.ts.net ───▶│ tailscale serve :443 ─▶ 127.0.0.1:8787       │
 └──────────────┘   (tailnet 기기만)      │   node src/server.ts (Express 5, 127.0.0.1)  │
                                         │    ├─ @anthropic-ai/claude-agent-sdk → Claude Code
 이 컴퓨터의 Workdeck 바로 가기 ──────────▶│    ├─ MCP workdeck-share (src/mcp-share.ts)   │
 (Chrome/Edge --app, http://127.0.0.1:8787/local-login?k=…)  ├─ data/ (기기·설정·일정·뉴스…)  │
                                         │    └─ share/ (공유 폴더)                     │
                                         └─────────────────────────────────────────────┘
```

- 서버는 **127.0.0.1 에만** 바인딩한다. 바깥 연결은 `tailscale serve`(tailnet 안에서만, 자동 HTTPS 인증서)가 받는다. `funnel` 은 쓰지 않는다.
- 자동 실행: Windows = 작업 스케줄러 `Workdeck`(로그온 시, `start.ps1 -Service` 감시 루프), macOS = LaunchAgent `com.workdeck.server`(`start.sh --service`, KeepAlive).
- 접속 주소(`WD_ORIGIN`)는 `start.*` 가 Tailscale DNS 이름으로 정해 `data/origin.txt` 에 고정한다 (패스키가 이 주소에 묶이므로 바꾸지 않는다). Tailscale 이 없으면 `http://localhost:<포트>`.

## 설정 (`src/config.ts`)

| 값 | 환경 변수 | 기본 |
|---|---|---|
| 포트 | `WD_PORT` | 8787 |
| 접속 주소 | `WD_ORIGIN` | `http://localhost:<포트>` |
| 데이터 폴더 | `WD_DATA_DIR` | `<설치>/data` |
| 공유 폴더 | `WD_SHARE_DIR` | `<설치>/share` |
| 새 세션 기본 폴더 | `WD_DEFAULT_CWD` | 홈 폴더 |
| 테스트용 가짜 상태 | `WD_FAKE_SETUP` | 없음 (`noclaude`·`nologin`·`installfail`·`limit`·`network`) — 설치·로그인은 흉내만 (로그인 코드가 `bad…` 면 실패, 나머지는 성공) |
| 테스트용 Claude 설정 폴더 | `WD_CLAUDE_CONFIG_DIR` | 없음 — 주면 이 서버가 띄우는 모든 `claude` 의 `CLAUDE_CONFIG_DIR` 이 된다 (개발 PC 의 진짜 로그인을 건드리지 않고 로그인 흐름 시험) |

`config.version` = `package.json` 의 version, `config.releaseRepo` = 릴리스 저장소(`owner/repo`, 자동 업데이트가 쓴다). `isWin`·`isMac`·`machine`("PC"/"맥") 도 여기서 내보낸다.

## 인증

| 들어오는 길 | 방식 |
|---|---|
| 폰·다른 기기 | 패스키(WebAuthn). 새 기기 등록은 **QR 페어링**으로만: 컴퓨터의 `/pair-admin`(이 컴퓨터에서 127.0.0.1 로 직접 연 브라우저만) 이 QR(아이폰은 `x-safari-https://…` 로 Safari 에서 열림)을 보이고, 폰이 `/pair?t=…` 를 열면 컴퓨터 화면에 [허용]/[거절]. 허용된 요청만 패스키를 만들 수 있다 (`src/pair.ts`). 폰 쪽은 tailnet 주소(100.64.0.0/10)에서 tailscale serve 를 거친 요청만 받는다. |
| 이 컴퓨터 | `GET /local-login?k=<data/local-key.txt>` — 프록시 헤더(X-Forwarded-For, Tailscale-User-Login)가 없고 소켓이 loopback 이고 Host 가 `127.0.0.1:<포트>`/`localhost:<포트>` 일 때만. 1년짜리 쿠키(Secure 아님 — http). 설치 프로그램이 이 주소로 바로 가기(Windows .lnk / macOS Workdeck.app)를 만든다. |

- 쿠키 `wd_session` (HttpOnly · SameSite=Strict, https 면 Secure). 서버에는 토큰의 sha256 만 저장(`data/sessions.json`).
- `/api` 의 GET 이 아닌 요청은 `Origin` 이 접속 주소(또는 로컬 바로 가기면 `http://127.0.0.1:<포트>`)여야 한다.
- 기기를 지우면 모든 로그인 세션이 끊기고 지운 기기만 다시 로그인된다.

## 서버 모듈 (`src/`)

| 파일 | 역할 |
|---|---|
| `server.ts` | 진입점. 보안 헤더(CSP `default-src 'self'`), `/api/version`(공개), 라우터 연결, `public/` 정적 파일 |
| `config.ts` | 위 설정 |
| `auth.ts` | 패스키 등록·로그인, 세션 쿠키, `originGuard`, `requireAuth`, `/local-login` |
| `pair.ts` | QR 기기 연결 (`/pair-admin` 컴퓨터 화면 + `/api/pair` 폰 쪽), tailscale whois, `tailscale serve` 다시 켜기 |
| `tailscale.ts` | Tailscale 상태(설치·로그인·MagicDNS·HTTPS·serve·접속 주소·폰 온라인) — Windows/macOS 실행 파일 위치 |
| `setup.ts` | 시작 도우미·온보딩: Node·Claude Code 설치·로그인 상태(`claude auth status`), Claude Code 설치(공식 스크립트, 백그라운드 + 실패 까닭), **앱 안 로그인**(`claude auth login` 을 띄워 주소를 꺼내고 코드를 입력으로 써 줌, 10분·취소 시 종료), 예전 방식 로그인 창(Windows PowerShell 창 / macOS 터미널) |
| `claude.ts` | Claude Code 세션: 목록·검색·기록·실행(스트리밍 입력, 대기열, 중단, 멈춤 복구)·SSE·승인/질문 카드·첨부·이모티콘·새 터미널 창(Windows Terminal / Terminal.app) |
| `usage.ts` · `session-tokens.ts` · `changes.ts` | 사용량(토큰·플랜 %) · 세션 토큰 합계 · 세션이 고친 파일 diff(`git diff --no-index`) |
| `news.ts` | 맞춤 뉴스: 주제(Google 뉴스 RSS 검색)·RSS 를 모아 Claude 가 하루 브리핑으로 정리(`data/news/`), 예약 시각 자동 실행 |
| `planner.ts` | 일정·할 일·노트 (`data/planner.json`), 일정 알림 푸시 |
| `pc.ts` | 컴퓨터 상태(CPU·메모리·디스크·배터리·NVIDIA GPU), 잠자기 막기, 전원, 폴더 고르기 — Windows(PowerShell) / macOS(pmset·vm_stat·caffeinate·osascript) |
| `share-store.ts` · `share.ts` · `mcp-share.ts` | 공유 폴더 → [share-folder.md](share-folder.md) |
| `push.ts` | 웹 푸시 (VAPID 키 `data/vapid.json`) |
| `prefs.ts` · `session-icons.ts` · `bg.ts` | 기기끼리 같이 쓰는 설정 · 세션 아이콘 그림 · 화면 꾸미기 배경 그림 |
| `ffmpeg.ts` | ffmpeg 를 찾아 PATH 에 넣는다 (선택, 영상 첨부용) |
| `audit.ts` | 감사 로그 `data/audit.log` |
| `update.ts` · `update-helper.mjs` · `unzip.ts` | 자동 업데이트: GitHub 릴리스 확인·받기·검사·풀기, 서버와 따로 도는 도우미가 바꿔 끼우고 다시 켜고 안 되면 되돌린다 → [update.md](update.md) |

## 화면 (`public/`)

빌드 도구 없이 ES 모듈(`public/js/*.js`). CSP 때문에 인라인 스크립트·스타일이 없다.

| 탭 / 화면 | 파일 |
|---|---|
| 홈 (시간대 장면 + 픽셀 Claude, 숫자 타일, 카드) | `home.js`, `css/home-hero.css`, `mascot.js` |
| Claude (목록·대화·사용량·변경) | `claude.js`, `chat-progress.js`, `chat-extras.js`, `list-menu.js`, `session-icon.js`, `changes.js`, `usage.js`, `cache.js`(IndexedDB `wd-cache`) |
| 일정·할 일 · 노트 | `planner.js`, `holidays.js`, `notes.js` |
| 뉴스 | `news.js` (설정 시트 포함) |
| 상태 | `pc.js` |
| 온보딩 팝업 (설치 → 로그인 → 폰 연결 → 완료) | `onboard.js`, `css/onboard.css` |
| 더보기: 시작 도우미 · Tailscale 연결 방법 · 폰 연결(QR, 이 컴퓨터에서만 보임) · 등록된 기기 · 공유 폴더 · 알림 · 화면 꾸미기 · 단축키 · 정보(버전) | `setup.js`, `tailscale.js`, `pc.js`, `share.js`, `push.js`, `sounds.js`, `appearance.js`, `keys.js` |
| 공통 | `core.js`(`api`, 시트, `M()` = "PC"/"맥"), `nav.js`, `fx.js`, `markdown.js`, `theme.js`, `sprites.js`, `sidebar.js`(1000px 이상), `palette.js`(Ctrl+K), `player.js`, `folder-picker.js` |
| 기기 연결 | 폰 쪽 `public/pair.html` + `js/pair.js`, 컴퓨터 쪽 `pair/admin.html` + `pair/admin.js` |

- `<html data-platform>` 은 `/api/version`(로그인 전)·`/api/claude/config` 의 `platform` 으로 정해지고, 화면 글의 "PC"/"맥" 은 `M()` 로 고른다.
- 첫 로그인 때 `setup.js onboard()` 가 앱 소개(4장) → **온보딩 팝업**(`onboard.js openOnboarding`)을 연다. 그 뒤에도 Claude 설치·로그인이 빠져 있으면 팝업을 연다. "나중에"는 기기마다 하루(`localStorage.onboardLater`). 오류 카드의 설치·로그인 버튼(`installSheet`/`loginSheet`)과 Claude 목록 안내 띠도 팝업의 그 단계를 연다.
- 앱 안 로그인: 요청이 컴퓨터 자신에서 왔으면(`isPcLocal`) `claude auth login` 이 컴퓨터 브라우저를 열게 두고(같은 컴퓨터라 콜백으로 저절로 끝남), 다른 기기면 `BROWSER` 를 막고 주소를 그 기기에 보여 준 뒤 받은 코드를 프로세스 stdin 에 쓴다. 어느 쪽이든 4초마다 `claude auth status` 로 끝났는지 본다. 화면은 1.5초 폴링 — 팝업을 닫았다 열어도 진행 중인 설치·로그인을 이어서 보여 준다.
- 자동 업데이트 팝업·더보기 › 정보의 `#update-slot` 줄: `update.js`, `css/update.css` → [update.md](update.md). 온보딩 팝업이 떠 있으면 닫힌 뒤에 뜬다.

## 데이터 (`data/`, git 제외)

`credentials.json`(패스키) · `sessions.json`(로그인 토큰 해시) · `local-key.txt`(바로 가기 열쇠, 권한 600) · `origin.txt`(고정 접속 주소) · `prefs.json` · `planner.json` · `news/` · `push-subs.json` · `vapid.json` · `own-sessions.json` · `uploads/`(첨부, 7일) · `imgcache/` · `session-icons/` · `bg/` · `usage-cache-v2.json` · `rate-limits.json` · `keep-awake.json` · `audit.log` · `server.log` · `service.log` · `update/`(업데이트: `check.json` 확인 결과 · `state.json` 지난 결과 · `backup/` 직전 설치 · `helper.log`)

## 설치 위치

| | Windows | macOS |
|---|---|---|
| 프로그램 | `%LOCALAPPDATA%\Programs\Workdeck` | `~/Workdeck` |
| 자동 실행 | 작업 스케줄러 `Workdeck` | `~/Library/LaunchAgents/com.workdeck.server.plist` |
| 이 컴퓨터에서 열기 | 바탕 화면·시작 메뉴 `Workdeck.lnk` (Chrome 있으면 Chrome, 없으면 Edge `--app`) | `~/Applications/Workdeck.app` (osacompile, Chrome `--app` 또는 기본 브라우저) + 데스크탑 별칭 |

설치 프로그램은 다시 실행해도 안전하다 — `data`·`share` 는 그대로 두고 프로그램 파일만 바꾸며, `package-lock.json` 이 바뀌었을 때만 `npm ci` 한다 (`node_modules/.workdeck-lock`).
자동 업데이트도 같은 자리를 바꿔 끼운다 ([update.md](update.md)). 서비스로 뜰 때 `start.ps1`/`start.sh` 가 `WD_SERVICE=task`/`launchd` 를 넣어 업데이트가 다시 켜는 방법을 안다.
