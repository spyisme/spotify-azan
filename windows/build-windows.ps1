$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$env:CGO_ENABLED = '0'
New-Item -Type Directory -Force build, dist | Out-Null
go -C connect build -trimpath -ldflags '-s -w' -o ../build/azan-connect.exe .
if ($LASTEXITCODE) { throw 'Connect build failed' }
cargo build --release --locked --manifest-path windows/Cargo.toml
if ($LASTEXITCODE) { throw 'Windows build failed' }
$exe = Get-Item windows/target/release/spotify-azan.exe
if ($exe.Length -ge 15000000) { throw 'Windows app exceeds 15 MB' }
Copy-Item -LiteralPath $exe.FullName -Destination dist/SpotifyAzan.exe -Force
Write-Output "SpotifyAzan.exe ($($exe.Length) bytes)"
Get-FileHash .\dist\SpotifyAzan.exe
