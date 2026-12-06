# Workdeck 설치 + 자동 실행 등록 (Windows). 설치.bat 을 더블클릭하면 실행된다.
# 처음 쓰는 PC 도 이것 하나로 끝나게 준비물을 차례로 확인하고, 없으면 설치한다:
#   설치 위치로 복사(%LOCALAPPDATA%\Programs\Workdeck) → Node.js(winget) → Claude Code(공식 설치 스크립트)
#   → Claude 로그인(건너뛸 수 있음, 앱 안에서도 할 수 있다) → Tailscale(winget, 로그인, HTTPS, serve)
#   → 패키지 설치 → 작업 스케줄러 "Workdeck" 등록 → 바탕 화면·시작 메뉴 "Workdeck" 바로 가기 → 열기
#   install.ps1                     전부
#   install.ps1 -Remove             자동 실행·바로 가기 해제 및 서버 중지 (파일·데이터는 남긴다)
#   install.ps1 -Port 8790          다른 포트로 (기본 8787)
#   install.ps1 -SkipClaudeLogin    Claude 로그인 단계를 건너뛴다 (앱의 시작 도우미에서 할 수 있다)
#   install.ps1 -NoOpen             끝나고 Workdeck 을 열지 않는다
#   install.ps1 -Here               지금 폴더에 그대로 설치한다 (복사하지 않음)
# 화면 끄기·잠금·새 Claude 창 같은 데스크톱 기능이 동작해야 하므로 서비스(세션 0)가 아니라 로그온한 사용자로 실행한다.
param([switch]$Remove, [int]$Port = 0, [switch]$SkipClaudeLogin, [switch]$NoOpen, [switch]$Here)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$name = 'Workdeck'
if (-not $Port) { $Port = if ($env:WD_PORT) { [int]$env:WD_PORT } else { 8787 } }
$steps = 6
$shortcutDirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) | Where-Object { $_ }
$shortcutName = 'Workdeck.lnk'

function Step($n, $m) { Write-Host ''; Write-Host "[$n/$steps] $m" -ForegroundColor Cyan }
function Ok($m) { Write-Host "  [OK] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  [!]  $m" -ForegroundColor Yellow }
function Info($m) { Write-Host "       $m" }
function Fail($m) {
  Write-Host "  [X]  $m" -ForegroundColor Red
  exit 1
}

# ---------- 설치 위치 ----------
# 받은 폴더(다운로드 등)가 아니라 사용자 프로그램 폴더에 둔다. 자동 업데이트도 이 자리를 바꿔 끼운다.
$target = Join-Path $env:LOCALAPPDATA 'Programs\Workdeck'
$here = (Resolve-Path $PSScriptRoot).Path.TrimEnd('\')
if (-not $Remove -and -not $Here -and $here -ne $target.TrimEnd('\')) {
  Write-Host ''
  Write-Host "  설치 위치로 복사합니다: $target" -ForegroundColor Cyan
  New-Item -ItemType Directory -Force $target | Out-Null
  # data(등록한 기기·설정)·share·node_modules 는 건드리지 않고 프로그램 파일만 새것으로 바꾼다
  & robocopy.exe $here $target /E /NFL /NDL /NJH /NJS /NP /XD data share node_modules .git | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail "파일을 복사하지 못했습니다 (robocopy $LASTEXITCODE): $target" }
  Info "복사했습니다. 받은 폴더($here)는 설치가 끝난 뒤 지워도 됩니다."
  $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $target 'install.ps1'), '-Here', '-Port', "$Port")
  if ($SkipClaudeLogin) { $argv += '-SkipClaudeLogin' }
  if ($NoOpen) { $argv += '-NoOpen' }
  & powershell.exe @argv
  exit $LASTEXITCODE
}
Set-Location $PSScriptRoot
$script = Join-Path $PSScriptRoot 'start.ps1'
$targetScript = Join-Path $target 'start.ps1'  # 받은 폴더의 제거.bat 으로 지워도 설치 위치의 서버를 끈다

# ---------- 작은 도구 ----------

# 작업 스케줄러·방금 설치한 프로그램은 PATH 가 늦게 반영될 수 있어 기본 설치 위치도 본다
function Find-Exe($exe, [string[]]$candidates) {
  $c = Get-Command $exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  foreach ($p in $candidates) { if ($p -and (Test-Path $p)) { return $p } }
  return $null
}

# 방금 설치한 프로그램이 이 창에서도 보이게 PATH 를 레지스트리(시스템 + 사용자)에서 다시 읽는다
function Update-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:PATH = (@($machinePath, $userPath) | Where-Object { $_ }) -join ';'
}

# 바깥 프로그램을 돌려 출력(표준 오류 포함)을 글자로 받는다. 실패해도 멈추지 않는다.
function Invoke-Native($exe, [string[]]$argv) {
  $ErrorActionPreference = 'Continue'
  try { return ((& $exe @argv 2>&1) | ForEach-Object { "$_" }) -join "`n" } catch { return '' }
}

function Test-NodeVersion([string]$v) {
  try { return [version]($v.Trim().TrimStart('v')) -ge [version]'22.18.0' } catch { return $false }
}

# `claude auth status --json` 출력에서 loggedIn 을 꺼낸다. 형식이 다르면 $null.
function Get-AuthStatusLoggedIn([string]$out) {
  $i = $out.IndexOf('{'); $j = $out.LastIndexOf('}')
  if ($i -lt 0 -or $j -le $i) { return $null }
  try {
    $s = $out.Substring($i, $j - $i + 1) | ConvertFrom-Json
    if ($s.loggedIn -is [bool]) { return $s.loggedIn }
  } catch {}
  return $null
}

# 로그인 정보 파일이 있고 비어 있지 않은가
function Test-CredentialsFile([string]$dir) {
  $f = Join-Path $dir '.credentials.json'
  if (-not (Test-Path $f)) { return $false }
  try {
    $j = Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json
    return [bool]($j -and @($j.PSObject.Properties).Count -gt 0)
  } catch { return $false }
}

# Claude 로그인 상태: API 키 → `claude auth status` (있는 버전만) → 로그인 정보 파일
function Test-ClaudeLogin($claude) {
  if ($env:ANTHROPIC_API_KEY) { return $true }
  if ($claude) {
    $help = Invoke-Native $claude @('auth', '--help')
    if ($help -match '\blogin\b' -and $help -match '\bstatus\b') {
      $v = Get-AuthStatusLoggedIn (Invoke-Native $claude @('auth', 'status', '--json'))
      if ($null -ne $v) { return $v }
    }
  }
  $dir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }
  return Test-CredentialsFile $dir
}

# $check 가 참이 될 때까지 5초마다 확인한다. S 키를 누르면 건너뛴다.
function Wait-Until([scriptblock]$check, [int]$minutes, [string]$what) {
  Info "$what (최대 ${minutes}분, 건너뛰려면 S 키)"
  $end = (Get-Date).AddMinutes($minutes)
  while ((Get-Date) -lt $end) {
    if (& $check) { return $true }
    for ($k = 0; $k -lt 10; $k++) {
      Start-Sleep -Milliseconds 500
      try { if ([Console]::KeyAvailable -and [Console]::ReadKey($true).Key -eq 'S') { Info '건너뛰었습니다.'; return $false } } catch {}
    }
  }
  return (& $check)
}

function Test-Winget { return [bool](Get-Command winget -ErrorAction SilentlyContinue) }
function Install-Winget($id, $label) {
  Info "$label 을(를) 설치합니다. '이 앱이 디바이스를 변경하도록 허용' 창이 뜨면 [예] 를 누르세요."
  $ErrorActionPreference = 'Continue'
  & winget install -e --id $id --accept-source-agreements --accept-package-agreements
  Update-SessionPath
}

# 이 폴더의 감시 루프(start.ps1 -Service)와 그 포트의 node 서버를 끈다
function Stop-Running {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine.Contains($script) -or $_.CommandLine.Contains($targetScript)) -and $_.CommandLine -like '*-Service*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  foreach ($c in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
    if ($c -and (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName -eq 'node') { Stop-Process -Id $c.OwningProcess -Force }
  }
}

# 이 PC 에서 쓰는 창: 주소창 없는 앱 창(--app). Chrome 이 있으면 Chrome, 없으면 Windows 에 늘 있는 Edge.
function Find-AppBrowser {
  $cands = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )
  foreach ($p in $cands) { if ($p -and (Test-Path $p)) { return $p } }
  return $null
}

if ($Remove) {
  Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  # 작업을 멈춰도 감시 루프와 node 서버는 남으므로 직접 끈다.
  Stop-Running
  foreach ($d in $shortcutDirs) { Remove-Item (Join-Path $d $shortcutName) -ErrorAction SilentlyContinue }
  Write-Host "'$name' 자동 실행과 바로 가기를 해제했습니다."
  Write-Host "  - tailscale serve 도 끄려면:  tailscale serve --https=443 off"
  Write-Host "  - 프로그램과 데이터(등록한 기기·설정·대화 첨부)를 모두 지우려면 이 폴더를 지우세요: $PSScriptRoot"
  exit 0
}

Write-Host ''
Write-Host '  Workdeck 설치를 시작합니다.' -ForegroundColor Cyan
Write-Host '  필요한 프로그램이 없으면 자동으로 설치합니다. 창을 닫지 말고 기다려 주세요.'
New-Item -ItemType Directory -Force (Join-Path $PSScriptRoot 'data') | Out-Null
$summary = [ordered]@{}

# ---------- 1. Node.js (src\*.ts 를 바로 실행하려면 22.18 이상) ----------
Step 1 'Node.js 확인…'
$nodeCandidates = @("$env:ProgramFiles\nodejs\node.exe")
$node = Find-Exe 'node.exe' $nodeCandidates
$nodeVer = if ($node) { (Invoke-Native $node @('-v')).Trim() } else { '' }
if (-not $node -or -not (Test-NodeVersion $nodeVer)) {
  if ($node) { Warn "Node $nodeVer 는 너무 오래됐습니다 (22.18 이상 필요)." } else { Warn 'Node.js 가 없습니다.' }
  if (-not (Test-Winget)) {
    Start-Process 'https://nodejs.org/ko/download'
    Fail "자동 설치 도구(winget)가 없습니다. 방금 연 nodejs.org 에서 'LTS' Windows 설치 파일(.msi)을 받아 설치한 뒤, 이 창을 닫고 설치.bat 을 다시 실행하세요."
  }
  Install-Winget 'OpenJS.NodeJS.LTS' 'Node.js LTS'
  $node = Find-Exe 'node.exe' $nodeCandidates
  $nodeVer = if ($node) { (Invoke-Native $node @('-v')).Trim() } else { '' }
  if ($node -and -not (Test-NodeVersion $nodeVer)) {
    # 이미 깔려 있던 옛 버전은 install 이 건너뛰므로 올린다
    $ErrorActionPreference = 'Continue'
    & winget upgrade -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
    $ErrorActionPreference = 'Stop'
    Update-SessionPath
    $nodeVer = (Invoke-Native $node @('-v')).Trim()
  }
  if (-not $node -or -not (Test-NodeVersion $nodeVer)) { Fail 'Node.js 를 설치하지 못했습니다. https://nodejs.org/ko/download 에서 LTS 를 직접 설치한 뒤 다시 실행하세요.' }
}
Ok "Node $nodeVer"
$env:PATH = (Split-Path $node) + ";$env:PATH"
$summary['Node.js'] = $nodeVer

# ---------- 2. Claude Code ----------
Step 2 'Claude Code 확인…'
$claudeCandidates = @("$env:USERPROFILE\.local\bin\claude.exe")
$claude = Find-Exe 'claude.exe' $claudeCandidates
if (-not $claude) {
  Info 'Claude Code 가 없어 공식 설치 프로그램으로 설치합니다 (1~3분).'
  $ErrorActionPreference = 'Continue'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -Command 'irm https://claude.ai/install.ps1 | iex'
  $ErrorActionPreference = 'Stop'
  Update-SessionPath
  $claude = Find-Exe 'claude.exe' $claudeCandidates
}
$claudeVer = if ($claude) { (Invoke-Native $claude @('--version')).Split("`n")[0].Trim() } else { '' }
if ($claude -and $claudeVer) {
  Ok "Claude Code $claudeVer"
  $summary['Claude Code'] = $claudeVer
  $claudeBin = Split-Path $claude
  if ($env:PATH -notlike "*$claudeBin*") { $env:PATH = "$claudeBin;$env:PATH" }
} else {
  $claude = $null
  Warn 'Claude Code 를 설치하지 못했습니다. 나중에 앱의 [더보기 → 시작 도우미] 에서 다시 설치할 수 있습니다.'
  $summary['Claude Code'] = $null
}

# ---------- 3. Claude 로그인 (건너뛰어도 된다 — 앱의 시작 도우미에서 할 수 있다) ----------
Step 3 'Claude 로그인 확인…'
$loggedIn = Test-ClaudeLogin $claude
if (-not $loggedIn -and $claude -and -not $SkipClaudeLogin) {
  Info '새 창을 띄웁니다. 브라우저가 열리면 Claude 계정으로 로그인하세요. 다 되면 그 창을 닫으세요.'
  Info '지금 하기 어려우면 S 키로 건너뛰세요. 설치가 끝난 뒤 앱 안에서도 로그인할 수 있습니다.'
  $help = Invoke-Native $claude @('auth', '--help')
  $useAuth = $help -match '\blogin\b' -and $help -match '\bstatus\b'
  $launch = Join-Path $PSScriptRoot 'data\launch'
  New-Item -ItemType Directory -Force $launch | Out-Null
  $loginScript = Join-Path $launch 'claude-login.ps1'
  $hint = if ($useAuth) { '"Authorize" 를 누르면 끝납니다.' } else { '처음 화면에서 Enter 를 누르고, 로그인 방법은 Claude 계정(구독)을 고르세요.' }
  $run = if ($useAuth) { "& '$($claude.Replace("'", "''"))' auth login" } else { "& '$($claude.Replace("'", "''"))'" }
  # Windows PowerShell 5 는 BOM 이 있어야 한글을 읽는다 (Set-Content -Encoding UTF8 은 BOM 을 붙인다)
  Set-Content -Path $loginScript -Encoding UTF8 -Value @"
`$Host.UI.RawUI.WindowTitle = 'Claude 로그인'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Host ''
Write-Host '  ================================================' -ForegroundColor Cyan
Write-Host '    Claude 로그인' -ForegroundColor Cyan
Write-Host ''
Write-Host '    브라우저가 열리면 Claude 계정으로 로그인하세요.'
Write-Host '    $hint'
Write-Host '    다 되면 이 창을 닫으세요.'
Write-Host '  ================================================' -ForegroundColor Cyan
Write-Host ''
$run
Write-Host ''
Write-Host '  로그인이 끝났으면 이 창을 닫아도 됩니다.' -ForegroundColor Green
"@
  Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', "`"$loginScript`""
  $loggedIn = Wait-Until { Test-ClaudeLogin $claude } 5 '로그인을 기다리는 중…'
}
if ($loggedIn) { Ok 'Claude 로그인됨' }
elseif ($claude) { Warn '아직 로그인하지 않았습니다. 앱의 [더보기 → 시작 도우미 → PC에서 로그인하기] 로 할 수 있습니다.' }
else { Warn 'Claude Code 가 없어 로그인을 건너뜁니다.' }
$summary['Claude 로그인'] = if ($loggedIn) { '됨' } else { $null }

# ---------- 4. Tailscale (폰에서 안전하게 들어오는 길) ----------
Step 4 'Tailscale 확인…'
$tsCandidates = @("$env:ProgramFiles\Tailscale\tailscale.exe", 'C:\Program Files\Tailscale\tailscale.exe')
$ts = Find-Exe 'tailscale.exe' $tsCandidates
if (-not $ts) {
  if (Test-Winget) {
    Install-Winget 'tailscale.tailscale' 'Tailscale'
    $ts = Find-Exe 'tailscale.exe' $tsCandidates
  } else {
    Start-Process 'https://tailscale.com/download/windows'
    Warn '자동 설치 도구(winget)가 없습니다. 방금 연 페이지에서 Tailscale 을 설치하고 설치.bat 을 다시 실행하세요.'
  }
}
function Get-TsStatus {
  if (-not $ts) { return $null }
  try { return (Invoke-Native $ts @('status', '--json')) | ConvertFrom-Json } catch { return $null }
}
$origin = $null
$httpsOn = $false
$serveOk = $false
if ($ts) {
  Ok 'Tailscale 설치됨'
  $st = Get-TsStatus
  if ($st.BackendState -ne 'Running') {
    Info 'Tailscale 에 로그인합니다. 브라우저가 열리면 계정(구글·마이크로소프트 등)으로 로그인하세요.'
    Info '폰에서도 나중에 꼭 같은 계정으로 로그인해야 합니다. (이 PC 에서만 쓸 거면 S 키로 건너뛰어도 됩니다)'
    $ipn = Join-Path (Split-Path $ts) 'tailscale-ipn.exe'
    if ((Test-Path $ipn) -and -not (Get-Process tailscale-ipn -ErrorAction SilentlyContinue)) { Start-Process $ipn }
    # `tailscale up` 이 알려 주는 로그인 주소를 브라우저로 연다
    $upLog = Join-Path $PSScriptRoot 'data\tailscale-up.log'
    Remove-Item $upLog -ErrorAction SilentlyContinue
    $up = Start-Process $ts -ArgumentList 'up' -WindowStyle Hidden -PassThru -RedirectStandardError $upLog
    $opened = $false
    $ok = Wait-Until {
      if (-not $opened -and (Test-Path $upLog)) {
        $m = [regex]::Match((Get-Content $upLog -Raw -ErrorAction SilentlyContinue) + '', 'https://login\.tailscale\.com/\S+')
        if ($m.Success) { Start-Process $m.Value; Set-Variable -Name opened -Value $true -Scope 1 }
      }
      (Get-TsStatus).BackendState -eq 'Running'
    } 10 'Tailscale 로그인을 기다리는 중…'
    if ($up -and -not $up.HasExited) { $up.Kill() }
    if (-not $ok) { Warn 'Tailscale 에 로그인하지 않았습니다. 작업 표시줄 오른쪽 아래 Tailscale 아이콘 → Log in 후 설치.bat 을 다시 실행하세요.' }
    $st = Get-TsStatus
  }
  if ($st.BackendState -eq 'Running' -and $st.Self.DNSName) {
    $origin = 'https://' + $st.Self.DNSName.TrimEnd('.')
    Ok "Tailscale 연결됨 ($origin)"
    $httpsOn = @($st.CertDomains).Count -gt 0
    if (-not $httpsOn) {
      Warn 'Tailscale 관리 페이지에서 두 가지를 켜야 합니다 (한 번만):'
      Info '  1) MagicDNS  →  "Enable MagicDNS"'
      Info '  2) HTTPS Certificates  →  "Enable HTTPS"'
      Info '  관리 페이지: https://login.tailscale.com/admin/dns  (지금 브라우저로 엽니다)'
      Start-Process 'https://login.tailscale.com/admin/dns'
      $httpsOn = Wait-Until { @((Get-TsStatus).CertDomains).Count -gt 0 } 5 '켜질 때까지 기다리는 중…'
    }
    if ($httpsOn) { Ok 'MagicDNS·HTTPS 켜짐' }
  }
}
if ($origin) {
  $originFile = Join-Path $PSScriptRoot 'data\origin.txt'
  if (-not (Test-Path $originFile)) { Set-Content -Path $originFile -Value $origin -Encoding ASCII }
  $pinned = (Get-Content $originFile -Raw).Trim()
  if ($pinned -ne $origin) { Warn "고정된 접속 주소($pinned)가 지금 Tailscale 주소와 다릅니다. 바꾸려면 data\origin.txt 와 data\credentials.json 을 지우고 다시 실행하세요." }

  # tailnet 기기에게만 HTTPS 로 이 포트를 넘긴다. 처음에는 승인 링크가 나올 수 있어 시간 제한을 둔다.
  $serveCheck = { (Invoke-Native $ts @('serve', 'status')) -match "127\.0\.0\.1:$Port\b" }
  if (-not (& $serveCheck)) {
    Info "tailscale serve 를 켭니다 (tailnet 안에서만 https://... → 127.0.0.1:$Port)."
    Info '승인 링크가 나오면 브라우저로 열어 허용하세요.'
    $serve = Start-Process $ts -ArgumentList 'serve', '--bg', '--https=443', "http://127.0.0.1:$Port" -NoNewWindow -PassThru
    if (-not $serve.WaitForExit(120000)) { $serve.Kill() }
  }
  $serveOk = & $serveCheck
  if ($serveOk) { Ok 'tailscale serve 켜짐' }
  elseif (-not $httpsOn) { Warn 'HTTPS 가 꺼져 있어 serve 를 켜지 못했습니다. 위 관리 페이지에서 HTTPS 를 켠 뒤 설치.bat 을 다시 실행하세요.' }
  else { Warn 'serve 를 켜지 못했습니다. 잠시 뒤 설치.bat 을 다시 실행하세요.' }
} else {
  $pinned = "http://localhost:$Port"
}
$summary['Tailscale'] = if ($origin) { $origin } else { $null }
$summary['HTTPS 연결'] = if ($serveOk) { '켜짐' } else { $null }

# ---------- 5. 앱 패키지 ----------
Step 5 '앱 준비…'
# package-lock.json 이 바뀌었을 때만(처음 설치·업데이트) 다시 받는다
$lock = Join-Path $PSScriptRoot 'package-lock.json'
$stamp = Join-Path $PSScriptRoot 'node_modules\.workdeck-lock'
$lockHash = (Get-FileHash $lock -Algorithm SHA256).Hash
$have = if (Test-Path $stamp) { (Get-Content $stamp -Raw).Trim() } else { '' }
if ($have -ne $lockHash -or -not (Test-Path (Join-Path $PSScriptRoot 'node_modules\@anthropic-ai\claude-agent-sdk'))) {
  Info '패키지를 설치합니다 (1~2분)...'
  $npm = Join-Path (Split-Path $node) 'npm.cmd'
  if (-not (Test-Path $npm)) { $npm = 'npm.cmd' }
  $ErrorActionPreference = 'Continue'
  & $npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { & $npm install --omit=dev --no-audit --no-fund }
  $npmCode = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($npmCode -ne 0) { Fail 'npm 패키지 설치 실패. 인터넷 연결을 확인하고 다시 실행하세요.' }
  Set-Content -Path $stamp -Value $lockHash -Encoding ASCII
}
Ok '패키지 설치됨'
$ff = Find-Exe 'ffmpeg.exe' @("$env:LOCALAPPDATA\Microsoft\WinGet\Links\ffmpeg.exe")
if ($ff) { Ok 'ffmpeg 있음' } else { Info '(선택) 폰에서 올린 영상을 Claude 가 보려면:  winget install Gyan.FFmpeg' }

# ---------- 6. 작업 스케줄러 등록 (로그온할 때, 현재 사용자, 창 없이) + 시작 + 바로 가기 ----------
Step 6 '자동 실행 등록…'
Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
Stop-Running
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$psArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Service -Port $Port"
# conhost --headless: 로그온할 때 콘솔 창이 깜빡이지 않게 한다 (Windows 11). 없는 Windows 10 은 powershell 을 바로 숨겨 띄운다.
$conhostHeadless = [Environment]::OSVersion.Version.Build -ge 22000
$action = if ($conhostHeadless) {
  New-ScheduledTaskAction -Execute 'conhost.exe' -WorkingDirectory $PSScriptRoot -Argument "--headless powershell.exe $psArgs"
} else {
  New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $PSScriptRoot -Argument $psArgs
}
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description '로그온 시 Workdeck 서버(Tailscale serve + node) 실행' -Force | Out-Null
Start-ScheduledTask -TaskName $name
Ok "자동 실행 등록 (작업 스케줄러: $name)"

# 켜질 때까지 기다린다
$up = $false
for ($i = 0; $i -lt 60 -and -not $up; $i++) {
  Start-Sleep -Seconds 1
  try { Invoke-RestMethod "http://127.0.0.1:$Port/api/version" -TimeoutSec 2 | Out-Null; $up = $true } catch {}
}
if (-not $up) { Fail "서버가 켜지지 않았습니다. 로그를 보세요: $PSScriptRoot\data\server.err.log, data\service.log" }
Ok '서버 켜짐'
$summary['자동 실행'] = '등록됨 (Windows 에 로그인하면 켜짐)'

# 이 PC 에서 쓰는 "Workdeck" 바로 가기 (바탕 화면 · 시작 메뉴)
# 이 PC 만 아는 열쇠(data\local-key.txt, 서버가 처음 켜질 때 만듦)를 붙여 http://127.0.0.1 로 연다 → 로그인 없이 앱 전체.
$keyFile = Join-Path $PSScriptRoot 'data\local-key.txt'
$localKey = if (Test-Path $keyFile) { (Get-Content $keyFile -Raw).Trim() } else { '' }
$browser = Find-AppBrowser
$madeShortcut = $null
if ($localKey -and $browser) {
  $appUrl = "http://127.0.0.1:$Port/local-login?k=$localKey"
  $icon = Join-Path $PSScriptRoot 'assets\workdeck.ico'
  $shell = New-Object -ComObject WScript.Shell
  foreach ($d in $shortcutDirs) {
    try {
      $lnk = $shell.CreateShortcut((Join-Path $d $shortcutName))
      $lnk.TargetPath = $browser
      $lnk.Arguments = "--app=$appUrl"
      $lnk.WorkingDirectory = $PSScriptRoot
      if (Test-Path $icon) { $lnk.IconLocation = "$icon,0" }
      $lnk.Description = 'Workdeck — 이 PC 의 Claude·일정·노트·뉴스'
      $lnk.Save()
      if (-not $madeShortcut) { $madeShortcut = Join-Path $d $shortcutName }
    } catch { Warn "바로 가기를 만들지 못했습니다: $d" }
  }
  Ok "바로 가기 만듦 (바탕 화면 · 시작 메뉴: Workdeck, $(Split-Path $browser -Leaf) 앱 창)"
  $summary['이 PC 에서 쓰기'] = '바탕 화면 · 시작 메뉴의 Workdeck'
} else {
  Warn "바로 가기를 만들지 못했습니다 (브라우저 또는 열쇠 없음). 이 PC 의 브라우저에서 http://127.0.0.1:$Port/pair-admin 으로 폰 연결은 할 수 있습니다."
  $summary['이 PC 에서 쓰기'] = $null
}

# ---------- 정리 ----------
$line = '  ' + ('=' * 60)
Write-Host ''
Write-Host $line -ForegroundColor Cyan
Write-Host '    설치 결과' -ForegroundColor Cyan
Write-Host $line -ForegroundColor Cyan
foreach ($k in $summary.Keys) {
  $v = $summary[$k]
  if ($v) { Write-Host ("    [OK] {0}: {1}" -f $k, $v) -ForegroundColor Green }
  else { Write-Host ("    [!]  {0}: 아직 안 됨" -f $k) -ForegroundColor Yellow }
}
Write-Host ''
Write-Host '    이 PC 에서: 바탕 화면·시작 메뉴의 Workdeck 을 누르면 로그인 없이 바로 열립니다.' -ForegroundColor Green
Write-Host '    폰 연결: Workdeck 의 [더보기 → 폰 연결 (QR)] 을 열고 순서대로 따라 하세요.' -ForegroundColor Cyan
Write-Host '     1. 폰에 Tailscale 앱 설치 (App Store / Play 스토어) → 이 PC 와 같은 계정으로 로그인'
Write-Host '     2. 폰 카메라로 PC 화면의 QR 을 찍고, 뜨는 알림 누르기 (Safari 로 열림)'
Write-Host '     3. PC 화면에서 [허용] → 폰에서 [패스키 만들기] (Face ID)'
Write-Host '     4. Safari 공유 버튼 → [홈 화면에 추가] → 앱의 시작 도우미에서 알림 켜기'
Write-Host "    폰에서 열릴 주소: $pinned"
Write-Host $line -ForegroundColor Cyan
if ($summary.Values -contains $null) {
  Write-Host '    [!] 표시는 앱의 [더보기 → 시작 도우미] 에서 하거나, 설치.bat 을 다시 실행하면 됩니다.' -ForegroundColor Yellow
}
Write-Host "    설치 위치: $PSScriptRoot"
Write-Host "    로그: $PSScriptRoot\data\server.log"
Write-Host ''
Write-Host '    (선택) 이 PC 의 다른 Claude Code 에서도 폰 공유 도구를 쓰려면 PowerShell 에서:'
Write-Host "      claude mcp add --scope user workdeck-share -- node `"$PSScriptRoot\src\mcp-share.ts`""
Write-Host ''
if (-not $NoOpen) {
  if ($madeShortcut) { Start-Process $madeShortcut } else { Start-Process "http://127.0.0.1:$Port/pair-admin" }
}
