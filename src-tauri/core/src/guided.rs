//! Guided Save: a save of the community (Save DB of GarlicSaves), or a file of
//! the person, in place of a save of the PS5. The original is always downloaded
//! to its own folder first, and nothing is sent without it.
use crate::app::App;
use crate::cancel::Cancel;
use crate::editor::{encrypted_result, Setup};
use crate::error::{Error, Result};
use crate::files;
use crate::http::{Request, Response};
use crate::js::{list, merge, Js};
use crate::platform::{self, title_platform};
use crate::{bail, layout, workspace};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const LARGEST: u64 = 520 * 1024 * 1024;
const PAGES: u64 = 100;
const CHANNEL: &str = "guided:event";

#[derive(Clone)]
pub struct Session { host: String, root: PathBuf, backup: Option<Backup>, prepared: Option<PathBuf> }

/// The original save, as it was downloaded.
#[derive(Clone, PartialEq)]
struct Backup { entry: u32, title: String, user: String, account: String, files: Vec<PathBuf> }

pub type Sessions = Mutex<HashMap<String, Session>>;

fn title_id(value: &Value) -> Result<String> {
    let title = value.string().to_uppercase();
    if title_platform(&title).is_none() {
        bail!("Choose a valid PS4 or PS5 game.");
    }
    Ok(title)
}

/// "sdimg_DATA" and "data" are the same slot.
fn slot_key(name: &str) -> String {
    let name = name.to_lowercase();
    name.strip_prefix("sdimg_").unwrap_or(&name).into()
}

fn refusal(response: Response) -> Error {
    Error::new(match response.status {
        404 => "Save DB is unavailable on this server or the save was removed.".into(),
        401 | 403 => "Authorize GarlicTransfer with your GarlicSaves account again.".into(),
        status => format!("GarlicSaves returned HTTP {status}."),
    })
}

fn ask(settings: &Value, path: &str, seconds: u64) -> Result<Response> {
    let key = settings.key("workerKey").text();
    if key.is_empty() || !settings.key("installationId").truthy() {
        bail!("Sign in to GarlicSaves first.");
    }
    let base = settings.key("serverUrl").text().trim().trim_end_matches('/');
    if !base.starts_with("https://") && !base.starts_with("http://") || base.contains('@') {
        bail!("Invalid GarlicSaves server URL.");
    }
    let response = Request::get(&format!("{base}/api/v1/savedb{path}"), settings.key("proxyUrl").text(), seconds).header("X-Worker-Key", key).send()?;
    if response.ok() { Ok(response) } else { Err(refusal(response)) }
}

/// One page of the saves shared for a game, and whether another follows.
fn catalog_page(settings: &Value, title: &str, page: u64) -> Result<(Vec<Value>, bool)> {
    let answer: Value = serde_json::from_str(&ask(settings, &format!("?title_id={title}&page={page}"), 20)?.text(8 * 1024 * 1024)?)
        .map_err(|_| Error::new("Invalid Save DB catalog response."))?;
    if !answer.key("entries").is_array() {
        bail!("Invalid Save DB catalog response.");
    }
    let entries = list(&answer["entries"]).iter().map(|entry| {
        if entry.key("id").as_u64().is_none_or(|id| id == 0) || entry.key("title_id") != title {
            bail!("Save DB returned an invalid game match.");
        }
        let name = entry.key("title").string();
        Ok(json!({ "id": entry["id"], "title": if name.is_empty() { title } else { &name }, "titleId": title,
            "description": entry.key("description").string(), "score": entry.key("score").number().max(0.0) as u64 }))
    }).collect::<Result<_>>()?;
    Ok((entries, answer.key("has_next").truthy()))
}

fn catalog(settings: &Value, title: &str) -> Result {
    let mut found = Vec::new();
    for page in 1..=PAGES {
        let (entries, more) = catalog_page(settings, title, page)?;
        found.extend(entries);
        if !more {
            return Ok(found.into());
        }
    }
    bail!("Save DB returned too many pages.")
}

/// The games with at least one shared save; four questions at a time.
fn available(settings: &Value, titles: &[Value]) -> Result {
    let mut titles = titles.iter().map(title_id).collect::<Result<Vec<_>>>()?;
    let mut seen = HashSet::new();
    titles.retain(|title| seen.insert(title.clone()));
    let next = Mutex::new(titles.iter());
    let (found, incomplete) = (Mutex::new(HashSet::new()), std::sync::atomic::AtomicBool::new(false));
    std::thread::scope(|scope| for _ in 0..titles.len().min(4) {
        scope.spawn(|| loop {
            let Some(title) = next.lock().unwrap().next() else { return };
            match catalog_page(settings, title, 1) {
                Ok((entries, _)) if entries.is_empty() => {}
                Ok(_) => { found.lock().unwrap().insert(title.clone()); }
                Err(_) => incomplete.store(true, std::sync::atomic::Ordering::Relaxed),
            }
        });
    });
    let found = found.into_inner().unwrap();
    titles.retain(|title| found.contains(title));
    Ok(json!({ "titles": titles, "incomplete": incomplete.into_inner() }))
}

fn download(settings: &Value, title: &str, id: u64, output: &Path, cancel: &Cancel) -> Result<()> {
    let (settings, path, output) = (settings.clone(), format!("/{id}/download?title_id={title}"), output.to_path_buf());
    cancel.wait(move || {
        let response = ask(&settings, &path, 120)?;
        let expected: Option<u64> = response.header("content-length").parse().ok();
        if expected.is_some_and(|size| size > LARGEST) {
            bail!("Save DB archive is too large or empty.");
        }
        let size = std::io::copy(&mut std::io::Read::take(response.reader(), LARGEST + 1), &mut files::create_private(&output)?)?;
        if size > LARGEST {
            bail!("Save DB archive is too large.");
        }
        if size == 0 || expected.is_some_and(|expected| expected != size) {
            bail!("Save DB archive download was incomplete.");
        }
        Ok(())
    })
}

/// The save slots of a decrypted archive: name in lower case, folder.
fn slots(folder: &Path, title: &str, platform: &str, cancel: &Cancel) -> Result<Vec<(String, PathBuf)>> {
    let scan = workspace::scan(folder, cancel)?.checked()?;
    let roots = scan.exact_saves();
    let metadata = scan.files.iter().filter(|(path, _)| files::name_of(path).eq_ignore_ascii_case("param.sfo")).count();
    if roots.is_empty() || roots.len() != metadata {
        bail!("Each save slot needs its own sce_sys/param.sfo.");
    }
    let mut slots: Vec<(String, PathBuf)> = Vec::new();
    for root in &roots {
        let sfo = workspace::read_sfo(&root.join("sce_sys/param.sfo"))?;
        let mut name = sfo.directory;
        let chives = root.join("chives.json");
        let details = if platform == "ps5" && chives.exists() { workspace::read_chives(&chives)? } else { Value::Null };
        if sfo.title != title || details.key("title_id").truthy() && details["title_id"] != title {
            bail!("The save metadata does not match the selected game.");
        }
        if details.key("encrypted_name").truthy() {
            name = details["encrypted_name"].string();
        }
        let key = slot_key(&name);
        if !layout::save_name(&name) || key.is_empty() || platform == "ps4" && key.ends_with(".bin") {
            bail!("The archive does not identify a valid save slot name.");
        }
        if slots.iter().any(|(other, _)| *other == key) {
            bail!("The archive contains duplicate save slot names.");
        }
        slots.push((key, root.clone()));
    }
    if scan.files.iter().any(|(path, _)| roots.iter().filter(|root| path.starts_with(root)).count() != 1) {
        bail!("Keep each save slot in its own folder with its metadata and files.");
    }
    Ok(slots)
}

impl Session {
    fn profile(&self) -> Result<PathBuf> {
        layout::console_profile(&self.root, &json!(self.host))
    }

    /// The original save on this PC, checked against the choice of the page.
    fn backup(&self, entry: u32, title: &str, user: &str, account: &str) -> Result<Backup> {
        let profile = self.profile()?;
        let found = layout::manifest_entry(&profile, entry)?;
        let owner = found.key("accountId").string();
        if found.key("titleId") != title || !found.key("userId").text().eq_ignore_ascii_case(user) || !files::hex_name(&owner, 16)
            || owner.bytes().all(|digit| digit == b'0') || !account.is_empty() && !account.eq_ignore_ascii_case(&owner) {
            bail!("The downloaded backup does not match the chosen game and PS5 user.");
        }
        let mut names = list(found.key("files")).iter().map(|file| layout::local_save_file(&profile, entry, file.key("file").text())).collect::<Result<Vec<_>>>()?;
        names.sort();
        if names.is_empty() {
            bail!("The original save backup is missing.");
        }
        let backup = Backup { entry, title: title.into(), user: user.to_lowercase(), account: owner.to_lowercase(), files: names };
        if self.backup.as_ref().is_some_and(|before| before.files != backup.files) {
            bail!("The original backup has changed. Back up the game again before uploading.");
        }
        Ok(backup)
    }

    fn still_there(&self) -> Result<Backup> {
        let Some(backup) = &self.backup else { bail!("Back up the original console save first.") };
        self.backup(backup.entry, &backup.title, &backup.user, &backup.account)
    }
}

impl App {
    fn guided_session(&self, id: &Value) -> Result<Session> {
        match self.guided.lock().unwrap().get(id.text()) {
            Some(session) => Ok(session.clone()),
            None => bail!("Start a new guided session."),
        }
    }

    fn change_guided(&self, id: &Value, change: impl FnOnce(&mut Session)) {
        if let Some(session) = self.guided.lock().unwrap().get_mut(id.text()) {
            change(session);
        }
    }

    fn guided_begin(&self, host: &Value) -> Result {
        if !crate::console::valid_id(host) {
            bail!("Select a paired PS5 with a known console ID.");
        }
        let settings = self.load();
        if !settings.key("workerKey").truthy() || !settings.key("installationId").truthy() {
            bail!("Sign in to GarlicSaves first.");
        }
        let backups = self.library()?.root.join("Guided Backups");
        files::make_folder(&backups)?;
        if !files::is_folder(&backups) {
            bail!("Linked backup folders are not supported.");
        }
        let root = files::temporary_folder(&backups, "PS5-")?;
        let session = Session { host: host.text().to_uppercase(), root: root.clone(), backup: None, prepared: None };
        let (id, profile) = (files::uuid(), session.profile()?);
        self.guided.lock().unwrap().insert(id.clone(), session);
        Ok(json!({ "id": id, "hostId": host, "root": files::text(&root), "metadata": files::text(profile.join("manifest.json")),
            "output": files::text(profile), "assets": files::text(root.join(layout::SAVES)) }))
    }

    fn guided_backup(&self, id: &Value, selection: &Value) -> Result {
        let session = self.guided_session(id)?;
        let Some(entry) = selection.key("libraryEntryId").as_u64().and_then(|entry| u32::try_from(entry).ok()) else {
            bail!("The original save backup is missing.");
        };
        let backup = session.backup(entry, &title_id(selection.key("titleId"))?, selection.key("userId").text(), selection.key("accountId").text())?;
        let count = backup.files.len();
        self.change_guided(id, |session| session.backup = Some(backup));
        Ok(json!({ "fileCount": count, "folder": files::text(session.root) }))
    }

    fn guided_prepare(self: &Arc<Self>, options: &Value) -> Result {
        // The download session of the original ends by itself.
        for _ in 0..40 {
            if !self.transferring() { break }
            std::thread::sleep(Duration::from_millis(100));
        }
        if self.transferring() {
            bail!("Finish the PS5 download session first.");
        }
        let id = options.key("id");
        let session = self.guided_session(id)?;
        let backup = session.still_there()?;
        let inputs: Vec<PathBuf> = list(options.key("inputs")).iter().map(|file| PathBuf::from(file.text())).collect();
        let entry = options.key("entryId").as_u64().filter(|entry| *entry > 0);
        if inputs.is_empty() == entry.is_none() || inputs.len() > 2 || inputs.iter().any(|file| !file.is_absolute()) {
            bail!("Choose one save to import or select a Save DB entry.");
        }
        self.change_guided(id, |session| session.prepared = None);
        let folder = files::temporary_folder(&session.root, "replacement-")?;
        let result = self.operation(None, |cancel| {
            let made = self.replacement(&backup, entry, &inputs, &folder, cancel);
            made.inspect_err(|error| if !cancel.stopped() { self.host.emit(CHANNEL, json!({ "type": "error", "message": error.message })) })
        });
        for name in ["workspace", "result"] {
            let _ = files::remove_tree(&folder.join(name));
        }
        let _ = std::fs::remove_file(folder.join("community.zip"));
        if result.is_err() {
            let _ = files::remove_tree(&folder);
        }
        let count = result?;
        self.change_guided(id, |session| session.prepared = Some(folder.join("encrypted")));
        Ok(json!({ "titleId": backup.title, "backupFolder": files::text(&session.root), "slotCount": count }))
    }

    /// Gets the replacement, then signs each of its slots for the account of
    /// the original; the files to send end in `folder`/encrypted.
    fn replacement(&self, backup: &Backup, entry: Option<u64>, inputs: &[PathBuf], folder: &Path, cancel: &Cancel) -> Result {
        let settings = self.load();
        let platform = title_platform(&backup.title).unwrap_or("ps5");
        let setup = Setup::read(&merge(&settings, json!({ "useRemoteOracle": true, "accountId": backup.account, "useCurrentAccount": false,
            "targetTitleId": "", "replacementKeystone": null })))?.on(CHANNEL);
        let mut source = folder.join("workspace");
        // Keeps the temporary folder of a decryption until the end.
        let mut decrypted = None;
        if let Some(entry) = entry {
            let archive = folder.join("community.zip");
            download(&settings, &backup.title, entry, &archive, cancel)?;
            self.zip(cancel, "extract-community", &[&archive, &source])?;
        } else {
            let zips = inputs.iter().filter(|file| files::name_of(file).to_lowercase().ends_with(".zip")).count();
            if zips > 0 && inputs.len() > 1 {
                bail!("Choose the ZIP by itself.");
            }
            let inspection = match platform::inspect(&self.python, inputs, cancel) {
                Err(error) if zips == 0 || cancel.stopped() => return Err(error),
                found => found.unwrap_or_default(),
            };
            if zips > 0 && inspection.names.is_empty() {
                self.zip(cancel, "extract-community", &[&inputs[0], &source])?;
            } else {
                if inspection.names.len() != 1 || inspection.platform != Some(platform) || zips == 0 && inspection.inputs.len() != if platform == "ps4" { 2 } else { 1 } {
                    bail!("Choose one encrypted save for the selected PS4 or PS5 game.");
                }
                // Decrypted first: its own title ID is checked before it is signed.
                let save = self.decrypt(&setup, &inspection.inputs, inspection.platform, &backup.title, cancel)?;
                source = save.workspace.clone();
                decrypted = Some(save);
            }
        }
        let slots = slots(&source, &backup.title, platform, cancel)?;
        let images = folder.join("encrypted");
        std::fs::create_dir(&images)?;
        for (slot, root) in &slots {
            let (archive, result) = (folder.join("encrypted.zip"), folder.join("result"));
            self.encrypt(&setup, root, None, &archive, true, cancel)?;
            self.zip(cancel, "extract", &[&archive, &result])?;
            let (image, key) = encrypted_result(&result, platform)?;
            if slot_key(&files::name_of(&image)) != *slot {
                bail!("GarlicSaves returned a different save slot.");
            }
            for file in std::iter::once(&image).chain(&key) {
                let name = files::name_of(file);
                if !layout::save_name(&name) {
                    bail!("GarlicSaves returned an invalid save filename.");
                }
                files::copy_new(file, &images.join(name))?;
            }
            files::remove_tree(&result)?;
            std::fs::remove_file(archive)?;
        }
        drop(decrypted);
        Ok(slots.len().into())
    }

    fn guided_upload(self: &Arc<Self>, id: &Value, options: &Value) -> Result {
        let session = self.guided_session(id)?;
        let Some(images) = &session.prepared else { bail!("Prepare the replacement after backing up the original save.") };
        if !options.key("hostId").text().eq_ignore_ascii_case(&session.host) {
            bail!("The receiving PS5 changed. Start again.");
        }
        let (backup, profile, root) = (session.still_there()?, session.profile()?, files::text(&session.root));
        self.transfer_command("transfer:upload", &merge(options, json!({ "useRemoteOracle": true, "consoleManifest": true, "profileRoot": root, "libraryRoot": root,
            "metadata": files::text(profile.join("manifest.json")), "output": files::text(profile), "assets": files::text(session.root.join(layout::SAVES)),
            "storage": false, "userId": backup.user, "userName": "user", "entryIds": [backup.entry], "uploadKind": "external",
            "externalImage": files::text(images), "externalAccountId": backup.account, "titleId": backup.title, "historyTitles": [backup.title] })), &Value::Null)
    }

    pub(crate) fn guided_command(self: &Arc<Self>, name: &str, options: &Value) -> Result {
        match name {
            "begin" => {
                self.idle()?;
                self.guided_begin(options)
            }
            "catalog" => catalog(&self.load(), &title_id(options)?),
            "available-titles" => available(&self.load(), list(options)),
            "backup" => self.guided_backup(options.key("id"), options.key("selection")),
            "prepare" => self.guided_prepare(options),
            "upload" => self.guided_upload(options.key("id"), options.key("options")),
            _ => crate::app::unknown(name),
        }
    }
}
