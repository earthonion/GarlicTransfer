const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function fixture({ arch = 'arm64', packaged = true, usable = [], existing = [] } = {}) {
  const attempts = [];
  const module = { exports: {} };
  const resources = '/Applications/GarlicTransfer.app/Contents/Resources';
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/paths.cjs'), 'utf8'), {
    module, __dirname: '/workspace/electron',
    process: { platform: 'darwin', arch, resourcesPath: resources },
    require(name) {
      if (name === 'electron') return { app: { isPackaged: packaged, getPath: () => '/user-data' } };
      if (name === 'node:path') return path.posix;
      if (name === 'node:fs') return { existsSync: file => existing.includes(file) };
      if (name === 'node:child_process') return { spawnSync(python, args, options) {
        attempts.push({ python, args, options });
        return { status: usable.includes(python) ? 0 : 1 };
      } };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return { ...module.exports, attempts, resources };
}

for (const arch of ['arm64', 'x64']) {
  test(`a packaged Mac app selects its own ${arch} Python before any system interpreter`, () => {
    const python = `/Applications/GarlicTransfer.app/Contents/Resources/python/${arch}/bin/python3`;
    const f = fixture({ arch, existing: [python], usable: [python, '/opt/homebrew/bin/python3'] });
    assert.equal(f.pythonBin(), python);
    assert.equal(f.attempts.length, 1);
    assert.match(f.attempts[0].args[1], /sys\.version_info >= \(3, 10\)/);
    assert.match(f.attempts[0].args[1], /import cryptography, psutil/);
    assert.match(f.attempts[0].args[1], /net_if_addrs/);
    assert.equal(f.pythonBin(), python);
    assert.equal(f.attempts.length, 1, 'cache a working interpreter');
  });
}

test('macOS retains legacy bundled Python support', () => {
  const python = '/Applications/GarlicTransfer.app/Contents/Resources/python/bin/python3';
  const f = fixture({ existing: [python], usable: [python] });
  assert.equal(f.pythonBin(), python);
  assert.equal(f.attempts.length, 1);
});
