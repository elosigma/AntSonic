param([string]$InstallDir = $PSScriptRoot)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

function Find-Python311 {
    $candidates = @(
        "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
        "$env:ProgramFiles\Python311\python.exe",
        "${env:ProgramFiles(x86)}\Python311\python.exe"
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pyCmd -and $pyCmd.Source -and ($pyCmd.Source -notmatch "WindowsApps")) {
        return $pyCmd.Source
    }
    return $null
}

$py = Find-Python311
if (-not $py) {
    $bundledPy = Join-Path $InstallDir "_offline_python\python-3.11.9-amd64.exe"
    if (Test-Path $bundledPy) {
        Start-Process -FilePath $bundledPy -ArgumentList "/quiet InstallAllUsers=0 PrependPath=1 Include_pip=1 Include_tcltk=1" -Wait
        $py = Find-Python311
    }
}

if ($py) {
    $venvDir = Join-Path $InstallDir ".venv_core"
    $venvPy = Join-Path $venvDir "Scripts\python.exe"
    if (-not (Test-Path $venvPy)) {
        & $py -m venv $venvDir 2>$null
    }
    if (Test-Path $venvPy) {
        $wheels = Join-Path $InstallDir "_offline_wheels"
        if (Test-Path $wheels) {
            & $venvPy -m pip install --no-index --find-links $wheels numpy sounddevice pyaudiowpatch pywebview imageio-ffmpeg --quiet 2>$null
        }
    }
}
exit 0
