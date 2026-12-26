//! Downloads, pairing and uploads, with small programs in place of the Python
//! backend: what the interface receives, and what is left when they stop.
use garlic_core::app::{App, Places};
use garlic_core::files;
use garlic_core::testing::TestHost;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

const BACKEND: &str = r#"
import json, os, sys, time
options = json.loads(sys.stdin.readline())
def emit(**event): print(json.dumps(event), flush=True)
if options.get("refuse"):
    emit(type="pairingRejected"); emit(type="error", message="The PS5 refused."); sys.exit(1)
assert len(open(options["approvalPrefixPath"], "rb").read()) == 32
emit(type="log", message="oracle %s:%s" % (options["oracleHost"], options["oraclePort"]))
emit(type="entries", entries=[{"id": 1, "title": "PPSA01325"}])
emit(type="ready", message="Choose saves.")
chosen = json.loads(sys.stdin.readline())
emit(type="status", message="chosen " + json.dumps(chosen))
if options.get("hang"):
    os.makedirs(options["output"], exist_ok=True); time.sleep(60)
emit(type="downloaded", entryIds=chosen["entryIds"])
emit(type="done", message="Download complete.")
"#;
const PAIR: &str = r#"
import json, sys
request = json.loads(sys.stdin.readline())
print(json.dumps({"type": "status", "message": "Pairing listener ready."}), flush=True)
if request["ps5Ip"].endswith("9"):
    print(json.dumps({"type": "error", "message": "The PS5 left."}), flush=True); sys.exit(1)
open(request["prefixPath"], "wb").write(bytes(32))
print(json.dumps({"type": "paired"}), flush=True)
"#;
const METADATA: &str = r#"
import sys
if "--entry-id" not in sys.argv: print("no save"); sys.exit(1)
open(sys.argv[sys.argv.index("--output") + 1], "w").write("db")
"#;
const SOURCE: &str = r#"
import os, sys, time
assert os.environ["DT_EXPECTED_HOST_ID"] and open(os.environ["DT_METADATA"]).read() == "db"
for line in os.environ["DT_HOST_NAME"].split("|"):
    print(line, flush=True); time.sleep(0.05)
sys.stdin.read()
"#;

struct Fixture { root: PathBuf, app: Arc<App>, host: Arc<TestHost> }

/// Linux asks for the password with pkexec: here a program that runs the rest
/// of its command line, as after the right password.
#[cfg(target_os = "linux")]
fn without_password() {
    use std::os::unix::fs::PermissionsExt;
    static DONE: std::sync::Once = std::sync::Once::new();
    DONE.call_once(|| {
        let folder = files::temporary_folder(&std::env::temp_dir(), "garlic-pkexec-").unwrap();
        let program = folder.join("pkexec");
        std::fs::write(&program, "#!/bin/sh\nexec \"$@\"\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = std::env::var("PATH").unwrap_or_default();
        std::env::set_var("PATH", format!("{}:{path}", folder.display()));
    });
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.app.close();
        let _ = files::remove_tree(&self.root);
    }
}

impl Fixture {
    fn new() -> Self {
        #[cfg(target_os = "linux")]
        without_password();
        let root = files::real_path(files::temporary_folder(&std::env::temp_dir(), "garlic-transfer-").unwrap()).unwrap();
        let poc = root.join("app/poc");
        std::fs::create_dir_all(&poc).unwrap();
        for (name, code) in [("dt_backend", BACKEND), ("dt_pair", PAIR), ("dt_metadata", METADATA), ("dt_source", SOURCE), ("__init__", "")] {
            std::fs::write(poc.join(format!("{name}.py")), code).unwrap();
        }
        // The Python of the Windows app only sees the folder it is in.
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../build/windows-python");
        if cfg!(windows) && bundled.is_dir() {
            garlic_core::extras::copy_folder(&bundled, &root.join("app/python")).unwrap();
        }
        let host = Arc::new(TestHost::default());
        let places = Places { data: root.join("data"), documents: root.clone(), downloads: root.clone(), temp: root.join("temp"), library: root.join("library"),
            config: root.join("data/config.ini"), skins: root.join("Skins"), resources: root.join("app"), version: "0.4.30".into(), ..Places::default() };
        Self { app: App::new(places, host.clone()), root, host }
    }

    fn call(&self, command: &str, options: Value) -> Result<Value, String> {
        self.app.call(command, &[options]).map_err(|error| error.message)
    }

    fn options(&self, more: Value) -> Value {
        // A PS5 of the tests answers as the jailbroken one that gives the keys.
        let mut options = json!({ "clientHost": "192.168.1.20", "hostId": "A1B2C3D4E5F6", "systemVersion": "13000000", "output": self.root.join("library"),
            "useRemoteOracle": true, "serverUrl": "http://127.0.0.1:9", "workerKey": "key", "accountId": "0011223344556677" });
        options.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        options
    }

    fn events(&self, kind: &str) -> Vec<String> {
        self.host.calls("transfer:event").iter().filter(|event| event["type"] == kind).map(|event| event["message"].as_str().unwrap_or("").to_string()).collect()
    }

    fn wait(&self, what: &str, found: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(20);
        while !found() {
            assert!(Instant::now() < end, "{what}: {:?}", self.host.calls("transfer:event"));
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn pair(&self) {
        self.call("transfer:pair", self.options(json!({}))).unwrap();
        self.wait("paired", || !self.events("paired").is_empty());
    }
}

#[test]
fn pairs_once_then_downloads_the_chosen_saves() {
    let f = Fixture::new();
    // Not paired yet, and no account to go without: pairing starts instead.
    f.call("transfer:download", f.options(json!({ "accountId": "" }))).unwrap();
    f.wait("paired", || !f.events("paired").is_empty());
    assert_eq!(f.call("transfer:pair-status", f.options(json!({}))).unwrap(), true);
    f.call("transfer:download", f.options(json!({}))).unwrap();
    f.wait("ready", || !f.events("ready").is_empty());
    assert!(f.events("log").iter().any(|line| line.starts_with("oracle 127.0.0.1:")));
    let entries = f.host.calls("transfer:event").into_iter().find(|event| event["type"] == "entries").unwrap();
    assert!(entries["entries"][0]["name"].as_str().unwrap().len() > 3, "the game is named: {entries}");
    assert!(f.call("transfer:pair", f.options(json!({}))).unwrap_err().starts_with("another transfer is already running"));
    f.call("transfer:select", json!([1])).unwrap();
    f.wait("done", || !f.events("done").is_empty());
    assert!(f.call("transfer:select", json!([1])).is_err(), "nothing waits for a choice any more");
    f.wait("history", || f.call("history:list", Value::Null).unwrap()[0]["outcome"] == "done");
}

#[test]
fn a_refused_pairing_is_forgotten_and_asked_again() {
    let f = Fixture::new();
    f.pair();
    f.call("transfer:download", f.options(json!({ "refuse": true }))).unwrap();
    f.wait("a new pairing", || f.events("paired").len() == 2);
    assert_eq!(f.events("error"), ["The PS5 refused."]);
    f.call("transfer:pair", f.options(json!({ "clientHost": "192.168.1.9" }))).unwrap();
    f.wait("the error", || f.events("error").len() == 2);
    assert_eq!(f.events("error")[1], "The PS5 left.");
    assert!(f.call("transfer:pair", f.options(json!({ "clientHost": "" }))).unwrap_err().starts_with("Discover and select a PS5"));
}

#[test]
fn cancel_stops_the_program_at_once() {
    let f = Fixture::new();
    f.pair();
    f.call("transfer:download", f.options(json!({ "hang": true }))).unwrap();
    f.wait("ready", || !f.events("ready").is_empty());
    f.call("transfer:select", json!([1])).unwrap();
    f.wait("chosen", || f.events("status").iter().any(|line| line.starts_with("chosen")));
    f.call("transfer:cancel", Value::Null).unwrap();
    f.pair();
    assert!(f.events("done").is_empty());
}

#[test]
fn an_upload_follows_the_lines_of_the_ps5() {
    let upload = |lines: &str, entries: Value| {
        let f = Fixture::new();
        std::fs::create_dir_all(f.root.join("library")).unwrap();
        std::fs::write(f.root.join("library/metadata.db"), "db").unwrap();
        f.call("transfer:upload", f.options(json!({ "uploadKind": "save", "entryIds": entries, "userId": "11223344", "metadata": f.root.join("library/metadata.db"),
            "assets": f.root.join("library"), "uploadDisplayName": lines, "sourcePort": 41004, "dataPort": 41005, "discoveryPort": 41006 }))).unwrap();
        f.wait("the end", || !f.events("done").is_empty() || !f.events("error").is_empty());
        (f.events("done"), f.events("error"), f.events("status"))
    };
    let (done, _, status) = upload("[tcp] connection from 192.168.1.20|[dt] command type 'power'|response complete cmd=0xb3|response complete cmd=0x94", json!([1]));
    assert_eq!(done, ["Save upload completed. The client may reboot to finish."]);
    assert!(status.contains(&"Save data sent. Waiting for the console to disconnect.".to_string()));
    // B0 and 93 before the saves are only a handshake.
    let (done, _, _) = upload("[cmd] response complete cmd=0xb0|[tcp] waiting for the next command connection on 1004|[tcp] connection from 192.168.1.20|\
        [cmd] response complete cmd=0x93|[data] connection from 192.168.1.20|[cmd] response complete cmd=0xb3|[cmd] response complete cmd=0x94", json!([1]));
    assert_eq!(done, ["Save upload completed. The client may reboot to finish."]);
    // Both connections closed after the saves: over, 5 seconds later.
    let (done, _, _) = upload("[data] response complete cmd=0xb3|[tcp] waiting for the next command connection on 1004|[data] connection closed", json!([1]));
    assert_eq!(done, ["Save upload completed. The console closed the transfer session."]);
    // The PS5 left before its question was answered.
    let (done, error, _) = upload("[data] cmd=0xb3 sub=1 version=0x1 body=0|[data] session ended: connection closed after 0/24 bytes", json!([1]));
    assert_eq!((done.len(), error.len()), (0, 1));
    let (_, error, _) = upload("[tcp] connection from 192.168.1.20|[cmd] session ended: closed", json!([1]));
    assert_eq!(error, ["The console closed the connection before any save data was sent. Please retry Data Transfer."]);
    let (_, error, _) = upload("x", json!([]));
    assert_eq!(error, ["no save"]);
    let (_, error, _) = upload("x", json!(["LocalFolder/a"]));
    assert!(error[0].starts_with("Decrypt and resign LocalFolder saves"));
}

#[test]
fn settings_accounts_and_history_survive_a_restart() {
    let f = Fixture::new();
    let mut settings = f.call("settings:get", Value::Null).unwrap();
    settings["uiLanguage"] = "zh-CN".into();
    settings["serverUrl"] = "https://example.com".into();
    assert_eq!(f.call("settings:set", settings).unwrap(), true, "another language: the page loads again");
    f.app.call("accounts:add", &[json!("0011223344556677"), json!("Moi")]).unwrap();
    f.app.close();
    let again = App::new(f.app.places.clone(), f.host.clone());
    let read = |command: &str| again.call(command, &[]).unwrap();
    assert_eq!((&read("settings:get")["serverUrl"], &read("accounts:get")["accounts"][0]["name"]), (&json!("https://example.com"), &json!("Moi")));
    f.host.answer_files(&[&f.root.join("report.zip")]);
    assert_eq!(again.call("help:bug-report", &[json!("a log line"), json!({})]).unwrap()["name"], "report.zip");
    assert!(Path::new(&f.root.join("report.zip")).exists());
    again.close();
}
