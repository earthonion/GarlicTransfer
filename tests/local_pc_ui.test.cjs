const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const sourceRoot = path.join(__dirname, '..');
const owner = '0011223344556677';
const otherOwner = '8899aabbccddeeff';
const otherId = `${otherOwner}/PPSA54321`;
const firstId = `${owner}/PPSA12345`;
const plain = (value) => JSON.parse(JSON.stringify(value));
const pause = () => new Promise((resolve) => setTimeout(resolve, 15));

// Function Test Console
async function discoverConsole(document) {
  document.getElementById('discoverBtn').click();
  await until(() => document.querySelector('#consoleLocatorRows input[data-role="ofw"][value="192.168.0.125"]'), 'The discovered fixture PS5 was unavailable as an OFW target');
  document.querySelector('#consoleLocatorRows input[data-role="ofw"][value="192.168.0.125"]').click();
  await until(() => document.getElementById('consoleSelect').value === '192.168.0.125', 'The OFW target was not selected');
}

// Function Test Inventory
function inventory(root = '/pc/Saves', active = true) {
  return {
    root, active, warnings: [],
    users: [{ id: owner, name: 'PC user' }, { id: otherOwner, name: 'Second account' }],
    entries: [
      { id: firstId, owner, accountId: owner, storage: true, kind: 'save', downloaded: true, title: 'PPSA12345', name: 'PC Adventure', localSource: 'pc', files: [
        { file: 'sdimg_DATA', path: `${firstId}/sdimg_DATA`, size: 4096, sha256: '' },
        { file: 'sdimg_sce_sdmemory', path: `${firstId}/sdimg_sce_sdmemory`, size: 1024, sha256: '' },
      ] },
      { id: otherId, owner: otherOwner, accountId: otherOwner, storage: true, kind: 'save', downloaded: true, title: 'PPSA54321', name: 'PC Racing', localSource: 'pc', files: [
        { file: 'sdimg_OTHER', path: `${otherId}/sdimg_OTHER`, size: 2048, sha256: '' },
      ] },
    ],
  };
}

// Function Test Wait
async function until(condition, message) {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(message);
    await pause();
  }
}

// Function Test Idle
async function idle(context) {
  await until(() => !context.document.getElementById('refreshMySavesBtn').disabled, 'Local save operation did not finish');
}

// Function Test App
async function app({ profiles = true, active = true, folder = '/pc/Saves', profilesError = false } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(sourceRoot, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(sourceRoot, 'electron/index.html')}`,
    runScripts: 'dangerously', resources: 'usable', virtualConsole,
    beforeParse(window) {
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      window.cmpFixture.settings.output = '/pc'; window.cmpFixture.settings.assets = '/pc/Saves';
      const savedProfiles = window.saveTransfer.localProfiles;
      window.saveTransfer.localProfiles = async root => ({ profiles: (await savedProfiles(root)).profiles.map(profile => ({ ...profile, path: profile.path.replace('/profiles', '/pc') })) });
      const loader = require('../electron/skins.cjs');
      const bundled = path.join(sourceRoot, 'electron/skins');
      window.saveTransfer.getSkins = async () => loader.loadSkins(bundled, '/nonexistent');
      window.saveTransfer.getSkinMascot = async (id) => loader.getSkinMascot(bundled, '/nonexistent', id);
      window.saveTransfer.openSkinsFolder = async () => '/Skins';
      if (!profiles) window.saveTransfer.localProfiles = async () => ({ profiles: [] });
      if (profilesError) window.saveTransfer.localProfiles = async () => { throw new Error('test transfer profile unavailable'); };
      const data = inventory(folder, active);
      if (!folder) { data.entries = []; data.users = []; }
      const pc = window.pcFixture = {
        state: data,
        calls: { state: 0, inventory: 0, choose: 0, active: [], prepare: [], files: [], backups: [], jobs: [], encrypt: [], writes: [], temporaryRelease: [], stageRelease: [] },
      };
      window.saveTransfer.storageState = async () => { pc.calls.state++; pc.state.root = `${window.cmpFixture.settings.output}/Saves`; return plain({ root: pc.state.root, libraryRoot: window.cmpFixture.settings.output, warnings: pc.state.warnings }); };
      window.saveTransfer.storageInventory = async () => { pc.calls.inventory++; pc.state.root = `${window.cmpFixture.settings.output}/Saves`; return plain(pc.state); };
      window.saveTransfer.discover = async () => [{ type: 'PS5', host: '192.168.0.125', hostId: 'AABBCCDDEEFF', firmware: '13600000', name: 'Receiver' }];
      window.cmpFixture.users[0].accountId = owner; window.cmpFixture.users[1].accountId = otherOwner;
      window.saveTransfer.inventory = async request => ({ entries: request?.storage ? plain(pc.state.entries) : window.cmpFixture.entries, users: window.cmpFixture.users });
      window.saveEditor.releaseTemporary = async id => { pc.calls.temporaryRelease.push(id); return true; };
      window.saveTransfer.importLocalSave = async (value) => {
        window.cmpFixture.calls.imports.push(value);
        return { backup: '/app/backups/old-save' };
      };
      window.saveEditor.localFile = async (value) => {
        pc.calls.files.push(plain(value));
        return [`${pc.state.root}/${value.entryId}/${value.filename}`];
      };
      const info = { root: '/app/workspace', titleId: 'PPSA12345', accountId: owner, files: [{ path: 'DATA/save.dat', size: 8, protected: false }] };
      window.saveEditor.chooseOutput = async () => '/exports/resigned.zip';
      window.saveEditor.run = async (value) => {
        pc.calls.jobs.push(plain(value));
        return value.operation === 'decrypt'
          ? { workspace: '/app/workspace', archivePath: '/app/decrypted.zip', info: plain(info), temporaryId: `workspace-${pc.calls.jobs.length}` }
          : { output: value.output };
      };
      window.saveEditor.read = async () => ({ data: Buffer.from('original').toString('base64') });
      window.saveEditor.write = async (value) => { pc.calls.writes.push(plain(value)); return plain(info); };
      window.saveEditor.backupLocal = async (value) => { pc.calls.backups.push(plain(value)); return '/app/backups/old-save'; };
      window.saveEditor.encryptLocal = async (value) => {
        pc.calls.encrypt.push(plain(value));
        return { output: '/app/encrypted/sdimg_DATA', archivePath: '/app/encrypted.zip', temporaryId: `replacement-${pc.calls.encrypt.length}` };
      };
    },
  });
  await new Promise((resolve) => dom.window.addEventListener('load', resolve, { once: true }));
  await pause();
  assert.deepEqual(errors, []);
  return { dom, window: dom.window, document: dom.window.document, errors, pc: dom.window.pcFixture };
}

// Function Test Library
async function openLibrary(context) {
  context.document.querySelector('[data-page="library"]').click();
  await until(() => context.pc.calls.inventory > 0, 'Save storage was not scanned');
  await idle(context);
}

// Function Test Save Selection
async function selectFirstFile(context) {
  await until(() => context.document.querySelector('#cmpLibraryTree .cmp-file-open'), 'No PC save file was rendered');
  context.document.querySelector('#cmpLibraryTree .cmp-file-open').click();
  await until(() => !context.document.getElementById('selectedSavePanel').hidden, 'PC save was not selected');
}

// Function Test Editor
async function openTextEditorFile(context) {
  const row = context.document.querySelector('#workspaceFiles tr[data-file-path]');
  assert.ok(row, 'No decrypted workspace file was rendered');
  row.dispatchEvent(new context.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  await until(() => !context.document.getElementById('fileEditorPanel').hidden, 'Workspace file editor did not open');
  const mode = context.document.getElementById('editorMode');
  mode.value = 'text';
  mode.dispatchEvent(new context.window.Event('change'));
}

test('Save storage is available without a console profile and filters its accounts', async () => {
  const context = await app({ profiles: false, active: false });
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context); await idle(context);
    assert.equal(document.getElementById('localConsoleSelect'), null);
    assert.equal(document.getElementById('localLibrarySelector'), null);
    assert.equal(document.getElementById('chooseLocalPcFolderBtn'), null);
    assert.equal(document.getElementById('localPcFolderLabel'), null);
    assert.equal(document.querySelectorAll('#cmpLibraryTree .cmp-file-open').length, 3);
    assert.equal(document.getElementById('assets').value, '/pc/Saves');
    const users = document.getElementById('localUserSelect');
    assert.ok([...users.options].some(option => option.value === otherOwner));
    users.value = otherOwner; users.dispatchEvent(new window.Event('change'));
    await until(() => document.querySelectorAll('#cmpLibraryTree .cmp-file-open').length === 1, 'Storage account filter was not applied');
    assert.ok(document.getElementById('cmpLibraryTree').textContent.includes('sdimg_OTHER'));
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('storage browsing does not query retired console profiles', async () => {
  const context = await app({ profilesError: true });
  try {
    await openLibrary(context);
    await idle(context);
    assert.equal(context.document.getElementById('localConsoleSelect'), null);
    assert.ok(context.document.getElementById('cmpLibraryTree').textContent.includes('PC Adventure'));
    assert.doesNotMatch(context.document.getElementById('mySavesLog').textContent, /test transfer profile unavailable/);
    assert.deepEqual(context.errors, []);
  } finally { context.dom.window.close(); }
});

test('Save storage is the only browser source and legacy paths are hidden', async () => {
  const context = await app({ active: false });
  const { dom, document, pc, errors } = context;
  try {
    await openLibrary(context);
    assert.match(document.getElementById('cmpLibraryTree').textContent, /PC Adventure/);
    assert.equal(document.getElementById('localConsoleSelect'), null);
    assert.equal(document.getElementById('legacyTransferPaths'), null);
    for (const id of ['output', 'metadata', 'assets']) assert.equal(document.getElementById(id).type, 'hidden');
    assert.equal(document.querySelector('[data-action="assets"]'), null);
    assert.equal(document.getElementById('assets').value, '/pc/Saves');
    assert.deepEqual(pc.calls.active, []);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('canceling Save storage selection keeps the previous inventory', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context); await idle(context);
    const original = document.getElementById('cmpLibraryTree').textContent;
    let choices = 0;
    window.saveTransfer.chooseOutput = async () => { choices++; return null; };
    document.getElementById('chooseSaveStorageBtn').click();
    await until(() => choices === 1 && !document.getElementById('chooseSaveStorageBtn').disabled, 'Storage selection did not settle');
    assert.equal(document.getElementById('cmpLibraryTree').textContent, original);
    assert.equal(document.getElementById('saveStorageRoot').value, '/pc');
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('a failed scan after changing storage clears the previous library rows', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    window.saveTransfer.chooseOutput = async () => '/new-library';
    window.saveTransfer.storageInventory = async () => { throw new Error('Storage scan unavailable'); };
    document.getElementById('chooseSaveStorageBtn').click();
    await until(() => window.cmpFixture.settings.output === '/new-library'
      && !document.getElementById('chooseSaveStorageBtn').disabled, 'Storage change did not finish');
    assert.equal(document.querySelectorAll('#cmpLibraryTree .cmp-file-open').length, 0);
    assert.equal(document.querySelectorAll('#classicLibraryTree .cmp-file-open').length, 0);
    assert.equal(document.getElementById('selectedSavePanel').hidden, true);
    assert.equal(document.getElementById('saveStorageRoot').value, '/new-library');
    assert.match(document.getElementById('mySavesStatus').textContent, /Storage scan unavailable/);
    assert.deepEqual(context.errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('Local PC files remain usable in Garlic Classic', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc, errors } = context;
  try {
    await openLibrary(context);
    await until(() => document.getElementById('cmpLibraryTree').textContent.includes('PC Adventure'), 'PC inventory was not loaded');
    const layout = document.getElementById('uiLayout');
    layout.value = 'classic'; layout.dispatchEvent(new window.Event('change'));
    await until(() => document.querySelector('#classicLibraryTree .cmp-file-open'), 'Classic PC files were not rendered');
    document.querySelector('#classicLibraryTree .cmp-file-open').click();
    await idle(context);
    document.getElementById('mySaveDecryptBtn').click();
    await until(() => pc.calls.files.length === 1, 'Classic PC decryption was not requested');
    await idle(context);
    assert.equal(pc.calls.files[0].localSource, 'pc');
    assert.equal(document.getElementById('localConsoleSelect'), null);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('Classic Local PC context menus open by keyboard and mouse and export the chosen file', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context);
    const layout = document.getElementById('uiLayout');
    layout.value = 'classic'; layout.dispatchEvent(new window.Event('change'));
    await until(() => document.querySelector('#classicLibraryTree .cmp-file'), 'Classic PC files were not rendered');
    const file = document.querySelector('#classicLibraryTree .cmp-file');
    file.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    assert.equal(document.querySelectorAll('.cmp-context button').length, 7);
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    file.getBoundingClientRect = () => ({ left: 100, bottom: 120 });
    file.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    const menu = document.querySelector('.cmp-context');
    assert.ok(menu);
    assert.equal(menu.style.left, '120px');
    assert.equal(menu.style.top, '120px');
    assert.equal(menu.querySelectorAll('button').length, 7);
    [...menu.querySelectorAll('button')].find((button) => button.textContent === 'Export').click();
    await until(() => window.cmpFixture.calls.exports.length === 1, 'Keyboard PC export was not requested');
    await idle(context);
    assert.equal(window.cmpFixture.calls.exports[0].localSource, 'pc');
    assert.equal(window.cmpFixture.calls.exports[0].filename, 'sdimg_DATA');
    assert.equal(document.querySelector('.cmp-context'), null);
    const other = [...document.querySelectorAll('#classicLibraryTree .cmp-file')].find((row) => row.textContent.includes('sdimg_sce_sdmemory'));
    other.dispatchEvent(new window.MouseEvent('contextmenu', { clientX: 200, clientY: 180, bubbles: true, cancelable: true }));
    [...document.querySelectorAll('.cmp-context button')].find((button) => button.textContent === 'Export').click();
    await until(() => window.cmpFixture.calls.exports.length === 2, 'Mouse PC export was not requested');
    await idle(context);
    assert.equal(window.cmpFixture.calls.exports[1].filename, 'sdimg_sce_sdmemory');
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

for (const view of ['classic', 'cmp']) {
  test(`${view} Local PC context actions stop when another save selection is canceled`, async () => {
    const context = await app({ profiles: false });
    const { dom, document, window, pc, errors } = context;
    try {
      await openLibrary(context);
      if (view === 'classic') {
        const layout = document.getElementById('uiLayout');
        layout.value = 'classic'; layout.dispatchEvent(new window.Event('change'));
        await until(() => document.querySelector('#classicLibraryTree .cmp-file-open'), 'Classic PC files were not rendered');
        document.querySelector('#classicLibraryTree .cmp-file-open').click();
        await idle(context);
      } else await selectFirstFile(context);
      document.getElementById('mySaveDecryptBtn').click();
      await until(() => pc.calls.jobs.some((job) => job.operation === 'decrypt')
        && document.querySelector('.wizard-panel[data-wizard="2"]').classList.contains('active'), 'First PC save did not decrypt');
      await idle(context);
      document.querySelector('.wizard-panel[data-wizard="2"] [data-go="1"]').click();
      document.querySelector('.wizard-panel[data-wizard="1"] [data-go="0"]').click();
      let prompts = 0;
      window.confirm = () => { prompts++; return false; };
      const target = view === 'classic'
        ? [...document.querySelectorAll('#classicLibraryTree .cmp-file')].find((row) => row.textContent.includes('sdimg_sce_sdmemory'))
        : [...document.querySelectorAll('#cmpLibraryTree .cmp-file')].find((row) => row.textContent.includes('sdimg_sce_sdmemory'));
      assert.ok(target);
      target.dispatchEvent(new window.MouseEvent('contextmenu', { clientX: 30, clientY: 30, bubbles: true, cancelable: true }));
      const selector = '.cmp-context button';
      [...document.querySelectorAll(selector)].find((button) => button.textContent === 'Export').click();
      await pause();
      assert.equal(prompts, 1);
      assert.equal(window.cmpFixture.calls.exports.length, 0);
      assert.ok(document.getElementById('selectedSaveDetails').textContent.includes('sdimg_DATA'));
      assert.equal(document.getElementById('workspacePanel').hidden, false);
      assert.equal(pc.calls.jobs.length, 1);
      if (view === 'classic') {
        target.querySelector('button').click();
        assert.equal(prompts, 2);
        assert.ok(document.getElementById('selectedSaveDetails').textContent.includes('sdimg_DATA'));
      }
      assert.deepEqual(errors, []);
    } finally { await pause(); dom.window.close(); }
  });
}

test('a late inventory cannot replace saves from newly chosen storage', async () => {
  const context = await app();
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context);
    let resolveInventory;
    window.saveTransfer.storageInventory = () => new Promise(resolve => { resolveInventory = resolve; });
    document.dispatchEvent(new window.Event('local-save-replaced'));
    assert.equal(typeof resolveInventory, 'function');
    const replacement = inventory('/new-library/Saves');
    replacement.entries = [replacement.entries[1]];
    window.saveTransfer.storageInventory = async () => plain(replacement);
    window.saveTransfer.chooseOutput = async () => '/new-library';
    document.getElementById('chooseSaveStorageBtn').click();
    await until(() => document.getElementById('saveStorageRoot').value === '/new-library'
      && !document.getElementById('chooseSaveStorageBtn').disabled, 'New Save storage was not loaded');
    const message = document.getElementById('mySavesStatus').textContent;
    resolveInventory(inventory()); await pause();
    assert.equal(document.getElementById('mySavesStatus').textContent, message);
    assert.equal(document.querySelectorAll('#cmpLibraryTree .cmp-file-open').length, 1);
    assert.match(document.getElementById('cmpLibraryTree').textContent, /PC Racing/);
    assert.doesNotMatch(document.getElementById('cmpLibraryTree').textContent, /PC Adventure/);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('a failed replacement refresh reports its error without losing the current saves', async () => {
  const context = await app();
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context);
    window.saveTransfer.storageInventory = async () => { throw new Error('Storage drive unavailable'); };
    document.dispatchEvent(new window.Event('local-save-replaced'));
    await until(() => document.getElementById('mySavesLog').textContent.includes('Storage drive unavailable'), 'Refresh failure was not logged');
    assert.match(document.getElementById('mySavesStatus').textContent, /Could not refresh Save storage: Storage drive unavailable/);
    assert.equal(document.querySelectorAll('#cmpLibraryTree .cmp-file-open').length, 3);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('a late failed replacement refresh preserves the new storage status', async () => {
  const context = await app();
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context);
    let rejectInventory;
    window.saveTransfer.storageInventory = () => new Promise((_resolve, reject) => { rejectInventory = reject; });
    document.dispatchEvent(new window.Event('local-save-replaced'));
    const replacement = inventory('/new-library/Saves');
    replacement.entries = [replacement.entries[1]];
    window.saveTransfer.storageInventory = async () => plain(replacement);
    window.saveTransfer.chooseOutput = async () => '/new-library';
    document.getElementById('chooseSaveStorageBtn').click();
    await until(() => document.getElementById('saveStorageRoot').value === '/new-library'
      && !document.getElementById('chooseSaveStorageBtn').disabled, 'New storage did not finish loading');
    const message = document.getElementById('mySavesStatus').textContent;
    rejectInventory(new Error('Old drive unavailable'));
    await until(() => document.getElementById('mySavesLog').textContent.includes('Old drive unavailable'), 'Late refresh error was not handled');
    assert.equal(document.getElementById('mySavesStatus').textContent, message);
    assert.match(document.getElementById('cmpLibraryTree').textContent, /PC Racing/);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('a completed background refresh preserves a newer save selection message', async () => {
  const context = await app();
  const { dom, document, window, errors } = context;
  try {
    await openLibrary(context);
    let resolveInventory;
    window.saveTransfer.storageInventory = () => new Promise(resolve => { resolveInventory = resolve; });
    document.dispatchEvent(new window.Event('local-save-replaced'));
    await selectFirstFile(context);
    const message = document.getElementById('mySavesStatus').textContent;
    assert.match(message, /sdimg_DATA selected/);
    resolveInventory(inventory()); await pause();
    assert.equal(document.getElementById('mySavesStatus').textContent, message);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('PC decrypt and save-encrypt keep their source context and preserve the workspace during navigation', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc, errors } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click();
    await until(() => pc.calls.jobs.some((job) => job.operation === 'decrypt')
      && document.querySelector('.wizard-panel[data-wizard="2"]').classList.contains('active'), 'PC decryption did not open a workspace');
    await idle(context);
    assert.equal(pc.calls.files[0].localSource, 'pc');
    assert.equal(pc.calls.files[0].entryId, firstId);
    assert.equal(pc.calls.files[0].storageRoot, '/pc/Saves');
    assert.equal(pc.calls.jobs[0].operation, 'decrypt');
    document.querySelector('#workspaceFiles tr[data-file-path]').click();
    await pause();
    assert.equal(document.getElementById('fileEditorPanel').hidden, true, 'Selecting a file should not open its editor');
    assert.equal(document.getElementById('fileEditorDialog').open, false);
    await openTextEditorFile(context);
    await until(() => !document.getElementById('fileEditorPanel').hidden, 'Workspace file did not open');
    assert.equal(document.getElementById('fileEditorDialog').open, true);
    const editor = document.getElementById('fileEditor');
    editor.value = 'edited PC save'; editor.dispatchEvent(new window.Event('input'));
    document.querySelector('[data-page="library"]').click();
    await pause(); await pause();
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(document.getElementById('fileEditor').value, 'edited PC save');
    document.getElementById('saveEncryptFileBtn').click();
    await until(() => window.cmpFixture.calls.imports.length === 1, 'Encrypted PC save was not written back');
    await idle(context);
    assert.ok(document.getElementById('mySavesLog').textContent.includes('/app/backups/old-save'));
    assert.equal(pc.calls.writes.length, 1);
    assert.equal(pc.calls.encrypt.length, 1);
    const replacement = window.cmpFixture.calls.imports[0];
    assert.equal(replacement.localSource, 'pc');
    assert.equal(replacement.entryId, firstId);
    assert.equal(replacement.storageRoot, '/pc/Saves');
    assert.equal(replacement.source, '/app/encrypted/sdimg_DATA');
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('changing the account of a stored save exports a copy without replacing its original account folder', async () => {
  const context = await app({ profiles: false });
  const { dom, document, pc, window } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    document.getElementById('encryptAccountId').value = '1111111111111111';
    document.getElementById('encryptSaveBtn').click();
    await until(() => pc.calls.jobs.some(job => job.operation === 'encrypt'), 'Account-changing encryption did not export');
    await idle(context);
    const encryption = pc.calls.jobs.find(job => job.operation === 'encrypt');
    assert.equal(encryption.accountId, '1111111111111111');
    assert.equal(encryption.output, '/exports/resigned.zip');
    assert.deepEqual(pc.calls.encrypt, []);
    assert.deepEqual(pc.calls.backups, []);
    assert.equal(window.cmpFixture.calls.imports.length, 0);
    assert.equal(pc.state.entries[0].accountId, owner);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('switching PC saves requires closing the previous decrypted workspace before writeback', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc, errors } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click();
    await until(() => pc.calls.jobs.some((job) => job.operation === 'decrypt')
      && document.querySelector('.wizard-panel[data-wizard="2"]').classList.contains('active'), 'First PC save did not decrypt');
    await idle(context);
    await openTextEditorFile(context);
    await until(() => !document.getElementById('fileEditorPanel').hidden, 'First PC editor file did not open');
    await idle(context);
    const editor = document.getElementById('fileEditor');
    editor.value = 'unsaved first-save edits'; editor.dispatchEvent(new window.Event('input'));
    document.querySelector('.wizard-panel[data-wizard="2"] [data-go="1"]').click();
    document.querySelector('.wizard-panel[data-wizard="1"] [data-go="0"]').click();
    const second = [...document.querySelectorAll('#cmpLibraryTree .cmp-file-open')]
      .find((button) => button.textContent.includes('sdimg_OTHER'));
    assert.ok(second);
    const prompts = [];
    window.confirm = (message) => { prompts.push(message); return false; };
    second.click();
    await idle(context);
    assert.equal(prompts.length, 1);
    assert.equal(document.getElementById('selectedSaveName').textContent, 'PC Adventure');
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(editor.value, 'unsaved first-save edits');
    assert.ok(document.querySelector('#cmpLibraryTree .cmp-file-selected').textContent.includes('sdimg_DATA'));
    window.confirm = (message) => { prompts.push(message); return true; };
    second.click();
    await idle(context);
    assert.equal(prompts.length, 2);
    assert.equal(document.getElementById('selectedSaveName').textContent, 'PC Racing');
    assert.equal(document.getElementById('workspacePanel').hidden, true);
    assert.equal(document.getElementById('fileEditorDialog').open, false, 'Switching source saves should close the old file editor');
    assert.equal(document.querySelector('.wizard-panel[data-wizard="2"]').classList.contains('active'), false);
    document.getElementById('encryptSaveBtn').click();
    await idle(context);
    assert.equal(pc.calls.encrypt.length, 0);
    assert.equal(window.cmpFixture.calls.imports.length, 0);
    assert.equal(pc.calls.jobs.length, 1);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('PC export, resign and replacement use the selected PC file', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc, errors } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('saveMoreBtn').click(); document.getElementById('mySaveExportBtn').click();
    await until(() => window.cmpFixture.calls.exports.length === 1, 'PC export was not requested');
    await idle(context);
    assert.equal(window.cmpFixture.calls.exports[0].localSource, 'pc');
    document.getElementById('saveMoreBtn').click(); document.getElementById('mySaveResignBtn').click();
    await until(() => document.getElementById('resignDialog').open && !document.getElementById('confirmResignBtn').disabled, 'Resign account picker did not open');
    document.getElementById('resignAccountSelect').value = '__other__';
    document.getElementById('resignAccountSelect').dispatchEvent(new window.Event('change'));
    document.getElementById('resignAccountId').value = '0000000000000001';
    document.getElementById('resignAccountId').dispatchEvent(new window.Event('input'));
    document.getElementById('confirmResignBtn').click();
    await until(() => pc.calls.jobs.some((job) => job.operation === 'resign'), 'PC resign was not requested');
    await until(() => document.getElementById('readyResignDialog').open, 'Resigned result choices did not open');
    document.getElementById('resignExportBtn').click();
    await until(() => !document.getElementById('readyResignDialog').open, 'Resigned ZIP was not exported');
    await idle(context);
    assert.equal(pc.calls.files.at(-1).localSource, 'pc');
    assert.deepEqual(pc.calls.jobs.at(-1).inputs, [`/pc/Saves/${firstId}/sdimg_DATA`]);
    document.getElementById('saveMoreBtn').click(); document.getElementById('mySaveImportBtn').click();
    await until(() => document.getElementById('importModal').open, 'Replacement confirmation did not open');
    document.getElementById('confirmImportBtn').click();
    await until(() => window.cmpFixture.calls.imports.length === 1, 'PC replacement was not requested');
    await idle(context);
    assert.equal(window.cmpFixture.calls.imports[0].localSource, 'pc');
    assert.equal(window.cmpFixture.calls.imports[0].entryId, firstId);
    assert.equal(document.getElementById('localConsoleSelect'), null);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('Save storage upload keeps its selected key and receiving account', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc, errors } = context;
  try {
    await discoverConsole(document);
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('uploadSaveBtn').click();
    await until(() => !document.getElementById('confirmUploadBtn').hidden, 'Storage upload was not prepared');
    assert.deepEqual([...document.getElementById('uploadSaveSelect').selectedOptions].map(option => option.value), [firstId]);
    assert.equal(document.getElementById('userSelect').value, '11223344');
    assert.deepEqual(pc.calls.prepare, []);
    document.getElementById('confirmUploadBtn').click();
    await until(() => window.cmpFixture.calls.uploads.length === 1, 'Storage upload did not start');
    const upload = window.cmpFixture.calls.uploads[0];
    assert.equal(upload.storage, true);
    assert.equal(upload.storageRoot, '/pc/Saves');
    assert.equal(upload.userId, '11223344');
    assert.deepEqual(Array.from(upload.entryIds), [firstId]);
    assert.equal(upload.externalImage, undefined);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('storage selection continues after receiving console metadata is fetched', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc, errors } = context;
  try {
    await discoverConsole(document);
    await openLibrary(context); await selectFirstFile(context);
    let ready = false;
    window.saveTransfer.inventory = async () => {
      if (!ready) throw new Error('No cached metadata');
      return { entries: plain(pc.state.entries), users: window.cmpFixture.users };
    };
    window.saveTransfer.download = async value => { window.cmpFixture.calls.downloads.push(value); };
    document.getElementById('uploadSaveBtn').click();
    await until(() => window.cmpFixture.calls.downloads.length === 1, 'Console profile fetch did not start');
    assert.equal(window.cmpFixture.calls.downloads[0].metadataOnly, true);
    ready = true;
    window.cmpFixture.emit({ type: 'done', metadataOnly: true, users: window.cmpFixture.users });
    await until(() => !document.getElementById('confirmUploadBtn').hidden, 'Storage selection did not resume');
    assert.deepEqual([...document.getElementById('uploadSaveSelect').selectedOptions].map(option => option.value), [firstId]);
    document.getElementById('confirmUploadBtn').click();
    await until(() => window.cmpFixture.calls.uploads.length === 1, 'Storage upload did not start after fetch');
    assert.equal(window.cmpFixture.calls.uploads[0].storage, true);
    assert.deepEqual(Array.from(window.cmpFixture.calls.uploads[0].entryIds), [firstId]);
    assert.deepEqual(pc.calls.prepare, []);
    assert.deepEqual(errors, []);
  } finally { await pause(); dom.window.close(); }
});

for (const outcome of ['cancel', 'error', 'rejection']) {
  test(`a PC metadata ${outcome} cannot select an old PC folder in a later ordinary upload`, async () => {
    const context = await app({ profiles: false });
    const { dom, document, window, errors } = context;
    try {
      await discoverConsole(document);
      await openLibrary(context); await selectFirstFile(context);
      window.saveTransfer.inventory = async () => { throw new Error('No cached metadata'); };
      window.saveTransfer.download = async (value) => {
        window.cmpFixture.calls.downloads.push(value);
        if (outcome === 'rejection') throw new Error('Test metadata failure');
      };
      document.getElementById('uploadSaveBtn').click();
      await until(() => window.cmpFixture.calls.downloads.length === 1, 'PC metadata fetch did not start');
      if (outcome === 'cancel') document.getElementById('cancelBtn').click();
      if (outcome === 'error') window.cmpFixture.emit({ type: 'error', message: 'Test metadata failure' });
      await until(() => document.getElementById('cancelBtn').disabled, 'Stopped metadata fetch remained busy');
      window.saveTransfer.inventory = async () => ({ entries: plain(window.pcFixture.state.entries), users: window.cmpFixture.users });
      document.getElementById('uploadBtn').click();
      await until(() => document.getElementById('uploadSaveSelect').options.length === window.pcFixture.state.entries.length, 'Ordinary upload did not load console entries');
      assert.ok(![...document.getElementById('uploadSaveSelect').options].some((option) => option.value === 'external'));
      assert.equal(document.getElementById('externalTitleId').value, '');
      assert.equal(window.cmpFixture.calls.uploads.length, 0);
      assert.deepEqual(errors, []);
    } finally { await pause(); dom.window.close(); }
  });
}

test('Local PC user filters reuse the loaded inventory and explicit refresh scans again', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await idle(context);
    const scans = pc.calls.inventory;
    const users = document.getElementById('localUserSelect');
    users.value = owner; users.dispatchEvent(new window.Event('change'));
    await idle(context);
    assert.equal(pc.calls.inventory, scans);
    assert.ok(document.getElementById('cmpLibraryTree').textContent.includes('PC Adventure'));
    assert.ok(!document.getElementById('cmpLibraryTree').textContent.includes('PC Racing'));
    users.value = ''; users.dispatchEvent(new window.Event('change'));
    await idle(context);
    assert.equal(pc.calls.inventory, scans);
    assert.ok(document.getElementById('cmpLibraryTree').textContent.includes('PC Racing'));
    pc.state.entries[0].name = 'Updated PC Adventure';
    document.getElementById('refreshMySavesBtn').click();
    await until(() => pc.calls.inventory > scans, 'Explicit refresh did not scan the PC folder');
    await idle(context);
    assert.ok(document.getElementById('cmpLibraryTree').textContent.includes('Updated PC Adventure'));
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('owned workspace cleanup follows confirmed closure and preserves canceled edits', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    await openTextEditorFile(context);
    await until(() => !document.getElementById('fileEditorPanel').hidden, 'Editor did not open');
    const editor = document.getElementById('fileEditor');
    editor.value = 'unsaved changes'; editor.dispatchEvent(new window.Event('input'));
    document.querySelector('[data-page="settings"]').click();
    document.querySelector('[data-page="library"]').click(); await pause();
    assert.deepEqual(pc.calls.temporaryRelease, []);
    window.confirm = () => false;
    document.getElementById('closeWorkspaceBtn').click(); await pause();
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.equal(editor.value, 'unsaved changes');
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    window.confirm = () => true;
    document.getElementById('closeWorkspaceBtn').click();
    await until(() => pc.calls.temporaryRelease.length === 1, 'Owned workspace was not released');
    assert.equal(document.getElementById('fileEditorDialog').open, false, 'Closing the workspace should close its file editor');
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    document.getElementById('closeWorkspaceBtn').click(); await pause();
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('replacement cleanup waits for the import attempt and leaves the editable workspace open', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    let imported;
    window.saveTransfer.importLocalSave = () => new Promise(resolve => { imported = resolve; });
    document.getElementById('encryptSaveBtn').click();
    await until(() => typeof imported === 'function', 'Replacement import did not start');
    assert.deepEqual(pc.calls.temporaryRelease, []);
    imported({ backup: '/safe/backup' }); await idle(context);
    assert.deepEqual(pc.calls.temporaryRelease, ['replacement-1']);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.ok(document.getElementById('mySavesLog').textContent.includes('/safe/backup'));
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('closing a decrypted workspace keeps save actions locked until its temporary cleanup finishes', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  let complete;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    window.saveEditor.releaseTemporary = id => {
      pc.calls.temporaryRelease.push(id);
      return new Promise(resolve => { complete = resolve; });
    };
    document.getElementById('closeWorkspaceBtn').click();
    await until(() => typeof complete === 'function', 'Workspace cleanup did not start');
    assert.equal(document.getElementById('workspacePanel').hidden, true);
    assert.equal(document.getElementById('refreshMySavesBtn').disabled, true);
    assert.equal(document.getElementById('decryptExternalBtn').disabled, true);
    document.getElementById('decryptExternalBtn').click();
    assert.equal(pc.calls.jobs.length, 1);
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    complete(true); await idle(context);
    assert.equal(document.getElementById('decryptExternalBtn').disabled, false);
    document.getElementById('closeWorkspaceBtn').click(); await idle(context);
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    assert.deepEqual(context.errors, []);
  } finally { complete?.(true); await pause(); dom.window.close(); }
});

test('a replacement decrypt keeps the previous workspace until success and awaits only its old temporary cleanup', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  let completeDecrypt, completeCleanup;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    const run = window.saveEditor.run;
    window.saveEditor.chooseInput = async () => ['/external/new-save'];
    window.confirm = () => true;
    window.saveEditor.run = async options => {
      const result = await run(options);
      return new Promise(resolve => { completeDecrypt = () => resolve({ ...result,
        workspace: '/temporary/new-workspace', info: { ...result.info, titleId: 'PPSA54321' } }); });
    };
    window.saveEditor.releaseTemporary = id => {
      pc.calls.temporaryRelease.push(id);
      return new Promise(resolve => { completeCleanup = resolve; });
    };
    document.getElementById('decryptExternalBtn').click();
    await until(() => typeof completeDecrypt === 'function', 'The replacement decrypt did not start');
    assert.equal(document.getElementById('workspaceGameId').textContent, 'PPSA12345');
    assert.deepEqual(pc.calls.temporaryRelease, []);
    completeDecrypt();
    await until(() => typeof completeCleanup === 'function', 'The previous workspace cleanup did not start');
    assert.equal(document.getElementById('workspaceGameId').textContent, 'PPSA54321');
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(document.getElementById('refreshMySavesBtn').disabled, true);
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    completeCleanup(true); await idle(context);
    window.saveEditor.releaseTemporary = async id => { pc.calls.temporaryRelease.push(id); return true; };
    document.getElementById('closeWorkspaceBtn').click(); await idle(context);
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1', 'workspace-2']);
    assert.deepEqual(context.errors, []);
  } finally { completeDecrypt?.(); completeCleanup?.(true); await pause(); dom.window.close(); }
});

for (const source of ['decrypt', 'open decrypted']) {
  test(`canceling a replacement from ${source} releases the late result and keeps the original edits`, async () => {
    const context = await app({ profiles: false });
    const { document, window, pc, dom } = context;
    try {
      await openLibrary(context); await selectFirstFile(context);
      document.getElementById('mySaveDecryptBtn').click(); await idle(context);
      await openTextEditorFile(context); await idle(context);
      const editor = document.getElementById('fileEditor');
      editor.value = 'keep these edits'; editor.dispatchEvent(new window.Event('input'));
      let finish, cancels = 0;
      const prepare = () => new Promise(resolve => { finish = resolve; });
      window.saveEditor.chooseInput = async () => ['/external/input.zip'];
      window.saveEditor.chooseSaveZip = async () => '/external/decrypted.zip';
      window.saveEditor.run = prepare;
      window.saveEditor.prepareExternalEncrypt = prepare;
      window.saveEditor.cancel = async () => { cancels++; return false; };
      window.confirm = () => true;
      document.getElementById(source === 'decrypt' ? 'decryptExternalBtn' : 'encryptExternalBtn').click();
      await until(() => Boolean(finish), 'Replacement did not start');
      document.getElementById('cancelBtn').click();
      await until(() => cancels === 1, 'Cancel was not sent');
      finish({ workspace: '/new/workspace', archivePath: '/new/decrypted.zip', temporaryId: 'late-result',
        info: { titleId: 'PPSA54321', accountId: otherOwner, files: [] } });
      await idle(context);
      assert.deepEqual(pc.calls.temporaryRelease, ['late-result']);
      assert.equal(document.getElementById('workspaceGameId').textContent, 'PPSA12345');
      assert.equal(editor.value, 'keep these edits');
      assert.equal(document.getElementById('fileEditorDialog').open, true);
      document.getElementById('closeWorkspaceBtn').click(); await idle(context);
      assert.deepEqual(pc.calls.temporaryRelease, ['late-result', 'workspace-1']);
      assert.deepEqual(context.errors, []);
    } finally { dom.window.close(); }
  });
}

test('saved workspace edits still require discard confirmation before owned cleanup', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    await openTextEditorFile(context);
    await until(() => !document.getElementById('fileEditorPanel').hidden, 'Editor did not open');
    const editor = document.getElementById('fileEditor');
    editor.value = 'saved but not encrypted'; editor.dispatchEvent(new window.Event('input'));
    document.getElementById('saveFileBtn').click(); await idle(context);
    assert.equal(document.getElementById('saveFileBtn').textContent, 'Save changes');
    const prompts = [];
    window.confirm = message => { prompts.push(message); return false; };
    document.getElementById('closeWorkspaceBtn').click(); await pause();
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /not been encrypted/);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    window.confirm = () => true;
    document.getElementById('closeWorkspaceBtn').click(); await pause();
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('canceling a decrypt-and-export replacement keeps the workspace and skips export', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    let downloads = 0;
    window.saveEditor.exportDecrypted = async () => { downloads++; return '/export/old.zip'; };
    window.confirm = () => false;
    document.getElementById('saveMoreBtn').click();
    document.getElementById('decryptExportBtn').click(); await idle(context);
    assert.equal(downloads, 0);
    assert.equal(pc.calls.jobs.length, 1);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('failed replacement cleanup releases its staging without closing the editable workspace', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    window.saveTransfer.importLocalSave = async () => { throw new Error('Test import failure'); };
    document.getElementById('encryptSaveBtn').click(); await idle(context);
    assert.deepEqual(pc.calls.temporaryRelease, ['replacement-1']);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(document.getElementById('mySavesStatus').textContent, 'Test import failure');
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('decrypt replacement releases the previous owned workspace only after a successful new result', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    const run = window.saveEditor.run;
    window.saveEditor.chooseInput = async () => ['/external/save'];
    window.confirm = () => false;
    document.getElementById('decryptExternalBtn').click(); await idle(context);
    assert.equal(pc.calls.jobs.length, 1);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    window.confirm = () => true;
    window.saveEditor.run = async () => { throw new Error('Test decrypt failure'); };
    document.getElementById('decryptExternalBtn').click(); await idle(context);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    window.saveEditor.run = run;
    document.getElementById('decryptExternalBtn').click(); await idle(context);
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    document.getElementById('closeWorkspaceBtn').click(); await pause();
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1', 'workspace-2']);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('a workspace without an ownership token never requests filesystem cleanup', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await openLibrary(context);
    window.saveEditor.chooseInput = async () => ['/external/save'];
    window.saveEditor.run = async () => ({ workspace: '/user/kept-folder', archivePath: '/user/kept.zip', info: { files: [] } });
    document.getElementById('decryptExternalBtn').click(); await idle(context);
    document.getElementById('closeWorkspaceBtn').click(); await pause();
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('storage upload state clears after completion without client-owned staging', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await discoverConsole(document); await openLibrary(context); await selectFirstFile(context);
    window.saveTransfer.upload = async value => { window.cmpFixture.calls.uploads.push(value); };
    document.getElementById('uploadSaveBtn').click();
    await until(() => !document.getElementById('confirmUploadBtn').hidden, 'Storage selection did not open');
    document.getElementById('confirmUploadBtn').click();
    await until(() => window.cmpFixture.calls.uploads.length === 1, 'Upload did not begin');
    assert.equal(window.cmpFixture.calls.uploads[0].storage, true);
    assert.equal(window.cmpFixture.calls.uploads[0].localPcUploadId, undefined);
    window.cmpFixture.emit({ type: 'done', message: 'Upload finished.' });
    assert.equal(document.getElementById('confirmUploadBtn').hidden, true);
    assert.deepEqual(pc.calls.prepare, []);
    assert.deepEqual(pc.calls.stageRelease, []);
    assert.deepEqual(context.errors, []);
  } finally { await pause(); dom.window.close(); }
});

for (const outcome of ['cancel', 'error', 'rejection']) {
  test(`a pending storage selection is cleared after a profile ${outcome}`, async () => {
    const context = await app({ profiles: false });
    const { document, window, pc, dom } = context;
    try {
      await discoverConsole(document); await openLibrary(context); await selectFirstFile(context);
      window.saveTransfer.inventory = async () => { throw new Error('No prior profile'); };
      window.saveTransfer.download = async value => {
        window.cmpFixture.calls.downloads.push(value);
        if (outcome === 'rejection') throw new Error('Test profile failure');
      };
      document.getElementById('uploadSaveBtn').click();
      await until(() => window.cmpFixture.calls.downloads.length === 1, 'Profile fetch did not begin');
      if (outcome === 'cancel') document.getElementById('cancelBtn').click();
      if (outcome === 'error') window.cmpFixture.emit({ type: 'error', message: 'Test profile failure' });
      await until(() => document.getElementById('cancelBtn').disabled, 'Stopped profile fetch remained busy');
      assert.equal(document.getElementById('confirmUploadBtn').hidden, true);
      assert.equal(window.cmpFixture.calls.uploads.length, 0);
      assert.deepEqual(pc.calls.prepare, []);
      assert.deepEqual(pc.calls.stageRelease, []);
      assert.deepEqual(context.errors, []);
    } finally { await pause(); dom.window.close(); }
  });
}

test('manual external selection replaces a storage selection only after a file is chosen', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  try {
    await discoverConsole(document); await openLibrary(context); await selectFirstFile(context);
    document.getElementById('uploadSaveBtn').click();
    await until(() => !document.getElementById('confirmUploadBtn').hidden, 'Storage selection did not open');
    window.saveTransfer.chooseExternalSave = async () => null;
    document.getElementById('addExternalSaveBtn').click(); await pause();
    assert.deepEqual([...document.getElementById('uploadSaveSelect').selectedOptions].map(option => option.value), [firstId]);
    window.saveTransfer.chooseExternalSave = async () => '/user/PPSA99999/save';
    document.getElementById('addExternalSaveBtn').click();
    await until(() => [...document.getElementById('uploadSaveSelect').selectedOptions].some(option => option.value === 'external'), 'External save did not replace storage selection');
    document.getElementById('confirmUploadBtn').click();
    await until(() => window.cmpFixture.calls.uploads.length === 1, 'External upload did not start');
    assert.equal(window.cmpFixture.calls.uploads[0].storage, false);
    assert.equal(window.cmpFixture.calls.uploads[0].uploadKind, 'external');
    assert.deepEqual(pc.calls.prepare, []);
    assert.deepEqual(context.errors, []);
  } finally { await pause(); dom.window.close(); }
});

test('the shared root is scanned even if an old independent source was inactive', async () => {
  const context = await app({ active: false });
  const { document, pc, dom } = context;
  try {
    assert.equal(pc.calls.inventory, 0);
    await openLibrary(context); await idle(context);
    assert.equal(document.getElementById('localConsoleSelect'), null);
    assert.equal(pc.calls.inventory, 1);
    assert.equal(pc.calls.state, 0);
    document.getElementById('refreshMySavesBtn').click(); await idle(context);
    assert.equal(pc.calls.inventory, 2);
    assert.deepEqual(pc.calls.active, []);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

for (const profiles of [true, false]) {
  test(`Save storage scans once on opening${profiles ? ' with older libraries present' : ''}`, async () => {
    const context = await app({ profiles, active: false });
    try {
      await openLibrary(context); await idle(context);
      assert.equal(context.document.getElementById('localConsoleSelect'), null);
      assert.equal(context.pc.calls.state, 0);
      assert.equal(context.pc.calls.inventory, 1);
      assert.deepEqual(context.errors, []);
    } finally { context.dom.window.close(); }
  });
}

test('save cancellation uses the editor and stays busy until the original job settles', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  let rejectJob, resolveCancel, editorCancels = 0, transferCancels = 0;
  try {
    await openLibrary(context); await selectFirstFile(context); await idle(context);
    window.saveEditor.run = () => new Promise((resolve, reject) => { rejectJob = reject; });
    window.saveEditor.cancel = () => { editorCancels++; return new Promise(resolve => { resolveCancel = resolve; }); };
    window.saveTransfer.cancel = async () => { transferCancels++; };
    document.getElementById('mySaveDecryptBtn').click();
    await until(() => rejectJob, 'Decrypt job did not start');
    document.getElementById('cancelBtn').click();
    await until(() => resolveCancel, 'Editor cancellation did not start');
    assert.equal(editorCancels, 1);
    assert.equal(transferCancels, 0);
    assert.equal(document.getElementById('refreshMySavesBtn').disabled, true);
    assert.equal(document.getElementById('discoverBtn').disabled, true);
    resolveCancel(true); await pause();
    assert.equal(document.getElementById('refreshMySavesBtn').disabled, true);
    assert.equal(document.getElementById('discoverBtn').disabled, true);
    assert.equal(document.getElementById('cancelBtn').disabled, true);
    rejectJob(new Error('Save job aborted')); await idle(context);
    assert.equal(document.getElementById('discoverBtn').disabled, false);
    assert.equal(document.getElementById('mySavesStatus').textContent, 'Save operation canceled.');
    assert.equal(document.getElementById('status').textContent, 'Save operation canceled.');
    assert.equal(transferCancels, 0);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('canceling during a file dialog waits for it to close and ignores its late selection', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  let resolveInput, transferCancels = 0, editorCancels = 0;
  try {
    await openLibrary(context); await idle(context);
    window.saveEditor.chooseInput = () => new Promise(resolve => { resolveInput = resolve; });
    window.saveEditor.cancel = async () => { editorCancels++; return false; };
    window.saveTransfer.cancel = async () => { transferCancels++; };
    document.getElementById('decryptExternalBtn').click();
    await until(() => resolveInput, 'Input dialog did not open');
    document.getElementById('cancelBtn').click(); await pause();
    assert.equal(editorCancels, 1);
    assert.equal(transferCancels, 0);
    assert.equal(document.getElementById('refreshMySavesBtn').disabled, true);
    assert.equal(document.getElementById('discoverBtn').disabled, true);
    assert.equal(document.getElementById('cancelBtn').disabled, false);
    assert.match(document.getElementById('mySavesStatus').textContent, /Close any open file dialog or wait/);
    resolveInput(['/external/input.zip']); await idle(context);
    assert.equal(pc.calls.jobs.length, 0);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.equal(document.querySelector('.wizard-panel[data-wizard="2"]').hidden, true);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

for (const finished of [false, true]) {
test(`a late save cancellation reply cannot clear a later ${finished ? 'completed' : 'active'} transfer or its status`, async () => {
  const context = await app({ profiles: false });
  const { document, window, dom } = context;
  let rejectJob, resolveCancel, downloads = 0;
  try {
    await discoverConsole(document);
    await openLibrary(context); await selectFirstFile(context); await idle(context);
    window.saveEditor.run = () => new Promise((resolve, reject) => { rejectJob = reject; });
    window.saveEditor.cancel = () => new Promise(resolve => { resolveCancel = resolve; });
    document.getElementById('mySaveDecryptBtn').click();
    await until(() => rejectJob, 'Decrypt job did not start');
    document.getElementById('cancelBtn').click();
    await until(() => resolveCancel, 'Cancellation did not start');
    rejectJob(new Error('Save job aborted')); await idle(context);
    window.saveTransfer.download = async () => { downloads++; };
    document.getElementById('downloadBtn').click();
    await until(() => downloads === 1, 'Later transfer did not start');
    if (finished) window.cmpFixture.emit({ type: 'done', message: 'Later transfer complete.' });
    const message = document.getElementById('status').textContent;
    resolveCancel(true); await pause();
    assert.equal(document.getElementById('discoverBtn').disabled, !finished);
    assert.equal(document.getElementById('downloadBtn').disabled, !finished);
    assert.equal(document.getElementById('status').textContent, message);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});
}

test('canceling an export waits for the copy to finish and retains its successful result', async () => {
  const context = await app({ profiles: false });
  const { document, window, dom } = context;
  let resolveExport, editorCancels = 0, transferCancels = 0;
  try {
    await openLibrary(context); await selectFirstFile(context); await idle(context);
    window.saveTransfer.exportLocalSave = () => new Promise(resolve => { resolveExport = resolve; });
    window.saveEditor.cancel = async () => { editorCancels++; return false; };
    window.saveTransfer.cancel = async () => { transferCancels++; };
    document.getElementById('mySaveExportBtn').click();
    await until(() => resolveExport, 'Export did not start');
    document.getElementById('cancelBtn').click(); await pause();
    assert.equal(editorCancels, 1);
    assert.equal(transferCancels, 0);
    assert.equal(document.getElementById('refreshMySavesBtn').disabled, true);
    assert.match(document.getElementById('mySavesStatus').textContent, /Close any open file dialog or wait/);
    resolveExport({ destination: '/exports/finished-save' }); await idle(context);
    assert.equal(document.getElementById('mySavesStatus').textContent, 'Original save exported to /exports/finished-save');
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('a late save cancellation reply preserves a newly decrypted workspace', async () => {
  const context = await app({ profiles: false });
  const { document, window, pc, dom } = context;
  let rejectJob, resolveCancel;
  try {
    await openLibrary(context); await selectFirstFile(context); await idle(context);
    const run = window.saveEditor.run;
    window.saveEditor.run = () => new Promise((resolve, reject) => { rejectJob = reject; });
    window.saveEditor.cancel = () => new Promise(resolve => { resolveCancel = resolve; });
    document.getElementById('mySaveDecryptBtn').click();
    await until(() => rejectJob, 'First save job did not start');
    document.getElementById('cancelBtn').click();
    await until(() => resolveCancel, 'Save cancellation did not start');
    rejectJob(new Error('Canceled first job')); await idle(context);
    window.saveEditor.run = run;
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    const message = document.getElementById('mySavesStatus').textContent;
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(pc.calls.jobs.length, 1);
    resolveCancel(true); await pause();
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(document.getElementById('mySavesStatus').textContent, message);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('a delayed native selection confirmation gates the requested context action', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    document.querySelector('.wizard-panel[data-wizard="2"] [data-go="1"]').click();
    document.querySelector('.wizard-panel[data-wizard="1"] [data-go="0"]').click();
    let complete, prompts = 0;
    window.saveTransfer.confirm = async () => { prompts++; return new Promise(resolve => { complete = resolve; }); };
    const target = [...document.querySelectorAll('#cmpLibraryTree .cmp-file')].find(row => row.textContent.includes('sdimg_sce_sdmemory'));
    const openExport = () => {
      target.dispatchEvent(new window.MouseEvent('contextmenu', { clientX: 30, clientY: 30, bubbles: true, cancelable: true }));
      [...document.querySelectorAll('.cmp-context button')].find(button => button.textContent === 'Export').click();
    };
    openExport();
    await until(() => typeof complete === 'function', 'Native confirmation did not open');
    assert.equal(prompts, 1);
    assert.equal(window.cmpFixture.calls.exports.length, 0);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    complete(false); await idle(context);
    assert.equal(window.cmpFixture.calls.exports.length, 0);
    assert.deepEqual(pc.calls.temporaryRelease, []);
    complete = null;
    openExport();
    await until(() => typeof complete === 'function', 'Second native confirmation did not open');
    complete(true);
    await until(() => window.cmpFixture.calls.exports.length === 1, 'Confirmed export did not run');
    await idle(context);
    assert.equal(window.cmpFixture.calls.exports[0].filename, 'sdimg_sce_sdmemory');
    assert.equal(pc.calls.temporaryRelease.length, 1);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('a failed native confirmation reports its error and preserves edits until a later confirmation succeeds', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    await openTextEditorFile(context); await idle(context);
    const editor = document.getElementById('fileEditor');
    editor.value = 'preserve these edits'; editor.dispatchEvent(new window.Event('input'));
    let prompts = 0;
    window.saveTransfer.confirm = async () => { prompts++; throw new Error('native dialog unavailable'); };
    document.getElementById('closeWorkspaceBtn').click(); await idle(context);
    assert.equal(prompts, 1);
    assert.match(document.getElementById('status').textContent, /Could not show confirmation: native dialog unavailable/);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(editor.value, 'preserve these edits');
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.deepEqual(pc.calls.writes, []);
    assert.deepEqual(pc.calls.encrypt, []);
    window.saveTransfer.confirm = async () => { prompts++; return true; };
    document.getElementById('closeWorkspaceBtn').click(); await idle(context);
    assert.equal(prompts, 2);
    assert.equal(document.getElementById('workspacePanel').hidden, true);
    assert.deepEqual(pc.calls.temporaryRelease, ['workspace-1']);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('canceling while a native close confirmation waits preserves edits after late acceptance', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window, pc } = context;
  try {
    await openLibrary(context); await selectFirstFile(context);
    document.getElementById('mySaveDecryptBtn').click(); await idle(context);
    await openTextEditorFile(context); await idle(context);
    const editor = document.getElementById('fileEditor');
    editor.value = 'keep these edits'; editor.dispatchEvent(new window.Event('input'));
    let complete;
    window.saveTransfer.confirm = async () => new Promise(resolve => { complete = resolve; });
    window.saveEditor.cancel = async () => false;
    document.getElementById('closeWorkspaceBtn').click();
    await until(() => typeof complete === 'function', 'Close confirmation did not open');
    document.getElementById('cancelBtn').click(); await pause();
    complete(true); await idle(context);
    assert.equal(document.getElementById('workspacePanel').hidden, false);
    assert.equal(editor.value, 'keep these edits');
    assert.deepEqual(pc.calls.temporaryRelease, []);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});

test('a late Finish confirmation cannot close a newer transfer session', async () => {
  const context = await app({ profiles: false });
  const { dom, document, window } = context;
  try {
    let complete, finishes = 0;
    window.saveTransfer.confirm = async () => new Promise(resolve => { complete = resolve; });
    window.saveTransfer.finish = async () => { finishes++; };
    window.cmpFixture.emit({ type: 'ready', message: 'First transfer ready', users: [] });
    document.getElementById('finishBtn').click();
    await until(() => typeof complete === 'function', 'Finish confirmation did not open');
    window.cmpFixture.emit({ type: 'error', message: 'First transfer stopped' });
    window.cmpFixture.emit({ type: 'ready', message: 'Second transfer ready', users: [] });
    complete(true); await pause();
    assert.equal(finishes, 0);
    assert.deepEqual(context.errors, []);
  } finally { dom.window.close(); }
});
