import datetime as dt
import unittest
from unittest.mock import patch

import azan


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
