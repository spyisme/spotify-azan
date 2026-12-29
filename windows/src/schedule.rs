use super::*;
use chrono::Days;
use std::collections::BTreeSet;

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Settings {
    pub mode: String,
    pub country: String,
    pub city: String,
    pub zone: String,
    pub before: String,
    pub after: String,
    pub method: String,
    pub enabled: bool,
    pub client: String,
    pub linked: String,
}
impl Settings {
    pub fn validate(&self) -> Result<(chrono_tz::Tz, i64, i64)> {
        ensure!(
            matches!(self.mode.as_str(), "local" | "connected")
                && !self.city.trim().is_empty()
                && !self.country.trim().is_empty()
        );
        let zone = self.zone.parse()?;
        let parse = |s: &str| -> Result<i64> {
            let n = s.parse::<u16>()?;
            ensure!(n <= 999);
            Ok(60 * i64::from(n))
        };
        let (before, after) = (parse(&self.before)?, parse(&self.after)?);
        parse(&self.method)?;
        ensure!(before + after > 0);
        Ok((zone, before, after))
    }
    pub fn linked(&self) -> bool {
        !self.client.is_empty()
            && self.linked == self.client
            && home().join("tokens.json").is_file()
    }
    pub fn ready(&self) -> bool {
        self.mode == "local" || (self.linked() && home().join("connect.json").is_file())
    }
}
const PRAYERS: [&str; 5] = ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"];
type Times = Vec<(&'static str, i64)>;
pub fn times(s: &Settings, date: NaiveDate) -> Result<Times> {
    let zone = s.validate()?.0;
    let key = format!("{}:{}:{}:{}:{}", date, s.city, s.country, s.zone, s.method);
    let cache = load("prayers.json").unwrap_or(json!({}));
    let mut data = cache[&key].clone();
    let fetch = data.is_null();
    if fetch {
        let url = format!(
            "https://api.aladhan.com/v1/timingsByCity/{}",
            date.format("%d-%m-%Y")
        );
        let payload: Value = agent()?
            .get(&url)
            .query("city", &s.city)
            .query("country", &s.country)
            .query("method", &s.method)
            .query("timezonestring", &s.zone)
            .call()?
            .into_json()?;
        ensure!(payload["code"] == 200);
        data = payload["data"]["timings"].clone();
    }
    let mut out = Vec::new();
    let mut cleaned = json!({});
    for name in PRAYERS {
        let time =
            NaiveTime::parse_from_str(data[name].as_str().context("Missing prayer")?, "%H:%M")?;
        let local = zone
            .from_local_datetime(&date.and_time(time))
            .single()
            .context("Ambiguous time")?;
        cleaned[name] = json!(time.format("%H:%M").to_string());
        out.push((name, local.timestamp()));
    }
    if fetch {
        // Merge against the latest cache if a settings change or midnight
        // started another lookup while the HTTP request was in flight.
        static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = WRITE.lock().unwrap();
        let mut cache = load("prayers.json").unwrap_or(json!({}));
        let cutoff = (date - Days::new(2)).to_string();
        cache
            .as_object_mut()
            .context("Invalid cache")?
            .retain(|key, _| key >= &cutoff);
        cache[key] = cleaned;
        save("prayers.json", &cache)?;
    }
    Ok(out)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct State {
    completed: BTreeSet<String>,
    paused: BTreeSet<String>,
}
impl State {
    fn persist(&mut self, day: NaiveDate) -> Result<()> {
        let cutoff = (day - Days::new(1)).to_string();
        self.paused.retain(|s| s >= &cutoff);
        self.completed.retain(|s| s >= &cutoff);
        save("state.json", &json!(self))
    }
}

struct Window {
    key: String,
    start: i64,
    end: i64,
}
fn current(now: i64, day: NaiveDate, times: &Times, before: i64, after: i64) -> Option<Window> {
    times
        .iter()
        .filter(|(_, at)| now >= at - before && now < at + after + 30)
        .map(|(name, at)| Window {
            key: format!("{day}:{name}"),
            start: at - before,
            end: at + after,
        })
        .max_by_key(|w| w.start)
}

pub fn run(
    s: Settings,
    stop: &AtomicBool,
    emit: &(impl Fn(Value) + Clone + Send + 'static),
) -> Result<()> {
    let mut player: Box<dyn Playback> = if s.mode == "local" {
        Box::new(local::Local::new()?)
    } else {
        Box::new(connected::Connected::new(s.client.clone())?)
    };
    run_with_player(s, stop, emit, player.as_mut())
}

fn run_with_player(
    s: Settings,
    stop: &AtomicBool,
    emit: &(impl Fn(Value) + Clone + Send + 'static),
    player: &mut dyn Playback,
) -> Result<()> {
    let (zone, before, after) = s.validate()?;
    let mut state: State = if home().join("state.json").exists() {
        serde_json::from_value(load("state.json")?)?
    } else {
        State::default()
    };
    let mut day = None;
    let mut today = vec![];
    let mut tomorrow_ready = Arc::new(AtomicBool::new(false));
    // Tickets live only in memory. A restart must never authorize a resume.
    let mut pending = None;
    let (mut check, mut retry) = (0, 0);
    while !stop.load(SeqCst) {
        let date = Utc::now().with_timezone(&zone).date_naive();
        if day != Some(date) {
            today = times(&s, date)?;
            tomorrow_ready = Arc::new(AtomicBool::new(false));
            day = Some(date);
            retry = 0;
            emit(json!({"times":today}));
        }
        let now = Utc::now().timestamp();
        // Never wait for Isha playback checks to publish tomorrow's Fajr,
        // or let a network lookup delay a scheduled pause or resume.
        if !tomorrow_ready.load(SeqCst) && now >= retry {
            retry = now + 60;
            let ready = tomorrow_ready.clone();
            let settings = s.clone();
            let mut combined = today.clone();
            let publish = emit.clone();
            thread::spawn(move || {
                let result = times(&settings, date + Days::new(1));
                if Utc::now().with_timezone(&zone).date_naive() != date {
                    return;
                }
                match result {
                    Ok(next) => {
                        combined.extend(next);
                        ready.store(true, SeqCst);
                        publish(json!({"times":combined}));
                    }
                    Err(_) => publish(json!({"tomorrowUnavailable":true})),
                }
            });
        }
        let window = current(now, date, &today, before, after);
        if pending.as_ref() != window.as_ref().map(|w| &w.key) {
            player.cancel();
            pending = None;
        }
        if let Some(w) = window {
            if !state.completed.contains(&w.key) {
                if now < w.end {
                    let first = !state.paused.contains(&w.key);
                    match player.pause(first, w.end, stop) {
                        Ok(true) if first => {
                            state.paused.insert(w.key.clone());
                            state.persist(date)?;
                            pending = Some(w.key);
                        }
                        Err(_) => {
                            player.cancel();
                            pending = None;
                        }
                        _ => {}
                    }
                } else {
                    state.completed.insert(w.key.clone());
                    let paused = state.paused.remove(&w.key);
                    state.persist(date)?;
                    if paused && pending.take() == Some(w.key) && allowed(w.end + 30, stop) {
                        let _ = player.resume(w.end + 30, stop);
                    }
                    player.cancel();
                }
            }
        } else if !today
            .iter()
            .any(|(_, at)| *at - before > now && *at - before - now < 90)
        {
            if now >= check && !stop.load(SeqCst) {
                check = now + 86400;
                if let Err(e) = player.check(date) {
                    emit(json!({"warning":e.to_string()}));
                }
            }
        }
        for _ in 0..30 {
            if stop.load(SeqCst) {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    Ok(())
}

#[test]
fn boundaries() {
    let day = NaiveDate::from_ymd_opt(2026, 12, 29).unwrap();
    let t = vec![("Fajr", 1000)];
    assert!(current(939, day, &t, 60, 300).is_none());
    assert_eq!(current(940, day, &t, 60, 300).unwrap().end, 1300);
    assert!(current(1329, day, &t, 60, 300).is_some());
    assert!(current(1330, day, &t, 60, 300).is_none());
}
#[test]
fn deadline_and_stop_block_play() {
    let stop = AtomicBool::new(false);
    let now = Utc::now().timestamp();
    assert!(!allowed(now, &stop));
    assert!(allowed(now + 30, &stop));
    stop.store(true, SeqCst);
    assert!(!allowed(now + 30, &stop));
}
#[test]
fn invalid_settings() {
    let mut s = Settings {
        country: "Egypt".into(),
        city: "Cairo".into(),
        mode: "local".into(),
        zone: "Africa/Cairo".into(),
        before: "1".into(),
        after: "5".into(),
        method: "5".into(),
        ..Default::default()
    };
    let (_, before, after) = s.validate().unwrap();
    assert_eq!((before, after), (60, 300));
    s.before = "0".into();
    s.after = "0".into();
    assert!(s.validate().is_err());
    s.after = "1".into();
    s.zone = "Unknown".into();
    assert!(s.validate().is_err());
}

#[test]
fn starting_during_isha_publishes_tomorrows_fajr() {
    // Run with a private profile so the test never reads or changes real settings.
    const CHILD: &str = "AZAN_TEST_ISHA_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let dir = tempfile::tempdir().unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "schedule::starting_during_isha_publishes_tomorrows_fajr",
            ])
            .env(CHILD, "1")
            .env("LOCALAPPDATA", dir.path())
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    struct Silent;
    impl Playback for Silent {
        fn pause(&mut self, _: bool, _: i64, _: &AtomicBool) -> Result<bool> {
            Ok(false)
        }
        fn resume(&mut self, _: i64, _: &AtomicBool) -> Result<()> {
            panic!("No resume expected")
        }
        fn cancel(&mut self) {}
    }
    fs::create_dir_all(home()).unwrap();
    let now = Utc::now();
    let zone = if now.format("%H").to_string().parse::<u8>().unwrap() < 12 {
        chrono_tz::Etc::GMTMinus9
    } else {
        chrono_tz::Etc::GMTPlus3
    };
    let local = now.with_timezone(&zone);
    let date = local.date_naive();
    let tomorrow = date + Days::new(1);
    let s = Settings {
        mode: "local".into(),
        country: "Test".into(),
        city: "Test".into(),
        zone: zone.to_string(),
        method: "5".into(),
        before: "1".into(),
        after: "5".into(),
        ..Default::default()
    };
    let mut cache = json!({});
    for day in [date, tomorrow] {
        cache[format!("{day}:Test:Test:{zone}:5")] = json!({"Fajr":"05:18","Dhuhr":"06:00","Asr":"07:00","Maghrib":"08:00","Isha":local.format("%H:%M").to_string()});
    }
    save("prayers.json", &cache).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let (tx, rx) = mpsc::channel();
    let worker = thread::spawn(move || {
        run_with_player(
            s,
            &flag,
            &move |v| {
                let _ = tx.send(v);
            },
            &mut Silent,
        )
    });
    let first = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(first["times"].as_array().unwrap().len(), 5);
    let second = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    stop.store(true, SeqCst);
    worker.join().unwrap().unwrap();
    let expected = zone
        .from_local_datetime(&tomorrow.and_hms_opt(5, 18, 0).unwrap())
        .unwrap()
        .timestamp();
    assert_eq!(second["times"][5], json!(["Fajr", expected]));
}
