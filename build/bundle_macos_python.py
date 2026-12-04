"""Prepare both portable Python runtimes for the universal macOS application."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request


ROOT = Path(__file__).resolve().parent.parent
RELEASE = "20261201"
PYTHON_VERSION = "3.12.16"
# Immutable python-build-standalone release assets and their published digests.
# https://github.com/astral-sh/python-build-standalone/releases/tag/20261201
RUNTIMES = {
    "arm64": ("aarch64-apple-darwin", "macosx_11_0_arm64",
              "36a3944fac60849b70a557f7b3ae6bbe71ffd8776a903b836e9517067de83f65"),
    "x64": ("x86_64-apple-darwin", "macosx_10_15_x86_64",
            "67787e702e1deee0e5b718668371b122ae3df669298890c47a5a1b03874b1607"),
}


def verify_archive(archive, expected):
    with archive.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != expected:
        raise ValueError(f"Python archive checksum mismatch: {archive.name}")


def install_dependencies(runtime, platform_tag, requirements):
    # Use the build interpreter to install matching wheels for BOTH target
    # architectures. No Rosetta or target interpreter execution is required.
    subprocess.run([
        sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
        "--only-binary=:all:", "--implementation", "cp", "--python-version", "3.12",
        "--abi", "cp312", "--platform", platform_tag, "--no-compile",
        "--target", str(runtime / "lib" / "python3.12" / "site-packages"),
        "-r", str(requirements),
    ], check=True)


def bundle():
    output = ROOT / "build" / "macos-python"
    if output.exists():
        raise FileExistsError(f"Use a clean build directory; Python bundle already exists: {output}")
    with tempfile.TemporaryDirectory(prefix="garlic-macos-python-") as temporary:
        staging = Path(temporary)
        prepared = staging / "runtimes"
        prepared.mkdir()
        for arch, (triple, platform_tag, checksum) in RUNTIMES.items():
            filename = f"cpython-{PYTHON_VERSION}%2B{RELEASE}-{triple}-install_only_stripped.tar.gz"
            url = f"https://github.com/astral-sh/python-build-standalone/releases/download/{RELEASE}/{filename}"
            archive = staging / f"{arch}.tar.gz"
            print(f"Downloading portable Python {PYTHON_VERSION} for {arch}", flush=True)
            with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as target:
                shutil.copyfileobj(response, target)
            verify_archive(archive, checksum)
            extracted = staging / arch
            extracted.mkdir()
            with tarfile.open(archive, "r:gz") as source:
                source.extractall(extracted, filter="data")
            runtime = extracted / "python"
            if not (runtime / "bin" / "python3").is_file():
                raise FileNotFoundError(f"Portable Python executable is missing for {arch}")
            install_dependencies(runtime, platform_tag, ROOT / "requirements.txt")
            shutil.move(str(runtime), prepared / arch)
        (prepared / "runtime.json").write_text(json.dumps({
            "python": PYTHON_VERSION, "release": RELEASE, "architectures": list(RUNTIMES),
        }, indent=2) + "\n", encoding="utf-8")
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(prepared), output)
    print(f"Portable macOS runtimes ready: {output}")


if __name__ == "__main__":
    bundle()
