const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const childProcess = require('node:child_process');
const { LocalPcStore } = require('../electron/local_pc.cjs');
const { LocalFolderStore } = require('../electron/local_folder.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');

const OWNER = '0102030405060708', TARGET = '0011223344556677';
const project = path.resolve(__dirname, '..');
const python = process.platform === 'win32' ? 'python' : 'python3';

// Function = Test ZIP
function writeZip(filename, files) {
  const encoded = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]));
  execFileSync(python, ['-c', 'import base64,json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_STORED) as z:\n for name,data in json.loads(sys.argv[2]).items(): z.writestr(name,base64.b64decode(data))', filename, JSON.stringify(encoded)]);
}

// Function = ZIP Files
function readZip(filename) {
  const text = execFileSync(python, ['-c', 'import base64,json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: print(json.dumps({v.filename:base64.b64encode(z.read(v)).decode() for v in z.infolist() if not v.is_dir()}))', filename], { encoding: 'utf8' });
  return Object.fromEntries(Object.entries(JSON.parse(text)).map(([name, bytes]) => [name, Buffer.from(bytes, 'base64')]));
}

// Function = Test Image
function image(platform) {
  const bytes = Buffer.alloc(platform === 'ps4' ? 128 : 0x900);
  if (platform === 'ps4') bytes[0] = 1;
  else bytes.write('pfsSKKey', 0x800);
  return bytes;
}

// Function = Test Key
function key() {
  const bytes = Buffer.alloc(96); bytes.write('pfsSKKey'); bytes.writeUInt16LE(11, 8); return bytes;
}

// Function = Game Fixture
async function fixture(t, { platform = 'ps5', localFolder = false, duplicateNames = false, partial = false, wrongTitle = false,
  unknownTitle = false, exportFiles = false } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-game-selection-')));
  const library = path.join(root, 'library'), saves = path.join(library, 'Saves');
  const title = platform === 'ps4' ? 'CUSA12345' : 'PPSA12345';
  const game = path.join(saves, OWNER, title);
  await fs.mkdir(game, { recursive: true });
  const pcStore = new LocalPcStore({ canonicalAccountsOnly: true, persistState: false, backupRoot: path.join(root, 'backups') });
  await pcStore.setRoot(saves, { inventory: false });
  const io = { inspections: [], commands: [], afterInspection: null };
  const platformFile = path.join(project, 'electron/save_platform.cjs'), platformModule = new Module(platformFile, module);
  platformModule.filename = platformFile; platformModule.paths = Module._nodeModulePaths(path.dirname(platformFile));
  const platformRequire = platformModule.require.bind(platformModule);
  platformModule.require = name => name !== 'node:child_process' ? platformRequire(name) : { ...childProcess,
    execFile(command, args, options, callback) {
      if (!args.includes('inspect-inputs')) return childProcess.execFile(command, args, options, callback);
      io.inspections.push([...args]);
      return childProcess.execFile(command, args, options, (error, stdout, stderr) => {
        Promise.resolve().then(() => io.afterInspection?.()).then(() => callback(error, stdout, stderr), callback);
      });
    },
  };
  platformModule._compile(require('node:fs').readFileSync(platformFile, 'utf8'), platformFile);
  const platformApi = platformModule.exports;
  const mixedStore = new LocalFolderStore({ backupRoot: path.join(root, 'mixed-backups'),
    inspectInputs: (inputs, options) => platformApi.inspectInputs(inputs, { ...options, python, resourceRoot: project, workDir: project }),
    inspectArchives: (filenames, options) => platformApi.inspectArchives(filenames, { ...options, python, resourceRoot: project, workDir: project }) });
  const mixed = await mixedStore.folder(library);
  const originals = new Map(), selected = [];
  for (let index = 1; index <= 2; index++) {
    const name = `sdimg_SLOT${index}`, sourceFiles = { [name]: image(platform) };
    if (platform === 'ps4') sourceFiles[`SLOT${index}.bin`] = key();
    if (localFolder) {
      const relative = duplicateNames ? `${index}/${title}/pack.zip` : `${unknownTitle ? 'mixed' : title}/pack${index}.zip`;
      const filename = path.basename(relative), source = path.join(mixed, relative);
      await fs.mkdir(path.dirname(source), { recursive: true }); writeZip(source, sourceFiles);
      originals.set(source, await fs.readFile(source));
      selected.push({ entryId: `LocalFolder/${relative}`, filename });
    } else {
      for (const [filename, bytes] of Object.entries(sourceFiles)) {
        const source = path.join(game, filename); await fs.writeFile(source, bytes); originals.set(source, bytes);
      }
      selected.push({ entryId: `${OWNER}/${title}`, filename: name });
    }
  }
  const calls = [], imports = [], paths = [], openPaths = [], dialogs = [], owner = new EventEmitter();
  owner.closed = false; owner.isDestroyed = () => owner.closed; owner.send = () => {};
  const importEncrypted = pcStore.importEncrypted.bind(pcStore);
  pcStore.importEncrypted = (...args) => { imports.push(args); return importEncrypted(...args); };
  const filename = path.join(project, 'electron/save_editor.cjs'), loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const actualRequire = loaded.require.bind(loaded);
  loaded.require = name => {
    if (name === './save_platform.cjs') return platformApi;
    if (name === 'node:child_process') return { ...childProcess, spawn(command, args, ...options) {
      if (args[0] === '-m' && args[1] === 'poc.dt_save_editor') io.commands.push([...args]);
      return childProcess.spawn(command, args, ...options);
    } };
    if (name !== './local_worker.cjs') return actualRequire(name);
    return {
    async runLocalWorkerJob(options) {
      const files = readZip(options.inputArchive);
      const mains = Object.entries(files).filter(([, bytes]) => platform === 'ps4'
        ? bytes[0] === 1 : bytes.subarray(0x800, 0x808).equals(Buffer.from('pfsSKKey'))).map(([name]) => path.basename(name));
      calls.push({ ...options, files, mains });
      let output = {};
      if (options.operation === 'decrypt') {
        const names = partial ? mains.slice(0, 1) : mains;
        for (const name of names) {
          const actualTitle = wrongTitle ? (platform === 'ps4' ? 'CUSA54321' : 'PPSA54321') : title;
          output[`${name}/sce_sys/param.sfo`] = makeSfo(OWNER, actualTitle);
          output[`${name}/sce_sys/keystone`] = Buffer.alloc(96);
          output[`${name}/game.dat`] = Buffer.from(`synthetic ${name}`);
          if (exportFiles) {
            output[`${name}/replace.dat`] = Buffer.from('original replacement bytes');
            output[`${name}/remove.dat`] = Buffer.from('original removable bytes');
          }
          if (platform === 'ps5') output[`${name}/chives.json`] = Buffer.from(JSON.stringify({
            schema_version: 1, platform: 'PS5', title_id: actualTitle, encrypted_name: name,
            original_image_size_bytes: 524288, pfs: { version: 2, block_size_bytes: 65536, block_count: 8 },
          }));
        }
      } else {
        const name = options.params.savename || mains[0];
        output[name] = image(platform);
        if (platform === 'ps4') output[`${name.replace(/^sdimg_/i, '')}.bin`] = key();
      }
      writeZip(options.resultPath, output);
      return { jobId: `game-job-${calls.length}`, output: options.resultPath };
    },
    };
  };
  loaded._compile(require('node:fs').readFileSync(filename, 'utf8'), filename);
  const api = loaded.exports, handlers = new Map();
  api.registerSaveEditor({ ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, app: { getPath: () => path.join(root, 'userdata') },
    dialog: {
      showSaveDialog: async options => { dialogs.push(options); const output = paths.shift(); return output ? { canceled: false, filePath: output } : { canceled: true }; },
      showOpenDialog: async () => { const filePaths = openPaths.shift(); return filePaths ? { canceled: false, filePaths } : { canceled: true }; },
    },
    shell: {}, python, resourceRoot: project, workDir: project, pcStore, localFolder: mixedStore,
    titleName: value => value, ensureLocalWorker: async () => {},
    storageAccess: async (action, id, expectedRoot) => {
      if (expectedRoot && expectedRoot !== saves) throw new Error('Save storage changed. Refresh the library.');
      if (id?.startsWith('LocalFolder/')) await mixedStore.validate(id);
      return action({ root: saves, libraryRoot: library });
    },
  });
  t.after(async () => { await api.stopSaveJobs(); await fs.rm(root, { recursive: true, force: true }); });
  const call = (name, options, who = owner) => {
    const handler = handlers.get(name); assert.equal(typeof handler, 'function', `Missing IPC handler ${name}`);
    return handler({ sender: who }, options);
  };
  const options = { localSource: localFolder ? 'localfolder' : 'pc', storageRoot: saves,
    ...selected[0], files: selected, scope: { owner: localFolder ? 'localfolder' : OWNER, titleId: localFolder && unknownTitle ? '' : title, platform },
    accountId: TARGET, useRemoteOracle: false, oracleHost: '127.0.0.1', workerKey: '', serverUrl: 'http://127.0.0.1:1' };
  return { root, library, saves, game, title, mixed, originals, selected, calls, imports, paths, openPaths, dialogs, owner, options, api, call, io };
}

// Function = Check Originals
async function originalFiles(f) {
  for (const [filename, bytes] of f.originals) assert.deepEqual(await fs.readFile(filename), bytes);
}

for (const platform of ['ps4', 'ps5']) test(`${platform} game Decrypt includes both logical saves and their required files`, async t => {
  const f = await fixture(t, { platform });
  const result = await f.call('save-editor:decrypt-selection', f.options);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].operation, 'decrypt');
  assert.deepEqual(f.calls[0].mains.sort(), ['sdimg_SLOT1', 'sdimg_SLOT2']);
  assert.equal(Object.keys(f.calls[0].files).length, platform === 'ps4' ? 4 : 2);
  assert.equal(result.platform, platform);
  assert.equal(result.info.files.filter(file => file.path.endsWith('/sce_sys/param.sfo')).length, 2);
  assert.equal(result.info.saves.length, 2);
  await originalFiles(f);
  await f.call('save-editor:release-temporary', result.temporaryId);
});

for (const platform of ['ps4', 'ps5']) test(`${platform} game Resign moves both prepared saves in one atomic import`, async t => {
  const f = await fixture(t, { platform });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal(ready.saveCount, 2);
  assert.deepEqual(f.calls.map(job => [job.operation, job.mains.length]), [['resign', 1], ['resign', 1]]);
  const result = await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.equal(result.saveCount, 2); assert.equal(f.imports.length, 1); assert.equal(f.imports[0][1].length, 2);
  const files = await fs.readdir(path.join(f.saves, TARGET, f.title));
  assert.deepEqual(files.sort(), (platform === 'ps4'
    ? ['sdimg_SLOT1', 'SLOT1.bin', 'sdimg_SLOT2', 'SLOT2.bin'] : ['sdimg_SLOT1', 'sdimg_SLOT2']).sort());
  await originalFiles(f);
});

for (const platform of ['ps4', 'ps5']) test(`${platform} original game Export preserves raw names and hidden companions`, async t => {
  const f = await fixture(t, { platform });
  const output = path.join(f.root, 'originals.zip'); f.paths.push(output);
  const result = await f.call('save-editor:export-original-selection', f.options);
  assert.equal(result.output, output); assert.equal(result.saveCount, 2); assert.equal(f.calls.length, 0);
  const files = readZip(output);
  assert.deepEqual(Object.keys(files).sort(), [...f.originals.keys()].map(filename => path.basename(filename)).sort());
  for (const [filename, bytes] of f.originals) assert.deepEqual(files[path.basename(filename)], bytes);
  await originalFiles(f);
});

test('LocalFolder original Export keeps nested ZIPs as unchanged ZIP files', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true });
  const output = path.join(f.root, 'nested-originals.zip'); f.paths.push(output);
  const result = await f.call('save-editor:export-original-selection', f.options);
  assert.equal(result.saveCount, 2); assert.equal(f.calls.length, 0);
  const files = readZip(output);
  assert.deepEqual(Object.keys(files).sort(), ['pack1.zip', 'pack2.zip']);
  for (const [filename, bytes] of f.originals) assert.deepEqual(files[path.basename(filename)], bytes);
  await originalFiles(f);
});

test('LocalFolder original Export rejects duplicate leaf names without changing the destination', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true, duplicateNames: true });
  const output = path.join(f.root, 'keep.zip'); await fs.writeFile(output, 'keep existing export'); f.paths.push(output);
  await assert.rejects(f.call('save-editor:export-original-selection', f.options), /duplicate|same.*name|conflict|repeat.*filename/i);
  assert.equal(await fs.readFile(output, 'utf8'), 'keep existing export');
  assert.equal(f.calls.length, 0); await originalFiles(f);
});

test('a stale or invalid game scope cannot decrypt, resign or export a subset', async t => {
  const f = await fixture(t), output = path.join(f.root, 'must-not-exist.zip');
  const invalids = [
    { files: f.selected.slice(0, 1) },
    { files: [f.selected[0], f.selected[0]] },
    { scope: { ...f.options.scope, owner: TARGET } },
    { scope: { ...f.options.scope, titleId: 'PPSA54321' } },
    { scope: { ...f.options.scope, platform: 'ps4' } },
    { files: [f.selected[0], { entryId: `${TARGET}/${f.title}`, filename: f.selected[1].filename }] },
  ];
  for (const invalid of invalids) {
    for (const method of ['save-editor:decrypt-selection', 'save-editor:prepare-resign', 'save-editor:export-original-selection']) {
      f.paths.push(output);
      await assert.rejects(f.call(method, { ...f.options, ...invalid }));
    }
  }
  assert.equal(f.calls.length, 0); await originalFiles(f);
  await assert.rejects(fs.lstat(output), { code: 'ENOENT' });
});

test('new or missing game files invalidate the captured full-group selection', async t => {
  const f = await fixture(t), added = path.join(f.game, 'sdimg_NEW');
  await fs.writeFile(added, image('ps5'));
  await assert.rejects(f.call('save-editor:decrypt-selection', f.options));
  await fs.unlink(added);
  await fs.unlink([...f.originals.keys()][0]);
  await assert.rejects(f.call('save-editor:prepare-resign', f.options));
  assert.equal(f.calls.length, 0);
});

test('a game Move collision cannot publish the other prepared save partially', async t => {
  const f = await fixture(t, { platform: 'ps4' });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  const existing = path.join(f.saves, TARGET, f.title, 'sdimg_SLOT2');
  await fs.mkdir(path.dirname(existing), { recursive: true }); await fs.writeFile(existing, 'existing save');
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves }), /already exists/i);
  assert.deepEqual(await fs.readdir(path.dirname(existing)), ['sdimg_SLOT2']);
  assert.equal(await fs.readFile(existing, 'utf8'), 'existing save'); await originalFiles(f);
  await f.call('save-editor:release-resign', ready.temporaryId);
});

test('canceling original game Export leaves all originals and the worker untouched', async t => {
  const f = await fixture(t);
  assert.equal((await f.call('save-editor:export-original-selection', f.options)).canceled, true);
  assert.equal(f.calls.length, 0); await originalFiles(f);
});

test('original game Export cannot overwrite a hardlink to a hidden PS4 companion', async t => {
  const f = await fixture(t, { platform: 'ps4' }), victim = [...f.originals.keys()].at(-1);
  const alias = path.join(f.root, 'alias.zip');
  try { await fs.link(victim, alias); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) { t.skip('Hardlinks are unavailable.'); return; }
    throw error;
  }
  f.paths.push(alias);
  await assert.rejects(f.call('save-editor:export-original-selection', f.options));
  assert.deepEqual(await fs.readFile(alias), f.originals.get(victim)); await originalFiles(f);
});

for (const failure of ['partial', 'wrongTitle']) test(`game Decrypt rejects a ${failure} worker result`, async t => {
  const f = await fixture(t, { [failure]: true });
  await assert.rejects(f.call('save-editor:decrypt-selection', f.options));
  assert.equal(f.calls.length, 1);
  for (const job of f.calls) await assert.rejects(fs.access(path.dirname(job.resultPath)), { code: 'ENOENT' });
  await originalFiles(f);
});

// Function = Check ZIP Cleanup Failure
test('a failed worker ZIP removal does not publish an editor result or strand the extracted save', async t => {
  const f = await fixture(t);
  const unlink = fs.unlink.bind(fs);
  t.mock.method(fs, 'unlink', filename => {
    if (f.calls.some(job => job.resultPath === filename)) throw new Error('Synthetic ZIP cleanup failure');
    return unlink(filename);
  });
  const request = { ...f.options, operation: 'decrypt', inputs: [...f.originals.keys()].slice(0, 1), retainDecryptedArchive: true };
  await assert.rejects(f.call('save-editor:job', request), /Synthetic ZIP cleanup failure/);
  assert.equal(f.calls.length, 1);
  await assert.rejects(fs.access(path.dirname(f.calls[0].resultPath)), { code: 'ENOENT' });
  assert.equal(f.owner.listenerCount('destroyed'), 0);
  await originalFiles(f);
});

test('LocalFolder game Decrypt processes every selected archive independently', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true });
  const result = await f.call('save-editor:decrypt-selection', f.options);
  assert.equal(f.calls.length, 2); assert.ok(f.calls.every(job => job.operation === 'decrypt' && job.mains.length === 1));
  assert.equal(f.io.inspections.length, 1);
  assert.equal(f.io.commands.filter(args => args[2] === 'pack').length, 0);
  assert.deepEqual(await fs.readdir(path.dirname(result.workspace)), ['workspace']);
  assert.equal(result.info.files.filter(file => file.path.endsWith('/sce_sys/param.sfo')).length, 2);
  assert.equal(result.info.saves.length, 2); await originalFiles(f);
  await f.call('save-editor:release-temporary', result.temporaryId);
  const next = await f.call('save-editor:decrypt-selection', f.options);
  assert.equal(f.io.inspections.length, 2, 'a later operation must inspect the archives again');
  await f.call('save-editor:release-temporary', next.temporaryId);
});

test('LocalFolder unknown-game Resign uses actual SFO titles and moves every selected archive together', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true, unknownTitle: true });
  assert.equal(f.options.scope.titleId, '');
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal(ready.saveCount, 2);
  assert.equal(f.calls.filter(job => job.operation === 'decrypt').length, 2);
  assert.equal(f.calls.filter(job => job.operation === 'encrypt').length, 2);
  assert.equal(f.io.inspections.length, 1);
  assert.equal(f.io.commands.filter(args => args[2] === 'pack' && args.at(-1).includes('decrypted-group-')).length, 0);
  const result = await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.equal(result.saveCount, 2); assert.equal(f.imports.length, 1); assert.equal(f.imports[0][1].length, 2);
  assert.deepEqual((await fs.readdir(path.join(f.saves, TARGET, f.title))).sort(), ['sdimg_SLOT1', 'SLOT1.bin', 'sdimg_SLOT2', 'SLOT2.bin'].sort());
  await originalFiles(f);
});

test('a ZIP changed while its first inspection completes cannot reach a worker through cached metadata', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true });
  const selected = [...f.originals.keys()][0], changed = Buffer.concat([f.originals.get(selected), Buffer.from('changed after inspection')]);
  let edited = false;
  f.io.afterInspection = async () => {
    if (!edited) { edited = true; await fs.writeFile(selected, changed); }
  };
  await assert.rejects(f.call('save-editor:decrypt-selection', f.options), /changed|refresh/i);
  assert.equal(edited, true); assert.equal(f.calls.length, 0); assert.equal(f.io.inspections.length, 1);
  assert.deepEqual(await fs.readFile(selected), changed);
  for (const [filename, bytes] of f.originals) if (filename !== selected) assert.deepEqual(await fs.readFile(filename), bytes);
});

test('decrypted game Export protects original ZIPs and hardlinks while Cancel keeps the workspace open', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true });
  const opened = await f.call('save-editor:decrypt-selection', f.options);
  assert.equal(await f.call('save-editor:export-decrypted', opened.temporaryId), null);
  assert.equal((await fs.stat(opened.workspace)).isDirectory(), true);
  const originals = [...f.originals.keys()];
  f.paths.push(originals[0]);
  await assert.rejects(f.call('save-editor:export-decrypted', opened.temporaryId));
  const alias = path.join(f.root, 'original-alias.zip');
  try { await fs.link(originals[1], alias); }
  catch (error) { if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) throw error; }
  if (await fs.lstat(alias).catch(() => null)) {
    f.paths.push(alias);
    await assert.rejects(f.call('save-editor:export-decrypted', opened.temporaryId));
    assert.deepEqual(await fs.readFile(alias), f.originals.get(originals[1]));
  }
  const output = path.join(f.root, 'decrypted-copy.zip'); f.paths.push(output);
  assert.equal(await f.call('save-editor:export-decrypted', opened.temporaryId), output);
  assert.equal(Object.keys(readZip(output)).filter(name => name.endsWith('/sce_sys/param.sfo')).length, 2);
  assert.equal((await fs.stat(opened.workspace)).isDirectory(), true);
  await originalFiles(f);
  await f.call('save-editor:release-temporary', opened.temporaryId);
});

test('single decrypted Export protects the selected PS4 image and its detected companion', async t => {
  const f = await fixture(t, { platform: 'ps4' });
  const input = path.join(f.game, 'sdimg_SLOT1'), companion = path.join(f.game, 'SLOT1.bin');
  const opened = await f.call('save-editor:job', { ...f.options, operation: 'decrypt', inputs: [input] });
  assert.deepEqual(Object.keys(f.calls[0].files).sort(), ['SLOT1.bin', 'sdimg_SLOT1']);
  assert.equal(await f.call('save-editor:export-decrypted', opened.temporaryId), null);
  const inside = path.join(opened.workspace, 'exported.zip');
  f.paths.push(inside);
  await assert.rejects(f.call('save-editor:export-decrypted', opened.temporaryId), /outside GarlicTransfer/);
  await assert.rejects(fs.access(inside), { code: 'ENOENT' });
  for (const destination of [input, companion]) {
    f.paths.push(destination);
    await assert.rejects(f.call('save-editor:export-decrypted', opened.temporaryId), /original save/i);
  }
  const alias = path.join(f.root, 'companion-alias.zip');
  try { await fs.link(companion, alias); }
  catch (error) { if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) throw error; }
  if (await fs.lstat(alias).catch(() => null)) {
    f.paths.push(alias);
    await assert.rejects(f.call('save-editor:export-decrypted', opened.temporaryId), /original save/i);
    assert.deepEqual(await fs.readFile(alias), f.originals.get(companion));
  }
  const output = path.join(f.root, 'single-decrypted.zip'); f.paths.push(output);
  assert.equal(await f.call('save-editor:export-decrypted', opened.temporaryId), output);
  assert.equal(Object.keys(readZip(output)).filter(name => name.endsWith('/sce_sys/param.sfo')).length, 1);
  assert.equal((await fs.stat(opened.workspace)).isDirectory(), true);
  await originalFiles(f);
  await f.call('save-editor:release-temporary', opened.temporaryId);
});

for (const platform of ['ps4', 'ps5']) for (const mode of ['single', 'group', 'combined']) {
  test(`${platform} ${mode} decrypted ZIP exports current edits, replacements, additions and deletions on every export`, async t => {
    const f = await fixture(t, { platform, exportFiles: true, localFolder: mode === 'combined' });
    const inputs = [...f.originals.keys()].filter(filename => path.basename(filename).includes('SLOT1'));
    const opened = await f.call(mode === 'single' ? 'save-editor:job' : 'save-editor:decrypt-selection', mode === 'single'
      ? { ...f.options, operation: 'decrypt', inputs }
      : f.options);
    assert.ok(opened.temporaryId);
    assert.equal(Object.hasOwn(opened, 'archivePath'), false);
    assert.equal(f.io.commands.filter(args => args[2] === 'pack').length, 0);
    for (const job of f.calls) await assert.rejects(fs.access(job.resultPath), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(path.dirname(opened.workspace)), ['workspace']);
    const edited = opened.info.files.find(file => file.path.endsWith('/game.dat')).path;
    const folder = edited.slice(0, -'game.dat'.length);
    const replacement = path.join(f.root, 'replacement-source.dat'), added = path.join(f.root, 'added.dat');
    await fs.writeFile(replacement, Buffer.from([0, 255, 1, 254]));
    await fs.writeFile(added, 'new file');
    await f.call('save-editor:write', { root: opened.workspace, path: edited, data: Buffer.from('saved edit').toString('base64') });
    f.openPaths.push([replacement]);
    await f.call('save-editor:replace', { root: opened.workspace, path: `${folder}replace.dat` });
    f.openPaths.push([added]);
    await f.call('save-editor:add', { root: opened.workspace });
    await f.call('save-editor:delete', { root: opened.workspace, path: `${folder}remove.dat` });
    const output = path.join(f.root, 'current-decrypted.zip');
    f.paths.push(output);
    assert.equal(await f.call('save-editor:export-decrypted', opened.temporaryId), output);
    const first = readZip(output);
    assert.equal(first[edited]?.toString(), 'saved edit');
    assert.deepEqual(first[`${folder}replace.dat`], Buffer.from([0, 255, 1, 254]));
    assert.equal(first['added.dat']?.toString(), 'new file');
    assert.equal(Object.hasOwn(first, `${folder}remove.dat`), false);
    assert.equal(Object.keys(first).filter(name => name.endsWith('/sce_sys/param.sfo')).length, mode === 'single' ? 1 : 2);
    await f.call('save-editor:write', { root: opened.workspace, path: edited, data: Buffer.from('later saved edit').toString('base64') });
    await f.call('save-editor:delete', { root: opened.workspace, path: 'added.dat' });
    f.paths.push(output);
    assert.equal(await f.call('save-editor:export-decrypted', opened.temporaryId), output);
    const second = readZip(output);
    assert.equal(second[edited]?.toString(), 'later saved edit');
    assert.equal(Object.hasOwn(second, 'added.dat'), false);
    assert.equal(first[edited]?.toString(), 'saved edit');
    assert.equal(f.io.commands.filter(args => args[2] === 'pack').length, 2);
    assert.deepEqual(await fs.readdir(path.dirname(opened.workspace)), ['workspace']);
    await originalFiles(f);
    assert.equal((await fs.stat(opened.workspace)).isDirectory(), true);
    await f.call('save-editor:release-temporary', opened.temporaryId);
  });
}

for (const mode of ['single', 'group']) test(`decrypted ${mode} ownership and sender destruction protect and release its workspace`, async t => {
  const f = await fixture(t), opened = await f.call(mode === 'single' ? 'save-editor:job' : 'save-editor:decrypt-selection', mode === 'single'
    ? { ...f.options, operation: 'decrypt', inputs: [...f.originals.keys()].slice(0, 1) }
    : f.options);
  const stranger = new EventEmitter(); stranger.isDestroyed = () => false; stranger.send = () => {};
  await assert.rejects(async () => f.call('save-editor:export-decrypted', opened.temporaryId, stranger));
  await Promise.resolve().then(() => f.call('save-editor:release-temporary', opened.temporaryId, stranger)).catch(() => {});
  assert.equal((await fs.stat(opened.workspace)).isDirectory(), true);
  f.owner.closed = true; f.owner.emit('destroyed');
  const end = Date.now() + 5000;
  while (await fs.lstat(opened.workspace).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) {
    if (Date.now() >= end) throw new Error('The destroyed sender retained a decrypted game workspace.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await originalFiles(f);
});

test('destroying the sender during decrypted Export cancels publication after its archive is staged', async t => {
  const f = await fixture(t), opened = await f.call('save-editor:decrypt-selection', f.options);
  const output = path.join(f.root, 'must-not-publish.zip'); f.paths.push(output);
  const open = fs.open;
  let resume, staged;
  const entered = new Promise(resolve => { staged = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  t.mock.method(fs, 'open', async (filename, ...options) => {
    const handle = await open(filename, ...options);
    if (options[0] === 'r+' && path.basename(filename) === 'result.zip'
        && path.basename(path.dirname(filename)).startsWith('.garlic-resign-')) { staged(); await gate; }
    return handle;
  });
  const pending = f.call('save-editor:export-decrypted', opened.temporaryId);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  let timer;
  try {
    await Promise.race([entered, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The decrypted Export did not stage its archive.')), 5000);
    })]);
    assert.equal(f.api.hasActiveSaveJob(), true);
    f.owner.closed = true; f.owner.emit('destroyed');
    assert.equal((await fs.stat(opened.workspace)).isDirectory(), true);
  } finally { clearTimeout(timer); resume(); }
  await rejected;
  await assert.rejects(fs.lstat(output), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(opened.workspace), { code: 'ENOENT' });
  await originalFiles(f);
});
