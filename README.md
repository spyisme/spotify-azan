# Spotify Azan

![README views](https://visitor-badge.laobi.icu/badge?page_id=spyisme.spotify-azan&left_text=views)

One Linux service pauses Spotify around prayer times. With the defaults, a
12:00 prayer means a pause at about 11:59 and one resume attempt at 12:05.
Playback that was already paused stays paused. No phone app is required.

## Install on Ubuntu

Use Spotify Premium and an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
Enable the Web API, save the redirect URI `http://127.0.0.1:8888/callback`
and copy the Client ID. You do not need a client secret.

1. Copy the Linux archive to the server. Use `amd64` for Intel/AMD or
   `arm64` for a 64-bit ARM server. For a remote server, open your SSH session
   with `ssh -L 8888:127.0.0.1:8888 user@server` so the browser callback reaches it.
2. Run these commands in the folder containing the archive. Change the archive
   name for ARM.

```bash
sudo apt update && sudo apt install -y python3 python3-venv
tar -xzf spotify-azan-linux-amd64.tar.gz
cd spotify-azan
sudo bash setup.sh
```

3. Enter your Client ID. Open the printed browser link to authorize playback,
   then enter the pairing code at [Spotify Pair](https://spotify.com/pair)
   for output monitoring. Use **the same Spotify account** both times.

The installer creates `/opt/spotify-azan`, a dedicated user and one
`spotify-azan.service`. It prints today's prayer times and starts the service.
Re-running setup preserves the installed settings and saved logins.
For a source checkout, run `CGO_ENABLED=0 go build -o azan-connect .` with
Go 1.25+ before setup instead of extracting an archive.

## Settings

Edit `sudoedit /opt/spotify-azan/config.env`, then run
`sudo systemctl restart spotify-azan`. Use one setting per line.

| Setting | Default | Purpose |
|---|---|---|
| CITY, COUNTRY | Cairo, Egypt | AlAdhan location |
| TIMEZONE | Africa/Cairo | Local clock, including daylight saving |
| METHOD | 5 | AlAdhan calculation method |
| PRAYERS | Fajr,Dhuhr,Asr,Maghrib,Isha | Remove any prayers you want to skip |
| PAUSE_BEFORE_MINUTES | 1 | Minutes before the prayer |
| RESUME_AFTER_MINUTES | 5 | Minutes after the prayer |
| CHECK_SECONDS | 3 | Playback check interval during the pause |
| CONNECT_TIMEOUT_SECONDS | 10 | Maximum wait for each output check |

For optional notifications, set `WHATSAPP_TO`, `WHATSAPP_API_KEY` and, if
needed, `WHATSAPP_PASSWORD`. Check `WHATSAPP_API_URL` before enabling it.
Keep `config.env` and `data/` private. The latter holds both Spotify logins.

### WhatsApp login reminders

With WhatsApp enabled, the service checks both logins every six hours outside
prayer pauses. Set `AUTH_WARN_DAYS` to choose how many days ahead to start
reminders (default 7). New Web API authorizations record the date automatically.
For older logins, set `WEB_AUTH_DATE=YYYY-MM-DD` to the original sign-in date.
The estimate uses [Spotify's 180-day refresh lifetime](https://developer.spotify.com/personal/documentation/web-api/concepts/refresh-tokens).
Routine access-token refreshes do not reset it.

A rejected refresh token triggers a separate alert. Connect has no known
expiry date, so its alert is triggered by a missing or rejected pairing.
Repeated alerts for the same issue are limited to one per day. To renew,
open the SSH tunnel described above for Web API access and run the relevant
command on the server.

```bash
cd /opt/spotify-azan
sudo -u spotifyazan .venv/bin/python azan.py auth   # Web API
sudo -u spotifyazan .venv/bin/python azan.py pair   # Connect
```

## Check the service

```bash
sudo systemctl status spotify-azan
sudo journalctl -u spotify-azan -n 40 --no-pager
cd /opt/spotify-azan
sudo -u spotifyazan .venv/bin/python azan.py times
sudo -u spotifyazan .venv/bin/python azan.py check-output
```

Run the last command while playing music outside a prayer window. To test
actual playback, use `test-pause` in place of `check-output`. It pauses for
five seconds. Try once with the output unchanged, then again disconnecting
the headset during the pause. The second test should leave Spotify paused.
To renew a login, use `auth` for the Web API or `pair` for Connect.

## When Spotify stays paused

Python checks the active Spotify device. A hidden Go observer watches Connect
during the pause. Resume requires the original player, a named output with
a recognized type or headphone/speaker category, a pause event and a matching
fresh Connect snapshot. A reported disconnect, even followed by a reconnect,
a player switch, an observer failure or a service restart cancels resume.
Starting playback again during the window causes another pause and cancels
automatic resume. Spotify requests and network checks can delay the schedule.

Connect is an unofficial interface. The checks depend on what each client
reports. Identically named devices, missed events and changes after the last
check can escape detection. A Redmi phone reported Bluetooth disconnection
while paused. Windows reported Realtek headphone reconnection while paused.
USB and car Bluetooth still need device tests.
