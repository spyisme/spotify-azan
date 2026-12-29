#![windows_subsystem = "windows"]
mod local;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{NaiveDate, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc,
    },
    thread,
    time::Duration,
};

fn allowed(deadline: i64, stop: &AtomicBool) -> bool {
    !stop.load(SeqCst) && Utc::now().timestamp() < deadline
}
trait Playback {
    fn pause(&mut self, capture: bool, deadline: i64, stop: &AtomicBool) -> Result<bool>;
    fn resume(&mut self, deadline: i64, stop: &AtomicBool) -> Result<()>;
    fn cancel(&mut self);
    fn check(&mut self, _day: NaiveDate) -> Result<()> {
        Ok(())
    }
}
fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("SpotifyAzan")
}
fn load(name: &str) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(home().join(name))?)?)
}
fn save(name: &str, v: &Value) -> Result<()> {
    let file = tempfile::NamedTempFile::new_in(home())?;
    serde_json::to_writer(file.as_file(), v)?;
    file.persist(home().join(name))?;
    Ok(())
}
fn agent() -> Result<ureq::Agent> {
    Ok(ureq::AgentBuilder::new()
        .tls_connector(Arc::new(native_tls::TlsConnector::new()?))
        .timeout(Duration::from_secs(20))
        .redirects(0)
        .build())
}
mod connected;
mod schedule;
use schedule::Settings;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::windows::IconExtWindows,
    window::WindowBuilder,
};
use tray_icon::{
    MouseButton, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem},
};
use windows::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::{
            Threading::CreateMutexW,
            WinRT::{RO_INIT_MULTITHREADED, RoInitialize},
        },
        UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW},
    },
    core::w,
};

enum Msg {
    Input(String),
    Output(u64, Value),
    Show,
    Toggle,
    Quit,
}
struct Worker {
    proxy: EventLoopProxy<Msg>,
    id: u64,
    stop: Arc<AtomicBool>,
    lock: Arc<std::sync::Mutex<()>>,
}
impl Worker {
    fn launch(&mut self, action: String, mut s: Settings) {
        self.stop.store(true, SeqCst);
        self.stop = Arc::default();
        self.id += 1;
        let (stop, id, tx, lock) = (
            self.stop.clone(),
            self.id,
            self.proxy.clone(),
            self.lock.clone(),
        );
        thread::spawn(move || {
            let _guard = lock.lock().unwrap();
            if stop.load(SeqCst) {
                return;
            }
            let emit = move |v: Value| {
                let _ = tx.send_event(Msg::Output(id, v));
            };
            let mut task = || -> Result<()> {
                unsafe {
                    RoInitialize(RO_INIT_MULTITHREADED)?;
                }
                match action.as_str() {
                    "login" => {
                        connected::login(&s.client)
                            .context("Sign-in failed. Check your Client ID and redirect URI.")?;
                        s.linked = s.client.clone();
                        s.enabled = false;
                        let pairing = home().join("connect.json");
                        if pairing.exists() {
                            fs::remove_file(pairing)?;
                        }
                    }
                    "pair" => {
                        ensure!(s.linked());
                        connected::pair(|code| emit(json!({"code":code})), &stop)
                            .context("Pairing failed or expired. Request another code.")?;
                        s.enabled = true;
                    }
                    "logout" => {
                        for file in ["tokens.json", "connect.json", "state.json"] {
                            let p = home().join(file);
                            if p.exists() {
                                fs::remove_file(p)?;
                            }
                        }
                        s.linked.clear();
                        s.enabled = false;
                    }
                    "save" | "start" => {}
                    _ => anyhow::bail!("Unknown setup step"),
                }
                if stop.load(SeqCst) {
                    return Ok(());
                }
                if action != "start" {
                    s.validate()?;
                    save("settings.json", &json!(s))?;
                }
                emit(json!({"settings":s,"linked":s.linked(),"ready":s.ready(),"action":action}));
                if s.enabled && s.ready() {
                    s.validate()?;
                    while !stop.load(SeqCst) {
                        if schedule::run(s.clone(), &stop, &emit).is_err() {
                            emit(
                                json!({"warning":"Check your location, Spotify and internet connection. Retrying…"}),
                            );
                            for _ in 0..100 {
                                if stop.load(SeqCst) {
                                    break;
                                }
                                thread::sleep(Duration::from_millis(100));
                            }
                        }
                    }
                }
                Ok(())
            };
            if let Err(e) = task() {
                emit(json!({"error":e.to_string()}));
            }
        });
    }
}

fn initial() -> Result<Settings> {
    let mut s: Settings = if home().join("settings.json").exists() {
        serde_json::from_value(load("settings.json")?)?
    } else {
        Settings {
            country: "Egypt".into(),
            city: "Cairo".into(),
            zone: "Africa/Cairo".into(),
            method: "5".into(),
            before: "1".into(),
            after: "5".into(),
            ..Default::default()
        }
    };
    if s.mode.is_empty() && !s.client.is_empty() {
        s.mode = "connected".into();
    }
    Ok(s)
}
fn run() -> Result<()> {
    fs::create_dir_all(home())?;
    let arg = std::env::args().nth(1).unwrap_or_default();
    if arg == "--check-local" {
        unsafe {
            RoInitialize(RO_INIT_MULTITHREADED)?;
        }
        std::process::exit(local::Local::new()?.probe()?);
    }
    if arg == "--check-build" {
        let mut s = initial()?;
        if s.mode.is_empty() {
            s.mode = "local".into();
        }
        ensure!(schedule::times(&s, Utc::now().date_naive())?.len() == 5);
        connected::check_bundle()?;
        return Ok(());
    }
    let _mutex = unsafe { CreateMutexW(None, false, w!("Local\\SpotifyAzanDesktop"))? };
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        anyhow::bail!("Already running. Open Spotify Azan from the system tray.")
    }
    let event_loop = EventLoopBuilder::<Msg>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title("Spotify Azan")
        .with_resizable(false)
        .with_window_icon(Some(tao::window::Icon::from_resource(32512, None)?))
        .with_inner_size(LogicalSize::new(530., 530.))
        .build(&event_loop)?;
    let menu = Menu::new();
    let show = MenuItem::new("Open Spotify Azan", true, None);
    let toggle = MenuItem::new("Start scheduling", false, None);
    let quit = MenuItem::with_id("quit", "Quit", true, None);
    menu.append_items(&[&show, &toggle, &quit])?;
    let tray = TrayIconBuilder::new()
        .with_icon(tray_icon::Icon::from_resource(32512, None)?)
        .with_tooltip("Spotify Azan")
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .build()?;
    let proxy = event_loop.create_proxy();
    let toggle_id = toggle.id().clone();
    MenuEvent::set_event_handler(Some(move |e: MenuEvent| {
        let msg = if e.id == toggle_id {
            Msg::Toggle
        } else if e.id == "quit" {
            Msg::Quit
        } else {
            Msg::Show
        };
        let _ = proxy.send_event(msg);
    }));
    let proxy = event_loop.create_proxy();
    TrayIconEvent::set_event_handler(Some(move |e| {
        if matches!(
            e,
            TrayIconEvent::Click {
                button: MouseButton::Left,
                ..
            }
        ) {
            let _ = proxy.send_event(Msg::Show);
        }
    }));
    let html = include_str!("app.html")
        .replace("__ZONES__", include_str!("../zones.json"))
        .replace("__LOGO__", &STANDARD.encode(include_bytes!("../logo.png")))
        .replace(
            "__SKY__",
            &STANDARD.encode(include_bytes!("../horizon.png")),
        );
    let mut context = wry::WebContext::new(Some(home().join("WebView")));
    let proxy = event_loop.create_proxy();
    // WebView2 uses a data URI for NavigateToString. Only allow the initial document.
    let initial_navigation = AtomicBool::new(true);
    let view = wry::WebViewBuilder::new_with_web_context(&mut context)
        .with_html(html)
        .with_navigation_handler(move |url| {
            (url == "about:blank" || url.starts_with("data:text/html"))
                && initial_navigation.swap(false, SeqCst)
        })
        .with_ipc_handler(move |req| {
            let _ = proxy.send_event(Msg::Input(req.body().clone()));
        })
        .build(&window)
        .context("Install Microsoft Edge WebView2 Runtime to open Spotify Azan.")?;
    let mut last_warning = String::new();
    let mut worker = Worker {
        proxy: event_loop.create_proxy(),
        id: 0,
        stop: Arc::default(),
        lock: Arc::default(),
    };
    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        let send = |v: Value| {
            let _ = view.evaluate_script(&format!("receive({v})"));
        };
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => window.set_visible(false),
            Event::UserEvent(Msg::Show) => {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
            }
            Event::UserEvent(Msg::Quit) => {
                worker.stop.store(true, SeqCst);
                // Let the observer close its pipes and delete the temporary executable.
                for _ in 0..30 {
                    if worker.lock.try_lock().is_ok() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(Msg::Toggle) => send(json!({"toggle":true})),
            Event::UserEvent(Msg::Output(id, v)) if id == worker.id => {
                if let Some(s) = v.get("settings") {
                    last_warning.clear();
                    toggle.set_enabled(v["ready"] == true);
                    toggle.set_text(if s["enabled"] == true {
                        "Stop scheduling"
                    } else {
                        "Start scheduling"
                    });
                }
                if let Some(text) = v["warning"].as_str() {
                    let _ = tray.set_tooltip(Some(text));
                    if text != last_warning && !window.is_visible() {
                        let notice = text.to_owned();
                        thread::spawn(move || unsafe {
                            let _ = MessageBoxW(
                                None,
                                &windows::core::HSTRING::from(notice),
                                w!("Spotify Azan"),
                                windows::Win32::UI::WindowsAndMessaging::MB_ICONINFORMATION,
                            );
                        });
                    }
                    last_warning = text.to_owned();
                }
                send(v);
            }
            Event::UserEvent(Msg::Input(input)) => {
                let Ok(v) = serde_json::from_str::<Value>(&input) else {
                    return;
                };
                let action = v["action"].as_str().unwrap_or("");
                match action {
                    "start" => match initial() {
                        Ok(s) => worker.launch(action.into(), s),
                        Err(_) => send(json!({"error":"Could not read settings.json."})),
                    },
                    "resize" => {
                        if let Some(h) = v["height"].as_u64() {
                            window.set_inner_size(LogicalSize::new(530., h.clamp(300, 720) as f64));
                        }
                    }
                    "dashboard" => {
                        let _ = open::that("https://developer.spotify.com/dashboard");
                    }
                    "pairSite" => {
                        let _ = open::that("https://spotify.com/pair");
                    }
                    "tip" => {
                        let _ = tray.set_tooltip(v["text"].as_str());
                    }
                    "save" | "pair" | "logout" | "login" => {
                        if let Ok(s) = serde_json::from_value::<Settings>(v["settings"].clone()) {
                            toggle.set_enabled(false);
                            worker.launch(action.into(), s);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    });
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e:?}");
        if std::env::args().len() == 1 {
            unsafe {
                let _ = MessageBoxW(
                    None,
                    &windows::core::HSTRING::from(e.to_string()),
                    w!("Spotify Azan"),
                    MB_ICONERROR,
                );
            }
        }
        std::process::exit(1)
    }
}
