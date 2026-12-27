#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
app=/opt/spotify-azan
user=spotifyazan
if [[ $EUID != 0 ]]; then echo "Run sudo bash setup.sh"; exit 1; fi
if [[ ! -x ./azan-connect ]]; then
    command -v go >/dev/null || { echo "Use the Linux bundle or install Go 1.25+ first"; exit 1; }
    CGO_ENABLED=0 go build -trimpath -o azan-connect .
fi
if ! getent passwd "$user" >/dev/null; then
    useradd --system --user-group --home-dir "$app" --shell /usr/sbin/nologin "$user"
fi
install -d -m 755 "$app"
install -d -m 700 -o "$user" -g "$user" "$app/data"
if [[ ! -f "$app/config.env" ]]; then
    install -m 640 -g "$user" config.env.example "$app/config.env"
fi
if ! grep -Eq '^SPOTIFY_CLIENT_ID=[^[:space:]]+' "$app/config.env"; then
    read -rp 'Spotify app Client ID: ' client
    [[ $client =~ ^[a-zA-Z0-9]+$ ]] || exit 1
    sed -i "s/^SPOTIFY_CLIENT_ID=.*/SPOTIFY_CLIENT_ID=$client/" "$app/config.env"
fi
if [[ ! . -ef "$app" ]]; then
    install -m 644 azan.py requirements.txt spotify-azan.service README.md "$app/"
    install -m 755 azan-connect "$app/"
fi
cd "$app"
python3 -m venv .venv
.venv/bin/pip install -q -r requirements.txt
run_azan() { runuser -u "$user" -- "$app/.venv/bin/python" "$app/azan.py" "$1"; }
if [[ ! -s data/tokens.json ]]; then run_azan auth; fi
if [[ ! -s data/connect.json ]]; then run_azan pair; fi
run_azan times
install -m 644 spotify-azan.service /etc/systemd/system/spotify-azan.service
systemctl daemon-reload
systemctl enable spotify-azan.service
systemctl restart spotify-azan.service
systemctl is-active spotify-azan.service
