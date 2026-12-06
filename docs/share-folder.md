# 공유 폴더

폰과 컴퓨터(Claude 세션 포함)가 파일을 주고받는 폴더. Claude 가 만든 이미지·영상·문서를 폰에서 바로 보고, 폰에서 올린 파일을 Claude 가 읽는다.

## 1. 구성

```
Claude 세션 ── MCP workdeck-share (src/mcp-share.ts, stdio) ┐
탐색기·Finder 에서 넣기 ─────────────────────────────────┤──▶ share/ (WD_SHARE_DIR)
폰 업로드 ── POST /api/share/upload (src/share.ts) ──────┘        │
                                                                   │ fs.watch (1.5초 디바운스)
폰 공유 화면 (public/js/share.js) ◀── SSE {type:'share'} + 웹 푸시 "📎 <이름>" ◀┘
```

| 파일 | 역할 |
|---|---|
| `src/share-store.ts` | 서버와 MCP 서버가 함께 쓰는 폴더 로직 |
| `src/share.ts` | `/api/share` 라우터 (`requireAuth`), 폴더 감시 → SSE·푸시 |
| `src/mcp-share.ts` | stdio MCP 서버 `workdeck-share` (`@modelcontextprotocol/sdk` + `zod`) |
| `public/js/share.js` | 공유 화면(그리드)과 전체 화면 뷰어 |

## 2. share-store.ts

| 함수 | 동작 |
|---|---|
| `shareDir` | `WD_SHARE_DIR` ?? `<root>/share` (`config.shareDir`) (git 제외). 모듈 로드 시 생성 |
| `kindOf(name)` | 확장자로 `image` / `video` / `audio` / `text`(md·코드·로그·csv 등) / `pdf` / `file` |
| `safeName(name)` | 경로 구분자·예약 문자·제어 문자 → `_`, 앞뒤 `.`·공백 제거(숨김 파일 금지), 뒤 120자 |
| `uniqueName(name)` | 같은 이름이 있으면 `이름 (2).확장자` |
| `resolveShared(name)` | `name === safeName(name)` 이고 폴더 안의 **파일**일 때만 경로 반환 (`../` 불가) |
| 메모 | `share/.notes.json` `{이름: 메모(1000자)}`. `.` 으로 시작해 목록에서 빠짐 |
| `listShared()` / `removeShared()` | 최신순 목록 / 파일 + 메모 삭제 |
| `writeRuntime()` / `shareLink(name)` | 서버 시작 시 `data/runtime.json {origin, pid}` 기록 → MCP 가 읽어 `<origin>/?share=<이름>` 링크 생성 |

## 3. 서버 (share.ts)

- 엔드포인트 → [api.md](api.md) `/api/share`.
- 파일 보기: `text` 종류는 **항상 `text/plain; charset=utf-8`** (HTML·SVG 가 우리 주소에서 실행되지 않게), `file`(모르는 종류)은 첨부(`attachment`), `?download=1` 이면 무조건 첨부. `Cache-Control: private, no-cache`.
- 업로드: 스트림 저장, 최대 2GB(413), 끊기면 지움. 폰에서 올린 이름은 **알림 제외** 표시.
- 감시: `fs.watch(shareDir)` 이벤트가 1.5초 잠잠해지면 다시 읽어 비교 → 추가/삭제가 있으면 `broadcast({type:'share', added})` (`claude.ts` 의 SSE), 추가가 있으면 `notify()` 로 푸시 (제목 `📎 <이름>` 또는 `📎 공유 파일 N개`, 본문 = 메모, `tag:'share'`, `url:'/?share=<이름>'`).
- 감사: `share_upload`, `share_delete`.

## 4. MCP 서버 workdeck-share

| 도구 | 입력 | 동작 |
|---|---|---|
| `share_file` | `path, name?, note?` | 컴퓨터의 파일을 공유 폴더로 복사 (메모를 먼저 써서 알림에 같이 나감), 링크 반환 |
| `share_text` | `name, content, note?` | 글을 파일로 저장 (`.md` 는 폰에서 렌더링, 코드는 강조) |
| `list_shared` | `limit?` (1~200, 기본 50) | 최신순 목록 + **절대 경로** — 폰에서 올린 파일을 Claude 가 Read 로 연다 |

`share_file`·`share_text` 결과에는 "답변에 `[share:<이름>]` 을 적으면 폰 채팅의 그 자리에 미리보기로 보입니다" 와 링크가 들어간다. 서버 버전 `1.0.0`, MCP `instructions` 에 `[share:]` 규칙(한 줄에 하나, 여러 장은 연달아 → 앨범)을 적어 둔다 — 이 도구를 가진 모든 세션의 시스템 프롬프트에 들어간다.

연결 방식 두 가지:
1. **사용자 범위 등록(선택)** — 컴퓨터의 다른 Claude Code 세션에서도 쓰려면: `claude mcp add --scope user workdeck-share -- node <설치 폴더>/src/mcp-share.ts` (설치 프로그램이 마지막에 이 줄을 알려 준다).
2. **앱에서 띄운 실행** — `startRun()` 이 SDK `mcpServers` 에 `workdeck-share` 를 직접 넘기고, 시스템 프롬프트에 "결과물은 share_file/share_text 로 공유하고 답변에 `[share:파일이름]` 을 적으라, 폰 업로드는 list_shared 로 찾으라"고 덧붙인다 (`src/claude.ts` `startRun`).

## 5. 화면 (share.js)

- 더보기 › 공유 폴더 (`view: 'share'`, 탭 more).
- 필터 세그먼트: 전체 / 이미지 / 영상 / 소리 / 문서 / 기타 (개수 표시).
- 그리드 타일: 이미지 썸네일, 영상 썸네일 + ▶, 문서 등은 확장자 표시. [+] 로 올리기 (XHR 진행률 막대).
- **소리(2026-10-25)**: 뷰어를 열면 큰 음표 카드 + 재생 버튼, 재생은 미니 재생기(`js/player.js`)가 맡아 뷰어를 닫아도 계속 들림(이전/다음 = 같은 목록의 소리 파일). 대화 속 `[share:곡.mp3]` 카드 = 재생 버튼 + 이름(누르면 뷰어), 채팅에 올린 소리 첨부도 재생 버튼. 테스트용 Chromium(Playwright)은 AAC(m4a)를 못 틀어 mp3/wav로 시험.
- 뷰어 `#viewer`: 이미지(화면 맞춤, 두 번 탭 250% 확대, **화면 가장자리 32px 에서 시작한** 좌우 스와이프로 이전/다음), 영상 플레이어·소리 카드, 마크다운 렌더링, 코드 강조(`codeBlock`), txt/log/csv 는 `<pre>`, 3MB 넘는 텍스트는 미리보기 안 함, 나머지는 내려받기. 버튼: 이전/다음 · 내려받기 · 삭제 · 이름 복사. `showFile(f, list)` 에 `f.url`(보기)·`f.dl`(내려받기)을 주면 공유 폴더 밖 파일(도구 결과 이미지)도 같은 뷰어로 연다 (삭제 버튼 없음). 넓은 화면에서는 오른쪽 패널.
- **내려받기** `saveFile(url, name)` / `saveFiles([{url, name}])`: iOS 홈 화면 앱은 파일 주소로 이동하면 돌아올 수 없는 화면에 갇히므로 받아서 `navigator.share({files})`(공유 시트 → "이미지 N개 저장" 등)로 넘긴다. iOS 는 누른 뒤 몇 초 안에만 공유 시트를 허락해서, 받는 데 1.2초 넘게 걸리면 진행 시트(MB / 전체 · %)를 띄우고 다 받으면 **"저장하기" 버튼**(새 사용자 동작)으로 연다. 여러 파일은 한 시트에. 받아 둔 파일은 기억해 두어 다시 누르면 바로 연다. iOS 가 아니면 내려받기 링크.
- 딥 링크 `/?share=<이름>`: `main.js` 가 처리 (sw.js 알림 탭 `postMessage` 포함). Claude 답변 속 같은 주소 링크도 앱 안 뷰어로 연다 (`markdown.js` `link()`).
- 다른 화면에 있을 때 새 파일이 오면 토스트 `📎 새 공유 파일: …`.

## 5-1. 답변 속 미리보기 [share:파일이름]

- Claude 가 답변 본문에 `[share:파일이름]` (또는 `[post:...]`) 을 쓰면 markdown.js 가 그 자리에 share.js 의 `shareEmbed()` 를 넣는다.
  이미지는 사진, 영상·오디오는 플레이어, 그 밖은 파일 카드. 누르면 뷰어, 아래 버튼으로 내려받기. 코드(백틱) 안은 그대로 글자.
- 공유 폴더에 없는 이름이면 점선 "없는 파일" 표시. 재생할 수 없는 영상 형식은 플레이어만 빼고 카드를 남긴다.
- **앨범** (`markdown.js` `groupAlbums` → `share.js` `shareAlbum`): 이미지 미리보기가 2장 이상 이어지면(한 문단 안 줄바꿈 사이, 또는 이미지만 있는 문단이 빈 줄 사이로 이어짐) 카톡처럼 격자 하나로 묶는다 (2장·4장·그 외 배치, 최대 9칸 + "+N"). 아래 "사진 N장" + **전체 저장**(`saveFiles`). 누르면 그 묶음 안에서 넘겨 보는 뷰어.
- 규칙 주입: workdeck-share MCP 서버의 `instructions` (이 도구가 있는 모든 세션), share_file/share_text 결과 문구, 앱 세션의 시스템 프롬프트.
- 푸시 알림 본문에서는 `📎 파일이름` 으로 바꿔 보낸다 (claude.ts plain()).

## 6. 한계

- 크기 제한·자동 정리 없음 (첨부 `data/uploads` 와 달리 영구).
- `fs.watch` 는 Windows 에서도 이벤트 누락·중복이 있을 수 있다 (화면은 열 때마다 목록을 다시 읽음).
- 하위 폴더는 다루지 않는다 (최상위 파일만).
