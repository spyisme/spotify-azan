#!/usr/bin/env python3
"""Spotify Azan pauser. Run `python azan.py auth` once, then `python azan.py run`."""
import argparse
import base64
import datetime as dt
import hashlib
import json
import logging
import os
import re
import secrets
import subprocess
from concurrent.futures import ThreadPoolExecutor, TimeoutError
import sys
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

HERE = Path(__file__).resolve().parent
HELPER = HERE / ('azan-connect.exe' if os.name == 'nt' else 'azan-connect')
LOG = logging.getLogger('spotify-azan')
SESSION = requests.Session()


def load_config():
    """Load simple KEY=VALUE settings for direct CLI runs; preserve existing env."""
    config_file = Path(__file__).resolve().parent / 'config.env'
    try:
        lines = config_file.read_text(encoding='utf-8').splitlines()
    except FileNotFoundError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('export '):
            line = line[7:].lstrip()
        key, separator, value = line.partition('=')
        key = key.strip()
        if not separator or not key:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        os.environ.setdefault(key, value)


load_config()
ROOT = Path(os.getenv('AZAN_STATE_DIR', HERE / 'data'))
TOKEN_FILE = ROOT / 'tokens.json'
if 'AZAN_STATE_DIR' not in os.environ and not TOKEN_FILE.exists() and (HERE / 'tokens.json').exists():
    TOKEN_FILE = HERE / 'tokens.json'  # Existing local installation
CONNECT_FILE = ROOT / 'connect.json'
STATE_FILE = ROOT / 'state.json'
CACHE_FILE = ROOT / 'prayers.json'
ALERT_FILE = ROOT / 'auth-alerts.json'
WARN_DAYS = int(os.getenv('AUTH_WARN_DAYS', '7'))
REDIRECT = 'http://127.0.0.1:8888/callback'
CITY = os.getenv('CITY', 'Cairo')
COUNTRY = os.getenv('COUNTRY', 'Egypt')
TZ = ZoneInfo(os.getenv('TIMEZONE', 'Africa/Cairo'))
METHOD = int(os.getenv('METHOD', '5'))
ALL_PRAYERS = ('Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha')
PRAYERS = tuple(x.strip() for x in os.getenv('PRAYERS', ','.join(ALL_PRAYERS)).split(','))
BEFORE = int(os.getenv('PAUSE_BEFORE_MINUTES', '1'))
AFTER = int(os.getenv('RESUME_AFTER_MINUTES', '5'))
INTERVAL = int(os.getenv('CHECK_SECONDS', '3'))
TIMEOUT = int(os.getenv('CONNECT_TIMEOUT_SECONDS', '10'))
if not set(PRAYERS) <= set(ALL_PRAYERS) or min(BEFORE, AFTER) < 0 or min(INTERVAL, TIMEOUT) < 1:
    raise ValueError('Check prayer names, minutes and positive timeouts in config.env')


def atomic_json(path, data):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    temp = ROOT / ('.' + path.name + '.' + secrets.token_hex(5))
    try:
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump(data, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
    finally:
        if temp.exists():
            temp.unlink()


def load(path, default=None):
    try:
        with path.open() as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def client_id():
    value = os.environ.get('SPOTIFY_CLIENT_ID', '').strip()
    if not value:
        raise RuntimeError('Set SPOTIFY_CLIENT_ID')
    return value


def auth_notice(kind, event, message):
    """Rate limit each warning across retries and service restarts."""
    if not os.getenv('WHATSAPP_TO', '').strip() or not os.getenv('WHATSAPP_API_KEY', '').strip():
        return
    alerts = load(ALERT_FILE, {})
    last = alerts.get(kind, {})
    now = time.time()
    if last.get('event') == event and now < last['retry_at']:
        return
    sent = send_whatsapp_message('Spotify Azan - ' + message)
    alerts[kind] = {'event': event, 'retry_at': now + (86400 if sent else 900)}
    atomic_json(ALERT_FILE, alerts)


def web_login_required():
    auth_notice('web', 'rejected', 'Web API login expired or was revoked. Run azan.py auth to restore playback control.')


def connect_login_required():
    auth_notice('connect', 'rejected', 'Connect pairing is missing or was rejected. Run azan.py pair. Automatic resume is disabled.')


rejected_refresh = None


def token_request(data):
    global rejected_refresh
    if rejected_refresh and data.get('refresh_token') == rejected_refresh:
        web_login_required()
        raise RuntimeError('Spotify authorization required. Run auth again.')
    resp = SESSION.post('https://accounts.spotify.com/api/token', data=data, timeout=20)
    if data['grant_type'] == 'refresh_token' and resp.status_code == 400 and resp.json().get('error') == 'invalid_grant':
        rejected_refresh = data['refresh_token']
        web_login_required()
        raise RuntimeError('Spotify rejected the refresh token. Run auth again.')
    resp.raise_for_status()
    try:
        return resp.json()
    except requests.exceptions.JSONDecodeError as exc:
        raise RuntimeError(f'Spotify token endpoint returned invalid JSON (HTTP {resp.status_code}): {resp.text[:200]!r}') from exc


def save_tokens(new, previous=None):
    if previous is None:
        new['authorized_on'] = dt.datetime.now(TZ).date().isoformat()
    elif previous.get('authorized_on'):
        new['authorized_on'] = previous['authorized_on']
    previous = previous or {}
    if not new.get('refresh_token'):
        new['refresh_token'] = previous.get('refresh_token')
    if not new.get('refresh_token'):
        raise RuntimeError('Spotify did not provide a refresh token')
    new['expires_at'] = time.time() + int(new.get('expires_in', 3600)) - 90
    atomic_json(TOKEN_FILE, new)
    return new


def access_token():
    tok = load(TOKEN_FILE)
    if not tok or not tok.get('refresh_token'):
        web_login_required()
        raise RuntimeError('No token file. Run auth first.')
    if time.time() >= tok.get('expires_at', 0):
        new = token_request({'grant_type': 'refresh_token', 'refresh_token': tok['refresh_token'], 'client_id': client_id()})
        tok = save_tokens(new, tok)
    return tok['access_token']


def spotify(method, path, *, before_send=None):
    for attempt in range(2):
        token = access_token()
        # A token refresh may take time. Recheck the output immediately before
        # the play request, including on a retry after a 401.
        if before_send:
            before_send()
        resp = SESSION.request(method, 'https://api.spotify.com/v1/' + path, headers={'Authorization': 'Bearer ' + token}, timeout=20)
        if resp.status_code == 401 and attempt == 0:
            tok = load(TOKEN_FILE)
            new = token_request({'grant_type': 'refresh_token', 'refresh_token': tok['refresh_token'], 'client_id': client_id()})
            save_tokens(new, tok)
            continue
        if resp.status_code == 429:
            raise RuntimeError('Spotify rate limit: retry later')
        if resp.status_code not in (200, 204):
            raise RuntimeError(f'Spotify HTTP {resp.status_code}: {resp.text[:200]}')
        # Playback commands can succeed with an empty or non-JSON response body.
        # Only the GET playback-state endpoint needs a JSON response.
        if method.upper() != 'GET' or resp.status_code != 200:
            return None
        try:
            return resp.json()
        except requests.exceptions.JSONDecodeError as exc:
            raise RuntimeError(
                f'Spotify returned invalid JSON for {method} {path} '
                f'(HTTP {resp.status_code}, content-type {resp.headers.get("Content-Type", "unknown")}): '
                f'{resp.text[:200]!r}'
            ) from exc


def auth():
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
    state = secrets.token_urlsafe(24)
    params = {'response_type': 'code', 'client_id': client_id(), 'redirect_uri': REDIRECT,
              'scope': 'user-read-playback-state user-modify-playback-state',
              'code_challenge_method': 'S256', 'code_challenge': challenge, 'state': state}
    url = 'https://accounts.spotify.com/authorize?' + urllib.parse.urlencode(params)
    result = {}

    class Callback(BaseHTTPRequestHandler):
        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            query = urllib.parse.parse_qs(parsed.query)
            if parsed.path != '/callback' or query.get('state', [''])[0] != state:
                self.send_error(400, 'Invalid OAuth callback')
                return
            result['code'] = query.get('code', [None])[0]
            result['error'] = query.get('error', [None])[0]
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(b'Authorization received. Return to your terminal.')
        def log_message(self, *_):
            pass

    print('Open this URL in a browser on the machine running auth:\n' + url, flush=True)
    server = HTTPServer(('127.0.0.1', 8888), Callback)
    server.timeout = 180
    server.handle_request()
    server.server_close()
    if not result.get('code'):
        raise RuntimeError('Authorization failed or timed out: ' + str(result.get('error')))
    tokens = token_request({'grant_type': 'authorization_code', 'code': result['code'],
                            'redirect_uri': REDIRECT, 'client_id': client_id(), 'code_verifier': verifier})
    save_tokens(tokens)
    print('Authorized successfully; tokens saved with mode 0600.')


def prayer_times(day):
    key = f'{day.isoformat()}:{CITY}:{COUNTRY}:{TZ}:{METHOD}'
    cache = load(CACHE_FILE, {})
    if key in cache:
        return {name: cache[key][name] for name in PRAYERS}
    url = 'https://api.aladhan.com/v1/timingsByCity/' + day.strftime('%d-%m-%Y')
    response = SESSION.get(url, params={'city': CITY, 'country': COUNTRY, 'method': METHOD,
                                        'timezonestring': str(TZ)}, timeout=20)
    response.raise_for_status()
    payload = response.json()
    if payload.get('code') != 200:
        raise RuntimeError('Prayer API returned failure')
    timings = payload['data']['timings']
    result = {}
    for prayer in ALL_PRAYERS:
        match = re.match(r'^(\d{2}):(\d{2})', timings[prayer])
        if not match:
            raise ValueError('Unexpected prayer time for ' + prayer)
        hh, mm = map(int, match.groups())
        dt.time(hh, mm)
        result[prayer] = f'{hh:02d}:{mm:02d}'
    # Keep recent days for offline restart / transient API failures.
    cache = {k: v for k, v in cache.items() if k >= (day - dt.timedelta(days=2)).isoformat()}
    cache[key] = result
    atomic_json(CACHE_FILE, cache)
    return {name: result[name] for name in PRAYERS}


class PairingRequired(ValueError):
    pass


class Observer:
    # The original process must survive from capture through the final check.
    process = None

    def close(self):
        proc, self.process = self.process, None
        if proc:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            proc.stdout.close()
            proc.stdin.close()

    def read(self, start):
        if start:
            self.close()
            self.process = subprocess.Popen(
                [HELPER, 'watch', CONNECT_FILE], stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, text=True, encoding='utf-8')
        proc = self.process
        if not proc or proc.poll() is not None:
            if proc and proc.returncode == 3:
                raise PairingRequired('Connect pairing required')
            raise ValueError('Connect observation ended')
        if not start:
            proc.stdin.write('verify\n')
            proc.stdin.flush()
        with ThreadPoolExecutor(1) as pool:
            try:
                line = pool.submit(proc.stdout.readline).result(timeout=TIMEOUT)
            except TimeoutError:
                self.close()
                raise ValueError('Connect timed out') from None
        if not line:
            if proc.wait() == 3:
                raise PairingRequired('Connect pairing required')
            raise ValueError('No Connect response')
        return json.loads(line)


observer = Observer()


def output_identity(player, *, start=False):
    device = player.get('device') or {}
    if not device.get('id') or device.get('is_active') is not True or device.get('is_restricted'):
        return None
    route = observer.read(start)
    if route and route.get('device_id') == device['id'] and route.get('output'):
        return route
    return None


def player_command(action, device_id):
    path = 'me/player/' + action
    return path + '?' + urllib.parse.urlencode({'device_id': device_id}) if device_id else path


def pause_if_playing(*, capture=True):
    player = spotify('GET', 'me/player')
    if not player or not player.get('is_playing'):
        return False, None
    output = None
    pairing_failed = False
    if not capture:
        observer.close()
    else:
        try:
            output = output_identity(player, start=True)
        except (ValueError, OSError) as exc:
            pairing_failed = isinstance(exc, PairingRequired)
            LOG.warning('Cannot verify Connect output: %s', exc)
        if not output:
            observer.close()
            LOG.info('No verified output; Spotify will stay paused')
    device_id = (player.get('device') or {}).get('id')
    try:
        spotify('PUT', player_command('pause', device_id))
    except Exception:
        observer.close()
        raise
    LOG.info('Spotify pause requested successfully')
    if pairing_failed:
        connect_login_required()
    return True, output


class SkipResume(Exception):
    pass


def resume_if_unchanged(output, deadline):
    if not output or not output.get('device_id') or not output.get('output'):
        LOG.info('Skipping resume: original output unknown')
        return False

    def verify():
        if dt.datetime.now(TZ) >= deadline:
            raise SkipResume('resume window expired')
        player = spotify('GET', 'me/player')
        if (not player or player.get('is_playing') is not False
                or (player.get('device') or {}).get('id') != output['device_id']
                or output_identity(player) != output):
            raise SkipResume('player or audio output changed or unavailable')
        if dt.datetime.now(TZ) >= deadline:
            raise SkipResume('resume window expired')

    try:
        spotify('PUT', player_command('play', output['device_id']), before_send=verify)
    except (SkipResume, ValueError, OSError, RuntimeError) as exc:
        LOG.warning('Skipping resume: %s', exc)
        return False
    finally:
        observer.close()
    LOG.info('Spotify resume requested successfully')
    return True


def check_output():
    player = spotify('GET', 'me/player') or {}
    device = player.get('device') or {}
    if not device.get('id'):
        print('No Spotify device ID. Start playback and try again.')
        return
    print(f"Spotify device: {device.get('name')} ({device.get('type')})")
    print(f"Spotify device ID: {device['id']}")
    output = output_identity(player, start=True)
    print(json.dumps(output['output'], indent=2) if output else 'Output unverified. Automatic resume disabled.')


def send_whatsapp_message(message):
    recipient = os.environ.get('WHATSAPP_TO', '').strip()
    password = os.environ.get('WHATSAPP_PASSWORD', '')

    api_key = os.environ.get('WHATSAPP_API_KEY', '').strip()
    if not recipient or not api_key:
        return True
    try:
        response = SESSION.post(
            os.environ.get('WHATSAPP_API_URL', 'https://whatsapp.spysnet.com/sendText'),
            headers={
                'accept-language': 'en-US,en;q=0.9',
                'content-type': 'application/json',
                'x-api-key': api_key,
            },
            json={'to': recipient, 'content': message, 'passcode': password},
            timeout=15,
        )
        response.raise_for_status()
        return True
    except requests.RequestException:
        LOG.exception('WhatsApp notification failed')
        return False


def test_pause():
    paused, output = pause_if_playing()
    if paused:
        send_whatsapp_message('Spotify paused for azan "Test"')
        LOG.info('Checking the output again in 5 seconds')
        time.sleep(5)
        if resume_if_unchanged(output, dt.datetime.now(TZ) + dt.timedelta(seconds=30)):
            send_whatsapp_message('Spotify resumed')


def tick(now, timings, outputs):
    day = now.date()
    state = load(STATE_FILE, {})
    completed = set(state.get('completed', []))
    paused = set(state.get('paused', []))
    notified = set(state.get('notified', []))
    retry_at = state.get('retry_at', {})

    def save():
        cutoff = (day - dt.timedelta(days=1)).isoformat()
        atomic_json(STATE_FILE, {
            'completed': sorted(k for k in completed if k[:10] >= cutoff),
            'paused': sorted(k for k in paused if k[:10] >= cutoff),
            'notified': sorted(k for k in notified if k[:10] >= cutoff),
            'retry_at': {k: v for k, v in retry_at.items() if k[:10] >= cutoff},
        })

    for name, clock in timings.items():
        key = f'{day.isoformat()}:{name}'
        scheduled = dt.datetime.combine(day, dt.time.fromisoformat(clock), TZ)
        pause_at = scheduled - dt.timedelta(minutes=BEFORE)
        resume_at = scheduled + dt.timedelta(minutes=AFTER)
        if now < pause_at or key in completed:
            continue

        # This alert has its own delivery state, independent of Spotify.
        if scheduled <= now < resume_at and key not in notified and now.timestamp() >= retry_at.get(key, 0):
            if send_whatsapp_message(f'Azan time for {name} ({clock} {TZ})'):
                notified.add(key)
                retry_at.pop(key, None)
            else:
                retry_at[key] = now.timestamp() + 30
            save()

        if now < resume_at:
            try:
                did_pause, output = pause_if_playing(capture=key not in paused)
            except Exception:
                LOG.exception('Pause attempt failed for %s; will retry', name)
                continue
            if did_pause and key not in paused:
                # Keep the first output even if playback starts on another device.
                paused.add(key)
                outputs[key] = output
                save()
                send_whatsapp_message(f'Spotify paused for azan "{name}"')
            continue

        # Consume the pause before attempting play. Never retry a missed resume.
        did_pause = key in paused
        paused.discard(key)
        output = outputs.pop(key, None)
        completed.add(key)
        retry_at.pop(key, None)
        save()
        if did_pause and resume_if_unchanged(output, resume_at + dt.timedelta(seconds=30)):
            send_whatsapp_message('Spotify resumed')


def check_logins(today):
    # A Connect credential has no published lifetime. Check it without
    # registering a player or issuing playback commands.
    try:
        result = subprocess.run([HELPER, 'check', CONNECT_FILE], timeout=max(30, TIMEOUT))
        if result.returncode == 3:
            connect_login_required()
        elif result.returncode:
            LOG.warning('Could not check Connect login')
    except (OSError, subprocess.TimeoutExpired):
        LOG.warning('Connect login check unavailable')
    access_token()
    authorized = load(TOKEN_FILE).get('authorized_on') or os.getenv('WEB_AUTH_DATE')
    if authorized:
        expiry = dt.date.fromisoformat(authorized) + dt.timedelta(days=180)
        if 0 <= (expiry - today).days <= WARN_DAYS:
            auth_notice('web', str(expiry), f'Web API authorization may expire on {expiry}. Run azan.py auth before then.')


def run():
    LOG.info('Scheduler started for %s (%s), %s minutes before to %s after', CITY, TZ, BEFORE, AFTER)
    outputs = {}
    next_check = 0
    while True:
        try:
            now = dt.datetime.now(TZ)
            timings = prayer_times(now.date())
            tick(now, timings, outputs)
            if time.monotonic() >= next_check and not outputs:
                # Keep network health checks away from the pause window.
                starts = (dt.datetime.combine(now.date(), dt.time.fromisoformat(t), TZ)
                          - dt.timedelta(minutes=BEFORE) for t in timings.values())
                if not any(0 <= (start - now).total_seconds() < 120 for start in starts):
                    next_check = time.monotonic() + 6 * 3600
                    check_logins(now.date())
        except Exception:
            LOG.exception('Scheduler iteration failed')
        time.sleep(INTERVAL)


def main():
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=('auth', 'pair', 'run', 'times', 'test-pause', 'check-output'))
    args = parser.parse_args()
    if args.command == 'auth':
        auth()
    elif args.command == 'pair':
        ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
        subprocess.run([HELPER, 'pair', CONNECT_FILE], check=True)
    elif args.command == 'run':
        run()
    elif args.command == 'times':
        print(json.dumps(prayer_times(dt.datetime.now(TZ).date()), indent=2))
    elif args.command == 'check-output':
        check_output()
    elif args.command == 'test-pause':
        test_pause()


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, ValueError, OSError, subprocess.CalledProcessError) as exc:
        LOG.error('%s', exc)
        sys.exit(1)
    finally:
        observer.close()
