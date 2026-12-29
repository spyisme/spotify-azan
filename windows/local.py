"""Windows-only Spotify playback using GSMTC and Core Audio render endpoints."""
from contextlib import ExitStack
from dataclasses import dataclass
import datetime as dt
import logging
import threading
import sys

LOG = logging.getLogger("spotify-azan")
SPOTIFY_IDS = frozenset({
    "spotifyab.spotifymusic_zpdnekdrzrea0!spotify",
    "spotify.exe", "spotify", "spotify.spotify",
})


def spotify_session(manager):
    matches = [s for s in manager.get_sessions()
               if s.source_app_user_model_id.casefold() in SPOTIFY_IDS]
    return matches[0] if len(matches) == 1 else None


@dataclass(frozen=True)
class Route:
    endpoint: str
    instance: str
    pid: int
    created: float


class WindowsAudio:
    """Use the actual Spotify render session, never the default endpoint alone."""

    def __init__(self):
        from pycaw.pycaw import AudioUtilities
        self.devices = AudioUtilities.GetDeviceEnumerator()

    def streams(self):
        import comtypes
        import psutil
        from pycaw.api.audiopolicy import IAudioSessionControl2, IAudioSessionManager2

        render, active = 0, 1
        devices = self.devices.EnumAudioEndpoints(render, active)
        for i in range(devices.GetCount()):
            device = devices.Item(i)
            manager = device.Activate(IAudioSessionManager2._iid_, comtypes.CLSCTX_ALL,
                                      None).QueryInterface(IAudioSessionManager2)
            sessions = manager.GetSessionEnumerator()
            for j in range(sessions.GetCount()):
                ctl = sessions.GetSession(j).QueryInterface(IAudioSessionControl2)
                pid = ctl.GetProcessId()
                if not pid or ctl.GetState() == 2:
                    continue
                try:
                    process = psutil.Process(pid)
                    if process.name().casefold() != "spotify.exe":
                        continue
                    created = process.create_time()
                except psutil.NoSuchProcess:
                    continue
                yield Route(device.GetId(), ctl.GetSessionInstanceIdentifier(), pid, created), ctl

    def playing_here(self):
        return any(ctl.GetState() == 1 for _, ctl in self.streams())

    def route(self, original=None):
        streams = list(self.streams())
        live = [(route, ctl) for route, ctl in streams if ctl.GetState() == 1]
        if original is None:
            if len(live) != 1:
                return None
            route, ctl = live[0]
        else:
            if any(route != original for route, _ in live):
                return None
            same = [(route, ctl) for route, ctl in streams if route == original]
            if len(same) != 1:
                return None
            route, ctl = same[0]
        if not route.endpoint or not route.instance:
            return None
        # Per-app routing to a different device is ambiguous once playback stops.
        if any(self.devices.GetDefaultAudioEndpoint(0, role).GetId() != route.endpoint
               for role in (0, 1)):
            return None
        return route, ctl

    def watch(self, stack, lost):
        from pycaw.callbacks import MMNotificationClient, AudioSessionEvents

        class Endpoints(MMNotificationClient):
            def on_default_device_changed(self, flow, flow_id, role, role_id, device_id):
                if flow_id == 0 and role_id in (0, 1):
                    lost.set()

            def on_device_state_changed(self, device_id, state, state_id):
                if device_id == route.endpoint:
                    lost.set()

            def on_device_removed(self, device_id):
                if device_id == route.endpoint:
                    lost.set()

        class Stream(AudioSessionEvents):
            def on_state_changed(self, state, state_id):
                if state_id == 2:
                    lost.set()

            def on_session_disconnected(self, reason, reason_id):
                lost.set()

        current = self.route()
        if not current:
            return None
        route, ctl = current
        changes = Endpoints()
        self.devices.RegisterEndpointNotificationCallback(changes)
        stack.callback(self.devices.UnregisterEndpointNotificationCallback, changes)
        stream = Stream()
        ctl.RegisterAudioSessionNotification(stream)
        stack.callback(ctl.UnregisterAudioSessionNotification, stream)
        return route if self.route(route) and not lost.is_set() else None


class LocalPlayback:
    check_logins = None

    def __init__(self, stop, manager=None, audio=None):
        self.stop = stop
        self.manager = manager
        self.audio = audio
        self.pending = None
        self.stack = ExitStack()
        self.apartment = False

    def connect(self):
        if self.manager is None:
            # comtypes initializes COM on its first importing thread. It must
            # agree with WinRT's multithreaded apartment on this worker.
            sys.coinit_flags = 0
            import winrt.runtime as runtime
            if not self.apartment:
                runtime.init_apartment(runtime.MTA)
                self.apartment = True
            from winrt.windows.media.control import GlobalSystemMediaTransportControlsSessionManager
            self.manager = GlobalSystemMediaTransportControlsSessionManager.request_async().get()
        if self.audio is None:
            self.audio = WindowsAudio()

    def cancel(self):
        if self.pending:
            self.pending[2].set()
        self.pending = None
        self.stack.close()

    def close(self):
        self.cancel()
        self.audio = self.manager = None
        if self.apartment:
            import winrt.runtime as runtime
            runtime.uninit_apartment()
            self.apartment = False

    def valid(self, ticket):
        session, route, lost = ticket
        return (not self.stop.is_set() and not lost.is_set()
                and spotify_session(self.manager) == session
                and self.audio.route(route) is not None and not lost.is_set())

    def arm(self, session):
        lost = threading.Event()
        token = self.manager.add_sessions_changed(lambda *_: lost.set())
        self.stack.callback(self.manager.remove_sessions_changed, token)
        route = self.audio.watch(self.stack, lost)
        if route:
            self.pending = session, route, lost

    def pause_if_playing(self, *, capture=True):
        try:
            self.connect()
            session = spotify_session(self.manager)
            if self.pending and not self.valid(self.pending):
                self.cancel()
            if session is None:
                return False, None
            info = session.get_playback_info()
            if info.playback_status.name != "PLAYING":
                if info.playback_status.name != "PAUSED":
                    self.cancel()
                return False, None
            self.cancel()
            if not info.controls.is_pause_enabled:
                return False, None
            # A Connect remote control can be present with no local Spotify audio.
            if capture:
                self.arm(session)
            if not self.pending and not self.audio.playing_here():
                self.cancel()
                return False, None
            if (self.stop.is_set() or spotify_session(self.manager) != session
                    or session.get_playback_info().playback_status.name != "PLAYING"
                    or not session.try_pause_async().get()):
                self.cancel()
                return False, None
            for _ in range(20):
                if session.get_playback_info().playback_status.name == "PAUSED":
                    break
                if self.stop.wait(.05):
                    break
            else:
                self.cancel()
            if not self.pending or not self.valid(self.pending):
                self.cancel()
            else:
                lost = self.pending[2]

                def playback_changed(sender, _):
                    try:
                        if sender.get_playback_info().playback_status.name != "PAUSED":
                            lost.set()
                    except Exception:
                        lost.set()

                token = session.add_playback_info_changed(playback_changed)
                self.stack.callback(session.remove_playback_info_changed, token)
                if session.get_playback_info().playback_status.name != "PAUSED":
                    self.cancel()
            return True, self.pending
        except Exception:
            self.cancel()
            raise

    def resume_if_unchanged(self, ticket, deadline):
        try:
            if not ticket or self.pending is not ticket or not self.valid(ticket):
                return False
            session, _, lost = ticket
            info = session.get_playback_info()
            if (info.playback_status.name != "PAUSED" or not info.controls.is_play_enabled
                    or dt.datetime.now(deadline.tzinfo) >= deadline or self.stop.is_set() or lost.is_set()):
                return False
            return bool(session.try_play_async().get())
        except Exception:
            LOG.warning("Local Spotify session unavailable. Skipping resume.", exc_info=True)
            return False
        finally:
            self.cancel()
