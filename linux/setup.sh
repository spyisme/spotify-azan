#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
app=/opt/spotify-azan
user=spotifyazan
if [[ $EUID != 0 ]]; then echo "Run sudo bash linux/setup.sh"; exit 1; fi
command -v go >/dev/null || { echo "Install Go 1.25+ first"; exit 1; }
mkdir -p build
CGO_ENABLED=0 go -C connect build -trimpath -o ../build/azan-connect .
if ! getent passwd "$user" >/dev/null; then
    useradd --system --user-group --home-dir "$app" --shell /usr/sbin/nologin "$user"
fi
install -d -m 755 "$app"
install -d -m 700 -o "$user" -g "$user" "$app/data"
if [[ ! -f "$app/config.env" ]]; then
    install -m 640 -g "$user" linux/config.env.example "$app/config.env"
fi
if ! grep -Eq '^SPOTIFY_CLIENT_ID=[^[:space:]]+' "$app/config.env"; then
    read -rp 'Spotify app Client ID: ' client
    [[ $client =~ ^[a-zA-Z0-9]+$ ]] || exit 1
    sed -i "s/^SPOTIFY_CLIENT_ID=.*/SPOTIFY_CLIENT_ID=$client/" "$app/config.env"
fi
install -m 644 app/azan.py app/requirements.txt linux/spotify-azan.service "$app/"
if [[ ! . -ef "$app" ]]; then
    install -m 644 README.md "$app/"
fi
install -m 755 build/azan-connect "$app/"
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
