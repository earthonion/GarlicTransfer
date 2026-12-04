const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pairingPrefixPath, existingPairingPrefix, pairingInfo, forgetPairings } = require('../electron/pairing_store.cjs');

const consoleIdentity = { hostId: 'a1b2c3d4e5f6', systemVersion: '14220000' };

test('pairing is isolated by console and firmware and requires a 32-byte file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-pair-test-'));
  try {
    const file = pairingPrefixPath(root, consoleIdentity);
    assert.equal(existingPairingPrefix(root, consoleIdentity), null);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(31));
    assert.equal(existingPairingPrefix(root, consoleIdentity), null);
    fs.writeFileSync(file, Buffer.alloc(32));
    assert.equal(existingPairingPrefix(root, consoleIdentity), file);
    assert.equal(existingPairingPrefix(root, { ...consoleIdentity, systemVersion: '14230000' }), null);
    assert.equal(existingPairingPrefix(root, { ...consoleIdentity, hostId: '000000000001' }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('untrusted console identifiers cannot escape the pairing directory', () => {
  const root = os.tmpdir();
  assert.throws(() => pairingPrefixPath(root, { ...consoleIdentity, hostId: '../elsewhere' }));
  assert.throws(() => pairingPrefixPath(root, { ...consoleIdentity, systemVersion: '../firmware' }));
});

// Function = Forget Pairing Fixture
function forgetFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-forget-pair-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (identity, size = 32) => {
    const file = pairingPrefixPath(root, identity);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(size, 0x42));
    return file;
  };
  return { root, put };
}

test('forget removes one console across all firmware versions while keeping other files and consoles', t => {
  const f = forgetFixture(t), other = { ...consoleIdentity, hostId: '000000000002' };
  const current = f.put(consoleIdentity), previous = f.put({ ...consoleIdentity, systemVersion: '13600000' }, 3);
  const kept = f.put(other), note = path.join(path.dirname(current), 'keep.txt');
  fs.writeFileSync(note, 'keep this file');
  const malformed = path.join(f.root, 'pairings', `${consoleIdentity.hostId.toUpperCase()}-13600000-extra`);
  fs.mkdirSync(malformed); fs.writeFileSync(path.join(malformed, 'pairing-prefix.bin'), Buffer.alloc(32));
  assert.equal(forgetPairings(f.root, { ...consoleIdentity, hostId: consoleIdentity.hostId.toUpperCase() }), 2);
  assert.equal(fs.existsSync(current), false); assert.equal(fs.existsSync(previous), false);
  assert.equal(fs.readFileSync(note, 'utf8'), 'keep this file');
  assert.equal(fs.statSync(kept).size, 32);
  assert.equal(fs.statSync(path.join(malformed, 'pairing-prefix.bin')).size, 32);
  assert.deepEqual(pairingInfo(f.root, consoleIdentity), { status: 'unpaired' });
  assert.equal(forgetPairings(f.root, consoleIdentity), 0);
});

test('forget handles missing storage without creating folders and rejects malformed identities', t => {
  const f = forgetFixture(t), missing = path.join(f.root, 'missing');
  assert.equal(forgetPairings(missing, consoleIdentity), 0);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(forgetPairings(f.root, consoleIdentity), 0);
  assert.equal(fs.existsSync(path.join(f.root, 'pairings')), false);
  for (const identity of [undefined, null, {}, { ...consoleIdentity, hostId: '../elsewhere' },
    { ...consoleIdentity, hostId: consoleIdentity.hostId + '\n' },
    { ...consoleIdentity, systemVersion: consoleIdentity.systemVersion + '\n' },
    { ...consoleIdentity, systemVersion: '14.22' }]) {
    assert.throws(() => forgetPairings(missing, identity));
  }
  assert.equal(fs.existsSync(missing), false);
});

test('forget preflights every credential before deleting any of them', t => {
  const f = forgetFixture(t), kept = f.put(consoleIdentity);
  const invalid = pairingPrefixPath(f.root, { ...consoleIdentity, systemVersion: '13600000' });
  fs.mkdirSync(invalid, { recursive: true });
  assert.throws(() => forgetPairings(f.root, consoleIdentity), /normal file/);
  assert.equal(fs.statSync(kept).size, 32);
  assert.equal(fs.statSync(invalid).isDirectory(), true);
});

for (const linked of ['prefix', 'console-folder', 'pairings-folder', 'storage-root']) {
  test(`forget refuses a linked ${linked} without changing its target`, t => {
    const f = forgetFixture(t), outside = path.join(f.root, 'outside');
    const root = linked === 'storage-root' ? path.join(f.root, 'linked') : path.join(f.root, 'app');
    fs.mkdirSync(outside); fs.mkdirSync(path.join(outside, 'pairings'), { recursive: true });
    const externalFile = pairingPrefixPath(outside, consoleIdentity);
    fs.mkdirSync(path.dirname(externalFile), { recursive: true }); fs.writeFileSync(externalFile, Buffer.alloc(32, 0x37));
    const current = pairingPrefixPath(root, consoleIdentity);
    let selected, target, type = process.platform === 'win32' ? 'junction' : 'dir';
    if (linked === 'storage-root') { selected = root; target = outside; }
    else if (linked === 'pairings-folder') { fs.mkdirSync(root); selected = path.join(root, 'pairings'); target = path.join(outside, 'pairings'); }
    else if (linked === 'console-folder') { fs.mkdirSync(path.join(root, 'pairings'), { recursive: true }); selected = path.dirname(current); target = path.dirname(externalFile); }
    else { fs.mkdirSync(path.dirname(current), { recursive: true }); selected = current; target = externalFile; type = 'file'; }
    try { fs.symlinkSync(target, selected, type); }
    catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('Symbolic links are not available.'); return; } throw error; }
    assert.throws(() => forgetPairings(root, consoleIdentity), /normal folder|normal file/);
    assert.deepEqual(fs.readFileSync(externalFile), Buffer.alloc(32, 0x37));
  });
}

test('pairing UI uses instructions and a green paired state without account ID or USB controls', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'electron', 'index.html'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'electron', 'renderer.js'), 'utf8');
  const style = fs.readFileSync(path.join(root, 'electron', 'style.css'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
  assert.match(html, /id="pairingModal"/);
  assert.match(html, /GarlicTransfer Pairing/);
  assert.doesNotMatch(html, /accountId|findAccountIdBtn/);
  assert.match(renderer, /event\.type === 'pairingStarted'/);
  assert.match(renderer, /event\.type === 'paired'[\s\S]*?hidePairingModal\(\)[\s\S]*?refreshLocatorPairing\(\)/);
  assert.match(style, /\.console-locator-pairing\[data-pairing="paired"\]\s*\{[^}]*var\(--success\)/i);
  assert.doesNotMatch(main, /dialog:account-id|accountIdFromBackupDirectory/);
});

test('upload button opens dismissible console instructions', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'electron', 'index.html'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'electron', 'renderer.js'), 'utf8');
  assert.match(html, /id="confirmUploadBtn"[^>]*>Upload<\/button>/);
  assert.match(html, /id="uploadModal"[\s\S]*?If replacing an existing save, delete it on the PS5[\s\S]*?GarlicTransfer[\s\S]*?import the data/);
  assert.doesNotMatch(html, /Delete selected original saves and start upload/);
  assert.match(renderer, /activeTransfer = 'upload';\s*showUploadModal\(\);/);
  assert.match(renderer, /uploadModalCloseBtn\.addEventListener\('click', hideUploadModal\)/);
});
