# Workdeck 실행 스크립트 (Windows)
# Tailscale 이 연결돼 있으면 tailnet 안에서만 HTTPS 로 열고(tailscale serve), 없으면 이 PC 의 localhost 로만 연다.
#   start.ps1                콘솔에서 직접 실행 (Ctrl+C 로 종료)
#   start.ps1 -Service       로그온 시 작업 스케줄러("Workdeck")가 실행. 창 없이 돌고, 서버가 죽으면 다시 띄운다.
#   -Port 8787               로컬 포트 (기본: 환경 변수 WD_PORT, 없으면 8787)
param([switch]$Service, [int]$Port = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8  # 로그 파일에 node 의 한글 출력이 깨지지 않게
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force (Join-Path $PSScriptRoot 'data') | Out-Null
if (-not $Port) { $Port = if ($env:WD_PORT) { [int]$env:WD_PORT } else { 8787 } }
$env:WD_PORT = "$Port"

$serviceLog = Join-Path $PSScriptRoot 'data\service.log'  # server*.log 는 다시 띄울 때마다 새로 쓰므로 기록은 따로 남긴다
function Log($msg) {
  $line = "[$(Get-Date -Format s)] $msg"
  if ($Service) { Add-Content -Path $serviceLog -Encoding UTF8 -Value $line } else { Write-Host $line }
}

# 작업 스케줄러로 뜨면 PATH 가 설치 전 값일 수 있어 기본 설치 위치도 본다.
function Find-Exe($name, [string[]]$candidates) {
  $c = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  foreach ($p in $candidates) { if ($p -and (Test-Path $p)) { return $p } }
  return $null
}
$tailscale = Find-Exe 'tailscale.exe' @("$env:ProgramFiles\Tailscale\tailscale.exe", 'C:\Program Files\Tailscale\tailscale.exe')
$node = Find-Exe 'node.exe' @("$env:ProgramFiles\nodejs\node.exe", 'C:\Program Files\nodejs\node.exe')
# Claude Code(claude.exe)는 사용자 폴더의 .local\bin 에 깔린다. 새 세션 창을 띄울 때 찾을 수 있게 PATH 에 넣어 둔다.
$claudeBin = Join-Path $env:USERPROFILE '.local\bin'
if ((Test-Path $claudeBin) -and ($env:PATH -notlike "*$claudeBin*")) { $env:PATH = "$claudeBin;$env:PATH" }

if (-not $node) {
  Log 'node 를 찾지 못했습니다. 설치.bat 을 다시 실행하거나 winget install OpenJS.NodeJS.LTS 로 설치하세요.'
  if ($Service) { Start-Sleep -Seconds 30 }
  exit 1
}

# Tailscale 이 연결돼 있으면 https://<pc>.<tailnet>.ts.net 주소, 아니면 $null (기다리지 않는다)
function Get-TailnetOrigin {
  if (-not $tailscale) { return $null }
  try {
    $s = (& $tailscale status --json 2>$null) -join "`n" | ConvertFrom-Json
    if ($s -and $s.BackendState -eq 'Running' -and $s.Self.DNSName) { return 'https://' + $s.Self.DNSName.TrimEnd('.') }
  } catch {}
  return $null
}

# tailnet 기기에게만 HTTPS(자동 인증서)로 이 포트를 프록시한다. funnel(공개 인터넷)은 쓰지 않는다.
# serve 설정은 재부팅해도 남으므로 빠져 있을 때만 다시 건다. 승인 대기로 멈출 수 있어 시간 제한을 둔다.
function Ensure-Serve {
  if (-not $tailscale) { return $false }
  try {
    $st = (& $tailscale serve status 2>$null) -join "`n"
    if ($st -match "127\.0\.0\.1:$Port\b") { return $true }
    $serve = Start-Process $tailscale -ArgumentList 'serve', '--bg', '--https=443', "http://127.0.0.1:$Port" -NoNewWindow -PassThru
    if (-not $serve.WaitForExit(60000)) {
      $serve.Kill()
      Log 'tailscale serve 를 켜지 못했습니다. 위에 나온 승인 링크를 열거나, 관리 콘솔(DNS)에서 HTTPS 를 켜세요.'
      return $false
    }
    return $true
  } catch { return $false }
}

# 접속 주소는 data\origin.txt 에 고정한다. 홈 화면 앱과 패스키가 이 주소에 묶이므로 다시 켜도 바꾸지 않는다.
# 처음 실행할 때만 Tailscale 에서 주소를 받아 저장한다. 바꾸려면 이 파일을 지우고 다시 실행한다.
$originFile = Join-Path $PSScriptRoot 'data\origin.txt'
function Resolve-Origin {
  if ($env:WD_ORIGIN) { return $env:WD_ORIGIN }
  if (Test-Path $originFile) {
    $o = (Get-Content $originFile -Raw).Trim()
    if ($o -like 'https://*') { return $o }
  }
  if (-not $tailscale) { return "http://localhost:$Port" }
  $o = $null
  # 서비스 모드는 로그온 직후 Tailscale 이 늦게 붙을 수 있어 조금 기다린다 (직접 실행은 바로)
  $tries = if ($Service) { 40 } else { 1 }
  for ($i = 0; $i -lt $tries; $i++) {
    $o = Get-TailnetOrigin
    if ($o) { break }
    if ($i -eq 0 -and $Service) { Log 'Tailscale 연결을 기다려 접속 주소를 정합니다' }
    if ($tries -gt 1) { Start-Sleep -Seconds 3 }
  }
  if (-not $o) { return "http://localhost:$Port" }
  Set-Content -Path $originFile -Value $o -Encoding ASCII
  Log "접속 주소를 고정했습니다: $o"
  return $o
}

if (-not $Service) {
  $env:WD_ORIGIN = Resolve-Origin
  if (Get-TailnetOrigin) { Ensure-Serve | Out-Null }
  Write-Host "폰에서 접속: $env:WD_ORIGIN"
  Write-Host "기기 연결 (이 PC 에서만): http://127.0.0.1:$Port/pair-admin"
  & $node src/server.ts
  exit $LASTEXITCODE
}

# ---------- 서비스 모드 ----------
# 서버가 어떤 이유로든 끝나면 5초 뒤 다시 띄운다.
# 작업을 중지해도 바깥 conhost 만 끝나고 이 감시 루프와 node 는 남는다. 다시 시작할 때 이전 것들을 먼저 끈다.
$me = $PSCommandPath
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($me) -and $_.CommandLine -like '*-Service*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
foreach ($c in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
  if ($c -and (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName -eq 'node') {
    Stop-Process -Id $c.OwningProcess -Force
    Start-Sleep -Seconds 1
  }
}

Log "로그온 감지 · 서비스 시작 (포트 $Port)"
$env:WD_ORIGIN = Resolve-Origin
# 자동 업데이트(src/update.ts)가 이걸 보고 작업 스케줄러 "Workdeck" 을 다시 시작해 새 버전을 띄운다
$env:WD_SERVICE = 'task'
$tailnetReady = $false
$serveReady = $false
$log = Join-Path $PSScriptRoot 'data\server.log'
$errLog = Join-Path $PSScriptRoot 'data\server.err.log'

while ($true) {
  # 접속 주소가 아직 정해지지 않았으면(처음 설치 뒤 Tailscale 로그인 전) 다시 볼 때마다 확인한다
  if ($env:WD_ORIGIN -notlike 'https://*') { $env:WD_ORIGIN = Resolve-Origin }
  Log "서버 시작 ($env:WD_ORIGIN)"
  $p = Start-Process $node -ArgumentList 'src/server.ts' -WorkingDirectory $PSScriptRoot -NoNewWindow -PassThru `
    -RedirectStandardOutput $log -RedirectStandardError $errLog
  $null = $p.Handle  # 핸들을 잡아 두어야 종료 후 ExitCode 를 읽을 수 있다
  # 서버가 도는 동안 Tailscale 이 연결되기를 지켜보다가 serve(443 → 포트)를 확인한다.
  while (-not $p.WaitForExit(5000)) {
    if ($tailnetReady -and $serveReady) { continue }
    $now = Get-TailnetOrigin
    if (-not $now) { continue }
    if (-not $tailnetReady) { Log "Tailscale 연결됨 ($now)" }
    $tailnetReady = $true
    if (-not $serveReady) { $serveReady = Ensure-Serve; if ($serveReady) { Log "tailscale serve 확인 (443 → $Port)" } }
    if ($now -ne $env:WD_ORIGIN) {
      if ($env:WD_ORIGIN -notlike 'https://*') {
        # 처음으로 https 주소가 생겼다 → 고정하고 서버를 그 주소로 다시 띄운다 (패스키·알림은 https 에서만)
        Set-Content -Path $originFile -Value $now -Encoding ASCII
        Log "접속 주소를 고정했습니다: $now · 서버를 다시 띄웁니다"
        $env:WD_ORIGIN = $now
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        break
      }
      Log "주의: Tailscale 주소($now)가 고정 주소($env:WD_ORIGIN)와 다릅니다. 고정 주소를 그대로 씁니다"
    }
  }
  if (-not $p.HasExited) { $p.WaitForExit(5000) | Out-Null }
  Log "서버 종료 (코드 $($p.ExitCode)), 5초 후 다시 시작"
  Start-Sleep -Seconds 5
}
