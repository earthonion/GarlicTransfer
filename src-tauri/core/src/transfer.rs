//! Pairing, downloads and uploads: the Python backend does the exchange with
//! the PS5, this module starts it, follows it and always ends it.
use crate::app::{name_titles, path_of, unknown, App};
use crate::error::{At, Error, Result};
use crate::files;
use crate::host::Pick;
use crate::i18n::t;
use crate::js::{list, merge, Js};
use crate::layout::{self, console_manifest, metadata_path};
use crate::oracle::{Options, Relay};
use crate::settings::Settings;
use crate::watch::{Silence, Verdict, PATIENCE, STOPPED};
use crate::{bail, console, extras, garlic, pairings, process, python, storage};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(PartialEq, Clone, Copy, Debug)]
enum Kind { Pair, Download, Upload }

/// One transfer, from its start to the end of its programs.
pub struct Session {
    kind: Kind,
    completed: AtomicBool,
    awaiting_selection: AtomicBool,
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    relay: Mutex<Option<Relay>>,
    /// Its temporary files, removed with it.
    folders: Mutex<Vec<PathBuf>>,
    output: String,
    upload: Mutex<Upload>,
}

struct Upload {
    silence: Silence,
    /// When to stop waiting for the PS5 to come back, and what to say then.
    finish: Option<(Instant, &'static str)>,
    announced: bool,
    signalled: bool,
    data: bool,
    sent: bool,
    /// The PS5 closed its connection of commands, or of files.
    command_closed: bool,
    data_closed: bool,
    reboot: bool,
    reboot_done: bool,
}

const STALLED: &str = "The PS5 has not answered for a minute. If it asks you to confirm the copy, confirm on the PS5. If it shows an error, or this save is already on the PS5, click Cancel.";
const SILENT: &str = "The PS5 stopped answering before any save data was sent.";
const CLOSED_AFTER_POWER: &str = "The PS5 ended Data Transfer right after the power button step, before asking for any save (connection closed after 0/24 bytes).";
const CLOSED_EARLY: &str = "The console closed the connection before any save data was sent. Please retry Data Transfer.";

impl Session {
    fn new(kind: Kind, output: &str) -> Arc<Self> {
        Arc::new(Self {
            kind, completed: AtomicBool::new(false), awaiting_selection: AtomicBool::new(false), child: Mutex::default(), stdin: Mutex::default(),
            relay: Mutex::default(), folders: Mutex::default(), output: output.into(),
            upload: Mutex::new(Upload { silence: Silence::new(PATIENCE), finish: None, announced: false, signalled: false, data: false, sent: false, command_closed: false, data_closed: false, reboot: false, reboot_done: false }),
        })
    }

    fn done(&self) -> bool {
        self.completed.load(Ordering::SeqCst)
    }

    fn write(&self, message: &Value) -> Result<()> {
        match self.stdin.lock().unwrap().as_mut() {
            Some(stdin) => Ok(stdin.write_all(format!("{message}\n").as_bytes()).and_then(|()| stdin.flush())?),
            None => bail!("The transfer has already ended."),
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        for folder in self.folders.lock().unwrap().drain(..) {
            let _ = files::remove_tree(&folder);
        }
    }
}

/// Seconds to wait for the keys of a transfer: a little less than the backend
/// (poc/dt_ppr_client.py), so that the reason is the one shown.
const KEYS_WAIT: u64 = 590;

/// The pairing window chosen in Settings, in seconds: 5 minutes by default.
fn pairing_window(minutes: &Value) -> u64 {
    let minutes = minutes.number();
    (if (1.0..=30.0).contains(&minutes) { minutes.round() } else { 5.0 }) as u64 * 60
}

/// PS5 save data can only be asked for on ports under 1024: root on Linux.
#[cfg(target_os = "linux")]
fn needs_root() -> bool {
    unsafe { libc::getuid() != 0 }
}

#[cfg(not(target_os = "linux"))]
fn needs_root() -> bool {
    false
}

#[cfg(unix)]
fn owner() -> Vec<(&'static str, String)> {
    unsafe { vec![("DT_PAIRING_UID", libc::getuid().to_string()), ("DT_PAIRING_GID", libc::getgid().to_string())] }
}

#[cfg(not(unix))]
fn owner() -> Vec<(&'static str, String)> {
    Vec::new()
}

/// The entries of a JSON answer, with the names of their games.
fn named(mut answer: Value) -> Value {
    name_titles(&mut answer);
    answer
}

impl App {
    // ---- Session ----

    fn is_active(&self, session: &Arc<Session>) -> bool {
        self.active.lock().unwrap().as_ref().is_some_and(|active| Arc::ptr_eq(active, session))
    }

    fn transfer_available(&self) -> Result<()> {
        self.stable_network()?;
        // The saves are sent: this upload only waited for the PS5 to restart.
        let finished = self.active.lock().unwrap().clone().filter(|session| {
            let upload = session.upload.lock().unwrap();
            session.kind == Kind::Upload && upload.sent && !upload.reboot
        });
        if let Some(session) = finished {
            self.say("[upload] Closed the previous upload session: its saves were already sent.");
            session.completed.store(true, Ordering::SeqCst);
            self.stop_transfer();
        }
        if self.transferring() {
            bail!("another transfer is already running");
        }
        if self.editor.running() {
            bail!("Finish the current save operation first.");
        }
        if self.storage_count.load(Ordering::SeqCst) > 0 {
            bail!("Finish the current save storage operation first.");
        }
        Ok(())
    }

    fn start(&self, session: &Arc<Session>) -> Result<()> {
        self.transfer_available()?;
        *self.active.lock().unwrap() = Some(session.clone());
        Ok(())
    }

    pub fn stop_transfer(&self) {
        let Some(session) = self.active.lock().unwrap().take() else { return };
        session.relay.lock().unwrap().take();
        // End of input: dt_source closes by itself, even when it runs as root.
        session.stdin.lock().unwrap().take();
        if let Some(child) = session.child.lock().unwrap().as_mut() {
            python::stop(child);
        }
        if session.kind == Kind::Download && !session.done() && !session.output.is_empty() {
            let app = self.arc();
            std::thread::spawn(move || {
                for _ in 0..100 {
                    if session.child.lock().unwrap().as_mut().is_none_or(|child| !matches!(child.try_wait(), Ok(None))) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                let removed = crate::temp::remove_partial(Path::new(&session.output), 0);
                if removed > 0 {
                    app.say(&format!("[download] Removed {removed} unfinished file(s) of the stopped download."));
                }
            });
        }
    }

    fn finish(&self, session: &Arc<Session>, error: Option<Error>) {
        if !self.is_active(session) {
            return;
        }
        let message = error.map(|error| {
            // Why the relay gave no keys, rather than that it gave none.
            let reason = session.relay.lock().unwrap().as_ref().map(Relay::last_error).unwrap_or_default();
            if reason.is_empty() || !error.message.contains("key oracle closed the connection without keys") {
                return error.message;
            }
            let origin = if reason.starts_with("GarlicSaves") { "" } else { "GarlicSaves: " };
            format!("{origin}{reason} ({error})")
        });
        self.stop_transfer();
        self.apply_pending_pairing();
        match message {
            Some(message) => self.send("error", json!({ "message": message })),
            None if !session.done() => self.send("status", json!({ "message": STOPPED })),
            None => {}
        }
    }

    fn complete(&self, session: &Arc<Session>, message: &str) {
        if self.is_active(session) && !session.completed.swap(true, Ordering::SeqCst) {
            self.send("done", json!({ "message": message }));
            self.stop_transfer();
        }
    }

    /// Starts a program of the session and sends its lines to `line`; returns
    /// its exit code at the end.
    fn follow(&self, session: &Arc<Session>, mut command: Command, input: &Value, prefix: &'static str, mut line: impl FnMut(&str)) -> Result<i32> {
        let program = PathBuf::from(command.get_program());
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().at("start", &program)?;
        *session.stdin.lock().unwrap() = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        *session.child.lock().unwrap() = Some(child);
        if !self.is_active(session) {
            // Canceled while it was starting.
            session.stdin.lock().unwrap().take();
            python::stop(session.child.lock().unwrap().as_mut().unwrap());
        }
        if !input.is_null() {
            let _ = session.write(input);
        }
        let (app, current) = (self.arc(), session.clone());
        let errors = std::thread::spawn(move || {
            let mut lines = 0;
            for text in BufReader::new(stderr).lines().map_while(std::io::Result::ok) {
                if app.is_active(&current) && !text.trim().is_empty() {
                    lines += 1;
                    app.say(&format!("{prefix}{}", text.trim()));
                }
            }
            lines
        });
        let mut reader = BufReader::new(stdout);
        let mut data = Vec::new();
        while reader.read_until(b'\n', &mut data).is_ok_and(|size| size > 0) {
            let text = String::from_utf8_lossy(&data).trim_end_matches(['\r', '\n']).to_string();
            data.clear();
            if self.is_active(session) && !text.trim().is_empty() {
                line(&text);
            }
        }
        let errors = errors.join().unwrap_or(0);
        let code = loop {
            if let Some(status) = session.child.lock().unwrap().as_mut().unwrap().try_wait()? {
                break status.code().unwrap_or(-1);
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        // The pairing helper only writes there when something went wrong.
        Ok(if code == 0 && errors > 0 && session.kind == Kind::Pair { -2 } else { code })
    }

    /// The keys come from GarlicSaves, or from a jailbroken PS5.
    fn prepare_oracle(&self, options: &mut Value, session: &Arc<Session>, wait: u64) -> Result<()> {
        if !options.key("useRemoteOracle").truthy() {
            let host = options.key("oracleHost").text().to_string();
            let port = Settings::port(options, "oraclePort", crate::worker::KEYS_PORT);
            self.helper.ensure_keys(&host, port)?;
            self.say(&format!("[oracle] using {host}:{port}"));
            return Ok(());
        }
        if !options.key("workerKey").truthy() {
            self.host.emit("device:event", json!({ "type": "required" }));
            bail!("Authorize the app first!");
        }
        // Stops before the PS5 is asked for anything.
        if self.free_queue_suspended() {
            self.say(&format!("[oracle] {}", garlic::SUSPENDED));
            bail!("{}", garlic::SUSPENDED);
        }
        let server = options["serverUrl"].string();
        let (app, current) = (Arc::downgrade(&self.arc()), Arc::downgrade(session));
        let (failing, failed) = (app.clone(), current.clone());
        let gate = app.clone();
        let relay = Relay::start(Options {
            server: server.clone(), key: options["workerKey"].string(), proxy: options.key("proxyUrl").string(), wait: Duration::from_secs(wait),
            log: Arc::new(move |message| if let (Some(app), Some(session)) = (app.upgrade(), current.upgrade()) {
                if app.is_active(&session) { app.say(message) }
            }),
            // Pairing asks again after a passing error, never after a refusal
            // that will not change today.
            failed: Box::new(move |error| if let (Some(app), Some(session)) = (failing.upgrade(), failed.upgrade()) {
                if session.kind == Kind::Pair && ["FREE_QUEUE_SUSPENDED", "FREE_DAILY_LIMIT"].contains(&error.code.as_str()) {
                    app.finish(&session, Some(error.clone()));
                }
            }),
            suspended: Box::new(move || gate.upgrade().is_some_and(|app| app.free_queue_suspended())),
        })?;
        options["oracleHost"] = "127.0.0.1".into();
        options["oraclePort"] = relay.port.into();
        *session.relay.lock().unwrap() = Some(relay);
        self.say(&format!("[oracle] using volunteer workers through {server}"));
        Ok(())
    }

    /// Priority Queue members go on when the free queue is suspended.
    fn free_queue_suspended(&self) -> bool {
        let settings = self.load();
        let app = self.arc();
        let within = |work: Box<dyn FnOnce(&App) -> Value + Send>| {
            let (send, receive) = std::sync::mpsc::channel();
            let app = app.clone();
            std::thread::spawn(move || send.send(work(&app)));
            receive.recv_timeout(Duration::from_secs(4)).unwrap_or_default()
        };
        let (server, proxy) = (settings["serverUrl"].string(), settings["proxyUrl"].string());
        let stats = within(Box::new(move |app| app.garlic.read(&server, &proxy, false).unwrap_or_default()));
        garlic::free_queue_closed(&stats) && !garlic::priority_active(&within(Box::new(move |_| garlic::read_account(&settings))))
    }

    // ---- Download ----

    fn download(&self, options: &Value) -> Result {
        self.transfer_available()?;
        let mut options = options.clone();
        if options.key("consoleManifest").truthy() {
            let library = [options.key("libraryRoot"), options.key("profileRoot")].into_iter().find(|path| path.truthy()).map(Js::text).unwrap_or("").to_string();
            if library.trim().is_empty() {
                bail!("Choose the saves library folder.");
            }
            let library = files::resolve(library);
            let output = layout::console_profile(&library, options.key("hostId"))?;
            options = merge(&options, json!({ "libraryRoot": files::text(library), "output": files::text(output) }));
        }
        // The interface never chooses the pairing file.
        options.as_object_mut().unwrap().shift_remove("approvalPrefixPath");
        let paired = if options.key("hostId").truthy() && options.key("systemVersion").truthy() {
            pairings::existing(&self.pairing_root()?, &options)?
        } else {
            None
        };
        if paired.is_none() && options.key("accountId").text().trim().is_empty() {
            return self.pair(&options);
        }
        let pairing_options = options.clone();
        if let Some(file) = &paired {
            options["approvalPrefixPath"] = files::text(file).into();
        }
        let session = Session::new(Kind::Download, options.key("output").text());
        self.start(&session)?;
        self.watch.begin("download", &json!({ "consoleName": options.key("historyConsole") }));
        let app = self.arc();
        std::thread::spawn(move || {
            let mut refused = false;
            let result = app.run_download(&session, options, &mut refused);
            let running = app.is_active(&session);
            app.finish(&session, result.err());
            // A refused saved pairing: pair again right away.
            if refused && running && !app.transferring() {
                if let Err(error) = app.pair(&pairing_options) {
                    app.say(&format!("[pairing] Pair this PS5 again: {error}"));
                }
            }
        });
        Ok(Value::Null)
    }

    fn run_download(&self, session: &Arc<Session>, mut options: Value, refused: &mut bool) -> Result<()> {
        self.prepare_oracle(&mut options, session, KEYS_WAIT)?;
        if !self.is_active(session) {
            return Ok(());
        }
        let mut command = self.python.module("dt_backend", &["download", "-"]);
        if options.key("consoleManifest").truthy() {
            let folder = files::temporary_folder(&self.temp.folder("downloads")?, "download-")?;
            session.folders.lock().unwrap().push(folder.clone());
            command.env("DT_DOWNLOAD_SESSION_ROOT", folder);
        }
        let mut failure = String::new();
        let code = self.follow(session, command, &options, "", |line| {
            let Ok(event) = serde_json::from_str::<Value>(line) else { return self.say(line) };
            match event.key("type").text() {
                "" => self.say(line),
                "error" => failure = event.key("message").string(),
                "pairingRejected" => {
                    *refused = pairings::set_aside(&path_of(options.key("approvalPrefixPath"))).is_some();
                    self.say("[pairing] The PS5 refused the saved pairing. It has been forgotten.");
                }
                kind => {
                    match kind {
                        "done" => session.completed.store(true, Ordering::SeqCst),
                        "ready" => session.awaiting_selection.store(true, Ordering::SeqCst),
                        _ => {}
                    }
                    let kind = kind.to_string();
                    self.send(&kind, event);
                }
            }
        })?;
        if code != 0 && !session.done() {
            bail!("{}", if failure.is_empty() { format!("The download stopped unexpectedly (code {code}).") } else { failure });
        }
        Ok(())
    }

    /// Answers the backend that waits for the choice of saves.
    fn choose(&self, answer: Value, refusal: &str) -> Result {
        let session = self.active.lock().unwrap().clone();
        let Some(session) = session.filter(|session| session.awaiting_selection.swap(false, Ordering::SeqCst)) else { bail!("{refusal}") };
        session.write(&answer)?;
        Ok(Value::Null)
    }

    // ---- Pairing ----

    fn pair(&self, options: &Value) -> Result {
        self.transfer_available()?;
        if console::ipv4(options.key("clientHost").text()).is_none() {
            bail!("Discover and select a PS5 IPv4 address first");
        }
        let prefix = pairings::prefix_path(&self.pairing_root()?, options)?;
        files::make_private_folder(prefix.parent().unwrap())?;
        let session = Session::new(Kind::Pair, "");
        self.start(&session)?;
        self.send("pairingStarted", json!({}));
        let (app, options) = (self.arc(), options.clone());
        std::thread::spawn(move || {
            let result = app.run_pairing(&session, &options, &prefix);
            let paired = result.is_ok() && session.done() && app.is_active(&session);
            app.finish(&session, result.err());
            if paired {
                app.send("paired", json!({ "message": if app.remembers_pairings() {
                    "Pairing saved for this PS5. Return to its home screen, then browse saves."
                } else {
                    "PS5 paired for this session. Return to its home screen, then browse saves."
                } }));
            }
        });
        Ok(Value::Null)
    }

    fn run_pairing(&self, session: &Arc<Session>, options: &Value, prefix: &Path) -> Result<()> {
        let window = pairing_window(options.key("pairWaitMinutes"));
        let mut oracle = options.clone();
        self.prepare_oracle(&mut oracle, session, window)?;
        if !self.is_active(session) {
            return Ok(());
        }
        let mut command = self.python.module("dt_pair", &["-"]);
        if needs_root() {
            let resources = json!(files::text(&self.python.resources));
            command = process::command("pkexec");
            command.arg("/usr/bin/env").args(owner().iter().map(|(name, value)| format!("{name}={value}")))
                .arg(self.python.program()).args(["-u", "-c", &format!("import sys, runpy; sys.path.insert(0, {resources}); \
                    sys.argv = ['poc.dt_pair', '-']; runpy.run_module('poc.dt_pair', run_name='__main__')")])
                .current_dir(&self.python.work);
        }
        let request = json!({ "ps5Ip": options["clientHost"], "hostId": options["hostId"], "systemVersion": options["systemVersion"],
            "oracleHost": oracle["oracleHost"], "oraclePort": Settings::port(&oracle, "oraclePort", 9022), "prefixPath": files::text(prefix), "duration": window });
        let mut failure = String::new();
        let code = self.follow(session, command, &request, "[helper] ", |line| {
            // Anything else is not repeated: it could hold the request.
            let event: Value = serde_json::from_str(line).unwrap_or_default();
            match event.key("type").text() {
                "status" => self.send("status", json!({ "message": event.key("message").string() })),
                "error" => failure = event.key("message").string(),
                "paired" => match self.pairing_root().and_then(|root| pairings::existing(&root, options)) {
                    Ok(Some(_)) => session.completed.store(true, Ordering::SeqCst),
                    _ => failure = "Pairing helper did not save a valid identifier".into(),
                },
                _ => failure = "Pairing helper sent an unreadable response".into(),
            }
        })?;
        if !session.done() || code > 0 {
            bail!("{}", match code {
                _ if !failure.is_empty() => failure,
                -2 => "Pairing helper failed".into(),
                code => format!("Pairing exited with status {code}"),
            });
        }
        Ok(())
    }

    // ---- Upload ----

    fn upload(&self, options: &Value) -> Result {
        let session = Session::new(Kind::Upload, "");
        self.start(&session)?;
        let names: Vec<String> = list(options.key("historyTitles")).iter().take(50).map(|title| {
            let title = title.string();
            if files::title_folder(&title) { format!("{} ({})", crate::titles::title_name(&title), title.to_uppercase()) } else { title }
        }).collect();
        let entries = options.key("entryIds");
        self.watch.begin("upload", &json!({ "names": names, "count": list(entries).len().max(1), "consoleName": options.key("historyConsole"),
            "userName": options.key("userName"), "queue": options.key("historyQueue") }));
        let (app, options) = (self.arc(), options.clone());
        std::thread::spawn(move || {
            let result = app.run_upload(&session, options);
            app.finish(&session, result.err());
        });
        Ok(Value::Null)
    }

    fn run_upload(&self, session: &Arc<Session>, mut options: Value) -> Result<()> {
        self.prepare_metadata(&mut options, session)?;
        if !self.is_active(session) {
            return Ok(());
        }
        self.prepare_oracle(&mut options, session, KEYS_WAIT)?;
        if !self.is_active(session) {
            return Ok(());
        }
        let prefix = pairings::prefix_path(&self.pairing_root()?, &options)?;
        files::make_private_folder(prefix.parent().unwrap())?;
        let output = files::resolve(options.key("output").text());
        let in_metadata = |name: &str, given: &Value| if given.truthy() { given.string() } else { files::text(metadata_path(&output).join(name)) };
        let port = |name: &str, fallback| Settings::port(&options, name, fallback);
        let ports = [port("sourcePort", 1004), port("dataPort", 1005), port("discoveryPort", 1006)];
        let name = options.key("uploadDisplayName").text();
        let kind = options.key("uploadKind").text();
        let mut variables: Vec<(&str, String)> = vec![
            ("DT_METADATA", files::text(files::resolve(options["metadata"].text()))),
            ("DT_ASSETS", files::text(files::resolve(options["assets"].text()))),
            ("DT_MANIFEST", files::text(files::resolve(options["uploadManifest"].text()))),
            ("DT_USER_REGISTRY", in_metadata("user-registry.json", options.key("userRegistry"))),
            ("DT_UPLOAD_KIND", if kind.is_empty() { "save".into() } else { kind.into() }),
            ("DT_LOG", in_metadata("dt-source.log", options.key("transferLog"))),
            ("DT_PAIRING_PREFIX", files::text(&prefix)),
            ("DT_EXPECTED_HOST_ID", options["hostId"].string()),
            ("DT_EXIT_ON_EOF", "1".into()),
            ("DT_AUTO_POWER", "1".into()),
            ("DT_PORT", ports[0].to_string()),
            ("DT_DATA_PORT", ports[1].to_string()),
            ("DT_DISCOVERY_PORT", ports[2].to_string()),
            ("DT_HOST_NAME", if name.is_empty() { "GarlicTransfer".into() } else { name.into() }),
            ("DT_ORACLE_HOST", options["oracleHost"].string()),
            ("DT_ORACLE_PORT", Settings::port(&options, "oraclePort", 9022).to_string()),
        ];
        variables.extend(owner());
        for (variable, option) in [("DT_ADVERTISE", "advertiseAddress"), ("DT_SYSTEM_VERSION", "systemVersion")] {
            if options.key(option).truthy() {
                variables.push((variable, options[option].string()));
            }
        }
        let mut command = self.python.module("dt_source", &[]);
        if needs_root() && ports.iter().any(|port| *port < 1024) {
            command = process::command("pkexec");
            command.args(["/usr/bin/env", &format!("PYTHONPATH={}", self.python.resources.display())])
                .args(variables.iter().map(|(name, value)| format!("{name}={value}"))).arg(self.python.program()).args(["-u", "-m", "poc.dt_source"])
                .current_dir(&self.python.work);
            self.say("[privilege] authenticate to bind Data Transfer ports 1004–1006");
        } else {
            command.envs(variables);
        }
        self.watch_upload(session);
        let code = self.follow(session, command, &Value::Null, "", |line| self.upload_line(session, line))?;
        if self.is_active(session) && !session.done() {
            if session.upload.lock().unwrap().sent && code == 0 {
                self.complete(session, "Save upload completed. The console closed the transfer session.");
            } else if code != 0 {
                bail!("source emulator exited with status {code}");
            }
        }
        Ok(())
    }

    /// Ends an upload the PS5 left waiting.
    fn watch_upload(&self, session: &Arc<Session>) {
        let (app, session) = (self.arc(), session.clone());
        std::thread::spawn(move || while app.is_active(&session) {
            std::thread::sleep(Duration::from_secs(1));
            let busy = session.relay.lock().unwrap().as_ref().is_some_and(Relay::busy);
            let (verdict, over) = {
                let mut upload = session.upload.lock().unwrap();
                let over = upload.finish.filter(|(end, _)| Instant::now() >= *end);
                (upload.silence.check(busy), over)
            };
            if let Some((_, message)) = over {
                app.complete(&session, message);
            }
            match verdict {
                Verdict::Warn if app.is_active(&session) => app.send("status", json!({ "step": 3, "message": STALLED, "level": "warning" })),
                Verdict::Stop => app.finish(&session, Some(Error::new(SILENT))),
                _ => {}
            }
        });
    }

    /// Where the upload stands, read from the lines of dt_source.
    fn upload_line(&self, session: &Arc<Session>, line: &str) {
        let mut line = line;
        while let Some(rest) = line.strip_prefix("[dt] ").filter(|rest| rest.starts_with('[')) {
            line = rest;
        }
        self.say(line);
        let lower = line.to_lowercase();
        let has = |text: &str| line.contains(text);
        let (mut status, mut done, mut failure) = (None, None, None);
        {
            let mut upload = session.upload.lock().unwrap();
            if has("[tcp] connection from") {
                upload.finish = None;
                upload.command_closed = false;
                if !upload.sent && !upload.reboot {
                    upload.silence.start();
                }
            }
            upload.silence.touch();
            if has("type 'power'") && !upload.announced {
                upload.announced = true;
                status = Some("Sending the source power signal automatically in 1 second.");
            }
            let waiting = has("[tcp] waiting for the next command connection");
            upload.command_closed |= waiting;
            if has("[data] connection from") {
                upload.data_closed = false;
            }
            upload.data_closed |= has("[data] connection closed") || has("[data] session ended:") || lower.contains("[data] response complete cmd=0xb3");
            // The question of the PS5 is not enough: it may leave before the answer.
            if lower.contains("response complete cmd=0xb3") && !upload.sent {
                upload.sent = true;
                upload.silence.end();
                status = Some("Save data sent. Waiting for the console to disconnect.");
            }
            // The PS5 can send B0 and 93 as a handshake, before the saves.
            if lower.contains("response complete cmd=0xb0") && upload.sent && !upload.reboot {
                upload.reboot = true;
                status = Some("Reboot requested. Waiting for the console to reconnect for reboot authentication.");
            }
            if lower.contains("response complete cmd=0x93") && upload.reboot && !upload.reboot_done {
                upload.reboot_done = true;
                status = Some("Reboot authentication acknowledged. Finishing the transfer.");
            }
            let command_ended = has("[cmd] session ended:");
            let data_ended = has("[data] session ended:");
            if upload.sent && !upload.reboot && lower.contains("response complete cmd=0x94") {
                done = Some("Save upload completed. The client may reboot to finish.");
            } else if upload.reboot_done && (command_ended || upload.sent && (data_ended || waiting)) {
                done = Some("Save upload and reboot authentication completed.");
            } else if upload.sent && !upload.reboot && upload.command_closed && upload.data_closed {
                // Both are closed: only a restart of the PS5 can still follow.
                upload.finish = Some((Instant::now() + Duration::from_secs(5), "Save upload completed. The console closed the transfer session."));
            } else if upload.sent && waiting {
                upload.finish = Some(if upload.reboot {
                    (Instant::now() + Duration::from_secs(240), "Saves sent. The PS5 did not reconnect after restarting. Check the save on the PS5.")
                } else {
                    (Instant::now() + Duration::from_secs(45), "Saves sent. The PS5 closed Data Transfer, so the transfer is finished.")
                });
            }
            upload.signalled |= has("[dt] power-button simulation signalled");
            upload.data |= has("[data] connection from");
            if done.is_none() && !upload.sent && !upload.reboot && (command_ended || data_ended) {
                let keys = regex::Regex::new(r"key oracle closed the connection without keys \(\d+/40 bytes\)").unwrap();
                failure = Some(if upload.signalled && !upload.data && has("[cmd] session ended: connection closed after 0/24 bytes") {
                    CLOSED_AFTER_POWER.to_string()
                } else {
                    // The key oracle gave up, not the PS5.
                    keys.find(line).map_or(CLOSED_EARLY, |found| found.as_str()).to_string()
                });
            }
        }
        if let Some(message) = status {
            self.status(message);
        }
        if let Some(message) = done {
            self.complete(session, message);
        }
        if let Some(message) = failure {
            self.finish(session, Some(Error::new(message)));
        }
    }

    /// What the PS5 will read: the metadata of the saves to send.
    fn prepare_metadata(&self, options: &mut Value, session: &Arc<Session>) -> Result<()> {
        let entries: Vec<String> = list(options.key("entryIds")).iter().map(Js::string).collect();
        if entries.iter().any(|id| id.starts_with("LocalFolder/")) {
            bail!("Decrypt and resign LocalFolder saves to an account before uploading.");
        }
        let stored = options.key("storage").truthy();
        if stored {
            let library = self.library()?;
            let chosen = if options.key("libraryRoot").truthy() { options.key("libraryRoot") } else { options.key("profileRoot") };
            let same = |value: &Value, path: &Path| files::real_path(value.text()).is_ok_and(|real| real == path);
            if !same(chosen, &library.root) || !same(options.key("storageRoot"), &library.saves) || !same(options.key("assets"), &library.saves) {
                bail!("Save storage changed. Refresh the library before uploading.");
            }
            options["libraryRoot"] = files::text(&library.root).into();
            options["assets"] = files::text(&library.saves).into();
        }
        let output = options.key("output").string();
        let source = layout::resolve_metadata(options.key("metadata").text(), &output)?;
        let receiving = console_manifest(&source)?;
        if receiving.is_none() && options.key("consoleManifest").truthy() {
            bail!("Browse the receiving PS5 to save its console profile before uploading.");
        }
        if receiving.as_ref().is_some_and(|manifest| !manifest.document["consoleId"].text().eq_ignore_ascii_case(options.key("hostId").text())) {
            bail!("The saved console profile does not match the receiving PS5. Select the console again.");
        }
        let kind = options.key("uploadKind").string();
        let external = kind == "external";
        let folder = match &receiving {
            Some(_) => {
                let folder = files::temporary_folder(&self.temp.folder("uploads")?, "upload-")?;
                session.folders.lock().unwrap().push(folder.clone());
                folder
            }
            None => metadata_path(Path::new(&output)),
        };
        files::make_folder(&folder)?;
        let path = |name: &str| files::text(folder.join(name));
        if receiving.is_none() && external {
            options["assets"] = files::text(layout::other_data(Path::new(&output), &format!("external-save-{}", files::now()))).into();
        }
        let text = |name: &str| options.key(name).string();
        let user = text("userName");
        let mut args: Vec<String> = ["--output", &path("generated-metadata.db"), "--user-id", &text("userId"), "--assets", &text("assets"),
            "--user-name", if user.is_empty() { "user" } else { &user }, "--manifest-output", &path("generated-upload-manifest.json")].map(String::from).to_vec();
        let mut add = |parts: &[&str]| args.extend(parts.iter().map(|part| part.to_string()));
        let image = [text("externalImage"), text("titleId")];
        match &receiving {
            Some(_) if kind == "other" => bail!("Console manifests currently support save uploads."),
            Some(manifest) => {
                add(&["--console-manifest", &files::text(&manifest.path), "--registry-output", &path("user-registry.json"), "--payload-output", &path("assets")]);
                if external {
                    add(&["--external-image", &image[0], "--title-id", &image[1]]);
                    if options.key("externalAccountId").truthy() {
                        add(&["--external-account-id", &text("externalAccountId")]);
                    }
                }
            }
            None => {
                if external {
                    add(&["--external-image", &image[0], "--title-id", &image[1]]);
                } else if kind == "other" {
                    add(&["--other"]);
                }
                add(&["--source", &files::text(&source)]);
                if !external && kind != "other" {
                    for (flag, name) in [("--server-url", "serverUrl"), ("--worker-key", "workerKey")] {
                        if options.key(name).truthy() {
                            add(&[flag, &text(name)]);
                        }
                    }
                }
            }
        }
        if stored {
            if receiving.is_none() || external || kind == "other" {
                bail!("Select shared storage saves separately from external files.");
            }
            let selection = folder.join("storage-selection.json");
            files::write_private(&selection, json!(entries).to_string().as_bytes())?;
            add(&["--storage-root", &text("libraryRoot"), "--storage-selection", &files::text(selection)]);
        } else {
            for id in &entries {
                add(&["--entry-id", id]);
            }
        }
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let mut output = String::new();
        let code = self.follow(session, self.python.module("dt_metadata", &args), &Value::Null, "", |line| output += &format!("{line}\n"))?;
        if !self.is_active(session) {
            bail!("Upload canceled.");
        }
        if code != 0 {
            bail!("{}", if output.trim().is_empty() { "metadata generation failed" } else { output.trim() });
        }
        let made = path("generated-metadata.db");
        options["uploadManifest"] = path("generated-upload-manifest.json").into();
        if receiving.is_some() {
            options["assets"] = path("assets").into();
            options["userRegistry"] = path("user-registry.json").into();
            options["transferLog"] = path("dt-source.log").into();
        }
        self.say(&format!("[metadata] generated {made} for {} save(s)", entries.len().max(1)));
        options["metadata"] = made.into();
        Ok(())
    }

    // ---- Search and lists ----

    pub(crate) fn discover(&self, arguments: &[&str]) -> Result<Vec<Value>> {
        let module = arguments[0];
        let found = self.python.json(module, &arguments[1..], "console discovery failed")?;
        // Not the console this app plays for the PS5.
        Ok(list(found.key("consoles")).iter().filter(|found| !console::emulated(found)).cloned().collect())
    }

    fn consoles(&self, options: &Value) -> Result {
        let target = options.key("targetHost").text();
        let routes = if console::ipv4(target).is_some() { json!([{ "bind": "", "target": target }]) } else { console::discovery_routes() }.to_string();
        let port = Settings::port(options, "discoveryPort", 1006).to_string();
        let found = self.discover(&["dt_discovery", "--routes", &routes, "--port", &port])?;
        let selected = options.key("hostId").text().trim().to_uppercase();
        let named: Vec<Value> = found.iter().map(|item| {
            let chosen = options.key("profileId").is_string() && !selected.is_empty() && item.key("hostId").text().trim().to_uppercase() == selected;
            if chosen { merge(item, json!({ "profileId": options["profileId"] })) } else { item.clone() }
        }).collect();
        let root = if options.key("profileRoot").truthy() { options.key("profileRoot") } else { options.key("output") };
        let root = if root.text().trim().is_empty() { self.load().key("output").clone() } else { root.clone() };
        if let Err(error) = console::record_names(&path_of(&root), &named) {
            self.say(&format!("[discovery] Consoles found, but their names could not be saved: {error}"));
        }
        Ok(found.into())
    }

    fn users(&self, metadata: &str) -> Result {
        let answer = match console_manifest(Path::new(metadata))? {
            Some(manifest) => self.python.json("dt_console_manifest", &["users", &files::text(manifest.path)], "Could not read the console profile.")?,
            None => {
                let file = layout::resolve_metadata(metadata, "")?;
                if !file.exists() {
                    bail!("Browse the console to obtain user metadata.");
                }
                self.python.json("dt_backend", &["users", &files::text(file)], "could not read metadata users")?
            }
        };
        Ok(answer.key("users").as_array().cloned().unwrap_or_default().into())
    }

    fn inventory(&self, request: &Value) -> Result {
        let selected = if request.is_object() { request.key("metadata").text() } else { request.text() };
        if selected.is_empty() {
            bail!("Browse the receiving PS5 to save its console profile.");
        }
        let Some(manifest) = console_manifest(Path::new(selected))? else {
            let file = files::text(layout::resolve_metadata(selected, "")?);
            let answer = self.python.json("dt_backend", &["inventory", &file], "could not read metadata inventory")?;
            let list = |name: &str| answer.key(name).as_array().cloned().unwrap_or_default();
            return Ok(named(json!({ "users": list("users"), "entries": list("entries") })));
        };
        let path = files::text(&manifest.path);
        if request.key("storage").truthy() {
            let users = self.users(&path)?;
            let mut inventory = self.storage_inventory()?;
            let entries: Vec<Value> = list(&inventory["entries"]).iter().filter(|entry| entry["localSource"] != "localfolder").cloned().collect();
            inventory["users"] = users;
            inventory["entries"] = entries.into();
            return Ok(inventory);
        }
        let mut args = vec!["inventory", path.as_str()];
        if request.key("assets").truthy() {
            args.extend(["--assets", request["assets"].text()]);
        }
        self.python.json("dt_console_manifest", &args, "Could not read the console profile.").map(named)
    }

    fn open_download(&self, selected: &Value) -> Result {
        let (output, id) = (selected.key("output").text(), selected.key("entryId").number());
        if output.trim().is_empty() || !(0.0..=f64::from(u32::MAX)).contains(&id) || id.fract() != 0.0 {
            bail!("Select a downloaded save to open its location.");
        }
        let (root, id) = (files::resolve(output), id as u32);
        let found = layout::manifest_entry(&root, id).and_then(|entry| {
            let mut result = Err(Error::new("The downloaded save files no longer exist."));
            for file in list(&entry["files"]) {
                result = layout::local_save_file(&root, id, file.key("file").text());
                if result.is_ok() {
                    break;
                }
            }
            result
        });
        match found {
            Ok(file) => {
                self.host.show_in_folder(&file);
                Ok(files::text(file).into())
            }
            // Not a complete save, but its folder is there.
            Err(error) => match layout::console_save_folder(&root, id)? {
                Some(folder) => {
                    self.host.open_path(&folder)?;
                    Ok(files::text(folder).into())
                }
                None => Err(error),
            },
        }
    }

    // ---- Commands ----

    fn extract_external(&self, archive: &Path, output: &Value) -> Result {
        let folder = files::text(layout::other_data(&path_of(output), &format!("external-zip-{}", files::now())));
        let result = self.python.json("dt_export_zip", &["extract", "--archive", &files::text(archive), "--out", &folder], "zip operation failed")?;
        Ok(json!({ "folder": folder, "titleId": result.key("title_id") }))
    }

    /// Exports or replaces a file of a save, wherever it is stored.
    fn local_file(&self, options: &Value, replace: bool) -> Result {
        if self.transferring() {
            bail!("stop the active transfer before {} a local save", if replace { "replacing" } else { "exporting" });
        }
        let other = if replace { path_of(options.key("source")) } else {
            let Some(folder) = self.pick_folder() else { return Ok(Value::Null) };
            folder
        };
        let (id, name) = (options.key("entryId"), options.key("filename").text());
        if ["pc", "localfolder"].contains(&options.key("localSource").text()) {
            return self.with_storage(id, options.key("storageRoot"), |library| {
                let selection = self.stored_selection(library, options.key("localSource").text(), &id.string(), name)?;
                if replace { storage::replace(&self.backups(options.key("localSource").text()), &selection, &other, &|message| self.say(&format!("[storage] {message}"))) }
                else { storage::export(&selection, &other) }
            });
        }
        self.python.json("dt_local_saves", &[if replace { "import" } else { "export" }, options.key("assets").text(), &id.string(), name, &files::text(other)],
            "local save operation failed")
    }

    pub(crate) fn backups(&self, source: &str) -> PathBuf {
        self.places.data.join("local-pc").join(if source == "localfolder" { "local-folder-backups" } else { "backups" })
    }

    pub(crate) fn stored_selection(&self, library: &crate::app::Library, source: &str, id: &str, name: &str) -> Result<storage::Selection> {
        if source == "localfolder" {
            storage::local_selection(&storage::local_folder(&library.root)?, id, name)
        } else {
            storage::selection(&library.saves, id, name)
        }
    }

    pub(crate) fn transfer_command(self: &Arc<Self>, command: &str, first: &Value, _second: &Value) -> Result {
        let path = |path: Option<PathBuf>| Ok(path.map_or(Value::Null, |path| files::text(path).into()));
        match command {
            "transfer:download" => self.download(first),
            "transfer:pair" => self.pair(first),
            "transfer:upload" => self.upload(first),
            "transfer:cancel" => {
                self.stop_transfer();
                if let Some(line) = self.watch.end("stopped", &json!(STOPPED)) {
                    self.say(&line);
                }
                self.send("canceled", json!({ "message": STOPPED }));
                Ok(Value::Null)
            }
            "transfer:select" => {
                if list(first).is_empty() {
                    bail!("select at least one save");
                }
                self.choose(json!({ "entryIds": first }), "no download session is waiting for a selection")
            }
            "transfer:finish" => self.choose(json!({ "action": "finish" }), "no download session is ready to finish"),
            "transfer:power" => {
                let session = self.active.lock().unwrap().clone();
                if let Some(stdin) = session.filter(|session| session.kind == Kind::Upload).as_ref().and_then(|session| session.stdin.lock().unwrap().as_mut().map(|stdin| stdin.write_all(b"power\n"))) {
                    stdin?;
                }
                Ok(Value::Null)
            }
            "transfer:pair-status" => {
                let known = first.key("hostId").truthy() && first.key("systemVersion").truthy();
                Ok((known && pairings::existing(&self.pairing_root()?, first)?.is_some()).into())
            }
            "transfer:pair-info" => Ok(pairings::info(&self.pairing_root()?, first)),
            "transfer:pair-infos" => pairings::infos(&self.pairing_root()?, first),
            "transfer:forget-pairing" => {
                self.transfer_available()?;
                let mut removed = pairings::forget(&self.places.data, first)?;
                if !self.remembers_pairings() {
                    removed += pairings::forget(&self.pairing_root()?, first)?;
                }
                Ok(json!({ "status": "unpaired", "removed": removed }))
            }
            "transfer:clear-pairings" => {
                self.transfer_available()?;
                let mut cleared = pairings::forget_all(&self.places.data)?;
                if !self.remembers_pairings() {
                    cleared = cleared.max(pairings::forget_all(&self.pairing_root()?)?);
                }
                Ok(json!({ "cleared": cleared }))
            }
            "transfer:users" => self.users(first.text()),
            "transfer:inventory" => self.inventory(first),
            "transfer:discover" => self.consoles(first),
            "transfer:open-download-folder" => self.open_download(first),
            "local:inventory" => self.python.json("dt_local_saves", &["list", first.text()], "local save list failed").map(named),
            "local:profiles" => self.python.json("dt_local_saves", &["profiles", first.text()], "local save profiles failed"),
            "local:export" => self.local_file(first, false),
            "local:import" => self.local_file(first, true),
            "storage:state" => self.with_storage(&Value::Null, &Value::Null, |library| Ok(json!({ "root": files::text(&library.saves),
                "libraryRoot": files::text(&library.root), "active": true, "warnings": [] }))),
            "storage:inventory" => self.storage_inventory(),
            "upload:external-info" => Ok(extras::external_info(first.key("image").text())),
            "upload:dropped-item" => {
                let dropped = first.key("droppedPath").text();
                match extras::dropped_item(dropped)? {
                    "save" => Ok(json!({ "kind": "save", "path": extras::stage_external(&[dropped.into()], first.key("output").text())?.map(files::text) })),
                    "folder" => Ok(json!({ "kind": "folder", "path": dropped })),
                    _ if first.key("output").text().trim().is_empty() => bail!("Choose a saves folder in Settings first."),
                    _ => Ok(merge(&json!({ "kind": "zip" }), self.extract_external(Path::new(dropped), first.key("output"))?)),
                }
            }
            "dialog:output" | "dialog:assets" | "dialog:external-folder" => path(self.pick_folder()),
            "dialog:metadata" => path(self.pick(Pick { filters: vec![(t("SQLite metadata"), vec!["db"]), (t("All files"), Vec::new())], ..Default::default() }).into_iter().next()),
            "dialog:external-save" => {
                let output = first.key("output").text().trim();
                // For an upload, the save and its .bin key can be chosen together.
                let chosen = self.pick(Pick { multiple: !output.is_empty(), filters: vec![(t("All files"), Vec::new())], ..Default::default() });
                if output.is_empty() { path(chosen.into_iter().next()) } else { path(extras::stage_external(&chosen, output)?) }
            }
            "dialog:external-zip" => match self.pick_file(&t("ZIP archive"), vec!["zip"]) {
                Some(archive) => self.extract_external(&archive, first.key("output")),
                None => Ok(Value::Null),
            },
            "dialog:export-zip" => {
                let id = first.key("entryId").string();
                let name = match first.key("suggestedName").text() { "" => format!("save-entry-{id}.zip"), name => name.into() };
                let Some(target) = self.pick_save(&name, Some(("ZIP archive", "zip"))) else { return Ok(Value::Null) };
                let target = files::text(target);
                if first.key("storage").truthy() {
                    return self.with_storage(first.key("entryId"), first.key("output"), |library| self.python.json("dt_storage",
                        &["export", &files::text(&library.root), "--entry", &id, "--out", &target], "zip operation failed"));
                }
                self.python.json("dt_export_zip", &["export", "--library", first.key("output").text(), "--entry-id", &id, "--out", &target], "zip operation failed")
            }
            _ => unknown(command),
        }
    }
}
