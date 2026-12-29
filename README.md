<h1 align="center">Spotify Azan</h1>

<p align="center">
  Pause Spotify automatically for prayer.<br>
  <a href="https://github.com/spyisme/spotify-azan/releases/latest/download/SpotifyAzan.exe"><strong>Download for Windows</strong></a> · Windows 10/11 x64
</p>

<p align="center">
  <img src="docs/screenshots/modes.png" width="32.8%" alt="Choose Local or Connected mode">
  <img src="docs/screenshots/home.png" width="34.61%" alt="Next prayer and countdown">
  <img src="docs/screenshots/settings.png" width="29.6%" alt="Location, prayer timing and account settings">
</p>

Spotify pauses **1 minute before prayer** and resumes **5 minutes after** only if the app confirms the same device and audio output.

## Windows

- **Free · Local** works only on the Windows PC running Spotify Azan. Set your location and press **Start**.
- **Premium · Connected** works across all Spotify Connect devices signed in to the same Spotify account. Follow the sign-in and pairing steps.

Close the window to keep Spotify Azan running in the tray. Change modes or timing in **Settings**.

## Ubuntu · Server mode (Premium only)

Run Spotify Azan on an always-on server to control playback across all Spotify Connect devices on the same account. The Windows app can stay closed.

1. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard). Select **Web API**, add `http://127.0.0.1:8888/callback` as the redirect URI and copy the **Client ID**.
2. Install [Go 1.25+](https://go.dev/doc/install), then run these commands.

   ```bash
   sudo apt update && sudo apt install -y git python3 python3-venv
   git clone https://github.com/spyisme/spotify-azan.git
   cd spotify-azan
   sudo bash linux/setup.sh
   ```

3. Enter your Client ID and use the same Spotify account for both prompts. The service starts automatically.

To change the default location (Cairo, Egypt) or pause times, edit the [settings](linux/config.env.example) and restart the service.

```bash
sudo nano /opt/spotify-azan/config.env
sudo systemctl restart spotify-azan
```

## How it works

The Windows app (Rust) and Ubuntu service (Python) fetch daily prayer times from AlAdhan using your city, country, time zone and calculation method. They cache the schedule locally and check it every three seconds by default.

- **Windows Local** uses Windows media controls (GSMTC) to pause only the Spotify desktop session. Core Audio tracks the output carrying Spotify’s audio. A detected disconnect cancels automatic resume, even if you reconnect.
- **Windows Connected and Ubuntu Server** use the Spotify Web API to pause and resume playback. A paired, read-only Go observer watches Spotify Connect for changes to the active device and audio output during the pause.

**Spotify stays paused** if the app can’t verify the original device and output. It only resumes playback it paused itself.

![README views](https://visitor-badge.laobi.icu/badge?page_id=spyisme.spotify-azan&left_text=views)
