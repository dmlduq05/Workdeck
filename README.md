# Workdeck

내 PC·맥의 **Claude Code 를 예쁜 앱 화면으로** 쓰고, 폰에서도 이어서 쓰는 개인 작업 허브예요.

- **Claude**: 대화, 세션 목록, 사용량, 작업 진행 상황, 이 세션이 고친 파일 보기
- **홈 · 일정 · 할 일 · 노트 · 뉴스 브리핑 · PC 상태 · 공유 폴더**
- **화면 꾸미기**: 테마 7종, 픽셀 아이콘, Ctrl+K 검색, 단축키
- **폰에서 쓰기**: Tailscale + QR 로 연결 (Face ID)

## 설치

### Windows 10/11

1. **[Workdeck-Setup.exe 받기](https://github.com/dmlduq05/Workdeck/releases/latest/download/Workdeck-Setup.exe)**
2. 더블클릭 → **설치하기**. 관리자 권한은 필요 없어요.
   - 파란 "Windows 의 PC 보호" 창이 뜨면 **추가 정보 → 실행** (유료 서명이 없는 개인 프로그램이라 나와요)
3. **Workdeck 열기**. Claude 설치와 로그인은 앱이 이어서 도와줘요.

제거는 **설정 → 앱 → 설치된 앱 → Workdeck** 에서 해요.

### macOS

1. **[Workdeck-mac.zip 받기](https://github.com/dmlduq05/Workdeck/releases/latest/download/Workdeck-mac.zip)** → 더블클릭해 풀면 **Workdeck** 앱이 나와요.
2. **Workdeck** 더블클릭 → **설치**. 터미널도 관리자 암호도 필요 없어요.
   - "Apple 이 확인할 수 없음" 으로 막히면 (처음 한 번만): **완료** → 시스템 설정 → 개인정보 보호 및 보안 → 맨 아래 **그래도 열기**
   - 또는 터미널에 한 줄: `curl -fsSL https://github.com/dmlduq05/Workdeck/releases/latest/download/install-mac.sh | bash`
3. 끝나면 Workdeck 이 열려요. Claude 설치와 로그인은 앱이 이어서 도와줘요.

제거는 **option 키를 누른 채 Workdeck 열기 → Workdeck 지우기** 에서 해요.

## 업데이트

새 버전이 나오면 앱을 열 때 알려 주고, **[지금 업데이트]** 한 번으로 끝나요. 내 데이터는 그대로 남아요.

## 필요한 것

Claude Pro·Max 구독 또는 Anthropic Console(API) 계정.

---

이 저장소에는 설치 파일(릴리스)과 안내만 있어요. Anthropic 의 공식 제품이 아닌 개인 프로젝트예요.
