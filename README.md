# Workdeck

내 컴퓨터(Windows·Mac)에 있는 **Claude** 를 폰과 컴퓨터 어디서나 쓰는 앱이에요.
일정·할 일·노트, 매일 아침 맞춤 뉴스, 컴퓨터 상태까지 한곳에서 볼 수 있어요.

- **Claude** — 폰으로 말하면 컴퓨터의 Claude Code 가 일해요. 작업 중에도 이어서 보내기(대기열), 질문 카드, 진행 상황, 사용량, 이번 세션에서 바뀐 파일까지.
- **홈** — 오늘 일정·할 일·Claude 작업·컴퓨터 상태·뉴스를 한 화면에. 시간대마다 바뀌는 장면과 픽셀 Claude.
- **일정 · 할 일 · 노트** — 폰과 컴퓨터에서 똑같이 보여요. 일정 알림도 폰으로.
- **맞춤 뉴스** — 관심 주제(키워드)나 RSS 를 골라 두면 Claude 가 매일 정한 시각에 짧게 정리해 드려요.
- **공유 폴더** — Claude 가 만든 그림·영상·문서를 폰에서 바로 보고, 폰에서 올린 파일을 Claude 가 읽어요. 카톡처럼 사진 묶음 보기.
- **상태** — CPU·메모리·디스크·배터리, 잠자기 막기, 화면 끄기·재시작 같은 전원 버튼.
- **화면 꾸미기** — 테마 7가지, 강조 색, 배경 그림, 글자 크기, 픽셀/선 아이콘, 넓은 화면 사이드바, Ctrl+K 검색, 단축키, 알림 소리.
- **알림** — Claude 가 일을 마치거나 질문하면 폰으로 알림 (아이폰은 홈 화면에 추가한 앱에서).

> 폰과 컴퓨터는 **Tailscale**(무료 개인 네트워크)로 안전하게 이어져요. 서버는 내 컴퓨터 안에서만 돌고, 인터넷에 공개되지 않아요.
> 내 기기만 들어올 수 있도록 **패스키(Face ID·지문)** 로 로그인해요.

## 스크린샷

<!-- 아래 자리에 스크린샷을 넣어 주세요 (docs/images/ 등) -->
- 홈 (폰 · 라이트)
- Claude 대화 (폰 · 다크)
- 넓은 화면 (Claude 목록 + 대화)
- 상태
- 맞춤 뉴스
- 기기 연결 (QR) 화면

## 준비물

- **Windows 10/11** 또는 **macOS** 컴퓨터 (켜 둘 컴퓨터)
- **Claude 계정** (Pro·Max 구독 또는 API 키) — Claude Code 로 로그인해요
- 폰에서도 쓰려면 **Tailscale 계정** (무료, 구글·마이크로소프트·애플 계정으로 가입)

Node.js · Claude Code · Tailscale 이 없으면 설치 프로그램이 알아서 설치해요.

## 설치 — Windows

1. 이 저장소의 **Releases** 에서 최신 `Workdeck-…zip` 을 받아 압축을 풀어요. (또는 초록색 **Code → Download ZIP**)
2. 풀린 폴더의 **`설치.bat`** 을 더블클릭해요.
   - "Windows 의 PC 보호" 파란 창이 뜨면 **추가 정보 → 실행**.
   - "이 앱이 디바이스를 변경하도록 허용할까요?" 창이 뜨면 **예**.
3. 창에 `[1/6] Node.js 확인…` 처럼 진행 상황이 나와요. 5~15분 정도 걸려요.
   - **Claude 로그인** 창이 뜨면 브라우저에서 로그인하세요. 지금 하기 어려우면 **S** 키로 건너뛰고 나중에 앱 안에서 해도 돼요.
   - **Tailscale** 로그인 화면이 뜨면 로그인하고, 안내대로 관리 페이지에서 **MagicDNS** 와 **HTTPS** 를 켜요 (처음 한 번).
4. 끝나면 **Workdeck** 창이 열려요. 바탕 화면·시작 메뉴의 **Workdeck** 아이콘으로 언제든 열 수 있어요 (이 PC 에서는 로그인 없이).

프로그램은 `%LOCALAPPDATA%\Programs\Workdeck` 에 설치되고, Windows 에 로그인하면 자동으로 켜져요 (작업 스케줄러 `Workdeck`). 받은 폴더는 설치 뒤 지워도 돼요.

## 설치 — Mac

Apple 유료 서명이 없는 스크립트라, **처음 한 번은 터미널에서** 시작해요.

1. 받은 zip 을 더블클릭해 **다운로드** 폴더에 풀어요 → `Workdeck` (또는 `Workdeck-버전`) 폴더가 생겨요.
2. **⌘ + 스페이스** → "터미널" → Enter.
3. 아래 한 줄을 붙여 넣고 Enter:

   ```bash
   bash ~/Downloads/Workdeck*/install.sh
   ```
   (폴더 이름이 `Workdeck-1.0.0` 처럼 버전이 붙어 있어도 이 한 줄 그대로 돼요)

   - "터미널이 다운로드 폴더에 접근하려고 합니다" → **허용**
   - 맥 로그인 암호를 물으면 입력 (글자가 안 보이는 게 정상이에요)
   - Claude 로그인 · Tailscale 로그인 창이 뜨면 안내대로 (Claude 로그인은 **S** 키로 건너뛰어도 돼요)
4. 끝나면 **Workdeck** 앱이 열려요. Launchpad · 응용 프로그램(`~/Applications`) · 데스크탑에 생겨요 (이 맥에서는 로그인 없이).

> **"no such file or directory"** 가 나오면 다른 곳에 푼 거예요. 터미널에 `bash ` (한 칸 띄우고) 를 입력한 뒤 Finder 에서 `install.sh` 를 터미널 창으로 끌어다 놓고 Enter.

### 왜 `설치.command` 를 더블클릭하면 안 되나요? (Gatekeeper)

"Apple은 '설치.command'에 Mac에 손상을 입히거나 개인정보를 침해할 수 있는 악성 코드가 없음을 확인할 수 없습니다" 라며 막혀요.
인터넷·메신저·AirDrop 으로 받은 파일 중 **Apple 서명이 없는 스크립트**는 macOS 가 기본으로 막아서 그래요. 파일이 망가진 게 아니에요.
터미널에서 직접 실행하면 이 검사를 거치지 않아요. 설치가 한 번 시작되면 이 표시(격리 표시)를 지워 두기 때문에, 그 뒤로는 `설치.command` 를 더블클릭해도 열려요.

(꼭 더블클릭으로 하고 싶다면: 경고창 **완료** →  메뉴 → 시스템 설정 → 개인정보 보호 및 보안 → 맨 아래 "차단되었습니다" 옆 **그래도 열기**)

설치 프로그램은 macOS 보호 때문에 다운로드·데스크탑·문서 폴더에서는 자동 실행이 안 돼서 **`~/Workdeck`** 으로 옮겨 설치하고, 맥을 켜면 자동으로 켜지게 등록해요 (LaunchAgent `com.workdeck.server`).

## 폰 연결

1. 폰에 **Tailscale** 앱을 설치하고 **컴퓨터와 같은 계정**으로 로그인 → 가운데 스위치를 켜 **Connected** 로.
2. 컴퓨터의 Workdeck 에서 **더보기 → 폰 연결 (QR)** 을 열어요.
3. 폰 **카메라**로 QR 을 찍고 뜨는 알림을 누르면 Safari 로 열려요.
4. 컴퓨터 화면에 "이 기기를 허용할까요?" → **허용**. 폰에서 **패스키 만들기** (Face ID).
5. Safari **공유 버튼 → 홈 화면에 추가**. 홈 화면 아이콘으로 열고 준비 도우미 마지막 단계(또는 **시작 도우미**)에서 알림을 켜요.

다른 기기(아이패드·다른 폰)도 같은 방법으로 추가해요. 잃어버린 기기는 **더보기 → 등록된 기기**에서 지우면 바로 막혀요.

## 처음 쓸 때 (준비 도우미)

앱을 처음 열면 짧은 소개 뒤 **준비 도우미** 팝업이 떠요. 터미널을 열 필요 없이 앱 안에서 한 단계씩 끝내요.

1. **Claude Code 설치** — 없으면 **설치하기**를 눌러요. 컴퓨터에서 공식 설치 프로그램이 돌고 진행 상황이 보여요 (1~3분). 안 되면 까닭과 **다시 시도**, **직접 설치하는 법**(한 줄 복사)이 나와요.
2. **로그인** — **구독(Claude Pro·Max)** 또는 **API 키(Console)** 를 고르고 **로그인 시작**.
   - 컴퓨터 앞이면: 컴퓨터 브라우저에 로그인 페이지가 열려요. 로그인하고 **승인**을 누르면 저절로 끝나요.
   - 폰이면: **로그인 페이지 열기** → 로그인·승인 → 페이지에 나온 **코드를 붙여 넣기**. 끝나면 누구로 로그인됐는지(이메일·요금제) 보여 줘요.
   - 안 되면 **다른 방법: 컴퓨터 화면에서 로그인**(컴퓨터에 로그인 창을 띄움)도 있어요.
3. **폰에서도 쓰기 (선택)** — Tailscale 이 무엇인지 짧게 알려 주고 **폰 연결 (QR)**·연결 방법으로 이어 줘요. 건너뛰어도 돼요.
4. **완료** — **새 세션 시작하기**.

Claude 를 쓸 수 없게 되면(설치가 빠지거나 로그인이 풀리면) 앱을 열 때 도우미가 다시 떠요. **나중에**를 누르면 그 기기에서는 하루 동안 띄우지 않아요.
언제든 **더보기 → 시작 도우미 → Claude 준비 도우미 열기**, Claude 목록의 안내 띠, 대화의 **로그인하기** 버튼으로 다시 열 수 있어요.
설치 프로그램 끝에 터미널에서 로그인하는 방법도 그대로 쓸 수 있어요.

## 업데이트

새 버전이 나오면 앱을 열 때 픽셀 Claude 가 알려 줘요. **[지금 업데이트]** 를 누르면 받아서 바꿔 끼우고, 잠깐 꺼졌다 켜진 뒤 화면이 저절로 새로 고쳐져요.
등록한 기기·설정·일정·공유 폴더(`data/`·`share/`)는 그대로예요.

- **[나중에]** 를 누르면 그 기기에서는 하루 동안 다시 묻지 않아요. **더보기 → 정보** 에서 언제든 **[지금 확인]** 할 수 있어요.
- Claude 가 일하는 중이면 끝난 뒤에 업데이트할 수 있어요 (대답이 끊기지 않게).
- 새 버전이 제대로 켜지지 않으면 90초 안에 이전 버전으로 저절로 되돌리고, 다음에 열 때 이유를 알려 줘요.
- 업데이트는 GitHub 의 [릴리스](https://github.com/dmlduq05/Workdeck/releases)에서만 받아요 (파일 크기와 지문(sha256)을 확인). 직접 받으려면 릴리스의 `Workdeck-vX.Y.Z.zip` 을 풀고 설치 프로그램을 다시 실행해도 돼요.
- git 으로 받은 개발용 폴더에서는 자동 업데이트를 하지 않아요 (`git pull`).

## 문제 해결

| 증상 | 해결 |
|---|---|
| 폰에서 "컴퓨터에 연결하는 중" 에서 멈춤 | ① 폰의 Tailscale 이 켜져 있는지 ② 컴퓨터가 켜져 있고 잠들지 않았는지 ③ 컴퓨터의 Tailscale 이 연결돼 있는지 ④ (Windows) 로그인돼 있는지. **상태 → 잠자기 막기** 를 켜 두면 좋아요 |
| QR 을 찍어도 안 열림 | 폰과 컴퓨터가 **같은 Tailscale 계정**인지, 기기 연결 화면 ① 이 모두 ✓ 인지. QR 은 10분·한 기기만 — **새 QR 만들기** |
| 인증서 오류 · https 주소가 안 열림 | Tailscale 관리 페이지(DNS)에서 **MagicDNS** 와 **HTTPS Certificates** 를 켜고 설치 프로그램을 다시 실행 |
| Claude 가 "로그인이 필요해요" | 대화의 **로그인하기** 버튼 또는 **더보기 → 시작 도우미 → Claude 준비 도우미 열기**. 폰에서 코드가 "맞지 않아요" 면 **다시 하기**로 새 코드를 받아요 (코드는 한 번만 써요) |
| 알림이 안 와요 | 아이폰은 iOS 16.4 이상, **홈 화면에 추가한 앱**에서만. 설정 → 알림 → Workdeck |
| 맥에서 "node 가 … 폴더에 접근하려고 합니다" | 맥 앞에서 **허용**. 자리를 비울 때 멈추지 않게 하려면 시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한에 node 추가 |
| 접속 주소가 바뀜 (컴퓨터 이름·tailnet 변경) | `data/origin.txt` 와 `data/credentials.json` 을 지우고 설치 프로그램을 다시 실행한 뒤 폰을 다시 연결 |
| 업데이트가 안 돼요 | 더보기 → 정보의 업데이트 줄을 확인하고, 설치 폴더의 `data/update/helper.log` 를 봐 주세요. 릴리스 zip 을 받아 설치 프로그램을 다시 실행해도 돼요 |
| 그래도 안 되면 | 설치 폴더의 `data/server.log` · `data/server.err.log` · `data/service.log` 를 확인해 주세요 |

설치 프로그램은 여러 번 실행해도 안전해요. 등록한 기기·설정·일정은 그대로 두고 빠진 것만 채워요.

## 제거

- **Windows**: 설치 폴더(`%LOCALAPPDATA%\Programs\Workdeck`)의 **`제거.bat`** → 자동 실행·바로 가기를 지우고 서버를 꺼요. 데이터까지 지우려면 그 폴더를 지우세요.
- **Mac**: `~/Workdeck` 의 **`제거.command`** (또는 `bash ~/Workdeck/install.sh --remove`) → 자동 실행과 Workdeck 앱을 지워요. 데이터까지 지우려면 `~/Workdeck` 폴더를 지우세요.
- Tailscale 의 HTTPS 연결도 끄려면: `tailscale serve --https=443 off`

## 개발

```bash
npm install
npm run check          # 타입 검사 (tsc --noEmit)
WD_PORT=8820 WD_ORIGIN=http://localhost:8820 WD_DATA_DIR=/tmp/wd-data node src/server.ts
```

Node 22.18 이상이 `src/*.ts` 를 바로 실행해요 (빌드 없음). 구조는 [docs/architecture.md](docs/architecture.md), API 는 [docs/api.md](docs/api.md).
릴리스는 `node tools/release.mjs 1.1.0` 하나로 내요 — [docs/update.md](docs/update.md).

## 사용한 것

- [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) · [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk) · [SimpleWebAuthn](https://simplewebauthn.dev/) · [Express](https://expressjs.com/) · [web-push](https://github.com/web-push-libs/web-push) · [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)
- 글꼴 [Pretendard](https://github.com/orioncactus/pretendard) (SIL Open Font License 1.1)
- 연결 [Tailscale](https://tailscale.com/)

Workdeck 은 Anthropic 의 공식 제품이 아니에요.
