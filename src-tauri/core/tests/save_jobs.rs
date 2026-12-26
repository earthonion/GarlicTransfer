//! Encrypt / Decrypt from the commands of the interface to the files on disk,
//! with a GarlicSaves of the tests: an "encrypted" image is a header and the
//! ZIP of the save folder, so what comes back can be compared.
use garlic_core::app::{App, Places};
use garlic_core::files;
use garlic_core::testing::TestHost;
use serde_json::{json, Value};
use std::io::{Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const OWNER: &str = "0011223344556677";
const TARGET: &str = "0102030405060708";
const TITLE: &str = "PPSA12345";
type Files = Vec<(String, Vec<u8>)>;

fn zipped(files: &Files) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in files {
        archive.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        archive.write_all(data).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn unzipped(data: &[u8]) -> Files {
    let mut archive = zip::ZipArchive::new(Cursor::new(data)).unwrap();
    (0..archive.len()).filter_map(|index| {
        let mut file = archive.by_index(index).unwrap();
        let mut data = Vec::new();
        file.read_to_end(&mut data).unwrap();
        file.is_file().then(|| (file.name().to_string(), data))
    }).collect()
}

fn sfo(account: &str, title: &str) -> Vec<u8> {
    let account = u64::from_str_radix(account, 16).unwrap().to_le_bytes().to_vec();
    let values: [(&str, u16, Vec<u8>); 3] = [("ACCOUNT_ID", 4, account), ("DETAIL", 0x0204, format!("{title}-save\0").into_bytes()), ("TITLE_ID", 0x0204, format!("{title}\0").into_bytes())];
    let (mut table, mut keys, mut data) = (Vec::new(), Vec::new(), Vec::new());
    for (name, format, value) in &values {
        table.extend((keys.len() as u16).to_le_bytes());
        table.extend(format.to_le_bytes());
        for number in [value.len(), 16, data.len()] {
            table.extend((number as u32).to_le_bytes());
        }
        keys.extend(name.bytes().chain([0]));
        let mut value = value.clone();
        value.resize(16, 0);
        data.extend(value);
    }
    let start = 20 + table.len();
    let mut file = b"\0PSF\x01\x01\0\0".to_vec();
    for number in [start, start + keys.len(), values.len()] {
        file.extend((number as u32).to_le_bytes());
    }
    [file, table, keys, data].concat()
}

/// What a decrypted PS5 save holds.
fn save(name: &str, content: &str) -> Files {
    let chives = json!({ "schema_version": 1, "platform": "PS5", "title_id": TITLE, "encrypted_name": name, "original_image_size_bytes": 1048576,
        "pfs": { "version": 2, "block_size_bytes": 32768, "block_count": 32 } });
    vec![("sce_sys/param.sfo".into(), sfo(OWNER, TITLE)), ("sce_sys/keystone".into(), vec![1; 96]), ("chives.json".into(), chives.to_string().into_bytes()),
        ("game.dat".into(), content.into()), ("PS5IMAGE".into(), b"image".to_vec())]
}

fn image(files: &Files, account: &str) -> Vec<u8> {
    let mut data = vec![0; 0x900];
    data[0x800..0x808].copy_from_slice(b"pfsSKKey");
    data[0x20..0x30].copy_from_slice(account.as_bytes());
    data.extend(zipped(files));
    // Far enough from the end not to be taken for a ZIP.
    data.resize(data.len() + 70_000, 0);
    data
}

/// The ZIP ends where its last record ends: the rest of the image is empty.
fn saved(image: &[u8]) -> Files {
    let end = image.windows(4).rposition(|four| four == b"PK\x05\x06").unwrap() + 22;
    unzipped(&image[0x900..end])
}

fn content(image: &[u8]) -> (String, String) {
    let files = saved(image);
    let game = files.iter().find(|file| file.0 == "game.dat").unwrap();
    (String::from_utf8_lossy(&image[0x20..0x30]).into(), String::from_utf8_lossy(&game.1).into())
}

// ---- GarlicSaves ----

struct Form { fields: Vec<(String, String)>, files: Files }

fn form(boundary: &str, body: &[u8]) -> Form {
    let mark = format!("--{boundary}").into_bytes();
    let starts: Vec<usize> = body.windows(mark.len()).enumerate().filter(|(_, part)| *part == mark).map(|(at, _)| at).collect();
    let mut form = Form { fields: Vec::new(), files: Vec::new() };
    for pair in starts.windows(2) {
        let part = &body[pair[0] + mark.len() + 2..pair[1] - 2];
        let end = part.windows(4).position(|four| four == b"\r\n\r\n").unwrap();
        let (head, data) = (String::from_utf8_lossy(&part[..end]).to_string(), part[end + 4..].to_vec());
        let quoted = |name: &str| head.split(&format!("{name}=\"")).nth(1).map(|rest| rest.split('"').next().unwrap().to_string());
        match quoted("filename") { Some(file) => form.files.push((file, data)), None => form.fields.push((quoted(" name").unwrap(), String::from_utf8(data).unwrap())) }
    }
    form
}

/// The account of param.sfo goes to PS5 workers in its byte order.
fn account_of(sent: &str) -> String {
    let mut bytes = hex::decode(sent).unwrap();
    bytes.reverse();
    hex::encode(bytes)
}

fn work(form: &Form) -> Vec<u8> {
    let field = |name: &str| form.fields.iter().find(|field| field.0 == name).map_or("", |field| &field.1);
    match field("operation") {
        "decrypt" if form.files.len() == 1 => zipped(&saved(&form.files[0].1)),
        "decrypt" => zipped(&form.files.iter().flat_map(|(name, data)| saved(data).into_iter().map(move |(file, data)| (format!("{name}/{file}"), data))).collect()),
        "resign" => zipped(&vec![(form.files[0].0.clone(), image(&saved(&form.files[0].1), &account_of(field("account_id"))))]),
        _ => {
            // One save at the root of the ZIP, or one folder for each save.
            let sent = unzipped(&form.files[0].1);
            let mut saves: Vec<(String, Files)> = Vec::new();
            for (name, data) in sent {
                let root = name.strip_suffix("game.dat").or(name.strip_suffix("chives.json")).or(name.strip_suffix("PS5IMAGE"))
                    .or(name.split_once("sce_sys/").map(|parts| parts.0)).unwrap().to_string();
                let file = name[root.len()..].to_string();
                match saves.iter_mut().find(|save| save.0 == root) { Some(save) => save.1.push((file, data)), None => saves.push((root, vec![(file, data)])) }
            }
            zipped(&saves.into_iter().map(|(_, files)| {
                let chives: Value = serde_json::from_slice(&files.iter().find(|file| file.0 == "chives.json").unwrap().1).unwrap();
                let name = chives["encrypted_name"].as_str().unwrap();
                let mut image = image(&files, &account_of(field("account_id")));
                image.resize(1_048_576, 0);
                (name.to_string(), image)
            }).collect())
        }
    }
}

/// The largest file that GarlicSaves takes here.
const LARGEST: usize = 1024 * 1024;

fn serve(mut socket: TcpStream, jobs: Arc<Mutex<Vec<Vec<u8>>>>, orders: Arc<Mutex<Vec<String>>>) {
    let (mut request, mut buffer) = (Vec::new(), vec![0; 1 << 16]);
    let (head, start) = loop {
        let size = socket.read(&mut buffer).unwrap();
        request.extend(&buffer[..size]);
        if let Some(at) = request.windows(4).position(|four| four == b"\r\n\r\n") {
            break (String::from_utf8_lossy(&request[..at]).to_string(), at + 4);
        }
        assert!(size > 0);
    };
    let header = |name: &str| head.lines().find(|line| line.to_lowercase().starts_with(name)).map(|line| line[name.len()..].trim().to_string()).unwrap_or_default();
    let length: usize = header("content-length:").parse().unwrap_or(0);
    while request.len() < start + length {
        let size = socket.read(&mut buffer).unwrap();
        assert!(size > 0);
        request.extend(&buffer[..size]);
    }
    let path = head.split(' ').nth(1).unwrap().to_string();
    let mut status = "200 OK";
    let answer = if path.starts_with("/api/v1/savedb") {
        // Save DB: two pages for the game, and an archive of two slots.
        orders.lock().unwrap().push(format!("{} {path}", header("x-worker-key:")));
        if path.contains("/download") {
            let slots = [save("SLOT1", "shared one"), save("NEW", "shared two")];
            zipped(&slots.into_iter().enumerate().flat_map(|(index, files)| files.into_iter().map(move |(name, data)| (format!("slot{index}/{name}"), data))).collect())
        } else if path.contains(TITLE) {
            let page = if path.ends_with("page=1") { 1 } else { 2 };
            json!({ "entries": [{ "id": page, "title": "New Game+", "title_id": TITLE, "description": "All items", "score": 4 }], "has_next": page == 1 }).to_string().into_bytes()
        } else {
            br#"{"entries":[],"has_next":false}"#.to_vec()
        }
    } else if head.starts_with("POST") {
        let form = form(header("content-type:").split("boundary=").nth(1).unwrap(), &request[start..]);
        orders.lock().unwrap().push(form.fields.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join("&"));
        if let Some((name, data)) = form.files.iter().find(|file| file.1.len() > LARGEST) {
            status = "400 Bad Request";
            json!({ "error": format!("File too large: {name} is {}MB, max is 1MB", data.len().div_ceil(LARGEST)) }).to_string().into_bytes()
        } else {
            let mut jobs = jobs.lock().unwrap();
            jobs.push(work(&form));
            json!({ "job_id": format!("j{}", jobs.len() - 1), "job_token": "token" }).to_string().into_bytes()
        }
    } else if path.ends_with("/result") {
        let id: usize = path.split('/').rev().nth(1).unwrap()[1..].parse().unwrap();
        jobs.lock().unwrap()[id].clone()
    } else {
        br#"{"status":"done","logs":[]}"#.to_vec()
    };
    write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", answer.len()).unwrap();
    socket.write_all(&answer).unwrap();
}

// ---- The app ----

struct Fixture { root: PathBuf, app: Arc<App>, host: Arc<TestHost>, address: String, orders: Arc<Mutex<Vec<String>>> }

impl Drop for Fixture {
    fn drop(&mut self) {
        self.app.close();
        let _ = files::remove_tree(&self.root);
    }
}

impl Fixture {
    fn new() -> Self {
        let root = files::real_path(files::temporary_folder(&std::env::temp_dir(), "garlic-jobs-").unwrap()).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (jobs, orders) = (Arc::default(), Arc::<Mutex<Vec<String>>>::default());
        let kept = orders.clone();
        std::thread::spawn(move || for socket in listener.incoming() {
            let (jobs, orders) = (Arc::clone(&jobs), Arc::clone(&kept));
            std::thread::spawn(move || serve(socket.unwrap(), jobs, orders));
        });
        let host = Arc::new(TestHost::default());
        let places = Places { data: root.join("data"), documents: root.clone(), downloads: root.clone(), temp: root.join("temp"), library: root.join("library"),
            config: root.join("data/config.ini"), skins: root.join("Skins"), resources: Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."), version: "0.6.0".into(), ..Places::default() };
        std::fs::create_dir_all(root.join("library")).unwrap();
        let app = App::new(places, host.clone());
        Self { root, app, host, address, orders }
    }

    fn call(&self, command: &str, options: Value) -> Result<Value, String> {
        self.app.call(command, &[options]).map_err(|error| error.message)
    }

    /// The options of the page, with the storage it shows.
    fn options(&self, more: Value) -> Value {
        let state = self.call("storage:state", Value::Null).unwrap();
        let mut options = json!({ "useRemoteOracle": true, "serverUrl": self.address, "workerKey": "key", "proxyUrl": "", "oracleHost": "", "storageRoot": state["root"], "localRoot": state["root"], "localSource": "pc" });
        options.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        options
    }

    fn stored(&self, account: &str, name: &str) -> PathBuf {
        self.root.join("library/Saves").join(account).join(TITLE).join(name)
    }

    fn store(&self, name: &str, text: &str) {
        let file = self.stored(OWNER, name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, image(&save(name, text), OWNER)).unwrap();
    }

    /// {entryId, files, scope} of the only game folder of the storage.
    fn game(&self) -> Value {
        let inventory = self.call("storage:inventory", Value::Null).unwrap();
        let entries = inventory["entries"].as_array().unwrap();
        let chosen: Vec<Value> = entries.iter().flat_map(|entry| entry["files"].as_array().unwrap().iter().map(|file| json!({ "entryId": entry["id"], "filename": file["file"] }))).collect();
        json!({ "entryId": entries[0]["id"], "filename": chosen[0]["filename"], "files": chosen, "scope": { "owner": OWNER, "titleId": TITLE, "platform": "ps5" } })
    }

    fn game_options(&self, more: Value) -> Value {
        let mut options = self.options(self.game());
        options.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        options
    }
}

#[test]
fn decrypts_edits_and_encrypts_a_save_of_the_library() {
    let f = Fixture::new();
    f.store("SLOT1", "first");
    let opened = f.call("save-editor:decrypt-selection", f.game_options(json!({}))).unwrap();
    let workspace = opened["workspace"].as_str().unwrap();
    assert_eq!((opened["saveCount"].as_u64(), opened["info"]["titleId"].as_str()), (Some(1), Some(TITLE)));
    let read = f.call("save-editor:read", json!({ "root": workspace, "path": "game.dat" })).unwrap();
    assert_eq!(read["data"], "Zmlyc3Q=");
    f.call("save-editor:write", json!({ "root": workspace, "path": "game.dat", "data": "c2Vjb25k" })).unwrap();
    // Exported as a ZIP of the decrypted files.
    f.host.answer_files(&[&f.root.join("decrypted.zip")]);
    f.call("save-editor:export-decrypted", opened["temporaryId"].clone()).unwrap();
    assert!(unzipped(&files::read(f.root.join("decrypted.zip")).unwrap()).iter().any(|file| file.1 == b"second"));
    // Encrypted for the original, then for a file.
    let made = f.call("save-editor:encrypt-local", f.options(json!({ "workspace": workspace, "useCurrentAccount": true, "batchSaveName": "SLOT1" }))).unwrap();
    assert_eq!(content(&files::read(made["output"].as_str().unwrap()).unwrap()), (OWNER.into(), "second".into()));
    let output = f.root.join("encrypted.zip");
    f.call("save-editor:job", f.options(json!({ "operation": "encrypt", "workspace": workspace, "accountId": TARGET, "output": output }))).unwrap();
    assert_eq!(content(&unzipped(&files::read(&output).unwrap())[0].1), (TARGET.into(), "second".into()));
    // Closed: the temporary files go away.
    assert_eq!(f.call("save-editor:release-temporary", opened["temporaryId"].clone()).unwrap(), true);
    assert!(!Path::new(workspace).exists());
    assert_eq!(content(&files::read(f.stored(OWNER, "SLOT1")).unwrap()).1, "first", "the original is untouched");
}

#[test]
fn several_saves_go_through_one_job_and_come_back_together() {
    let f = Fixture::new();
    f.store("SLOT1", "one");
    f.store("SLOT2", "two");
    let opened = f.call("save-editor:decrypt-selection", f.game_options(json!({}))).unwrap();
    assert_eq!((opened["saveCount"].as_u64(), f.orders.lock().unwrap().len()), (Some(2), 1));
    let output = f.root.join("batch.zip");
    let done = f.call("save-editor:job", f.options(json!({ "operation": "encrypt", "workspace": opened["workspace"], "accountId": TARGET, "output": output }))).unwrap();
    assert_eq!(done["saveCount"], 2);
    let mut found: Vec<_> = unzipped(&files::read(&output).unwrap()).into_iter().map(|(name, data)| (name, content(&data))).collect();
    found.sort();
    assert_eq!(found, [(format!("{TITLE}/SLOT1"), (TARGET.into(), "one".into())), (format!("{TITLE}/SLOT2"), (TARGET.into(), "two".into()))]);
}

#[test]
fn a_batch_above_the_limit_of_garlicsaves_is_split() {
    let f = Fixture::new();
    let text = |letter: &str| letter.repeat(400_000);
    for (name, letter) in [("SLOT1", "a"), ("SLOT2", "b"), ("SLOT3", "c")] {
        f.store(name, &text(letter));
    }
    let opened = f.call("save-editor:decrypt-selection", f.game_options(json!({}))).unwrap();
    let output = f.root.join("batch.zip");
    let done = f.call("save-editor:job", f.options(json!({ "operation": "encrypt", "workspace": opened["workspace"], "accountId": TARGET, "output": output }))).unwrap();
    assert_eq!((done["saveCount"].as_u64(), done["jobIds"].as_array().unwrap().len()), (Some(3), 2));
    let mut found: Vec<_> = unzipped(&files::read(&output).unwrap()).into_iter().map(|(name, data)| (name, content(&data).1)).collect();
    found.sort();
    assert_eq!(found, [("SLOT1", "a"), ("SLOT2", "b"), ("SLOT3", "c")].map(|(name, letter)| (format!("{TITLE}/{name}"), text(letter))));
}

/// A GarlicSaves that keeps the start of what it receives. For a ZIP it gives
/// a decrypted save in a folder, and a resigned one as a file.
fn receiver() -> (String, Arc<Mutex<Files>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let received = Arc::<Mutex<Files>>::default();
    let kept = received.clone();
    std::thread::spawn(move || for socket in listener.incoming() {
        let mut socket = std::io::BufReader::new(socket.unwrap());
        let (mut head, mut line) = (String::new(), String::new());
        while std::io::BufRead::read_line(&mut socket, &mut line).unwrap() > 2 {
            head += &std::mem::take(&mut line);
        }
        let length = head.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length: ").map(|size| size.parse().unwrap())).unwrap_or(0);
        let mut start = Vec::new();
        let mut body = (&mut socket).take(length);
        (&mut body).take(2000).read_to_end(&mut start).unwrap();
        std::io::copy(&mut body, &mut std::io::sink()).unwrap();
        let path = head.split(' ').nth(1).unwrap().to_string();
        let answer = match path.as_str() {
            "/api/upload/init" => br#"{"upload_id":"u"}"#.to_vec(),
            "/api/v1/jobs" => br#"{"job_id":"j"}"#.to_vec(),
            "/api/v1/jobs/j" => br#"{"status":"done"}"#.to_vec(),
            "/api/v1/jobs/j/result" if kept.lock().unwrap().iter().any(|(path, body)| path == "/api/v1/jobs" && String::from_utf8_lossy(body).contains("\r\nresign\r\n")) =>
                zipped(&vec![("sdimg_BIG".into(), image(&save("sdimg_BIG", "big"), TARGET))]),
            "/api/v1/jobs/j/result" => zipped(&save("sdimg_BIG", "big").into_iter().map(|(name, data)| (format!("sdimg_BIG/{name}"), data)).collect()),
            _ => b"{}".to_vec(),
        };
        kept.lock().unwrap().push((path, start));
        let socket = socket.get_mut();
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", answer.len()).unwrap();
        socket.write_all(&answer).unwrap();
    });
    (address, received)
}

#[test]
fn a_save_above_64_mb_is_sent_in_a_zip() {
    let mut f = Fixture::new();
    let (address, received) = receiver();
    f.address = address;
    f.store("sdimg_BIG", "big");
    std::fs::OpenOptions::new().write(true).open(f.stored(OWNER, "sdimg_BIG")).unwrap().set_len(64_000_001).unwrap();
    let opened = f.call("save-editor:decrypt-selection", f.game_options(json!({}))).unwrap();
    assert_eq!((opened["saveCount"].as_u64(), opened["info"]["titleId"].as_str()), (Some(1), Some(TITLE)));
    assert!(Path::new(opened["workspace"].as_str().unwrap()).join("sce_sys/param.sfo").exists(), "the folder of the ZIP is the save");
    let in_a_zip = || {
        let received = std::mem::take(&mut *received.lock().unwrap());
        let sent: Value = serde_json::from_slice(&received[0].1).unwrap();
        assert_eq!(sent["filename"], "sdimg_BIG.zip");
        assert!(sent["total_size"].as_u64().unwrap() > 64_000_001);
        assert_eq!(received[1].1[..4], *b"PK\x03\x04");
        assert_eq!(received[1].1[30..39], *b"sdimg_BIG");
    };
    in_a_zip();
    let prepared = f.call("save-editor:prepare-resign", f.game_options(json!({ "accountId": TARGET }))).unwrap();
    in_a_zip();
    f.call("save-editor:finish-resign", f.options(json!({ "action": "move", "temporaryId": prepared["temporaryId"] }))).unwrap();
    assert_eq!(content(&files::read(f.stored(TARGET, "sdimg_BIG")).unwrap()), (TARGET.into(), "big".into()));
}

#[test]
fn a_save_above_the_limit_of_garlicsaves_says_so() {
    let f = Fixture::new();
    f.store("SLOT1", "one");
    std::fs::OpenOptions::new().write(true).open(f.stored(OWNER, "SLOT1")).unwrap().set_len(3 * LARGEST as u64).unwrap();
    for (command, more) in [("save-editor:decrypt-selection", json!({})), ("save-editor:prepare-resign", json!({ "accountId": TARGET }))] {
        let error = f.call(command, f.game_options(more)).unwrap_err();
        assert!(error.contains("GarlicSaves does not take SLOT1: it is 3 MB, and its limit is 1 MB"), "{error}");
    }
    assert_eq!(files::stat(f.stored(OWNER, "SLOT1")).unwrap().len(), 3 * LARGEST as u64);
}

#[test]
fn a_resigned_save_is_moved_or_exported() {
    let f = Fixture::new();
    f.store("SLOT1", "one");
    let options = f.game_options(json!({ "accountId": TARGET }));
    let prepared = f.call("save-editor:prepare-resign", options.clone()).unwrap();
    assert!(f.call("save-editor:prepare-resign", options.clone()).unwrap_err().starts_with("Finish or cancel the prepared"));
    let finish = |action: &str, prepared: &Value| f.call("save-editor:finish-resign", f.options(json!({ "action": action, "temporaryId": prepared["temporaryId"] })));
    finish("move", &prepared).unwrap();
    assert_eq!(content(&files::read(f.stored(TARGET, "SLOT1")).unwrap()), (TARGET.into(), "one".into()));
    f.store("SLOT1", "changed");
    let mut again = options;
    again["files"] = Value::Null;
    let prepared = f.call("save-editor:prepare-resign", again).unwrap();
    assert!(finish("move", &prepared).is_err(), "never replaced without asking");
    f.host.answer_files(&[&f.root.join("resigned.zip")]);
    finish("export", &prepared).unwrap();
    let made = unzipped(&files::read(f.root.join("resigned.zip")).unwrap());
    assert_eq!((made[0].0.as_str(), content(&made[0].1).0.as_str()), ("PPSA12345/SLOT1", TARGET));
    assert!(finish("export", &prepared).is_err(), "nothing is left open");
}

#[test]
fn a_decrypted_save_of_the_pc_is_encrypted_to_the_storage() {
    let f = Fixture::new();
    std::fs::write(f.root.join("mine.zip"), zipped(&save("SLOT9", "mine"))).unwrap();
    let opened = f.call("save-editor:prepare-external-encrypt", json!(f.root.join("mine.zip"))).unwrap();
    let options = f.options(json!({ "temporaryId": opened["temporaryId"], "accountId": TARGET }));
    assert_eq!(f.call("save-editor:encrypt-external", options.clone()).unwrap()["saveCount"], 1);
    assert_eq!(content(&files::read(f.stored(TARGET, "SLOT9")).unwrap()), (TARGET.into(), "mine".into()));
    let orders = f.orders.lock().unwrap().len();
    assert!(f.call("save-editor:encrypt-external", options.clone()).is_err());
    assert_eq!(f.orders.lock().unwrap().len(), orders, "known before the long part");
    let mut replace = options;
    replace["replace"] = true.into();
    f.call("save-editor:encrypt-external", replace).unwrap();
}

#[test]
fn a_save_of_localfolder_goes_to_its_account() {
    let f = Fixture::new();
    let folder = f.call("save-editor:localfolder-state", f.options(json!({}))["storageRoot"].clone()).unwrap()["root"].as_str().unwrap().to_string();
    std::fs::write(Path::new(&folder).join("SLOT3"), image(&save("SLOT3", "local"), OWNER)).unwrap();
    let inventory = f.call("storage:inventory", Value::Null).unwrap();
    let entry = inventory["entries"].as_array().unwrap().iter().find(|entry| entry["files"][0]["file"] == "SLOT3").unwrap().clone();
    let options = f.options(json!({ "operation": "resign", "localSource": "localfolder", "entryId": entry["id"], "filename": "SLOT3", "accountId": TARGET }));
    f.call("save-editor:publish-localfolder", options).unwrap();
    assert_eq!(content(&files::read(f.stored(TARGET, "SLOT3")).unwrap()), (TARGET.into(), "local".into()));
}

#[test]
fn the_originals_are_exported_and_backed_up() {
    let f = Fixture::new();
    f.store("SLOT1", "one");
    f.host.answer_files(&[&f.root.join("originals.zip")]);
    f.call("save-editor:export-original-selection", f.game_options(json!({}))).unwrap();
    assert_eq!(content(&unzipped(&files::read(f.root.join("originals.zip")).unwrap())[0].1).1, "one");
    let copy = f.call("save-editor:backup-local", f.game_options(json!({}))).unwrap();
    assert!(Path::new(copy.as_str().unwrap()).exists());
    assert!(f.call("save-editor:decrypt-selection", f.options(json!({ "entryId": 99, "filename": "SLOT1" }))).is_err());
    let mut without_key = f.game_options(json!({}));
    without_key["workerKey"] = "".into();
    assert_eq!(f.call("save-editor:decrypt-selection", without_key).unwrap_err(), "Authorize the app first!");
}

#[test]
fn a_community_save_replaces_the_original_only_after_its_backup() {
    let f = Fixture::new();
    let mut settings = f.call("settings:get", Value::Null).unwrap();
    assert!(f.call("guided:begin", "AABBCCDDEEFF".into()).unwrap_err().starts_with("Sign in to GarlicSaves"));
    for (name, value) in [("serverUrl", f.address.as_str()), ("workerKey", "key"), ("installationId", "test")] {
        settings[name] = value.into();
    }
    f.call("settings:set", settings).unwrap();
    assert_eq!(f.call("guided:available-titles", json!([TITLE, "ppsa12345", "CUSA54321"])).unwrap(), json!({ "titles": [TITLE], "incomplete": false }));
    let catalog = f.call("guided:catalog", TITLE.into()).unwrap();
    assert_eq!((catalog.as_array().unwrap().len(), &catalog[1]["id"], &catalog[0]["description"]), (2, &2.into(), &"All items".into()));

    // The original, as the download of the PS5 leaves it.
    let session = f.call("guided:begin", "AABBCCDDEEFF".into()).unwrap();
    let prepare = |more: Value| {
        let mut options = json!({ "id": session["id"] });
        options.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        f.call("guided:prepare", options)
    };
    assert!(prepare(json!({ "entryId": 7 })).unwrap_err().starts_with("Back up the original"));
    let manifest = PathBuf::from(session["metadata"].as_str().unwrap());
    std::fs::create_dir_all(manifest.parent().unwrap()).unwrap();
    let user = json!({ "userId": "aabbccdd", "accountId": OWNER, "userInfo": {}, "registry": {} });
    std::fs::write(&manifest, json!({ "format": "garlic-console-manifest", "version": 2, "consoleId": "AABBCCDDEEFF", "deviceInfo": [], "users": { "aabbccdd": user } }).to_string()).unwrap();
    let original = PathBuf::from(session["assets"].as_str().unwrap()).join(OWNER).join(TITLE).join("sdimg_SLOT1");
    std::fs::create_dir_all(original.parent().unwrap()).unwrap();
    std::fs::write(&original, image(&save("sdimg_SLOT1", "mine"), OWNER)).unwrap();
    let selection = |user: &str| json!({ "id": session["id"], "selection": { "libraryEntryId": garlic_core::layout::save_id(OWNER, TITLE), "titleId": TITLE, "userId": user } });
    assert!(f.call("guided:backup", selection("11223344")).unwrap_err().contains("does not match"));
    assert_eq!(f.call("guided:backup", selection("aabbccdd")).unwrap()["fileCount"], 1);
    let upload = |host: &str| f.call("guided:upload", json!({ "id": session["id"], "options": { "hostId": host } }));
    assert!(upload("AABBCCDDEEFF").unwrap_err().starts_with("Prepare the replacement"));

    // From Save DB: each slot is signed for the account of the original.
    f.orders.lock().unwrap().clear();
    assert_eq!(prepare(json!({ "entryId": 7 })).unwrap()["slotCount"], 2);
    let orders = f.orders.lock().unwrap().clone();
    assert_eq!((orders.len(), orders[0].as_str()), (3, "key /api/v1/savedb/7/download?title_id=PPSA12345"));
    assert!(orders[1..].iter().all(|order| order.starts_with("operation=encrypt&account_id=7766554433221100&platform=ps5")), "{orders:?}");
    let root = Path::new(session["root"].as_str().unwrap());
    let made = || files::entries(root).unwrap().into_iter().filter(|entry| entry.name.starts_with("replacement-")).map(|entry| entry.path.join("encrypted")).collect::<Vec<_>>();
    assert_eq!(content(&files::read(made()[0].join("NEW")).unwrap()), (OWNER.into(), "shared two".into()));
    assert_eq!(files::entries(made()[0].parent().unwrap()).unwrap().len(), 1, "only the files to send stay");
    assert!(upload("112233445566").unwrap_err().starts_with("The receiving PS5 changed"));
    assert!(f.host.calls("guided:event").iter().any(|event| event["message"] == "Encrypted save is ready."));

    // A save of the person, still encrypted for another account.
    let own = f.root.join("sdimg_OWN");
    std::fs::write(&own, image(&save("sdimg_OWN", "own"), TARGET)).unwrap();
    assert_eq!(prepare(json!({ "inputs": [own] })).unwrap()["slotCount"], 1);
    assert_eq!(content(&files::read(&original).unwrap()).1, "mine");
    assert!(prepare(json!({ "inputs": [own, f.root.join("a.zip")] })).unwrap_err().starts_with("Choose the ZIP by itself"));
    std::fs::write(&original, "changed").unwrap();
    std::fs::rename(&original, original.with_file_name("sdimg_OTHER")).unwrap();
    assert!(prepare(json!({ "entryId": 7 })).unwrap_err().starts_with("The original backup has changed"));
}
