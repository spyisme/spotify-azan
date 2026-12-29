# Spotify Azan

Automatically pause Spotify **1 minute before prayer** and resume **5 minutes after**. If Spotify reports that your headphones disconnected, your device changed, or the output is unknown, playback stays paused.

You need **Spotify Premium** and one computer that stays on. Choose Windows or Ubuntu.

## Windows

[**Download SpotifyAzan.exe**](https://github.com/spyisme/spotify-azan/releases/latest/download/SpotifyAzan.exe) · Windows 10/11 x64

1. Choose your country and city.
2. Follow the app’s guide to create your Spotify app and copy the Client ID.
3. Sign in, then pair the same Spotify account.

The countdown starts automatically. Close the window to keep it running in the tray. Use **Settings** to change your location, pause times or account.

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
