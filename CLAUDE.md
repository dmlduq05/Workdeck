# Workdeck — 개발 안내 (Claude Code 용)

내 컴퓨터(Windows·macOS)의 Claude Code 를 폰·PC 어디서나 쓰는 **공개 배포용** 웹앱. 사용자는 대부분 개발자가 아니다.
글(화면·문서·커밋 메시지)은 한국어, 쉬운 말로.

## 구조

- 서버: `src/*.ts` — Node 22.18+ 가 TypeScript 를 바로 실행 (빌드 없음, Express 5, ESM, `import … from './x.ts'`). 진입점 `src/server.ts`, 설정 `src/config.ts`.
- 화면: `public/` — 빌드 없는 ES 모듈(`public/js`), CSS `public/style.css` + `public/css/*.css`(뒤에 오는 것이 덮어씀, 배포판 추가분은 `css/workdeck.css`). CSP 때문에 인라인 스크립트·스타일 금지.
- 기기 연결 컴퓨터 화면: `pair/` (127.0.0.1 직접 접속만).
- 설치: Windows `설치.bat` → `install.ps1`, `start.ps1`, `제거.bat` / macOS `install.sh`(bash 3.2), `설치.command`, `start.sh`, `제거.command`.
- 자세히: `docs/architecture.md`, `docs/api.md`, `docs/sse-events.md`, `docs/share-folder.md`.

## 규칙

- **두 OS 모두**: 컴퓨터를 다루는 코드는 `process.platform`(`config.ts` 의 `isWin`/`isMac`)으로 나눈다. 화면 글의 "PC"/"맥" 은 서버는 `machine`, 화면은 `core.js` 의 `M()`.
- **공개 저장소**: 개인 정보(이름·이메일·tailnet 이름·기기 ID·내 PC 경로·토큰)·`data/`·`share/`·세션 스크린샷을 커밋하지 않는다. 남의 IP(게임 캐릭터 그림 등)를 넣지 않는다.
- 서버는 `127.0.0.1` 에만 바인딩한다. 바깥 연결은 `tailscale serve` 만 (funnel 금지).
- 새 API 는 `requireAuth` 뒤에 붙인다. 공개 예외는 `/api/version`, 페어링·local-login 처럼 자체 검사가 있는 것뿐.
- 버전은 `package.json` 의 `version` 하나. 릴리스 저장소는 `src/config.ts` 의 `releaseRepo` 한 곳.
- 셸 스크립트(`*.sh`, `*.command`)는 LF·bash 3.2 문법(macOS 기본 bash). PowerShell(`*.ps1`)은 UTF-8 **BOM** + CRLF (Windows PowerShell 5.1 이 한글을 읽게). `.gitattributes` 참고.
- 온보딩 팝업(`public/js/onboard.js`): Claude Code 설치 → 앱 안 로그인(`claude auth login`) → 폰 연결 → 완료. 서버는 `src/setup.ts` 의 `/api/setup/*`.
- 자동 업데이트(`src/update.ts`·`update-helper.mjs`·`unzip.ts`, 화면 `public/js/update.js`)는 GitHub 릴리스의 `Workdeck-vX.Y.Z.zip` 을 받아 바꿔 끼운다 → `docs/update.md`. `data/`·`share/` 는 절대 건드리지 않는다. 도우미(`update-helper.mjs`)는 Node 기본 모듈만 쓴다 (설치 파일을 바꾸는 동안 돈다).

## 검사

```bash
npx tsc --noEmit -p .        # 타입 검사 — 깨끗해야 한다
for f in public/js/*.js; do node --check "$f"; done
bash -n install.sh start.sh 설치.command 제거.command
powershell -Command "[ScriptBlock]::Create((Get-Content -Raw -Encoding UTF8 install.ps1))"   # start.ps1 도
```

## 릴리스 내기

```bash
node tools/release.mjs 1.1.0 --dry-run          # 먼저 연습: dist/Workdeck-v1.1.0.zip 만 만들고 할 일을 보여 준다
node tools/release.mjs 1.1.0 --notes notes.md   # 버전 올리기 + CHANGELOG + 커밋·태그 + zip + push + GitHub 릴리스(sha256) + 파일 올리기
```

- main 에서, git 이 깨끗할 때. 바뀐 점(`notes.md`)은 사용자가 업데이트 팝업에서 읽는다 — 쉬운 말로, 마크다운.
- 토큰은 `GITHUB_TOKEN` 또는 git 에 저장된 github.com 로그인. 사용자가 시키지 않으면 실제 릴리스(push·공개)는 하지 않는다.
- zip 은 git 에 올라간 파일만 담는다 → 새 파일은 커밋해야 들어간다. 맥 스크립트는 0755 + LF 로 넣는다.
- 업데이트 시험은 GitHub 없이 가짜 릴리스 주소(`WD_UPDATE_FEED`)로 → `docs/update.md` "시험".

## 테스트 서버 (실제 데이터·실제 서버를 건드리지 않게)

```bash
# 임시 데이터 폴더 + 다른 포트
WD_PORT=8820 WD_ORIGIN=http://localhost:8820 WD_DATA_DIR=<임시>/data WD_SHARE_DIR=<임시>/share node src/server.ts
```

- 로그인: `<임시>/data/sessions.json` 에 `{ "<토큰의 sha256 base64url>": <만료 ms> }`, `credentials.json` 에 가짜 기기 하나(`[{"id":"x","publicKey":"x","counter":0,"name":"test","createdAt":"2026-01-01"}]`)를 넣고 쿠키 `wd_session=<토큰>` (토큰은 `-` 로 시작하지 않게).
- 바로 가기 로그인: `GET http://127.0.0.1:8820/local-login?k=<data/local-key.txt>` → 302 + 쿠키. `X-Forwarded-For` 나 다른 `Host` 면 403.
- 오류 안내 카드·시작 도우미·온보딩 팝업 모양만 보려면 `WD_FAKE_SETUP=nologin` (`noclaude`·`installfail`·`limit`·`network`) — Claude 를 부르지 않고 설치·로그인을 흉내 낸다 (로그인 코드 `bad…` = 실패).
- 진짜 로그인 흐름(`claude auth login` 주소·코드·취소)을 시험할 때는 **반드시** `WD_CLAUDE_CONFIG_DIR=<임시 폴더>` 로 띄운다 — 개발 PC 의 진짜 Claude 로그인을 건드리지 않는다. 폰처럼 보이게 하려면 요청에 `X-Forwarded-For` 를 붙인다 (안 붙이면 컴퓨터 브라우저가 열린다).
- 화면 점검은 Playwright(Chrome·WebKit)로 390×844 · 1440×900, 라이트·다크. 콘솔 오류가 없어야 한다. 실제 대화는 읽기만 하고 보내지 않는다.
- 설치 프로그램은 개발 PC 에서 실행하지 않는다 (자동 실행·바로 가기를 등록한다). 문법 검사만.

## 문서 고치기

- 기능·API·저장 파일이 바뀌면 같은 커밋에서 `docs/architecture.md`·`docs/api.md`(·`sse-events.md`) 를 고친다.
- 설치·사용 방법이 바뀌면 `README.md` 와 앱 안 안내(`public/js/tailscale.js` 연결 방법, `setup.js` 시작 도우미)를 함께 고친다.
- 커밋 메시지는 한국어.
