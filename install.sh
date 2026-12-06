#!/bin/bash
# Workdeck 설치 + 자동 실행 등록 (macOS · LaunchAgent "com.workdeck.server").
# 터미널에 한 줄:  bash ~/Downloads/Workdeck*/install.sh   (또는 설치.command 더블클릭 — 처음엔 Gatekeeper 가 막을 수 있다)
# 처음 쓰는 맥도 이것 하나로 끝나게 준비물을 차례로 확인하고, 없으면 설치한다:
#   설치 위치(~/Workdeck)로 옮기기 → Node.js(Homebrew 또는 nodejs.org 공식 .pkg) → Claude Code(공식 설치 스크립트)
#   → Claude 로그인(새 터미널 창, 건너뛸 수 있음 — 앱 안에서도 할 수 있다) → Tailscale(App Store 안내, 로그인, HTTPS, serve)
#   → 패키지 설치 → LaunchAgent 등록 → ~/Applications/Workdeck.app 만들기 → 열기
#   bash install.sh                       전부
#   bash install.sh --remove              자동 실행·앱 해제 (파일·데이터는 남긴다)
#   bash install.sh --skip-claude-login   Claude 로그인 단계를 건너뛴다
#   bash install.sh --no-open             끝나고 Workdeck 을 열지 않는다
# macOS 기본 bash(3.2)로 돈다 (zsh 전용 문법을 쓰지 않는다).
set -u
cd "$(dirname "$0")" || exit 1
DIR="$(pwd -P)"
LABEL="com.workdeck.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
PORT="${WD_PORT:-8787}"
PAIR_URL="http://127.0.0.1:$PORT/pair-admin"
APP_DIR="$HOME/Applications"
APP="$APP_DIR/Workdeck.app"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
STEPS=6

REMOVE=0; SKIP_LOGIN=0; NO_OPEN=0
for a in "$@"; do
  case "$a" in
    --remove) REMOVE=1 ;;
    --skip-claude-login) SKIP_LOGIN=1 ;;
    --no-open) NO_OPEN=1 ;;
  esac
done

C_CYAN=$'\033[36m'; C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'; C_BOLD=$'\033[1m'; C_OFF=$'\033[0m'
step() { printf '\n%s[%s/%s] %s%s\n' "$C_CYAN" "$1" "$STEPS" "$2" "$C_OFF"; }
ok() { printf '  %s✓%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
warn() { printf '  %s!%s %s\n' "$C_YELLOW" "$C_OFF" "$*"; }
info() { printf '    %s\n' "$*"; }
fail() { printf '  %s✕%s %s\n' "$C_RED" "$C_OFF" "$*"; exit 1; }

if (( REMOVE )); then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
  rm -f "$PLIST"
  rm -rf "$APP"
  rm -f "$HOME/Desktop/Workdeck"
  ok "자동 실행과 Workdeck 앱을 해제했습니다."
  info "tailscale serve 도 끄려면: tailscale serve --https=443 off"
  info "프로그램과 데이터(등록한 기기·설정)를 모두 지우려면 이 폴더를 지우세요: $DIR"
  exit 0
fi

# ---------- 0. 준비: '내려받은 파일' 표시 지우기 · 설치 위치 ----------
# 인터넷·메신저·AirDrop 으로 받은 파일에는 macOS 가 격리(quarantine) 표시를 붙인다. 그래서 Apple 서명이 없는
# .command 를 더블클릭하면 "Mac 에 손상을 입힐 수 있는 악성 코드가 없음을 확인할 수 없습니다" 로 막힌다.
# 터미널에서 bash 로 직접 실행하면 이 검사를 거치지 않는다 → 지금 폴더 전체에서 표시를 지워
# 이후 설치.command 등은 더블클릭으로 바로 열리게 한다. (압축을 풀며 빠진 실행 권한도 다시 준다)
/usr/bin/xattr -dr com.apple.quarantine "$DIR" 2>/dev/null
chmod +x "$DIR"/*.command "$DIR"/*.sh 2>/dev/null

# 다운로드·데스크탑·문서·iCloud 폴더는 macOS 개인정보 보호(TCC) 때문에 백그라운드 서비스(LaunchAgent)가 읽지 못해
# 서버가 "Operation not permitted" 로 못 뜬다 → 홈 폴더의 ~/Workdeck 으로 옮겨서 거기서 다시 실행한다.
case "$DIR" in
  "$HOME/Downloads"/* | "$HOME/Desktop"/* | "$HOME/Documents"/* | "$HOME/Library/Mobile Documents"/*)
    NEW="$HOME/Workdeck"
    printf '\n%s설치 위치를 홈 폴더로 옮깁니다:%s %s\n' "$C_CYAN" "$C_OFF" "$NEW"
    info "(다운로드·데스크탑·문서 폴더에서는 macOS 보호 때문에 자동 실행이 안 됩니다)"
    if [[ -e "$NEW" ]]; then
      # 이미 설치돼 있으면 data(등록한 기기·설정)·share 는 그대로 두고 프로그램 파일만 새것으로 바꾼다
      rsync -a --exclude data --exclude share --exclude node_modules --exclude .git "$DIR/" "$NEW/" || fail "파일을 옮기지 못했습니다: $NEW"
    else
      /usr/bin/ditto "$DIR" "$NEW" || fail "파일을 옮기지 못했습니다: $NEW"
    fi
    /usr/bin/xattr -dr com.apple.quarantine "$NEW" 2>/dev/null
    chmod +x "$NEW"/*.command "$NEW"/*.sh 2>/dev/null
    info "옮겼습니다. 받은 폴더($DIR)는 설치가 끝난 뒤 지워도 됩니다."
    exec /bin/bash "$NEW/install.sh" "$@"
    ;;
esac

# ---------- 작은 도구 ----------

# node 가 22.18 이상인가 (src/*.ts 를 바로 실행)
node_ok() { [[ -n "${1:-}" ]] && "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; }

# JSON(표준 입력)에서 값 하나를 꺼낸다:  ... | json_get 'o.BackendState'
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const i=s.indexOf("{"),j=s.lastIndexOf("}");const o=JSON.parse(s.slice(i,j+1));const v=('"$1"');console.log(v===undefined||v===null?"":typeof v==="object"?JSON.stringify(v):String(v))}catch{console.log("")}})'; }

# 조건이 참이 될 때까지 5초마다 확인한다. S 키를 누르면 건너뛴다.
#   wait_until <분> <안내> <명령…>
wait_until() {
  local mins=$1 msg=$2; shift 2
  info "$msg (최대 ${mins}분, 건너뛰려면 S 키)"
  local end=$(( SECONDS + mins * 60 )) k
  while (( SECONDS < end )); do
    "$@" && return 0
    k=""
    if [[ -t 0 ]]; then read -r -s -n 1 -t 5 k 2>/dev/null; else sleep 5; fi
    if [[ "$k" == [sS] ]]; then info "건너뛰었습니다."; return 1; fi
  done
  "$@"
}

find_claude() {
  local c
  for c in "$(command -v claude 2>/dev/null)" "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
    [[ -n "$c" && -x "$c" ]] && { printf '%s\n' "$c"; return 0; }
  done
  return 1
}

# Claude 로그인 상태: API 키 → `claude auth status` (있는 버전만) → 로그인 정보 파일 → 키체인
claude_logged_in() {
  [[ -n "${ANTHROPIC_API_KEY:-}" ]] && return 0
  if [[ -n "${CLAUDE:-}" ]]; then
    local help v
    help="$("$CLAUDE" auth --help 2>&1)"
    if [[ "$help" == *login* && "$help" == *status* ]]; then
      v="$("$CLAUDE" auth status --json 2>/dev/null | json_get 'o.loggedIn')"
      [[ "$v" == true ]] && return 0
      [[ "$v" == false ]] && return 1
    fi
  fi
  [[ -s "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json" ]] && return 0
  security find-generic-password -s "Claude Code-credentials" >/dev/null 2>&1
}

find_ts() {
  local c
  for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale "$(command -v tailscale 2>/dev/null)"; do
    [[ -n "$c" && -x "$c" ]] && { printf '%s\n' "$c"; return 0; }
  done
  return 1
}
ts_state() { "$TS" status --json 2>/dev/null | json_get "o.$1"; }
ts_running() { [[ "$(ts_state BackendState)" == Running ]]; }
ts_https() { [[ "$(ts_state 'CertDomains&&o.CertDomains.length')" =~ ^[1-9] ]]; }
ts_installed() { TS="$(find_ts)"; [[ -n "$TS" ]]; }

printf '\n  %sWorkdeck 설치를 시작합니다.%s\n' "$C_CYAN" "$C_OFF"
echo "  필요한 프로그램이 없으면 자동으로 설치합니다. 창을 닫지 말고 기다려 주세요."
mkdir -p data
# 끝에 보여 줄 결과 (값이 없으면 "아직 안 됨")
S_NODE=""; S_CLAUDE=""; S_LOGIN=""; S_TS=""; S_HTTPS=""; S_AUTO=""; S_APP=""

# ---------- 1. Node.js ----------
step 1 "Node.js 확인…"
NODE="$(command -v node 2>/dev/null || true)"
if ! node_ok "$NODE"; then
  if [[ -n "$NODE" ]]; then warn "Node $("$NODE" -v) 는 너무 오래됐습니다 (22.18 이상 필요)."; else warn "Node.js 가 없습니다."; fi
  if command -v brew >/dev/null; then
    info "Homebrew 로 Node.js 를 설치합니다…"
    if brew list node >/dev/null 2>&1; then brew upgrade node; else brew install node; fi
  else
    # 최신 LTS 의 공식 설치 파일(.pkg)
    LTS="$(curl -fsSL https://nodejs.org/dist/index.json | grep -o '"version":"v[0-9.]*"[^}]*"lts":"[A-Za-z]*"' | head -1 | sed -E 's/^"version":"(v[0-9.]+)".*/\1/')"
    if [[ -z "$LTS" ]]; then
      open "https://nodejs.org/ko/download"
      fail "Node.js 정보를 받지 못했습니다. 방금 연 페이지에서 'LTS' macOS 설치 파일(.pkg)을 받아 설치한 뒤 다시 실행하세요."
    fi
    PKG="${TMPDIR:-/tmp}/node-$LTS.pkg"
    info "nodejs.org 에서 Node.js $LTS 공식 설치 파일을 내려받습니다…"
    curl -fL --progress-bar -o "$PKG" "https://nodejs.org/dist/$LTS/node-$LTS.pkg" || fail "내려받지 못했습니다. 인터넷 연결을 확인하세요."
    info "설치합니다. '암호' 를 물으면 이 맥에 로그인할 때 쓰는 암호를 입력하고 Enter 를 누르세요."
    info "(입력해도 화면에 아무것도 안 보이는 게 정상이에요)"
    sudo installer -pkg "$PKG" -target / || fail "Node.js 를 설치하지 못했습니다. $PKG 를 더블클릭해 직접 설치한 뒤 다시 실행하세요."
    rm -f "$PKG"
  fi
  hash -r
  NODE="$(command -v node 2>/dev/null || true)"
  node_ok "$NODE" || fail "Node.js 22.18 이상을 설치하지 못했습니다. https://nodejs.org/ko/download 에서 LTS 를 직접 설치한 뒤 다시 실행하세요."
fi
ok "Node $("$NODE" -v)"
S_NODE="$("$NODE" -v)"

# ---------- 2. Claude Code ----------
step 2 "Claude Code 확인…"
CLAUDE="$(find_claude)"
if [[ -z "$CLAUDE" ]]; then
  info "Claude Code 가 없어 공식 설치 프로그램으로 설치합니다 (1~3분)."
  curl -fsSL https://claude.ai/install.sh | bash
  hash -r
  CLAUDE="$(find_claude)"
fi
CLAUDE_VER=""
[[ -n "$CLAUDE" ]] && CLAUDE_VER="$("$CLAUDE" --version 2>/dev/null | head -1)"
if [[ -n "$CLAUDE_VER" ]]; then
  ok "Claude Code $CLAUDE_VER"
  S_CLAUDE="$CLAUDE_VER"
else
  CLAUDE=""
  warn "Claude Code 를 설치하지 못했습니다. 나중에 앱의 [더보기 → 시작 도우미] 에서 다시 설치할 수 있습니다."
fi

# ---------- 3. Claude 로그인 (건너뛰어도 된다 — 앱의 시작 도우미에서 할 수 있다) ----------
step 3 "Claude 로그인 확인…"
LOGGED_IN=0
if claude_logged_in; then
  LOGGED_IN=1
elif [[ -n "$CLAUDE" ]] && (( ! SKIP_LOGIN )); then
  info "새 터미널 창을 띄웁니다. 브라우저가 열리면 Claude 계정으로 로그인하세요. 다 되면 그 창을 닫으세요."
  info "지금 하기 어려우면 S 키로 건너뛰세요. 설치가 끝난 뒤 앱 안에서도 로그인할 수 있습니다."
  HELP="$("$CLAUDE" auth --help 2>&1)"
  if [[ "$HELP" == *login* && "$HELP" == *status* ]]; then RUN="auth login"; HINT="[Authorize] 를 누르면 끝납니다."
  else RUN=""; HINT="처음 화면에서 Enter 를 누르고, 로그인 방법은 Claude 계정(구독)을 고르세요."; fi
  mkdir -p data/launch
  LOGIN_CMD="$DIR/data/launch/claude-login.command"
  CLAUDE_Q="$(printf '%q' "$CLAUDE")"
  cat > "$LOGIN_CMD" <<EOF
#!/bin/zsh -l
printf "\\e]0;Claude 로그인\\a"
unset CLAUDECODE CLAUDE_PID CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SSE_PORT
echo
echo "  ================================================"
echo "    Claude 로그인"
echo
echo "    브라우저가 열리면 Claude 계정으로 로그인하세요."
echo "    $HINT"
echo "    다 되면 이 창을 닫으세요."
echo "  ================================================"
echo
$CLAUDE_Q $RUN
echo
echo "  로그인이 끝났으면 이 창을 닫아도 됩니다."
EOF
  chmod +x "$LOGIN_CMD"
  open -a Terminal "$LOGIN_CMD"
  wait_until 5 "로그인을 기다리는 중…" claude_logged_in && LOGGED_IN=1
fi
if (( LOGGED_IN )); then ok "Claude 로그인됨"; S_LOGIN="됨"
elif [[ -n "$CLAUDE" ]]; then warn "아직 로그인하지 않았습니다. 앱의 [더보기 → 시작 도우미 → 맥에서 로그인하기] 로 할 수 있습니다."
else warn "Claude Code 가 없어 로그인을 건너뜁니다."; fi

# ---------- 4. Tailscale ----------
step 4 "Tailscale 확인…"
TS="$(find_ts)"
if [[ -z "$TS" ]]; then
  warn "Tailscale 이 없습니다. Mac App Store 의 Tailscale 페이지를 엽니다."
  info "[받기] → [설치] 를 누르고(Apple ID 암호를 물을 수 있어요), 설치가 끝나면 여기로 돌아오세요."
  info "(이 맥에서만 쓸 거면 S 키로 건너뛰어도 됩니다 — 폰 연결은 나중에)"
  open "macappstore://apps.apple.com/app/tailscale/id1475387142" 2>/dev/null || open "https://tailscale.com/download/mac"
  wait_until 15 "설치를 기다리는 중…" ts_installed
fi
ORIGIN=""
HTTPS_ON=0
SERVE_OK=0
if [[ -n "$TS" ]]; then
  ok "Tailscale 설치됨"
  if ! ts_running; then
    info "Tailscale 에 로그인합니다. 메뉴 막대(화면 오른쪽 위)의 Tailscale 아이콘 → Log in 을 누르고,"
    info "브라우저에서 계정(구글·마이크로소프트·애플 등)으로 로그인하세요. 처음이면 VPN 구성 추가를 [허용] 하세요."
    info "폰에서도 나중에 꼭 같은 계정으로 로그인해야 합니다."
    open -a Tailscale 2>/dev/null
    wait_until 10 "Tailscale 로그인을 기다리는 중…" ts_running ||
      warn "Tailscale 에 로그인하지 않았습니다. 메뉴 막대의 Tailscale → Log in 후 설치를 다시 실행하세요."
  fi
  if ts_running; then
    DNS="$(ts_state 'Self.DNSName')"
    [[ -n "$DNS" ]] && ORIGIN="https://${DNS%.}"
  fi
fi
if [[ -n "$ORIGIN" ]]; then
  ok "Tailscale 연결됨 ($ORIGIN)"
  if ts_https; then HTTPS_ON=1; else
    warn "Tailscale 관리 페이지에서 두 가지를 켜야 합니다 (한 번만):"
    info "  1) MagicDNS  →  \"Enable MagicDNS\""
    info "  2) HTTPS Certificates  →  \"Enable HTTPS\""
    info "  관리 페이지: https://login.tailscale.com/admin/dns  (지금 브라우저로 엽니다)"
    open "https://login.tailscale.com/admin/dns"
    wait_until 5 "켜질 때까지 기다리는 중…" ts_https && HTTPS_ON=1
  fi
  (( HTTPS_ON )) && ok "MagicDNS·HTTPS 켜짐"
  [[ -f data/origin.txt ]] || printf '%s\n' "$ORIGIN" > data/origin.txt
  PINNED="$(head -1 data/origin.txt)"
  [[ "$PINNED" != "$ORIGIN" ]] && warn "고정된 접속 주소($PINNED)가 지금 Tailscale 주소와 다릅니다. 바꾸려면 data/origin.txt 와 data/credentials.json 을 지우고 다시 실행하세요."
  # tailnet 기기에게만 HTTPS 로 이 포트를 넘긴다. 처음에는 승인 링크가 나올 수 있어 2분까지만 기다린다.
  serve_ok() { "$TS" serve status 2>/dev/null | grep -q "127.0.0.1:$PORT"; }
  if ! serve_ok; then
    info "tailscale serve 를 켭니다 (tailnet 안에서만 https://… → 127.0.0.1:$PORT)."
    info "승인 링크가 나오면 브라우저로 열어 허용하세요."
    "$TS" serve --bg --https=443 "http://127.0.0.1:$PORT" &
    SP=$!
    for _ in $(seq 1 120); do kill -0 $SP 2>/dev/null || break; sleep 1; done
    kill $SP 2>/dev/null
  fi
  if serve_ok; then SERVE_OK=1; ok "tailscale serve 켜짐"
  elif (( ! HTTPS_ON )); then warn "HTTPS 가 꺼져 있어 serve 를 켜지 못했습니다. 관리 페이지에서 HTTPS 를 켠 뒤 설치를 다시 실행하세요."
  else warn "serve 를 켜지 못했습니다. 잠시 뒤 설치를 다시 실행하세요."; fi
  S_TS="$ORIGIN"
  (( SERVE_OK )) && S_HTTPS="켜짐"
fi

# ---------- 5. 앱 패키지 ----------
step 5 "앱 준비…"
# package-lock.json 이 바뀌었을 때만(처음 설치·업데이트) 다시 받는다
LOCK_HASH="$(shasum -a 256 package-lock.json | cut -d' ' -f1)"
STAMP="node_modules/.workdeck-lock"
if [[ ! -d node_modules/@anthropic-ai/claude-agent-sdk || "$(cat "$STAMP" 2>/dev/null)" != "$LOCK_HASH" ]]; then
  info "패키지를 설치합니다 (1~2분)…"
  npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund || fail "npm 패키지 설치 실패. 인터넷 연결을 확인하고 다시 실행하세요."
  printf '%s\n' "$LOCK_HASH" > "$STAMP"
fi
ok "패키지 설치됨"
if command -v ffmpeg >/dev/null; then ok "ffmpeg 있음"; else info "(선택) 폰에서 올린 영상을 Claude 가 보려면: brew install ffmpeg"; fi

# ---------- 6. LaunchAgent ----------
step 6 "자동 실행 등록…"
chmod +x start.sh
mkdir -p "$HOME/Library/LaunchAgents" data
# Homebrew 등이 이 폴더를 root 소유로 만들어 둔 맥이 있다 → 쓸 수 없으면 내 계정 소유로 고친다
if [[ ! -w "$HOME/Library/LaunchAgents" ]]; then
  warn "자동 실행 설정 폴더(~/Library/LaunchAgents)가 관리자(root) 소유라 쓸 수 없습니다."
  info "내 계정 소유로 고칩니다. 맥 로그인 암호를 물으면 입력하세요 (입력해도 화면에 안 보이는 게 정상)."
  sudo /usr/sbin/chown "$(id -un)" "$HOME/Library/LaunchAgents" && sudo /bin/chmod u+rwx "$HOME/Library/LaunchAgents"
  [[ -w "$HOME/Library/LaunchAgents" ]] || fail "고치지 못했습니다. 터미널에서 한 번: sudo chown \$USER ~/Library/LaunchAgents  후 다시 실행"
  ok "폴더 권한 고침"
fi
# 경로에 & < > 가 있으면 plist(XML)가 깨지므로 바꿔 쓴다
xml() { local s=$1; s=${s//&/"&amp;"}; s=${s//</"&lt;"}; s=${s//>/"&gt;"}; printf '%s' "$s"; }
XDIR=$(xml "$DIR")
# 예전 등록을 먼저 내린다. bootout 은 비동기라 바로 다시 올리면 "Bootstrap failed: 5: Input/output error" 가 난다
# → 완전히 내려갈 때까지 기다린다 (예전 설치 위치를 가리키던 것도 여기서 내려간다)
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
launchctl unload "$PLIST" 2>/dev/null
for _ in $(seq 1 20); do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 0.5; done
# 예전 설치에서 직접 띄운 서버가 아직 포트를 잡고 있으면 끈다 (이 앱이 응답할 때만)
if curl -fs "http://127.0.0.1:$PORT/api/version" >/dev/null 2>&1; then
  info "이전에 켜 둔 서버를 끕니다…"
  for pid in $(lsof -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null); do kill "$pid" 2>/dev/null; done
  sleep 1
fi
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$XDIR/start.sh</string><string>--service</string></array>
  <key>WorkingDirectory</key><string>$XDIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$XDIR/data/server.log</string>
  <key>StandardErrorPath</key><string>$XDIR/data/server.err.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>LANG</key><string>ko_KR.UTF-8</string><key>WD_PORT</key><string>$PORT</string></dict>
</dict>
</plist>
EOF
chmod 644 "$PLIST"
/usr/bin/plutil -lint "$PLIST" >/dev/null || fail "자동 실행 설정 파일 형식 오류: plutil -lint \"$PLIST\""
launchctl enable "$DOMAIN/$LABEL" 2>/dev/null  # 예전에 꺼 둔(disabled) 적이 있어도 다시 켠다
AUTO_OK=0
LERR=""
for try in 1 2 3; do
  if LERR=$(launchctl bootstrap "$DOMAIN" "$PLIST" 2>&1); then AUTO_OK=1; break; fi
  # "이미 올라가 있음" 이면 성공으로 본다
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && { AUTO_OK=1; break; }
  info "등록 재시도 ($try/3)… $LERR"
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
  sleep 2
done
if (( ! AUTO_OK )); then
  # 예전 방식(load -w)으로 한 번 더
  launchctl load -w "$PLIST" 2>/dev/null
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && AUTO_OK=1
fi
if (( AUTO_OK )); then
  ok "자동 실행 등록 ($PLIST)"
else
  warn "자동 실행 등록에 실패했습니다: ${LERR:-알 수 없는 오류}"
  info "이번에는 서버를 직접 켭니다. 맥을 다시 켠 뒤에는 같은 한 줄을 다시 실행해 주세요."
  info "원인을 보려면: launchctl print $DOMAIN/$LABEL  ·  tail -n 40 \"$DIR/data/server.err.log\""
  nohup /bin/bash "$DIR/start.sh" --service >>"$DIR/data/server.log" 2>>"$DIR/data/server.err.log" &
  disown
fi

for _ in $(seq 1 40); do
  curl -fs "http://127.0.0.1:$PORT/api/version" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -fs "http://127.0.0.1:$PORT/api/version" >/dev/null 2>&1; then
  warn "서버가 켜지지 않았습니다. 마지막 로그:"
  for f in data/server.err.log data/service.log; do
    [[ -s "$f" ]] && { printf '    --- %s\n' "$f"; tail -n 15 "$f" | sed 's/^/    /'; }
  done
  fail "위 내용을 캡처해 보내 주세요. (Operation not permitted 가 보이면 폴더를 ~/Workdeck 으로 옮기고 다시 실행)"
fi
ok "서버 켜짐"
(( AUTO_OK )) && S_AUTO="등록됨 (맥을 켜면 자동으로 켜짐)"

# 맥에서 쓰는 앱: "Workdeck.app" (~/Applications · Launchpad · Spotlight · 데스크탑 별칭)
# 누르면 앱 전체(Claude·일정·노트·뉴스·상태)가 로그인 없이 열린다.
#  - 이 맥만 아는 열쇠(data/local-key.txt, 서버가 처음 켜질 때 만듦)를 붙여 http://127.0.0.1 로 연다.
#  - Chrome 이 있으면 주소창 없는 앱 창(--app)으로, 없으면 기본 브라우저로 연다.
#  - 이 맥에서 직접 만든 앱이라 Gatekeeper 경고 없이 열린다.
mkdir -p "$APP_DIR"
LOCAL_KEY="$(cat data/local-key.txt 2>/dev/null)"
APP_URL="http://127.0.0.1:$PORT/local-login?k=$LOCAL_KEY"
rm -rf "$APP"
if [[ -n "$LOCAL_KEY" ]] && /usr/bin/osacompile -o "$APP" \
    -e "set u to \"$APP_URL\"" \
    -e 'set chromes to {"/Applications/Google Chrome.app", (POSIX path of (path to home folder)) & "Applications/Google Chrome.app"}' \
    -e 'repeat with c in chromes' \
    -e '  try' \
    -e '    do shell script "test -d " & quoted form of (c as text)' \
    -e '    do shell script "open -na " & quoted form of (c as text) & " --args --app=" & quoted form of u' \
    -e '    return' \
    -e '  end try' \
    -e 'end repeat' \
    -e 'open location u' 2>/dev/null; then
  # 아이콘을 앱 아이콘으로 바꾼다 (실패해도 기본 아이콘으로 동작)
  /usr/bin/sips -s format icns "$DIR/public/icon-512.png" --out "$APP/Contents/Resources/applet.icns" >/dev/null 2>&1
  /usr/bin/touch "$APP"
  # 데스크탑에도 바로가기 (Finder 에서는 화살표 달린 별칭으로 보인다)
  ln -sfn "$APP" "$HOME/Desktop/Workdeck" 2>/dev/null
  ok "맥 앱 만듦: ~/Applications · Launchpad · 데스크탑의 \"Workdeck\" (누르면 로그인 없이 앱 전체가 열림)"
  S_APP="Launchpad · 데스크탑의 Workdeck"
else
  warn "맥 앱을 만들지 못했습니다. 이 맥의 브라우저에서 $PAIR_URL 로 폰 연결은 할 수 있습니다"
fi

# ---------- 정리 ----------
LINE="  ============================================================"
summary() { if [[ -n "$2" ]]; then printf '    %s✓%s %s: %s\n' "$C_GREEN" "$C_OFF" "$1" "$2"; else printf '    %s!%s %s: 아직 안 됨\n' "$C_YELLOW" "$C_OFF" "$1"; MISSING=1; fi; }
MISSING=0
printf '\n%s%s\n    설치 결과\n%s%s\n' "$C_CYAN" "$LINE" "$LINE" "$C_OFF"
summary "Node.js" "$S_NODE"
summary "Claude Code" "$S_CLAUDE"
summary "Claude 로그인" "$S_LOGIN"
summary "Tailscale" "$S_TS"
summary "HTTPS 연결" "$S_HTTPS"
summary "자동 실행" "$S_AUTO"
summary "맥에서 쓰는 앱" "$S_APP"
echo
printf '    %s이 맥에서:%s Launchpad·데스크탑의 %sWorkdeck%s 앱 → 로그인 없이 앱 전체가 열립니다\n' "$C_GREEN" "$C_OFF" "$C_BOLD" "$C_OFF"
printf '    %s폰 연결:%s Workdeck 의 [더보기 → 폰 연결 (QR)] 을 열고 순서대로 따라 하세요.\n' "$C_CYAN" "$C_OFF"
echo "     1. 폰에 Tailscale 앱 설치 (App Store / Play 스토어) → 이 맥과 같은 계정으로 로그인"
echo "     2. 폰 카메라로 맥 화면의 QR 을 찍고, 뜨는 알림 누르기 (Safari 로 열림)"
echo "     3. 맥 화면에서 [허용] → 폰에서 [패스키 만들기] (Face ID)"
echo "     4. Safari 공유 버튼 → [홈 화면에 추가] → 앱의 시작 도우미에서 알림 켜기"
echo "    폰에서 열릴 주소: $(head -1 data/origin.txt 2>/dev/null || echo "http://localhost:$PORT")"
printf '%s%s%s\n' "$C_CYAN" "$LINE" "$C_OFF"
(( MISSING )) && printf '    %s! 표시는 앱의 [더보기 → 시작 도우미] 에서 하거나, 설치를 다시 실행하면 됩니다.%s\n' "$C_YELLOW" "$C_OFF"
echo "    설치 위치: $DIR"
echo "    로그: $DIR/data/server.log"
echo
echo "    (선택) 이 맥의 다른 Claude Code 에서도 공유 도구를 쓰려면:"
echo "      claude mcp add --scope user workdeck-share -- node \"$DIR/src/mcp-share.ts\""
echo
if (( ! NO_OPEN )); then
  if [[ -d "$APP" ]]; then open "$APP"; else open "$PAIR_URL"; fi
fi
