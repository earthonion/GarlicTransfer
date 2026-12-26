import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from poc import dt_source
from poc.dt_console_manifest import capture_console_manifest, load_console_manifest, stable_save_id, transfer_header, write_console_manifest
from poc.dt_console_upload import create_console_metadata
from poc.dt_metadata import TEMPLATE, create_external_save


ACCOUNT = "0102030405060708"
USER = "12345678"
TITLE = "PPSA12345"


class ConsoleUploadTests(unittest.TestCase):
    # Function = Upload Fixture
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.handle = self.root / "library/Transfer-Metadata/001122334455"
        self.source_db = self.root / "source.db"
        shutil.copyfile(TEMPLATE, self.source_db)
        with closing(sqlite3.connect(self.source_db)) as db, db:
            db.execute("UPDATE user_info_tbl SET user_id=?, uuid=?, account_id=?",
                       (int(USER, 16), ACCOUNT, int(ACCOUNT, 16)))
        capture_console_manifest(self.handle, self.source_db, {USER: {"0x8c0": "4a5000"}})
        self.external = self.root / TITLE
        self.external.mkdir()
        (self.external / "sdimg_DATA").write_bytes(b"encrypted-data")

    # Function = Upload Paths
    def output(self, name="upload"):
        return self.root / name / "metadata.db"

    # Function = PS4 Input
    def ps4_input(self, route, name, payloads):
        root = self.root / name
        entry_id = 0x10000
        folder = root if route == "external" else root / str(entry_id)
        folder.mkdir(parents=True)
        for filename, contents in payloads.items():
            (folder / filename).write_bytes(contents)
        if route == "external":
            options = {"external_image": root, "title_id": "CUSA54321", "external_account_id": ACCOUNT}
        else:
            metadata = root / "Transfer-Metadata/metadata.db"
            metadata.parent.mkdir()
            shutil.copyfile(self.source_db, metadata)
            items = []
            for filename, contents in payloads.items():
                source_path = f"/user/home/{USER}/savedata/CUSA54321/{filename}"
                items.append({"file": filename, "path": source_path, "size": len(contents), "sha256": "",
                              "header": transfer_header(entry_id, source_path, len(contents))})
            manifest = {str(entry_id): {"files": items, "final_header": transfer_header(entry_id, final=True)}}
            (folder / "manifest.json").write_text(json.dumps(manifest))
            options = {"entry_ids": [entry_id]}
        before = {file.relative_to(root).as_posix(): file.read_bytes() for file in root.rglob("*") if file.is_file()}
        return root, options, before

    # Function = PS4 Upload Check
    def check_ps4_aliases(self, route):
        pairs = [("DATA", "DATA.bin"), ("sdimg_DATA", "DATA.bin"),
                 ("sdimg_DATA", "sdimg_DATA.bin"), ("SDIMG_Data", "dAtA.BIN")]
        for index, (main, companion) in enumerate(pairs):
            with self.subTest(route=route, main=main, companion=companion):
                payloads = {main: b"\x01" + bytes(127), companion: b"pfsSKKey" + bytes(88)}
                root, options, before = self.ps4_input(route, f"{route}-valid-{index}", payloads)
                output = self.output(f"{route}-stage-{index}")
                create_console_metadata(output, USER, root, self.handle, **options)
                manifest = json.loads(output.with_suffix(".manifest.json").read_text())
                files = next(iter(manifest.values()))["files"]
                self.assertEqual({item["file"] for item in files}, set(payloads))
                for item in files:
                    self.assertTrue(item["path"].startswith(f"/user/home/{USER}/savedata/CUSA54321/"))
                    staged = output.parent / "assets/Saves" / USER / "CUSA54321" / item["file"]
                    self.assertEqual(staged.read_bytes(), payloads[item["file"]])
                self.assertEqual({file.relative_to(root).as_posix(): file.read_bytes()
                                  for file in root.rglob("*") if file.is_file()}, before)

    def test_external_ps4_upload_keeps_each_supported_pair_naming_style(self):
        self.check_ps4_aliases("external")

    def test_legacy_ps4_upload_keeps_each_supported_pair_naming_style(self):
        self.check_ps4_aliases("legacy")

    # Function = PS4 Rejection Check
    def check_invalid_ps4_uploads(self, route):
        image, key = b"\x01" + bytes(127), b"pfsSKKey" + bytes(88)
        cases = [
            ({"DATA": image, "sdimg_DATA": image, "DATA.bin": key}, "share a matching"),
            ({"sdimg_DATA": image, "DATA.bin": key, "sdimg_DATA.bin": key}, "ambiguous matching"),
            ({"DATA": image, "DATA.bin": key, "OTHER.bin": key}, "no matching save image"),
            ({"sdimg_DATA": image}, "missing its matching"),
        ]
        for index, (payloads, message) in enumerate(cases):
            with self.subTest(route=route, message=message):
                root, options, before = self.ps4_input(route, f"{route}-invalid-{index}", payloads)
                output = self.output(f"{route}-invalid-stage-{index}")
                output.parent.mkdir()
                output.write_bytes(b"keep existing database")
                existing = output.with_suffix(".manifest.json")
                existing.write_bytes(b"keep existing manifest")
                with self.assertRaisesRegex(ValueError, message):
                    create_console_metadata(output, USER, root, self.handle, **options)
                self.assertEqual({file.name: file.read_bytes() for file in output.parent.iterdir()}, {
                    output.name: b"keep existing database", existing.name: b"keep existing manifest"})
                self.assertEqual({file.relative_to(root).as_posix(): file.read_bytes()
                                  for file in root.rglob("*") if file.is_file()}, before)

    def test_external_ps4_upload_rejects_ambiguous_pairs_before_changing_outputs(self):
        self.check_invalid_ps4_uploads("external")

    def test_legacy_ps4_upload_rejects_ambiguous_pairs_before_changing_outputs(self):
        self.check_invalid_ps4_uploads("legacy")

    def test_external_cli_keeps_exact_profile_and_stage_copies(self):
        output = self.output()
        result = subprocess.run([
            sys.executable, "-m", "poc.dt_metadata", "--console-manifest", str(self.handle / "manifest.json"),
            "--assets", str(self.external), "--user-id", USER, "--external-image", str(self.external),
            "--title-id", TITLE, "--external-account-id", ACCOUNT, "--output", str(output),
        ], cwd=Path(__file__).resolve().parent.parent, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        with closing(sqlite3.connect(output)) as db:
            self.assertEqual(db.execute("SELECT user_id,uuid,account_id FROM user_info_tbl").fetchone(),
                             (int(USER, 16), ACCOUNT, int(ACCOUNT, 16)))
        registry = json.loads(output.with_name("user-registry.json").read_text())
        self.assertEqual(registry, {USER: {"0x8c0": "4a5000"}})
        self.assertEqual((self.external / "sdimg_DATA").read_bytes(), b"encrypted-data")
        self.assertFalse(list(self.external.glob("manifest.json")))

    def test_known_external_owner_cannot_be_relabelled(self):
        output = self.output()
        with self.assertRaisesRegex(ValueError, "another PSN account.*resign"):
            create_console_metadata(output, USER, self.external, self.handle,
                                    external_image=self.external, title_id=TITLE,
                                    external_account_id="0807060504030201")
        self.assertFalse(output.parent.exists())

    def test_account_mapping_must_match_the_retained_user_row(self):
        document = load_console_manifest(self.handle)
        document["users"][USER]["accountId"] = "0807060504030201"
        write_console_manifest(self.handle, document)
        with self.assertRaisesRegex(ValueError, "mismatched"):
            create_console_metadata(self.output(), USER, self.external, self.handle,
                                    external_image=self.external, title_id=TITLE)

    def test_copy_failure_removes_its_stage_without_touching_originals(self):
        second = self.external / "sdimg_SECOND"
        second.write_bytes(b"companion")
        output = self.output()
        original = shutil.copyfile

        def fail_second(source, destination, *args, **kwargs):
            if Path(source).name == "sdimg_SECOND":
                raise OSError("copy failed")
            return original(source, destination, *args, **kwargs)

        with patch("poc.dt_console_upload.shutil.copyfile", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "copy failed"):
                create_console_metadata(output, USER, self.external, self.handle,
                                        external_image=self.external, title_id=TITLE)
        self.assertFalse(output.exists())
        self.assertEqual(list(output.parent.iterdir()), [])
        self.assertEqual(second.read_bytes(), b"companion")

    def test_changed_source_rejects_the_staged_snapshot(self):
        output = self.output()
        original = shutil.copyfile

        def change_after_copy(source, destination, *args, **kwargs):
            result = original(source, destination, *args, **kwargs)
            if Path(source) == self.external / "sdimg_DATA":
                Path(source).write_bytes(b"changed during copy")
            return result

        with patch("poc.dt_console_upload.shutil.copyfile", side_effect=change_after_copy):
            with self.assertRaisesRegex(ValueError, "changed while preparing"):
                create_console_metadata(output, USER, self.external, self.handle,
                                        external_image=self.external, title_id=TITLE)
        self.assertEqual(list(output.parent.iterdir()), [])

    def test_legacy_library_restores_to_same_account_with_another_local_id(self):
        assets = self.root / "legacy"
        output = assets / "Transfer-Metadata/metadata.db"
        source_user = "aabbccdd"
        with closing(sqlite3.connect(self.source_db)) as db, db:
            db.execute("UPDATE user_info_tbl SET user_id=?", (int(source_user, 16),))
        create_external_save(output, source_user, TITLE, self.external, assets,
                             source_metadata=self.source_db)
        destination = self.output()
        create_console_metadata(destination, USER, assets, self.handle, entry_ids=[0x10000])
        with closing(sqlite3.connect(destination)) as db:
            row = db.execute("SELECT path FROM dir_entry_info_tbl").fetchone()
        self.assertEqual(row, (f"/user/home/{USER}/savedata_prospero/{TITLE}/",))
        self.assertTrue(output.is_file())

    def test_nested_files_are_not_guessed_as_encrypted_payloads(self):
        for folder, content in [("slot-a", b"first"), ("slot-b", b"second")]:
            selected = self.root / "library/Saves" / ACCOUNT / TITLE / folder / "data"
            selected.parent.mkdir(parents=True, exist_ok=True)
            selected.write_bytes(content)
        entry_id = stable_save_id(ACCOUNT, TITLE, "savedata_prospero")
        with self.assertRaisesRegex(ValueError, "missing|incomplete"):
            create_console_metadata(self.output(), USER, self.handle, self.handle, entry_ids=[entry_id])

    def test_guided_replaces_only_supplied_slots_and_restores_the_rest_from_backup(self):
        for title, save_type in ((TITLE, "savedata_prospero"), ("CUSA12345", "savedata")):
            ps4 = save_type == "savedata"
            original = self.root / "library/Saves" / ACCOUNT / title
            original.mkdir(parents=True)
            before = {f"sdimg_SLOT{i}": f"original {i}".encode() for i in range(3)}
            if ps4:
                before.update({f"sdimg_SLOT{i}.bin": f"original key {i}".encode() for i in range(3)})
            for name, content in before.items():
                (original / name).write_bytes(content)

            for indices in ((1,), (0, 2), (1, 3)):
                with self.subTest(title=title, indices=indices):
                    label = f"{title}-{''.join(map(str, indices))}"
                    replacement = self.root / f"incoming-{label}"
                    replacement.mkdir()
                    expected = dict(before)
                    for index in indices:
                        image = f"slot{index}" if ps4 else f"sdimg_slot{index}"
                        contents = f"replacement {index}".encode()
                        (replacement / image).write_bytes(contents)
                        expected[f"sdimg_SLOT{index}" if index < 3 else image] = contents
                        if ps4:
                            companion = f"{image}.bin"
                            key = f"replacement key {index}".encode()
                            (replacement / companion).write_bytes(key)
                            expected[f"sdimg_SLOT{index}.bin" if index < 3 else companion] = key

                    output = self.output(f"upload-{label}")
                    subprocess.run([
                        sys.executable, "-m", "poc.dt_metadata", "--output", str(output), "--user-id", USER,
                        "--assets", str(original.parent.parent), "--console-manifest", str(self.handle),
                        "--external-image", str(replacement), "--title-id", title, "--external-account-id", ACCOUNT,
                        "--entry-id", str(stable_save_id(ACCOUNT, title, save_type)),
                    ], check=True, capture_output=True)
                    manifest = json.loads(output.with_suffix(".manifest.json").read_text())
                    files = next(iter(manifest.values()))["files"]
                    self.assertEqual({item["file"] for item in files}, set(expected))
                    stage = output.parent / "assets/Saves" / USER / title
                    self.assertEqual({item.name: item.read_bytes() for item in stage.iterdir()}, expected)
                    self.assertEqual({item.name: item.read_bytes() for item in original.iterdir()}, before)


if __name__ == "__main__":
    unittest.main()
