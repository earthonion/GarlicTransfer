const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
const { makeSfo } = require('./fixtures/sfo.cjs');
const { SaveTemps } = require('../electron/save_temps.cjs');
const { LocalPcStore } = require('../electron/local_pc.cjs');
const { LocalFolderStore } = require('../electron/local_folder.cjs');
const { inspectInputs } = require('../electron/save_platform.cjs');
const transport = require('../electron/local_worker.cjs');

const SOURCE = '0102030405060708', TARGET = '0011223344556677', TITLE = 'CUSA12345';
const repository = path.resolve(__dirname, '..');
const python = process.platform === 'win32' ? 'python' : 'python3';

// Function = Test ZIP
function writeZip(filename, files) {
  const encoded = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, Buffer.from(data).toString('base64')]));
  execFileSync(python, ['-c', 'import base64,json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_STORED) as z:\n for name,data in json.loads(sys.argv[2]).items(): z.writestr(name,base64.b64decode(data))', filename, JSON.stringify(encoded)]);
}

// Function = ZIP Contents
function readZip(filename) {
  const output = execFileSync(python, ['-c', 'import base64,json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: print(json.dumps({i.filename:base64.b64encode(z.read(i)).decode() for i in z.infolist() if not i.is_dir()}))', filename], { encoding: 'utf8' });
  return Object.fromEntries(Object.entries(JSON.parse(output)).map(([name, data]) => [name, Buffer.from(data, 'base64')]));
}

// Function = Test Image
function image(account = SOURCE) {
  const bytes = Buffer.alloc(0x100);
  bytes[0] = 1;
  bytes.write(account, 16);
  return bytes;
}

// Function = Test Key
function key() {
  const bytes = Buffer.alloc(96);
  bytes.write('pfsSKKey'); bytes.writeUInt16LE(10, 8);
  return bytes;
}

// Function = Socket Reader
class Reader {
  constructor(socket) { this.iterator = socket[Symbol.asyncIterator](); this.buffer = Buffer.alloc(0); }
  async exactly(size) {
    while (this.buffer.length < size) {
      const next = await this.iterator.next();
      if (next.done) throw new Error('Client disconnected before completing its request');
      this.buffer = Buffer.concat([this.buffer, next.value]);
    }
    const value = this.buffer.subarray(0, size); this.buffer = this.buffer.subarray(size); return value;
  }
  async message() { return JSON.parse((await this.exactly((await this.exactly(4)).readUInt32BE())).toString()); }
}

// Function = Socket Message
async function send(socket, message) {
  const body = Buffer.from(JSON.stringify(message)), header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  await new Promise((resolve, reject) => socket.write(Buffer.concat([header, body]), error => error ? reject(error) : resolve()));
}

// Function = Local Worker
async function worker(root, main) {
  const jobs = [], failures = [], sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
    (async () => {
      const reader = new Reader(socket);
      await send(socket, { type: 'hello', protocol: 'garlic-local-v1', platform: 'ps5', capabilities: ['ps4', 'target_title_id'] });
      const job = await reader.message();
      assert.equal(job.type, 'job'); assert.equal(job.platform, 'ps4');
      await send(socket, { type: 'file_request', job_id: job.id });
      const upload = await reader.message();
      assert.equal(upload.type, 'file_data'); assert.equal(upload.job_id, job.id);
      const input = path.join(root, `input-${jobs.length}.zip`);
      await fsp.writeFile(input, await reader.exactly(upload.size));
      const files = readZip(input);
      jobs.push({ ...job, files });
      let resultFiles;
      if (job.operation === 'decrypt') {
        assert.equal(job.params.include_sce_sys, true);
        assert.ok(files[main]);
        assert.ok(files[`${main.replace(/^sdimg_/, '')}.bin`]);
        resultFiles = {
          [`${main}/sce_sys/param.sfo`]: makeSfo(SOURCE, TITLE),
          [`${main}/sce_sys/keystone`]: Buffer.alloc(96),
          [`${main}/payload.dat`]: Buffer.from('original payload'),
        };
      } else {
        assert.match(job.params.account_id, /^[0-9a-f]{16}$/);
        const name = job.params.savename || main;
        resultFiles = { [name]: image(job.params.account_id), [`${name}.bin`]: key() };
      }
      const result = path.join(root, `result-${jobs.length}.zip`);
      writeZip(result, resultFiles);
      const bytes = await fsp.readFile(result);
      await send(socket, { type: 'result_start', job_id: job.id, size: bytes.length });
      await new Promise((resolve, reject) => socket.write(bytes, error => error ? reject(error) : resolve()));
      const acknowledged = await reader.message();
      assert.equal(acknowledged.type, 'result_ok'); assert.equal(acknowledged.job_id, job.id);
      await send(socket, { type: 'status', job_id: job.id, status: 'done' });
      socket.end();
    })().catch(error => { failures.push(error); socket.destroy(); });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { port: server.address().port, jobs, failures, close: async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  } };
}

// Function = Save API
function editor(port) {
  const filename = path.join(repository, 'electron/save_editor.cjs'), loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const requireActual = loaded.require.bind(loaded);
  loaded.require = name => name === './local_worker.cjs' ? { ...transport,
    runLocalWorkerJob: options => transport.runLocalWorkerJob({ ...options, port }),
  } : requireActual(name);
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename);
  return loaded.exports;
}

// Function = Local Fixture
async function fixture(t, main, zipped) {
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'garlic-local-ps4-flow-')));
  const temporaryRoot = path.join(root, 'system-temp');
  let service, api;
  t.after(async () => { await api?.stopSaveJobs(); await service?.close(); await fsp.rm(root, { recursive: true, force: true }); });
  service = await worker(root, main);
  const library = path.join(root, 'library'), saves = path.join(library, 'Saves');
  await fsp.mkdir(saves, { recursive: true });
  const localFolder = new LocalFolderStore({ backupRoot: path.join(root, 'backups'),
    inspectInputs: inputs => inspectInputs(inputs, { python, resourceRoot: repository, workDir: repository }),
  });
  const folder = await localFolder.folder(library), keyName = `${main.replace(/^sdimg_/, '')}.bin`;
  let filename = main;
  if (zipped) { filename = 'unknown.zip'; writeZip(path.join(folder, filename), { [main]: image(), [keyName]: key() }); }
  else { await fsp.writeFile(path.join(folder, main), image()); await fsp.writeFile(path.join(folder, keyName), key()); }
  const before = await fsp.readFile(path.join(folder, filename));
  const pcStore = new LocalPcStore({ canonicalAccountsOnly: true, persistState: false, backupRoot: path.join(root, 'canonical-backups') });
  await pcStore.setRoot(saves, { inventory: false });
  const handlers = new Map(), sender = { isDestroyed: () => false, send() {} };
  api = editor(service.port);
  let helperStarts = 0;
  api.registerSaveEditor({ ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, app: { getPath: name => name === 'temp' ? temporaryRoot : path.join(root, 'userdata') },
    dialog: {}, shell: {}, python, resourceRoot: repository, workDir: repository, pcStore, localFolder,
    ensureLocalWorker: async host => { assert.equal(host, '127.0.0.1'); helperStarts++; },
    storageAccess: async (action, id, expectedRoot) => {
      if (expectedRoot) assert.equal(expectedRoot, saves);
      if (id) await localFolder.validate(id);
      return action({ root: saves, libraryRoot: library });
    },
  });
  const call = (name, options) => handlers.get(name)({ sender }, options);
  return { root, temp: SaveTemps.system(temporaryRoot).root, library, saves, folder, filename, main, keyName, before, api, call, service,
    selection: { entryId: `LocalFolder/${filename}`, filename, storageRoot: saves },
    options: { useRemoteOracle: false, oracleHost: '127.0.0.1', serverUrl: 'http://127.0.0.1:1', workerKey: '', pollIntervalMs: 1 },
    helperStarts: () => helperStarts,
  };
}

for (const [main, zipped] of [['SAVE', false], ['sdimg_SAVE', true]]) {
  test(`local PS4 IPC workflow keeps ${main} and its key through ${zipped ? 'ZIP' : 'raw'} decrypt, edit, encrypt and resign`, async t => {
    const f = await fixture(t, main, zipped);
    const inputs = await f.call('save-editor:local-file', { ...f.selection, localSource: 'localfolder' });
    const opened = await f.call('save-editor:job', { ...f.options, operation: 'decrypt', inputs });
    assert.equal(opened.platform, 'ps4'); assert.equal(opened.info.platform, 'ps4');
    assert.equal(opened.info.accountId, SOURCE); assert.equal(opened.info.titleId, TITLE);
    await f.call('save-editor:write', { root: opened.workspace, path: `${main}/payload.dat`, data: Buffer.from('edited payload').toString('base64') });
    const encrypted = await f.call('save-editor:encrypt-local', { ...f.options, operation: 'encrypt', platform: 'ps4',
      workspace: opened.workspace, accountId: SOURCE, useCurrentAccount: true, batchSaveName: main });
    assert.equal(encrypted.platform, 'ps4'); assert.equal(path.basename(encrypted.output), main);
    assert.equal(f.service.jobs[1].params.account_id, SOURCE);
    assert.equal(Object.entries(f.service.jobs[1].files).find(([name]) => name.endsWith('/payload.dat') || name === 'payload.dat')[1].toString(), 'edited payload');
    assert.deepEqual(Object.keys(readZip(encrypted.archivePath)).sort(), [main, `${main}.bin`].sort());
    await f.call('save-editor:release-temporary', encrypted.temporaryId);
    const resignedPath = path.join(f.root, 'resigned.zip');
    await f.call('save-editor:job', { ...f.options, operation: 'resign', platform: 'ps4', inputs, accountId: TARGET, output: resignedPath });
    assert.equal(f.service.jobs[2].params.account_id, TARGET);
    assert.deepEqual(Object.keys(readZip(resignedPath)).sort(), [main, `${main}.bin`].sort());
    const published = await f.call('save-editor:publish-localfolder', { ...f.options, ...f.selection,
      operation: 'encrypt', workspace: opened.workspace, useCurrentAccount: true });
    assert.equal(published.saveCount, 1);
    const destination = path.join(f.saves, SOURCE, TITLE);
    assert.deepEqual((await fsp.readdir(destination)).sort(), [main, f.keyName].sort());
    assert.equal((await fsp.readFile(path.join(destination, main))).subarray(16, 32).toString(), SOURCE);
    assert.equal(f.service.jobs[3].params.account_id, SOURCE);
    assert.equal(f.helperStarts(), 4);
    assert.deepEqual(await fsp.readFile(path.join(f.folder, f.filename)), f.before);
    await f.call('save-editor:release-temporary', opened.temporaryId);
    assert.deepEqual(await fsp.readdir(f.temp), []);
    assert.deepEqual(f.service.failures, []);
    assert.equal(f.api.hasActiveSaveJob(), false);
  });
}

test('local PS4 batch encryption keeps each current owner and both output pairs', async t => {
  const f = await fixture(t, 'SAVE', false), workspace = path.join(f.root, 'batch');
  const records = [['SLOT1', SOURCE, TITLE], ['SLOT2', TARGET, 'CUSA54321']];
  for (const [name, account, title] of records) {
    const folder = path.join(workspace, name);
    await fsp.mkdir(path.join(folder, 'sce_sys'), { recursive: true });
    await fsp.writeFile(path.join(folder, 'sce_sys/param.sfo'), makeSfo(account, title));
    await fsp.writeFile(path.join(folder, 'sce_sys/keystone'), Buffer.alloc(96));
    await fsp.writeFile(path.join(folder, 'payload.dat'), `payload ${name}`);
  }
  const output = path.join(f.root, 'batch.zip');
  const result = await f.call('save-editor:job', { ...f.options, operation: 'encrypt', platform: 'ps4',
    workspace, output, accountId: '', useCurrentAccount: true });
  assert.equal(result.saveCount, 2);
  assert.deepEqual(f.service.jobs.map(job => [job.platform, job.params.account_id, job.params.savename]),
    records.map(([name, account]) => ['ps4', account, name]));
  const files = readZip(output);
  assert.deepEqual(Object.keys(files).sort(), records.flatMap(([name, , title]) => [`${title}/${name}`, `${title}/${name}.bin`]).sort());
  for (const [name, account, title] of records) {
    assert.equal(files[`${title}/${name}`].subarray(16, 32).toString(), account);
    assert.deepEqual(files[`${title}/${name}.bin`], key());
    assert.equal(await fsp.readFile(path.join(workspace, name, 'payload.dat'), 'utf8'), `payload ${name}`);
  }
  assert.deepEqual(await fsp.readdir(f.temp), []);
  assert.equal(f.helperStarts(), 2);
  assert.deepEqual(f.service.failures, []);
  assert.equal(f.api.hasActiveSaveJob(), false);
});
