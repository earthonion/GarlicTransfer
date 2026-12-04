"""Validate an installed/relocated DMG application without system Python packages."""
import argparse
from pathlib import Path
import subprocess


CHECK = r"""
import json, pathlib, platform, sys
resources = pathlib.Path(sys.argv[1]).resolve()
root = resources / 'python' / sys.argv[2]
assert sys.version_info >= (3, 10), sys.version
assert pathlib.Path(sys.prefix).resolve().is_relative_to(root), sys.prefix
expected = 'arm64' if sys.argv[2] == 'arm64' else 'x86_64'
assert platform.machine() == expected, platform.machine()
sys.path.insert(0, str(resources))
import cffi, cryptography, psutil
for package in (cffi, cryptography, psutil):
    assert pathlib.Path(package.__file__).resolve().is_relative_to(root), package.__file__
from cryptography.hazmat.primitives import cmac
from cryptography.hazmat.primitives.ciphers import algorithms
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
mac = cmac.CMAC(algorithms.AES(bytes(16)))
mac.update(b'GarlicTransfer')
assert len(mac.finalize()) == 16
aes = AESGCM(bytes(16))
encrypted = aes.encrypt(bytes(12), b'GarlicTransfer', None)
assert aes.decrypt(bytes(12), encrypted, None) == b'GarlicTransfer'
interfaces = psutil.net_if_addrs()
from poc import dt_pair, dt_source, dt_backend, dt_download, dt_save_editor
print(json.dumps({'python': sys.version.split()[0], 'architecture': platform.machine(),
                  'cryptography': cryptography.__version__, 'psutil': psutil.__version__,
                  'adapters': len(interfaces), 'backend': 'OK'}))
"""


def verify(app, arch):
    resources = app.resolve() / "Contents" / "Resources"
    for architecture in ("arm64", "x64"):
        if not (resources / "python" / architecture / "bin" / "python3").is_file():
            raise FileNotFoundError(f"The DMG application is missing its {architecture} Python")
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
    python = resources / "python" / arch / "bin" / "python3"
    # Isolated mode ignores the runner's Python, user site-packages and Python
    # environment variables. -B also keeps the signed app bundle unmodified.
    subprocess.run([str(python), "-I", "-B", "-c", CHECK, str(resources), arch], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument("--arch", choices=("arm64", "x64"), required=True)
    arguments = parser.parse_args()
    verify(arguments.app, arguments.arch)
