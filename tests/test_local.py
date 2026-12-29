"""Deterministic checks for session targeting and continuity, including rapid reconnects."""
import datetime as dt
import threading
import unittest
from contextlib import ExitStack
from importlib.util import find_spec
from unittest.mock import Mock, patch

from app import azan
from windows.local import LocalPlayback, Route, WindowsAudio, spotify_session


class LocalPlaybackTests(unittest.TestCase):
    def setUp(self):
        self.session = Mock(source_app_user_model_id="SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify")
        self.other = Mock(source_app_user_model_id="chrome.exe")
        self.manager = Mock()
        self.manager.get_sessions.return_value = [self.other, self.session]
        self.manager.get_current_session.return_value = self.other
        self.info = self.session.get_playback_info.return_value
        self.info.playback_status.name = "PLAYING"
        self.info.controls.is_play_enabled = self.info.controls.is_pause_enabled = True

        def pause():
            self.info.playback_status.name = "PAUSED"
            return True

        self.session.try_pause_async.return_value.get.side_effect = pause
        self.session.try_play_async.return_value.get.return_value = True
        self.audio = Mock()
        self.route = Route("headphones", "instance", 123, 11)
        self.audio.watch.return_value = self.route
        self.audio.route.return_value = (self.route, Mock())
        self.player = LocalPlayback(threading.Event(), self.manager, self.audio)
        self.deadline = dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=10)
        self.addCleanup(self.player.close)

    def pause(self):
        paused, ticket = self.player.pause_if_playing()
        self.assertTrue(paused)
        self.assertIsNotNone(ticket)
        return ticket

    def blocked(self, ticket):
        self.assertFalse(self.player.resume_if_unchanged(ticket, self.deadline))
        self.session.try_play_async.assert_not_called()

    def test_only_target_spotify_once(self):
        ticket = self.pause()
        self.assertTrue(self.player.resume_if_unchanged(ticket, self.deadline))
        self.assertFalse(self.player.resume_if_unchanged(ticket, self.deadline))
        self.session.try_pause_async.assert_called_once()
        self.session.try_play_async.assert_called_once()
        self.session.try_toggle_play_pause_async.assert_not_called()
        self.other.try_pause_async.assert_not_called()
        self.other.try_play_async.assert_not_called()
        self.manager.get_current_session.assert_not_called()

    def test_standalone_and_ambiguous(self):
        self.session.source_app_user_model_id = "Spotify.exe"
        self.assertIs(spotify_session(self.manager), self.session)
        for name in ("Spotify.exe", "Spotify"):
            self.other.source_app_user_model_id = name
            self.assertIsNone(spotify_session(self.manager))
        self.manager.get_sessions.return_value = [Mock(source_app_user_model_id="browser.spotify.com")]
        self.assertIsNone(spotify_session(self.manager))

    def test_disconnect_reconnect_latched(self):
        ticket = self.pause()
        lost = self.audio.watch.call_args.args[1]
        lost.set()
        self.blocked(ticket)

    def test_session_disappears_and_returns(self):
        ticket = self.pause()
        self.manager.add_sessions_changed.call_args.args[0](None, None)
        self.blocked(ticket)

    def test_new_session_same_name(self):
        ticket = self.pause()
        self.manager.get_sessions.return_value = [Mock(source_app_user_model_id="Spotify.exe")]
        self.blocked(ticket)

    def test_user_resumes_then_pauses(self):
        ticket = self.pause()
        self.info.playback_status.name = "PLAYING"
        self.session.add_playback_info_changed.call_args.args[0](self.session, None)
        self.info.playback_status.name = "PAUSED"
        self.blocked(ticket)

    def test_no_local_audio(self):
        self.audio.watch.return_value = None
        self.audio.playing_here.return_value = False
        self.assertEqual(self.player.pause_if_playing(), (False, None))
        self.session.try_pause_async.assert_not_called()

    def test_unverified_output(self):
        self.audio.watch.return_value = None
        self.audio.playing_here.return_value = True
        self.assertEqual(self.player.pause_if_playing(), (True, None))
        self.blocked(None)

    def test_pause_rejected(self):
        self.session.try_pause_async.return_value.get.side_effect = lambda: False
        self.assertEqual(self.player.pause_if_playing(), (False, None))
        self.blocked(None)

    def test_already_paused(self):
        self.info.playback_status.name = "PAUSED"
        self.assertEqual(self.player.pause_if_playing(), (False, None))
        self.session.try_pause_async.assert_not_called()

    def test_session_expires(self):
        ticket = self.pause()
        self.audio.route.return_value = None
        self.blocked(ticket)

    def test_stopped(self):
        ticket = self.pause()
        self.player.stop.set()
        self.blocked(ticket)

    def test_deadline(self):
        ticket = self.pause()
        self.deadline -= dt.timedelta(minutes=1)
        self.blocked(ticket)

    def test_no_connected_checks(self):
        def tick(*args):
            self.player.stop.set()
        with (patch.object(azan, "check_logins") as check,
              patch.object(azan, "spotify") as api,
              patch.object(azan, "prayer_times", return_value={"Fajr": "05:00"}),
              patch.object(azan, "tick", side_effect=tick)):
            azan.run(self.player.stop, playback=self.player)
        check.assert_not_called()
        api.assert_not_called()

    def test_core_audio_checks_endpoint_and_stream(self):
        audio = object.__new__(WindowsAudio)
        audio.devices = Mock()
        default = audio.devices.GetDefaultAudioEndpoint.return_value.GetId
        ctl = Mock()
        ctl.GetState.return_value = 1
        audio.streams = Mock()
        for kind in ("Bluetooth", "Wired", "USB", "Speakers"):
            route = Route(kind, "original", 123, 11)
            default.return_value = kind
            audio.streams.return_value = [(route, ctl)]
            self.assertEqual(audio.route()[0], route)
            default.return_value = "other"
            self.assertIsNone(audio.route(route))
            default.return_value = kind
            audio.streams.return_value = [(Route(kind, "new", 123, 11), ctl)]
            self.assertIsNone(audio.route(route))
            audio.streams.return_value.append((route, ctl))
            self.assertIsNone(audio.route())
            self.assertIsNone(audio.route(route))

    @unittest.skipUnless(find_spec("pycaw"), "Windows audio callbacks")
    def test_windows_callbacks_latch_transient_changes(self):
        for event in ("unplug", "switch", "expired", "removed", "disconnect"):
            with self.subTest(event=event), ExitStack() as stack:
                audio = object.__new__(WindowsAudio)
                audio.devices = Mock()
                ctl = Mock()
                audio.route = Mock(return_value=(self.route, ctl))
                lost = threading.Event()
                self.assertEqual(audio.watch(stack, lost), self.route)
                endpoint = audio.devices.RegisterEndpointNotificationCallback.call_args.args[0]
                stream = ctl.RegisterAudioSessionNotification.call_args.args[0]
                stream.OnStateChanged(0)
                self.assertFalse(lost.is_set())
                if event == "unplug":
                    endpoint.OnDeviceStateChanged("headphones", 8)
                    endpoint.OnDeviceStateChanged("headphones", 1)
                elif event == "removed":
                    endpoint.OnDeviceRemoved("headphones")
                elif event == "switch":
                    endpoint.OnDefaultDeviceChanged(0, 1, "speakers")
                    endpoint.OnDefaultDeviceChanged(0, 1, "headphones")
                elif event == "expired":
                    stream.OnStateChanged(2)
                else:
                    stream.OnSessionDisconnected(0)
                self.assertTrue(lost.is_set())
            ctl.UnregisterAudioSessionNotification.assert_called_once()
            audio.devices.UnregisterEndpointNotificationCallback.assert_called_once()
