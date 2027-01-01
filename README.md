<h1 align="center">Spotify Azan</h1>

<p align="center">
  Pause Spotify automatically for prayer.<br>
  <a href="https://github.com/spyisme/spotify-azan/releases/latest/download/SpotifyAzan.exe"><strong>Download for Windows</strong></a> · Windows 10/11 x64
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/spyisme/spotify-azan"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a><br>
  Cloudflare builds install the latest published Worker and try to enable daily updates. <a href="cloudflare/README.md#worker-updates">Review permissions and opt out</a><br>
  $0/month on Cloudflare Free · Spotify Premium required · <a href="cloudflare/README.md#cloudflare-free-plan-usage">See estimated usage</a>
</p>

<p align="center">
  <img src="docs/screenshots/modes.png" width="32.8%" alt="Choose Local or Connected mode">
  <img src="docs/screenshots/home.png" width="34.61%" alt="Next prayer and countdown">
  <img src="docs/screenshots/settings.png" width="29.6%" alt="Location, prayer timing and account settings">
</p>

Spotify pauses **1 minute before prayer** by default. Windows and Ubuntu can resume **5 minutes after** if the device and audio output stay the same.

## Windows

- **Free · Local** works only on the Windows PC running Spotify Azan. Set your location and press **Start**.
- **Premium · Connected** works across all Spotify Connect devices signed in to the same Spotify account. Follow the sign-in and pairing steps.

Close the window to keep Spotify Azan running in the tray. Change modes or timing in **Settings**.

## Cloudflare · Serverless (Premium only)

**Expected Cloudflare cost is $0/month.** With five daily prayers and ten dashboard visits, one installation should use about 0.05% of your daily Worker requests and 0.03% of your D1 writes. With auto-resume enabled, estimated D1 writes rise to 0.12%. [See the full breakdown](cloudflare/README.md#cloudflare-free-plan-usage).

1. Deploy with `npm run deploy` and open your Worker URL.
2. Sign in through Cloudflare and follow the Spotify setup steps. By default, all members of your Cloudflare account can control playback. [Restrict access](cloudflare/README.md#first-setup) on shared accounts.
3. Check your player, confirm your location and select **Finish setup**. Scheduling is checked by default. Home shows the next prayer.

**Manual resume is the default.** Optional auto-resume checks the Spotify device once a minute. It cannot detect unplugged headphones, so music could resume on speakers. [Setup and limitations](cloudflare/README.md)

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

### Prayer scheduling

All versions cache daily prayer times from AlAdhan using your city, country, time zone and calculation method. The [Windows app](windows/src/schedule.rs) and [Ubuntu service](app/azan.py) check the schedule every three seconds by default. The [Cloudflare Worker](cloudflare/schedule.js) wakes five minutes before each prayer to recheck the APIs, then at your chosen pause time.

### Free · Windows Local

[Local mode](windows/src/local.rs) uses Windows media controls (GSMTC) to find a single Spotify desktop session. It sends explicit `TryPauseAsync` and `TryPlayAsync` commands to that session, so a browser or another media player keeps playing.

Windows Core Audio matches Spotify’s process to its audio stream and output device. During the pause, the app listens for session changes, output switches and disconnects. Unplugging and reconnecting the same headphones still cancels resume if Windows reports the disconnect.

### Premium · Windows Connected and Ubuntu Server

Spotify Azan signs in using OAuth 2.0 with PKCE. It reads the active playback device from `GET /v1/me/player` and targets that device ID with the Spotify Web API’s pause and play commands.

The playback device can stay the same while its audio output changes. For example, your phone can switch from earbuds to its speaker. A paired, read-only [Go observer](connect/main.go) watches Spotify Connect updates and compares the active device ID and its `AudioOutputDeviceInfo` with the original values. It requests a fresh snapshot before resume.

### When do Windows and Ubuntu resume?

Only if Spotify Azan paused active playback, Spotify is still paused, and the original device and output remain verified. A detected change, lost connection or app restart cancels automatic resume. The app also skips resume if it misses the 30-second window after the scheduled restart time.

![README views](https://visitor-badge.laobi.icu/badge?page_id=spyisme.spotify-azan&left_text=views)
