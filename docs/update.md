# 자동 업데이트 · 릴리스

사용자 앱은 GitHub 릴리스(`src/config.ts` 의 `releaseRepo`, 지금 `dmlduq05/Workdeck`)에서 새 버전을 찾아 스스로 바꿔 끼운다.
관리자는 `tools/release.mjs` 하나로 릴리스를 낸다.

## 사용자 쪽 흐름

```
앱 열기 ─▶ GET /api/update ─▶ (1시간 지났으면) GitHub releases/latest 확인 ─▶ 새 버전이면 팝업
                                                                         [나중에] = 이 기기에서 그 버전은 하루 동안 안 물음
[지금 업데이트] ─▶ POST /api/update/apply
   Claude 가 일하는 중? ─ 예 ─▶ "끝나면 업데이트" (서버가 기다렸다가 시작, 최대 1시간)
   받기(%) ─▶ 크기·sha256 확인 ─▶ data/update/staging 에 풀기 ─▶ package.json 이름·버전 확인
   ─▶ (package-lock.json 의존성이 바뀌었으면) staging 에서 npm ci --omit=dev        ← 여기까지 실패하면 아무것도 안 바뀜
   ─▶ 도우미(helper.mjs)를 따로 띄움 ─▶ 화면: "업데이트하는 중… 잠깐 꺼졌다 켜져요"
도우미: 서버 멈춤 ─▶ data/update/backup 에 지금 설치 백업 ─▶ 새 파일 복사 ─▶ 다시 켬
   ─▶ 90초 안에 /api/version 이 새 버전이면 성공 ─▶ 화면이 새로 고침 ─▶ 축하 팝업
   ─▶ 아니면 백업으로 되돌리고 다시 켬 ─▶ 화면: "업데이트를 되돌렸어요" + 이유
```

- **확인**: `https://api.github.com/repos/<repo>/releases/latest` (로그인 없이, 시간당 60번 제한). 결과는 `data/update/check.json` 에 1시간 저장하고 ETag 로 다시 묻는다(304 는 횟수에 안 셈). 403/429(횟수 제한)·연결 없음은 조용히 넘기고 나중에 다시. 초안·미리보기 릴리스는 무시. 버전은 `X.Y.Z` 숫자 비교.
- **화면** (`public/js/update.js`, `css/update.css`): 앱을 열 때마다(그리고 열어 둔 동안 3시간마다) 확인. 처음 소개·시작 도우미·다른 시트가 떠 있으면 닫힌 뒤에 띄운다. 바뀐 점은 릴리스 본문 마크다운(`markdown.js`), 길면 접힘. 더보기 › 정보의 `#update-slot` 줄: "최신 버전이에요 · n분 전 확인 [지금 확인]" 또는 "새 버전 vX 이 있어요 [업데이트]".
- **받기**: 릴리스 파일 `Workdeck-vX.Y.Z.zip` 만. 주소는 `https://github.com/<repo>/releases/download/…` 로 시작해야 하고, 넘겨주는 곳은 https 의 `github.com`·`*.githubusercontent.com` 만 따라간다. 받은 크기가 릴리스의 `size` 와 같아야 하고, 본문에 `sha256: <64자리>` 줄이 있으면 그것과도 같아야 한다. 파일이 없으면 "릴리스 파일이 없어요".
- **풀기** (`src/unzip.ts`): 저장·deflate 만, 경로 밖으로 나가는 이름·링크·암호 거부, 맨 위 폴더 `Workdeck/` 를 벗긴다. macOS 는 `*.sh`·`*.command` 실행 권한을 다시 주고 `xattr -dr com.apple.quarantine` 로 격리 표시를 지운다. 새 버전의 `engines.node` 가 지금 Node 보다 높으면 거부.
- **바꿔 끼우기** (`src/update-helper.mjs` → `data/update/helper.mjs` 로 복사해 실행 — 설치 파일을 바꾸는 동안 설치 폴더의 코드를 쓰지 않는다):
  - 건드리지 않는 것: `data/` · `share/` · `.git` · `dist` (그리고 `WD_DATA_DIR`·`WD_SHARE_DIR` 이름). `node_modules` 는 의존성이 바뀐 경우에만 staging 에서 받은 것과 통째로 맞바꾼다.
  - 새 릴리스에 있는 맨 위 폴더(`src`, `public` …) 안에서 새 버전에 없는 파일은 지운다. 맨 위의 낯선 파일(사용자가 둔 것)은 그대로.
  - Windows 는 파일이 잠깐 잡혀 있으면(EBUSY·EPERM) 몇 번 다시 한다. 다 바꾼 뒤 `node_modules/.workdeck-lock` 을 설치 프로그램과 같은 방식(package-lock.json 의 SHA-256)으로 적는다.
- **다시 켜기** (서버가 어떻게 떠 있는지 `WD_SERVICE` 로 안다 — `start.ps1 -Service` 가 `task`, `start.sh --service` 가 `launchd` 를 넣는다):

  | | 멈추기 | 켜기 |
  |---|---|---|
  | Windows 자동 실행 | `Stop-ScheduledTask Workdeck` + `start.ps1 -Service` 감시 루프·서버 끄기 | `Start-ScheduledTask Workdeck` |
  | macOS 자동 실행 | (멈추지 않음 — KeepAlive 가 바로 다시 띄우므로 파일을 먼저 바꾼다) | `launchctl kickstart -k gui/$(id -u)/com.workdeck.server` |
  | 창에서 직접 실행 (`실행.bat`, `bash start.sh`) | 서버 끄기 | `start.ps1` 을 작은 창으로 / `bash start.sh` 를 뒤에서 |

  Windows 의 도우미는 WMI(`Win32_Process.Create`)로 띄워 작업 스케줄러가 서버를 멈춰도 같이 꺼지지 않는다. macOS 는 새 세션(`detached`)으로 띄운다.
  접속 주소(`data/origin.txt`)가 아직 없으면 서비스 시작이 Tailscale 을 2분까지 기다리므로 그만큼 더 기다린다.
- **결과**: `data/update/state.json` `{id, from, to, phase: restarting|ok|rolled-back|failed, error, at}`, 도우미 기록 `data/update/helper.log`, 직전 백업 `data/update/backup/` (성공하면 예전 `node_modules` 는 지운다). 업데이트를 누른 기기는 새로 고친 뒤 축하 팝업, 다른 기기는 하루 안에 열면 한 번. 되돌린 버전은 그 기기에서 하루 동안 다시 권하지 않는다.
- **하지 않는 경우**: 설치 폴더에 `.git` 이 있으면(개발용 폴더) "git pull 로 받아 주세요" 로 막는다. 설치 폴더에 쓸 수 없으면 막는다.

## 릴리스 내기 (관리자)

```bash
node tools/release.mjs 1.1.0 --notes notes.md          # 바뀐 점을 파일로
node tools/release.mjs 1.1.0                           # 바뀐 점 = 지난 태그 이후 커밋 제목들
node tools/release.mjs 1.1.0 --draft                   # GitHub 에 초안으로 (직접 Publish 할 때까지 사용자에게 안 보임)
node tools/release.mjs 1.1.0 --dry-run                 # zip 만 만들고 할 일을 보여 줌 (git·GitHub 안 건드림)
```

1. git 이 깨끗해야 하고(`--dry-run` 은 경고만), 새 버전이 지금보다 높고, 태그가 없어야 한다.
2. `package.json`·`package-lock.json` 의 버전을 올리고 `CHANGELOG.md` 맨 위에 항목을 넣어 커밋 `릴리스 vX.Y.Z` + 태그 `vX.Y.Z`.
3. `dist/Workdeck-vX.Y.Z.zip`: 맨 위 폴더 `Workdeck/` 하나, **git 에 올라간 파일만** (`node_modules`·`data`·`share`·`dist` 없음). 만든 곳 = Unix, 이름 UTF-8(비트 11), `*.sh`·`*.command`·git 의 실행 파일은 `0755` + LF, 나머지 `0644`. 시각은 마지막 커밋 시각.
4. `git push` + 태그 push → 릴리스를 초안으로 만들고(본문 = 바뀐 점 + `sha256: …`) → zip 을 `uploads.github.com` 으로 올리고 크기 확인 → 공개 (`--draft` 면 초안으로 둠).
5. 토큰: `GITHUB_TOKEN`, 없으면 `git credential fill`(github.com)의 비밀번호. 실패하면 되돌리는 방법을 알려 준다.

릴리스 전 점검: `npx tsc --noEmit -p .`, `node --check` (CLAUDE.md 의 "검사"), 그리고 아래 업데이트 시험.

## 시험 (GitHub 없이)

| 환경 변수 | 뜻 |
|---|---|
| `WD_UPDATE_FEED=http://127.0.0.1:<포트>/release.json` | releases/latest 대신 이 주소 (같은 출처의 파일 주소도 받는다) |
| `WD_UPDATE_RESTART=node` | 도우미가 서비스 대신 `node src/server.ts` 를 같은 `WD_*` 환경으로 직접 띄운다 |
| `WD_UPDATE_ALLOW_DEV=1` | git 폴더에서도 업데이트 허용 |
| `WD_UPDATE_TIMEOUT_MS` | 새 버전을 기다리는 시간 (기본 90000) |
| `WD_UPDATE_FAKE_BUSY_MS` | 서버가 켜진 뒤 이만큼 "Claude 가 일하는 중" 으로 꾸민다 |
| `WD_TASK_NAME` | Windows 작업 이름 (기본 `Workdeck`) |

순서: `node tools/release.mjs 1.0.1 --dry-run --out <임시>/dist` 로 새 zip, 같은 방법(`--same`)으로 지금 버전 zip 을 만들어 임시 폴더에 풀어 "사용자 설치본"을 만든다(git 폴더가 아니어야 함). 릴리스 JSON(`tag_name`, `body`, `assets[{name,size,browser_download_url}]`)을 주는 작은 서버를 띄우고, 설치본을 `WD_PORT=8822 WD_UPDATE_FEED=… WD_UPDATE_RESTART=node` 로 켜서 화면에서 [지금 업데이트]. 깨진 zip(서버가 시작하자마자 죽는 버전)으로 되돌리기도 본다. 실제 작업 스케줄러·LaunchAgent·포트 8787 은 건드리지 않는다.
