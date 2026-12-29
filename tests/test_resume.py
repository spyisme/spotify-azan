import datetime as dt
import unittest
from unittest.mock import patch

from app import azan


def playback(playing, device_id='phone'):
    return {'is_playing': playing, 'device': {
        'id': device_id, 'type': 'Smartphone', 'is_active': True,
        'name': 'Same phone',
    }}


class ResumeTest(unittest.TestCase):
    def check_resume(self, routes, expected, after=None, retry=False):
        routes = [{'device_id': 'phone', 'output': {'deviceName': r}} if isinstance(r, str) else r
                  for r in routes]
        reads = [playback(True), after or playback(False)]
        if retry:
            reads.append(playback(False))
        calls = []

        def request(method, url, **kwargs):
            calls.append((method, url.split('/v1/')[1]))
            response = unittest.mock.Mock(status_code=204)
            if method == 'GET':
                response.status_code = 200
                response.json.return_value = reads.pop(0)
            elif retry and '/play?' in url:
                response.status_code = 401
            return response

        with (patch.object(azan.observer, 'read', side_effect=routes),
              patch.object(azan.SESSION, 'request', side_effect=request),
              patch.object(azan, 'access_token', return_value='test'),
              patch.object(azan, 'load', return_value={'refresh_token': 'test'}),
              patch.object(azan, 'client_id', return_value='test'),
              patch.object(azan, 'token_request'),
              patch.object(azan, 'save_tokens')):
            paused, output = azan.pause_if_playing()
            self.assertTrue(paused)
            deadline = dt.datetime.now(azan.TZ) + dt.timedelta(seconds=30)
            self.assertEqual(azan.resume_if_unchanged(output, deadline), expected)
        writes = [path for method, path in calls if method == 'PUT']
        wanted = ['me/player/pause?device_id=phone']
        if expected or retry:
            wanted.append('me/player/play?device_id=phone')
        self.assertEqual(writes, wanted)

    def test_same_output(self):
        for route in ('wired', 'usb', 'bluetooth'):
            with self.subTest(route=route):
                self.check_resume([route, route], True)

    def test_changed_or_unavailable_output(self):
        for route in ('speaker', 'usb', 'bluetooth', 'wired-reconnected',
                      TimeoutError(), ValueError()):
            with self.subTest(route=route):
                self.check_resume(['wired', route], False)

    def test_unverified_initial_output(self):
        self.check_resume([TimeoutError()], False)

    def test_switched_player_or_manual_resume(self):
        self.check_resume(['wired'], False, playback(False, 'other'))
        self.check_resume(['wired', 'wired'], False, playback(True))

    def test_unplug_during_refresh_blocks_second_play_attempt(self):
        self.check_resume(['wired', 'wired', 'speaker'], False, retry=True)

    def test_observer_lost_or_mismatched(self):
        for value in (None, BrokenPipeError(), {'device_id': 'other', 'output': {'deviceName': 'wired'}}):
            self.check_resume(['wired', value], False)

    def test_restart_cannot_resume(self):
        with patch.object(azan, 'spotify') as api:
            self.assertFalse(azan.resume_if_unchanged(None, dt.datetime.now(azan.TZ)))
            api.assert_not_called()

    def test_expired_window(self):
        with patch.object(azan.SESSION, 'request') as request, patch.object(azan, 'access_token', return_value='test'):
            self.assertFalse(azan.resume_if_unchanged({'device_id': 'phone', 'output': {'deviceName': 'wired'}},
                                                      dt.datetime.now(azan.TZ)))
            request.assert_not_called()

class LoginAlertsTest(unittest.TestCase):
    def setUp(self):
        from contextlib import ExitStack
        from tempfile import TemporaryDirectory
        from pathlib import Path
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        stack.enter_context(patch.multiple(azan, ROOT=Path(directory.name), WARN_DAYS=7, rejected_refresh=None))
        stack.enter_context(patch.dict(azan.os.environ, {'WEB_AUTH_DATE':'2026-10-18'}))
        self.notice = stack.enter_context(patch.object(azan, 'auth_notice'))
        self.check = stack.enter_context(patch.object(azan.subprocess, 'run'))
        self.check.return_value.returncode = 0

    def test_warning_window_and_pairing(self):
        with patch.object(azan, 'access_token'), patch.object(azan, 'TOKEN_FILE', azan.ROOT/'mock.json'):
            azan.atomic_json(azan.TOKEN_FILE, {})
            azan.check_logins(dt.date(2027,4,8))
            self.notice.assert_not_called()
            azan.check_logins(dt.date(2027,4,9))
            self.notice.assert_called_once()
            self.assertIn('2027-04-16', self.notice.call_args.args[0])
            self.check.return_value.returncode = 1
            azan.check_logins(dt.date(2027,4,8))
            self.notice.assert_called_once()
            self.check.return_value.returncode = 3
            azan.check_logins(dt.date(2027,4,8))
            self.assertEqual(self.notice.call_count, 2)
            self.assertIn('Pair', self.notice.call_args.args[0])

    def test_invalid_grant(self):
        with patch.object(azan.SESSION,'post') as post:
            post.return_value.status_code = 400
            post.return_value.json.return_value = {'error':'invalid_grant'}
            for _ in range(2):
                with self.assertRaises(RuntimeError):
                    azan.token_request({'grant_type':'refresh_token','refresh_token':'test'})
            self.notice.assert_called()
            post.assert_called_once()

    def test_rotation_preserves_date(self):
        with patch.object(azan, 'TOKEN_FILE', azan.ROOT/'mock.json'):
            saved = azan.save_tokens({'refresh_token':'new'}, {'authorized_on':'2026-10-18'})
            self.assertEqual(saved['authorized_on'],'2026-10-18')

class DesktopSchedulerTest(unittest.TestCase):
    def test_browser_callback(self):
        from threading import Thread
        from urllib.parse import parse_qs, urlsplit
        import requests

        def browser(url):
            query = parse_qs(urlsplit(url).query)
            url = query['redirect_uri'][0]
            params = {'code': 'test', 'state': query['state'][0]}
            Thread(target=requests.get, args=(url,), kwargs={'params': params, 'timeout': 3}).start()

        with (patch.object(azan, 'client_id', return_value='test'),
              patch.object(azan, 'token_request', return_value={'refresh_token':'test'}) as request,
              patch.object(azan, 'save_tokens') as save):
            azan.auth(browser)
            self.assertEqual(request.call_args.args[0]['code'], 'test')
            save.assert_called_once()

    def test_stop_before_playback(self):
        from threading import Event
        stop = Event()
        timings = {'Fajr': '05:47'}
        seen = []

        def receive(values):
            seen.append(values)
            stop.set()

        with patch.object(azan, 'prayer_times', return_value=timings), patch.object(azan, 'tick') as tick:
            azan.run(stop, receive)
            tick.assert_not_called()
        self.assertEqual(seen, [timings])
