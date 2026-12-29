# Spotify Azan

Spotify pauses **1 minute before prayer** and can resume **5 minutes after**. If the device or audio output changes, or the app can’t verify it, Spotify stays paused.

[**Download SpotifyAzan.exe**](https://github.com/spyisme/spotify-azan/releases/latest/download/SpotifyAzan.exe) · Windows 10/11 x64

<p align="center">
  <img src="docs/screenshots/modes.png" width="32.8%" alt="Choose Local or Connected mode">
  <img src="docs/screenshots/home.png" width="34.61%" alt="Next prayer and countdown">
  <img src="docs/screenshots/settings.png" width="29.6%" alt="Location, prayer timing and account settings">
</p>

| Choose a mode | Where it plays | Setup |
| --- | --- | --- |
| **Free · Local** | Spotify desktop app on this PC | Choose your location and press **Start** |
| **Premium · Connected** | Phones, computers and Spotify Connect devices | Follow the sign-in and pairing steps |

Switch modes in **Settings**. Close the window to keep the app running in the Windows tray.

## Ubuntu · Premium only

Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard). Select **Web API**, add `http://127.0.0.1:8888/callback` as the redirect URI and copy the **Client ID**.

```bash
sudo apt update && sudo apt install -y git python3 python3-venv golang-go
git clone https://github.com/spyisme/spotify-azan.git
cd spotify-azan
sudo bash linux/setup.sh
```

Use [Go 1.25+](https://go.dev/doc/install). Enter your Client ID and follow both Spotify prompts with the same account. The installer starts the service automatically.

To change the default location (Cairo, Egypt) or pause times, edit [these settings](linux/config.env.example) on your server.

```bash
cd /opt/spotify-azan
sudo nano config.env
sudo systemctl restart spotify-azan
```

![README views](https://visitor-badge.laobi.icu/badge?page_id=spyisme.spotify-azan&left_text=views)
