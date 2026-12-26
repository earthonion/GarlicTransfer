import io
import json
import os
import shutil
import sqlite3
import struct
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from poc.dt_metadata import create_filtered_metadata
from poc.dt_resign import (
    ResignError, _download_job_result, _multipart_resign_request, _require_wellformed,
    account_id_hex, auto_resign_entry_if_needed,
)


SOURCE_USER = "11223344"
DEST_USER = "55667788"
TITLE_ID = "PPSA01547"
ENTRY_ID = 137
IDENTITY = (TITLE_ID, SOURCE_USER, "")


class ResignTests(unittest.TestCase):
    def test_hosted_worker_account_order_is_converted_for_both_platforms(self):
        account = "0123456789ABCDEF"
        response = SimpleNamespace(stdout=b'{"job_id":"test-job"}')
        for platform in ("ps4", "ps5"):
            with self.subTest(platform=platform), patch("poc.dt_resign._run_curl", return_value=response) as curl:
                result = _multipart_resign_request("https://example.test", "key", account, platform, "save")
                self.assertEqual(result, {"job_id": "test-job"})
                fields = curl.call_args.args[0]
                self.assertIn("account_id=efcdab8967452301", fields)
                self.assertIn(f"platform={platform}", fields)
        self.assertEqual(account, "0123456789ABCDEF")

    def test_invalid_account_ids_stop_before_the_worker_request(self):
        for account in (None, 1234, "", "0123456789abcde", "0123456789abcdef00", "0123456789abcdeg", "0123456789abcd f"):
            with self.subTest(account=account), patch("poc.dt_resign._run_curl") as curl:
                with self.assertRaisesRegex(ResignError, "16-digit"):
                    _multipart_resign_request("https://example.test", "key", account, "ps5", "save")
                curl.assert_not_called()

    def test_sqlite_accounts_stay_in_canonical_order_including_signed_values(self):
        for stored, expected in ((0x0123456789ABCDEF, "0123456789abcdef"),
                                 (int("f123456789abcdef", 16) - (1 << 64), "f123456789abcdef"),
                                 ("17375808098319191535", "f123456789abcdef")):
            with self.subTest(stored=stored), patch("poc.dt_resign._robust_query", return_value=[(stored,)]):
                self.assertEqual(account_id_hex("metadata.db", SOURCE_USER), expected)

    def make_library(self, root):
        metadata_dir = root / "Transfer-Metadata"
        metadata_dir.mkdir(parents=True)
        template = Path(__file__).resolve().parent.parent / "poc" / "templates" / "single-save.db"
        metadata = metadata_dir / "metadata.db"
        shutil.copyfile(template, metadata)
        with closing(sqlite3.connect(metadata)) as db, db:
            source_account = int("0102030405060708", 16)
            db.execute("UPDATE user_info_tbl SET user_id = ?, account_id = ?", (int(SOURCE_USER, 16), source_account))
            row = db.execute("SELECT * FROM user_info_tbl").fetchone()
            dest = list(row)
            dest[0] = int(DEST_USER, 16)
            dest[1] = int("1122334455667788", 16)
            db.execute("INSERT INTO user_info_tbl VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", dest)
            db.execute("DELETE FROM dir_entry_info_tbl")
            db.execute(
                "INSERT INTO dir_entry_info_tbl VALUES (?, ?, 1, 3, 0, '', '', ?, ?, ?, 0)",
                (ENTRY_ID, f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/", 8, 8, 8),
            )
        source_path = f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/sdimg_TEST"
        payload = root / "Saves" / SOURCE_USER / TITLE_ID / "sdimg_TEST"
        payload.parent.mkdir(parents=True)
        payload.write_bytes(b"original-save")
        header = bytearray(1304)
        struct.pack_into("<I", header, 0, 0x35504647)
        struct.pack_into("<I", header, 4, ENTRY_ID)
        struct.pack_into("<Q", header, 240, payload.stat().st_size)
        header[276:276 + len(source_path)] = source_path.encode()
        final = bytearray(1304)
        struct.pack_into("<I", final, 0, 0x35504647)
        struct.pack_into("<I", final, 4, ENTRY_ID)
        final[274] = 1
        item = {"path": source_path, "file": payload.name, "size": payload.stat().st_size, "header": header.hex()}
        entry = {"files": [item], "final_header": final.hex()}
        manifest = {"entry_id": ENTRY_ID, "files": [item], str(ENTRY_ID): entry}
        entry_dir = metadata_dir / str(ENTRY_ID)
        entry_dir.mkdir()
        (entry_dir / "manifest.json").write_text(json.dumps(manifest))
        (metadata_dir / "manifest.json").write_text(json.dumps({str(ENTRY_ID): entry}))
        return metadata

    def test_result_zip_is_unpacked_to_encrypted_image(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            image = b"X" * 0x1000
            archive_bytes = io.BytesIO()
            with zipfile.ZipFile(archive_bytes, "w") as archive:
                archive.writestr("sdimg_TEST", image)

            def fake_curl(args, check=True):
                output = args[args.index("-o") + 1]
                Path(output).write_bytes(archive_bytes.getvalue())
                return None

            with patch("poc.dt_resign._run_curl", side_effect=fake_curl):
                self.assertEqual(_download_job_result("https://example.test", "key", "job"), image)

    def test_invalid_result_archive_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            archive_bytes = io.BytesIO()
            with zipfile.ZipFile(archive_bytes, "w") as archive:
                archive.writestr("one", b"one")
                archive.writestr("two", b"two")

            def fake_curl(args, check=True):
                Path(args[args.index("-o") + 1]).write_bytes(archive_bytes.getvalue())
                return None

            with patch("poc.dt_resign._run_curl", side_effect=fake_curl):
                with self.assertRaisesRegex(ResignError, "exactly one"):
                    _download_job_result("https://example.test", "key", "job")

    def test_repeated_resign_reuses_same_slot_entry(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            resigned_image = b"R" * 0x1000
            with patch("poc.dt_resign.resign_file", return_value=resigned_image) as resign:
                first = auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
                second = auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
            self.assertEqual(first, second)
            self.assertEqual(resign.call_count, 1)
            with closing(sqlite3.connect(metadata)) as db:
                rows = db.execute("SELECT id, path FROM dir_entry_info_tbl WHERE id >= 100000").fetchall()
            self.assertEqual(len(rows), 1)
            output = root / "Saves" / DEST_USER / TITLE_ID / "sdimg_TEST"
            self.assertEqual(output.read_bytes(), resigned_image)

    def set_console_row(self, metadata, entry_id=ENTRY_ID, path=None):
        path = path or f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/"
        with closing(sqlite3.connect(metadata)) as db, db:
            db.execute("UPDATE dir_entry_info_tbl SET id = ?, path = ?", (entry_id, path))

    def resign(self, root, metadata, entry_id):
        with patch("poc.dt_resign.resign_file", return_value=b"R" * 0x1000) as resign:
            result = auto_resign_entry_if_needed(root, metadata, entry_id, DEST_USER, "https://example.test", "key")
        return result, resign

    def test_resign_finds_download_when_console_entry_id_changed(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            self.set_console_row(metadata, 162)
            first, resign = self.resign(root, metadata, 162)
            second, _ = self.resign(root, metadata, 162)
            self.assertEqual(first, second)
            self.assertEqual(resign.call_count, 1)
            self.assertEqual(resign.call_args.args[-1].read_bytes(), b"original-save")
            output = root / "Saves" / DEST_USER / TITLE_ID / "sdimg_TEST"
            self.assertEqual(output.read_bytes(), b"R" * 0x1000)

    def test_resign_rejects_entry_id_reused_for_a_different_title(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            self.set_console_row(metadata, ENTRY_ID, f"/user/home/{SOURCE_USER}/savedata_prospero/PPSA03177/")
            with self.assertRaisesRegex(ResignError, "no downloaded PPSA03177 save"):
                self.resign(root, metadata, ENTRY_ID)

    def test_resign_rejects_slot_mismatch(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            self.set_console_row(metadata, 162, f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/slotA/")
            with self.assertRaisesRegex(ResignError, "no downloaded"):
                self.resign(root, metadata, 162)

    def test_resign_prefers_newest_duplicate_download(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            old_dir = root / "Transfer-Metadata" / str(ENTRY_ID)
            new_dir = root / "Transfer-Metadata" / "200"
            shutil.copytree(old_dir, new_dir)
            manifest = json.loads((new_dir / "manifest.json").read_text())
            manifest["entry_id"] = 200
            manifest["files"][0]["file"] = "sdimg_NEW"
            (new_dir / "manifest.json").write_text(json.dumps(manifest))
            payload = root / "Saves" / SOURCE_USER / TITLE_ID / "sdimg_NEW"
            payload.write_bytes(b"newer-save")
            os.utime(old_dir / "manifest.json", ns=(1, 1))
            self.set_console_row(metadata, 162)
            _, resign = self.resign(root, metadata, 162)
            self.assertEqual(resign.call_args.args[-1].read_bytes(), b"newer-save")

    def test_resign_skips_malformed_manifest_items(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            bad_dir = root / "Transfer-Metadata" / "300"
            bad_dir.mkdir()
            (bad_dir / "manifest.json").write_text(json.dumps({"entry_id": 300, "files": ["oops", None, 5]}))
            self.set_console_row(metadata, 162)
            _, resign = self.resign(root, metadata, 162)
            self.assertEqual(resign.call_args.args[-1].read_bytes(), b"original-save")

    def add_duplicate_download(self, root, name, payload_bytes, mtime_ns):
        new_dir = root / "Transfer-Metadata" / "200"
        shutil.copytree(root / "Transfer-Metadata" / str(ENTRY_ID), new_dir)
        manifest = json.loads((new_dir / "manifest.json").read_text())
        manifest["entry_id"] = 200
        manifest["files"][0]["file"] = name
        (new_dir / "manifest.json").write_text(json.dumps(manifest))
        (root / "Saves" / SOURCE_USER / TITLE_ID / name).write_bytes(payload_bytes)
        os.utime(new_dir / "manifest.json", ns=(mtime_ns, mtime_ns))
        os.utime(root / "Transfer-Metadata" / str(ENTRY_ID) / "manifest.json", ns=(mtime_ns, mtime_ns))

    def test_resign_rejects_duplicate_downloads_with_equal_timestamps(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            self.add_duplicate_download(root, "sdimg_NEW", b"conflicting-save", 5_000_000_000)
            self.set_console_row(metadata, 162)
            with patch("poc.dt_resign.resign_file") as resign:
                with self.assertRaisesRegex(ResignError, "identical timestamps"):
                    auto_resign_entry_if_needed(root, metadata, 162, DEST_USER, "https://example.test", "key")
            resign.assert_not_called()

    def test_equal_timestamp_ambiguity_reaches_the_upload_flow_as_a_clear_error(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            self.add_duplicate_download(root, "sdimg_NEW", b"conflicting-save", 5_000_000_000)
            self.set_console_row(metadata, 162)
            with patch("poc.dt_resign.resign_file") as resign:
                with self.assertRaisesRegex(ValueError, f"auto-resign to {DEST_USER} failed: .*identical timestamps"):
                    create_filtered_metadata(
                        root / "upload.db", metadata, DEST_USER, "tester", [162], root, root / "upload.json",
                        server_url="https://example.test", worker_key="key",
                    )
            resign.assert_not_called()

    def test_require_wellformed_rejects_malformed_file_lists(self):
        good = {"path": f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/sdimg_TEST", "file": "sdimg_TEST"}
        _require_wellformed({"files": [good]}, IDENTITY)
        cases = {
            "missing files": {},
            "files is not a list": {"files": "sdimg_TEST"},
            "files is empty": {"files": []},
            "entry is not a dict": ["files"],
            "first file is not a dict": {"files": ["junk", good]},
            "first file has no path": {"files": [{"file": "sdimg_TEST"}]},
            "first file has no name": {"files": [{"path": good["path"]}]},
            "first file path has no save identity": {"files": [{"path": "/tmp/x", "file": "x"}]},
        }
        for label, entry in cases.items():
            with self.subTest(label), self.assertRaises(ResignError):
                _require_wellformed(entry, IDENTITY)

    def test_require_wellformed_rejects_files_that_are_not_this_save(self):
        base = f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}"
        _require_wellformed({"files": [{"path": f"{base}/sdimg_TEST", "file": "sdimg_TEST"}]}, IDENTITY)
        cases = {
            "mixed title": f"/user/home/{SOURCE_USER}/savedata_prospero/PPSA03177/sdimg_TEST",
            "mixed user": f"/user/home/{DEST_USER}/savedata_prospero/{TITLE_ID}/sdimg_TEST",
            "mixed slot": f"{base}/slotA/sdimg_TEST",
        }
        for label, path in cases.items():
            with self.subTest(label), self.assertRaisesRegex(ResignError, "different title, user or slot"):
                _require_wellformed({"files": [
                    {"path": f"{base}/sdimg_TEST", "file": "sdimg_TEST"}, {"path": path, "file": "sdimg_B"}]}, IDENTITY)

    def test_require_wellformed_rejects_empty_or_non_string_filenames(self):
        path = f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/sdimg_TEST"
        for label, name in (("empty", ""), ("blank", "  "), ("none", None), ("number", 5)):
            with self.subTest(label), self.assertRaisesRegex(ResignError, "malformed file entry"):
                _require_wellformed({"files": [{"path": path, "file": name}]}, IDENTITY)

    def test_resign_rejects_manifest_with_empty_filename(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            key = str(ENTRY_ID)
            for path in (root / "Transfer-Metadata" / "manifest.json",
                         root / "Transfer-Metadata" / key / "manifest.json"):
                document = json.loads(path.read_text())
                for target in (document, document[key]):
                    if isinstance(target, dict) and "files" in target:
                        target["files"][0]["file"] = ""
                path.write_text(json.dumps(document))
            with patch("poc.dt_resign.resign_file") as resign:
                with self.assertRaisesRegex(ResignError, "malformed file entry"):
                    auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
            resign.assert_not_called()

    def test_resign_rejects_manifest_mixing_files_from_another_user(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            key = str(ENTRY_ID)
            other = f"/user/home/{DEST_USER}/savedata_prospero/{TITLE_ID}/sdimg_B"
            for path in (root / "Transfer-Metadata" / "manifest.json",
                         root / "Transfer-Metadata" / key / "manifest.json"):
                document = json.loads(path.read_text())
                for target in (document, document[key]):
                    if isinstance(target, dict) and "files" in target:
                        target["files"].append({**target["files"][0], "path": other, "file": "sdimg_B"})
                path.write_text(json.dumps(document))
            with patch("poc.dt_resign.resign_file") as resign:
                with self.assertRaisesRegex(ResignError, "no downloaded"):
                    auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
            resign.assert_not_called()

    def test_resign_rejects_manifest_with_non_dict_file_after_a_valid_one(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            path = root / "Transfer-Metadata" / "manifest.json"
            manifest = json.loads(path.read_text())
            manifest[str(ENTRY_ID)]["files"].append("junk")
            path.write_text(json.dumps(manifest))
            with patch("poc.dt_resign.resign_file") as resign:
                with self.assertRaisesRegex(ResignError, "malformed file entry"):
                    auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
            resign.assert_not_called()

    def test_create_filtered_metadata_resigns_renumbered_save(self):
        """Real metadata generation after resign; only the GarlicSaves HTTP call is mocked."""
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            self.set_console_row(metadata, 162)
            output, manifest = root / "upload.db", root / "upload.json"
            with patch("poc.dt_resign.resign_file", return_value=b"R" * 0x1000):
                create_filtered_metadata(
                    output, metadata, DEST_USER, "tester", [162], root, manifest,
                    server_url="https://example.test", worker_key="key",
                )
            with closing(sqlite3.connect(output)) as db:
                rows = db.execute("SELECT path FROM dir_entry_info_tbl WHERE target_type = 3").fetchall()
            self.assertEqual(rows, [(f"/user/home/{DEST_USER}/savedata_prospero/{TITLE_ID}/",)])
            generated = json.loads(manifest.read_text())
            (entry,) = generated.values()
            self.assertEqual(entry["files"][0]["path"], f"/user/home/{DEST_USER}/savedata_prospero/{TITLE_ID}/sdimg_TEST")
            self.assertEqual(entry["files"][0]["size"], 0x1000)

    def test_resign_reports_unusable_file_lists_as_resign_errors(self):
        key = str(ENTRY_ID)
        for label, files in (("missing", ...), ("not a list", "sdimg_TEST"), ("empty", [])):
            with self.subTest(label), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                metadata = self.make_library(root)
                for path in (root / "Transfer-Metadata" / "manifest.json",
                             root / "Transfer-Metadata" / key / "manifest.json"):
                    document = json.loads(path.read_text())
                    for target in (document, document[key]):
                        if isinstance(target, dict) and "files" in target:
                            if files is ...:
                                del target["files"]
                            else:
                                target["files"] = files
                    path.write_text(json.dumps(document))
                with patch("poc.dt_resign.resign_file") as resign:
                    with self.assertRaises(ResignError):
                        auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
                resign.assert_not_called()

    def test_resign_rejects_manifest_mixing_files_from_another_slot_or_title(self):
        other_paths = (f"/user/home/{SOURCE_USER}/savedata_prospero/{TITLE_ID}/slotA/sdimg_B",
                       f"/user/home/{SOURCE_USER}/savedata_prospero/PPSA03177/sdimg_B")
        for other in other_paths:
            with self.subTest(other), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                metadata = self.make_library(root)
                key = str(ENTRY_ID)
                for path in (root / "Transfer-Metadata" / "manifest.json",
                             root / "Transfer-Metadata" / key / "manifest.json"):
                    document = json.loads(path.read_text())
                    for target in (document, document[key]):
                        if isinstance(target, dict) and "files" in target:
                            target["files"].append({**target["files"][0], "path": other, "file": "sdimg_B"})
                    path.write_text(json.dumps(document))
                with patch("poc.dt_resign.resign_file") as resign:
                    with self.assertRaisesRegex(ResignError, "no downloaded"):
                        auto_resign_entry_if_needed(root, metadata, ENTRY_ID, DEST_USER, "https://example.test", "key")
                resign.assert_not_called()

    def test_same_owner_is_a_noop(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            metadata = self.make_library(root)
            with patch("poc.dt_resign.resign_file") as resign:
                result = auto_resign_entry_if_needed(root, metadata, ENTRY_ID, SOURCE_USER, "https://example.test", "key")
            self.assertEqual(result, ENTRY_ID)
            resign.assert_not_called()


if __name__ == "__main__":
    unittest.main()
