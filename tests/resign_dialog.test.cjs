const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const CURRENT = '0102030405060708', TARGET = '0123456789abcdef', OTHER = '1122334455667788';
const plain = value => JSON.parse(JSON.stringify(value));

// Function = UI Waiting
async function until(check, message = 'Resign dialog did not settle') {
  const limit = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > limit) assert.fail(message);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// Function = Pending Result
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Function = Resign Fixture
async function fixture(t, { remote = false, source = 'pc', displayMode = 'name', selectedId = TARGET, game = false, layout = 'cmp' } = {}) {
  const errors = [], calls = { prepare: [], finish: [], release: [], add: [], select: [], current: [], inventories: 0, decrypt: [], originals: [], archives: [] };
  const handlers = {};
  const state = { accounts: [{ id: TARGET, name: 'Target owner' }], selectedId, displayMode, useCurrent: true };
  const entry = { id: source === 'localfolder' ? 'LocalFolder/random.zip' : `${CURRENT}/PPSA12345`, owner: source === 'localfolder' ? 'localfolder' : CURRENT,
    accountId: source === 'localfolder' ? undefined : CURRENT, title: source === 'localfolder' ? 'Unknown game' : 'PPSA12345',
    localSource: source, files: [{ file: source === 'localfolder' ? 'random.zip' : 'sdimg_DATA', path: 'source', size: 4096 }] };
  if (game) entry.files.push(...['sdimg_EXTRA', 'sdimg_MORE'].map((file, index) => ({ file, path: `source-${index}`, size: 2048 })));
  const entries = [entry];
  if (game) entries.push({ ...plain(entry), id: `${OTHER}/PPSA12345`, owner: OTHER, accountId: OTHER },
    { ...plain(entry), id: `${CURRENT}/PPSA54321`, title: 'PPSA54321' },
    { ...plain(entry), id: `${CURRENT}/CUSA12345`, title: 'CUSA12345', platform: 'ps4' });
  const info = { root: '/work/decrypted', titleId: 'PPSA12345', platform: 'ps5', accountId: CURRENT,
    files: [{ path: 'save0/data.dat', size: 8, protected: false }],
    saves: (game ? entry.files : [entry.files[0]]).map((file, index) => ({ root: `/work/decrypted/save${index}`,
      label: file.file, titleId: 'PPSA12345', platform: 'ps5', accountId: CURRENT, encryptedName: file.file })) };
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(root, 'electron/index.html')}`, runScripts: 'dangerously', resources: 'usable', virtualConsole,
    beforeParse(window) {
      window.TextEncoder = TextEncoder; window.TextDecoder = TextDecoder;
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const skins = require('../electron/skins.cjs'), bundled = path.join(root, 'electron/skins');
      window.saveTransfer.getSkins = async () => skins.loadSkins(bundled, '/not-present');
      window.saveTransfer.getSkinMascot = async id => skins.getSkinMascot(bundled, '/not-present', id);
      const settings = window.saveTransfer.getSettings;
      window.saveTransfer.getSettings = async () => ({ ...await settings(), useRemoteOracle: remote });
      window.saveTransfer.checkForUpdates = async () => ({ updateAvailable: false });
      window.saveTransfer.storageInventory = async () => {
        calls.inventories++;
        return { root: '/profiles/Saves', libraryRoot: '/profiles', users: [{ id: entry.owner, name: 'Example owner' }], warnings: [], entries: plain(entries) };
      };
      window.saveAccounts = {
        getState: async () => plain(state),
        add: async (id, name) => { calls.add.push({ id, name }); state.accounts.push({ id, name }); return plain(state); },
        rename: async () => plain(state), remove: async () => plain(state),
        select: async id => { calls.select.push(id); state.selectedId = id; return plain(state); },
        setDisplayMode: async mode => { state.displayMode = mode; return plain(state); },
        setUseCurrent: async value => { calls.current.push(value); state.useCurrent = value; return plain(state); },
        onBeforeClose: (flush, resume) => { handlers.close = flush; handlers.resume = resume; },
      };
      window.saveEditor.prepareResign = async options => {
        calls.prepare.push(plain(options));
        if (handlers.prepare) return handlers.prepare(options);
        return { temporaryId: 'resign-ready', accountId: options.accountId, saveCount: options.files?.length || 1, platform: options.platform || 'ps5', defaultName: 'resigned.zip' };
      };
      window.saveEditor.finishResign = async options => {
        calls.finish.push(plain(options));
        if (handlers.finish) return handlers.finish(options);
        return options.action === 'export' ? { action: 'export', output: '/exports/resigned.zip' }
          : { action: 'move', accountId: calls.prepare.at(-1).accountId, saveCount: 1, paths: ['/profiles/Saves/demo/PPSA12345/sdimg_DATA'] };
      };
      window.saveEditor.releaseResign = async id => { calls.release.push(id); return handlers.release ? handlers.release(id) : true; };
      window.saveEditor.decryptSelection = async options => {
        calls.decrypt.push(plain(options));
        if (handlers.decrypt) return handlers.decrypt(options);
        return { workspace: info.root, temporaryId: 'decrypted-game', info: plain(info) };
      };
      window.saveEditor.exportOriginalSelection = async options => {
        calls.originals.push(plain(options));
        return handlers.originals ? handlers.originals(options) : { output: '/exports/original.zip', saveCount: options.files.length };
      };
      // Function = Export Decrypted Fixture
      window.saveEditor.exportDecrypted = async function exportDecrypted(temporaryId) {
        calls.archives.push(temporaryId);
        return handlers.archive ? handlers.archive(temporaryId) : '/exports/decrypted.zip';
      };
      window.saveEditor.cancel = async () => handlers.cancel ? handlers.cancel() : false;
    },
  });
  t.after(() => dom.window.close());
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const { window } = dom, { document } = window, el = id => document.getElementById(id);
  if (layout === 'classic') {
    el('uiLayout').value = 'classic'; el('uiLayout').dispatchEvent(new window.Event('change'));
    await until(() => document.body.dataset.layout === 'classic');
  }
  const tree = el(layout === 'classic' ? 'classicLibraryTree' : 'cmpLibraryTree');
  document.querySelector('[data-page="library"]').click();
  try { await until(() => tree.querySelector('.cmp-file-open') && !el('refreshMySavesBtn').disabled); }
  catch (error) { error.message += `: ${JSON.stringify(errors)}; ${el('mySavesStatus').textContent}`; throw error; }
  tree.querySelector('.cmp-file-open').click();
  async function picker(id) {
    el('mySaveResignBtn').click();
    await until(() => el('resignDialog').open && !el('confirmResignBtn').disabled);
    if (id) {
      el('resignAccountSelect').value = [...el('resignAccountSelect').options].some(option => option.value === id) ? id : '__other__';
      el('resignAccountSelect').dispatchEvent(new window.Event('change'));
      if (el('resignAccountSelect').value === '__other__') el('resignAccountId').value = id;
    }
  }
  async function prepare(id) {
    await picker(id);
    el('confirmResignBtn').click();
    await until(() => el('readyResignDialog').open && !el('resignExportBtn').disabled);
  }
  async function gameMenu() {
    tree.querySelector('.cmp-game-actions').click();
    await until(() => document.querySelector('.cmp-context'));
    return [...document.querySelectorAll('.cmp-context button')];
  }
  async function gameAction(label) {
    const action = (await gameMenu()).find(button => button.textContent === label);
    assert.ok(action, `Missing game action ${label}`); assert.equal(action.disabled, false); action.click();
  }
  return { window, document, el, state, calls, handlers, errors, picker, prepare, tree, entries, gameMenu, gameAction,
    idle: () => until(() => !el('refreshMySavesBtn').disabled && !el('readyResignDialog').open && !el('resignDialog').open) };
}

for (const remote of [false, true]) test(`saved target resigns independently of Use current ID in ${remote ? 'remote' : 'local'} mode`, async t => {
  const f = await fixture(t, { remote });
  await f.prepare();
  assert.equal(f.el('useCurrentAccountId').checked, true);
  assert.deepEqual(f.calls.current, []); assert.deepEqual(f.calls.select, []);
  assert.equal(f.calls.prepare.length, 1);
  assert.equal(f.calls.prepare[0].accountId, TARGET);
  assert.equal(f.calls.prepare[0].useCurrentAccount, false);
  assert.equal(f.calls.prepare[0].useRemoteOracle, remote);
  assert.deepEqual(f.calls.finish, []);
  f.el('resignExportBtn').click();
  await f.idle();
  assert.equal(f.calls.finish[0].action, 'export');
  assert.match(f.el('mySavesStatus').textContent, /exported/);
  assert.deepEqual(f.calls.add, []); assert.deepEqual(f.errors, []);
});

test('Other validates a nonzero canonical ID and preserves saved-name display mode', async t => {
  const f = await fixture(t);
  await f.picker();
  const saved = [...f.el('resignAccountSelect').options].find(option => option.value === TARGET);
  assert.equal(saved.textContent, 'Target owner'); assert.equal(saved.title, TARGET);
  f.el('resignAccountSelect').value = '__other__';
  f.el('resignAccountSelect').dispatchEvent(new f.window.Event('change'));
  assert.equal(f.el('resignAccountInputLabel').hidden, false);
  assert.equal(f.el('resignAccountId').readOnly, false);
  for (const value of ['123', '0000000000000000', 'not-an-account!!']) {
    f.el('resignAccountId').value = value; f.el('confirmResignBtn').click();
    assert.match(f.el('resignError').textContent, /nonzero 16-digit/);
    assert.equal(f.calls.prepare.length, 0);
  }
  f.el('resignAccountId').value = OTHER.toUpperCase(); f.el('confirmResignBtn').click();
  await until(() => f.el('readyResignDialog').open);
  assert.equal(f.calls.prepare[0].accountId, OTHER);
  f.el('cancelResignResultBtn').click(); await f.idle();
  assert.deepEqual(f.calls.release, ['resign-ready']); assert.deepEqual(f.errors, []);
});

test('picker reloads current saved accounts and Account ID display mode', async t => {
  const f = await fixture(t);
  f.state.accounts.push({ id: OTHER, name: 'New owner' }); f.state.selectedId = OTHER; f.state.displayMode = 'id';
  await f.picker();
  const saved = f.el('resignAccountSelect').selectedOptions[0];
  assert.equal(saved.value, OTHER); assert.equal(saved.textContent, OTHER); assert.equal(saved.title, OTHER);
  f.el('cancelResignBtn').click(); await f.idle();
  assert.deepEqual(f.calls.prepare, []); assert.deepEqual(f.errors, []);
});

test('Export cancellation and Move failure retain the same prepared result for retry', async t => {
  const f = await fixture(t);
  await f.prepare();
  f.handlers.finish = async () => ({ canceled: true });
  f.el('resignExportBtn').click(); await until(() => f.calls.finish.length === 1 && f.el('readyResignDialog').open);
  f.handlers.finish = async () => { throw new Error('An encrypted save with this name already exists.'); };
  f.el('resignMoveBtn').click(); await until(() => f.calls.finish.length === 2 && f.el('readyResignDialog').open);
  assert.match(f.el('resignResultError').textContent, /already exists/);
  f.handlers.finish = null;
  f.el('resignExportBtn').click(); await f.idle();
  assert.equal(f.calls.prepare.length, 1);
  assert.deepEqual(f.calls.finish.map(item => item.temporaryId), ['resign-ready', 'resign-ready', 'resign-ready']);
  assert.deepEqual(f.calls.release, []); assert.deepEqual(f.errors, []);
});

test('moving an unknown target offers a name after operation and result dialog close', async t => {
  const f = await fixture(t, { source: 'localfolder' });
  await f.prepare(OTHER);
  const before = f.calls.inventories;
  f.el('resignMoveBtn').click();
  await until(() => f.el('accountNameDialog').open);
  assert.equal(f.el('readyResignDialog').open, false);
  assert.equal(f.el('accountNameHeading').textContent, 'Save account');
  assert.equal(f.el('accountNameId').textContent, OTHER);
  assert.equal(f.el('accountNameInput').disabled, false);
  assert.ok(f.calls.inventories > before);
  assert.deepEqual(f.calls.add, []);
  f.el('accountNameInput').value = 'New account';
  f.el('accountNameSaveBtn').click(); await until(() => !f.el('accountNameDialog').open);
  assert.deepEqual(f.calls.add, [{ id: OTHER, name: 'New account' }]);
  assert.deepEqual(f.errors, []);
});

test('known Move target does not prompt or add an account', async t => {
  const f = await fixture(t);
  await f.prepare(); f.el('resignMoveBtn').click(); await f.idle();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.el('accountNameDialog').open, false); assert.deepEqual(f.calls.add, []);
  assert.equal(f.calls.finish[0].storageRoot, '/profiles/Saves'); assert.deepEqual(f.errors, []);
});

test('a canceled account picker cannot start a late pending job', async t => {
  const f = await fixture(t), pending = deferred();
  f.window.saveAccounts.getState = () => pending.promise;
  f.el('mySaveResignBtn').click();
  assert.equal(f.el('resignDialog').open, true); assert.equal(f.el('confirmResignBtn').disabled, true);
  f.el('cancelResignBtn').click(); pending.resolve(plain(f.state)); await f.idle();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.el('resignDialog').open, false); assert.deepEqual(f.calls.prepare, []); assert.deepEqual(f.errors, []);
});

test('double submit starts one job and failed preparation keeps account choices for retry', async t => {
  const f = await fixture(t), pending = deferred();
  f.handlers.prepare = () => pending.promise;
  await f.picker(); f.el('confirmResignBtn').click(); f.el('confirmResignBtn').click();
  await until(() => f.calls.prepare.length === 1); pending.reject(new Error('Worker unavailable'));
  await until(() => f.el('resignDialog').open && !f.el('confirmResignBtn').disabled);
  assert.equal(f.el('resignAccountSelect').value, TARGET); assert.match(f.el('resignError').textContent, /Worker unavailable/);
  f.handlers.prepare = null; f.el('confirmResignBtn').click(); await until(() => f.el('readyResignDialog').open);
  assert.equal(f.calls.prepare.length, 2);
  f.el('cancelResignResultBtn').click(); await f.idle(); assert.deepEqual(f.errors, []);
});

test('failed release keeps the ready result and app close releases it', async t => {
  const f = await fixture(t);
  await f.prepare();
  f.handlers.release = async () => { throw new Error('Temporary result is busy'); };
  f.el('cancelResignResultBtn').click();
  await until(() => f.el('readyResignDialog').open && !f.el('cancelResignResultBtn').disabled);
  assert.match(f.el('resignResultError').textContent, /busy/);
  f.handlers.release = null; await f.handlers.close();
  assert.equal(f.el('readyResignDialog').open, false);
  assert.deepEqual(f.calls.release, ['resign-ready', 'resign-ready']);
  f.handlers.resume(); assert.deepEqual(f.errors, []);
});

test('canceling preparation releases a late ready result instead of reopening the popup', async t => {
  const f = await fixture(t), pending = deferred();
  f.handlers.prepare = () => pending.promise;
  f.handlers.cancel = async () => false;
  await f.picker(); f.el('confirmResignBtn').click();
  await until(() => f.calls.prepare.length === 1 && !f.el('cancelBtn').disabled);
  f.el('cancelBtn').click();
  await until(() => /Close any open file dialog/.test(f.el('mySavesStatus').textContent));
  pending.resolve({ temporaryId: 'late-ready', accountId: TARGET, saveCount: 1, platform: 'ps5', defaultName: 'resigned.zip' });
  await until(() => f.calls.release.includes('late-ready'));
  await f.idle();
  assert.equal(f.el('readyResignDialog').open, false);
  assert.deepEqual(f.calls.finish, []); assert.deepEqual(f.errors, []);
});

test('a failed app-close release can resume the ready result without losing its token', async t => {
  const f = await fixture(t);
  await f.prepare();
  f.handlers.release = async () => { throw new Error('Temporary result is busy'); };
  await assert.rejects(f.handlers.close(), /busy/);
  f.handlers.resume();
  assert.equal(f.el('readyResignDialog').open, true);
  assert.equal(f.el('resignExportBtn').disabled, false);
  f.handlers.release = null;
  f.el('resignExportBtn').click(); await f.idle();
  assert.equal(f.calls.finish[0].temporaryId, 'resign-ready'); assert.deepEqual(f.errors, []);
});

for (const layout of ['cmp', 'classic']) test(`${layout} game Actions include hidden search results and retain per-save menus`, async t => {
  const f = await fixture(t, { game: true, layout });
  f.el('mySavesSearch').value = 'sdimg_EXTRA';
  f.el('mySavesSearch').dispatchEvent(new f.window.Event('input'));
  assert.equal(f.tree.querySelectorAll('.cmp-file').length, 4);
  assert.deepEqual((await f.gameMenu()).map(button => button.textContent),
    ['Decrypt all & edit', 'Decrypt all and export', 'Resign all', 'Export all', 'Upload all to PS5']);
  f.document.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  f.tree.querySelector('.cmp-file-actions').click();
  assert.ok([...f.document.querySelectorAll('.cmp-context button')].some(button => button.textContent === 'Replace'));
  f.document.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await f.gameAction('Export all');
  await until(() => f.calls.originals.length === 1 && !f.el('refreshMySavesBtn').disabled);
  const request = f.calls.originals[0];
  assert.deepEqual(request.scope, { owner: CURRENT, titleId: 'PPSA12345', platform: 'ps5' });
  assert.deepEqual(request.files, ['sdimg_DATA', 'sdimg_EXTRA', 'sdimg_MORE'].map(filename => ({ entryId: `${CURRENT}/PPSA12345`, filename })));
  assert.equal(request.storageRoot, '/profiles/Saves');
  assert.deepEqual(f.errors, []);
});

test('game Resign shares the saved-account popup and prepares once for result retries', async t => {
  const f = await fixture(t, { game: true, remote: true });
  await f.gameAction('Resign all');
  await until(() => f.el('resignDialog').open && !f.el('confirmResignBtn').disabled);
  assert.equal(f.el('resignHeading').textContent, 'Resign game saves');
  assert.match(f.el('resignStatus').textContent, /3 save/);
  f.el('confirmResignBtn').click(); await until(() => f.el('readyResignDialog').open);
  assert.equal(f.calls.prepare.length, 1); assert.equal(f.calls.prepare[0].files.length, 3);
  assert.equal(f.calls.prepare[0].accountId, TARGET); assert.equal(f.calls.prepare[0].useRemoteOracle, true);
  assert.equal(f.el('useCurrentAccountId').checked, true); assert.deepEqual(f.calls.current, []);
  assert.match(f.el('resignResultSummary').textContent, /3 save/);
  f.handlers.finish = async () => ({ canceled: true });
  f.el('resignExportBtn').click(); await until(() => f.calls.finish.length === 1 && f.el('readyResignDialog').open);
  f.handlers.finish = null; f.el('resignExportBtn').click(); await f.idle();
  assert.equal(f.calls.prepare.length, 1); assert.deepEqual(f.calls.finish.map(item => item.temporaryId), ['resign-ready', 'resign-ready']);
  assert.deepEqual(f.errors, []);
});

test('changed game membership blocks Resign preparation after the picker opens', async t => {
  const f = await fixture(t, { game: true });
  await f.gameAction('Resign all');
  await until(() => f.el('resignDialog').open && !f.el('confirmResignBtn').disabled);
  f.entries[0].files.push({ file: 'sdimg_NEW', path: 'new-source', size: 1024 });
  f.document.dispatchEvent(new f.window.Event('save-storage-updated'));
  await until(() => f.tree.querySelectorAll('.cmp-file').length === 13);
  f.el('confirmResignBtn').click();
  assert.deepEqual(f.calls.prepare, []);
  assert.match(f.el('resignError').textContent, /game files changed/);
  f.el('cancelResignBtn').click(); await f.idle(); assert.deepEqual(f.errors, []);
});

test('Decrypt all opens the normal multi-save workspace', async t => {
  const f = await fixture(t, { game: true });
  await f.gameAction('Decrypt all & edit');
  await until(() => f.calls.decrypt.length === 1 && !f.el('encryptSaveBtn').disabled);
  assert.equal(f.calls.decrypt[0].files.length, 3); assert.equal(f.calls.decrypt[0].scope.owner, CURRENT);
  assert.equal(f.el('workspacePanel').hidden, false); assert.equal(f.el('encryptSaveBtn').textContent, 'Encrypt all 3 saves');
  assert.deepEqual(f.calls.archives, []); assert.deepEqual(f.errors, []);
});

for (const canceled of [false, true]) test(`Decrypt all and export ${canceled ? 'keeps the workspace after cancel' : 'exports the combined workspace'}`, async t => {
  const f = await fixture(t, { game: true });
  if (canceled) f.handlers.archive = async () => null;
  await f.gameAction('Decrypt all and export');
  await until(() => f.calls.archives.length === 1 && !f.el('refreshMySavesBtn').disabled);
  assert.deepEqual(f.calls.archives, ['decrypted-game']); assert.equal(f.calls.decrypt[0].files.length, 3);
  assert.equal(f.el('workspacePanel').hidden, !canceled); assert.deepEqual(f.errors, []);
});

test('game original Export cancellation does not create a workspace or change selection', async t => {
  const f = await fixture(t, { game: true });
  f.handlers.originals = async () => ({ canceled: true });
  await f.gameAction('Export all'); await until(() => f.calls.originals.length === 1 && !f.el('refreshMySavesBtn').disabled);
  assert.equal(f.el('workspacePanel').closest('[data-wizard]').hidden, true); assert.deepEqual(f.calls.decrypt, []); assert.deepEqual(f.errors, []);
});

test('game Actions are busy guarded and disable upload for LocalFolder', async t => {
  const f = await fixture(t, { game: true, source: 'localfolder' }), pending = deferred();
  const actions = await f.gameMenu();
  assert.equal(actions.find(button => button.textContent === 'Upload all to PS5').disabled, true);
  f.document.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  f.handlers.originals = () => pending.promise;
  await f.gameAction('Export all'); await until(() => f.calls.originals.length === 1);
  assert.equal(f.tree.querySelector('.cmp-game-actions').disabled, true);
  actions.find(button => button.textContent === 'Export all').click();
  assert.equal(f.calls.originals.length, 1);
  pending.resolve({ canceled: true }); await f.idle(); assert.deepEqual(f.errors, []);
});
