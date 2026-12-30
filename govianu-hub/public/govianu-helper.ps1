# Govianu pop-up helper (Windows). Sits in the tray near the clock and checks the dashboard every minute.
# When the 3-hour check is due a big red box appears on top of every app (the form is inside); new lead alerts
# appear in blue. Nothing appears before "Log in for the day" or after "Log out for the day".
# Set up from the dashboard (it writes %LOCALAPPDATA%\GovianuHelper\config.txt: line 1 dashboard address, line 2 key).
# start.ps1 fetches the newest copy of this file each time Windows starts.

$ErrorActionPreference = 'Continue'
$Dir = Join-Path $env:LOCALAPPDATA 'GovianuHelper'
$created = $false
$script:mutex = New-Object System.Threading.Mutex($true, 'Local\GovianuPopupHelper', [ref]$created)
if (-not $created) { exit }

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Get-Config {
  $l = @(Get-Content -LiteralPath (Join-Path $Dir 'config.txt') -ErrorAction Stop)
  @{ Base = $l[0].Trim().TrimEnd('/'); Key = $l[1].Trim() }
}

function Invoke-Hub([string]$Method, [string]$Path, $Body) {
  $c = Get-Config
  $p = @{ Uri = "$($c.Base)/api/helper/$Path"; Method = $Method; Headers = @{ 'X-Helper-Key' = $c.Key }; TimeoutSec = 20; UseBasicParsing = $true }
  if ($null -ne $Body) { $p.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Compress)); $p.ContentType = 'application/json; charset=utf-8' }
  Invoke-RestMethod @p
}

function Get-ErrText($e) {
  $t = $null
  try { $t = $e.ErrorDetails.Message } catch {}
  if (-not $t) { try { $sr = New-Object System.IO.StreamReader($e.Exception.Response.GetResponseStream(), [Text.Encoding]::UTF8); $t = $sr.ReadToEnd() } catch {} }
  if ($t) { try { $j = ConvertFrom-Json $t -ErrorAction Stop; if ($j.error) { return [string]$j.error } } catch {} }
  'Could not reach the dashboard - check the internet and try again.'
}

function Get-Status($e) { try { [int]$e.Exception.Response.StatusCode } catch { 0 } }

# -- tray icon: a green circle with a G
$bmp = New-Object System.Drawing.Bitmap 32, 32
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(20, 160, 120))), 1, 1, 30, 30)
$f = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
$g.DrawString('G', $f, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF(0, 1, 32, 32)), $sf)
$g.Dispose()

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
$tray.Text = 'Govianu pop-ups - on'
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miState = $menu.Items.Add('Govianu pop-ups are on'); $miState.Enabled = $false
[void]$menu.Items.Add('-')
$miOpen = $menu.Items.Add('Open the dashboard')
$miCheck = $menu.Items.Add('Check now')
[void]$menu.Items.Add('-')
$miQuit = $menu.Items.Add('Stop until next restart')
$miRemove = $menu.Items.Add('Remove from this laptop')
$tray.ContextMenuStrip = $menu

$script:checkForm = $null
$script:alertForm = $null
$script:alertIds = ''
$script:snoozeUntil = Get-Date
$script:gone = $false

function New-Font([float]$size, [bool]$bold) { New-Object System.Drawing.Font('Segoe UI', $size, $(if ($bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular })) }

function New-PopForm([string]$title, [System.Drawing.Color]$color, [string]$big, [string]$sub, [int]$h) {
  $fm = New-Object System.Windows.Forms.Form
  $fm.Text = $title
  $fm.StartPosition = 'CenterScreen'
  $fm.FormBorderStyle = 'FixedDialog'
  $fm.ControlBox = $false
  $fm.TopMost = $true
  $fm.ShowInTaskbar = $true
  $fm.ClientSize = New-Object System.Drawing.Size(660, $h)
  $fm.BackColor = [System.Drawing.Color]::White
  $fm.Icon = $tray.Icon
  $hd = New-Object System.Windows.Forms.Panel
  $hd.BackColor = $color; $hd.Dock = 'Top'; $hd.Height = 112
  $lb = New-Object System.Windows.Forms.Label
  $lb.Text = $big; $lb.ForeColor = [System.Drawing.Color]::White; $lb.Font = New-Font 24 $true
  $lb.TextAlign = 'MiddleCenter'; $lb.SetBounds(10, 10, 640, 58)
  $ls = New-Object System.Windows.Forms.Label
  $ls.Text = $sub; $ls.ForeColor = [System.Drawing.Color]::White; $ls.Font = New-Font 11 $false
  $ls.TextAlign = 'MiddleCenter'; $ls.SetBounds(10, 70, 640, 32)
  $hd.Controls.Add($lb); $hd.Controls.Add($ls)
  $fm.Controls.Add($hd)
  $fm
}

function Show-Front($fm) {
  $fm.Show(); $fm.TopMost = $true; $fm.WindowState = 'Normal'; $fm.Activate(); $fm.BringToFront()
  [System.Media.SystemSounds]::Exclamation.Play()
}

function Close-Check { if ($script:checkForm -and -not $script:checkForm.IsDisposed) { $script:checkForm.Close() }; $script:checkForm = $null }
function Close-Alert { if ($script:alertForm -and -not $script:alertForm.IsDisposed) { $script:alertForm.Close() }; $script:alertForm = $null; $script:alertIds = '' }

function Show-Check($st) {
  if ($script:checkForm -and -not $script:checkForm.IsDisposed) { $script:checkForm.TopMost = $true; $script:checkForm.BringToFront(); return }
  $hrs = [math]::Round(([double]$st.checkEvery) / 60, 1)
  $who = [string]$st.name
  $fm = New-PopForm ('Govianu - 3-hour check for ' + $who) ([System.Drawing.Color]::FromArgb(217, 45, 32)) "GO UPDATE YOUR $hrs-HOUR CHECK" ('For ' + $who + ' - write what you did and what you will do next. It goes to HR.') 470
  $l1 = New-Object System.Windows.Forms.Label; $l1.Text = "What did you do in the last $hrs hours?"; $l1.Font = New-Font 11 $true; $l1.SetBounds(24, 126, 610, 24)
  $t1 = New-Object System.Windows.Forms.TextBox; $t1.Multiline = $true; $t1.MaxLength = 400; $t1.Font = New-Font 11 $false; $t1.ScrollBars = 'Vertical'; $t1.SetBounds(24, 152, 610, 82)
  $l2 = New-Object System.Windows.Forms.Label; $l2.Text = 'What will you do next?'; $l2.Font = New-Font 11 $true; $l2.SetBounds(24, 244, 610, 24)
  $t2 = New-Object System.Windows.Forms.TextBox; $t2.Multiline = $true; $t2.MaxLength = 400; $t2.Font = New-Font 11 $false; $t2.ScrollBars = 'Vertical'; $t2.SetBounds(24, 270, 610, 82)
  $er = New-Object System.Windows.Forms.Label; $er.ForeColor = [System.Drawing.Color]::FromArgb(217, 45, 32); $er.Font = New-Font 10 $false; $er.SetBounds(24, 358, 610, 40)
  $bs = New-Object System.Windows.Forms.Button; $bs.Text = 'Send'; $bs.Font = New-Font 12 $true; $bs.SetBounds(24, 404, 150, 44)
  $bs.BackColor = [System.Drawing.Color]::FromArgb(20, 32, 58); $bs.ForeColor = [System.Drawing.Color]::White; $bs.FlatStyle = 'Flat'
  $bl = New-Object System.Windows.Forms.Button; $bl.Text = 'Remind me in 10 min'; $bl.Font = New-Font 10 $false; $bl.SetBounds(454, 404, 180, 44)
  # not this person's laptop: unlink only this laptop and stop
  $bn = New-Object System.Windows.Forms.Button; $bn.Text = "Not $who - stop here"; $bn.Font = New-Font 10 $false; $bn.SetBounds(190, 404, 250, 44)
  $script:cWho = $who
  $bn.Add_Click({
    $r = [System.Windows.Forms.MessageBox]::Show(('These pop-ups on this laptop are for ' + $script:cWho + '. Stop them on this laptop?' + [Environment]::NewLine + 'Then get the helper again from your own My day.'), 'Govianu', 'YesNo', 'Question')
    if ($r -ne 'Yes') { return }
    try { [void](Invoke-Hub 'POST' 'forget' @{}) } catch {}
    try { Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) 'Govianu pop-ups.lnk') -Force -ErrorAction SilentlyContinue } catch {}
    try { Remove-Item -LiteralPath (Join-Path $Dir 'config.txt') -Force -ErrorAction SilentlyContinue } catch {}
    Close-Check; $tray.Visible = $false; [System.Windows.Forms.Application]::Exit()
  })
  $fm.Controls.AddRange(@($l1, $t1, $l2, $t2, $er, $bs, $bn, $bl))
  $fm.AcceptButton = $null
  $script:cDid = $t1; $script:cNext = $t2; $script:cErr = $er; $script:cSend = $bs
  $bs.Add_Click({
    $did = $script:cDid.Text.Trim(); $nx = $script:cNext.Text.Trim()
    if ($did.Length -lt 3) { $script:cErr.Text = 'Write what you did.'; return }
    if ($nx.Length -lt 3) { $script:cErr.Text = 'Write what you will do next.'; return }
    $script:cSend.Enabled = $false; $script:cErr.Text = 'Sending...'
    try { [void](Invoke-Hub 'POST' 'now' @{ did = $did; next = $nx }); Close-Check; $tray.ShowBalloonTip(3000, 'Govianu', 'Thanks - sent to HR', 'Info') }
    catch { $script:cErr.Text = Get-ErrText $_; $script:cSend.Enabled = $true }
  })
  $bl.Add_Click({ $script:snoozeUntil = (Get-Date).AddMinutes(10); Close-Check })
  $script:checkForm = $fm
  Show-Front $fm
  $t1.Focus() | Out-Null
}

function Show-Alerts($st) {
  $items = @($st.alerts)
  $ids = ($items | ForEach-Object { $_.id }) -join ','
  if ($script:alertForm -and -not $script:alertForm.IsDisposed -and $ids -eq $script:alertIds) { return }
  Close-Alert
  $n = $items.Count
  $big = if ($n -eq 1) { 'NEW LEAD ALERT' } else { "$n NEW LEAD ALERTS" }
  $sub = 'Also sent to your email' + $(if ($st.email) { ' (' + $st.email + ')' } else { '' }) + ' - please call them.'
  $fm = New-PopForm 'Govianu - new lead alert' ([System.Drawing.Color]::FromArgb(29, 78, 216)) $big $sub 520
  $tb = New-Object System.Windows.Forms.TextBox; $tb.Multiline = $true; $tb.ReadOnly = $true; $tb.ScrollBars = 'Vertical'
  # the people who assign: the newest caller nobody has yet can be given out right here, then WhatsApp opens with the card
  $asg = @($items | Where-Object { $_.assign } | Select-Object -Last 1)
  $team = @($st.team)
  $canAsg = ($asg.Count -gt 0 -and $team.Count -gt 0)
  $tb.Font = New-Font 10.5 $false; $tb.BackColor = [System.Drawing.Color]::FromArgb(245, 247, 250); $tb.SetBounds(24, 126, 610, $(if ($canAsg) { 250 } else { 316 }))
  $shown = @($items | Select-Object -Last 5); [array]::Reverse($shown)
  $tb.Text = (($shown | ForEach-Object { ([string]$_.text) -replace "`r?`n", "`r`n" }) -join "`r`n`r`n------------------------------`r`n`r`n")
  $ok = New-Object System.Windows.Forms.Button; $ok.Text = "OK, I'll call them"; $ok.Font = New-Font 12 $true; $ok.SetBounds(24, 456, 220, 44)
  $ok.BackColor = [System.Drawing.Color]::FromArgb(20, 32, 58); $ok.ForeColor = [System.Drawing.Color]::White; $ok.FlatStyle = 'Flat'
  $ok.Add_Click({ try { [void](Invoke-Hub 'POST' 'seen' @{}) } catch {}; Close-Alert })
  $fm.Controls.AddRange(@($tb, $ok))
  if ($canAsg) {
    $script:asgPhone = [string]$asg[0].phone; $script:asgEnq = [string]$asg[0].enq; $script:asgTeam = $team
    $lb = New-Object System.Windows.Forms.Label; $lb.Text = 'Give ' + [string]$asg[0].who + ' to:'; $lb.Font = New-Font 10.5 $true; $lb.SetBounds(24, 386, 610, 22)
    $script:asgBox = New-Object System.Windows.Forms.ComboBox; $script:asgBox.DropDownStyle = 'DropDownList'; $script:asgBox.Font = New-Font 11 $false; $script:asgBox.SetBounds(24, 410, 250, 30)
    foreach ($t in $team) { [void]$script:asgBox.Items.Add([string]$t.name) }
    $script:asgBtn = New-Object System.Windows.Forms.Button; $script:asgBtn.Text = 'Assign and send on WhatsApp'; $script:asgBtn.Font = New-Font 11 $true; $script:asgBtn.SetBounds(284, 408, 300, 34)
    $script:asgBtn.BackColor = [System.Drawing.Color]::FromArgb(27, 138, 85); $script:asgBtn.ForeColor = [System.Drawing.Color]::White; $script:asgBtn.FlatStyle = 'Flat'
    $script:asgBtn.Add_Click({
      $i = $script:asgBox.SelectedIndex
      if ($i -lt 0) { [void][System.Windows.Forms.MessageBox]::Show('Choose who to give it to.', 'Govianu'); return }
      $uid = [string]$script:asgTeam[$i].id; $script:asgBtn.Enabled = $false; $script:asgBtn.Text = 'Assigning...'
      try {
        $r = Invoke-Hub 'POST' 'assign' @{ phone = $script:asgPhone; uid = $uid; enq = $script:asgEnq }
        $script:asgBtn.Text = 'Given to ' + [string]$r.given
        $card = [string]$r.card
        if (-not $card) { $card = 'Given to ' + [string]$r.given + ': +' + $script:asgPhone }
        Start-Process ('https://wa.me/?text=' + [Uri]::EscapeDataString($card))
      } catch {
        $script:asgBtn.Enabled = $true; $script:asgBtn.Text = 'Assign and send on WhatsApp'
        [void][System.Windows.Forms.MessageBox]::Show((Get-ErrText $_), 'Govianu')
      }
    })
    $fm.Controls.AddRange(@($lb, $script:asgBox, $script:asgBtn))
  }
  $script:alertForm = $fm; $script:alertIds = $ids
  Show-Front $fm
  $tb.SelectionLength = 0
}

# a newer version on the dashboard: restart through start.vbs (start.ps1 downloads it) - at most every 30 minutes
$script:myVer = ''
try { $script:myVer = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash } catch {}
$script:updTried = [datetime]::MinValue
function Update-Self($st) {
  $v = [string]$st.ver
  if (-not $v -or -not $script:myVer -or $v -eq $script:myVer) { return $false }
  if ($script:checkForm -or ((Get-Date) - $script:updTried).TotalMinutes -lt 30) { return $false }
  $vbs = Join-Path $Dir 'start.vbs'
  if (-not (Test-Path -LiteralPath $vbs)) { return $false }
  $script:updTried = Get-Date
  try { $script:mutex.ReleaseMutex(); $script:mutex.Dispose() } catch {}
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + $vbs + '"')
  $tray.Visible = $false; [System.Windows.Forms.Application]::Exit()
  return $true
}

function Invoke-Tick {
  if ($script:busy) { return }
  $script:busy = $true
  try {
    $st = Invoke-Hub 'GET' 'state' $null
    $script:gone = $false
    if (Update-Self $st) { return }
    $tray.Text = ('Govianu pop-ups - ' + [string]$st.line).Substring(0, [math]::Min(63, ('Govianu pop-ups - ' + [string]$st.line).Length))
    $miState.Text = 'Govianu pop-ups are on - ' + [string]$st.name
    if ($st.checkDue -and (Get-Date) -ge $script:snoozeUntil) { Show-Check $st } elseif (-not $st.checkDue) { Close-Check }
    if (@($st.alerts).Count -gt 0) { Show-Alerts $st } else { Close-Alert }
  } catch {
    if ((Get-Status $_) -eq 401) {
      Close-Check; Close-Alert
      if (-not $script:gone) { $script:gone = $true; $tray.Text = 'Govianu pop-ups - switched off'; $tray.ShowBalloonTip(8000, 'Govianu pop-ups are off', 'This laptop was switched off on the dashboard. Get the helper again from My day to turn it back on.', 'Warning') }
    }
  } finally { $script:busy = $false }
}

$miOpen.Add_Click({ try { Start-Process (Get-Config).Base } catch {} })
$miCheck.Add_Click({ $script:snoozeUntil = Get-Date; Invoke-Tick })
$miQuit.Add_Click({ $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$miRemove.Add_Click({
  $r = [System.Windows.Forms.MessageBox]::Show('Remove Govianu pop-ups from this laptop?', 'Govianu', 'YesNo', 'Question')
  if ($r -ne 'Yes') { return }
  try { Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) 'Govianu pop-ups.lnk') -Force -ErrorAction SilentlyContinue } catch {}
  try { Remove-Item -LiteralPath (Join-Path $Dir 'config.txt') -Force -ErrorAction SilentlyContinue } catch {}
  $tray.Visible = $false; [System.Windows.Forms.Application]::Exit()
})
$tray.Add_DoubleClick({ $script:snoozeUntil = Get-Date; Invoke-Tick })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 60000
$timer.Add_Tick({ Invoke-Tick })
$timer.Start()

$first = New-Object System.Windows.Forms.Timer
$first.Interval = 3000
$first.Add_Tick({ $first.Stop(); Invoke-Tick })
$first.Start()

$tray.ShowBalloonTip(5000, 'Govianu pop-ups are on', 'The 3-hour check and new lead alerts will pop up here. Right-click the G near the clock for options.', 'Info')
$ctx = New-Object System.Windows.Forms.ApplicationContext
[System.Windows.Forms.Application]::Run($ctx)
$tray.Visible = $false
$tray.Dispose()
