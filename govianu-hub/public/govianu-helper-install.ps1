# Govianu pop-up helper - installer. Run by Govianu-popups-setup.cmd (downloaded from the dashboard), which has
# already written %LOCALAPPDATA%\GovianuHelper\config.txt (line 1: dashboard address, line 2: this laptop's key).
# Writes start.ps1 (fetches the newest helper, then runs it) and start.vbs (runs it with no window), adds a
# "Govianu pop-ups" shortcut to the Startup folder and starts it now.
$ErrorActionPreference = 'Stop'
$d = Join-Path $env:LOCALAPPDATA 'GovianuHelper'
if (-not (Test-Path -LiteralPath (Join-Path $d 'config.txt'))) { throw 'config.txt is missing - download the setup file again from the dashboard' }
$start = @'
$d = Join-Path $env:LOCALAPPDATA 'GovianuHelper'
$b = (@(Get-Content -LiteralPath (Join-Path $d 'config.txt')))[0].Trim().TrimEnd('/')
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri ($b + '/helper.ps1') -OutFile (Join-Path $d 'helper.new') -TimeoutSec 30
  if ((Get-Item -LiteralPath (Join-Path $d 'helper.new')).Length -gt 2000) { Move-Item -Force -LiteralPath (Join-Path $d 'helper.new') -Destination (Join-Path $d 'helper.ps1') }
} catch {}
if (Test-Path -LiteralPath (Join-Path $d 'helper.ps1')) { & (Join-Path $d 'helper.ps1') }
'@
Set-Content -LiteralPath (Join-Path $d 'start.ps1') -Encoding ASCII -Value $start
$ps1 = Join-Path $d 'start.ps1'
$vbs = 'CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""' + $ps1 + '""", 0, False'
Set-Content -LiteralPath (Join-Path $d 'start.vbs') -Encoding ASCII -Value $vbs
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Govianu pop-ups.lnk'))
$lnk.TargetPath = $wscript
$lnk.Arguments = '"' + (Join-Path $d 'start.vbs') + '"'
$lnk.Description = 'Govianu pop-ups'
$lnk.Save()
Start-Process -FilePath $wscript -ArgumentList ('"' + (Join-Path $d 'start.vbs') + '"')
