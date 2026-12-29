# Spotify Azan

Automatically pause Spotify **1 minute before prayer** and resume **5 minutes after**. If Spotify reports that your headphones disconnected, your device changed, or the output is unknown, playback stays paused.

<p align="center">
  <img src="docs/screenshots/home.png" width="43%" alt="Next prayer and countdown">
  <img src="docs/screenshots/settings.png" width="43%" alt="Location, prayer timing and account settings">
</p>

| Mode | Where it works | Setup |
| --- | --- | --- |
| Premium · Connected | Windows and Ubuntu, across Spotify Connect devices | Client ID, sign-in and pairing |
| Free · Local | Windows desktop app only | In testing, not in v1.1 |

## Windows

[**Download SpotifyAzan.exe**](https://github.com/spyisme/spotify-azan/releases/latest/download/SpotifyAzan.exe) · Windows 10/11 x64

Choose your location and follow the Spotify prompts. Close the window to keep the app running in the tray.

## Ubuntu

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
