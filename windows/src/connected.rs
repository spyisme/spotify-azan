//! Premium PKCE, Web API playback and the bundled read-only Connect observer.
use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    os::windows::process::CommandExt,
    process::{Child, Command, Stdio},
    time::Instant,
};
use url::Url;
const REDIRECT: &str = "http://127.0.0.1:8888/callback";
const TOKENS: &str = "tokens.json";
const PAIR: &str = "connect.json";

fn exchange(client: &str, fields: &[(&str, &str)], old: &Value) -> Result<Value> {
    let mut args = fields.to_vec();
    args.push(("client_id", client));
    let mut t: Value = agent()?
        .post("https://accounts.spotify.com/api/token")
        .send_form(&args)?
        .into_json()?;
    ensure!(t["access_token"].as_str().is_some_and(|s| !s.is_empty()));
    if !t["refresh_token"].is_string() {
        t["refresh_token"] = old["refresh_token"].clone();
    }
    ensure!(t["refresh_token"].is_string());
    t["authorized_on"] = if old["authorized_on"].is_string() {
        old["authorized_on"].clone()
    } else {
        json!(Utc::now().date_naive().to_string())
    };
    t["expires_at"] = json!(Utc::now().timestamp() + t["expires_in"].as_i64().unwrap_or(3600) - 90);
    save(TOKENS, &t)?;
    Ok(t)
}
pub fn login(client: &str) -> Result<()> {
    ensure!(client.len() == 32 && client.bytes().all(|b| b.is_ascii_alphanumeric()));
    let listener = TcpListener::bind("127.0.0.1:8888")?;
    listener.set_nonblocking(true)?;
    let verifier = B64.encode(rand::random::<[u8; 32]>());
    let state = B64.encode(rand::random::<[u8; 32]>());
    let challenge = B64.encode(Sha256::digest(verifier.as_bytes()));
    let url = Url::parse_with_params(
        "https://accounts.spotify.com/authorize",
        &[
            ("response_type", "code"),
            ("client_id", client),
            ("redirect_uri", REDIRECT),
            (
                "scope",
                "user-read-playback-state user-modify-playback-state",
            ),
            ("state", &state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ],
    )?;
    open::that(url.as_str())?;
    let start = Instant::now();
    while start.elapsed().as_secs() < 180 {
        let (mut stream, _) = match listener.accept() {
            Ok(pair) => pair,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        let mut line = String::new();
        use std::io::Read;
        BufReader::new((&stream).take(8192)).read_line(&mut line)?;
        let path = line.split_whitespace().nth(1).unwrap_or("");
        if !path.starts_with("/callback?") {
            continue;
        }
        let url = Url::parse(REDIRECT)?.join(path)?;
        let args = url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        if args.get("state").map(|s| s.as_ref()) != Some(state.as_str()) {
            continue;
        }
        let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nReturn to Spotify Azan to finish setup.");
        let code = args.get("code").context("Authorization denied")?;
        exchange(
            client,
            &[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", REDIRECT),
                ("code_verifier", &verifier),
            ],
            &Value::Null,
        )?;
        return Ok(());
    }
    anyhow::bail!("Sign-in timed out")
}

struct Helper(tempfile::TempDir);
impl Helper {
    fn new() -> Result<Self> {
        let dir = tempfile::tempdir_in(home())?;
        let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/connect.gz"));
        let mut src = flate2::read::GzDecoder::new(&bytes[..]);
        std::io::copy(
            &mut src,
            &mut fs::File::create(dir.path().join("azan-connect.exe"))?,
        )?;
        Ok(Self(dir))
    }
    fn start(&self, mode: &str) -> Result<Child> {
        Ok(Command::new(self.0.path().join("azan-connect.exe"))
            .arg(mode)
            .arg(home().join(PAIR))
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?)
    }
}
struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Process {
    fn finish(&mut self, timeout: u64, stop: &AtomicBool) -> Result<()> {
        let start = Instant::now();
        while !stop.load(SeqCst) && start.elapsed().as_secs() < timeout {
            if let Some(status) = self.0.try_wait()? {
                ensure!(status.success(), "Pair Spotify again in Settings.");
                return Ok(());
            }
            thread::sleep(Duration::from_millis(100));
        }
        anyhow::bail!("Connect timed out")
    }
}
pub fn pair(send: impl Fn(String), stop: &AtomicBool) -> Result<()> {
    let helper = Helper::new()?;
    let mut proc = Process(helper.start("pair")?);
    let mut line = String::new();
    let mut reader = BufReader::new(proc.0.stderr.take().unwrap());
    while reader.read_line(&mut line)? > 0 {
        if let Some((_, suffix)) = line.split_once("with code ") {
            let code = suffix
                .split_whitespace()
                .next()
                .context("Missing pairing code")?;
            ensure!(code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
            send(code.to_string());
            break;
        }
        line.clear();
    }
    proc.finish(600, stop)
}
struct Observer {
    proc: Process,
    rx: mpsc::Receiver<Value>,
    route: Value,
}
impl Observer {
    fn start(helper: &Helper, device: &str) -> Result<Self> {
        let mut proc = Process(helper.start("watch")?);
        let stdout = proc.0.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Some(val) = line.ok().and_then(|s| serde_json::from_str(&s).ok()) else {
                    break;
                };
                if tx.send(val).is_err() {
                    break;
                }
            }
        });
        let route: Value = rx.recv_timeout(Duration::from_secs(10))?;
        ensure!(
            !device.is_empty()
                && route["device_id"] == device
                && route["output"].as_object().is_some_and(|m| !m.is_empty())
        );
        Ok(Self { proc, rx, route })
    }
    fn verify(&mut self) -> Result<()> {
        self.proc.0.stdin.as_mut().unwrap().write_all(b"verify\n")?;
        ensure!(
            self.rx.recv_timeout(Duration::from_secs(10))? == self.route
                && self.proc.0.try_wait()?.is_none()
        );
        Ok(())
    }
}
pub struct Connected {
    client: String,
    observer: Option<Observer>,
    helper: Helper,
    http: ureq::Agent,
}
impl Connected {
    pub fn new(client: String) -> Result<Self> {
        Ok(Self {
            client,
            observer: None,
            helper: Helper::new()?,
            http: agent()?,
        })
    }
    fn token(&self, force: bool) -> Result<String> {
        let mut t = load(TOKENS)?;
        if force || t["expires_at"].as_f64().unwrap_or_default() <= Utc::now().timestamp() as f64 {
            t = exchange(
                &self.client,
                &[
                    ("grant_type", "refresh_token"),
                    (
                        "refresh_token",
                        t["refresh_token"].as_str().context("Sign in again")?,
                    ),
                ],
                &t,
            )?;
        }
        Ok(t["access_token"].as_str().context("Sign in again")?.into())
    }
    fn player(&self) -> Result<(Value, String)> {
        for force in [false, true] {
            let token = self.token(force)?;
            match self
                .http
                .get("https://api.spotify.com/v1/me/player")
                .set("Authorization", &format!("Bearer {token}"))
                .call()
            {
                Err(ureq::Error::Status(401, _)) if !force => continue,
                response => {
                    let r = response?;
                    return Ok((
                        if r.status() == 200 {
                            r.into_json()?
                        } else {
                            Value::Null
                        },
                        token,
                    ));
                }
            }
        }
        anyhow::bail!("Sign in again")
    }
    fn command(&self, action: &str, device: &str, token: &str) -> Result<()> {
        let r = self
            .http
            .put(&format!("https://api.spotify.com/v1/me/player/{action}"))
            .query("device_id", device)
            .set("Authorization", &format!("Bearer {token}"))
            .call()?;
        ensure!(matches!(r.status(), 200 | 204));
        Ok(())
    }
}
fn active(p: &Value) -> Option<&str> {
    let d = &p["device"];
    if d["is_active"] != true || d["is_restricted"] != false {
        return None;
    }
    d["id"].as_str().filter(|s| !s.is_empty())
}
impl Playback for Connected {
    fn pause(&mut self, capture: bool, deadline: i64, stop: &AtomicBool) -> Result<bool> {
        let (p, token) = self.player()?;
        if p["is_playing"] != true {
            return Ok(false);
        }
        self.observer = None;
        let id = active(&p).context("No active device")?;
        let observer = if capture {
            Observer::start(&self.helper, id).ok()
        } else {
            None
        };
        ensure!(allowed(deadline, stop));
        self.command("pause", id, &token)?;
        self.observer = observer;
        Ok(true)
    }
    fn resume(&mut self, deadline: i64, stop: &AtomicBool) -> Result<()> {
        let Some(mut obs) = self.observer.take() else {
            return Ok(());
        };
        let (p, token) = self.player()?;
        let id = active(&p).context("No active device")?;
        ensure!(p["is_playing"] == false && obs.route["device_id"] == id);
        obs.verify()?;
        ensure!(allowed(deadline, stop));
        self.command("play", id, &token)
    }
    fn cancel(&mut self) {
        self.observer = None;
    }
    fn check(&mut self, day: NaiveDate) -> Result<()> {
        self.token(false).context("Check your Spotify sign-in.")?;
        let t = load(TOKENS)?;
        if let Some(date) = t["authorized_on"].as_str() {
            let age = (day - date.parse::<NaiveDate>()?).num_days();
            ensure!(
                age < 173,
                "Spotify authorization may expire. Sign in again in Settings."
            );
        }
        Process(self.helper.start("check")?).finish(30, &AtomicBool::new(false))
    }
}
#[test]
fn active_device_required() {
    assert_eq!(
        active(&json!({"device":{"is_active":true,"id":"x","is_restricted":false}})),
        Some("x")
    );
    assert!(active(&json!({"device":{"is_active":false,"id":"x"}})).is_none());
}
pub fn check_bundle() -> Result<()> {
    let helper = Helper::new()?;
    let status = helper.start("version")?.wait()?;
    ensure!(status.code() == Some(2));
    Ok(())
}
