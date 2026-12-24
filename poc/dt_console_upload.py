"""Fresh transfer metadata for console save libraries."""
import json
import os
import re
import shutil
import sqlite3
import struct
import time
import uuid
from contextlib import closing
from pathlib import Path, PurePosixPath

ACCOUNT = re.compile(r"[0-9a-fA-F]{16}")
TITLE = re.compile(r"(?:PPSA|CUSA)[0-9]{5}")
SAVE_PATH = re.compile(r"^/user/home/([0-9a-fA-F]{8})/(savedata_prospero|savedata)/((?:PPSA|CUSA)[0-9]{5})/(.+)$")


# Function = Account Identity
def account_identity(value):
    value = str(value or "").lower()
    if not ACCOUNT.fullmatch(value) or int(value, 16) == 0:
        raise ValueError("The saved profile has no usable PSN Account ID. Browse that PS5 again.")
    return value


# Function = Save Suffix
def save_suffix(value):
    value = str(value)
    parts = PurePosixPath(value).parts
    if not parts or value.startswith("/") or any(part in (".", "..") for part in parts) or "\\" in value or ":" in value or "\0" in value:
        raise ValueError("Invalid save subdirectory.")
    return PurePosixPath(*parts).as_posix()


# Function = Console Selection
def console_groups(assets, entry_ids):
    from poc.dt_console_manifest import library_root, load_console_manifest, save_file, save_record
    load_console_manifest(assets)
    groups = []
    for entry_id in entry_ids:
        record = save_record(assets, entry_id)
        account_id = account_identity(record.get("accountId"))
        title_id = record.get("titleId", "")
        base = (library_root(assets) / "Saves" / account_id / title_id).resolve()
        files = []
        for item in record["files"]:
            source = save_file(assets, record, item)
            try:
                suffix = save_suffix(source.resolve().relative_to(base).as_posix())
            except ValueError as exc:
                raise ValueError("A save file is outside its account/game folder.") from exc
            files.append((source, suffix))
        groups.append({"accountId": account_id, "titleId": title_id, "saveType": record["saveType"], "files": files})
    return groups


# Function = Legacy Selection
def legacy_groups(assets, entry_ids):
    from poc.dt_layout import existing_payload, metadata_file
    from poc.dt_metadata import load_manifest
    source_metadata = metadata_file(assets).resolve()
    if not source_metadata.is_file():
        raise ValueError("The original account profile is missing. Browse the source PS5 before uploading this legacy save.")
    groups = []
    with closing(sqlite3.connect(source_metadata.as_uri() + "?mode=ro", uri=True)) as db:
        for entry_id in entry_ids:
            _, entry = load_manifest(assets, entry_id)
            files, identity = [], None
            for item in entry["files"]:
                match = SAVE_PATH.fullmatch(item["path"])
                if not match:
                    raise ValueError("Only savedata entries can use console-manifest uploads.")
                candidate = (match[1].lower(), match[2], match[3])
                if identity is not None and candidate != identity:
                    raise ValueError("One save entry contains multiple account/game identities.")
                identity = candidate
                source = existing_payload(assets, entry_id, item)
                if source is None:
                    raise ValueError(f"Save file is missing: {item['file']}")
                files.append((source, save_suffix(match[4])))
            if identity is None:
                raise ValueError("The selected save contains no files.")
            row = db.execute("SELECT uuid, account_id FROM user_info_tbl WHERE user_id = ?", (int(identity[0], 16),)).fetchone()
            account_id = None
            if row:
                if isinstance(row[0], str) and ACCOUNT.fullmatch(row[0]) and int(row[0], 16):
                    account_id = row[0]
                elif row[1]:
                    account_id = f"{int(row[1]) & ((1 << 64) - 1):016x}"
            groups.append({"accountId": account_identity(account_id), "titleId": identity[2], "saveType": identity[1], "files": files})
    return groups


# Function = External Selection
def external_group(image_path, title_id, account_id):
    title_id = str(title_id).upper()
    if not TITLE.fullmatch(title_id):
        raise ValueError("Choose a valid PPSA or CUSA game ID.")
    image = Path(image_path).expanduser()
    images = sorted(image.iterdir(), key=lambda item: item.name) if image.is_dir() else [image]
    if not images or any(item.is_symlink() or not item.is_file() or item.stat().st_size <= 0 for item in images):
        raise ValueError("Choose a folder containing only complete encrypted save files, without subfolders or links.")
    if any(item.name.lower() == "manifest.json" for item in images):
        raise ValueError("manifest.json is reserved; choose only encrypted save files.")
    if len({item.name.casefold() for item in images}) != len(images):
        raise ValueError("Encrypted save filenames must be unique ignoring case.")
    return {"accountId": account_identity(account_id) if account_id else None, "titleId": title_id,
            "saveType": "savedata" if title_id.startswith("CUSA") else "savedata_prospero",
            "files": [(item, save_suffix(item.name)) for item in images]}


def group_slots(group):
    from poc.dt_storage import ps4_companion_pairs
    files = {suffix: source for source, suffix in group["files"]}
    if group["saveType"] == "savedata":
        companions = ps4_companion_pairs(group["files"])
    else:
        companions = dict.fromkeys(files)
    slots = {}
    for image, companion in companions.items():
        suffix = PurePosixPath(image.casefold())
        key = suffix.with_name(suffix.name.removeprefix("sdimg_")).as_posix()
        if key in slots:
            raise ValueError("The save contains ambiguous slot names.")
        slots[key] = [(files[name], name) for name in (image, companion) if name is not None]
    return slots


def replace_slots(original, replacement):
    if original["accountId"] != replacement["accountId"] or original["titleId"] != replacement["titleId"]:
        raise ValueError("The replacement and backup must be for the same account and game.")
    slots = group_slots(original)
    for key, files in group_slots(replacement).items():
        if key in slots:
            files = [(source, suffix) for (source, _), (_, suffix) in zip(files, slots[key], strict=True)]
        slots[key] = files
    return {**original, "files": [file for files in slots.values() for file in files]}


# Times of a GFP5 file record, as the PS5 sends them (seconds since 1970,
# read from real downloads): 0xC0 access, 0xD0 modification, 0xE0 change,
# 0xF8 creation. Left at zero, the PS5 shows the save as 1/1/1970 00:00.
HEADER_TIMES = {"accessed": 0xC0, "modified": 0xD0, "changed": 0xE0, "created": 0xF8}


# Function = Stamp Header
# Writes the file times into a GFP5 file record: modified and created from
# the save file, accessed and changed now.
def stamp_header(header, modified, now=None):
    now = int(time.time() if now is None else now)
    modified = int(modified) if modified and 0 < int(modified) <= now + 86400 else now
    for name, offset in HEADER_TIMES.items():
        struct.pack_into("<Q", header, offset, modified if name in ("modified", "created") else now)
    return header


# Function = File Header
def file_header(entry_id, path, size, modified=None):
    encoded = path.encode("utf-8")
    if len(encoded) >= 1024:
        raise ValueError("The encrypted save path is too long.")
    header = bytearray(1304)
    struct.pack_into("<II", header, 0, 0x35504647, entry_id)
    struct.pack_into("<Q", header, 0x20, size)
    struct.pack_into("<Q", header, 0xF0, size)
    struct.pack_into("<H", header, 0x110, 0x8180)
    header[276:276 + len(encoded)] = encoded
    stamp_header(header, modified)
    return header.hex()


# Function = Profile Row
def insert_profile(db, table, record):
    columns = [(row[1], row[2]) for row in db.execute(f'PRAGMA table_info("{table}")')]
    if not isinstance(record, dict) or any(name not in record for name, _ in columns):
        raise ValueError(f"The console manifest has an incomplete {table} profile. Browse that PS5 again.")
    values = []
    for name, kind in columns:
        value = record[name]
        if kind == "INTEGER" and value is not None:
            if isinstance(value, bool) or not isinstance(value, (int, str)) or not re.fullmatch(r"-?[0-9]+", str(value)):
                raise ValueError(f"Invalid console profile field: {name}")
            value = int(value)
        if isinstance(value, (dict, list)):
            raise ValueError(f"Invalid console profile field: {name}")
        values.append(value)
    names = ", ".join(f'"{name}"' for name, _ in columns)
    db.execute(f'INSERT INTO "{table}" ({names}) VALUES ({", ".join("?" for _ in values)})', values)


# Function = Registry Values
def registry_values(user_id, profile):
    registry = profile.get("registry", {})
    if not isinstance(registry, dict):
        raise ValueError("Invalid console account registry.")
    result = {}
    for key, value in registry.items():
        if not isinstance(key, str) or not re.fullmatch(r"0x[0-9a-fA-F]+", key) or not isinstance(value, str):
            raise ValueError("Invalid console account registry.")
        try:
            data = bytes.fromhex(value)
        except ValueError as exc:
            raise ValueError("Invalid console account registry.") from exc
        if len(data) > 0x1000 or int(key, 16) > 0xffffffff:
            raise ValueError("Invalid console account registry.")
        result[f"{int(key, 16):#x}"] = data.hex()
    return {user_id: result}


# Function = Fresh Upload
def create_console_metadata(output, user_id, assets, console_manifest, entry_ids=None, user_name="user",
                            manifest_output=None, registry_output=None, payload_output=None,
                            external_image=None, title_id="", external_account_id=None,
                            storage_root=None, storage_entries=None):
    from poc.dt_console_manifest import account_identity as profile_account_identity, is_console_manifest, load_console_manifest
    from poc.dt_layout import payload_directory
    from poc.dt_metadata import TEMPLATE, backup_size, file_sha256, validate_user
    from poc.dt_storage import require_ps4_companions
    user_id = validate_user(user_id, user_name)
    target = load_console_manifest(console_manifest)
    profile = target.get("users", {}).get(user_id)
    if not isinstance(profile, dict):
        raise ValueError("The receiving PS5 has no saved profile for that user. Browse the receiving PS5 again.")
    account_id = account_identity(profile.get("accountId"))
    user_info = dict(profile.get("userInfo", {}))
    if (profile.get("userId") != user_id or int(user_info.get("user_id", -1)) != int(user_id, 16)
            or profile_account_identity(user_info) != account_id):
        raise ValueError("The receiving user profile has a mismatched local user ID.")
    device_info = target.get("deviceInfo", [])
    if not isinstance(device_info, list) or not device_info:
        raise ValueError("The receiving console device profile is missing. Browse that PS5 again.")
    registry = registry_values(user_id, profile)
    entry_ids = list(entry_ids or [])
    if len(set(entry_ids)) != len(entry_ids):
        raise ValueError("A save was selected more than once.")
    if storage_root is not None:
        from poc.dt_storage import storage_groups
        if entry_ids or external_image is not None:
            raise ValueError("Select shared storage saves separately from external or legacy saves.")
        groups = storage_groups(storage_root, storage_entries)
    elif storage_entries:
        raise ValueError("Choose the shared save storage folder.")
    elif external_image is not None:
        replacement = external_group(external_image, title_id, external_account_id)
        if len(entry_ids) > 1:
            raise ValueError("Choose one backup for the replacement saves.")
        if entry_ids:
            original, = console_groups(console_manifest, entry_ids)
            replacement = replace_slots(original, replacement)
        groups = [replacement]
    else:
        if not entry_ids:
            raise ValueError("Select at least one completed save to upload.")
        groups = console_groups(assets, entry_ids) if is_console_manifest(assets) else legacy_groups(assets, entry_ids)
    for group in groups:
        if group["accountId"] is not None and group["accountId"] != account_id:
            raise ValueError("The selected save belongs to another PSN account. Decrypt, resign and encrypt it before uploading.")
        if not TITLE.fullmatch(group["titleId"]) or group["saveType"] not in ("savedata", "savedata_prospero") or not group["files"]:
            raise ValueError("The selected save has incomplete game information.")
        require_ps4_companions(group["files"], group["saveType"])
    identities = [(group["saveType"], group["titleId"]) for group in groups]
    if len(set(identities)) != len(identities):
        raise ValueError("Select only one copy of each game save folder per upload.")
    output = Path(output).expanduser().resolve()
    manifest_output = Path(manifest_output or output.with_suffix(".manifest.json")).expanduser().resolve()
    registry_output = Path(registry_output or output.with_name("user-registry.json")).expanduser().resolve()
    payload_output = Path(payload_output or output.with_name("assets")).expanduser().resolve()
    destinations = [output, manifest_output, registry_output, payload_output]
    if len(set(destinations)) != len(destinations) or any(path.exists() for path in destinations):
        raise ValueError("Choose a new, empty upload staging location.")
    for path in destinations:
        path.parent.mkdir(parents=True, exist_ok=True)
    snapshots, upload_entries, by_title = [], {}, {}
    temporary_db = output.with_name(f".{output.name}.{uuid.uuid4().hex}.tmp")
    published = []
    payload_output.mkdir(mode=0o700)
    try:
        for index, group in enumerate(groups):
            entry_id = 0x10000 + index
            files, seen = [], set()
            prefix = f"/user/home/{user_id}/{group['saveType']}/{group['titleId']}/"
            for source, suffix in group["files"]:
                if source.is_symlink():
                    raise ValueError("Save payload paths cannot be symbolic links.")
                source = source.resolve(strict=True)
                suffix = save_suffix(suffix)
                if suffix.casefold() in seen or source.is_symlink() or not source.is_file():
                    raise ValueError("The selected save has duplicate or invalid file paths.")
                seen.add(suffix.casefold())
                before = source.stat()
                if before.st_size <= 0:
                    raise ValueError(f"The selected save file is empty: {source.name}")
                path = prefix + suffix
                destination = payload_directory(payload_output, entry_id, path) / PurePosixPath(suffix).name
                if source == destination.resolve():
                    raise ValueError("Upload staging must be separate from the save library.")
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, destination)
                after = source.stat()
                if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns) or destination.stat().st_size != before.st_size:
                    raise ValueError("A save changed while preparing the upload. Refresh and try again.")
                snapshots.append((source, before.st_size, before.st_mtime_ns))
                files.append({"file": PurePosixPath(suffix).name, "path": path, "size": before.st_size,
                              "sha256": file_sha256(destination), "header": file_header(entry_id, path, before.st_size, before.st_mtime)})
            final = bytearray(1304)
            struct.pack_into("<II", final, 0, 0x35504647, entry_id)
            final[274] = 1
            upload_entries[str(entry_id)] = {"files": files, "final_header": final.hex()}
            by_title.setdefault(group["titleId"], []).append((entry_id, prefix, files))
        for source, size, mtime in snapshots:
            stat = source.stat()
            if (stat.st_size, stat.st_mtime_ns) != (size, mtime):
                raise ValueError("A save changed while preparing the upload. Refresh and try again.")
        shutil.copyfile(TEMPLATE, temporary_db)
        with closing(sqlite3.connect(temporary_db)) as db, db:
            for table in ("dir_entry_info_tbl", "device_info_tbl", "user_info_tbl", "users_savedata_tbl", "app_info_tbl",
                          "app_service_ac_tbl", "app_service_fgc_tbl", "capture_info_tbl"):
                db.execute(f'DELETE FROM "{table}"')
            for record in device_info:
                insert_profile(db, "device_info_tbl", record)
            user_info.update(npenv="np", online_user=1, target_owner=1, target_user_id=0, savedata_auto_upload=1, savedata_auto_sync=1)
            insert_profile(db, "user_info_tbl", user_info)
            for title, entries in by_title.items():
                all_files = [item for _, _, files in entries for item in files]
                total_size = sum(item["size"] for item in all_files)
                db.execute("INSERT INTO users_savedata_tbl VALUES (?, ?, ?, ?, ?, 1, 1, 0, ?)",
                           (int(user_id, 16), title, title, total_size, backup_size(all_files), int(time.time())))
                for entry_id, prefix, files in entries:
                    size = sum(item["size"] for item in files)
                    db.execute("INSERT INTO dir_entry_info_tbl VALUES (?, ?, 1, 3, 0, '', '', ?, ?, ?, 0)",
                               (entry_id, prefix, size, size, size))
        for path, document in ((manifest_output, upload_entries), (registry_output, registry)):
            with path.open("x", encoding="utf-8") as stream:
                published.append(path)
                json.dump(document, stream, indent=2)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
        os.replace(temporary_db, output)
        published.append(output)
        return output
    except BaseException:
        for path in published:
            path.unlink(missing_ok=True)
        shutil.rmtree(payload_output, ignore_errors=True)
        raise
    finally:
        temporary_db.unlink(missing_ok=True)
