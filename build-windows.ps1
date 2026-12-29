$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$env:CGO_ENABLED = '0'
go build -trimpath -ldflags '-s -w' -o azan-connect.exe .
if ($LASTEXITCODE) { throw 'Connect build failed' }
python -m PyInstaller --noconfirm --clean --onefile --windowed --name SpotifyAzan --icon azan.ico --add-data "azan.ico;." --add-binary "azan-connect.exe;." --collect-data tzdata --hidden-import pystray._win32 --exclude-module numpy --exclude-module matplotlib tray.py
if ($LASTEXITCODE) { throw 'App build failed' }
Get-FileHash .\dist\SpotifyAzan.exe
