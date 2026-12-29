$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$env:CGO_ENABLED = '0'
New-Item -Type Directory -Force build | Out-Null
go -C connect build -trimpath -ldflags '-s -w' -o ../build/azan-connect.exe .
if ($LASTEXITCODE) { throw 'Connect build failed' }
python -m PyInstaller --noconfirm --clean --onefile --windowed --name SpotifyAzan --paths . --icon windows/azan.ico --add-data "windows/azan.ico;." --add-binary "build/azan-connect.exe;." --collect-submodules winrt --collect-data winrt --exclude-module winrt.windows.media.playback --exclude-module winrt.windows.media.core --collect-data tzdata --hidden-import tzdata.zoneinfo --exclude-module PyQt6 --exclude-module tkinter --exclude-module numpy --exclude-module matplotlib windows/tray.py
if ($LASTEXITCODE) { throw 'App build failed' }
Move-Item -Force -LiteralPath SpotifyAzan.spec -Destination build/SpotifyAzan.spec
Get-FileHash .\dist\SpotifyAzan.exe
