# Windows helper for Harness2 setup. Checks WSL2 and runs setup-harness2.sh inside Linux.
# Double-click Setup-Harness2.bat, or run:  powershell -ExecutionPolicy Bypass -File tools\harness2\setup-harness2.ps1
# (Plain ASCII on purpose: Windows PowerShell 5.1 misreads other characters in files without a BOM.)
$ErrorActionPreference = 'Stop'

function Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host "`nX $text" -ForegroundColor Red; exit 1 }

Write-Host 'Harness2 setup helper for Windows (Riley - NovaForge)' -ForegroundColor White
Write-Host 'Harness2 only runs on Linux, so this uses WSL2 (Linux inside Windows).'

Step 'Checking for WSL'
if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
    Fail "WSL is not installed. Open PowerShell as Administrator, run:  wsl --install  then restart Windows and run this again."
}

# wsl --list prints UTF-16 text; remove the null characters before reading it.
$distros = @((wsl.exe --list --quiet) -replace "`0", '' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($distros.Count -eq 0) {
    Write-Host 'No Linux distribution is installed yet.' -ForegroundColor Yellow
    $answer = Read-Host 'Install Ubuntu now? This downloads about 500 MB and may ask you to restart. [y/N]'
    if ($answer -notmatch '^[Yy]') { Fail 'Ubuntu is required. Run:  wsl --install -d Ubuntu' }
    wsl.exe --install -d Ubuntu
    Write-Host "`nWhen Ubuntu finishes, create your Linux username and password, then run this helper again." -ForegroundColor Yellow
    exit 0
}
Write-Host "Found: $($distros -join ', ')"

Step 'Starting the Linux setup script'
$script = Join-Path $PSScriptRoot 'setup-harness2.sh'
if (-not (Test-Path $script)) { Fail "Could not find $script" }
$linuxPath = (wsl.exe -e wslpath -a "$script").Trim()
if (-not $linuxPath) { Fail 'Could not translate the script path for WSL.' }

# Strip Windows line endings (in case Git converted them), then run the script.
wsl.exe -e bash -c "sed 's/\r$//' '$linuxPath' > /tmp/setup-harness2.sh && bash /tmp/setup-harness2.sh"
if ($LASTEXITCODE -ne 0) { Fail 'Setup did not finish. Scroll up to see what went wrong, or read docs\HARNESS2.md.' }

Write-Host "`nDone. To use Harness2 later, open Ubuntu from the Start menu and run:" -ForegroundColor Green
Write-Host '  cd ~/harness2 && source .venv/bin/activate'
