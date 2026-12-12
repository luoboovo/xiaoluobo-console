# 小萝卜外网扫码中转 · 安装 / 更新（在服务器上运行，双击「安装.bat」会自动用管理员打开）
# 装到 C:\xiaoluobo-relay，开机自动启动。再运行一次就是更新：证书和房间号密钥会保留。
param([string]$Domain = 'play.luobo-console.top')
$ErrorActionPreference = 'Stop'
$source = $PSScriptRoot
$dest = 'C:\xiaoluobo-relay'
$task = 'XiaoluoboRelay'
$rule = 'XiaoluoboRelay-Web'

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Good($text) { Write-Host "   [好] $text" -ForegroundColor Green }
function Stop-Relay {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Disable-ScheduledTask -TaskName $task | Out-Null; Stop-ScheduledTask -TaskName $task }
  # 只结束装在 $dest 里的这两个程序，别的 node 不动
  Get-Process -Name node, caddy -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith("$dest\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force
  Start-Sleep -Seconds 1
}

try {
  if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '请用管理员身份运行（双击「安装.bat」）' }
  if ([Environment]::OSVersion.Version.Build -lt 14393) { throw '系统太旧，需要 Windows Server 2016 或更新' }
  foreach ($file in 'node.exe', 'caddy.exe', 'relay.cjs', 'start.cjs', 'check.cjs', 'Caddyfile') { if (-not (Test-Path -LiteralPath (Join-Path $source $file))) { throw "安装包不完整，缺少 $file，请重新解压" } }

  Step '检查端口'
  Stop-Relay
  foreach ($port in 80, 443, 3390) {
    $ids = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
    if ($ids) {
      $who = ($ids | ForEach-Object { $p = Get-Process -Id $_ -ErrorAction SilentlyContinue; "$($p.ProcessName) $($p.Path)" }) -join '；'
      throw "端口 $port 已经被占用：$who。什么都没改，把这行截图发给小cc"
    }
  }
  Good '80、443、3390 都空着'

  Step "检查域名 $Domain"
  $ip = Resolve-DnsName $Domain -Type A -DnsOnly -ErrorAction SilentlyContinue | Where-Object { $_.Type -eq 'A' } | Select-Object -ExpandProperty IPAddress
  if (-not $ip) { throw "$Domain 还没有解析。先在腾讯云加一条解析，等几分钟再运行" }
  Good "解析到 $($ip -join ', ')（要和这台服务器的公网 IP 一样）"

  Step "复制到 $dest"
  New-Item -ItemType Directory -Force $dest, "$dest\data", "$dest\caddy-data", "$dest\logs" | Out-Null
  foreach ($file in 'node.exe', 'caddy.exe', 'relay.cjs', 'start.cjs', 'check.cjs', 'Caddyfile', 'package.json') { Copy-Item -LiteralPath (Join-Path $source $file) -Destination $dest -Force }
  foreach ($dir in 'lib', 'node_modules') { Copy-Item -LiteralPath (Join-Path $source $dir) -Destination $dest -Recurse -Force }
  [IO.File]::WriteAllText("$dest\config.json", (@{ domain = $Domain } | ConvertTo-Json))
  # 程序用权限很低的「本地服务」账号跑：只能读程序，只能写这三个文件夹；普通用户改不了
  & icacls.exe $dest /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX' /Q | Out-Null
  if ($LASTEXITCODE) { throw '设置文件夹权限失败' }
  foreach ($dir in 'data', 'caddy-data', 'logs') { & icacls.exe "$dest\$dir" /grant:r '*S-1-5-19:(OI)(CI)M' /Q | Out-Null; if ($LASTEXITCODE) { throw '设置文件夹权限失败' } }
  Good '复制好了'

  Step '开机自动启动、系统防火墙'
  $action = New-ScheduledTaskAction -Execute "$dest\node.exe" -Argument 'start.cjs' -WorkingDirectory $dest
  # 开机启动；另外每分钟看一次，没在跑就拉起来（在跑时 IgnoreNew 什么都不做）
  $trigger = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)))
  $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description '小萝卜外网扫码中转' -Force | Out-Null
  if (Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -Name $rule }
  New-NetFirewallRule -Name $rule -DisplayName '小萝卜外网扫码中转（80、443）' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 80, 443 -Program "$dest\caddy.exe" | Out-Null
  Good '设置好了'

  Step '启动并申请 HTTPS 证书（第一次最多等 2 分钟）'
  Start-ScheduledTask -TaskName $task
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $local = $false; $public = $false
  for ($i = 0; $i -lt 40 -and -not $public; $i++) {
    Start-Sleep -Seconds 3
    if (-not $local) { try { $local = (Invoke-RestMethod 'http://127.0.0.1:3390/healthz' -TimeoutSec 5).service -eq 'xiaoluobo-relay' } catch {} ; if ($local) { Good '中转程序已启动，正在等证书…' } }
    if ($local) { $check = Start-Process "$dest\node.exe" -ArgumentList 'check.cjs', $Domain -WorkingDirectory $dest -WindowStyle Hidden -Wait -PassThru; $public = $check.ExitCode -eq 0 }
  }
  if (-not $local) { throw "中转程序没启动起来，把 $dest\logs\relay.log 发给小cc" }
  if (-not $public) { throw "程序在跑，但 HTTPS 证书还没申请下来。检查腾讯云防火墙有没有放行 TCP 80 和 443。程序会自动接着试，不用重装；过 10 分钟还不行，把 $dest\logs\caddy.log 发给小cc" }
  Write-Host "`n全部装好了！手机用流量打开 https://$Domain/healthz 能看到 xiaoluobo-relay 就对了。" -ForegroundColor Green
} catch {
  # 更新到一半停下时，把原来的任务重新打开
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Enable-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue | Out-Null }
  Write-Host "`n[没装完] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
