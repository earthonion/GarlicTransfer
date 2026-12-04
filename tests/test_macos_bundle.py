import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "build" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bundle = load("bundle_macos_python")
smoke = load("verify_macos_bundle")


class MacRuntimeBundleTests(unittest.TestCase):
    def test_downloaded_runtime_must_match_its_pinned_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "runtime.tar.gz"
            archive.write_bytes(b"fixture")
            bundle.verify_archive(archive, hashlib.sha256(b"fixture").hexdigest())
            with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                bundle.verify_archive(archive, "0" * 64)

    def test_dependency_installation_targets_each_architecture_instead_of_the_build_environment(self):
        for arch, (_, platform_tag, _) in bundle.RUNTIMES.items():
            with self.subTest(arch=arch), patch.object(bundle.subprocess, "run") as run:
                runtime = Path("portable") / arch
                bundle.install_dependencies(runtime, platform_tag, ROOT / "requirements.txt")
                command = run.call_args.args[0]
                self.assertEqual(command[command.index("--platform") + 1], platform_tag)
                self.assertEqual(command[command.index("--target") + 1], str(runtime / "lib" / "python3.12" / "site-packages"))
                self.assertIn("--only-binary=:all:", command)
                self.assertTrue(run.call_args.kwargs["check"])

    def test_smoke_verification_requires_both_architectures_and_runs_the_selected_one_in_isolation(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / "Relocated App.app"
            for arch in ("arm64", "x64"):
                executable = app / "Contents" / "Resources" / "python" / arch / "bin" / "python3"
                executable.parent.mkdir(parents=True)
                executable.touch()
            with patch.object(smoke.subprocess, "run") as run:
                smoke.verify(app, "x64")
            command = run.call_args.args[0]
            self.assertIn(str(Path("python") / "x64" / "bin" / "python3"), command[0])
            self.assertEqual(command[1:3], ["-I", "-B"])
            compile(command[4], "packaged-python-smoke", "exec")
            self.assertEqual(run.call_args_list[0].args[0][0], "codesign")


if __name__ == "__main__":
    unittest.main()
