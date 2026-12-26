//! A decrypted save opened for editing: its files, its metadata (param.sfo,
//! chives.json), and every change made to it.
use crate::cancel::Cancel;
use crate::error::{Error, Result};
use crate::files;
use crate::js::{list, locale_cmp, Js};
use crate::platform::title_platform;
use crate::bail;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const PAGE: u64 = 1024 * 1024;
const INLINE: u64 = 8 * PAGE;
/// Parts of the original image kept to rebuild it.
pub const ORIGINALS: [&str; 4] = ["PS5IMAGE", "PS5PARAM", "PS5KEY", "PS5PARAM_SIZE"];
const GIB: u64 = 1024 * 1024 * 1024;

// ---- Scan ----

#[derive(Debug, Clone)]
pub struct Scan {
    pub root: PathBuf,
    pub files: Vec<(PathBuf, u64)>,
    /// The first link or special file: read, but never encrypted.
    problem: Option<Error>,
}

fn one_link(stat: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    return std::os::unix::fs::MetadataExt::nlink(stat) == 1;
    #[cfg(not(unix))]
    { let _ = stat; true }
}

pub fn scan(root: &Path, cancel: &Cancel) -> Result<Scan> {
    if root.as_os_str().is_empty() {
        bail!("select a decrypted save workspace");
    }
    let mut scan = Scan { root: files::resolve(root), files: Vec::new(), problem: None };
    if !files::is_folder(&scan.root) {
        bail!("workspace links or special files are not supported: {}", scan.root.display());
    }
    let mut pending = vec![scan.root.clone()];
    while let Some(folder) = pending.pop() {
        cancel.check()?;
        for entry in files::entries(&folder)? {
            let stat = std::fs::symlink_metadata(&entry.path)?;
            if entry.link || !entry.file && !entry.folder || entry.file && !one_link(&stat) {
                scan.problem.get_or_insert(Error::new(format!("workspace links or special files are not supported: {}", entry.path.display())));
                if !entry.file {
                    continue;
                }
            }
            if entry.folder { pending.push(entry.path) } else { scan.files.push((entry.path, stat.len())) }
        }
    }
    Ok(scan)
}

fn is_named(path: &Path, name: &str) -> bool {
    files::name_of(path).to_lowercase() == name
}

fn parent(path: &Path) -> &Path {
    path.parent().unwrap_or(Path::new(""))
}

impl Scan {
    pub fn checked(self) -> Result<Self> {
        match self.problem { Some(error) => Err(error), None => Ok(self) }
    }

    /// The same scan, for one folder of it.
    fn below(&self, folder: &Path) -> Scan {
        Scan { root: folder.to_path_buf(), problem: self.problem.clone(),
            files: self.files.iter().filter(|(path, _)| path.starts_with(folder)).cloned().collect() }
    }

    fn sfos(&self) -> impl Iterator<Item = &PathBuf> {
        self.files.iter().map(|(path, _)| path).filter(|path| is_named(path, "param.sfo"))
    }

    /// The folders that hold a save: sce_sys/param.sfo below them.
    fn saves(&self) -> Vec<(PathBuf, &PathBuf)> {
        let mut found: Vec<_> = self.sfos().filter(|sfo| is_named(parent(sfo), "sce_sys")).map(|sfo| (parent(parent(sfo)).to_path_buf(), sfo)).collect();
        found.sort();
        found
    }

    /// The folders with exactly sce_sys/param.sfo (the case matters on PS5).
    pub fn exact_saves(&self) -> Vec<PathBuf> {
        self.sfos().filter(|sfo| sfo.ends_with("sce_sys/param.sfo")).map(|sfo| parent(parent(sfo)).to_path_buf()).collect()
    }

    fn relative(&self, path: &Path) -> String {
        path.strip_prefix(&self.root).unwrap_or(path).components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/")
    }
}

pub fn overlap(folders: &[PathBuf]) -> bool {
    folders.iter().enumerate().any(|(index, a)| folders.iter().enumerate().any(|(other, b)| index != other && a.starts_with(b)))
}

// ---- Metadata ----

fn metadata_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let stat = std::fs::symlink_metadata(path)?;
    if !stat.is_file() || files::is_link(&stat) || !one_link(&stat) || stat.len() > limit {
        bail!("invalid save metadata: {}", path.display());
    }
    files::read(path)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sfo { pub account: String, pub title: String, pub directory: String }

struct Field { name: Vec<u8>, start: usize, length: usize, capacity: usize, format: u16 }

fn u16_at(data: &[u8], at: usize) -> usize {
    usize::from(u16::from_le_bytes([data[at], data[at + 1]]))
}

fn u32_at(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes(data[at..at + 4].try_into().unwrap()) as usize
}

/// The fields of a param.sfo, None when it is damaged.
fn sfo_fields(data: &[u8]) -> Option<Vec<Field>> {
    if data.len() < 20 || data.len() > 0x8000 || &data[..4] != b"\0PSF" || u32_at(data, 4) != 0x101 {
        return None;
    }
    let (keys, values, count) = (u32_at(data, 8), u32_at(data, 12), u32_at(data, 16));
    if count == 0 || count > (data.len() - 20) / 16 || keys < 20 + count * 16 || keys >= values || values > data.len() {
        return None;
    }
    let mut fields: Vec<Field> = Vec::new();
    for index in 0..count {
        let entry = 20 + index * 16;
        let key = keys + u16_at(data, entry);
        let (length, capacity, offset) = (u32_at(data, entry + 4), u32_at(data, entry + 8), u32_at(data, entry + 12));
        let start = values.checked_add(offset)?;
        if key >= values || length > capacity || start > data.len() || capacity > data.len() - start {
            return None;
        }
        let end = key + data[key..values].iter().position(|byte| *byte == 0)?;
        let name = data[key..end].to_vec();
        if name.is_empty() || fields.iter().any(|field| field.name == name || capacity > 0 && field.capacity > 0
            && start < field.start + field.capacity && field.start < start + capacity) {
            return None;
        }
        fields.push(Field { name, start, length, capacity, format: u16_at(data, entry + 2) as u16 });
    }
    Some(fields)
}

fn title_of(data: &[u8], fields: &[Field]) -> Option<String> {
    let Some(field) = fields.iter().find(|field| field.name == b"TITLE_ID") else { return Some(String::new()) };
    let value = &data[field.start..field.start + field.length];
    let valid = field.format == 0x0204 && (value.len() == 9 || value.len() == 10 && value[9] == 0);
    let title = String::from_utf8(value.get(..9)?.to_vec()).ok()?;
    (valid && files::title_folder(&title) && title == title.to_uppercase()).then_some(title)
}

fn parse_sfo(data: &[u8]) -> Result<Sfo> {
    let fields = sfo_fields(data).ok_or_else(|| Error::new("invalid param.sfo"))?;
    let account = fields.iter().find(|field| field.name == b"ACCOUNT_ID" && field.length == 8)
        .ok_or_else(|| Error::new("param.sfo has no valid ACCOUNT_ID"))?;
    let account = u64::from_le_bytes(data[account.start..account.start + 8].try_into().unwrap());
    let directory = fields.iter().find(|field| field.name == b"SAVEDATA_DIRECTORY" && field.format == 0x0204)
        .map(|field| String::from_utf8_lossy(&data[field.start..field.start + field.length]).trim_end_matches('\0').to_string());
    Ok(Sfo { directory: directory.unwrap_or_default(), account: format!("{account:016x}"), title: title_of(data, &fields).ok_or_else(|| Error::new("invalid param.sfo"))? })
}

pub fn read_sfo(path: &Path) -> Result<Sfo> {
    parse_sfo(&metadata_file(path, 0x8000)?)
}

/// The first readable param.sfo, the one of the root before the others.
pub fn first_sfo(scan: &Scan) -> Result<Sfo> {
    let main = scan.root.join("sce_sys").join("param.sfo");
    let mut candidates: Vec<&PathBuf> = scan.sfos().collect();
    candidates.sort_by_key(|path| **path != main);
    for path in candidates {
        match read_sfo(path) {
            Ok(sfo) => return Ok(sfo),
            Err(error) if error.code.is_empty() || error.code == "ENOENT" => {}
            Err(error) => return Err(error),
        }
    }
    Ok(Sfo::default())
}

fn leaf(name: &str) -> bool {
    !name.is_empty() && name.len() < 256 && name != "." && name != ".." && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| "\\/<>:\"|?*".contains(c) || (c as u32) < 0x20)
}

fn ps5_geometry(metadata: &Value) -> bool {
    metadata.key("schema_version") == 1 && metadata.key("platform") == "PS5"
}

/// The same field twice in chives.json could hide one from a reader.
struct Strict;

impl<'de> serde::de::DeserializeSeed<'de> for Strict {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> std::result::Result<(), D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> serde::de::Visitor<'de> for Strict {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("JSON") }
    fn visit_bool<E>(self, _: bool) -> std::result::Result<(), E> { Ok(()) }
    fn visit_i64<E>(self, _: i64) -> std::result::Result<(), E> { Ok(()) }
    fn visit_u64<E>(self, _: u64) -> std::result::Result<(), E> { Ok(()) }
    fn visit_f64<E>(self, _: f64) -> std::result::Result<(), E> { Ok(()) }
    fn visit_str<E>(self, _: &str) -> std::result::Result<(), E> { Ok(()) }
    fn visit_unit<E>(self) -> std::result::Result<(), E> { Ok(()) }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut list: A) -> std::result::Result<(), A::Error> {
        while list.next_element_seed(Strict)?.is_some() {}
        Ok(())
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> std::result::Result<(), A::Error> {
        let mut names = HashSet::new();
        while let Some(name) = map.next_key::<String>()? {
            if !names.insert(name) {
                return Err(serde::de::Error::custom("duplicate chives.json field"));
            }
            map.next_value_seed(Strict)?;
        }
        Ok(())
    }
}

fn parse_chives(data: &[u8]) -> Result {
    use serde::de::DeserializeSeed;
    Strict.deserialize(&mut serde_json::Deserializer::from_slice(data))?;
    let metadata: Value = serde_json::from_slice(data)?;
    if !metadata.is_object() {
        bail!("chives.json must contain a metadata object");
    }
    if ps5_geometry(&metadata) {
        check_chives(&metadata)?;
    }
    Ok(metadata)
}

fn check_chives(metadata: &Value) -> Result<()> {
    let within = |value: &Value, low: u64, high: u64| value.as_u64().is_some_and(|value| (low..=high).contains(&value));
    let optional = |value: &Value, high: u64| value.is_null() || within(value, 0, high);
    let pfs = metadata.key("pfs");
    let (block, count) = (pfs.key("block_size_bytes").as_u64().unwrap_or(0), pfs.key("block_count").as_u64().unwrap_or(0));
    if pfs.key("version") != 2 || ![32768, 65536].contains(&block) || count < 2 || count > 64 * GIB / block
        || !within(metadata.key("original_image_size_bytes"), 0x40, 64 * GIB)
        || !optional(pfs.key("mode_raw"), 0xffff) || !optional(pfs.key("backup_header_count"), 0xffff_ffff)
        || !optional(pfs.key("fs_ext"), count - 1) || pfs.key("fs_ext").truthy() && block != 65536 {
        bail!("invalid PS5 chives.json geometry");
    }
    let owners = metadata.key("ownership");
    let mut seen = HashSet::new();
    let valid = |entry: &Value| {
        let path = entry.key("path").text();
        path.len() < 255 && path.split('/').all(leaf) && within(entry.key("uid"), 0, 0xffff_ffff)
            && within(entry.key("gid"), 0, 0xffff_ffff) && within(entry.key("mode"), 0, 0o7777)
    };
    if !owners.is_null() && (!owners.is_array() || list(owners).len() > 256
        || !list(owners).iter().all(|entry| valid(entry) && seen.insert(entry["path"].string()))) {
        bail!("invalid chives.json ownership");
    }
    if !matches!(metadata.key("encrypted_name"), Value::Null | Value::String(_)) {
        bail!("invalid encrypted save filename");
    }
    Ok(())
}

pub fn read_chives(path: &Path) -> Result {
    let data = metadata_file(path, 262_144)?;
    // GarlicSaves can end an ownership path with a slash ("sce_sys/"), which it
    // then refuses itself: the file is corrected.
    static SLASH: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let slash = SLASH.get_or_init(|| regex::Regex::new(r#"("path"\s*:\s*"(?:[^"\\]|\\.)*?[^"\\/])/+""#).unwrap());
    let text = String::from_utf8_lossy(&data);
    if let std::borrow::Cow::Owned(fixed) = slash.replace_all(&text, "$1\"") {
        files::write_atomic(path, fixed.as_bytes())?;
        return parse_chives(fixed.as_bytes());
    }
    parse_chives(&data)
}

#[derive(Debug, Clone)]
pub struct Save { pub root: PathBuf, pub label: String, pub title: String, pub account: String, pub name: String, pub platform: &'static str }

/// The PS5 saves of a workspace, each checked before an encryption.
pub fn plan(scan: &Scan, single: bool, cancel: &Cancel) -> Result<Vec<Save>> {
    let scan = &scan.clone().checked()?;
    let saves = scan.saves();
    if saves.is_empty() && single {
        bail!("The decrypted save needs sce_sys/param.sfo, sce_sys/keystone and chives.json.");
    }
    if !single && (saves.len() < 2 || saves.iter().any(|(root, _)| *root == scan.root)) {
        return Ok(Vec::new());
    }
    if overlap(&saves.iter().map(|(root, _)| root.clone()).collect::<Vec<_>>()) {
        bail!("batch save folders overlap; keep each save in its own folder");
    }
    for (path, _) in &scan.files {
        let name = files::name_of(path).to_lowercase();
        if (name == "chives.json" || ORIGINALS.iter().any(|original| original.to_lowercase() == name))
            && !saves.iter().any(|(root, _)| parent(path) == root) {
            bail!("batch saves require separate metadata in each save folder: {}", path.display());
        }
        if !saves.iter().any(|(root, _)| path.starts_with(root)) {
            bail!("move this file into its save folder before batch encryption: {}", scan.relative(path));
        }
        if saves.len() > 1 && name == "param.sfo" && !saves.iter().any(|(_, sfo)| *sfo == path) {
            bail!("batch save folder contains multiple param.sfo files: {}", path.display());
        }
    }
    let mut planned: Vec<Save> = Vec::new();
    for (root, sfo) in &saves {
        cancel.check()?;
        let label = match scan.relative(root) { label if label.is_empty() => files::name_of(&scan.root), label => label };
        let save = plan_one(root, sfo, &label, single || saves.len() > 1).and_then(|save| {
            if planned.iter().any(|other| other.title == save.title && other.name.to_lowercase() == save.name.to_lowercase()) {
                bail!("duplicate encrypted save filename");
            }
            Ok(save)
        }).map_err(|error| Error::new(format!("cannot prepare {} {label}: {error}", if saves.len() > 1 { "batch save" } else { "save" })))?;
        planned.push(save);
    }
    Ok(planned)
}

fn plan_one(root: &Path, sfo: &Path, label: &str, geometry: bool) -> Result<Save> {
    static RESERVED: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    if !sfo.ends_with("sce_sys/param.sfo") {
        bail!("use sce_sys/param.sfo with its original filename");
    }
    let metadata = read_chives(&root.join("chives.json"))?;
    if geometry && !ps5_geometry(&metadata) {
        bail!("invalid PS5 chives.json geometry");
    }
    if metadata.key("platform").truthy() && metadata["platform"] != "PS5" {
        bail!("expected PS5 save metadata");
    }
    let sfo = read_sfo(sfo)?;
    let title = if metadata.key("title_id").truthy() { metadata["title_id"].string() } else { sfo.title.clone() };
    let name = if metadata.key("encrypted_name").truthy() { metadata["encrypted_name"].string() } else { files::name_of(root) };
    if title_platform(&title) != Some("ps5") {
        bail!("missing or invalid PPSA title ID");
    }
    if title != sfo.title {
        bail!("chives.json title ID does not match param.sfo");
    }
    let reserved = RESERVED.get_or_init(|| regex::Regex::new(r"(?i)^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)").unwrap());
    if !leaf(&name) || reserved.is_match(&name) {
        bail!("invalid encrypted save filename");
    }
    Ok(Save { root: root.to_path_buf(), label: label.into(), title, account: sfo.account, name, platform: "ps5" })
}

pub struct Metadata { pub saves: Vec<Save>, pub title: String, pub problem: String }

/// The title and, in a workspace of several saves, each of them.
pub fn metadata(scan: &Scan, batch: bool, cancel: &Cancel) -> Result<Metadata> {
    let mut result = Metadata { saves: Vec::new(), title: String::new(), problem: String::new() };
    let mut chives: Vec<&PathBuf> = scan.files.iter().map(|file| &file.0).filter(|path| read_only(&files::name_of(path))).collect();
    chives.sort_by(|a, b| locale_cmp(&files::text(a), &files::text(b)));
    for path in chives {
        cancel.check()?;
        match read_chives(path) {
            Ok(metadata) if result.title.is_empty() => result.title = metadata.key("title_id").text().into(),
            Err(error) if result.problem.is_empty() => result.problem = format!("Invalid metadata in {}: {error}", scan.relative(path)),
            _ => {}
        }
    }
    if result.problem.is_empty() && scan.sfos().count() > 1 {
        match several(scan, batch, cancel) {
            Ok(saves) => result.saves = saves,
            Err(error) => { cancel.check()?; result.problem = error.message }
        }
    }
    if result.title.is_empty() {
        result.title = result.saves.first().map(|save| save.title.clone()).unwrap_or_default();
    }
    Ok(result)
}

fn several(scan: &Scan, batch: bool, cancel: &Cancel) -> Result<Vec<Save>> {
    let mut saves = Vec::new();
    for root in scan.exact_saves() {
        let sfo = read_sfo(&root.join("sce_sys").join("param.sfo"))?;
        saves.push(Save { label: scan.relative(&root), name: files::name_of(&root), title: sfo.title, account: sfo.account, root, platform: "ps4" });
    }
    let ps4 = saves.iter().filter(|save| title_platform(&save.title) == Some("ps4")).count();
    let ps5 = saves.iter().filter(|save| title_platform(&save.title) == Some("ps5")).count();
    if ps4 > 0 && ps5 > 0 {
        bail!("This workspace mixes PS4 and PS5 saves. Process each platform separately.");
    }
    if ps4 == 0 {
        return if batch { plan(scan, false, cancel) } else { Ok(Vec::new()) };
    }
    if ps4 != scan.sfos().count() {
        bail!("Each PS4 save needs its own sce_sys/param.sfo with a CUSA Game ID.");
    }
    if overlap(&saves.iter().map(|save| save.root.clone()).collect::<Vec<_>>()) {
        bail!("PS4 save folders overlap. Keep each save in its own folder.");
    }
    Ok(saves)
}

/// chives.json describes the image: the app never edits it.
pub fn read_only(name: &str) -> bool {
    name.rsplit(['/', '\\']).next().unwrap_or(name).trim_end_matches(['.', ' ']).eq_ignore_ascii_case("chives.json")
}

pub fn require_writable(path: &Path) -> Result<()> {
    if read_only(&files::name_of(path)) {
        bail!("chives.json is read-only.");
    }
    Ok(())
}

fn protected(relative: &str) -> bool {
    let mut parts = relative.split('/');
    ORIGINALS.contains(&relative.rsplit('/').next().unwrap_or("")) || parts.any(|part| part == "sce_sys")
}

/// What the interface shows of a workspace.
pub fn info(scan: &Scan, cancel: &Cancel) -> Result {
    let mut listed: Vec<(String, u64)> = scan.files.iter().map(|(path, size)| (scan.relative(path), *size)).collect();
    listed.sort_by(|a, b| locale_cmp(&a.0, &b.0));
    let sfo = first_sfo(scan)?;
    let metadata = metadata(scan, true, cancel)?;
    let title = if metadata.title.is_empty() { sfo.title } else { metadata.title };
    let name = crate::titles::title_name;
    Ok(json!({
        "root": files::text(&scan.root),
        "files": listed.iter().map(|(path, size)| json!({ "path": path, "size": size,
            "protected": read_only(path) || protected(path), "readOnly": read_only(path) })).collect::<Vec<_>>(),
        "accountId": sfo.account,
        "titleId": title,
        "platform": title_platform(&title),
        "gameName": name(&title),
        "saves": metadata.saves.iter().map(|save| json!({ "root": files::text(&save.root), "label": save.label, "titleId": save.title,
            "accountId": save.account, "encryptedName": save.name, "platform": save.platform, "gameName": name(&save.title) })).collect::<Vec<_>>(),
        "batchError": metadata.problem,
        "totalBytes": listed.iter().map(|file| file.1).sum::<u64>(),
    }))
}

pub fn open(root: &str) -> Result {
    let cancel = Cancel::default();
    info(&scan(Path::new(root), &cancel)?, &cancel)
}

// ---- Files of the workspace ----

pub struct Target { root: PathBuf, pub path: PathBuf, size: u64, version: String }

fn version(path: &Path) -> Result<(u64, String)> {
    let stat = std::fs::symlink_metadata(path)?;
    if !stat.is_file() || files::is_link(&stat) || !one_link(&stat) {
        bail!("choose a regular, unlinked file in the save workspace");
    }
    #[cfg(unix)]
    let identity = { use std::os::unix::fs::MetadataExt; format!("{}:{}:", stat.dev(), stat.ino()) };
    #[cfg(not(unix))]
    let identity = "";
    Ok((stat.len(), format!("{identity}{}:{}", stat.len(), files::modified(&stat))))
}

fn changed() -> Error {
    Error::new("The file changed on disk. Reopen it before editing.")
}

/// A file named by the interface, checked to be inside the workspace.
pub fn target(root: &str, relative: &str) -> Result<Target> {
    if root.is_empty() || relative.is_empty() || relative.contains('\0') {
        bail!("select a file in the save workspace");
    }
    let parts: Vec<&str> = relative.split(['/', '\\']).collect();
    if parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || part.contains(':')) {
        bail!("the selected path is outside the save workspace");
    }
    let root = files::real_path(root)?;
    let mut path = root.clone();
    for part in &parts {
        path.push(part);
        if files::stat(&path).is_some_and(|stat| files::is_link(&stat)) {
            bail!("linked folders cannot be replaced in the save workspace");
        }
    }
    let (size, version) = version(&path)?;
    if !files::real_path(&path)?.starts_with(&root) {
        bail!("the selected path is outside the save workspace");
    }
    Ok(Target { root, path, size, version })
}

impl Target {
    fn unchanged(&self) -> Result<()> {
        if version(&self.path)?.1 == self.version { Ok(()) } else { Err(changed()) }
    }

    fn temporary(&self, kind: &str) -> PathBuf {
        self.path.with_file_name(format!(".garlic-{kind}-{}.tmp", files::uuid()))
    }

    /// Writes next to the file, then puts the result in its place.
    fn write(&self, write: impl FnOnce(&mut std::fs::File) -> Result<()>) -> Result<()> {
        require_writable(&self.path)?;
        let temporary = self.temporary("edit");
        let result = (|| {
            let mut file = std::fs::File::options().write(true).create_new(true).open(&temporary)?;
            write(&mut file)?;
            file.sync_all()?;
            if let Ok(stat) = std::fs::metadata(&self.path) {
                let _ = file.set_permissions(stat.permissions());
            }
            drop(file);
            self.unchanged()?;
            files::rename_patiently(&temporary, &self.path)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        result
    }
}

pub fn read_file(root: &str, relative: &str) -> Result {
    let target = target(root, relative)?;
    let path = relative.replace('\\', "/");
    if target.size > INLINE {
        return Ok(json!({ "path": path, "size": target.size, "paged": true }));
    }
    let data = files::read(&target.path)?;
    target.unchanged()?;
    Ok(json!({ "path": path, "size": data.len(), "data": BASE64.encode(data) }))
}

pub fn write_file(root: &str, relative: &str, data: &Value) -> Result {
    let data = data.as_str().and_then(|data| BASE64.decode(data).ok()).ok_or_else(|| Error::new("the edited file is not valid base64 data"))?;
    target(root, relative)?.write(|file| Ok(file.write_all(&data)?))?;
    open(root)
}

pub fn read_page(options: &Value) -> Result {
    let (Some(offset), Some(length)) = (options.key("offset").as_u64(), options.key("length").as_u64().filter(|length| *length <= PAGE)) else {
        bail!("invalid editor page range");
    };
    let target = target(options.key("root").text(), options.key("path").text())?;
    if options.key("version").is_string() && options["version"] != target.version {
        return Err(changed());
    }
    if offset > target.size {
        bail!("editor offset is past the end of the file");
    }
    let mut file = std::fs::File::open(&target.path)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut data = Vec::new();
    file.take(length).read_to_end(&mut data)?;
    target.unchanged()?;
    Ok(json!({ "data": BASE64.encode(data), "size": target.size, "version": target.version }))
}

fn copy_range(source: &mut std::fs::File, output: &mut std::fs::File, from: u64, to: u64) -> Result<()> {
    source.seek(SeekFrom::Start(from))?;
    if std::io::copy(&mut source.take(to - from), output)? != to - from { Err(changed()) } else { Ok(()) }
}

/// Changes to a large file: [{ offset, length, data }] in order.
pub fn write_pages(options: &Value) -> Result {
    let (root, target) = (options.key("root").text(), target(options.key("root").text(), options.key("path").text())?);
    if options.key("version") != &target.version {
        return Err(changed());
    }
    let edits = options.key("edits").as_array().ok_or_else(|| Error::new("invalid editor changes"))?;
    let (mut position, mut parts) = (0, Vec::new());
    for edit in edits {
        let (offset, length) = (edit.key("offset").as_u64(), edit.key("length").as_u64());
        let (Some(offset), Some(length)) = (offset, length) else { bail!("editor changes overlap or fall outside the file") };
        if offset < position || offset > target.size || length > target.size - offset {
            bail!("editor changes overlap or fall outside the file");
        }
        let data = edit.key("data").as_str().and_then(|data| BASE64.decode(data).ok()).filter(|data| data.len() as u64 <= PAGE)
            .ok_or_else(|| Error::new("the edited page is not valid base64 data"))?;
        position = offset + length;
        parts.push((offset, position, data));
    }
    if !parts.is_empty() {
        target.write(|output| {
            let mut source = std::fs::File::open(&target.path)?;
            let mut position = 0;
            for (start, end, data) in &parts {
                copy_range(&mut source, output, position, *start)?;
                output.write_all(data)?;
                position = *end;
            }
            copy_range(&mut source, output, position, target.size)
        })?;
    }
    let version = version(&target.path)?.1;
    let info = open(root).map_err(|error| Error::new(format!("The file was saved, but the workspace could not refresh. Reopen the workspace. {error}")))?;
    Ok(crate::js::merge(&info, json!({ "editorVersion": version })))
}

pub fn delete_file(root: &str, relative: &str) -> Result {
    let target = target(root, relative)?;
    require_writable(&target.path)?;
    if protected(&relative.replace('\\', "/")) {
        bail!("metadata required to rebuild the save cannot be deleted");
    }
    std::fs::remove_file(&target.path)?;
    open(root)
}

/// Puts a file of the PC in place of a file of the workspace.
pub fn replace_file(target: &Target, source: &Path) -> Result {
    require_writable(&target.path)?;
    if !files::is_file(source) {
        bail!("choose a regular replacement file");
    }
    if files::real_path(source)? == files::real_path(&target.path)? {
        bail!("choose a different file to replace the selected workspace file");
    }
    target.write(|output| {
        std::io::copy(&mut std::fs::File::open(source)?, output)?;
        Ok(())
    })?;
    open(&files::text(&target.root))
}

/// Copies files into the workspace, all or none.
pub fn add_files(root: &str, chosen: &[PathBuf]) -> Result {
    let folder = files::resolve(root);
    // Names that Windows or the PS5 would see as the same one.
    let key = |name: &str| name.trim_end_matches(['.', ' ']).to_lowercase();
    let existing: HashSet<String> = files::entries(&folder)?.iter().map(|entry| key(&entry.name)).collect();
    let mut selected = HashSet::new();
    for file in chosen {
        let name = files::name_of(file);
        require_writable(file)?;
        if !selected.insert(key(&name)) {
            return Err(Error::coded("EEXIST", format!("More than one selected file is named \"{name}\".")));
        }
        if existing.contains(&key(&name)) {
            return Err(Error::coded("EEXIST", format!("A workspace item named \"{name}\" already exists.")));
        }
    }
    let targets: Vec<PathBuf> = chosen.iter().map(|file| folder.join(files::name_of(file))).collect();
    let mut added = 0;
    let result = chosen.iter().zip(&targets).try_for_each(|(source, target)| {
        if !source.is_file() {
            bail!("Choose a regular save file: {}", source.display());
        }
        files::copy_new(source, target)?;
        added += 1;
        Ok(())
    }).and_then(|()| open(root));
    if result.is_err() {
        for target in &targets[..added] {
            let _ = std::fs::remove_file(target);
        }
    }
    result
}

// ---- Decrypted saves chosen on the PC ----

/// Checks a decrypted PS5 save or a folder of them.
pub fn inspect_external(folder: &Path, cancel: &Cancel) -> Result<(PathBuf, Vec<Save>, Scan)> {
    let mut scan = scan(folder, cancel)?.checked()?;
    let mut roots: HashSet<PathBuf> = HashSet::new();
    for (path, _) in &scan.files {
        if is_named(path, "chives.json") {
            roots.insert(parent(path).to_path_buf());
        } else if is_named(path, "keystone") && is_named(parent(path), "sce_sys") {
            roots.insert(parent(parent(path)).to_path_buf());
        }
    }
    // A save that holds a copy of param.sfo in its own files.
    if roots.len() == 1 {
        let root = roots.iter().next().unwrap().clone();
        let found = scan.saves();
        if found.iter().any(|save| save.0 == root) && found.iter().all(|save| save.0.starts_with(&root)) {
            scan = scan.below(&root);
            let main = root.join("sce_sys");
            scan.files.retain(|(path, _)| !is_named(path, "param.sfo") || parent(path).parent() == Some(&root) || parent(path) == main);
        }
    }
    roots.extend(scan.saves().into_iter().map(|save| save.0));
    for root in &roots {
        let missing: Vec<&str> = ["sce_sys/param.sfo", "sce_sys/keystone", "chives.json"].into_iter()
            .filter(|name| !scan.files.iter().any(|(path, size)| *path == name.split('/').fold(root.clone(), |path, part| path.join(part)) && *size > 0)).collect();
        if !missing.is_empty() {
            bail!("{} needs {}.", files::name_of(root), missing.join(", "));
        }
    }
    let saves = plan(&scan, true, cancel)?;
    let workspace = if saves.len() == 1 { saves[0].root.clone() } else { scan.root.clone() };
    Ok((workspace, saves, scan))
}

// ---- Copy for another region ----

const KEYSTONE: &str = "Choose a PS5 keystone file containing exactly 96 or 1024 bytes.";

pub fn keystone(value: &Value) -> Result<Option<Vec<u8>>> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) if text.is_empty() => Ok(None),
        value => value.as_str().and_then(|text| BASE64.decode(text).ok()).filter(|data| [96, 1024].contains(&data.len())).map(Some)
            .ok_or_else(|| Error::new(KEYSTONE)),
    }
}

pub fn read_keystone(path: &str) -> Result {
    let path = Path::new(path);
    if !path.is_absolute() {
        bail!("Choose a local PS5 keystone file.");
    }
    if !files::is_file(path) || files::stat(path).is_none_or(|stat| ![96, 1024].contains(&stat.len())) {
        bail!("Choose a regular PS5 keystone file containing exactly 96 or 1024 bytes.");
    }
    Ok(json!({ "name": files::name_of(path), "data": BASE64.encode(files::read(path)?) }))
}

/// Writes another PPSA everywhere param.sfo names the game.
fn patch_sfo(original: &[u8], title: &str) -> Result<Vec<u8>> {
    let invalid = || Error::new("Cannot validate and update the PPSA fields in param.sfo.");
    let fields = sfo_fields(original).ok_or_else(invalid)?;
    let source = title_of(original, &fields).filter(|title| title.starts_with("PPSA")).ok_or_else(invalid)?;
    let mut patched = original.to_vec();
    for field in &fields {
        let value = &original[field.start..field.start + field.length];
        let word = |at: Option<&u8>| at.is_some_and(u8::is_ascii_alphanumeric);
        let mut at = 0;
        while at + 9 <= value.len() {
            let found = &value[at..at + 9];
            let is_title = found.starts_with(b"PPSA") && found[4..].iter().all(u8::is_ascii_digit)
                && !(at > 0 && word(value.get(at - 1))) && !word(value.get(at + 9));
            if !is_title {
                at += 1;
                continue;
            }
            if found != source.as_bytes() {
                return Err(invalid());
            }
            patched[field.start + at..field.start + at + 9].copy_from_slice(title.as_bytes());
            at += 9;
        }
    }
    Ok(patched)
}

/// A copy of the workspace, with the PPSA and the keystone of the other region.
pub fn prepare_region(workspace: &Path, destination: &Path, title: &str, keystone: Option<&[u8]>, cancel: &Cancel) -> Result<PathBuf> {
    inspect_external(workspace, cancel)?;
    let source = files::real_path(workspace)?;
    if files::resolve(destination).starts_with(&source) {
        bail!("Prepare the region copy outside the original save folder.");
    }
    let result = (|| {
        crate::extras::copy_folder(&source, destination)?;
        let (_, saves, scan) = inspect_external(destination, cancel)?;
        for save in saves {
            cancel.check()?;
            if !title.is_empty() {
                for (path, _) in scan.files.iter().filter(|(path, _)| path.starts_with(&save.root) && is_named(path, "param.sfo")) {
                    let data = files::read(path)?;
                    std::fs::write(path, patch_sfo(&data, title)?)?;
                }
                let path = save.root.join("chives.json");
                let mut metadata = files::json(&path)?;
                metadata["title_id"] = title.into();
                std::fs::write(&path, format!("{metadata}\n"))?;
            }
            if let Some(keystone) = keystone {
                std::fs::write(save.root.join("sce_sys").join("keystone"), keystone)?;
            }
            for name in ORIGINALS {
                let _ = std::fs::remove_file(save.root.join(name));
            }
        }
        Ok(destination.to_path_buf())
    })();
    if result.is_err() {
        let _ = files::remove_tree(destination);
    }
    result
}

// ---- Monster Hunter Wilds inventory (read only) ----

pub fn wilds_inventory(root: &str, relative: &str) -> Result {
    if relative.rsplit(['/', '\\']).next().is_none_or(|name| !name.eq_ignore_ascii_case("data001slot.bin")) {
        bail!("Select data001Slot.bin.");
    }
    let target = target(root, relative)?;
    if target.size > 64 * PAGE {
        bail!("The Wilds save exceeds the inventory reader size limit.");
    }
    read_wilds(&files::read(&target.path)?)
}

fn read_wilds(file: &[u8]) -> Result {
    const POUCH: usize = 0xf60b0dac;
    static NAMES: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    let names = NAMES.get_or_init(|| serde_json::from_str(include_str!("../data/wilds_items.json")).unwrap());
    if file.len() < 40 || &file[..4] != b"DSSS" || u32_at(file, 4) != 2 || u32_at(file, 8) != 8 {
        bail!("This file is not a supported decrypted Monster Hunter Wilds PS5 save.");
    }
    let (packed, size) = (u32_at(file, 28), u64::from_le_bytes(file[32..40].try_into().unwrap()));
    if packed == 0 || packed > file.len() - 40 || !(40..=64 * PAGE).contains(&size) {
        bail!("The Wilds save has an unsupported size.");
    }
    let mut data = Vec::new();
    flate2::read::DeflateDecoder::new(&file[40..40 + packed]).take(size + 1).read_to_end(&mut data)?;
    if data.len() as u64 != size || u32_at(&data, 8) != 0x827fccdc {
        bail!("The file does not contain a supported Wilds hunter save.");
    }
    let u = |at: usize| u32_at(&data, at);
    let mut rows = Vec::new();
    let (mut hunter, mut inventories, mut active, mut loadout) = (0, 0, false, 0);
    let mut slots = |mut at: usize, field: usize, place: &str, active: bool, hunter: i32| -> Result<usize> {
        if at > data.len() - 24 || u(at) != field || u(at + 4) != 0xffffffff || u(at + 8) != 17 || u(at + 12) != 8 || u(at + 20) != 1 {
            bail!("Unsupported layout for {place}.");
        }
        let count = u(at + 16);
        at += 24;
        if count > 10_000 || at + count * 40 > data.len() {
            bail!("Invalid Wilds slot count.");
        }
        for slot in 1..=count {
            if [2, 0xc344ffc4, 0xddf90b11, 6, 2] != [0, 4, 8, 12, 16].map(|offset| u(at + offset)) || [0x620075e0, 5, 2] != [24, 28, 32].map(|offset| u(at + offset)) {
                bail!("Unsupported layout for slot {slot} in {place}.");
            }
            let (id, amount) = (u16_at(&data, at + 20), i16::from_le_bytes([data[at + 36], data[at + 37]]));
            if active && id > 1 {
                let item = names.get(id.to_string()).map_or_else(|| format!("Unknown item ({id})"), Js::string);
                rows.push(json!({ "hunter": hunter, "location": place, "slot": slot, "id": id, "item": item, "amount": amount }));
            }
            at += 40;
        }
        Ok(at)
    };
    let mut p = 12;
    while p <= data.len() - 40 {
        let hash = u(p);
        if hash == 0xd32f821c && u(p + 4) == 0x69dbae94 && u(p + 8) == 4 && u(p + 12) == 1 {
            if inventories != hunter {
                bail!("A Wilds hunter inventory could not be located.");
            }
            hunter += 1;
            active = data[p + 16] != 0;
            loadout = 0;
        }
        if hunter > 0 && hash == 0xa1d55147 && u(p - 12) == 0xa616d4d9 && u(p - 8) == 17 {
            let ammo = slots(p + 4, POUCH, "Item Pouch", active, hunter)?;
            let chest = slots(ammo, 0xf029351c, "Ammo Pouch", active, hunter)?;
            p = slots(chest, 0xc86b01b6, "Item Box", active, hunter)?;
            inventories += 1;
            continue;
        }
        if hunter > 0 && active && hash == 0xe7883bb0 && u(p + 4) == 0x98b8134d && u(p + 8) == 15 {
            let length = u(p + 12);
            let end = p + 16 + length * 2;
            if length > 256 || end > data.len() {
                bail!("Invalid Wilds loadout name.");
            }
            let units: Vec<u16> = (p + 16..end).step_by(2).map(|at| u16_at(&data, at) as u16).collect();
            let name = String::from_utf16_lossy(&units);
            let name = name.trim_end_matches('\0');
            loadout += 1;
            let label = format!("Loadout {loadout}");
            let label = if name.is_empty() || name == label { label } else { format!("{label} · {name}") };
            p = slots((end + 3) & !3, POUCH, &label, active, hunter)?;
            continue;
        }
        p += 4;
    }
    if hunter == 0 || inventories != hunter {
        bail!("The Wilds inventory layout is unsupported.");
    }
    Ok(rows.into())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A param.sfo with an account, a title and a text that names the title.
    pub fn sfo(account: u64, title: &str) -> Vec<u8> {
        let values: [(&str, u16, Vec<u8>); 4] = [("SAVEDATA_DIRECTORY", 0x0204, b"DATA00\0".to_vec()), ("ACCOUNT_ID", 4, account.to_le_bytes().to_vec()),
            ("DETAIL", 0x0204, format!("{title}-save\0").into_bytes()), ("TITLE_ID", 0x0204, format!("{title}\0").into_bytes())];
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

    pub fn chives(title: &str, name: &str) -> String {
        json!({ "schema_version": 1, "platform": "PS5", "title_id": title, "encrypted_name": name, "original_image_size_bytes": 1048576,
            "pfs": { "version": 2, "block_size_bytes": 32768, "block_count": 32 } }).to_string()
    }

    pub fn save_folder(folder: &Path, title: &str, name: &str) {
        std::fs::create_dir_all(folder.join("sce_sys")).unwrap();
        std::fs::write(folder.join("sce_sys/param.sfo"), sfo(0x0011223344556677, title)).unwrap();
        std::fs::write(folder.join("sce_sys/keystone"), [1; 96]).unwrap();
        std::fs::write(folder.join("chives.json"), chives(title, name)).unwrap();
        std::fs::write(folder.join("data.bin"), "data").unwrap();
        std::fs::write(folder.join("PS5IMAGE"), "image").unwrap();
    }

    fn folder(name: &str) -> PathBuf {
        files::real_path(files::temporary_folder(&std::env::temp_dir(), name).unwrap()).unwrap()
    }

    #[test]
    fn opens_and_edits_a_workspace() {
        let root = folder("garlic-workspace-");
        save_folder(&root, "PPSA01234", "SAVE");
        let text = files::text(&root);
        let info = open(&text).unwrap();
        assert_eq!((&info["accountId"], &info["titleId"], &info["platform"]), (&json!("0011223344556677"), &json!("PPSA01234"), &json!("ps5")));
        assert_eq!(info["files"][0], json!({ "path": "chives.json", "size": files::stat(root.join("chives.json")).unwrap().len(), "protected": true, "readOnly": true }));
        assert_eq!(read_file(&text, "data.bin").unwrap()["data"], BASE64.encode("data"));
        write_file(&text, "data.bin", &json!(BASE64.encode("0123456789"))).unwrap();
        assert!(write_file(&text, "chives.json", &json!("")).is_err() && read_file(&text, "../x").is_err());
        let page = read_page(&json!({ "root": text, "path": "data.bin", "offset": 2, "length": 3 })).unwrap();
        assert_eq!(page["data"], BASE64.encode("234"));
        let edit = |version: &Value| json!({ "root": text, "path": "data.bin", "version": version, "edits": [
            { "offset": 1, "length": 2, "data": BASE64.encode("ABC") }, { "offset": 9, "length": 1, "data": "" }] });
        let saved = write_pages(&edit(&page["version"])).unwrap();
        assert_eq!(files::read_text(root.join("data.bin")).unwrap(), "0ABC345678");
        assert!(write_pages(&edit(&page["version"])).is_err() && saved["editorVersion"].is_string());
        let other = folder("garlic-other-");
        std::fs::write(other.join("DATA.bin"), "x").unwrap();
        std::fs::write(other.join("new.bin"), "new").unwrap();
        assert!(add_files(&text, &[other.join("new.bin"), other.join("DATA.bin")]).is_err());
        assert!(!root.join("new.bin").exists());
        add_files(&text, &[other.join("new.bin")]).unwrap();
        replace_file(&target(&text, "data.bin").unwrap(), &other.join("DATA.bin")).unwrap();
        assert_eq!(files::read_text(root.join("data.bin")).unwrap(), "x");
        delete_file(&text, "new.bin").unwrap();
        assert!(delete_file(&text, "PS5IMAGE").is_err());
        assert!(files::entries(&root).unwrap().iter().all(|entry| !entry.name.starts_with(".garlic")));
        files::remove_tree(&root).unwrap();
        files::remove_tree(&other).unwrap();
    }

    #[test]
    fn plans_several_saves() {
        let root = folder("garlic-batch-");
        save_folder(&root.join("a"), "PPSA01234", "A");
        save_folder(&root.join("b"), "PPSA01234", "B");
        let info = open(&files::text(&root)).unwrap();
        assert_eq!((&info["batchError"], &info["saves"][1]["encryptedName"]), (&json!(""), &json!("B")));
        std::fs::write(root.join("stray"), "x").unwrap();
        assert!(open(&files::text(&root)).unwrap()["batchError"].text().starts_with("move this file"));
        std::fs::remove_file(root.join("stray")).unwrap();
        std::fs::write(root.join("b/chives.json"), chives("PPSA01234", "a")).unwrap();
        assert!(open(&files::text(&root)).unwrap()["batchError"].text().contains("duplicate encrypted"));
        std::fs::write(root.join("b/chives.json"), r#"{"a":1,"a":2}"#).unwrap();
        assert!(open(&files::text(&root)).unwrap()["batchError"].text().contains("duplicate chives.json field"));
        files::remove_tree(&root).unwrap();
    }

    #[test]
    fn prepares_another_region() {
        let root = folder("garlic-region-");
        save_folder(&root.join("save"), "PPSA01234", "SAVE");
        let copy = prepare_region(&root.join("save"), &root.join("copy"), "PPSA04321", Some(&[2; 96]), &Cancel::default()).unwrap();
        let sfo = read_sfo(&copy.join("sce_sys/param.sfo")).unwrap();
        assert_eq!((sfo.title.as_str(), sfo.directory.as_str()), ("PPSA04321", "DATA00"));
        // An ownership path that ends with a slash is corrected in the file.
        let (chives, mut owned) = (copy.join("chives.json"), files::json(copy.join("chives.json")).unwrap());
        owned["ownership"] = json!([{ "path": "sce_sys/", "uid": 1, "gid": 1, "mode": 511 }]);
        std::fs::write(&chives, owned.to_string()).unwrap();
        assert_eq!(read_chives(&chives).unwrap()["ownership"][0]["path"], "sce_sys");
        assert!(!files::read_text(&chives).unwrap().contains("sce_sys/"));
        assert!(String::from_utf8_lossy(&files::read(copy.join("sce_sys/param.sfo")).unwrap()).contains("PPSA04321-save"));
        assert_eq!(read_chives(&copy.join("chives.json")).unwrap()["title_id"], "PPSA04321");
        assert_eq!(files::read(copy.join("sce_sys/keystone")).unwrap(), [2; 96]);
        assert!(!copy.join("PS5IMAGE").exists() && root.join("save/PS5IMAGE").exists());
        std::fs::remove_file(root.join("save/sce_sys/keystone")).unwrap();
        assert_eq!(inspect_external(&root.join("save"), &Cancel::default()).unwrap_err().message, "save needs sce_sys/keystone.");
        files::remove_tree(&root).unwrap();
    }
}
