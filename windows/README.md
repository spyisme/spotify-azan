# Windows build

Install Rust stable for x64 MSVC, Visual Studio C++ Build Tools with the Windows SDK, and Go 1.25 or newer. Run these commands from the repository root in PowerShell.

```powershell
.\windows\build-windows.ps1
cargo test --release --locked --manifest-path windows/Cargo.toml
go -C connect test ./...
```

The build produces `dist/SpotifyAzan.exe` and enforces a 15,000,000-byte limit. The HTML interface runs in Microsoft Edge WebView2. Install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) if Windows doesn't already have it.

Rust handles the tray, settings, prayer schedule, Spotify Web API, Windows media controls and audio monitoring. Premium extracts the embedded Go observer to a temporary folder. Local mode never starts it. The app keeps the existing profile in `%LOCALAPPDATA%\SpotifyAzan`.

## Read-only checks

- `--check-build` loads prayer times and checks that the bundled helper can start.
- `--check-local` checks the Spotify session and subscribes to audio changes without sending playback commands. Exit code 0 means verified, 2 means no Spotify session, 3 means unverified output and 1 indicates a diagnostic error.

Before releasing, check both account types. During a scheduled pause, switch outputs, unplug and reconnect a headset, and change playback devices. Each must prevent automatic resume. Confirm unchanged playback resumes once, and that other media apps keep playing.
