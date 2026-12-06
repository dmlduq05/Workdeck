#!/bin/bash
# Workdeck 자동 실행(LaunchAgent)과 Workdeck 앱을 해제한다. 프로그램 폴더와 데이터는 남긴다.
cd "$(dirname "$0")" || exit 1
bash ./install.sh --remove
echo
read -r -n 1 -p "아무 키나 누르면 이 창을 닫습니다… "
