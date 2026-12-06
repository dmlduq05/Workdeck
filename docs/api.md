# API 개요

모두 JSON. 🔒 = 로그인 필요(`wd_session` 쿠키). GET 이 아닌 `/api` 요청은 `Origin` 검사를 거친다.
실시간 이벤트는 [sse-events.md](sse-events.md).

## 공개 · 이 컴퓨터 전용

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /api/version` | `{name, version, repo, platform}` — 로그인 없이, 저장 안 함. 정보 화면·업데이트 중인 화면(새 버전이 떴는지)이 쓴다 |
| `GET /local-login?k=<열쇠>` | 이 컴퓨터(127.0.0.1 직접 접속)에서만. 맞으면 1년 쿠키 + `/` 로, 아니면 403 |
| `GET /pair-admin` · `GET /api/pair-admin/state` · `POST /api/pair-admin/token` · `POST /api/pair-admin/decide {id, allow}` · `POST /api/pair-admin/serve` | 기기 연결 컴퓨터 화면 (127.0.0.1 직접 접속 + 같은 Origin 만) |
| `GET /pair?t=` · `POST /api/pair/start {t}` · `GET /api/pair/status?id&secret` | 기기 연결 폰 쪽 (tailnet 기기만) |
| `GET /api/tailscale/public` | Tailscale 상태 (이 컴퓨터에서 localhost 로 연 경우만, 기기 목록 제외) |

## 인증 `/api/auth`

| | |
|---|---|
| `GET /state` | `{authed, hasCredentials}` |
| `POST /register/options {pairId?, pairSecret?}` · `POST /register/verify {flow, response, name, pairSecret?}` | 패스키 등록 (로그인한 기기 = 이 기기 추가, 아니면 컴퓨터가 허용한 QR 요청만) |
| `POST /login/options` · `POST /login/verify {flow, response}` | 패스키 로그인 |
| `POST /logout` | |
| `GET /devices` 🔒 · `DELETE /devices/:id` 🔒 | 등록된 기기 (마지막 1개는 못 지움, 지우면 모든 세션 끊김) |

## 시작 도우미 `/api/setup` 🔒

| | |
|---|---|
| `GET /status` | `{node:{version,ok}, claude:{installed,path,version}, login:{loggedIn,method,email,plan}, tailscale:{installed,running,https,origin,tailnet}, news:{configured}, platform, machine, here}` — `here`: 이 요청이 컴퓨터 자신에서 왔는지 |
| `GET /claude-install` · `POST /claude-install` | Claude Code 설치 작업 상태 `{state: idle\|running\|done\|failed, log[], startedAt, reason}` (`reason`: 실패 까닭, 쉬운 말) / 시작 (30초 간격, 실패 뒤에는 3초) |
| `GET /claude-login` | 앱 안 로그인 상태 `{id, state: idle\|starting\|waiting\|checking\|done\|failed\|cancelled, method, url, local, error, log[], startedAt, expiresAt, account}` |
| `POST /claude-login/start {method: claudeai\|console}` | `claude auth login` 을 띄운다 (전에 띄운 것은 끝냄). 컴퓨터 자신이 보낸 요청이면 컴퓨터 브라우저가 열리고, 아니면 `url` 만 준다. 10분 뒤 자동 종료 |
| `POST /claude-login/code {code}` | 로그인 페이지에 나온 코드를 프로세스 입력으로 보낸다 (`waiting` 일 때만, 400 = 형식 오류, 409 = 진행 중인 로그인 없음) |
| `POST /claude-login/cancel` | 진행 중인 로그인을 끝낸다 (프로세스 종료) |
| `POST /claude-login-window` | 예전 방식: 컴퓨터 화면에 Claude 로그인 창(PowerShell / 터미널)을 띄운다 (15초 간격) `{ok, message}` |

## 자동 업데이트 `/api/update` 🔒

자세히: [update.md](update.md)

| | |
|---|---|
| `GET /` · `GET /?force=1` | `{current, available, latest:{version,name,notes,publishedAt,url,size,hasAsset}\|null, checkedAt, error:''\|'offline'\|'rate-limit'\|'http N', blocked:''\|이유, job, last}` — 1시간 지났으면 GitHub 에 묻는다. `force` = [지금 확인] (30초 간격) |
| `GET /job` | `{current, job, last}` — 진행 상황만 (GitHub 에 묻지 않음). `job = {id, from, to, phase: waiting\|downloading\|checking\|preparing\|restarting\|error, pct, busy, error}`, `last` = `data/update/state.json` |
| `POST /apply {version, whenIdle?}` | 시작. Claude 가 일하는 중이면 `409 {error:'busy', busy}` — `whenIdle: true` 면 끝날 때까지 기다렸다가 한다. 개발용 폴더·릴리스 파일 없음 등은 400 |
| `POST /cancel` | 기다리는 중·받는 중이면 멈춘다 (바꿔 끼우기 시작 뒤엔 못 멈춤) |

## Claude `/api/claude` 🔒

| | |
|---|---|
| `GET /events?since&boot` | SSE |
| `GET /config` | `{defaultCwd, hostname, platform, machine, version}` |
| `GET /sessions?limit&cursor&q&cwd` · `GET /live` | 세션 목록·검색 / 지금 열린 세션(앱 실행 + 터미널) |
| `GET /sessions/:id/info` · `GET /sessions/:id/messages?since&before&limit` · `POST /sessions/:id/rename` · `DELETE /sessions/:id?force=1` | 세션 정보·기록·이름·삭제 |
| `GET /sessions/:id/changes` · `GET /sessions/:id/changes/diff?file` · `GET /sessions/:id/tokens` | 이번 세션 변경 · diff · 토큰 |
| `POST /send {prompt, sessionId?, runId?, cwd?, model?, effort?, clientId}` | 보내기 (작업 중이면 대기열) |
| `POST /queue/:runId/:qid {action: cancel\|edit, text?}` · `POST /interrupt {runId}` · `POST /permission {requestId, decision, answers?}` | 대기열 · 중단 · 승인/질문 답 |
| `POST /launch {cwd}` | 컴퓨터에 새 Claude Code 터미널 창 |
| `POST /upload` · `GET /uploads/:day/:file` · `GET /img/:file` | 첨부 올리기 · 받기 · 기록 속 그림 |
| `GET /models` · `GET /commands` · `GET /emoticons` | 모델·effort · 슬래시 명령 · 이모티콘 |
| `GET /usage?days` · `GET /plan?fresh=1` | 토큰 사용량 · 플랜 한도 % |

## 그 밖 🔒

| 경로 | |
|---|---|
| `/api/pc` | `GET /status`(platform·CPU·메모리·디스크·배터리·GPU·keepAwake·power[]) · `POST /keep-awake {on}` · `GET /dirs?path\|drives=1` · `POST /power {action}` (Windows: lock·displaysleep·sleep·restart·shutdown, macOS: displaysleep·sleep·restart·shutdown) |
| `/api/news` | `GET /`(목록·상태) · `GET /month/:ym` · `GET /:id` · `GET /:id/img/:file` · `GET /sources` · `PUT /sources` · `POST /preview` · `POST /run` · `DELETE /:id` |
| `/api/planner` | `GET /` · `GET /range?from&to` · `POST /` · `POST /todos/clear-done` |
| `/api/share` | `GET /` · `GET /file/:name` · `POST /upload` · `POST /:name/note` · `DELETE /:name` |
| `/api/push` | `GET /key?endpoint` · `POST /subscribe` · `POST /unsubscribe` · `POST /presence` · `POST /test` |
| `/api/prefs` | `GET /` · `PATCH /` (pins·snippets·notify·sessionIcons) |
| `/api/prefs/session-icons` | `GET /` · `POST /`(PNG) · `GET /:id` · `DELETE /:id` |
| `/api/bg` | `GET /` · `POST /`(JPEG) · `GET /:id` · `DELETE /:id` |
| `/api/tailscale` | `GET /` Tailscale 상태 (기기 목록 포함) |
