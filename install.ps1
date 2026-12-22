$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host "=============================================" -ForegroundColor Cyan
Write-Host "   HorizonBot (Mindcraft-CE) Setup Wizard    " -ForegroundColor Cyan
Write-Host "=============================================" -ForegroundColor Cyan
Write-Host ""

# 1. Check Node.js >= 22
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host "[!] Node.js 22+ is required." -ForegroundColor Yellow
    $ans = Read-Host "Install Node.js LTS via winget now? (Y/n)"
    if ($ans -eq '' -or $ans -match '^[YyДд]') {
        winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
        Write-Host "[i] Restart this installer after Node.js finishes installing." -ForegroundColor Green
        exit 0
    } else {
        Write-Host "Download Node.js 22+ from https://nodejs.org/ and re-run Install-HorizonBot.bat" -ForegroundColor Red
        exit 1
    }
}
Write-Host "[OK] Node.js: $(node -v)" -ForegroundColor Green

# 2. Install dependencies & apply Mineflayer Horizon patch
if (-not (Test-Path "$root\node_modules")) {
    Write-Host "[*] Installing dependencies (npm install)..." -ForegroundColor Cyan
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
} else {
    Write-Host "[OK] node_modules already installed." -ForegroundColor Green
}

# 3. Interactive configuration
Write-Host ""
Write-Host "--- Connection Settings (Horizon Launcher) ---" -ForegroundColor Cyan
$hostAddr = Read-Host "Server host [localhost]"
if ([string]::IsNullOrWhiteSpace($hostAddr)) { $hostAddr = "localhost" }

$portStr = Read-Host "Server port (-1 = auto-detect Horizon Launcher LAN world) [-1]"
if ([string]::IsNullOrWhiteSpace($portStr)) { $portStr = "-1" }

$mcVer = Read-Host "Protocol version (default 1.21.6 for Horizon 26.3+) [1.21.6]"
if ([string]::IsNullOrWhiteSpace($mcVer)) { $mcVer = "1.21.6" }

# Update settings.js host/port/version cleanly
$settingsPath = Join-Path $root 'settings.js'
$s = Get-Content $settingsPath -Raw -Encoding UTF8
$s = $s -replace '"minecraft_version"\s*:\s*"[^"]*"', "`"minecraft_version`": `"$mcVer`""
$s = $s -replace '"host"\s*:\s*"[^"]*"', "`"host`": `"$hostAddr`""
$s = $s -replace '"port"\s*:\s*-?\d+', "`"port`": $portStr"
Set-Content -Path $settingsPath -Value $s -Encoding UTF8
Write-Host "[OK] Updated settings.js ($hostAddr : $portStr, v$mcVer)" -ForegroundColor Green

# 4. Optional LLM API Key
Write-Host ""
Write-Host "--- Optional AI / LLM Key (press Enter to skip) ---" -ForegroundColor Cyan
Write-Host "Supported: Groq (GROQ_API_KEY), OpenRouter (OPENROUTER_API_KEY), OpenAI (OPENAI_API_KEY), Gemini (GEMINI_API_KEY)"
$groqKey = Read-Host "GROQ_API_KEY (optional)"
$orKey   = Read-Host "OPENROUTER_API_KEY (optional)"
$oaKey   = Read-Host "OPENAI_API_KEY (optional)"

$keysPath = Join-Path $root 'keys.json'
$keys = @{}
if (Test-Path $keysPath) {
    try { $keys = Get-Content $keysPath -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable } catch {}
}
if ($groqKey) { $keys['GROQ_API_KEY'] = $groqKey }
if ($orKey)   { $keys['OPENROUTER_API_KEY'] = $orKey }
if ($oaKey)   { $keys['OPENAI_API_KEY'] = $oaKey }
if ($keys.Count -gt 0) {
    $keys | ConvertTo-Json -Depth 4 | Set-Content -Path $keysPath -Encoding UTF8
    Write-Host "[OK] Saved API keys to keys.json (local only, gitignored)." -ForegroundColor Green
}

# 5. Desktop shortcut
try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut((Join-Path $desktop 'HorizonBot.lnk'))
    $sc.TargetPath = Join-Path $root 'Start-HorizonBot.bat'
    $sc.WorkingDirectory = $root
    $sc.Description = 'Launch HorizonBot (Autonomous Minecraft / Horizon AI Bot)'
    $sc.Save()
    Write-Host "[OK] Created Desktop shortcut: HorizonBot.lnk" -ForegroundColor Green
} catch {
    Write-Host "[!] Could not create Desktop shortcut: $_" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Setup complete!" -ForegroundColor Green
Write-Host "How to use with official Horizon Launcher:" -ForegroundColor Cyan
Write-Host "  1. Open your world in Horizon Launcher -> Pause -> Open to LAN."
Write-Host "  2. Launch HorizonBot from Desktop (or Start-HorizonBot.bat)."
Write-Host "  3. Talk to the bot in game chat (e.g. 'follow me', 'mine 10 iron', 'build a house')."
