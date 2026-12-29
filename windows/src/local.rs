//! Spotify-specific GSMTC controls and continuous endpoint/session monitoring.
use super::{Playback, allowed};
use anyhow::{Result, ensure};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering::SeqCst},
};
use windows::{
    Foundation::TypedEventHandler,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    },
    Win32::{
        Foundation::{CloseHandle, FILETIME, PROPERTYKEY},
        Media::Audio::*,
        System::{Com::*, Threading::*},
    },
    core::*,
};

type Flag = Arc<AtomicBool>;
#[implement(IMMNotificationClient, IAudioSessionEvents)]
struct Watch {
    lost: Flag,
    endpoint: String,
}
impl Watch_Impl {
    fn check_device(&self, id: &PCWSTR) {
        if id.is_null() || unsafe { id.to_string() }.map_or(true, |s| s == self.endpoint) {
            self.lost.store(true, SeqCst);
        }
    }
}
type OkEvent = windows_core::Result<()>;
impl IMMNotificationClient_Impl for Watch_Impl {
    fn OnDeviceStateChanged(&self, id: &PCWSTR, _: DEVICE_STATE) -> OkEvent {
        self.check_device(id);
        Ok(())
    }
    fn OnDeviceAdded(&self, _: &PCWSTR) -> OkEvent {
        Ok(())
    }
    fn OnDeviceRemoved(&self, id: &PCWSTR) -> OkEvent {
        self.check_device(id);
        Ok(())
    }
    fn OnDefaultDeviceChanged(&self, flow: EDataFlow, role: ERole, _: &PCWSTR) -> OkEvent {
        if flow == eRender && (role == eConsole || role == eMultimedia) {
            self.lost.store(true, SeqCst);
        }
        Ok(())
    }
    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> OkEvent {
        Ok(())
    }
}
impl IAudioSessionEvents_Impl for Watch_Impl {
    fn OnDisplayNameChanged(&self, _: &PCWSTR, _: *const GUID) -> OkEvent {
        Ok(())
    }
    fn OnIconPathChanged(&self, _: &PCWSTR, _: *const GUID) -> OkEvent {
        Ok(())
    }
    fn OnSimpleVolumeChanged(&self, _: f32, _: BOOL, _: *const GUID) -> OkEvent {
        Ok(())
    }
    fn OnChannelVolumeChanged(&self, _: u32, _: *const f32, _: u32, _: *const GUID) -> OkEvent {
        Ok(())
    }
    fn OnGroupingParamChanged(&self, _: *const GUID, _: *const GUID) -> OkEvent {
        Ok(())
    }
    fn OnStateChanged(&self, state: AudioSessionState) -> OkEvent {
        if state == AudioSessionStateExpired {
            self.lost.store(true, SeqCst);
        }
        Ok(())
    }
    fn OnSessionDisconnected(&self, _: AudioSessionDisconnectReason) -> OkEvent {
        self.lost.store(true, SeqCst);
        Ok(())
    }
}

#[derive(PartialEq, Debug)]
struct Route {
    endpoint: String,
    instance: String,
    pid: u32,
    created: u64,
}

fn owned(p: PWSTR) -> Result<String> {
    unsafe {
        ensure!(!p.is_null());
        let text = p.to_string();
        CoTaskMemFree(Some(p.0.cast()));
        Ok(text?)
    }
}
fn spotify_process(pid: u32) -> Option<u64> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 32768];
        let mut len = buf.len() as u32;
        let (mut start, mut exit, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .and_then(|_| GetProcessTimes(handle, &mut start, &mut exit, &mut kernel, &mut user));
        let _ = CloseHandle(handle);
        result.ok()?;
        let path = String::from_utf16(&buf[..len as usize]).ok()?;
        path.rsplit('\\')
            .next()?
            .eq_ignore_ascii_case("spotify.exe")
            .then_some((start.dwHighDateTime as u64) << 32 | start.dwLowDateTime as u64)
    }
}
fn spotify_id(id: &str) -> bool {
    [
        "spotifyab.spotifymusic_zpdnekdrzrea0!spotify",
        "spotify.exe",
        "spotify",
        "spotify.spotify",
    ]
    .iter()
    .any(|s| s.eq_ignore_ascii_case(id))
}

struct Ticket {
    session: Session,
    route: Route,
    lost: Flag,
    devices: IMMDeviceEnumerator,
    stream: IAudioSessionControl2,
    changes: IMMNotificationClient,
    events: IAudioSessionEvents,
    manager: Manager,
    sessions: Option<i64>,
    playback: Option<i64>,
}
impl Drop for Ticket {
    fn drop(&mut self) {
        unsafe {
            let _ = self
                .devices
                .UnregisterEndpointNotificationCallback(&self.changes);
            let _ = self.stream.UnregisterAudioSessionNotification(&self.events);
        }
        if let Some(t) = self.sessions {
            let _ = self.manager.RemoveSessionsChanged(t);
        }
        if let Some(t) = self.playback {
            let _ = self.session.RemovePlaybackInfoChanged(t);
        }
    }
}
pub struct Local {
    manager: Manager,
    devices: IMMDeviceEnumerator,
    ticket: Option<Ticket>,
}
impl Local {
    pub fn new() -> Result<Self> {
        Ok(Self {
            manager: Manager::RequestAsync()?.join()?,
            devices: unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)? },
            ticket: None,
        })
    }
    fn session(&self) -> Result<Option<Session>> {
        let mut found = None;
        let sessions = self.manager.GetSessions()?;
        for i in 0..sessions.Size()? {
            let s = sessions.GetAt(i)?;
            if spotify_id(&s.SourceAppUserModelId()?.to_string()) {
                ensure!(found.is_none(), "Multiple Spotify sessions");
                found = Some(s);
            }
        }
        Ok(found)
    }
    fn playing_here(&self) -> Result<bool> {
        // A remote Connect session can be visible in GSMTC with no audio on this PC.
        unsafe {
            let devices = self
                .devices
                .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for i in 0..devices.GetCount()? {
                let mgr: IAudioSessionManager2 = devices.Item(i)?.Activate(CLSCTX_ALL, None)?;
                let streams = mgr.GetSessionEnumerator()?;
                for j in 0..streams.GetCount()? {
                    let stream = streams.GetSession(j)?.cast::<IAudioSessionControl2>()?;
                    if stream.GetState()? == AudioSessionStateActive
                        && spotify_process(stream.GetProcessId()?).is_some()
                    {
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }
    fn route(&self, original: Option<&Route>) -> Result<(Route, IAudioSessionControl2)> {
        let mut found = None;
        unsafe {
            let devices = self
                .devices
                .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for i in 0..devices.GetCount()? {
                let dev = devices.Item(i)?;
                let mgr: IAudioSessionManager2 = dev.Activate(CLSCTX_ALL, None)?;
                let streams = mgr.GetSessionEnumerator()?;
                for j in 0..streams.GetCount()? {
                    let ctl = streams.GetSession(j)?.cast::<IAudioSessionControl2>()?;
                    let state = ctl.GetState()?;
                    if state == AudioSessionStateExpired
                        || (original.is_none() && state != AudioSessionStateActive)
                    {
                        continue;
                    }
                    let pid = ctl.GetProcessId()?;
                    let Some(created) = spotify_process(pid) else {
                        continue;
                    };
                    let r = Route {
                        endpoint: owned(dev.GetId()?)?,
                        instance: owned(ctl.GetSessionInstanceIdentifier()?)?,
                        pid,
                        created,
                    };
                    if original.is_some_and(|o| o != &r) {
                        ensure!(state != AudioSessionStateActive);
                        continue;
                    }
                    ensure!(found.is_none() && !r.instance.is_empty() && !r.endpoint.is_empty());
                    for role in [eConsole, eMultimedia] {
                        ensure!(
                            owned(
                                self.devices
                                    .GetDefaultAudioEndpoint(eRender, role)?
                                    .GetId()?
                            )? == r.endpoint
                        );
                    }
                    found = Some((r, ctl));
                }
            }
        }
        found.ok_or_else(|| anyhow::anyhow!("No verified Spotify stream"))
    }
    fn arm(&self, session: Session) -> Result<Ticket> {
        let (route, stream) = self.route(None)?;
        let lost = Flag::default();
        let changes: IMMNotificationClient = Watch {
            lost: lost.clone(),
            endpoint: route.endpoint.clone(),
        }
        .into();
        let events = changes.cast()?;
        let mut t = Ticket {
            session,
            route,
            lost: lost.clone(),
            devices: self.devices.clone(),
            stream,
            changes,
            events,
            manager: self.manager.clone(),
            sessions: None,
            playback: None,
        };
        unsafe {
            t.devices.RegisterEndpointNotificationCallback(&t.changes)?;
            t.stream.RegisterAudioSessionNotification(&t.events)?;
        }
        t.sessions = Some(
            self.manager
                .SessionsChanged(&TypedEventHandler::new(move |_, _| {
                    lost.store(true, SeqCst);
                    Ok(())
                }))?,
        );
        self.valid(&t)?;
        Ok(t)
    }
    fn valid(&self, t: &Ticket) -> Result<()> {
        ensure!(!t.lost.load(SeqCst) && self.session()?.as_ref() == Some(&t.session));
        self.route(Some(&t.route))?;
        ensure!(!t.lost.load(SeqCst));
        Ok(())
    }
    pub fn probe(&self) -> Result<i32> {
        let Some(s) = self.session()? else {
            return Ok(2);
        };
        Ok(if self.arm(s).is_ok() { 0 } else { 3 })
    }
}
impl Playback for Local {
    fn pause(&mut self, capture: bool, deadline: i64, stop: &AtomicBool) -> Result<bool> {
        if let Some(t) = &self.ticket {
            if self.valid(t).is_err()
                || t.session.GetPlaybackInfo()?.PlaybackStatus()? != Status::Paused
            {
                self.ticket = None;
            }
        }
        let Some(s) = self.session()? else {
            return Ok(false);
        };
        let info = s.GetPlaybackInfo()?;
        if info.PlaybackStatus()? != Status::Playing || !info.Controls()?.IsPauseEnabled()? {
            return Ok(false);
        }
        self.ticket = None;
        let mut pending = if capture {
            self.arm(s.clone()).ok()
        } else {
            None
        };
        // An ambiguous route can pause local audio but can never authorize play.
        if pending.is_none() && !self.playing_here()? {
            return Ok(false);
        }
        ensure!(
            self.session()?.as_ref() == Some(&s)
                && s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing
        );
        ensure!(allowed(deadline, stop) && s.TryPauseAsync()?.join()?);
        if let Some(t) = pending.as_mut() {
            for _ in 0..20 {
                if s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Paused {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            let lost = t.lost.clone();
            t.playback = Some(s.PlaybackInfoChanged(&TypedEventHandler::<Session, _>::new(
                move |sender, _| {
                    if sender
                        .as_ref()
                        .and_then(|s| s.GetPlaybackInfo().ok()?.PlaybackStatus().ok())
                        != Some(Status::Paused)
                    {
                        lost.store(true, SeqCst);
                    }
                    Ok(())
                },
            ))?);
            if s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Paused && self.valid(t).is_ok() {
                self.ticket = pending;
            }
        }
        Ok(true)
    }
    fn resume(&mut self, deadline: i64, stop: &AtomicBool) -> Result<()> {
        if let Some(t) = self.ticket.take() {
            self.valid(&t)?;
            let info = t.session.GetPlaybackInfo()?;
            ensure!(info.PlaybackStatus()? == Status::Paused && info.Controls()?.IsPlayEnabled()?);
            ensure!(
                allowed(deadline, stop)
                    && !t.lost.load(SeqCst)
                    && t.session.TryPlayAsync()?.join()?
            );
        }
        Ok(())
    }
    fn cancel(&mut self) {
        self.ticket = None;
    }
}

#[test]
fn only_spotify() {
    assert!(
        spotify_id("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify") && spotify_id("Spotify.EXE")
    );
    for id in ["chrome.exe", "Spotify Helper.exe", "msedge.exe", "YouTube"] {
        assert!(!spotify_id(id));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn watch() -> (Flag, IMMNotificationClient, IAudioSessionEvents) {
        let lost = Flag::default();
        let device: IMMNotificationClient = Watch {
            lost: lost.clone(),
            endpoint: "headphones".into(),
        }
        .into();
        let events = device.cast().unwrap();
        (lost, device, events)
    }
    #[test]
    fn removal_and_return_still_cancel() {
        let (lost, device, _) = watch();
        unsafe {
            device.OnDeviceRemoved(w!("other")).unwrap();
            assert!(!lost.load(SeqCst));
            device.OnDeviceRemoved(w!("headphones")).unwrap();
            device.OnDeviceAdded(w!("headphones")).unwrap();
        }
        assert!(lost.load(SeqCst));
    }
    #[test]
    fn changed_default_is_latched() {
        let (lost, device, _) = watch();
        unsafe {
            device
                .OnDefaultDeviceChanged(eCapture, eConsole, w!("mic"))
                .unwrap();
            assert!(!lost.load(SeqCst));
            device
                .OnDefaultDeviceChanged(eRender, eMultimedia, w!("speaker"))
                .unwrap();
            device
                .OnDefaultDeviceChanged(eRender, eMultimedia, w!("headphones"))
                .unwrap();
        }
        assert!(lost.load(SeqCst));
    }
    #[test]
    fn stream_expiry() {
        let (lost, _, stream) = watch();
        unsafe {
            stream.OnStateChanged(AudioSessionStateInactive).unwrap();
            assert!(!lost.load(SeqCst));
            stream.OnStateChanged(AudioSessionStateExpired).unwrap();
        }
        assert!(lost.load(SeqCst));
    }
    #[test]
    fn disconnected_session() {
        let (lost, _, stream) = watch();
        unsafe {
            stream
                .OnSessionDisconnected(DisconnectReasonDeviceRemoval)
                .unwrap();
        }
        assert!(lost.load(SeqCst));
    }
    #[test]
    fn recreated_process_is_a_new_route() {
        let route = |created| Route {
            endpoint: "same".into(),
            instance: "same".into(),
            pid: 42,
            created,
        };
        assert_ne!(route(10), route(20));
    }
}
