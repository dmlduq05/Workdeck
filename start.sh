#!/bin/bash
# Workdeck 실행 스크립트 (macOS)
# Tailscale 이 연결돼 있으면 tailnet 안에서만 HTTPS 로 열고(tailscale serve), 없으면 이 맥의 localhost 로만 연다.
#   bash start.sh             터미널에서 직접 실행 (Ctrl+C 로 종료)
#   bash start.sh --service   LaunchAgent(install.sh)가 실행. 서버가 끝나면 launchd 가 다시 띄운다.
# macOS 기본 bash(3.2)로 돈다.
set -u
cd "$(dirname "$0")" || exit 1
DIR="$(pwd -P)"
mkdir -p data
SERVICE=0
[[ "${1:-}" == "--service" ]] && SERVICE=1

# LaunchAgent 는 PATH 가 짧다 (/usr/bin:/bin…). Homebrew·Claude 설치 위치를 앞에 넣는다.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT="${WD_PORT:-8787}"

log() {
  local line="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
  # stdout 은 $(resolve_origin) 의 결과로 쓰이므로 화면 기록은 stderr 로 낸다
  if (( SERVICE )); then printf '%s\n' "$line" >> data/service.log; else printf '%s\n' "$line" >&2; fi
}

# tailscale 명령 찾기: 맥 앱(App Store·공식) 안의 CLI → Homebrew → PATH
TS=""
for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do
  [[ -x "$c" ]] && { TS="$c"; break; }
done
[[ -z "$TS" ]] && TS="$(command -v tailscale || true)"

NODE="$(command -v node || true)"
if [[ -z "$NODE" ]]; then
  log 'node 를 찾지 못했습니다. 설치를 다시 실행하거나 brew install node 로 설치하세요.'
  sleep 30
  exit 1
fi

# Tailscale 이 연결돼 있으면 https://<맥>.<tailnet>.ts.net, 아니면 빈 값 (기다리지 않는다)
tailnet_origin() {
  [[ -z "$TS" ]] && return
  "$TS" status --json 2>/dev/null | "$NODE" -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try { const j = JSON.parse(s); if (j.BackendState === "Running" && j.Self?.DNSName) console.log("https://" + j.Self.DNSName.replace(/\.$/, "")); } catch {}
    });'
}

# tailnet 기기에게만 HTTPS(자동 인증서)로 PORT 를 프록시한다. funnel(공개 인터넷)은 쓰지 않는다.
# serve 설정은 재부팅해도 남으므로 빠져 있을 때만 다시 건다. 승인 대기로 멈출 수 있어 시간 제한을 둔다.
ensure_serve() {
  [[ -z "$TS" ]] && return 1
  "$TS" serve status 2>/dev/null | grep -q "127.0.0.1:$PORT" && return 0
  "$TS" serve --bg --https=443 "http://127.0.0.1:$PORT" &
  local pid=$!
  for _ in $(seq 1 60); do
    if ! kill -0 $pid 2>/dev/null; then
      wait $pid
      return $?
    fi
    sleep 1
  done
  kill $pid 2>/dev/null
  log 'tailscale serve 를 켜지 못했습니다. 위에 나온 승인 링크를 열거나, 관리 콘솔에서 HTTPS 를 켜세요.'
  return 1
}

# 접속 주소는 data/origin.txt 에 고정한다. 홈 화면 앱과 패스키가 이 주소에 묶이므로 다시 켜도 바꾸지 않는다.
# 처음 실행할 때만 Tailscale 에서 주소를 받아 저장한다. 바꾸려면 이 파일을 지우고 다시 실행한다.
ORIGIN_FILE="data/origin.txt"
resolve_origin() {
  if [[ -n "${WD_ORIGIN:-}" ]]; then printf '%s\n' "$WD_ORIGIN"; return; fi
  if [[ -f "$ORIGIN_FILE" ]]; then
    local o
    o="$(tr -d '[:space:]' < "$ORIGIN_FILE")"
    [[ "$o" == https://* ]] && { printf '%s\n' "$o"; return; }
  fi
  if [[ -z "$TS" ]]; then printf '%s\n' "http://localhost:$PORT"; return; fi
  local o="" tries=1
  (( SERVICE )) && tries=40
  for i in $(seq 1 $tries); do
    o="$(tailnet_origin)"
    [[ -n "$o" ]] && break
    (( i == 1 && SERVICE )) && log 'Tailscale 연결을 기다려 접속 주소를 정합니다 (메뉴 막대의 Tailscale 에 로그인하세요)'
    (( tries > 1 )) && sleep 3
  done
  if [[ -z "$o" ]]; then printf '%s\n' "http://localhost:$PORT"; return; fi
  printf '%s\n' "$o" > "$ORIGIN_FILE"
  log "접속 주소를 고정했습니다: $o"
  printf '%s\n' "$o"
}

WD_ORIGIN="$(resolve_origin)"
export WD_ORIGIN
export WD_PORT="$PORT"

if (( ! SERVICE )); then
  [[ -n "$(tailnet_origin)" ]] && ensure_serve
  echo "폰에서 접속: $WD_ORIGIN"
  echo "기기 연결 (이 맥에서만): http://127.0.0.1:$PORT/pair-admin"
  exec "$NODE" src/server.ts
fi

# ---------- 서비스 모드 ----------
# Tailscale 이 늦게 연결돼도(로그인 직후 등) 연결되는 대로 serve 를 확인한다.
# 아직 https 주소가 없던 상태에서 처음 연결되면 주소를 고정하고 서버를 다시 띄운다 (launchd 가 KeepAlive 로 다시 켠다).
log "서비스 시작 ($WD_ORIGIN)"
# 자동 업데이트(src/update.ts)가 이걸 보고 launchctl kickstart -k 로 새 버전을 띄운다
export WD_SERVICE=launchd
SERVER_PID=$$
(
  for _ in $(seq 1 200); do
    now="$(tailnet_origin)"
    if [[ -n "$now" ]]; then
      ensure_serve && log "tailscale serve 확인 (443 → $PORT)"
      if [[ "$now" != "$WD_ORIGIN" ]]; then
        if [[ "$WD_ORIGIN" != https://* ]]; then
          printf '%s\n' "$now" > "$ORIGIN_FILE"
          log "접속 주소를 고정했습니다: $now · 서버를 다시 띄웁니다"
          kill "$SERVER_PID" 2>/dev/null
        else
          log "주의: Tailscale 주소($now)가 고정 주소($WD_ORIGIN)와 다릅니다. 고정 주소를 그대로 씁니다"
        fi
      fi
      break
    fi
    sleep 3
  done
) &
exec "$NODE" src/server.ts
