const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { SaveTemps } = require('../electron/save_temps.cjs');
const { LocalPcStore } = require('../electron/local_pc.cjs');
const { LocalFolderStore } = require('../electron/local_folder.cjs');
const { inspectInputs } = require('../electron/save_platform.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');

const OWNER = '0102030405060708', TARGET = '0011223344556677';
const project = path.resolve(__dirname, '..');
const python = process.platform === 'win32' ? 'python' : 'python3';

// Function = Test ZIP
function zip(filename, files) {
  const encoded = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]));
  execFileSync(python, ['-c', 'import base64,json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_STORED) as z:\n for name,data in json.loads(sys.argv[2]).items(): z.writestr(name,base64.b64decode(data))', filename, JSON.stringify(encoded)]);
}

// Function = ZIP Files
function zipFiles(filename) {
  return JSON.parse(execFileSync(python, ['-c', 'import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: print(json.dumps([v.filename for v in z.infolist() if not v.is_dir()]))', filename], { encoding: 'utf8' }));
}

// Function = Test Image
function image(platform, account = OWNER) {
  const bytes = Buffer.alloc(platform === 'ps4' ? 128 : 0x900);
  if (platform === 'ps4') bytes[0] = 1;
  else bytes.write('pfsSKKey', 0x800);
  bytes.write(account, 32);
  return bytes;
}

// Function = Test Key
function key() {
  const bytes = Buffer.alloc(96); bytes.write('pfsSKKey'); bytes.writeUInt16LE(11, 8); return bytes;
}

// Function = Test Workspace
function decryptedFiles(platform, name, title, batch, sameTitle = false, collision = false) {
  const files = {};
  for (const [index, saveName] of (batch ? ['SLOT1', 'SLOT2'] : [name]).entries()) {
    const saveTitle = batch && index && !sameTitle ? (platform === 'ps4' ? 'CUSA54321' : 'PPSA54321') : title;
    const base = batch ? `${saveName}/` : '';
    files[`${base}sce_sys/param.sfo`] = makeSfo(OWNER, saveTitle);
    files[`${base}sce_sys/keystone`] = Buffer.alloc(96);
    files[`${base}game.dat`] = Buffer.from('synthetic game data');
    if (platform === 'ps5') files[`${base}chives.json`] = Buffer.from(JSON.stringify({
      schema_version: 1, platform: 'PS5', title_id: saveTitle, encrypted_name: collision ? 'SAME' : saveName,
      original_image_size_bytes: 524288, pfs: { version: 2, block_size_bytes: 65536, block_count: 8 },
    }));
  }
  return files;
}

// Function = Test Sender
function sender() {
  const value = new EventEmitter();
  value.closed = false; value.events = [];
  value.isDestroyed = () => value.closed;
  value.send = (channel, event) => value.events.push({ channel, ...event });
  return value;
}

// Function = Resign Fixture
async function fixture(t, { platform = 'ps5', localFolder = false, batch = false, remote = false, pause = false,
  sameTitle = false, collision = false, deferredNativeDialog = false } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-prepared-resign-')));
  const temporaryRoot = path.join(root, 'system-temp');
  const storage = path.join(root, 'library'), saves = path.join(storage, 'Saves');
  const title = platform === 'ps4' ? 'CUSA12345' : 'PPSA12345', name = 'sdimg_SAVE';
  await fs.mkdir(path.join(saves, OWNER, title), { recursive: true });
  const pcStore = new LocalPcStore({ canonicalAccountsOnly: true, persistState: false, backupRoot: path.join(root, 'backups') });
  await pcStore.setRoot(saves, { inventory: false });
  const mixedStore = new LocalFolderStore({ backupRoot: path.join(root, 'mixed-backups'),
    inspectInputs: (inputs, options) => inspectInputs(inputs, { ...options, python, resourceRoot: project, workDir: project }) });
  const mixed = await mixedStore.folder(storage);
  const source = path.join(localFolder ? mixed : path.join(saves, OWNER, title), localFolder ? 'unknown.zip' : name);
  const sourceFiles = {};
  for (const filename of (localFolder && batch ? ['SLOT1', 'SLOT2'] : [name])) {
    sourceFiles[filename] = image(platform);
    if (platform === 'ps4') sourceFiles[`${filename.replace(/^sdimg_/i, '')}.bin`] = key();
  }
  if (localFolder) zip(source, sourceFiles);
  else for (const [filename, bytes] of Object.entries(sourceFiles)) await fs.writeFile(path.join(path.dirname(source), filename), bytes);
  const original = await fs.readFile(source);
  const calls = [], remoteCalls = [], remoteErrors = [], dialogs = [], targetPaths = [];
  const dialogState = { deferred: deferredNativeDialog, pending: [] };
  let server, serverUrl = 'http://127.0.0.1:1';
  if (remote) {
    const results = new Map();
    server = http.createServer(async (request, response) => {
      try {
        const url = new URL(request.url, 'http://localhost');
        if (request.method === 'POST' && url.pathname === '/api/v1/jobs') {
          const chunks = []; for await (const chunk of request) chunks.push(chunk);
          const form = await new Request('http://localhost/job', { method: 'POST', headers: request.headers,
            body: Buffer.concat(chunks) }).formData();
          const operation = form.get('operation');
          remoteCalls.push({ operation, platform: form.get('platform'), accountId: form.get('account_id'),
            files: form.getAll('files').map(file => file.name) });
          const jobId = `prepared-${remoteCalls.length}`, result = path.join(root, `${jobId}.zip`);
          const main = localFolder ? 'worker-output' : name;
          const output = operation === 'decrypt' ? decryptedFiles(platform, name, title, batch, sameTitle, collision)
            : platform === 'ps4' ? { [main]: image(platform, TARGET), [`${main.replace(/^sdimg_/i, '')}.bin`]: key() }
              : { [main]: image(platform, TARGET) };
          zip(result, output); results.set(jobId, result);
          response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ job_id: jobId, job_token: 'synthetic' }));
        } else if (url.pathname.endsWith('/result')) {
          response.end(await fs.readFile(results.get(url.pathname.split('/').at(-2))));
        } else {
          response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ status: 'done', logs: [] }));
        }
      } catch (error) { remoteErrors.push(error); response.statusCode = 500; response.end(error.message); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    serverUrl = `http://127.0.0.1:${server.address().port}`;
  }
  const file = path.join(project, 'electron/save_editor.cjs'), loaded = new Module(file, module);
  loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const actualRequire = loaded.require.bind(loaded);
  loaded.require = request => request !== './local_worker.cjs' ? actualRequire(request) : {
    async runLocalWorkerJob(options) {
      calls.push(options);
      options.signal?.throwIfAborted();
      if (pause) await new Promise((resolve, reject) => {
        const aborted = () => reject(Object.assign(new Error('fixture job canceled'), { name: 'AbortError' }));
        options.signal.addEventListener('abort', aborted, { once: true });
        if (options.signal.aborted) aborted();
      });
      let files;
      if (options.operation === 'decrypt') {
        files = decryptedFiles(platform, name, title, batch, sameTitle, collision);
      } else {
        const main = options.params.savename || name;
        files = { [main]: image(platform, options.params.account_id) };
        if (platform === 'ps4') files[`${main.replace(/^sdimg_/i, '')}.bin`] = key();
      }
      zip(options.resultPath, files);
      return { jobId: `job-${calls.length}`, output: options.resultPath };
    },
  };
  loaded._compile(require('node:fs').readFileSync(file, 'utf8'), file);
  const api = loaded.exports, handlers = new Map(), owner = sender(), stranger = sender();
  const state = { saves };
  api.registerSaveEditor({ ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    app: { getPath: name => name === 'temp' ? temporaryRoot : path.join(root, 'userdata') },
    dialog: { showSaveDialog: async options => {
      dialogs.push(options);
      if (dialogState.deferred) return new Promise(resolve => dialogState.pending.push(resolve));
      const selected = targetPaths.shift();
      return selected ? { canceled: false, filePath: selected } : { canceled: true };
    } }, shell: {}, python, resourceRoot: project, workDir: project,
    pcStore, localFolder: mixedStore, ensureLocalWorker: async () => {}, titleName: value => value,
    storageAccess: async (action, id, expectedRoot) => {
      if (expectedRoot && expectedRoot !== state.saves) throw new Error('Save storage changed. Refresh the library.');
      if (id?.startsWith('LocalFolder/')) await mixedStore.validate(id);
      return action({ root: state.saves, libraryRoot: path.dirname(state.saves) });
    },
  });
  t.after(async () => {
    await api.stopSaveJobs();
    if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
    await fs.rm(root, { recursive: true, force: true });
  });
  const call = (name, options, who = owner) => {
    const method = handlers.get(name); assert.equal(typeof method, 'function', `Missing IPC handler ${name}`);
    return method({ sender: who }, options);
  };
  const options = { localSource: localFolder ? 'localfolder' : 'pc', storageRoot: saves,
    entryId: localFolder ? 'LocalFolder/unknown.zip' : `${OWNER}/${title}`, filename: localFolder ? 'unknown.zip' : name,
    accountId: TARGET, useRemoteOracle: remote, oracleHost: '127.0.0.1', serverUrl, workerKey: remote ? 'synthetic-worker-key' : '' };
  return { root, saves, storage, title, name, source, original, options, api, call, owner, stranger, state,
    calls, remoteCalls, remoteErrors, dialogs, dialogState, targetPaths, temp: SaveTemps.system(temporaryRoot).root };
}

// Function = Wait for Dialog
async function waitForDialog(f) {
  const end = Date.now() + 5000;
  while (!f.dialogState.pending.length) {
    if (Date.now() >= end) throw new Error('The native save dialog did not open.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// Function = Wait for Cancellation
async function promptly(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The operation waited for the unresolved native dialog.')), 2000);
    })]);
  } finally { clearTimeout(timer); }
}

for (const platform of ['ps5', 'ps4']) test(`${platform} prepared resign moves one generated copy and retains the original`, async t => {
  const f = await fixture(t, { platform });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal(ready.accountId, TARGET); assert.equal(ready.platform, platform); assert.equal(ready.saveCount, 1);
  assert.equal(typeof ready.temporaryId, 'string'); assert.match(ready.defaultName, /\.zip$/i);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].operation, 'resign');
  assert.equal(f.calls[0].params.account_id, platform === 'ps4' ? TARGET : Buffer.from(TARGET, 'hex').reverse().toString('hex'));
  assert.equal('archivePath' in ready, false); assert.equal('paths' in ready, false);
  const result = await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.equal(result.action, 'move'); assert.equal(result.accountId, TARGET); assert.equal(result.saveCount, 1);
  const directory = path.join(f.saves, TARGET, f.title);
  assert.ok((await fs.readdir(directory)).includes(f.name));
  if (platform === 'ps4') assert.deepEqual(await fs.readFile(path.join(directory, 'SAVE.bin')), key());
  assert.deepEqual(await fs.readFile(f.source), f.original);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(await fs.readdir(f.temp), []);
});

for (const platform of ['ps5', 'ps4']) test(`${platform} canceled Export keeps the ready result for one-job ZIP export retry`, async t => {
  const f = await fixture(t, { platform });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal((await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' })).canceled, true);
  const output = path.join(f.root, 'resigned.zip'); f.targetPaths.push(output);
  const result = await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
  assert.equal(result.action, 'export'); assert.equal(result.output, output);
  assert.deepEqual(zipFiles(output).sort(), (platform === 'ps4' ? [f.name, 'SAVE.bin'] : [f.name]).sort());
  assert.equal(f.calls.length, 1); assert.deepEqual(await fs.readFile(f.source), f.original);
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' }));
});

for (const platform of ['ps4', 'ps5']) test(`${platform} remote prepared resign submits one direct job with the existing account encoding`, async t => {
  const f = await fixture(t, { platform, remote: true });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal(f.calls.length, 0); assert.equal(f.remoteCalls.length, 1);
  const expectedAccount = platform === 'ps4' ? TARGET : Buffer.from(TARGET, 'hex').reverse().toString('hex');
  assert.equal(f.remoteCalls[0].operation, 'resign');
  assert.equal(f.remoteCalls[0].platform, platform); assert.equal(f.remoteCalls[0].accountId, expectedAccount);
  assert.deepEqual(f.remoteCalls[0].files.sort(), (platform === 'ps4' ? [f.name, 'SAVE.bin'] : [f.name]).sort());
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.deepEqual(await fs.readFile(f.source), f.original); assert.deepEqual(f.remoteErrors, []);
});

test('Move collision retains the result for Export without replacing an existing save', async t => {
  const f = await fixture(t), ready = await f.call('save-editor:prepare-resign', f.options);
  const existing = path.join(f.saves, TARGET, f.title, f.name);
  await fs.mkdir(path.dirname(existing), { recursive: true }); await fs.writeFile(existing, 'existing target save');
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves }), /already exists/i);
  assert.equal(await fs.readFile(existing, 'utf8'), 'existing target save');
  f.targetPaths.push(path.join(f.root, 'collision-export.zip'));
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
  assert.equal(f.calls.length, 1); assert.equal(await fs.readFile(existing, 'utf8'), 'existing target save');
});

test('a ready result is bound to its sender even through generic temporary release', async t => {
  const f = await fixture(t), ready = await f.call('save-editor:prepare-resign', f.options);
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves }, f.stranger));
  await Promise.resolve().then(() => f.call('save-editor:release-resign', ready.temporaryId, f.stranger)).catch(() => {});
  await Promise.resolve().then(() => f.call('save-editor:release-temporary', ready.temporaryId, f.stranger)).catch(() => {});
  const result = await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.equal(result.accountId, TARGET); assert.equal(f.calls.length, 1);
});

test('invalid and zero target IDs fail before starting the worker', async t => {
  const f = await fixture(t);
  for (const accountId of ['', '1234', 'not-a-hex-account', '0000000000000000']) {
    await assert.rejects(f.call('save-editor:prepare-resign', { ...f.options, accountId }));
  }
  assert.equal(f.calls.length, 0); assert.deepEqual(await fs.readFile(f.source), f.original);
});

test('export cannot overwrite its original save or an alias of that file', async t => {
  const f = await fixture(t), ready = await f.call('save-editor:prepare-resign', f.options);
  f.targetPaths.push(f.source);
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' }));
  const alias = path.join(f.root, 'source-alias.zip');
  try { await fs.link(f.source, alias); }
  catch (error) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) throw error;
  }
  if (await fs.lstat(alias).catch(() => null)) {
    f.targetPaths.push(alias);
    await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' }));
    assert.deepEqual(await fs.readFile(alias), f.original);
  }
  await f.call('save-editor:release-resign', ready.temporaryId);
  assert.deepEqual(await fs.readFile(f.source), f.original); assert.deepEqual(await fs.readdir(f.temp), []);
});

test('storage changes cannot redirect a prepared Move and the result remains retryable', async t => {
  const f = await fixture(t), ready = await f.call('save-editor:prepare-resign', f.options);
  f.state.saves = path.join(f.root, 'other', 'Saves');
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves }), /storage changed/i);
  f.state.saves = f.saves;
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.equal(f.calls.length, 1);
});

test('closing the sender releases its unused prepared result', async t => {
  const f = await fixture(t), ready = await f.call('save-editor:prepare-resign', f.options);
  f.owner.closed = true; f.owner.emit('destroyed');
  for (let count = 0; count < 100 && (await fs.readdir(f.temp)).length; count++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(await fs.readdir(f.temp), []);
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves }));
});

test('canceling an active resign releases its staging without changing the source', async t => {
  const f = await fixture(t, { pause: true });
  const pending = f.call('save-editor:prepare-resign', f.options);
  const end = Date.now() + 5000;
  while (!f.calls.length) {
    if (Date.now() >= end) throw new Error('The resign job did not start.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const canceled = f.call('save-editor:cancel');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(await canceled, true);
  assert.deepEqual(await fs.readFile(f.source), f.original); assert.deepEqual(await fs.readdir(f.temp), []);
});

test('application shutdown releases an unused prepared result', async t => {
  const f = await fixture(t);
  await f.call('save-editor:prepare-resign', f.options);
  await f.api.stopSaveJobs();
  assert.deepEqual(await fs.readdir(f.temp), []);
  assert.deepEqual(await fs.readFile(f.source), f.original);
});

for (const platform of ['ps4', 'ps5']) test(`${platform} unknown LocalFolder ZIP uses actual SFO titles and target account for Move`, async t => {
  const f = await fixture(t, { platform, localFolder: true, batch: true });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal(ready.saveCount, 2); assert.equal(ready.platform, platform);
  assert.deepEqual(f.calls.map(job => job.operation), ['decrypt', 'encrypt', 'encrypt']);
  const result = await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  assert.equal(result.saveCount, 2);
  for (const [index, title] of [f.title, platform === 'ps4' ? 'CUSA54321' : 'PPSA54321'].entries()) {
    const folder = path.join(f.saves, TARGET, title);
    assert.ok((await fs.readdir(folder)).some(name => name.includes(`SLOT${index + 1}`)));
  }
  assert.deepEqual(await fs.readFile(f.source), f.original);
  assert.deepEqual(await fs.readdir(f.temp), []);
});

for (const platform of ['ps4', 'ps5']) test(`${platform} multi-save Export keeps the existing Game ID folder ZIP format`, async t => {
  const f = await fixture(t, { platform, localFolder: true, batch: true, sameTitle: true });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  const output = path.join(f.root, 'batch-resigned.zip'); f.targetPaths.push(output);
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
  const expected = ['SLOT1', 'SLOT2'].flatMap(name => platform === 'ps4'
    ? [`${f.title}/${name}`, `${f.title}/${name}.bin`] : [`${f.title}/${name}`]);
  assert.deepEqual(zipFiles(output).sort(), expected.sort());
  assert.deepEqual(f.calls.map(job => job.operation), ['decrypt', 'encrypt', 'encrypt']);
  assert.deepEqual(await fs.readFile(f.source), f.original);
  await assert.rejects(fs.lstat(path.join(f.saves, TARGET)), { code: 'ENOENT' });
});

for (const platform of ['ps4', 'ps5']) test(`${platform} remote batch results with identical worker basenames move to their distinct save names`, async t => {
  const f = await fixture(t, { platform, localFolder: true, batch: true, sameTitle: true, remote: true });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  assert.equal(ready.saveCount, 2); assert.equal(f.calls.length, 0);
  assert.deepEqual(f.remoteCalls.map(job => job.operation), ['decrypt', 'encrypt', 'encrypt']);
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves });
  const expected = ['SLOT1', 'SLOT2'].flatMap(name => platform === 'ps4' ? [name, `${name}.bin`] : [name]);
  assert.deepEqual((await fs.readdir(path.join(f.saves, TARGET, f.title))).sort(), expected.sort());
  assert.deepEqual(await fs.readFile(f.source), f.original); assert.deepEqual(f.remoteErrors, []);
});

test('duplicate normalized save names cannot create a partial target account', async t => {
  const f = await fixture(t, { localFolder: true, batch: true, sameTitle: true, collision: true });
  let ready;
  try { ready = await f.call('save-editor:prepare-resign', f.options); }
  catch (error) { assert.match(error.message, /duplicate|same.*name|already exists/i); }
  if (ready) {
    await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'move', storageRoot: f.saves }), /duplicate|same.*name|already exists/i);
    await f.call('save-editor:release-resign', ready.temporaryId);
  }
  await assert.rejects(fs.lstat(path.join(f.saves, TARGET)), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(f.source), f.original);
});

test('a ready result prevents another prepare until it is released', async t => {
  const f = await fixture(t), ready = await f.call('save-editor:prepare-resign', f.options);
  await assert.rejects(f.call('save-editor:prepare-resign', f.options));
  assert.equal(f.calls.length, 1);
  await f.call('save-editor:release-resign', ready.temporaryId);
  const second = await f.call('save-editor:prepare-resign', f.options);
  assert.notEqual(second.temporaryId, ready.temporaryId); assert.equal(f.calls.length, 2);
  await f.call('save-editor:release-resign', second.temporaryId);
});

test('batch Export can retry a packing failure when hardlinks are unavailable', async t => {
  const f = await fixture(t, { platform: 'ps4', localFolder: true, batch: true, sameTitle: true });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  const output = path.join(f.root, 'retry-export.zip'); f.targetPaths.push(output, output);
  const write = fs.writeFile;
  let failed = false;
  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('hardlinks unavailable'), { code: 'ENOTSUP' }); });
  const failure = Object.assign(new Error('packing metadata temporarily unavailable'), { code: 'EIO' });
  t.mock.method(fs, 'writeFile', async (filename, ...options) => {
    if (!failed && path.basename(filename) === 'export-results.json') { failed = true; throw failure; }
    return write(filename, ...options);
  });
  await assert.rejects(f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' }), error => error === failure);
  assert.equal(failed, true);
  await assert.rejects(fs.lstat(output), { code: 'ENOENT' });
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
  assert.deepEqual(zipFiles(output).sort(), [`${f.title}/SLOT1`, `${f.title}/SLOT1.bin`, `${f.title}/SLOT2`, `${f.title}/SLOT2.bin`].sort());
  assert.deepEqual(await fs.readFile(f.source), f.original);
  assert.equal(f.calls.length, 3);
});

test('canceling an unresolved native Export dialog keeps the result retryable and ignores its later answer', async t => {
  const f = await fixture(t, { deferredNativeDialog: true });
  const ready = await f.call('save-editor:prepare-resign', f.options);
  const pending = f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await waitForDialog(f);
  assert.equal(await promptly(f.call('save-editor:cancel')), true);
  await promptly(rejected);
  const late = path.join(f.root, 'late-export.zip');
  f.dialogState.pending.shift()({ canceled: false, filePath: late });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(fs.lstat(late), { code: 'ENOENT' });
  f.dialogState.deferred = false;
  const output = path.join(f.root, 'retry-after-cancel.zip'); f.targetPaths.push(output);
  await f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
  assert.deepEqual(zipFiles(output), [f.name]);
  assert.equal(f.calls.length, 1); assert.deepEqual(await fs.readFile(f.source), f.original);
});

test('shutdown and sender destruction release an unresolved Export without using its later answer', async t => {
  for (const mode of ['shutdown', 'destroyed']) {
    const f = await fixture(t, { deferredNativeDialog: true });
    const ready = await f.call('save-editor:prepare-resign', f.options);
    const pending = f.call('save-editor:finish-resign', { temporaryId: ready.temporaryId, action: 'export' });
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    await waitForDialog(f);
    if (mode === 'shutdown') await promptly(f.api.stopSaveJobs());
    else { f.owner.closed = true; f.owner.emit('destroyed'); }
    await promptly(rejected);
    const end = Date.now() + 5000;
    while ((await fs.readdir(f.temp)).length) {
      if (Date.now() >= end) throw new Error('The closed resign result was not released.');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const late = path.join(f.root, 'late-after-close.zip');
    f.dialogState.pending.shift()({ canceled: false, filePath: late });
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(fs.lstat(late), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(f.source), f.original);
  }
});
