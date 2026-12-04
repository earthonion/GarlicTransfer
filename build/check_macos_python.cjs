const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkMacPython(context) {
  const root = path.join(context.packager.projectDir, 'build', 'macos-python');
  for (const arch of ['arm64', 'x64']) {
    const python = path.join(root, arch, 'bin', 'python3');
    if (!fs.existsSync(python)) {
      throw new Error(`Missing portable macOS Python (${arch}). Run python3 build/bundle_macos_python.py before packaging.`);
    }
    const site = path.join(root, arch, 'lib', 'python3.12', 'site-packages');
    for (const name of ['cryptography', 'psutil', 'cffi']) {
      if (!fs.existsSync(path.join(site, name))) throw new Error(`The macOS Python bundle (${arch}) is missing ${name}.`);
    }
  }
};
