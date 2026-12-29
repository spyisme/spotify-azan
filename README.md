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

### Get started

- **Free** · Choose **Local** to control Spotify on this PC. Set your location and press **Start**.
- **Premium** · Choose **Connected** to control Spotify across devices. Follow the sign-in and pairing steps.

Close the window to keep Spotify Azan running in the tray. Change modes or timing in **Settings**.

<details>
<summary><strong>Ubuntu setup · Premium</strong></summary>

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

</details>

![README views](https://visitor-badge.laobi.icu/badge?page_id=spyisme.spotify-azan&left_text=views)
