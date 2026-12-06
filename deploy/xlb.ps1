# 小萝卜机器人 · 电脑端脚本（Windows PowerShell）
#   powershell -ExecutionPolicy Bypass -File deploy\xlb.ps1 upload root@服务器IP   上传代码到服务器（第一次会顺便装好环境）
#   powershell -ExecutionPolicy Bypass -File deploy\xlb.ps1 add bot2               在服务器上加一个账号
#   powershell -ExecutionPolicy Bypass -File deploy\xlb.ps1 list                   看服务器上的账号和运行状态
#   powershell -ExecutionPolicy Bypass -File deploy\xlb.ps1 connect                连上服务器，浏览器打开所有账号的控制台
#   powershell -ExecutionPolicy Bypass -File deploy\xlb.ps1 shortcut               在桌面放一个「小萝卜机器人」快捷方式（双击 = connect）
# 服务器地址第一次填过就记住了（存在 %APPDATA%\xiaoluobo-bot\server.txt）。
param([Parameter(Position = 0)][string]$Command = 'help', [Parameter(Position = 1)][string]$Arg = '')
$ErrorActionPreference = 'Stop'
$Home2 = Join-Path $env:APPDATA 'xiaoluobo-bot'
New-Item -ItemType Directory -Force $Home2 | Out-Null
$ServerFile = Join-Path $Home2 'server.txt'
$PidFile = Join-Path $Home2 'tunnel.pid'
$AppDir = '/opt/xiaoluobo'

function Get-Server([string]$Given) {
  if ($Given) { Set-Content -Path $ServerFile -Value $Given -Encoding ascii; return $Given }
  if (Test-Path $ServerFile) { return (Get-Content $ServerFile -TotalCount 1).Trim() }
  $typed = Read-Host '服务器地址（比如 root@1.2.3.4）'
  if (-not $typed) { throw '没有填服务器地址' }
  Set-Content -Path $ServerFile -Value $typed -Encoding ascii
  return $typed
}

# 免密登录：没有密钥就生成一个，再把公钥放到服务器上（这一步会问一次服务器密码）。
function Confirm-Key([string]$Server) {
  ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=QUIET -o StrictHostKeyChecking=accept-new $Server 'true'
  if ($LASTEXITCODE -eq 0) { return }
  $key = Join-Path $env:USERPROFILE '.ssh\id_ed25519'
  if (-not (Test-Path $key)) {
    New-Item -ItemType Directory -Force (Split-Path $key) | Out-Null
    ssh-keygen -q -t ed25519 -f $key -N '""' -C 'xiaoluobo-bot'
  }
  Write-Host '把这台电脑的钥匙放到服务器上，请输入一次服务器密码：'
  Get-Content "$key.pub" | ssh -o StrictHostKeyChecking=accept-new $Server 'umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys'
  if ($LASTEXITCODE -ne 0) { throw '钥匙没放上去，检查一下服务器地址和密码' }
}

# 不是 root 登录时，服务器上的命令前面加 sudo。
function Get-Sudo([string]$Server) {
  $uid = (ssh $Server 'id -u').Trim()
  if ($uid -eq '0') { return '' } else { return 'sudo ' }
}

function Invoke-Remote([string]$Server, [string]$Script) {
  ssh -t $Server $Script
  if ($LASTEXITCODE -ne 0) { throw "服务器上执行失败（退出码 $LASTEXITCODE）" }
}

function Invoke-Upload([string]$Server) {
  Confirm-Key $Server
  $repo = Split-Path $PSScriptRoot -Parent
  $archive = Join-Path $env:TEMP 'xiaoluobo-bot.tgz'
  Write-Host '… 打包代码'
  tar -czf $archive -C $repo --exclude='*.luobo' --exclude='.DS_Store' bot-server.cjs server.cjs package.json package-lock.json lib public data deploy
  if ($LASTEXITCODE -ne 0) { throw '打包失败' }
  Write-Host ("… 上传 {0:N1} MB" -f ((Get-Item $archive).Length / 1MB))
  scp -q $archive "${Server}:/tmp/xiaoluobo-bot.tgz"
  if ($LASTEXITCODE -ne 0) { throw '上传失败' }
  Remove-Item $archive
  $sudo = Get-Sudo $Server
  # 只换代码，不动 /srv/xiaoluobo 里的账号数据。
  Invoke-Remote $Server ("set -e; ${sudo}mkdir -p $AppDir; cd $AppDir; ${sudo}rm -rf lib public data deploy; " +
    "${sudo}tar -xzf /tmp/xiaoluobo-bot.tgz -C $AppDir --no-same-owner; rm -f /tmp/xiaoluobo-bot.tgz; ${sudo}sed -i 's/\r$//' deploy/xlb.sh; " +
    "if command -v pm2 >/dev/null || [ -x /usr/local/bin/pm2 ]; then ${sudo}bash deploy/xlb.sh update; else ${sudo}bash deploy/xlb.sh setup; fi")
}

function Get-Ports([string]$Server) {
  $sudo = Get-Sudo $Server
  $out = ssh $Server "${sudo}bash $AppDir/deploy/xlb.sh ports"
  if ($LASTEXITCODE -ne 0) { throw '读不到服务器上的账号列表，先运行 upload' }
  return @($out | Where-Object { $_ -match '^\d+$' } | ForEach-Object { [int]$_ })
}

function Test-Port([int]$Port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try { $client.Connect('127.0.0.1', $Port); return $true } catch { return $false } finally { $client.Close() }
}

function Invoke-Connect([string]$Server) {
  Confirm-Key $Server
  $ports = Get-Ports $Server
  if ($ports.Count -eq 0) { throw '服务器上还没有账号，先运行：xlb.ps1 add bot1' }
  # 上次开的隧道先关掉，免得端口被占
  if (Test-Path $PidFile) {
    $old = Get-Content $PidFile -TotalCount 1
    Get-Process -Id $old -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'ssh' } | Stop-Process -Force
  }
  $busy = @($ports | Where-Object { Test-Port $_ })
  if ($busy.Count) { throw "这台电脑上 $($busy -join '、') 端口已经被别的程序占了（是不是在本机开着小萝卜控制台？）" }
  $tunnelArgs = @('-N', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes')
  foreach ($p in $ports) { $tunnelArgs += @('-L', "${p}:127.0.0.1:${p}") }
  $tunnelArgs += $Server
  $proc = Start-Process ssh -ArgumentList $tunnelArgs -WindowStyle Minimized -PassThru
  Set-Content -Path $PidFile -Value $proc.Id -Encoding ascii
  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Test-Port $ports[0])) {
    if ($proc.HasExited) { throw '隧道没连上，检查一下网络和服务器' }
    if ((Get-Date) -gt $deadline) { throw '等了 20 秒隧道还没好' }
    Start-Sleep -Milliseconds 300
  }
  foreach ($p in $ports) { Start-Process "http://127.0.0.1:$p" }
  Write-Host "✓ 已连上 $($ports.Count) 个账号：$($ports -join '、')。任务栏里最小化的 ssh 窗口就是隧道，关掉它就断开（机器人还在服务器上跑）。"
}

function New-Shortcut {
  $target = Join-Path $Home2 'xlb.ps1'
  Copy-Item $PSCommandPath $target -Force
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) '小萝卜机器人.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $s = $shell.CreateShortcut($lnk)
  $s.TargetPath = 'powershell.exe'
  $s.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$target`" connect"
  $s.WorkingDirectory = $Home2
  $s.WindowStyle = 1
  $s.Save()
  Write-Host "✓ 桌面上放好了「小萝卜机器人」，双击就连上服务器并打开所有账号"
}

try {
  switch ($Command) {
    'upload' { Invoke-Upload (Get-Server $Arg) }
    'connect' { Invoke-Connect (Get-Server $Arg) }
    'add' {
      if ($Arg -notmatch '^[A-Za-z0-9_-]{1,32}$') { throw '账号名只能用英文字母、数字、- 或 _，比如 bot2' }
      $server = Get-Server ''; Confirm-Key $server
      Invoke-Remote $server "$(Get-Sudo $server)bash $AppDir/deploy/xlb.sh add $Arg"
    }
    'remove' {
      if ($Arg -notmatch '^[A-Za-z0-9_-]{1,32}$') { throw '要写账号名' }
      $server = Get-Server ''; Confirm-Key $server
      Invoke-Remote $server "$(Get-Sudo $server)bash $AppDir/deploy/xlb.sh remove $Arg"
    }
    'list' { $server = Get-Server ''; Confirm-Key $server; Invoke-Remote $server "$(Get-Sudo $server)bash $AppDir/deploy/xlb.sh list" }
    'shortcut' { New-Shortcut }
    default { Get-Content $PSCommandPath -TotalCount 7 | Select-Object -Skip 1 | ForEach-Object { $_ -replace '^# ?', '' } }
  }
} catch {
  Write-Host "✗ $($_.Exception.Message)" -ForegroundColor Red
  if ($Command -eq 'connect') { Read-Host '按回车关闭' | Out-Null }
  exit 1
}
