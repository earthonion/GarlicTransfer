#!/usr/bin/env python3
import argparse
from contextlib import ExitStack
import json
import os
import re
import stat
import struct
import sys
import tempfile
import threading
import time
from pathlib import Path, PurePosixPath, PureWindowsPath
import zipfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo


_MIN_VALID_ZIP_EPOCH = 315619200  # 1980-01-02 00:00:00 UTC (>= 1980 in all timezones)


def _parse_extended_timestamp(extra):
    pos = 0
    end = len(extra)
    while pos + 4 <= end:
        header_id, size = struct.unpack_from("<HH", extra, pos)
        data_end = pos + 4 + size
        if data_end > end:
            break
        if header_id == 0x5455 and size >= 5 and (extra[pos + 4] & 0x01):
            ts = struct.unpack_from("<I", extra, pos + 5)[0]
            return float(ts) if ts >= _MIN_VALID_ZIP_EPOCH else None
        pos = data_end
    return None


def _valid_dos_date_time(date_time):
    if not isinstance(date_time, tuple) or len(date_time) != 6 or date_time == (1980, 1, 1, 0, 0, 0):
        return False
    year, month, day, hour, minute, second = date_time
    return (
        1980 <= year <= 2107
        and 1 <= month <= 12
        and 1 <= day <= 31
        and 0 <= hour <= 23
        and 0 <= minute <= 59
        and 0 <= second <= 59
    )


def _zip_entry_mtime(item):
    if item.extra:
        ts = _parse_extended_timestamp(item.extra)
        if ts is not None:
            return ts
    if _valid_dos_date_time(item.date_time):
        try:
            ts = time.mktime((*item.date_time, -1, -1, -1))
            if time.localtime(ts).tm_year >= 1980:
                return ts
        except (OverflowError, OSError, ValueError):
            return None
    return None


def apply_zip_mtime(path, item):
    mtime = _zip_entry_mtime(item)
    if mtime is not None:
        try:
            os.utime(path, (mtime, mtime))
        except OSError:
            pass


def _dos_date_time_from_mtime(mtime):
    try:
        lt = time.localtime(mtime)
    except (OverflowError, OSError, ValueError):
        return (1980, 1, 1, 0, 0, 0)
    if 1980 <= lt.tm_year <= 2107:
        return (lt.tm_year, lt.tm_mon, lt.tm_mday, lt.tm_hour, lt.tm_min, lt.tm_sec)
    return (1980, 1, 1, 0, 0, 0)


def archive_parts(name):
    normalized = name.replace("\\", "/")
    parts = PurePosixPath(normalized).parts
    if (
        not normalized
        or normalized.startswith("/")
        or "\x00" in normalized
        or ".." in parts
        or (parts and parts[0].endswith(":"))
    ):
        raise ValueError(f"unsafe archive path: {name!r}")
    return parts


WINDOWS_DEVICE = re.compile(r"^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)", re.I)


# Function = Inspect Save ZIP
def inspect_inputs(archive):
    headers = {}
    paths = {}
    platforms = set()
    keysets = []
    save_names = []
    with ZipFile(archive) as source:
        items = source.infolist()
        if len(items) > 16384:
            raise ValueError("The save ZIP contains too many entries.")
        for item in items:
            parts = archive_parts(item.filename)
            if any(re.search(r'[<>:"|?*\x00-\x1f]', part) or part.endswith((".", " ")) or WINDOWS_DEVICE.match(part) for part in parts):
                raise ValueError(f"unsafe archive path: {item.filename!r}")
            for index in range(1, len(parts) + 1):
                prefix = "/".join(parts[:index])
                if paths.setdefault(prefix.casefold(), prefix) != prefix:
                    raise ValueError(f"conflicting archive paths: {item.filename!r}")
            kind = stat.S_IFMT(item.external_attr >> 16)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError("Save ZIP links and special files are not supported.")
            if item.is_dir():
                continue
            name = "/".join(parts)
            key = name.casefold()
            if key in headers:
                raise ValueError("The save ZIP contains duplicate or case-conflicting files.")
            with source.open(item) as stream:
                header = stream.read(0x860)
            headers[key] = (name, item.file_size, header)
    magic = b"pfsSKKey"
    for key, (name, size, header) in headers.items():
        if size == 96 and header[:8] == magic:
            continue
        if header[:1] == b"\x01":
            parent, _, leaf = key.rpartition("/")
            stem = leaf[6:] if leaf.startswith("sdimg_") else leaf
            names = {f"{parent + '/' if parent else ''}{value}.bin" for value in (leaf, stem)}
            companions = [headers[value] for value in names if value in headers]
            if len(companions) != 1:
                raise ValueError(f"The PS4 save needs one matching .bin companion: {name}")
            _, key_size, sealed = companions[0]
            if key_size != 96 or sealed[:8] != magic:
                raise ValueError(f"The PS4 companion must be a 96-byte pfsSKKey file: {name}")
            platforms.add("ps4")
            keysets.append(int.from_bytes(sealed[8:10], "little"))
            save_names.append(PurePosixPath(name).name)
        elif header[0x800:0x808] == magic:
            platforms.add("ps5")
            save_names.append(PurePosixPath(name).name)
    if len(platforms) > 1:
        raise ValueError("This ZIP mixes PS4 and PS5 saves. Process each platform separately.")
    if headers and all(size == 96 and header[:8] == magic for _, size, header in headers.values()):
        raise ValueError("The ZIP needs encrypted save images together with their .bin companions.")
    return {"platform": next(iter(platforms), None), "keysets": keysets,
            "saveCount": len(save_names), "saveNames": save_names}


def extract_archive(archive, workspace, portable=False):
    archive = Path(archive).expanduser()
    workspace = Path(workspace).expanduser()
    if workspace.exists() and any(workspace.iterdir()):
        raise ValueError("the decrypted workspace is not empty")
    workspace.mkdir(parents=True, exist_ok=True)
    root = workspace.resolve()
    paths = {}
    with ZipFile(archive) as source:
        for item in source.infolist():
            parts = archive_parts(item.filename)
            if portable or os.name == "nt":
                for index, part in enumerate(parts, start=1):
                    if re.search(r'[<>:"|?*\x00-\x1f]', part) or part.endswith((".", " ")) or WINDOWS_DEVICE.match(part):
                        raise ValueError(f"unsafe archive path: {item.filename!r}")
                    prefix = "/".join(parts[:index])
                    if paths.setdefault(prefix.casefold(), prefix) != prefix:
                        raise ValueError(f"conflicting archive paths: {item.filename!r}")
            kind = stat.S_IFMT(item.external_attr >> 16)
            if kind == stat.S_IFLNK:
                raise ValueError(f"archive links are not supported: {item.filename}")
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError(f"archive special files are not supported: {item.filename}")
            destination = root.joinpath(*parts)
            destination.resolve().relative_to(root)
            if item.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            with source.open(item) as input_stream, destination.open("xb") as output_stream:
                while chunk := input_stream.read(0x200000):
                    output_stream.write(chunk)
            apply_zip_mtime(destination, item)
    return workspace


def extract_community_archive(archive, workspace):
    with ZipFile(archive) as source:
        files = [item for item in source.infolist() if not item.is_dir()]
        if not files or len(files) > 200 or sum(item.file_size for item in files) > 512 * 1024 * 1024:
            raise ValueError("Community save exceeds the file count or size limit.")
    return extract_archive(archive, workspace, portable=True)


def pack_workspace(workspace, archive):
    workspace = Path(workspace).expanduser()
    archive = Path(archive).expanduser()
    if not workspace.is_dir():
        raise ValueError("select an existing decrypted workspace")
    archive.parent.mkdir(parents=True, exist_ok=True)
    temporary = archive.with_name(archive.name + ".tmp")
    root = workspace.resolve()
    try:
        with ZipFile(temporary, "w", compression=ZIP_DEFLATED, compresslevel=6) as output:
            for current, directories, files in os.walk(root):
                directories.sort()
                files.sort()
                current_path = Path(current)
                relative_directory = current_path.relative_to(root).as_posix()
                if not files and current_path != root:
                    output.writestr(relative_directory + "/", "")
                for name in files:
                    path = current_path / name
                    if path.is_symlink() or not path.is_file():
                        raise ValueError(f"workspace links are not supported: {path}")
                    output.write(path, path.relative_to(root).as_posix())
        os.replace(temporary, archive)
    finally:
        if temporary.exists():
            temporary.unlink()
    return archive


CLASSIC_ZIP_SIZE = 0xFFFFFFFF
CLASSIC_ZIP_ENTRIES = 0xFFFF
_local_zip_lock = threading.RLock()


# Function Local Paths
def local_archive_name(name, directory=False):
    parts = archive_parts(name)
    if not parts or PureWindowsPath(name).drive or any(":" in part for part in parts):
        raise ValueError(f"unsafe archive path: {name!r}")
    normalized = "/".join(parts) + ("/" if directory else "")
    if len(normalized.encode("utf-8")) >= 512:
        raise ValueError(f"archive path is too long for the local worker: {name!r}")
    return normalized


# Function Local Entries
class LocalEntries:
    def __init__(self):
        self.entries = []
        self.files = set()
        self.directories = set()
        self.explicit_directories = set()
        self.bytes = 22

    def add(self, name, size, directory, opener=None, mode=0, date_time=None):
        name = local_archive_name(name, directory)
        if size < 0 or size > CLASSIC_ZIP_SIZE or (directory and size):
            raise ValueError(f"invalid local archive file size: {name!r}")
        parts = PurePosixPath(name).parts
        key = name.rstrip("/").casefold()
        if size < 0 or size > CLASSIC_ZIP_SIZE:
            raise ValueError(f"file is too large for the local worker: {name}")
        if directory and size:
            raise ValueError(f"archive directory contains file data: {name}")
        if key in self.files or (not directory and key in self.directories) or key in self.explicit_directories:
            raise ValueError(f"duplicate archive path or file collision: {name}")
        for count in range(1, len(parts)):
            parent = "/".join(parts[:count]).casefold()
            if parent in self.files:
                raise ValueError(f"archive file and directory collide: {name}")
            self.directories.add(parent)
        if directory:
            self.directories.add(key)
            self.explicit_directories.add(key)
        else:
            self.files.add(key)
        self.bytes += size + 76 + 2 * len(name.encode("utf-8"))
        if len(self.entries) >= CLASSIC_ZIP_ENTRIES or self.bytes > CLASSIC_ZIP_SIZE:
            raise ValueError("the local worker requires a classic ZIP smaller than 4 GiB with at most 65535 entries")
        self.entries.append((name, size, directory, opener, mode, date_time))


# Function Local Reading
def open_local_file(path, expected_size):
    if path.is_symlink():
        raise ValueError(f"save links are not supported: {path}")
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0))
    try:
        details = os.fstat(descriptor)
        if not stat.S_ISREG(details.st_mode) or details.st_size != expected_size:
            raise ValueError(f"save file changed while preparing it: {path}")
        return os.fdopen(descriptor, "rb")
    except BaseException:
        os.close(descriptor)
        raise


# Function Local Packing
def write_local_archive(entries, archive):
    if not entries.files:
        raise ValueError("choose at least one save file for the local worker")
    archive.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix=archive.name + ".", suffix=".tmp", dir=archive.parent)
    os.close(descriptor)
    temporary = Path(name)
    try:
        # The helper runs in its own Python process. Prechecked classic limits
        # replace zipfile's conservative 2 GiB threshold and 5% size reserve.
        with _local_zip_lock:
            previous_limit = zipfile.ZIP64_LIMIT
            zipfile.ZIP64_LIMIT = CLASSIC_ZIP_SIZE * 2
            try:
                with ZipFile(temporary, "w", compression=ZIP_STORED, allowZip64=False) as output:
                    for name, size, directory, opener, mode, date_time in entries.entries:
                        item = ZipInfo(name)
                        if _valid_dos_date_time(date_time):
                            item.date_time = date_time
                        item.compress_type = ZIP_STORED
                        item.file_size = size
                        item.external_attr = (mode or (stat.S_IFDIR | 0o755 if directory else stat.S_IFREG | 0o644)) << 16
                        if directory:
                            item.external_attr |= 0x10
                            output.writestr(item, b"")
                            continue
                        with opener() as source, output.open(item, "w", force_zip64=False) as destination:
                            copied = 0
                            while chunk := source.read(0x200000):
                                copied += len(chunk)
                                if copied > size:
                                    raise ValueError(f"save file changed while preparing it: {name}")
                                destination.write(chunk)
                            if copied != size:
                                raise ValueError(f"save file is truncated: {name}")
            finally:
                zipfile.ZIP64_LIMIT = previous_limit
        if temporary.stat().st_size > CLASSIC_ZIP_SIZE:
            raise ValueError("the local worker requires a classic ZIP smaller than 4 GiB")
        os.replace(temporary, archive)
    finally:
        temporary.unlink(missing_ok=True)
    return archive


# Function Local Workspace
def pack_local_workspace(workspace, archive):
    workspace = Path(workspace).expanduser()
    archive = Path(archive).expanduser()
    if workspace.is_symlink() or not workspace.is_dir():
        raise ValueError("select an existing decrypted workspace without links")
    root = workspace.resolve()
    if archive.resolve().is_relative_to(root):
        raise ValueError("save the local archive outside the decrypted workspace")
    entries = LocalEntries()
    for current, directories, files in os.walk(root):
        directories.sort()
        files.sort()
        current = Path(current)
        for name in directories:
            path = current / name
            if path.is_symlink() or not stat.S_ISDIR(path.lstat().st_mode):
                raise ValueError(f"workspace links are not supported: {path}")
            entries.add(path.relative_to(root).as_posix(), 0, True)
        for name in files:
            path = current / name
            details = path.lstat()
            if not stat.S_ISREG(details.st_mode):
                raise ValueError(f"workspace links or special files are not supported: {path}")
            size = details.st_size
            entries.add(path.relative_to(root).as_posix(), size, False,
                        lambda path=path, size=size: open_local_file(path, size), details.st_mode,
                        date_time=_dos_date_time_from_mtime(details.st_mtime))
    return write_local_archive(entries, archive)


# Function Local Inputs
def pack_local_inputs(archive, inputs, expand_archives=True):
    archive = Path(archive).expanduser()
    entries = LocalEntries()
    with ExitStack() as stack:
        for selected in inputs:
            selected = Path(selected).expanduser()
            details = selected.lstat()
            if not stat.S_ISREG(details.st_mode):
                raise ValueError(f"save links or special files are not supported: {selected}")
            if selected.resolve() == archive.resolve():
                raise ValueError("save the local archive separately from its input files")
            if expand_archives and (selected.suffix.lower() == ".zip" or zipfile.is_zipfile(selected)):
                source = stack.enter_context(ZipFile(selected))
                file_count = 0
                for item in source.infolist():
                    mode = item.external_attr >> 16
                    kind = stat.S_IFMT(mode)
                    if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                        raise ValueError(f"archive links or special files are not supported: {item.filename}")
                    directory = item.is_dir() or kind == stat.S_IFDIR
                    file_count += not directory
                    entries.add(item.filename, item.file_size, directory,
                                lambda source=source, item=item: source.open(item), mode,
                                date_time=item.date_time)
                if not file_count:
                    raise ValueError(f"ZIP input contains no save files: {selected.name}")
            else:
                size = details.st_size
                entries.add(selected.name, size, False,
                            lambda selected=selected, size=size: open_local_file(selected, size), details.st_mode,
                            date_time=_dos_date_time_from_mtime(details.st_mtime))
        return write_local_archive(entries, archive)


# Hosted PS5 batch archives use one directory per encrypted save name.
def hosted_batch(command, manifest, archive, result=None):
    document = json.loads(Path(manifest).read_text(encoding="utf-8"))
    archive = Path(archive)
    # A large save goes alone and has no limit here: GarlicSaves has its own.
    # It is compressed like the save of "pack".
    alone = len(document.get("saves", [])) == 1
    cap = float("inf") if alone else 1024 ** 3
    temporary = archive.with_name(archive.name + ".tmp")
    try:
        with ExitStack() as stack:
            output = stack.enter_context(ZipFile(temporary, "w", compression=ZIP_DEFLATED if alone and command == "hosted-pack" else ZIP_STORED,
                                                 compresslevel=6))
            if command == "hosted-pack":
                saves = document["saves"]
                if not 1 <= len(saves) <= 20:
                    raise ValueError("invalid hosted batch size")
                total = 0
                names = set()
                for save in saves:
                    name = save["encryptedName"]
                    if local_archive_name(name) != name or "/" in name or name.casefold() in names:
                        raise ValueError("invalid hosted save name")
                    names.add(name.casefold())
                    root = Path(save["root"])
                    for current, directories, files in os.walk(root):
                        if any((Path(current) / d).is_symlink() for d in directories):
                            raise ValueError("workspace links are not supported")
                        for filename in sorted(files):
                            source = Path(current) / filename
                            entry = (name + "/" if len(saves) > 1 else "") + source.relative_to(root).as_posix()
                            info = source.lstat()
                            if not stat.S_ISREG(info.st_mode):
                                raise ValueError("workspace links are not supported")
                            total += info.st_size + 128 + 2 * len(entry.encode("utf-8"))
                            if total > cap or len(output.filelist) >= 9999:
                                raise ValueError("hosted archive exceeds limit")
                            with open_local_file(source, info.st_size) as stream, output.open(entry, "w", force_zip64=info.st_size >= 2 ** 31) as dest:
                                while chunk := stream.read(2 ** 20):
                                    dest.write(chunk)
            else:
                expected = {save["encryptedName"]: save for save in document.get("saves", [])}
                names = set()
                total = 0
                for filename in ([result] if command == "hosted-result" else document["archives"]):
                    source = stack.enter_context(ZipFile(filename))
                    found = set()
                    for item in source.infolist():
                        if item.is_dir():
                            continue
                        if stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG):
                            raise ValueError("unexpected result file type")
                        name = item.filename
                        if command == "hosted-result":
                            save = expected.get(name)
                            if not save or item.file_size != save["imageBytes"]:
                                raise ValueError("unexpected hosted result member or size")
                            found.add(name)
                            name = save["titleId"] + "/" + name
                        if local_archive_name(name) != name or name.casefold() in names or item.file_size <= 0:
                            raise ValueError("invalid or duplicate hosted result")
                        names.add(name.casefold())
                        total += item.file_size
                        if command == "hosted-result" and total > cap:
                            raise ValueError("hosted result exceeds limit")
                        with source.open(item) as stream, output.open(name, "w", force_zip64=True) as dest:
                            while chunk := stream.read(2 ** 20):
                                dest.write(chunk)
                    if command == "hosted-result" and found != set(expected):
                        raise ValueError("missing hosted result members")
        if command == "hosted-pack" and temporary.stat().st_size > cap:
            raise ValueError("hosted archive exceeds limit")
        os.replace(temporary, archive)
    finally:
        temporary.unlink(missing_ok=True)
    return archive


# Function Batch Results
def bundle_results(manifest, archive):
    manifest = Path(manifest).expanduser()
    archive = Path(archive).expanduser()
    details = manifest.lstat()
    if not stat.S_ISREG(details.st_mode):
        raise ValueError("select a regular batch manifest without links")
    with open_local_file(manifest, details.st_size) as source:
        document = json.load(source)
    results = document.get("results") if isinstance(document, dict) else None
    if not isinstance(results, list) or not results:
        raise ValueError("the batch manifest must contain save results")
    if archive.resolve() == manifest.resolve():
        raise ValueError("save the batch archive separately from its manifest")
    entries = []
    names = set()
    with ExitStack() as stack:
        for result in results:
            if not isinstance(result, dict):
                raise ValueError("invalid batch save result")
            title_id = result.get("titleId")
            name = result.get("encryptedName")
            if not isinstance(title_id, str) or not re.fullmatch(r"(?:PPSA|CUSA)[0-9]{5}", title_id):
                raise ValueError("invalid batch result title ID")
            if (not isinstance(name, str) or not name or name in (".", "..")
                    or name.endswith((".", " "))
                    or any(ord(character) < 32 or character in '/\\<>:"|?*' for character in name)):
                raise ValueError("unsafe batch result name")
            destination = f"{title_id}/{name}"
            if destination.casefold() in names:
                raise ValueError(f"duplicate batch result path: {destination}")
            names.add(destination.casefold())
            selected = result.get("archive")
            if not isinstance(selected, str) or not Path(selected).is_absolute():
                raise ValueError("batch result archives must use absolute paths")
            selected = Path(selected)
            if selected.resolve() == archive.resolve():
                raise ValueError("save the batch archive separately from its input files")
            details = selected.lstat()
            if not stat.S_ISREG(details.st_mode):
                raise ValueError("batch result links or special files are not supported")
            stream = stack.enter_context(open_local_file(selected, details.st_size))
            source = stack.enter_context(ZipFile(stream))
            members = source.infolist()
            ps4 = title_id.startswith("CUSA")
            if len(members) != (2 if ps4 else 1):
                raise ValueError(f"batch result must contain one encrypted save{' and its .bin companion' if ps4 else ''}: {selected.name}")
            if any(stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG)
                   or item.is_dir() or item.external_attr & 0x10 for item in members):
                raise ValueError("batch result links, directories or special files are not supported")
            items = {item.filename: item for item in members}
            item = items.get(name)
            if not item or item.file_size <= 0:
                raise ValueError(f"batch result does not contain the expected encrypted save: {name}")
            entries.append((destination, source, item))
            if ps4:
                stem = name[6:] if name.lower().startswith("sdimg_") else name
                allowed = {f"{name}.bin".casefold(), f"{stem}.bin".casefold()}
                companions = [value for value in members if value is not item and value.filename.casefold() in allowed]
                if len(companions) != 1 or companions[0].file_size != 96:
                    raise ValueError("PS4 batch result needs its matching 96-byte .bin companion")
                companion = companions[0]
                with source.open(item) as main_file, source.open(companion) as key_file:
                    if main_file.read(1) != b"\x01" or key_file.read(8) != b"pfsSKKey":
                        raise ValueError("PS4 batch result has invalid image or sealed-key headers")
                companion_destination = f"{title_id}/{companion.filename}"
                if companion_destination.casefold() in names:
                    raise ValueError(f"duplicate batch result path: {companion_destination}")
                names.add(companion_destination.casefold())
                entries.append((companion_destination, source, companion))
        archive.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(prefix=archive.name + ".", suffix=".tmp", dir=archive.parent)
        os.close(descriptor)
        temporary = Path(temporary_name)
        try:
            with ZipFile(temporary, "w", compression=ZIP_STORED, allowZip64=True) as output:
                for destination, source, item in entries:
                    info = ZipInfo(destination)
                    if _valid_dos_date_time(item.date_time):
                        info.date_time = item.date_time
                    info.compress_type = ZIP_STORED
                    info.file_size = item.file_size
                    info.external_attr = (stat.S_IFREG | 0o644) << 16
                    with source.open(item) as input_stream, output.open(info, "w", force_zip64=True) as output_stream:
                        copied = 0
                        while chunk := input_stream.read(0x200000):
                            copied += len(chunk)
                            if copied > item.file_size:
                                raise ValueError(f"batch result size changed: {item.filename}")
                            output_stream.write(chunk)
                        if copied != item.file_size:
                            raise ValueError(f"batch result is truncated: {item.filename}")
            os.replace(temporary, archive)
        finally:
            temporary.unlink(missing_ok=True)
    return archive


def main():
    try:
        from poc.dt_stdio import utf8_stdio
    except ImportError:  # run as a plain script
        from dt_stdio import utf8_stdio
    utf8_stdio()
    parser = argparse.ArgumentParser(description="Safely unpack and repack GarlicTransfer save workspaces")
    subparsers = parser.add_subparsers(dest="command", required=True)
    extract = subparsers.add_parser("extract")
    extract.add_argument("archive")
    extract.add_argument("workspace")
    extract.add_argument("--portable", action="store_true")
    community = subparsers.add_parser("extract-community")
    community.add_argument("archive")
    community.add_argument("workspace")
    pack = subparsers.add_parser("pack")
    pack.add_argument("workspace")
    pack.add_argument("archive")
    local_pack = subparsers.add_parser("local-pack")
    local_pack.add_argument("workspace")
    local_pack.add_argument("archive")
    local_inputs = subparsers.add_parser("local-inputs")
    local_inputs.add_argument("archive")
    local_inputs.add_argument("inputs", nargs="+")
    original_inputs = subparsers.add_parser("original-inputs")
    original_inputs.add_argument("archive")
    original_inputs.add_argument("inputs", nargs="+")
    for command in ("hosted-pack", "hosted-result", "hosted-merge"):
        hosted = subparsers.add_parser(command)
        hosted.add_argument("manifest")
        if command == "hosted-result":
            hosted.add_argument("result")
        hosted.add_argument("archive")
    bundle = subparsers.add_parser("bundle-results")
    bundle.add_argument("manifest")
    bundle.add_argument("archive")
    inspect = subparsers.add_parser("inspect-inputs")
    inspect.add_argument("archive", nargs="?")
    inspect.add_argument("--batch", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "inspect-inputs":
            if args.batch:
                filenames = json.load(sys.stdin)
                if not isinstance(filenames, list) or len(filenames) > 16384 or any(not isinstance(name, str) for name in filenames):
                    raise ValueError("Invalid save ZIP inspection batch.")
                results = []
                for filename in filenames:
                    try:
                        results.append({"filename": filename, **inspect_inputs(filename)})
                    except (OSError, ValueError, KeyError, zipfile.BadZipFile, zipfile.LargeZipFile, RuntimeError) as exc:
                        results.append({"filename": filename, "error": str(exc)})
                output = {"results": results}
            else:
                if not args.archive:
                    raise ValueError("Choose a save ZIP to inspect.")
                output = inspect_inputs(args.archive)
        elif args.command == "extract-community":
            result = extract_community_archive(args.archive, args.workspace)
            output = {"workspace": str(result)}
        elif args.command == "extract":
            result = extract_archive(args.archive, args.workspace, portable=args.portable)
            output = {"workspace": str(result)}
        elif args.command == "pack":
            result = pack_workspace(args.workspace, args.archive)
            output = {"archive": str(result), "bytes": result.stat().st_size}
        elif args.command in ("hosted-pack", "hosted-result", "hosted-merge"):
            result = hosted_batch(args.command, args.manifest, args.archive, getattr(args, "result", None))
            output = {"archive": str(result), "bytes": result.stat().st_size}
        elif args.command == "bundle-results":
            result = bundle_results(args.manifest, args.archive)
            with ZipFile(result) as bundled:
                count = len(bundled.infolist())
            output = {"archive": str(result), "bytes": result.stat().st_size, "count": count}
        else:
            result = (pack_local_workspace(args.workspace, args.archive)
                      if args.command == "local-pack" else pack_local_inputs(args.archive, args.inputs, args.command != "original-inputs"))
            output = {"archive": str(result), "bytes": result.stat().st_size}
        print(json.dumps(output), flush=True)
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, zipfile.LargeZipFile, RuntimeError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
