# 停掉并取消开机启动。C:\xiaoluobo-relay 文件夹留着（里面有证书和房间号密钥），确定不要了再自己删。
$ErrorActionPreference = 'Stop'
try {
  if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '请用管理员身份运行（双击「卸载.bat」）' }
  if (Get-ScheduledTask -TaskName 'XiaoluoboRelay' -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName 'XiaoluoboRelay'; Unregister-ScheduledTask -TaskName 'XiaoluoboRelay' -Confirm:$false }
  Get-Process -Name node, caddy -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith('C:\xiaoluobo-relay\', [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force
  if (Get-NetFirewallRule -Name 'XiaoluoboRelay-Web' -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -Name 'XiaoluoboRelay-Web' }
  Write-Host '已经停掉并取消开机启动。' -ForegroundColor Green
} catch { Write-Host "[没完成] $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
