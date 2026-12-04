const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { pairingPrefixPath, pairingInfo } = require('../electron/pairing_store.cjs');

const mainPath = path.join(__dirname, '../electron/main.cjs'), originalRequire = createRequire(mainPath);
const identity = { hostId: '001122334455', systemVersion: '14220000' };

// Function = Forget Main Fixture
function fixture(t, rememberPairing = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-forget-main-')));
  const userData = path.join(root, 'app'), temporary = path.join(root, 'temp');
  fs.mkdirSync(userData); fs.mkdirSync(temporary);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = new Map();
  let saveBusy = false;
  class Store {}
  const context = vm.createContext({
    __dirname: path.dirname(mainPath), process, Buffer, console, setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return { app: { getPath: name => name === 'temp' ? temporary : userData,
        whenReady: () => ({ then() {} }), on() {} }, ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, dialog: {}, shell: {} };
      if (name === './paths.cjs') return { resourceRoot: root, workDir: root, localWorkerElf: '/synthetic-helper.elf', pythonBin: () => 'synthetic-python' };
      if (name === './titles.cjs') return { titleName: title => title };
      if (name === './config.cjs') return { loadSettings: () => ({ rememberPairing }), saveSettings() {} };
      if (name === './local_pc.cjs') return { LocalPcStore: Store };
      if (name === './local_folder.cjs') return { LocalFolderStore: Store };
      if (name === './local_helper.cjs') return { LocalHelper: Store };
      if (name === './save_editor.cjs') return { registerSaveEditor() {}, stopSaveJobs() {}, hasActiveSaveJob: () => saveBusy };
      return originalRequire(name);
    },
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
  const put = (base, selected = identity) => {
    const file = pairingPrefixPath(base, selected);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.alloc(32, 0x29));
    return file;
  };
  return { root, userData, temporary, context, put, setSaveBusy: value => { saveBusy = value; },
    forget: value => handlers.get('transfer:forget-pairing')({}, value) };
}

test('Forget removes stored pairing history without creating an unused session directory', t => {
  const f = fixture(t, false);
  const current = f.put(f.userData), previous = f.put(f.userData, { ...identity, systemVersion: '13600000' });
  const other = f.put(f.userData, { ...identity, hostId: '001122334466' });
  const result = f.forget({ ...identity, userData: '/untrusted-path-is-ignored' });
  assert.equal(result.status, 'unpaired'); assert.equal(result.removed, 2);
  assert.equal(fs.existsSync(current), false); assert.equal(fs.existsSync(previous), false); assert.equal(fs.existsSync(other), true);
  assert.deepEqual(fs.readdirSync(f.temporary), []);
  assert.equal(vm.runInContext('pairingSessionDirectory', f.context), undefined);
  assert.equal(pairingInfo(f.userData, identity).status, 'unpaired');
});

test('Forget clears both saved and already-created session pairings when remembering is disabled', t => {
  const f = fixture(t, false), session = f.context.pairingSessionRoot();
  const files = [f.put(f.userData), f.put(session), f.put(session, { ...identity, systemVersion: '13600000' })];
  const other = f.put(session, { ...identity, hostId: '001122334466' });
  const result = f.forget(identity);
  assert.equal(result.status, 'unpaired'); assert.equal(result.removed, 3);
  for (const file of files) assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(other), true);
  assert.equal(f.context.pairingSessionRoot(), session);
  assert.equal(pairingInfo(session, identity).status, 'unpaired');
  assert.equal(f.forget(identity).removed, 0);
});

test('Forget refuses active transfers, save jobs, storage work and network changes', t => {
  const f = fixture(t), file = f.put(f.userData);
  for (const [setting, reset, message] of [
    ['active = {kind:"download", awaitingSelection:true}', 'active = null', /another transfer/],
    ['storageOperations = 1', 'storageOperations = 0', /save storage/],
    ['networkChangePending = true', 'networkChangePending = false', /network settings/],
  ]) {
    vm.runInContext(setting, f.context);
    assert.throws(() => f.forget(identity), message);
    assert.equal(fs.existsSync(file), true);
    vm.runInContext(reset, f.context);
  }
  f.setSaveBusy(true);
  assert.throws(() => f.forget(identity), /save operation/);
  assert.equal(fs.existsSync(file), true);
  f.setSaveBusy(false);
  assert.equal(f.forget(identity).removed, 1);
});

test('Forget validates the console identity before deleting stored files', t => {
  const f = fixture(t), file = f.put(f.userData);
  for (const value of [undefined, null, {}, { ...identity, hostId: '../elsewhere' },
    { ...identity, hostId: identity.hostId + '\n' }, { ...identity, systemVersion: '14.22' },
    { ...identity, systemVersion: identity.systemVersion + '\n' }]) {
    assert.throws(() => f.forget(value));
    assert.equal(fs.existsSync(file), true);
  }
});

test('Forget reports a filesystem failure instead of reporting a successfully forgotten console', t => {
  const f = fixture(t), file = f.put(f.userData);
  const filename = path.join(__dirname, '../electron/pairing_store.cjs'), module = { exports: {} };
  const load = createRequire(filename);
  const failure = Object.assign(new Error('Synthetic permission denied'), { code: 'EACCES' });
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: name => name === 'node:fs'
    ? { ...fs, unlinkSync: () => { throw failure; } } : load(name) }, { filename });
  assert.throws(() => module.exports.forgetPairings(f.userData, identity), /Synthetic permission denied/);
  assert.equal(fs.existsSync(file), true);
});

test('the preload exposes the Forget route with only a console identity argument', async () => {
  const apis = {}, calls = [];
  const filename = path.join(__dirname, '../electron/preload.cjs');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { process,
    require: name => {
      assert.equal(name, 'electron');
      return { contextBridge: { exposeInMainWorld: (name, api) => { apis[name] = api; } },
        ipcRenderer: { invoke: async (...args) => { calls.push(args); return { status: 'unpaired', removed: 1 }; } } };
    },
  }, { filename });
  const result = await apis.saveTransfer.forgetPairing(identity);
  assert.equal(result.status, 'unpaired');
  assert.deepEqual(calls, [['transfer:forget-pairing', identity]]);
});
