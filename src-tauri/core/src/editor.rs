//! Encrypt / Decrypt: decrypts saves, edits them, encrypts or resigns them,
//! with the volunteers of GarlicSaves or a jailbroken PS5. An original save
//! is never touched before the result is complete.
use crate::app::{path_of, unknown, App, Library};
use crate::cancel::{canceled, Cancel};
use crate::error::{Error, Result};
use crate::files;
use crate::host::{Pick, Question};
use crate::hosted::{self, sfo_account, Order, Server};
use crate::i18n::t;
use crate::js::{list, merge, Js};
use crate::platform::{self, title_platform, Inspection};
use crate::storage::{self, Import, Selection};
use crate::workspace::{self, Save};
use crate::{bail, layout, project, titles, worker};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

const GIB: u64 = 1024 * 1024 * 1024;

/// A temporary folder, removed when nothing uses it any more.
pub struct Folder { pub id: String, pub path: PathBuf }

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = files::remove_tree(&self.path);
    }
}

/// What a finished operation leaves open for the interface.
#[derive(Clone)]
struct Held { folder: Arc<Folder>, kind: Kind, workspace: PathBuf, name: String, originals: Vec<Original>, resigned: Arc<Resigned> }

#[derive(Clone, Copy, PartialEq)]
enum Kind { Decrypted, Resigned, External, Encrypted }

#[derive(Default)]
struct Resigned { account: String, saves: Vec<Import> }

/// A chosen save, to notice a change while it is processed.
#[derive(Clone, PartialEq)]
struct Original { path: PathBuf, size: u64, time: SystemTime }

pub struct State {
    root: PathBuf,
    held: Mutex<HashMap<String, Held>>,
    /// The operation that runs, and the temporary folder it finishes.
    active: Mutex<Option<(Cancel, Option<String>)>>,
    closing: std::sync::atomic::AtomicBool,
}

impl State {
    pub fn new(root: PathBuf) -> Self {
        Self { root, held: Mutex::default(), active: Mutex::default(), closing: Default::default() }
    }

    pub fn running(&self) -> bool {
        self.active.lock().unwrap().is_some()
    }

    fn folder(&self, name: &str) -> Result<Arc<Folder>> {
        let path = files::real_path(files::temporary_folder(&self.root, name)?)?;
        Ok(Arc::new(Folder { id: files::uuid(), path }))
    }

    fn hold(&self, held: Held) -> String {
        let id = held.folder.id.clone();
        self.held.lock().unwrap().insert(id.clone(), held);
        id
    }

    fn held(&self, id: &Value, kind: Kind) -> Option<Held> {
        self.held.lock().unwrap().get(id.text()).filter(|held| held.kind == kind).cloned()
    }

    /// Closes a result; an operation that was finishing it is canceled.
    fn release(&self, id: &str) -> bool {
        if let Some((cancel, Some(finishing))) = &*self.active.lock().unwrap() {
            if finishing == id {
                cancel.stop();
            }
        }
        self.held.lock().unwrap().remove(id).is_some()
    }

    /// Keeps the temporary folder of a path while a command works in it.
    fn using(&self, path: &str) -> Option<Arc<Folder>> {
        self.held.lock().unwrap().values().find(|held| Path::new(path).starts_with(&held.folder.path)).map(|held| held.folder.clone())
    }

    /// Cancels the operation and waits for its end.
    fn cancel(&self) -> bool {
        let Some((cancel, _)) = self.active.lock().unwrap().clone() else { return false };
        cancel.stop();
        while self.running() {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        true
    }

    pub fn close(&self) {
        self.closing.store(true, std::sync::atomic::Ordering::SeqCst);
        self.cancel();
        self.held.lock().unwrap().clear();
    }
}

struct Running<'a>(&'a State);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        *self.0.active.lock().unwrap() = None;
    }
}

/// The choices of the interface for one operation.
pub(crate) struct Setup {
    remote: bool,
    server: Server,
    oracle: String,
    /// "" keeps the account of each save (`current`).
    account: String,
    current: bool,
    target: String,
    keystone: Option<Vec<u8>>,
    /// Shown before each message, for one save of several.
    prefix: String,
    /// Who follows the operation: the Encrypt / Decrypt page, or Guided Save.
    channel: &'static str,
}

impl Setup {
    pub(crate) fn read(options: &Value) -> Result<Self> {
        let target = options.key("targetTitleId").text().trim().to_uppercase();
        if !target.is_empty() && title_platform(&target) != Some("ps5") {
            bail!("Enter the target PPSA as PPSA followed by five digits.");
        }
        let text = |name: &str| options.key(name).string().trim().to_string();
        let setup = Self { remote: *options.key("useRemoteOracle") != Value::Bool(false),
            server: Server { address: text("serverUrl"), key: text("workerKey"), proxy: text("proxyUrl") }, oracle: text("oracleHost"),
            account: text("accountId").to_lowercase(), current: *options.key("useCurrentAccount") == Value::Bool(true), target,
            keystone: workspace::keystone(options.key("replacementKeystone"))?, prefix: String::new(), channel: "save-editor:event" };
        if setup.remote && setup.target.is_empty() != setup.keystone.is_none() {
            bail!("Choose a target PPSA and the destination region's PS5 keystone before using GarlicWorker ReRegion.");
        }
        if !setup.remote && console_address(&setup.oracle).is_none() {
            bail!("enter a valid local oracle IP in Settings");
        }
        Ok(setup)
    }

    pub(crate) fn on(self, channel: &'static str) -> Self {
        Self { channel, ..self }
    }

    /// Without the change of region: for the first half of a resign.
    fn plain(&self) -> Self {
        Self { server: self.server.clone(), oracle: self.oracle.clone(), account: self.account.clone(), target: String::new(), keystone: None, prefix: self.prefix.clone(), ..*self }
    }

    fn account_of(&self, save: &str) -> String {
        if self.current { save.into() } else { self.account.clone() }
    }
}

fn console_address(address: &str) -> Option<std::net::Ipv4Addr> {
    address.parse().ok()
}

fn need_account(account: &str) -> Result<()> {
    if !files::hex_name(account, 16) {
        bail!("enter a 16-digit hexadecimal account ID");
    }
    Ok(())
}

pub(crate) struct Decrypted { folder: Arc<Folder>, pub(crate) workspace: PathBuf, platform: &'static str, job: String }

/// The names of a chosen group of saves, from the interface.
struct Chosen { selections: Vec<(Selection, Inspection, String)>, originals: Vec<Original>, title: String, platform: &'static str, count: usize, separate: bool }

fn original(path: &Path) -> Result<Original> {
    let stat = std::fs::symlink_metadata(path)?;
    Ok(Original { path: files::resolve(path), size: stat.len(), time: stat.modified()? })
}

fn unchanged(originals: &[Original]) -> Result<()> {
    if originals.iter().any(|before| original(&before.path).ok().as_ref() != Some(before)) {
        bail!("A selected save changed while processing. Refresh the library and try again.");
    }
    Ok(())
}

/// "Game_CUSA00207_dec.zip"
fn archive_name(title: &str, operation: &str) -> String {
    let name: String = titles::title_name(title).chars().filter(|c| c.is_alphanumeric() && c.is_ascii() || matches!(c, '_' | '-' | ' ')).collect();
    let name = match name.trim() { "" => "save".into(), name => name.replace(' ', "_") };
    format!("{name}_{}_{}.zip", if title.is_empty() { "save" } else { title }, if operation == "decrypt" { "dec" } else { "enc" })
}

fn check_encrypted_name(name: &str) -> Result<()> {
    if name.len() > 255 || name.starts_with('.') || !layout::safe_name(name) {
        bail!("The save has an invalid encrypted filename.");
    }
    Ok(())
}

/// The image of a result ZIP, and its key for a PS4 save.
pub(crate) fn encrypted_result(folder: &Path, platform: &str) -> Result<(PathBuf, Option<PathBuf>)> {
    let entries = files::entries(folder)?;
    if entries.iter().any(|entry| !entry.file) {
        bail!("The worker result contains linked files, folders or special paths.");
    }
    if platform != "ps4" {
        let [image] = &entries[..] else { bail!("Expected one PS5 encrypted save image in the worker result.") };
        return Ok((image.path.clone(), None));
    }
    let siblings: Vec<(String, bool)> = entries.iter().map(|entry| (entry.name.clone(), false)).collect();
    let images: Vec<_> = entries.iter().filter_map(|entry| platform::ps4_key(&entry.name, &siblings).ok().map(|key| (entry, key))).collect();
    let ([(image, key)], 2) = (&images[..], entries.len()) else {
        bail!("The PS4 worker must return one save image and its matching .bin companion.");
    };
    let key = folder.join(key);
    if !platform::header(&image.path)?.ps4_image() || !platform::header(&key)?.sealed_key() {
        bail!("The PS4 worker result is not a valid save image and sealed-key pair.");
    }
    Ok((image.path.clone(), Some(key)))
}

impl App {
    fn emit_for(&self, setup: &Setup, kind: &str, detail: Value) {
        self.host.emit(setup.channel, merge(&json!({ "type": kind }), detail));
    }

    fn emit_editor(&self, kind: &str, detail: Value) {
        self.host.emit("save-editor:event", merge(&json!({ "type": kind }), detail));
    }

    /// One save operation at a time, that Cancel can stop.
    pub(crate) fn operation(&self, finishing: Option<&str>, action: impl FnOnce(&Cancel) -> Result) -> Result {
        if self.editor.closing.load(std::sync::atomic::Ordering::SeqCst) {
            bail!("GarlicTransfer is closing.");
        }
        self.stable_network()?;
        let cancel = Cancel::default();
        {
            let mut active = self.editor.active.lock().unwrap();
            if active.is_some() {
                bail!("another save operation is already running");
            }
            *active = Some((cancel.clone(), finishing.map(String::from)));
        }
        let _running = Running(&self.editor);
        let result = action(&cancel);
        if cancel.stopped() && result.is_err() { Err(canceled()) } else { result }
    }

    pub(crate) fn zip(&self, cancel: &Cancel, command: &str, paths: &[&Path]) -> Result {
        let paths: Vec<String> = paths.iter().map(files::text).collect();
        self.python.zip(&std::iter::once(command).chain(paths.iter().map(String::as_str)).collect::<Vec<_>>(), cancel)
    }

    fn tell(&self, setup: &Setup, message: impl AsRef<str>) {
        self.emit_for(setup, "status", json!({ "message": format!("{}{}", setup.prefix, message.as_ref()) }));
    }

    fn authorized(&self, setup: &Setup) -> Result<()> {
        if setup.remote && setup.server.key.is_empty() {
            self.host.emit("device:event", json!({ "type": "required" }));
            bail!("Authorize the app first!");
        }
        Ok(())
    }

    /// One job on the PS5 or at GarlicSaves; `inputs` become `output`.
    fn job(&self, setup: &Setup, operation: &str, platform: &str, account: &str, name: Option<&str>, inputs: &[PathBuf], output: &Path, scratch: &Path, cancel: &Cancel) -> Result<String> {
        self.authorized(setup)?;
        let emit = |kind: &str, detail: Value| {
            let message = detail.key("message").text();
            let detail = if message.is_empty() { detail } else { json!({ "message": format!("{}{message}", setup.prefix) }) };
            self.emit_for(setup, kind, detail);
        };
        if setup.remote {
            self.tell(setup, format!("Uploading {}…", if operation == "decrypt" { "encrypted save" } else { "save files" }));
            let account = if operation == "decrypt" { String::new() } else { sfo_account(account) };
            // GarlicSaves refuses a file above 64 MB as it is, but takes the
            // same save in a stored ZIP.
            let mut packed = Vec::new();
            if operation != "encrypt" && inputs.iter().any(|input| hosted::needs_zip(input)) {
                let archive = scratch.join("upload").join(format!("{}.zip", files::name_of(&inputs[0])));
                self.zip(cancel, "local-inputs", &std::iter::once(archive.as_path()).chain(inputs.iter().map(PathBuf::as_path)).collect::<Vec<_>>())?;
                packed.push(archive);
            }
            let inputs = if packed.is_empty() { inputs } else { &packed };
            return setup.server.run(&Order { operation, platform, account, inputs }, output, cancel, &emit);
        }
        let archive = scratch.join("local-input.zip");
        // A folder is packed for an encryption, files for the others.
        if operation == "encrypt" {
            self.zip(cancel, "local-pack", &[&inputs[0], &archive])?;
        } else {
            let mut paths = vec![archive.as_path()];
            paths.extend(inputs.iter().map(PathBuf::as_path));
            self.zip(cancel, "local-inputs", &paths)?;
        }
        self.tell(setup, "Connecting to the local PS5 save helper…");
        let (app, host) = (self.arc(), setup.oracle.clone());
        cancel.wait(move || app.helper.ensure_saves(&host))?;
        // The PS4 helper of the PS5 turns the account around itself.
        let mut params = if operation == "decrypt" { json!({ "include_sce_sys": true }) } else { json!({ "account_id": if platform == "ps4" { account.into() } else { sfo_account(account) } }) };
        if let Some(name) = name {
            params["savename"] = name.into();
        }
        if !setup.target.is_empty() {
            params["target_title_id"] = setup.target.clone().into();
        }
        worker::run_job(&worker::Job { host: &setup.oracle, operation, platform, params, input: &archive, result: output }, cancel,
            &|message| emit("log", json!({ "message": message })), &|message| emit("status", json!({ "message": format!("{operation}: {message}") })))?;
        let id = files::uuid();
        emit("job", json!({ "jobId": id, "operation": operation }));
        let _ = std::fs::remove_file(archive);
        Ok(id)
    }

    pub(crate) fn decrypt(&self, setup: &Setup, inputs: &[PathBuf], inspected: Option<&'static str>, hint: &str, cancel: &Cancel) -> Result<Decrypted> {
        self.authorized(setup)?;
        self.tell(setup, "Preparing decrypt…");
        let hinted = title_platform(hint);
        if inspected.is_some() && hinted.is_some() && inspected != hinted {
            bail!("The save header does not match its Game ID. Check the selected save folder.");
        }
        let platform = inspected.or(hinted).unwrap_or("ps5");
        let folder = self.editor.folder("upload-")?;
        let archive = folder.path.join("decrypted.zip");
        let job = self.job(setup, "decrypt", platform, "", None, inputs, &archive, &folder.path, cancel)?;
        let workspace = folder.path.join("workspace");
        self.zip(cancel, "extract", &[&archive, &workspace])?;
        std::fs::remove_file(archive)?;
        // A save sent in a ZIP comes back in a folder: that one is the save.
        let scan = workspace::scan(&workspace, cancel)?;
        let workspace = match &scan.exact_saves()[..] {
            [save] if scan.files.iter().all(|(path, _)| path.starts_with(save)) => save.clone(),
            _ => workspace,
        };
        self.tell(setup, "Decrypted save is ready to edit.");
        Ok(Decrypted { folder, workspace, platform, job })
    }

    /// Encrypts a workspace of one save, or of several, into one ZIP.
    pub(crate) fn encrypt(&self, setup: &Setup, workspace: &Path, name: Option<&str>, output: &Path, single: bool, cancel: &Cancel) -> Result {
        self.authorized(setup)?;
        workspace::require_writable(output)?;
        self.tell(setup, "Preparing encrypt…");
        let scan = workspace::scan(workspace, cancel)?.checked()?;
        let sfo = workspace::first_sfo(&scan)?;
        let platform = title_platform(&sfo.title).unwrap_or("ps5");
        if platform != "ps5" && (setup.keystone.is_some() || !setup.target.is_empty()) {
            bail!("Changing the PPSA is available when encrypting or resigning a PS5 save.");
        }
        let metadata = workspace::metadata(&scan, platform == "ps5", cancel)?;
        if !metadata.problem.is_empty() {
            bail!("{}", metadata.problem);
        }
        let folder = self.editor.folder("encrypt-")?;
        if metadata.saves.len() > 1 {
            if setup.remote && platform == "ps4" {
                bail!("Publish these PS4 saves from LocalFolder or encrypt them one at a time.");
            }
            if setup.remote && !setup.target.is_empty() {
                bail!("ReRegion a batch with the local worker, or encrypt the saves one at a time.");
            }
            if single {
                bail!("Export multiple saves as a new ZIP.");
            }
            return self.encrypt_batch(setup, workspace, &metadata.saves, output, &folder.path, cancel);
        }
        let account = setup.account_of(&sfo.account);
        need_account(&account)?;
        let mut source = workspace.to_path_buf();
        if setup.keystone.is_some() || setup.remote && !setup.target.is_empty() {
            source = workspace::prepare_region(workspace, &folder.path.join("region-workspace"), &setup.target, setup.keystone.as_deref(), cancel)?;
        }
        if setup.remote {
            let archive = folder.path.join("workspace.zip");
            self.zip(cancel, "pack", &[&source, &archive])?;
            source = archive;
        }
        let made = folder.path.join("result.zip");
        let job = self.job(setup, "encrypt", platform, &account, name, &[source], &made, &folder.path, cancel)?;
        self.publish(&made, output)?;
        self.tell(setup, "Encrypted save is ready.");
        Ok(json!({ "operation": "encrypt", "platform": platform, "jobId": job, "output": files::text(output) }))
    }

    /// Puts a finished file in its place, from another disk if needed.
    fn publish(&self, made: &Path, output: &Path) -> Result<()> {
        let folder = output.parent().unwrap_or(Path::new(""));
        files::make_folder(folder)?;
        let staged = folder.join(format!(".garlic-{}.tmp", files::uuid()));
        let result = files::copy_new(made, &staged).and_then(|_| files::rename_patiently(&staged, output));
        if result.is_err() {
            let _ = std::fs::remove_file(staged);
        }
        result
    }

    fn encrypt_batch(&self, setup: &Setup, workspace: &Path, saves: &[Save], output: &Path, scratch: &Path, cancel: &Cancel) -> Result {
        if files::resolve(output).starts_with(files::real_path(workspace)?) {
            bail!("Choose a batch output outside the decrypted workspace.");
        }
        let title = |save: &Save| if setup.target.is_empty() { save.title.clone() } else { setup.target.clone() };
        let mut names = HashSet::new();
        for save in saves {
            if !names.insert(format!("{}/{}", title(save), save.name).to_lowercase()) {
                bail!("Batch results would duplicate {}/{}. Rename the save folders or process them separately.", title(save), save.name);
            }
            if !files::hex_name(&setup.account_of(&save.account), 16) {
                bail!("Could not read the Account ID for {}. Choose a target account or repair its param.sfo.", save.label);
            }
        }
        let made = scratch.join("batch.zip");
        let manifest = scratch.join("results.json");
        let mut jobs = Vec::new();
        if setup.remote {
            let mut archives = Vec::new();
            let (mut most, mut done) = (GIB, 0);
            let mut groups = self.hosted_groups(setup, saves, most, cancel)?;
            while !groups.is_empty() {
                cancel.check()?;
                let (index, group) = (archives.len(), groups.remove(0));
                let path = |name: &str| scratch.join(format!("{name}-{index}"));
                let (list, input, result, normal) = (path("hosted.json"), path("hosted.zip"), path("hosted-result.zip"), path("hosted-normalized.zip"));
                let described: Vec<Value> = group.saves.iter().map(|(save, size)| json!({ "root": files::text(&save.root), "label": save.label, "titleId": save.title,
                    "accountId": save.account, "encryptedName": save.name, "imageBytes": size })).collect();
                std::fs::write(&list, json!({ "saves": described }).to_string())?;
                self.zip(cancel, "hosted-pack", &[&list, &input])?;
                self.tell(setup, format!("Encrypting batch {} of {} ({} saves)…", index + 1, index + 1 + groups.len(), group.saves.len()));
                let made = self.job(setup, "encrypt", "ps5", &group.account, None, &[input], &result, scratch, cancel);
                // GarlicSaves takes less than this batch: smaller batches.
                if let Some(limit) = made.as_ref().err().and_then(hosted::size_limit).filter(|limit| *limit < most && group.saves.len() > 1) {
                    most = limit;
                    groups = self.hosted_groups(setup, &saves[done..], most, cancel)?;
                    continue;
                }
                jobs.push(made?);
                done += group.saves.len();
                self.zip(cancel, "hosted-result", &[&list, &result, &normal])?;
                archives.push(files::text(normal));
            }
            std::fs::write(&manifest, json!({ "archives": archives }).to_string())?;
            self.zip(cancel, "hosted-merge", &[&manifest, &made])?;
        } else {
            let mut results = Vec::new();
            for (index, save) in saves.iter().enumerate() {
                let prefix = format!("Save {} of {}: {}", index + 1, saves.len(), save.label);
                self.tell(setup, format!("Encrypting {prefix}"));
                let one = Setup { target: setup.target.clone(), keystone: setup.keystone.clone(), account: setup.account_of(&save.account), current: false,
                    prefix: format!("{prefix} — "), ..setup.plain() };
                let archive = scratch.join(format!("result-{}.zip", index + 1));
                let done = self.encrypt(&one, &save.root, Some(&save.name), &archive, true, cancel)
                    .map_err(|error| Error { message: format!("{prefix} — {}", error.message), ..error })?;
                jobs.push(done["jobId"].string());
                results.push(json!({ "archive": files::text(archive), "titleId": title(save), "encryptedName": save.name }));
            }
            self.tell(setup, format!("Collecting {} encrypted saves…", saves.len()));
            std::fs::write(&manifest, json!({ "results": results }).to_string())?;
            self.zip(cancel, "bundle-results", &[&manifest, &made])?;
        }
        self.publish(&made, output)?;
        self.tell(setup, format!("{} encrypted saves are ready.", saves.len()));
        Ok(json!({ "operation": "encrypt", "jobIds": jobs, "output": files::text(output), "saveCount": saves.len() }))
    }

    /// GarlicSaves takes 20 saves of one title and one account at a time, and
    /// `most` bytes; a save above that goes alone.
    fn hosted_groups(&self, setup: &Setup, saves: &[Save], most: u64, cancel: &Cancel) -> Result<Vec<Group>> {
        let mut groups: Vec<Group> = Vec::new();
        for save in saves {
            let scan = workspace::scan(&save.root, cancel)?.checked()?;
            let image = workspace::read_chives(&save.root.join("chives.json"))?.key("original_image_size_bytes").as_u64().unwrap_or(0);
            let (mut bytes, mut content) = (4096, 0);
            for (path, size) in &scan.files {
                let name = files::name_of(path);
                bytes += size + 1024 + files::text(path).len() as u64 * 2;
                if !workspace::ORIGINALS.contains(&name.as_str()) && name != "chives.json" {
                    content += size;
                }
            }
            if content > image {
                let mib = |size: u64| format!("{:.1} MiB", size as f64 / 1048576.0);
                bail!("The files of {} ({}) no longer fit in its PS5 save image ({}). Put back smaller files, or copy them into a save slot with a bigger image.",
                    save.label, mib(content), mib(image));
            }
            let account = setup.account_of(&save.account).to_lowercase();
            let fits = groups.last().is_some_and(|group| group.title == save.title && group.account == account && group.saves.len() < 20
                && group.bytes + bytes <= most && group.images + image + 1024 <= GIB);
            if !fits {
                groups.push(Group { title: save.title.clone(), account, saves: Vec::new(), bytes: 0, images: 0 });
            }
            let group = groups.last_mut().unwrap();
            group.saves.push((save.clone(), image));
            group.bytes += bytes;
            group.images += image + 1024;
        }
        Ok(groups)
    }

    /// Changes the owner of a save; through a decryption to change its region.
    fn resign(&self, setup: &Setup, inputs: &[PathBuf], platform: Option<&'static str>, title: &str, output: &Path, cancel: &Cancel) -> Result {
        need_account(&setup.account)?;
        if setup.keystone.is_some() || setup.remote && !setup.target.is_empty() {
            let decrypted = self.decrypt(&setup.plain(), inputs, platform, title, cancel)?;
            let result = self.encrypt(setup, &decrypted.workspace, None, output, false, cancel)?;
            return Ok(merge(&result, json!({ "operation": "resign" })));
        }
        self.tell(setup, "Preparing resign…");
        let folder = self.editor.folder("resign-")?;
        let platform = platform.or(title_platform(title)).unwrap_or("ps5");
        if platform != "ps5" && !setup.target.is_empty() {
            bail!("Changing the PPSA is available when encrypting or resigning a PS5 save.");
        }
        let made = folder.path.join("result.zip");
        let job = self.job(setup, "resign", platform, &setup.account, None, inputs, &made, &folder.path, cancel)?;
        self.publish(&made, output)?;
        self.tell(setup, "Resigned save is ready.");
        Ok(json!({ "operation": "resign", "platform": platform, "jobId": job, "output": files::text(output) }))
    }

    /// The information of a workspace just decrypted.
    fn decrypted_info(&self, decrypted: &Decrypted, cancel: &Cancel) -> Result {
        let info = workspace::info(&workspace::scan(&decrypted.workspace, cancel)?, cancel)?;
        if info["platform"].is_string() && info["platform"] != decrypted.platform {
            bail!("The decrypted save platform does not match the selected encrypted save.");
        }
        Ok(merge(&info, json!({ "platform": decrypted.platform })))
    }

    fn keep_decrypted(&self, decrypted: Decrypted, originals: Vec<Original>, name: String, cancel: &Cancel) -> Result {
        let info = self.decrypted_info(&decrypted, cancel)?;
        unchanged(&originals)?;
        cancel.check()?;
        let id = self.editor.hold(Held { folder: decrypted.folder, kind: Kind::Decrypted, workspace: decrypted.workspace.clone(), name, originals, resigned: Arc::default() });
        Ok(json!({ "operation": "decrypt", "platform": decrypted.platform, "jobId": decrypted.job, "workspace": files::text(decrypted.workspace), "info": info, "temporaryId": id }))
    }

    // ---- Saves chosen in the library ----

    /// Checks that the interface shows what is on the disk.
    fn chosen(&self, options: &Value, library: &Library, crypto: bool, cancel: &Cancel) -> Result<Chosen> {
        let source = options.key("localSource").text();
        if !["pc", "localfolder"].contains(&source) || !options.key("storageRoot").truthy() {
            bail!("Refresh Save storage before using the selected saves.");
        }
        let grouped = !options.key("files").is_null();
        let one = [json!({ "entryId": options.key("entryId"), "filename": options.key("filename") })];
        let wanted: Vec<(String, String)> = if grouped { list(options.key("files")) } else { &one }.iter()
            .map(|item| (item.key("entryId").string(), item.key("filename").string())).collect();
        let set: HashSet<&(String, String)> = wanted.iter().collect();
        if wanted.is_empty() || set.len() != wanted.len() {
            bail!("{}", if wanted.is_empty() { "Choose the saves in one game folder." } else { "A save was selected more than once." });
        }
        let scope = options.key("scope");
        let title_of = |entry: &Value| {
            let title = if entry.key("titleId").truthy() { entry.key("titleId") } else { entry.key("title") }.text().to_uppercase();
            if title_platform(&title).is_some() { title } else { String::new() }
        };
        if grouped {
            let entries = if source == "pc" {
                vec![storage::title_entry(&library.saves, &options.key("entryId").string())?]
            } else {
                list(&storage::local_inventory(&storage::local_folder(&library.root)?, &self.python, cancel)?["entries"]).to_vec()
            };
            let members: Vec<(String, String)> = entries.iter().filter(|entry| {
                let title = title_of(entry);
                let platform = entry.key("platform").as_str().or(title_platform(&title)).unwrap_or("other");
                entry["owner"].text().eq_ignore_ascii_case(scope.key("owner").text()) && title == scope.key("titleId").text() && platform == scope.key("platform").text()
            }).flat_map(|entry| list(&entry["files"]).iter().map(|file| (entry["id"].string(), file["file"].string()))).collect();
            if members.len() != wanted.len() || members.iter().any(|member| !set.contains(member)) {
                bail!("The saves in this game folder changed. Refresh the library and try again.");
            }
        }
        let expected = Some(scope.key("platform").text()).filter(|platform| grouped && !platform.is_empty());
        let (mut selections, mut originals, mut platforms): (Vec<_>, Vec<Original>, HashSet<&str>) = (Vec::new(), Vec::new(), HashSet::new());
        for (id, name) in &wanted {
            cancel.check()?;
            let selection = self.stored_selection(library, source, id, name)?;
            let mut inspection = Inspection::default();
            if crypto {
                inspection = platform::inspect(&self.python, &selection.inputs, cancel)?;
                let Some(platform) = inspection.platform.filter(|platform| !inspection.names.is_empty() && expected.is_none_or(|expected| expected == *platform)) else {
                    bail!("This game folder contains unsupported or mismatched save files. Process them separately.");
                };
                platforms.insert(platform);
                let unique: HashSet<String> = inspection.names.iter().map(|name| name.to_lowercase()).collect();
                if inspection.names.len() > 64 || unique.len() != inspection.names.len() {
                    bail!("This save ZIP exceeds the worker batch limit or repeats save filenames. Split it before processing.");
                }
            }
            for input in &selection.inputs {
                let found = original(input)?;
                if !originals.contains(&found) {
                    originals.push(found);
                }
            }
            selections.push((selection, inspection, name.clone()));
        }
        if platforms.len() > 1 {
            bail!("This selection mixes PS4 and PS5 saves. Process each platform separately.");
        }
        let title = if grouped { scope.key("titleId").string() } else if title_platform(&selections[0].0.title).is_some() { selections[0].0.title.clone() } else { String::new() };
        let platform = platforms.into_iter().next().or(title_platform(&title)).unwrap_or("ps5");
        let count = selections.iter().map(|(_, inspection, _)| inspection.names.len().max(1)).sum();
        Ok(Chosen { selections, originals, title, platform, count, separate: source != "pc" })
    }

    /// Decrypts a group of saves; every one of them, or none.
    fn decrypt_chosen(&self, setup: &Setup, chosen: &Chosen, cancel: &Cancel) -> Result<Decrypted> {
        let mut groups: Vec<(Vec<PathBuf>, Vec<String>)> = Vec::new();
        for (selection, inspection, _) in &chosen.selections {
            let full = groups.last().is_none_or(|group| chosen.separate || group.1.len() + inspection.names.len() > 64);
            if full {
                groups.push(Default::default());
            }
            let group = groups.last_mut().unwrap();
            for input in &selection.inputs {
                if !group.0.contains(input) {
                    group.0.push(input.clone());
                }
            }
            group.1.extend(inspection.names.iter().cloned());
        }
        let mut done = Vec::new();
        for (index, (inputs, names)) in groups.iter().enumerate() {
            self.tell(setup, format!("Decrypting save group {} of {}…", index + 1, groups.len()));
            let result = self.decrypt(&setup.plain(), inputs, Some(chosen.platform), &chosen.title, cancel)?;
            self.check_decrypted(&result, names, chosen, cancel)?;
            done.push(result);
        }
        unchanged(&chosen.originals)?;
        if done.len() == 1 {
            return Ok(done.pop().unwrap());
        }
        let folder = self.editor.folder("decrypted-group-")?;
        let workspace = folder.path.join("workspace");
        for (index, (result, (_, names))) in done.iter().zip(&groups).enumerate() {
            cancel.check()?;
            let mut target = workspace.join(format!("source-{}", index + 1));
            if names.len() == 1 && result.workspace.join("sce_sys/param.sfo").exists() {
                check_encrypted_name(&names[0])?;
                target.push(&names[0]);
            }
            crate::extras::copy_folder(&result.workspace, &target)?;
        }
        Ok(Decrypted { folder, workspace, platform: chosen.platform, job: String::new() })
    }

    fn check_decrypted(&self, result: &Decrypted, names: &[String], chosen: &Chosen, cancel: &Cancel) -> Result<()> {
        let roots = workspace::scan(&result.workspace, cancel)?.checked()?.exact_saves();
        if roots.len() != names.len() {
            bail!("The worker did not decrypt every selected save. No partial result was published.");
        }
        if workspace::overlap(&roots) {
            bail!("The worker returned overlapping decrypted save folders.");
        }
        let expected: HashSet<String> = names.iter().map(|name| name.to_lowercase()).collect();
        let mut found = HashSet::new();
        for root in &roots {
            let sfo = workspace::read_sfo(&root.join("sce_sys").join("param.sfo"))?;
            if !chosen.title.is_empty() && sfo.title != chosen.title {
                bail!("A decrypted save belongs to a different Game ID than this game folder.");
            }
            if title_platform(&sfo.title).is_some_and(|platform| platform != chosen.platform) {
                bail!("A decrypted save platform does not match this game folder.");
            }
            if names.len() > 1 {
                let name = encrypted_name(root)?.unwrap_or(files::name_of(root)).to_lowercase();
                if !expected.contains(&name) || !found.insert(name) {
                    bail!("The worker returned mismatched or duplicate decrypted saves.");
                }
            }
        }
        Ok(())
    }

    /// Each save of a workspace, with where its encrypted file goes.
    fn local_plan(&self, setup: &Setup, workspace: &Path, name: &str, cancel: &Cancel) -> Result<Vec<Save>> {
        let roots = workspace::scan(workspace, cancel)?.checked()?.exact_saves();
        if roots.is_empty() {
            bail!("The decrypted save has no sce_sys/param.sfo Game ID.");
        }
        if workspace::overlap(&roots) {
            bail!("Decrypted save folders overlap. Keep each save in its own folder before publishing.");
        }
        let mut planned: Vec<Save> = Vec::new();
        for root in &roots {
            let sfo = workspace::read_sfo(&root.join("sce_sys").join("param.sfo"))?;
            let platform = title_platform(&sfo.title).ok_or_else(|| Error::new("The decrypted param.sfo needs a valid PPSA/CUSA Game ID."))?;
            let account = setup.account_of(&sfo.account);
            if !storage::account_name(&account) {
                bail!("Choose a valid 16-digit target Account ID.");
            }
            let own = roots.len() == 1 && !name.to_lowercase().ends_with(".zip");
            let name = encrypted_name(root)?.unwrap_or(if own { name.into() } else { files::name_of(root) });
            check_encrypted_name(&name)?;
            let title = if setup.target.is_empty() { sfo.title } else { setup.target.clone() };
            let save = Save { root: root.clone(), label: String::new(), title, account, name, platform };
            if planned.iter().any(|other| other.platform != save.platform) {
                bail!("This workspace mixes PS4 and PS5 saves. Process each platform separately.");
            }
            if planned.iter().any(|other| (&other.account, &other.title, other.name.to_lowercase()) == (&save.account, &save.title, save.name.to_lowercase())) {
                bail!("The resigned saves would have duplicate filenames in the same game folder. Process them separately.");
            }
            planned.push(save);
        }
        Ok(planned)
    }

    /// Reads a result ZIP into the file to import in the storage.
    fn result_file(&self, archive: &Path, folder: &Path, platform: &str, title: &str, account: &str, name: &str, cancel: &Cancel) -> Result<Import> {
        self.zip(cancel, "extract", &[archive, folder])?;
        let (source, key) = encrypted_result(folder, platform)?;
        let plain = if name.to_lowercase().starts_with("sdimg_") { &name[6..] } else { name };
        Ok(Import { source, title: title.into(), account: account.into(), name: name.into(), key: key.map(|key| (key, format!("{plain}.bin"))) })
    }

    fn encrypt_planned(&self, setup: &Setup, planned: &[Save], folder: &Path, cancel: &Cancel) -> Result<Vec<Import>> {
        planned.iter().enumerate().map(|(index, save)| {
            let archive = folder.join(format!("result-{index}.zip"));
            let one = Setup { account: save.account.clone(), current: false, target: setup.target.clone(), keystone: setup.keystone.clone(), ..setup.plain() };
            self.encrypt(&one, &save.root, Some(&save.name), &archive, true, cancel)?;
            self.result_file(&archive, &folder.join(format!("images-{index}")), save.platform, &save.title, &save.account, &save.name, cancel)
        }).collect()
    }

    fn import(&self, library: &Library, saves: &[Import], replace: bool, cancel: &Cancel) -> Result<Vec<String>> {
        let warn = |message: String| self.say(&format!("[storage] {message}"));
        Ok(storage::import(&library.saves, &self.backups("pc"), saves, replace, cancel, &warn)?.iter().map(files::text).collect())
    }

    // ---- Exports ----

    /// Never in the temporary folder, which is emptied.
    fn export_target(&self, chosen: &Path) -> Result<PathBuf> {
        let parent = files::real_path(chosen.parent().unwrap_or(Path::new("")))?;
        let target = parent.join(files::name_of(chosen));
        workspace::require_writable(&target)?;
        if files::stat(&target).is_some_and(|stat| !stat.is_file() || files::is_link(&stat)) {
            bail!("Choose a regular ZIP file destination.");
        }
        if files::real_path(&self.temp.root).is_ok_and(|temporary| target.starts_with(temporary)) {
            bail!("{}", t("Choose an export folder outside GarlicTransfer’s temporary workspaces."));
        }
        Ok(target)
    }

    fn export_archive(&self, originals: &[Original], chosen: &Path, make: impl FnOnce(&Path) -> Result<()>) -> Result<String> {
        let target = self.export_target(chosen)?;
        if originals.iter().any(|original| files::real_path(&original.path).is_ok_and(|path| path == target)) {
            bail!("Export the ZIP separately from the original save.");
        }
        let folder = self.editor.folder("export-")?;
        let made = folder.path.join("result.zip");
        make(&made)?;
        self.publish(&made, &target)?;
        Ok(files::text(target))
    }

    /// The ZIP of resigned saves, as GarlicSaves would give it.
    fn resigned_archive(&self, saves: &[Import], output: &Path, cancel: &Cancel) -> Result<()> {
        let folder = self.editor.folder("bundle-")?;
        let mut results = Vec::new();
        for (index, save) in saves.iter().enumerate() {
            let part = folder.path.join(index.to_string());
            files::make_folder(&part)?;
            let mut inputs = Vec::new();
            for (source, name) in std::iter::once((&save.source, &save.name)).chain(save.key.iter().map(|(source, name)| (source, name))) {
                let target = part.join(name);
                files::copy_new(source, &target)?;
                inputs.push(target);
            }
            let archive = folder.path.join(format!("{index}.zip"));
            let mut paths = vec![archive.as_path()];
            paths.extend(inputs.iter().map(PathBuf::as_path));
            self.zip(cancel, "local-inputs", &paths)?;
            results.push(json!({ "archive": files::text(&archive), "titleId": save.title, "encryptedName": save.name }));
        }
        let manifest = folder.path.join("results.json");
        std::fs::write(&manifest, json!({ "results": results }).to_string())?;
        self.zip(cancel, "bundle-results", &[&manifest, output]).map(drop)
    }

    // ---- Commands ----

    pub(crate) fn editor_command(self: &Arc<Self>, name: &str, options: &Value) -> Result {
        let text = |name: &str| options.key(name).text();
        let (root, relative) = (if options.is_object() { text("root") } else { options.text() }, text("path"));
        let _in_use = self.editor.using(if root.is_empty() { text("archivePath") } else { root });
        let all = || vec![(t("All files"), Vec::new())];
        match name {
            "cancel" => Ok(self.editor.cancel().into()),
            "release-temporary" | "release-resign" => Ok(self.editor.release(options.text()).into()),
            // ---- Choices ----
            "choose-input" => Ok(self.pick(Pick { multiple: true, filters: all(), ..Default::default() }).iter().map(files::text).collect()),
            "choose-zip" => Ok(self.pick_file(&t("ZIP archive"), vec!["zip"]).map_or(Value::Null, |path| files::text(path).into())),
            "choose-keystone" => match self.pick(Pick { title: t("Choose the destination region's PS5 keystone"), filters: all(), ..Default::default() }).first() {
                Some(file) => workspace::read_keystone(&files::text(file)),
                None => Ok(Value::Null),
            },
            "read-keystone" => workspace::read_keystone(options.text()),
            "choose-workspace" => self.pick_folder().map_or(Ok(Value::Null), |folder| workspace::open(&files::text(folder))),
            "choose-output" => Ok(self.pick_save(options.text(), None).map_or(Value::Null, |path| files::text(path).into())),
            "show" => {
                self.host.show_in_folder(&path_of(options));
                Ok(Value::Null)
            }
            // ---- Files of the workspace ----
            "info" => workspace::open(root),
            "read" => workspace::read_file(root, relative),
            "write" => workspace::write_file(root, relative, options.key("data")),
            "read-page" => workspace::read_page(options),
            "write-pages" => workspace::write_pages(options),
            "ask-assistant" => crate::assistant::ask(options),
            "wilds-inventory" => workspace::wilds_inventory(root, relative),
            "delete" => workspace::delete_file(root, relative),
            "add" => {
                let chosen = self.pick(Pick { multiple: true, filters: all(), ..Default::default() });
                if chosen.is_empty() { Ok(Value::Null) } else { workspace::add_files(root, &chosen) }
            }
            "replace" => {
                let target = workspace::target(root, relative)?;
                workspace::require_writable(&target.path)?;
                let title = t("Replace {0}").replace("{0}", &files::name_of(&target.path));
                match self.pick(Pick { title, filters: all(), ..Default::default() }).first() {
                    Some(source) => workspace::replace_file(&target, source),
                    None => Ok(Value::Null),
                }
            }
            "replace-with-file" => {
                let target = workspace::target(root, relative)?;
                workspace::require_writable(&target.path)?;
                let question = || self.host.ask(Question { kind: "question", title: project::PRODUCT.into(), detail: String::new(),
                    message: t("Do you want to replace {0}?").replace("{0}", &files::name_of(&target.path)), cancel: t("No"), accept: t("Yes") });
                if !question() {
                    return Ok(Value::Null);
                }
                workspace::replace_file(&target, &path_of(options.key("filePath")))
            }
            "download-file" => {
                let source = workspace::target(root, relative)?.path;
                let Some(chosen) = self.pick_save(&files::name_of(&source), None) else { return Ok(Value::Null) };
                let target = if workspace::read_only(&files::name_of(&chosen)) { chosen.clone() } else { self.export_target(&chosen)? };
                if target.starts_with(files::real_path(root)?) {
                    workspace::require_writable(&target)?;
                }
                std::fs::copy(source, &target)?;
                Ok(files::text(chosen).into())
            }
            "download-archive" => self.download_archive(text("archivePath")),
            // ---- Saves of the library ----
            "local-file" => self.local_inputs(options),
            "backup-local" => self.backup_local(options),
            "localfolder-state" => self.with_storage(&Value::Null, options, |library| Ok(json!({ "root": files::text(storage::local_folder(&library.root)?) }))),
            "localfolder-open" => {
                self.idle()?;
                self.with_storage(&Value::Null, options, |library| {
                    let folder = storage::local_folder(&library.root)?;
                    self.host.open_path(&folder)?;
                    Ok(files::text(folder).into())
                })
            }
            // ---- Operations ----
            "job" => self.operation(None, |cancel| self.run_job(options, cancel)),
            "encrypt-local" => self.operation(None, |cancel| {
                let setup = Setup::read(options)?;
                let folder = self.editor.folder("replacement-")?;
                let archive = folder.path.join("encrypted.zip");
                let result = self.encrypt(&setup, &path_of(options.key("workspace")), options.key("batchSaveName").as_str(), &archive, true, cancel)?;
                let images = folder.path.join("image");
                self.zip(cancel, "extract", &[&archive, &images])?;
                let (image, _) = encrypted_result(&images, result["platform"].text())?;
                let id = self.editor.hold(Held { folder, kind: Kind::Encrypted, workspace: images, name: String::new(), originals: Vec::new(), resigned: Arc::default() });
                Ok(merge(&result, json!({ "output": files::text(image), "archivePath": files::text(archive), "temporaryId": id })))
            }),
            "decrypt-selection" => self.operation(None, |cancel| self.with_storage(options.key("entryId"), options.key("storageRoot"), |library| {
                let chosen = self.chosen(options, library, true, cancel)?;
                let decrypted = self.decrypt_chosen(&Setup::read(options)?, &chosen, cancel)?;
                let result = self.keep_decrypted(decrypted, chosen.originals, archive_name(&chosen.title, "decrypt"), cancel)?;
                Ok(merge(&result, json!({ "saveCount": chosen.count })))
            })),
            "export-decrypted" => self.operation(Some(options.text()), |cancel| {
                let held = self.editor.held(options, Kind::Decrypted).ok_or_else(|| Error::new(t("This decrypted save result is no longer available.")))?;
                let Some(chosen) = self.pick_save(&held.name, Some(("ZIP archive", "zip"))) else { return Ok(Value::Null) };
                self.export_archive(&held.originals, &chosen, |output| self.zip(cancel, "pack", &[&held.workspace, output]).map(drop)).map(Value::from)
            }),
            "export-original-selection" => self.operation(None, |cancel| self.with_storage(options.key("entryId"), options.key("storageRoot"), |library| {
                let found = self.chosen(options, library, false, cancel)?;
                let names: HashSet<String> = found.originals.iter().map(|file| files::name_of(&file.path).to_lowercase()).collect();
                if names.len() != found.originals.len() {
                    bail!("These saves have duplicate original filenames. Export them separately.");
                }
                let Some(chosen) = self.pick_save(&archive_name(&found.title, "encrypt"), Some(("ZIP files", "zip"))) else { return Ok(json!({ "canceled": true })) };
                let output = self.export_archive(&found.originals, &chosen, |output| {
                    let mut paths = vec![output];
                    paths.extend(found.originals.iter().map(|file| file.path.as_path()));
                    self.zip(cancel, "original-inputs", &paths)?;
                    unchanged(&found.originals)
                })?;
                Ok(json!({ "output": output, "saveCount": found.selections.len() }))
            })),
            "prepare-resign" => self.operation(None, |cancel| self.with_storage(options.key("entryId"), options.key("storageRoot"), |library| self.prepare_resign(options, library, cancel))),
            "finish-resign" => self.operation(Some(text("temporaryId")), |cancel| self.finish_resign(options, cancel)),
            "publish-localfolder" => {
                self.transfer_guard()?;
                self.operation(None, |cancel| self.with_storage(options.key("entryId"), options.key("storageRoot"), |library| self.publish_local(options, library, cancel)))
            }
            "prepare-external-encrypt" => self.operation(None, |cancel| self.open_external(options.text(), cancel)),
            "encrypt-external" => self.operation(None, |cancel| self.with_storage(&Value::Null, options.key("localRoot"), |library| self.encrypt_external(options, library, cancel))),
            _ => unknown(&format!("save-editor:{name}")),
        }
    }

    fn transfer_guard(&self) -> Result<()> {
        if self.transferring() {
            bail!("Another transfer is still running. Wait for it to finish, or click Cancel.");
        }
        Ok(())
    }

    fn run_job(&self, options: &Value, cancel: &Cancel) -> Result {
        let setup = Setup::read(options)?;
        let inputs: Vec<PathBuf> = list(options.key("inputs")).iter().map(path_of).collect();
        let output = path_of(options.key("output"));
        let operation = options.key("operation").text();
        if operation != "decrypt" && output.as_os_str().is_empty() {
            bail!("choose where to save the encrypted result");
        }
        match operation {
            "encrypt" if !options.key("workspace").truthy() => bail!("open a decrypted workspace first"),
            "encrypt" => {
                let result = self.encrypt(&setup, &path_of(options.key("workspace")), options.key("batchSaveName").as_str(), &output, false, cancel);
                result.inspect_err(|error| self.emit_editor("error", json!({ "message": error.message })))
            }
            "decrypt" | "resign" => {
                if inputs.is_empty() {
                    bail!("choose at least one encrypted save file");
                }
                let found = platform::inspect(&self.python, &inputs, cancel)?;
                let title = options.key("titleId").text();
                let run = || {
                    if operation == "resign" {
                        workspace::require_writable(&output)?;
                        return self.resign(&setup, &found.inputs, found.platform, title, &output, cancel);
                    }
                    let originals = found.inputs.iter().map(|file| original(file)).collect::<Result<Vec<_>>>()?;
                    let decrypted = self.decrypt(&setup.plain(), &found.inputs, found.platform, title, cancel)?;
                    self.keep_decrypted(decrypted, originals, "decrypted.zip".into(), cancel)
                };
                run().inspect_err(|error| self.emit_editor("error", json!({ "message": error.message })))
            }
            _ => bail!("unsupported save operation"),
        }
    }

    /// The file of a downloaded save, and its key.
    fn local_inputs(&self, options: &Value) -> Result {
        let (source, name) = (options.key("localSource").text(), options.key("filename").text());
        let paths = if ["pc", "localfolder"].contains(&source) {
            self.with_storage(options.key("entryId"), options.key("storageRoot"), |library| Ok(self.stored_selection(library, source, &options["entryId"].string(), name)?.inputs))?
        } else {
            let (assets, id) = (path_of(options.key("assets")), options.key("entryId").number() as u32);
            let selected = layout::local_save_file(&assets, id, name)?;
            let mut paths = vec![selected.clone()];
            let listed = layout::console_manifest(&assets)?.map(|_| layout::manifest_entry(&assets, id)).transpose()?;
            let plain = if name.to_lowercase().starts_with("sdimg_") { &name[6..] } else { name };
            for key in [format!("{name}.bin"), format!("{plain}.bin")] {
                let known = listed.as_ref().is_none_or(|entry| list(&entry["files"]).iter().any(|file| file["file"] == key));
                if known && selected.with_file_name(&key).exists() {
                    paths.push(if listed.is_some() { layout::local_save_file(&assets, id, &key)? } else { selected.with_file_name(&key) });
                    break;
                }
            }
            paths
        };
        Ok(paths.iter().map(files::text).collect())
    }

    fn backup_local(&self, options: &Value) -> Result {
        let (source, name) = (options.key("localSource").text(), options.key("filename").text());
        if ["pc", "localfolder"].contains(&source) {
            return self.with_storage(options.key("entryId"), options.key("storageRoot"), |library| {
                let selection = self.stored_selection(library, source, &options["entryId"].string(), name)?;
                Ok(files::text(storage::backup(&self.backups(source), &selection)?).into())
            });
        }
        let assets = path_of(options.key("assets"));
        let id = options.key("entryId").number() as u32;
        let selected = layout::local_save_file(&assets, id, name)?;
        let folder = layout::other_data(&assets, "Backups").join(id.to_string());
        files::make_folder(&folder)?;
        let copy = folder.join(format!("{name}.backup-{}", files::now()));
        std::fs::copy(selected, &copy)?;
        Ok(files::text(copy).into())
    }

    fn download_archive(&self, path: &str) -> Result {
        let path = Path::new(path);
        let external = self.editor.held.lock().unwrap().values().any(|held| held.kind == Kind::External && held.workspace == path);
        let name = if external { archive_name(workspace::open(&files::text(path))?["titleId"].text(), "decrypt") } else { files::name_of(path) };
        let Some(chosen) = self.pick_save(&name, Some(("ZIP archive", "zip"))) else { return Ok(Value::Null) };
        self.export_archive(&[], &chosen, |output| {
            if external { self.zip(&Cancel::default(), "pack", &[path, output]).map(drop) } else { files::copy_new(path, output).map(drop) }
        }).map(Value::from)
    }

    fn prepare_resign(&self, options: &Value, library: &Library, cancel: &Cancel) -> Result {
        if self.editor.held.lock().unwrap().values().any(|held| held.kind == Kind::Resigned) {
            bail!("Finish or cancel the prepared resigned save before resigning another save.");
        }
        let setup = Setup { current: false, ..Setup::read(options)? };
        if !storage::account_name(&setup.account) {
            bail!("Choose a valid 16-digit target Account ID.");
        }
        let chosen = self.chosen(options, library, true, cancel)?;
        let folder = self.editor.folder("resigned-")?;
        let saves = if chosen.separate {
            let decrypted = self.decrypt_chosen(&setup, &chosen, cancel)?;
            let planned = self.local_plan(&setup, &decrypted.workspace, options.key("filename").text(), cancel)?;
            self.encrypt_planned(&setup, &planned, &folder.path, cancel)?
        } else {
            chosen.selections.iter().enumerate().map(|(index, (selection, inspection, name))| {
                let archive = folder.path.join(format!("resigned-{index}.zip"));
                self.resign(&setup, &selection.inputs, inspection.platform, &selection.title, &archive, cancel)?;
                let title = if setup.target.is_empty() { &selection.title } else { &setup.target };
                self.result_file(&archive, &folder.path.join(format!("images-{index}")), chosen.platform, title, &setup.account, name, cancel)
            }).collect::<Result<Vec<_>>>()?
        };
        unchanged(&chosen.originals)?;
        cancel.check()?;
        let (count, name) = (saves.len(), archive_name(&saves[0].title, "encrypt"));
        let id = self.editor.hold(Held { folder: folder.clone(), kind: Kind::Resigned, workspace: folder.path.clone(), name: name.clone(), originals: chosen.originals,
            resigned: Arc::new(Resigned { account: setup.account.clone(), saves }) });
        Ok(json!({ "temporaryId": id, "accountId": setup.account, "saveCount": count, "platform": chosen.platform, "defaultName": name }))
    }

    fn finish_resign(&self, options: &Value, cancel: &Cancel) -> Result {
        let held = self.editor.held(options.key("temporaryId"), Kind::Resigned).ok_or_else(|| Error::new("The resigned save is no longer available. Run Resign again."))?;
        let done = json!({ "action": options.key("action"), "accountId": held.resigned.account, "saveCount": held.resigned.saves.len() });
        let result = match options.key("action").text() {
            "export" => {
                let Some(chosen) = self.pick_save(&held.name, Some(("ZIP files", "zip"))) else { return Ok(json!({ "action": "export", "canceled": true })) };
                json!({ "output": self.export_archive(&held.originals, &chosen, |output| self.resigned_archive(&held.resigned.saves, output, cancel))? })
            }
            "move" => {
                if !options.key("storageRoot").truthy() {
                    bail!("Choose Save storage before moving the resigned save.");
                }
                let replace = *options.key("replace") == Value::Bool(true);
                json!({ "paths": self.with_storage(&Value::Null, options.key("storageRoot"), |library| self.import(library, &held.resigned.saves, replace, cancel))? })
            }
            _ => bail!("Choose Export or Move for the resigned save."),
        };
        self.editor.held.lock().unwrap().remove(&held.folder.id);
        Ok(merge(&done, result))
    }

    fn publish_local(&self, options: &Value, library: &Library, cancel: &Cancel) -> Result {
        let setup = Setup::read(options)?;
        let resign = match options.key("operation").text() { "resign" => true, "encrypt" => false, _ => bail!("Choose Encrypt or Resign for the LocalFolder save.") };
        let name = options.key("filename").text();
        let selection = self.stored_selection(library, "localfolder", &options.key("entryId").string(), name)?;
        let decrypted = if resign {
            let found = platform::inspect(&self.python, &selection.inputs, cancel)?;
            Some(self.decrypt(&setup.plain(), &found.inputs, found.platform, "", cancel)?)
        } else {
            None
        };
        let workspace = decrypted.as_ref().map_or_else(|| path_of(options.key("workspace")), |decrypted| decrypted.workspace.clone());
        if workspace.as_os_str().is_empty() {
            bail!("Decrypt the LocalFolder save before encrypting it.");
        }
        let _in_use = self.editor.using(&files::text(&workspace));
        let folder = self.editor.folder("localfolder-result-")?;
        let saves = self.encrypt_planned(&setup, &self.local_plan(&setup, &workspace, name, cancel)?, &folder.path, cancel)?;
        Ok(json!({ "saveCount": saves.len(), "paths": self.import(library, &saves, false, cancel)? }))
    }

    /// Copies a decrypted save chosen on the PC, to encrypt the copy.
    fn open_external(&self, chosen: &str, cancel: &Cancel) -> Result {
        let source = files::resolve(chosen);
        let zip = files::is_file(&source) && files::extension(&files::name_of(&source)) == ".zip";
        if !Path::new(chosen).is_absolute() || !zip && !files::is_folder(&source) {
            bail!("Choose a decrypted save folder or ZIP.");
        }
        let folder = self.editor.folder("external-")?;
        let name = files::name_of(&source);
        let name = if zip { &name[..name.len() - 4] } else { &name };
        let input = folder.path.join("input").join(if name.is_empty() { "save" } else { name });
        if zip {
            let paths = [files::text(&source), files::text(&input)];
            self.python.zip(&["extract", &paths[0], &paths[1], "--portable"], cancel)?;
        } else {
            let real = files::real_path(&source)?;
            if folder.path.starts_with(&real) {
                bail!("The selected folder contains the temporary workspace. Choose the individual save folder.");
            }
            workspace::scan(&real, cancel)?.checked()?;
            crate::extras::copy_folder(&real, &input)?;
        }
        let (workspace, _, _) = workspace::inspect_external(&input, cancel)?;
        let info = workspace::info(&workspace::scan(&workspace, cancel)?, cancel)?;
        let id = self.editor.hold(Held { folder, kind: Kind::External, workspace: workspace.clone(), name: String::new(), originals: Vec::new(), resigned: Arc::default() });
        Ok(json!({ "temporaryId": id, "workspace": files::text(workspace), "info": info }))
    }

    fn encrypt_external(&self, options: &Value, library: &Library, cancel: &Cancel) -> Result {
        let held = self.editor.held(options.key("temporaryId"), Kind::External).ok_or_else(|| Error::new("Open a decrypted save with Encrypt Your Save first."))?;
        let setup = Setup::read(options)?;
        let (workspace, saves, _) = workspace::inspect_external(&held.workspace, cancel)?;
        let replace = *options.key("replace") == Value::Bool(true);
        let outputs = |image: &dyn Fn(&str, &str) -> PathBuf| -> Vec<Import> {
            saves.iter().map(|save| {
                let title = if setup.target.is_empty() { save.title.clone() } else { setup.target.clone() };
                Import { source: image(&title, &save.name), title, account: setup.account_of(&save.account), name: save.name.clone(), key: None }
            }).collect()
        };
        // A save already there is better known before the long part.
        if !replace {
            storage::plan_import(&library.saves, &outputs(&|_, _| PathBuf::new()), false)?;
        }
        let folder = self.editor.folder("external-result-")?;
        let (archive, images) = (folder.path.join("result.zip"), folder.path.join("images"));
        let name = if saves.len() == 1 { Some(saves[0].name.as_str()) } else { None };
        self.encrypt(&setup, &workspace, name, &archive, false, cancel)?;
        self.zip(cancel, "extract", &[&archive, &images])?;
        let made = if name.is_some() {
            let image = encrypted_result(&images, "ps5")?.0;
            outputs(&|_, _| image.clone())
        } else {
            outputs(&|title, name| images.join(title).join(name))
        };
        let paths = self.import(library, &made, replace, cancel)?;
        Ok(json!({ "saveCount": paths.len(), "paths": paths }))
    }
}

struct Group { title: String, account: String, saves: Vec<(Save, u64)>, bytes: u64, images: u64 }

/// The name chives.json gives to the encrypted file.
fn encrypted_name(root: &Path) -> Result<Option<String>> {
    match workspace::read_chives(&root.join("chives.json")) {
        Ok(metadata) => Ok(metadata.key("encrypted_name").as_str().filter(|name| !name.is_empty()).map(String::from)),
        Err(error) if error.code == "ENOENT" => Ok(None),
        Err(error) => Err(error),
    }
}
