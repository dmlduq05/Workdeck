# Claude 이벤트 스트림 (SSE)

`GET /api/claude/events?since=&boot=` 🔒 — `EventSource` 로 연결. 각 메시지는 `id: <번호>\ndata: <JSON>\n\n` (`broadcast()` 이벤트에만 번호가 붙는다).

## 연결 규칙
- 연결 직후 `: connected` 주석, 그다음 `{type:'hello', boot, seq}`(번호 없음 — `boot` = 서버 실행 ID, `seq` = 지금까지의 마지막 번호), 이후 25초마다 `: ping` (프록시 유휴 끊김 방지).
- **놓친 이벤트 다시 보내기**: 서버는 모든 `broadcast` 이벤트에 1부터 오르는 번호를 붙이고 최근 **5000개 / 30분**을 `backlog` 에 둔다. 연결할 때 `since`(쿼리) 또는 `Last-Event-ID`(브라우저가 스스로 다시 붙을 때, 이쪽이 우선)가 있으면:
  - 같은 `boot` 이고 그 번호 다음부터 backlog 에 다 남아 있으면 → 그 뒤 이벤트를 원래 번호 그대로 다시 보낸다.
  - 아니면(서버 재시작, 너무 오래됨) → `{type:'resync'}` 한 번. 폰은 보고 있는 대화를 기록에서 다시 그린다(`resyncChat`).
- 폰은 앱이 다시 보일 때마다 연결을 새로 만든다 (iOS 가 백그라운드에서 연결을 얼려 이벤트가 사라지던 문제). `hello.boot` 가 바뀌었으면 번호를 0 부터 다시 센다.
- **연결 직후 현재 상태를 재전송한다**: 열려 있는 모든 run 의 `run_started`(현재 `busy` 포함), 대기 중인 모든 `permission` (번호 없음). 폰이 잠깐 끊겼다 와도 승인 요청을 놓치지 않는다.
- 모든 이벤트는 연결된 **모든 기기**에 보낸다. 어떤 run 을 그릴지는 클라이언트가 고른다.

## 이벤트

| type | 필드 | 발생 시점 |
|---|---|---|
| `run_started` | `runId, cwd, sessionId?, prompt?, busy` | 새 프로세스를 띄운 `/send` 직후(`busy:true`), 그리고 새 연결에 열린 run 을 다시 알릴 때(그 시점 `busy`) |
| `user_message` | `runId, sessionId?, text, clientId?, queued, qid?, answered?` | `/send` 마다. 다른 기기도 사용자 말풍선을 그린다 (보낸 기기는 자기 `clientId` 면 건너뜀). `queued:true` = 작업 중에 들어와 서버 대기열에 있음 (`qid` 로 식별) |
| `queue_sent` | `runId, sessionId?, qid, text` | 턴이 끝나 대기열 맨 앞 메시지를 Claude Code 에 넘김 (`turnEnded`, 새 턴 — 진행 표시 시간도 처음부터). 그 말풍선의 "대기 중" 을 푼다(말풍선이 없던 기기는 `text` 로 그림). busy 는 그대로 |
| `activity` | `runId, sessionId?, kind:'thinking'\|'writing'\|'tool_input'\|'tool_run'\|'sub'\|'busy', name?, text?, bytes?, secs?, desc?, tools?, since, tokens` | 진행 표시(`claude.ts activity()` — 종류·이름이 바뀌면 바로, 같은 것은 300ms 마다 마지막 것). `stream_event` 의 생각·답·도구 호출 시작, `thinking_delta`(끝 160자 `text`), `input_json_delta`(쓴 양 `bytes`), `tool_progress`(`secs`), system `task_progress`·서브에이전트 assistant(sub), 도구 호출 뒤 `tool_run`(`desc` = 설명·명령 앞 60자), 결과 뒤 `busy`. `since` = 이번 턴 ms, `tokens` = 이번 턴 출력 토큰(없으면 생각 토큰 추정) |
| `queue_update` | `runId, qid, action:'cancel'\|'edit', text?` | `POST /queue/:runId/:qid`. 취소면 말풍선 삭제, 수정이면 글 교체 |
| `run_state` | `runId, sessionId?, busy` | 작업 중 ↔ 대기 전환. `true`: `stream_event`/`assistant` 메시지가 오거나 메시지를 넣었을 때, `false`: `result` 때 대기열이 비어 있으면 (중단 후 4초 안에 결과가 없어도 같은 처리) |
| `session` | `runId, sessionId` | 새 세션이 첫 session_id 를 받았을 때 |
| `delta` | `runId, text` | 답변 텍스트 조각 (스트리밍, `includePartialMessages`) |
| `text` | `runId, text, command?` | assistant 텍스트 블록 완성본. `command:true` = `/context`·`/usage` 같은 슬래시 명령 출력 (system `local_command_output`) |
| `notice` | `runId, sessionId?, text` | 안내 한 줄. 화면에 메타 줄로 표시. system `compact_boundary` → "대화를 압축했습니다 (120k → 30k 토큰)" · 대화가 500k/800k 토큰을 넘음 → `/compact` 권유 · 20분 무응답 · 멈춤 복구("응답이 없어 세션을 다시 여는 중입니다…", "보내지 못한 메시지 N개를 다시 보냅니다") |
| `tool_use` | `runId, id, name, input` | assistant 도구 호출 블록 |
| `tool_result` | `runId, id, isError, text, images` | 도구 실행 결과 (글은 앞 4000자). `images` = 결과 속 이미지의 `/api/claude/img/<해시>` 주소 배열 (도구 카드 아래 사진 줄) |
| `permission` | `runId, requestId, toolName, title?, input` | `canUseTool` — 사용자 결정 필요 |
| `permission_resolved` | `requestId` | 결정됨 / 실행 종료·중단으로 자동 거부됨 |
| `result` | `runId, subtype, sessionId, costUsd, durationMs, turns, tokens:{input, output}, text?` | **턴마다** 한 번 (run 하나에 여러 번 올 수 있다). `success`, `error_*` — 중단하면 `error_during_execution` (화면에 "중단됨"). `tokens.input` = input + cache read + cache creation. 화면에 `토큰 27k → 35` 로 표시 |
| `error` | `runId, message` | SDK 루프 예외 (멈춤 복구로 일부러 끈 경우는 보내지 않음), 멈춘 세션을 다시 열지 못함 |
| `run_ended` | `runId, sessionId?` | 프로세스가 닫힘 (항상 마지막). 유휴 20분 자동 종료, 오류, 서버 측 종료. 다음 메시지는 새 프로세스로 `resume` |
| `share` | `added: string[]` | 공유 폴더에 파일이 추가/삭제됨 (`fs.watch`, 1.5초 디바운스). `added` 는 폰에서 올린 것을 뺀 새 파일 이름 (삭제만 있으면 빈 배열). run 과 무관. 공유 화면이면 목록 갱신, 아니면 토스트 |
| `news` | `status` | 맞춤 뉴스 만들기 상태 변화 (`news.ts`) — 끝나면 화면이 다시 불러온다 |
| `hello` | `boot, seq` | 연결 직후 한 번 (번호 없음) |
| `resync` | | 놓친 이벤트를 이어 줄 수 없음 → 기록을 다시 받으라 |

## 순서 예시
```
run_started(busy) → user_message → session → delta… → text → tool_use → tool_result
→ user_message(queued, qid) → (queue_update 수정/취소 가능) → text → result
→ queue_sent(qid) → delta… → text → result → run_state(busy:false)
→ (다음 /send) user_message → run_state(busy:true) → … → result → run_state(false)
→ (유휴 20분) run_ended
```
작업 중에 보낸 메시지는 서버가 들고 있다가 **지금 턴이 끝난 뒤 한 턴에 하나씩** 넘긴다. 그래서 대기 메시지 하나당 `queue_sent` 1번 + `result` 1번이 온다.

## 함께 일어나는 일
`result` 를 보낼 때 `prefs.notify.remote` 가 켜져 있으면 웹 푸시도 보낸다 (✅ 완료 / ❓ 답이 `?` 로 끝남 / ⚠️ 실패). 앱을 보고 있는 기기는 제외 → [api.md](api.md) `/api/push`. `share` 이벤트에 새 파일이 있으면 `📎 <이름>` 푸시도 보낸다. 푸시 본문은 `plain()` 으로 정리한다 — 답변 속 `[share:이름]` 은 `📎 이름`, `[emo:…]` 는 지움.

## 전달하지 않는 것
서브에이전트 내부 메시지, 시스템 메시지(위 `local_command_output`·`compact_boundary` 제외), 텍스트 외 부분 스트림, thinking 블록. `rate_limit_event` 는 SSE 로 보내지 않고 `data/rate-limits.json` 에 저장만 한다 (`/usage` 의 `rates`).
