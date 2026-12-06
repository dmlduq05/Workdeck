#!/bin/bash
# 더블클릭하면 터미널에서 Workdeck 설치를 시작한다 (준비물 설치 → 자동 실행 등록 → Workdeck 앱 열기).
# 처음 받은 파일은 macOS 가 "악성 코드가 없음을 확인할 수 없습니다" 로 막는다 (서명 없는 스크립트라 정상).
# 그때는 터미널에서  bash ~/Downloads/Workdeck*/install.sh  (README '설치' 참고).
# 한 번 설치하고 나면 이 파일은 더블클릭으로 바로 열린다.
cd "$(dirname "$0")" || exit 1
bash ./install.sh "$@"
echo
read -r -n 1 -p "아무 키나 누르면 이 창을 닫습니다… "
