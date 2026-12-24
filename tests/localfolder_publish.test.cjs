const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { SaveTemps } = require('../electron/save_temps.cjs');
const { LocalPcStore } = require('../electron/local_pc.cjs');
const { LocalFolderStore } = require('../electron/local_folder.cjs');
const { inspectInputs } = require('../electron/save_platform.cjs');
const { registerSaveEditor, hasActiveSaveJob } = require('../electron/save_editor.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');

const execute = promisify(execFile);
const python = process.platform === 'win32' ? 'python' : 'python3';
const project = path.resolve(__dirname, '..');
const OWNER = '0102030405060708';
const TARGET = '1122334455667788';

// Function = Test Image
function image(platform, payload = 'encrypted save') {
  const bytes = Buffer.alloc(platform === 'ps4' ? 128 : 0x900);
  if (platform === 'ps4') bytes[0] = 1;
  else bytes.write('pfsSKKey', 0x800);
  bytes.write(payload, 32);
  return bytes;
}

// Function = Test Key
function companion() {
  const bytes = Buffer.alloc(96);
  bytes.write('pfsSKKey');
  bytes.writeUInt16LE(11, 8);
  return bytes;
}

// Function = Test ZIP
async function zip(filename, files) {
  const encoded = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]));
  await execute(python, ['-c', [
    'import base64,json,sys,zipfile',
    'with zipfile.ZipFile(sys.argv[1],"w",compression=zipfile.ZIP_DEFLATED) as output:',
    ' for name,data in json.loads(sys.argv[2]).items(): output.writestr(name,base64.b64decode(data))',
  ].join('\n'), filename, JSON.stringify(encoded)]);
  return filename;
}

// Function = Test Workspace
function workspaceFiles(saves) {
  const files = {};
  for (const save of saves) {
    const base = saves.length === 1 ? '' : `${save.name}/`;
    files[`${base}sce_sys/param.sfo`] = makeSfo(save.owner || OWNER, save.title);
    files[`${base}sce_sys/keystone`] = Buffer.alloc(96, 1);
    files[`${base}game.dat`] = Buffer.from(save.payload || `payload for ${save.name}`);
    if (save.metadata !== false) {
      files[`${base}chives.json`] = Buffer.from(JSON.stringify({
        schema_version: 1, platform: save.title.startsWith('CUSA') ? 'PS4' : 'PS5',
        title_id: save.title, encrypted_name: save.name,
        original_image_size_bytes: 524288,
        pfs: { version: 2, block_size_bytes: 65536, block_count: 8 },
      }));
    }
  }
  return files;
}

// Function = Test Wait
async function until(check) {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() >= end) throw new Error('The mock worker did not reach the expected phase.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// Function = Publish Fixture
async function fixture(t, saves, { sourceName = saves[0].name, sourceZip = false, missingResultKey = false, pauseEncrypt = 0 } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-localfolder-publish-')));
  const temporaryRoot = path.join(root, 'system-temp');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storageRoot = path.join(root, 'Saves');
  await fs.mkdir(storageRoot);
  const pcStore = new LocalPcStore({ canonicalAccountsOnly: true, persistState: false,
    backupRoot: path.join(root, 'backups') });
  await pcStore.setRoot(storageRoot, { inventory: false });
  const localFolder = new LocalFolderStore({ backupRoot: path.join(root, 'mixed-backups'),
    inspectInputs: inputs => inspectInputs(inputs, { python, resourceRoot: project, workDir: project }) });
  const mixedRoot = await localFolder.folder(root);
  const platform = saves[0].title.startsWith('CUSA') ? 'ps4' : 'ps5';
  const sourceFiles = {};
  for (const save of saves) {
    sourceFiles[save.name] = image(platform);
    if (platform === 'ps4') sourceFiles[`${save.name.replace(/^sdimg_/i, '')}.bin`] = companion();
  }
  const filename = sourceZip ? 'random-saves.zip' : sourceName;
  const selected = path.join(mixedRoot, filename);
  if (sourceZip) await zip(selected, sourceFiles);
  else for (const [name, bytes] of Object.entries(sourceFiles)) await fs.writeFile(path.join(mixedRoot, name), bytes);
  const original = await fs.readFile(selected);
  const decryptedArchive = await zip(path.join(root, 'decrypted.zip'), workspaceFiles(saves));
  const records = [], results = new Map(), produced = [], localCalls = [], errors = [], state = { blocked: false };
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'POST' && url.pathname === '/api/v1/jobs') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const form = await new Request('http://localhost/job', { method: 'POST', headers: request.headers,
          body: Buffer.concat(chunks) }).formData();
        const record = { operation: form.get('operation'), platform: form.get('platform'), accountId: form.get('account_id'),
          inputs: form.getAll('files').map(file => file.name) };
        records.push(record);
        const jobId = `job-${records.length}`;
        if (record.operation === 'decrypt') results.set(jobId, decryptedArchive);
        else {
          const index = records.filter(job => job.operation === 'encrypt').length;
          const uploaded = path.join(root, `${jobId}-upload.zip`);
          await fs.writeFile(uploaded, Buffer.from(await form.getAll('files')[0].arrayBuffer()));
          const payload = await execute(python, ['-c',
            'import sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read("game.dat"))', uploaded]);
          record.payload = payload.stdout;
          const main = image(record.platform, `target:${record.accountId}`);
          const files = { [`worker-output-${index}`]: main };
          if (record.platform === 'ps4' && !missingResultKey) files[`worker-output-${index}.bin`] = companion();
          const result = await zip(path.join(root, `${jobId}.zip`), files);
          produced.push(main);
          results.set(jobId, result);
          if (index === pauseEncrypt) record.paused = true;
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ job_id: jobId, status: 'queued' }));
      } else if (url.pathname.endsWith('/result')) {
        const jobId = url.pathname.split('/').at(-2);
        response.setHeader('Content-Type', 'application/zip');
        response.end(await fs.readFile(results.get(jobId)));
      } else {
        const id = Number(url.pathname.split('/').at(-1).replace('job-', '')) - 1;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ status: records[id]?.paused ? 'queued' : 'done', logs: [] }));
      }
    } catch (error) {
      errors.push(error);
      response.statusCode = 500;
      response.end(error.message);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(errors, []);
  });
  const handlers = new Map();
  registerSaveEditor({ ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    app: { getPath: name => name === 'temp' ? temporaryRoot : path.join(root, 'userdata') }, dialog: {}, shell: {}, python, resourceRoot: project, workDir: project,
    pcStore, localFolder, titleName: value => value,
    requireLocalFolderAvailable: () => { if (state.blocked) throw new Error('Transfer active.'); },
    ensureLocalWorker: async () => { localCalls.push('ensure'); if (state.localError) throw new Error(state.localError); },
    storageAccess: async (action, entryId, expectedRoot) => {
      if (expectedRoot && expectedRoot !== storageRoot) throw new Error('Save storage changed. Refresh the library.');
      if (entryId) await localFolder.validate(entryId);
      return action({ libraryRoot: root, root: storageRoot });
    },
  });
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
  const options = { operation: 'resign', entryId: `LocalFolder/${filename}`, filename, storageRoot,
    accountId: TARGET, useCurrentAccount: false, useRemoteOracle: true,
    serverUrl: `http://127.0.0.1:${server.address().port}`, workerKey: 'test-key', pollIntervalMs: 1, timeoutMs: 10000 };
  const call = (name, value) => handlers.get(`save-editor:${name}`)({ sender }, value);
  const callAs = (otherSender, name, value) => handlers.get(`save-editor:${name}`)({ sender: otherSender }, value);
  return { root, temp: SaveTemps.system(temporaryRoot).root, storageRoot, mixedRoot, selected, original, pcStore, records, produced, localCalls,
    options, call, callAs, state, publish: extra => call('publish-localfolder', { ...options, ...extra }) };
}

for (const name of ['BedrockCache', 'sdimg_BedrockCache']) {
  test(`PS4 LocalFolder ${name} publishes its hidden companion under the SFO game and canonical target account`, async t => {
    const f = await fixture(t, [{ name, title: 'CUSA12345' }]);
    const result = await f.publish();
    const folder = path.join(f.storageRoot, TARGET, 'CUSA12345');
    assert.equal(result.saveCount, 1);
    assert.deepEqual((await fs.readdir(folder)).sort(), [name, `${name.replace(/^sdimg_/i, '')}.bin`].sort());
    assert.deepEqual(await fs.readFile(path.join(folder, name)), f.produced[0]);
    assert.deepEqual(await fs.readFile(path.join(folder, `${name.replace(/^sdimg_/i, '')}.bin`)), companion());
    assert.deepEqual(await fs.readFile(f.selected), f.original);
    assert.deepEqual(await fs.readFile(path.join(f.mixedRoot, `${name.replace(/^sdimg_/i, '')}.bin`)), companion());
    assert.deepEqual(f.records.map(job => [job.operation, job.platform, job.accountId]),
      [['decrypt', 'ps4', null], ['encrypt', 'ps4', '8877665544332211']]);
    assert.deepEqual(f.records[0].inputs.sort(), [name, `${name.replace(/^sdimg_/i, '')}.bin`].sort());
    const inventory = await f.pcStore.inventory();
    assert.deepEqual(inventory.entries.map(entry => [entry.title, entry.owner, entry.files.map(file => file.file)]),
      [['CUSA12345', TARGET, [name]]]);
    assert.equal(hasActiveSaveJob(), false);
    assert.deepEqual(await fs.readdir(f.temp), []);
  });
}

test('an unnamed LocalFolder ZIP derives each real game from SFO and publishes multiple saves without changing the ZIP', async t => {
  const saves = [{ name: 'FirstSave', title: 'CUSA22222' }, { name: 'sdimg_SecondSave', title: 'CUSA33333' }];
  const f = await fixture(t, saves, { sourceZip: true });
  const result = await f.publish();
  assert.equal(result.saveCount, 2);
  assert.equal(f.records[0].inputs[0], 'random-saves.zip');
  assert.deepEqual(f.records.map(job => job.platform), ['ps4', 'ps4', 'ps4']);
  for (const [index, save] of saves.entries()) {
    const folder = path.join(f.storageRoot, TARGET, save.title);
    assert.deepEqual(await fs.readFile(path.join(folder, save.name)), f.produced[index]);
    assert.deepEqual(await fs.readFile(path.join(folder, `${save.name.replace(/^sdimg_/i, '')}.bin`)), companion());
  }
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  assert.deepEqual(await fs.readdir(f.temp), []);
});

test('a multi-CUSA ZIP can be decrypted, edited and saved as canonical PS4 pairs without PS5 metadata', async t => {
  const saves = [{ name: 'EditedSave', title: 'CUSA41414', metadata: false },
    { name: 'sdimg_SecondSave', title: 'CUSA51515', metadata: false }];
  const f = await fixture(t, saves, { sourceZip: true });
  const decrypted = await f.call('job', { ...f.options, operation: 'decrypt', platform: 'ps5', inputs: [f.selected] });
  try {
    assert.equal(decrypted.info.platform, 'ps4');
    assert.equal(decrypted.info.batchError, '');
    assert.equal(decrypted.info.saves.length, 2);
    assert.deepEqual(decrypted.info.saves.map(save => save.titleId).sort(), ['CUSA41414', 'CUSA51515']);
    await f.call('write', { root: decrypted.workspace, path: 'EditedSave/game.dat',
      data: Buffer.from('PS4 edited data').toString('base64') });
    const result = await f.publish({ operation: 'encrypt', workspace: decrypted.workspace, platform: decrypted.info.platform });
    assert.equal(result.saveCount, 2);
    assert.deepEqual(f.records.map(job => [job.operation, job.platform]),
      [['decrypt', 'ps4'], ['encrypt', 'ps4'], ['encrypt', 'ps4']]);
    assert.equal(f.records[1].payload, 'PS4 edited data');
    assert.equal(f.records[2].payload, 'payload for sdimg_SecondSave');
    for (const [index, save] of saves.entries()) {
      const folder = path.join(f.storageRoot, TARGET, save.title);
      assert.deepEqual((await fs.readdir(folder)).sort(), [save.name, `${save.name.replace(/^sdimg_/i, '')}.bin`].sort());
      assert.deepEqual(await fs.readFile(path.join(folder, save.name)), f.produced[index]);
    }
    assert.deepEqual(await fs.readFile(f.selected), f.original);
  } finally { await f.call('release-temporary', decrypted.temporaryId); }
  assert.deepEqual(await fs.readdir(f.temp), []);
  assert.equal(hasActiveSaveJob(), false);
});

test('LocalFolder Save & encrypt uses the edited workspace, current SFO owner and PS5 worker byte order', async t => {
  const f = await fixture(t, [{ name: 'sdimg_SLOT', title: 'PPSA12345' }]);
  const decrypted = await f.call('job', { ...f.options, operation: 'decrypt', inputs: [f.selected] });
  assert.equal(decrypted.info.platform, 'ps5');
  await fs.writeFile(path.join(decrypted.workspace, 'game.dat'), 'edited game data');
  const result = await f.publish({ operation: 'encrypt', workspace: decrypted.workspace, useCurrentAccount: true });
  const output = path.join(f.storageRoot, OWNER, 'PPSA12345', 'sdimg_SLOT');
  assert.equal(result.saveCount, 1);
  assert.deepEqual(await fs.readFile(output), f.produced[0]);
  assert.equal(f.records.at(-1).accountId, '0807060504030201');
  assert.equal(f.records.at(-1).platform, 'ps5');
  assert.equal(f.records.at(-1).payload, 'edited game data');
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  await f.call('release-temporary', decrypted.temporaryId);
});

test('LocalFolder PS4 local mode uses the helper without falling back to an online worker', async t => {
  const f = await fixture(t, [{ name: 'SAVE', title: 'CUSA12345' }]);
  f.state.localError = 'Test helper unavailable';
  await assert.rejects(f.publish({ useRemoteOracle: false, oracleHost: '127.0.0.1' }), /Test helper unavailable/);
  assert.deepEqual(f.records, []);
  assert.deepEqual(f.localCalls, ['ensure']);
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  assert.equal(hasActiveSaveJob(), false);
});

test('LocalFolder encryption keeps identical save names separate for different current owners', async t => {
  const title = 'PPSA12345', names = ['sdimg_FIRST', 'sdimg_SECOND'];
  const owners = [OWNER, TARGET];
  const f = await fixture(t, names.map((name, index) => ({ name, title, owner: owners[index] })), { sourceZip: true });
  const decrypted = await f.call('job', { ...f.options, operation: 'decrypt', inputs: [f.selected] });
  try {
    for (const name of names) {
      const filename = path.join(decrypted.workspace, name, 'chives.json');
      const metadata = JSON.parse(await fs.readFile(filename, 'utf8'));
      metadata.encrypted_name = 'sdimg_SLOT';
      await fs.writeFile(filename, JSON.stringify(metadata));
    }
    const result = await f.publish({ operation: 'encrypt', workspace: decrypted.workspace, useCurrentAccount: true });
    assert.equal(result.saveCount, 2);
    for (const [index, account] of owners.entries()) {
      assert.deepEqual(await fs.readFile(path.join(f.storageRoot, account, title, 'sdimg_SLOT')), f.produced[index]);
      assert.equal(f.records[index + 1].accountId, Buffer.from(account, 'hex').reverse().toString('hex'));
    }
    assert.deepEqual(await fs.readFile(f.selected), f.original);
  } finally { await f.call('release-temporary', decrypted.temporaryId); }
});

test('LocalFolder publication checks transfer locks, storage freshness and the selected source before uploading', async t => {
  const f = await fixture(t, [{ name: 'SAVE', title: 'CUSA12345' }]);
  f.state.blocked = true;
  assert.throws(() => f.publish(), /Transfer active/);
  f.state.blocked = false;
  await assert.rejects(f.publish({ storageRoot: path.join(f.root, 'another-storage') }), /Save storage changed/);
  await assert.rejects(f.publish({ entryId: 'LocalFolder/../SAVE' }), /unavailable|LocalFolder/);
  await assert.rejects(f.publish({ filename: 'DIFFERENT' }), /unavailable/);
  await fs.unlink(path.join(f.mixedRoot, 'SAVE.bin'));
  await assert.rejects(f.publish(), /matching \.bin companion/);
  assert.deepEqual(f.records, []);
  assert.deepEqual(f.localCalls, []);
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  assert.equal(hasActiveSaveJob(), false);
});

test('a malformed PS4 worker result publishes neither the image nor its companion', async t => {
  const f = await fixture(t, [{ name: 'SAVE', title: 'CUSA12345' }], { missingResultKey: true });
  await assert.rejects(f.publish(), /one save image and its matching \.bin/);
  assert.deepEqual((await fs.readdir(f.storageRoot)).sort(), ['LocalFolder']);
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  assert.deepEqual(await fs.readdir(f.temp), []);
  assert.equal(hasActiveSaveJob(), false);
});

test('failure committing the PS4 companion rolls back the main image and newly created account folders', async t => {
  const f = await fixture(t, [{ name: 'SAVE', title: 'CUSA12345' }]);
  const link = fs.link;
  const companionPath = path.join(f.storageRoot, TARGET, 'CUSA12345', 'SAVE.bin');
  t.mock.method(fs, 'link', async (source, destination, ...args) => {
    if (destination === companionPath) throw Object.assign(new Error('simulated companion publish failure'), { code: 'EIO' });
    return link(source, destination, ...args);
  });
  await assert.rejects(f.publish(), /simulated companion publish failure/);
  assert.deepEqual((await fs.readdir(f.storageRoot)).sort(), ['LocalFolder']);
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  assert.deepEqual(await fs.readFile(path.join(f.mixedRoot, 'SAVE.bin')), companion());
  assert.deepEqual(await fs.readdir(f.temp), []);
  assert.equal(hasActiveSaveJob(), false);
});

test('canceling a multi-save publish after one completed encryption leaves no account files', async t => {
  const f = await fixture(t, [{ name: 'ONE', title: 'CUSA12345' }, { name: 'TWO', title: 'CUSA12345' }],
    { sourceZip: true, pauseEncrypt: 2 });
  const pending = f.publish();
  const rejected = assert.rejects(pending, /cancel|abort/i);
  await until(() => f.records.some(job => job.paused));
  await assert.rejects(f.publish(), /another save operation is already running/);
  assert.equal(await f.callAs({ isDestroyed: () => false }, 'cancel'), false);
  assert.equal(hasActiveSaveJob(), true);
  assert.equal(await f.call('cancel'), true);
  await rejected;
  assert.deepEqual((await fs.readdir(f.storageRoot)).sort(), ['LocalFolder']);
  assert.deepEqual(await fs.readFile(f.selected), f.original);
  assert.deepEqual(await fs.readdir(f.temp), []);
  assert.equal(hasActiveSaveJob(), false);
});
