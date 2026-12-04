const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { SaveTemps } = require('../electron/save_temps.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');
const { runZip } = require('../electron/save_editor.cjs');

const project = path.resolve(__dirname, '..');
const python = process.platform === 'win32' ? 'python' : 'python3';

// Function = Temporary Editor Fixture
async function fixture(t) {
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'garlic-save-temp-location-')));
  const temporary = path.join(root, 'system-temp'), userData = path.join(root, 'user-data');
  await fsp.mkdir(temporary); await fsp.mkdir(userData);
  const original = path.join(root, 'encrypted-save');
  const header = Buffer.alloc(0x900); header.write('pfsSKKey', 0x800);
  await fsp.writeFile(original, header);
  const workspace = path.join(root, 'worker-files');
  await fsp.mkdir(path.join(workspace, 'sce_sys'), { recursive: true });
  await fsp.writeFile(path.join(workspace, 'sce_sys', 'param.sfo'), makeSfo('0102030405060708', 'PPSA00001'));
  await fsp.writeFile(path.join(workspace, 'sce_sys', 'keystone'), Buffer.alloc(96, 1));
  await fsp.writeFile(path.join(workspace, 'chives.json'), JSON.stringify({ title_id: 'PPSA00001' }));
  await fsp.writeFile(path.join(workspace, 'game.dat'), 'decrypted bytes');
  const archive = path.join(root, 'worker-result.zip');
  await runZip(python, project, project, 'pack', workspace, archive);
  const stores = [], handlers = new Map(), warnings = [];
  class CapturedTemps extends SaveTemps {
    constructor(base) { super(base); stores.push(this); }
  }
  const filename = path.join(project, 'electron/save_editor.cjs'), actual = createRequire(filename);
  const context = vm.createContext({ module: { exports: {} }, Buffer, process, URL, AbortController, setTimeout, clearTimeout, console: { ...console, warn: (...parts) => warnings.push(parts.join(' ')) },
    require(name) {
      if (name === 'node:os') return { ...os, tmpdir: () => temporary };
      if (name === './save_temps.cjs') return { SaveTemps: CapturedTemps };
      if (name === './local_worker.cjs') return { runLocalWorkerJob: async options => {
        await fsp.copyFile(archive, options.resultPath); return { jobId: 'synthetic-local-job' };
      } };
      return actual(name);
    },
  });
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  const editor = context.module.exports;
  t.after(async () => { await editor.stopSaveJobs(); await fsp.rm(root, { recursive: true, force: true }); });
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
  const event = { sender };
  const common = { operation: 'decrypt', inputs: [original], useRemoteOracle: false, oracleHost: '192.0.2.10',
    ensureLocalWorker: async () => {}, python, resourceRoot: project, workDir: root, userDataRoot: userData };
  const register = () => editor.registerSaveEditor({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    app: { getPath: name => name === 'temp' ? temporary : userData }, dialog: {}, shell: {},
    python, resourceRoot: project, workDir: root, ensureLocalWorker: async () => {},
  });
  return { root, temporary, userData, original, event, common, stores, handlers, editor, register, warnings };
}

test('direct decryption uses system temp and shutdown deletes only its owned working copy', async t => {
  const f = await fixture(t);
  const foreign = path.join(SaveTemps.system(f.temporary).root, 'user-export.zip');
  await fsp.mkdir(path.dirname(foreign), { recursive: true, mode: 0o700 }); await fsp.writeFile(foreign, 'export');
  const legacy = path.join(f.userData, 'save-editor', 'upload-legacy', 'keep.dat');
  await fsp.mkdir(path.dirname(legacy), { recursive: true }); await fsp.writeFile(legacy, 'legacy copy');
  const result = await f.editor.runSaveJob({ ...f.common, sender: f.event.sender });
  assert.equal(path.dirname(path.dirname(result.workspace)), SaveTemps.system(f.temporary).root);
  assert.equal(await fsp.readFile(path.join(result.workspace, 'game.dat'), 'utf8'), 'decrypted bytes');
  assert.ok(!result.workspace.startsWith(f.userData + path.sep));
  await f.editor.stopSaveJobs();
  await assert.rejects(fsp.access(path.dirname(result.workspace)), { code: 'ENOENT' });
  assert.equal(await fsp.readFile(foreign, 'utf8'), 'export');
  assert.equal(await fsp.readFile(legacy, 'utf8'), 'legacy copy');
  assert.equal((await fsp.readFile(f.original)).subarray(0x800, 0x808).toString(), 'pfsSKKey');
});

test('registered decryption ignores renderer temp paths and releases its system-temp data on shutdown', async t => {
  const f = await fixture(t); f.register();
  const result = await f.handlers.get('save-editor:job')(f.event, { ...f.common,
    userDataRoot: path.join(f.root, 'untrusted-user-data'), tempRoot: path.join(f.root, 'untrusted-temp') });
  assert.equal(f.stores[0].root, SaveTemps.system(f.temporary).root);
  assert.equal(path.dirname(path.dirname(result.workspace)), f.stores[0].root);
  await f.editor.stopSaveJobs();
  await assert.rejects(fsp.access(path.dirname(result.workspace)), { code: 'ENOENT' });
  assert.equal(f.event.sender.listenerCount('destroyed'), 0);
  assert.equal((await fsp.stat(f.original)).isFile(), true);
});

test('destroying the editor releases its decrypted working copy without deleting the input', async t => {
  const f = await fixture(t); f.register();
  const result = await f.handlers.get('save-editor:job')(f.event, f.common);
  const released = new Promise(resolve => {
    const original = f.stores[0].release.bind(f.stores[0]);
    f.stores[0].release = async id => { const value = await original(id); resolve(); return value; };
  });
  f.event.sender.emit('destroyed'); await released;
  await assert.rejects(fsp.access(result.workspace), { code: 'ENOENT' });
  assert.equal((await fsp.stat(f.original)).isFile(), true);
});

test('a locked folder is reported without blocking app shutdown and can be retried', async t => {
  const f = await fixture(t); f.register();
  const [store] = f.stores, locked = await store.create(), idle = await store.create();
  const remove = store.remove.bind(store);
  store.remove = async record => {
    if (record.directory === locked.directory) throw Object.assign(new Error('Synthetic file lock'), { code: 'EPERM' });
    return remove(record);
  };
  try {
    await f.editor.stopSaveJobs();
    assert.ok(f.warnings.some(message => message.includes('Synthetic file lock')));
    await assert.rejects(fsp.access(idle.directory), { code: 'ENOENT' });
    assert.equal(store.records.has(locked.id), true);
  } finally { store.remove = remove; }
  await f.editor.stopSaveJobs();
  await assert.rejects(fsp.access(locked.directory), { code: 'ENOENT' });
});
