Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$settingsPath = Join-Path $root 'settings.js'
$keysPath     = Join-Path $root 'keys.json'
$launcherCfg  = Join-Path $root 'launcher_config.json'

# Load saved launcher config (proxy, etc.)
$lcfg = @{ proxy = '' }
if (Test-Path $launcherCfg) {
    try {
        $j = Get-Content $launcherCfg -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($j.proxy) { $lcfg.proxy = [string]$j.proxy }
    } catch {}
}

# Read current settings.js values
$curHost = 'localhost'; $curPort = '-1'; $curVer = '1.21.6'
if (Test-Path $settingsPath) {
    $raw = Get-Content $settingsPath -Raw -Encoding UTF8
    if ($raw -match '"host"\s*:\s*"([^"]*)"') { $curHost = $Matches[1] }
    if ($raw -match '"port"\s*:\s*(-?\d+)')   { $curPort = $Matches[1] }
    if ($raw -match '"minecraft_version"\s*:\s*"([^"]*)"') { $curVer = $Matches[1] }
}

# Read current keys.json
$curGroq = ''; $curOR = ''; $curOA = ''; $curGem = ''
if (Test-Path $keysPath) {
    try {
        $kj = Get-Content $keysPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($kj.GROQ_API_KEY)       { $curGroq = [string]$kj.GROQ_API_KEY }
        if ($kj.OPENROUTER_API_KEY) { $curOR   = [string]$kj.OPENROUTER_API_KEY }
        if ($kj.OPENAI_API_KEY)     { $curOA   = [string]$kj.OPENAI_API_KEY }
        if ($kj.GEMINI_API_KEY)     { $curGem  = [string]$kj.GEMINI_API_KEY }
    } catch {}
}
$curSecond = if ($curOR) { $curOR } else { $curOA }

# Dark theme palette
$bg    = [Drawing.Color]::FromArgb(12, 14, 18)
$card  = [Drawing.Color]::FromArgb(24, 28, 36)
$fg    = [Drawing.Color]::FromArgb(240, 244, 250)
$muted = [Drawing.Color]::FromArgb(145, 155, 172)
$green = [Drawing.Color]::FromArgb(34, 197, 94)
$red   = [Drawing.Color]::FromArgb(239, 68, 68)
$blue  = [Drawing.Color]::FromArgb(59, 130, 246)

$form = New-Object Windows.Forms.Form
$form.Text = 'HorizonBot Launcher'
$form.Size = New-Object Drawing.Size(460, 490)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.BackColor = $bg
$form.ForeColor = $fg
$form.Font = New-Object Drawing.Font('Segoe UI', 9.5)

function Add-Field($label, $val, $y, $isPass = $false) {
    $lbl = New-Object Windows.Forms.Label
    $lbl.Text = $label
    $lbl.Location = New-Object Drawing.Point(20, $y)
    $lbl.Size = New-Object Drawing.Size(400, 18)
    $lbl.ForeColor = $muted
    $form.Controls.Add($lbl)

    $tb = New-Object Windows.Forms.TextBox
    $tb.Text = $val
    $tb.Location = New-Object Drawing.Point(20, ($y + 20))
    $tb.Size = New-Object Drawing.Size(404, 24)
    $tb.BackColor = $card
    $tb.ForeColor = $fg
    $tb.BorderStyle = 'FixedSingle'
    if ($isPass) { $tb.UseSystemPasswordChar = $true }
    $form.Controls.Add($tb)
    return $tb
}

$tbHost  = Add-Field 'Horizon / Server Host (default: localhost)' $curHost 14
$tbPort  = Add-Field 'Port (-1 = auto-detect Horizon Launcher LAN world)' $curPort 64
$tbVer   = Add-Field 'Protocol Version (e.g. 1.21.6 for Horizon 26.3+)' $curVer 114
$tbProxy = Add-Field 'Proxy URL (optional, e.g. http://127.0.0.1:10808 or socks5://...)' $lcfg.proxy 164
$tbGroq  = Add-Field 'GROQ_API_KEY (optional)' $curGroq 214 $true
$tbOR    = Add-Field 'OPENROUTER_API_KEY / OPENAI_API_KEY (optional)' $curSecond 264 $true
$tbGem   = Add-Field 'GEMINI_API_KEY (optional)' $curGem 314 $true

$lblStatus = New-Object Windows.Forms.Label
$lblStatus.Text = 'Status: Stopped'
$lblStatus.Location = New-Object Drawing.Point(20, 370)
$lblStatus.Size = New-Object Drawing.Size(404, 20)
$lblStatus.ForeColor = $muted
$form.Controls.Add($lblStatus)

$btnSave = New-Object Windows.Forms.Button
$btnSave.Text = 'Save'
$btnSave.Location = New-Object Drawing.Point(20, 400)
$btnSave.Size = New-Object Drawing.Size(120, 36)
$btnSave.FlatStyle = 'Flat'
$btnSave.BackColor = $blue
$btnSave.ForeColor = [Drawing.Color]::White
$form.Controls.Add($btnSave)

$btnStart = New-Object Windows.Forms.Button
$btnStart.Text = 'Start Bot'
$btnStart.Location = New-Object Drawing.Point(155, 400)
$btnStart.Size = New-Object Drawing.Size(130, 36)
$btnStart.FlatStyle = 'Flat'
$btnStart.BackColor = $green
$btnStart.ForeColor = [Drawing.Color]::Black
$form.Controls.Add($btnStart)

$btnStop = New-Object Windows.Forms.Button
$btnStop.Text = 'Stop Bot'
$btnStop.Location = New-Object Drawing.Point(300, 400)
$btnStop.Size = New-Object Drawing.Size(124, 36)
$btnStop.FlatStyle = 'Flat'
$btnStop.BackColor = $red
$btnStop.ForeColor = [Drawing.Color]::White
$btnStop.Enabled = $false
$form.Controls.Add($btnStop)

$script:botProc = $null

function Save-Settings {
    if (Test-Path $settingsPath) {
        $s = Get-Content $settingsPath -Raw -Encoding UTF8
        $s = $s -replace '"host"\s*:\s*"[^"]*"', "`"host`": `"$($tbHost.Text.Trim())`""
        $s = $s -replace '"port"\s*:\s*-?\d+', "`"port`": $($tbPort.Text.Trim())"
        $s = $s -replace '"minecraft_version"\s*:\s*"[^"]*"', "`"minecraft_version`": `"$($tbVer.Text.Trim())`""
        Set-Content -Path $settingsPath -Value $s -Encoding UTF8
    }
    @{ proxy = $tbProxy.Text.Trim() } | ConvertTo-Json | Set-Content -Path $launcherCfg -Encoding UTF8
    $keys = @{}
    if ($tbGroq.Text.Trim()) { $keys['GROQ_API_KEY'] = $tbGroq.Text.Trim() }
    $k2 = $tbOR.Text.Trim()
    if ($k2) {
        if ($k2.StartsWith('sk-or-')) { $keys['OPENROUTER_API_KEY'] = $k2 }
        else { $keys['OPENAI_API_KEY'] = $k2 }
    }
    if ($tbGem.Text.Trim())  { $keys['GEMINI_API_KEY'] = $tbGem.Text.Trim() }
    if ($keys.Count -gt 0) {
        $keys | ConvertTo-Json -Depth 4 | Set-Content -Path $keysPath -Encoding UTF8
    }
    $lblStatus.Text = 'Status: Settings saved'
}

$btnSave.Add_Click({ Save-Settings })

$btnStart.Add_Click({
    Save-Settings
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = 'node'
    $psi.Arguments = 'main.js'
    $psi.WorkingDirectory = $root
    $psi.UseShellExecute = $false
    $p = $tbProxy.Text.Trim()
    if ($p) {
        $psi.EnvironmentVariables['HTTP_PROXY']  = $p
        $psi.EnvironmentVariables['HTTPS_PROXY'] = $p
        $psi.EnvironmentVariables['ALL_PROXY']   = $p
    }
    try {
        $script:botProc = [Diagnostics.Process]::Start($psi)
        $lblStatus.Text = "Status: Running (PID $($script:botProc.Id))"
        $lblStatus.ForeColor = $green
        $btnStart.Enabled = $false
        $btnStop.Enabled = $true
    } catch {
        $lblStatus.Text = "Error: $($_.Exception.Message)"
        $lblStatus.ForeColor = $red
    }
})

$btnStop.Add_Click({
    if ($script:botProc -and -not $script:botProc.HasExited) {
        try { $script:botProc.Kill() } catch {}
    }
    $script:botProc = $null
    $lblStatus.Text = 'Status: Stopped'
    $lblStatus.ForeColor = $muted
    $btnStart.Enabled = $true
    $btnStop.Enabled = $false
})

$form.Add_FormClosing({
    if ($script:botProc -and -not $script:botProc.HasExited) {
        try { $script:botProc.Kill() } catch {}
    }
})

[void]$form.ShowDialog()
