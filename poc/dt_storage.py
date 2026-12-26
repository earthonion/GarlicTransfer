"""Ready saves in the shared storage folder."""
import argparse
import hashlib
import json
import os
import re
import shutil
import tempfile
import zipfile
from pathlib import Path

from poc.dt_console_manifest import ready_file_name, stray_note

ACCOUNT = re.compile(r"[0-9a-fA-F]{16}")
TITLE = re.compile(r"(?:PPSA|CUSA)[0-9]{5}", re.IGNORECASE)
ENTRY = re.compile(r"([0-9a-fA-F]{16})/((?:PPSA|CUSA)[0-9]{5})", re.IGNORECASE)


# Function = Storage Folder
def storage_folder(root):
    root = Path(root).expanduser().absolute()
    saves = root / "Saves"
    for selected in (root, saves):
        if selected.is_symlink() or not selected.is_dir():
            raise ValueError("Choose an available save storage folder without links.")
    return root, saves


# Function = Storage Match
def storage_match(parent, name, folders):
    if parent not in folders:
        names = {}
        for entry in parent.iterdir():
            names.setdefault(entry.name.casefold(), []).append(entry)
        folders[parent] = names
    matches = folders[parent].get(name.casefold(), [])
    if len(matches) != 1:
        raise ValueError("The selected account/game folder is missing or has conflicting names.")
    selected = matches[0]
    if selected.is_symlink() or not selected.is_dir():
        raise ValueError("Save folders cannot be linked or special files.")
    return selected


# Function = PS4 Companions
def require_ps4_companions(files, save_type):
    if save_type == "savedata":
        ps4_companion_pairs(files)


def ps4_companion_pairs(files):
    paths = {}
    for _, suffix in files:
        key = suffix.replace("\\", "/").casefold()
        if key in paths:
            raise ValueError("The PS4 save has case-conflicting filenames.")
        paths[key] = suffix
    images = [suffix for suffix in paths if not suffix.endswith(".bin")]
    if not images:
        raise ValueError("A PS4 save needs its encrypted image and matching .bin file.")
    owners = {}
    for suffix in images:
        name = Path(suffix).name
        stem = name[6:] if name.startswith("sdimg_") else name
        companion = str(Path(suffix).with_name(stem + ".bin")).replace("\\", "/")
        matches = {suffix + ".bin", companion} & paths.keys()
        if not matches:
            raise ValueError(f"The PS4 save is missing its matching .bin file: {paths[suffix]}")
        if len(matches) != 1:
            raise ValueError("The PS4 save has ambiguous matching .bin companions.")
        companion = matches.pop()
        if companion in owners:
            raise ValueError("PS4 save images cannot share a matching .bin companion.")
        owners[companion] = suffix
    for suffix in paths:
        if suffix.endswith(".bin") and suffix not in owners:
            raise ValueError(f"The PS4 .bin file has no matching save image: {paths[suffix]}")
    return {paths[image]: paths[companion] for companion, image in owners.items()}


# Function = Storage Selection
def storage_group(root, saves, key, folders):
    if not isinstance(key, str) or not (match := ENTRY.fullmatch(key)):
        raise ValueError("Choose a save from its Account ID/Game ID folder.")
    account_id, title_id = match[1].lower(), match[2].upper()
    if int(account_id, 16) == 0:
        raise ValueError("A ready save needs its real PSN Account ID.")
    account = storage_match(saves, match[1], folders)
    folder = storage_match(account, match[2], folders)
    save_type = "savedata_prospero" if title_id.startswith("PPSA") else "savedata"
    files = {}
    names = set()
    siblings = [source.name for source in folder.iterdir()]
    for source in sorted(folder.iterdir()):
        if not ready_file_name(source.name) or stray_note(source.name, siblings) or source.is_symlink() or not source.is_file():
            continue
        name = source.name.casefold()
        if name in names:
            raise ValueError("The selected save has case-conflicting filenames.")
        names.add(name)
        if source.stat().st_size <= 0:
            continue
        files.setdefault(name, (source, source.name))
    if not files:
        raise ValueError("The selected save contains no complete encrypted files.")
    payloads = list(files.values())
    require_ps4_companions(payloads, save_type)
    return {"key": f"{account.name}/{folder.name}", "accountId": account_id,
            "titleId": title_id, "saveType": save_type, "files": payloads}


# Function = Storage Groups
def storage_groups(root, keys):
    if not isinstance(keys, (list, tuple)) or not keys or not all(isinstance(key, str) for key in keys):
        raise ValueError("Select at least one ready save from storage.")
    if len({key.casefold() for key in keys}) != len(keys):
        raise ValueError("A save was selected more than once.")
    root, saves = storage_folder(root)
    folders = {}
    return [storage_group(root, saves, key, folders) for key in keys]


# Function = Storage Scan
def scan_storage(root):
    root, saves = storage_folder(root)
    groups, warnings, folders = [], [], {}
    for account in sorted(saves.iterdir()):
        if not ACCOUNT.fullmatch(account.name) or not int(account.name, 16) or account.is_symlink() or not account.is_dir():
            continue
        try:
            titles = sorted(account.iterdir())
        except OSError as exc:
            warnings.append(f"{account.name}: Could not read account saves: {exc}")
            continue
        for title in titles:
            if not TITLE.fullmatch(title.name) or title.is_symlink() or not title.is_dir():
                continue
            key = f"{account.name}/{title.name}"
            try:
                groups.append(storage_group(root, saves, key, folders))
            except (OSError, ValueError, KeyError, TypeError) as exc:
                warnings.append(f"{key}: {exc}")
    return groups, warnings


# Function = Storage Inventory
def storage_inventory(root):
    groups, warnings = scan_storage(root)
    return {"entryIds": [group["key"] for group in groups], "warnings": warnings}


class _DigestReader:
    def __init__(self, source):
        self.source = source
        self.digest = hashlib.sha256()

    def read(self, size):
        chunk = self.source.read(size)
        self.digest.update(chunk)
        return chunk


def _file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(0x200000), b""):
            digest.update(chunk)
    return digest.digest()


# Function = Storage ZIP
def export_storage(root, key, archive_path):
    group = storage_groups(root, [key])[0]
    archive_path = Path(archive_path).expanduser().absolute()
    if archive_path.is_symlink() or any(source.resolve() == archive_path.resolve() for source, _ in group["files"]):
        raise ValueError("Choose a separate archive destination.")
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix=".garlic-export-", suffix=".tmp", dir=archive_path.parent)
    os.close(descriptor)
    temporary = Path(name)
    snapshots = []
    identity = lambda stat: (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
            archive.writestr("_export_info.json", json.dumps({"title_id": group["titleId"], "account_id": group["accountId"],
                                                            "file_count": len(group["files"])}) + "\n")
            for source, suffix in group["files"]:
                before = source.lstat()
                with os.fdopen(os.open(source, os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)), "rb") as incoming:
                    opened = os.fstat(incoming.fileno())
                    # Windows path and descriptor stat can use different ctime meanings.
                    if identity(before)[:-1] != identity(opened)[:-1]:
                        raise ValueError("A save changed while exporting. Refresh and try again.")
                    info = zipfile.ZipInfo.from_file(source, "payload/" + suffix, strict_timestamps=False)
                    with archive.open(info, "w", force_zip64=True) as destination:
                        reader = _DigestReader(incoming)
                        shutil.copyfileobj(reader, destination, 0x200000)
                    if (identity(opened) != identity(os.fstat(incoming.fileno()))
                            or identity(before) != identity(source.lstat())
                            or reader.digest.digest() != _file_sha256(source)):
                        raise ValueError("A save changed while exporting. Refresh and try again.")
                    snapshots.append((source, identity(before)))
        if any(identity(source.lstat()) != before for source, before in snapshots):
            raise ValueError("A save changed while exporting. Refresh and try again.")
        with temporary.open("r+b") as stream:
            os.fsync(stream.fileno())
        os.replace(temporary, archive_path)
        return {"archive": str(archive_path), "title_id": group["titleId"], "file_count": len(group["files"])}
    finally:
        temporary.unlink(missing_ok=True)


# Function = Storage Commands
def main():
    parser = argparse.ArgumentParser(description="Validate the shared save storage")
    parser.add_argument("command", choices=("inventory", "validate", "export"))
    parser.add_argument("root")
    parser.add_argument("entry", nargs="?")
    parser.add_argument("--entry", dest="selected_entry")
    parser.add_argument("--out")
    args = parser.parse_args()
    try:
        if args.command == "inventory":
            if args.entry:
                parser.error("inventory does not accept a save entry")
            result = storage_inventory(args.root)
        else:
            selected = args.selected_entry or args.entry
            if not selected:
                parser.error("choose the ready save to validate")
            if args.command == "export":
                if not args.out:
                    parser.error("choose the archive destination")
                result = export_storage(args.root, selected, args.out)
            else:
                result = {"entryIds": [group["key"] for group in storage_groups(args.root, [selected])], "warnings": []}
        print(json.dumps(result), flush=True)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
