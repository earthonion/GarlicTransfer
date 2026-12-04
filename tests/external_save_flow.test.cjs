const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { SaveTemps } = require('../electron/save_temps.cjs');
const { LocalPcStore } = require('../electron/local_pc.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');
const { inspectExternalWorkspace } = require('../electron/external_save.cjs');

const execute = promisify(execFile);
const python = process.platform === 'win32' ? 'python' : 'python3';
const project = path.resolve(__dirname, '..');
const editor = path.join(project, 'electron/save_editor.cjs');
const internalRequire = createRequire(editor);
const account = '0102030405060708';

// Function = Make Save
async function makeSave(folder, title, owner, image) {
  await fs.mkdir(path.join(folder, 'sce_sys'), { recursive: true });
  await fs.writeFile(path.join(folder, 'sce_sys', 'param.sfo'), makeSfo(owner, title));
  await fs.writeFile(path.join(folder, 'sce_sys', 'keystone'), Buffer.alloc(96, 1));
  await fs.writeFile(path.join(folder, 'game.dat'), 'original');
  await fs.writeFile(path.join(folder, 'chives.json'), JSON.stringify({
    schema_version: 1, platform: 'PS5', encrypted_name: image,
    original_image_size_bytes: 524288, pfs: { version: 2, block_size_bytes: 65536, block_count: 8 },
  }));
}

// Function = Run Editor
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-external-flow-')));
  const temporaryRoot = path.join(root, 'system-temp');
  let api;
  t.after(async () => { await api?.stopSaveJobs(); await fs.rm(root, { recursive: true, force: true }); });
  const localRoot = path.join(root, 'Saves');
  await fs.mkdir(localRoot);
  const pcStore = new LocalPcStore({ stateFile: path.join(root, 'local.json'),
    backupRoot: path.join(root, 'backups'), stagingRoot: path.join(root, 'staging') });
  await pcStore.setRoot(localRoot);
  const calls = [];
  const exported = path.join(root, 'exported.zip');
  const fakeWorker = async options => {
    calls.push(options.params);
    // The simulated encrypted image contains exactly the edited game payload received by the worker.
    await execute(python, ['-c', [
      'import sys,zipfile',
      'with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(sys.argv[2],"w") as output:',
      ' output.writestr(sys.argv[3],source.read("game.dat"))',
    ].join('\n'), options.inputArchive, options.resultPath, options.params.savename]);
    return { jobId: 'test-job' };
  };
  const context = vm.createContext({
    module: { exports: {} }, process, AbortController, URL, Buffer, console, setTimeout, clearTimeout,
    require(name) { return name === './local_worker.cjs' ? { runLocalWorkerJob: fakeWorker } : internalRequire(name); },
  });
  vm.runInContext(await fs.readFile(editor, 'utf8'), context, { filename: editor });
  const routes = new Map();
  api = context.module.exports;
  api.registerSaveEditor({
    ipcMain: { handle: (channel, handler) => routes.set(channel, handler) },
    app: { getPath: name => name === 'temp' ? temporaryRoot : path.join(root, 'userdata') }, dialog: { showSaveDialog: async () => ({ canceled: false, filePath: exported }) },
    python, resourceRoot: project, workDir: project, pcStore, ensureLocalWorker: async () => {}, titleName: id => id,
  });
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
  const call = (name, options) => routes.get('save-editor:' + name)({ sender }, options);
  const commit = (temporaryId, extra = {}) => call('encrypt-external', {
    temporaryId, localRoot, useCurrentAccount: true, useRemoteOracle: false, oracleHost: '127.0.0.1', ...extra,
  });
  return { root, temp: SaveTemps.system(temporaryRoot).root, localRoot, exported, calls, call, commit, pcStore };
}

test('edits go to the worker, exported ZIP and SFO-selected Local PC game without overwriting an existing slot', async t => {
  const f = await fixture(t);
  const folder = path.join(f.root, 'wrong-folder-name');
  await makeSave(folder, 'PPSA10001', account, 'sdimg_SLOT');
  const prepared = await f.call('prepare-external-encrypt', folder);
  const { workspace, temporaryId, info } = prepared;
  assert.equal(info.titleId, 'PPSA10001');
  assert.equal(info.accountId, account);
  await f.call('write', { root: workspace, path: 'game.dat', data: Buffer.from('edited').toString('base64') });
  assert.equal(await f.call('download-archive', { archivePath: workspace }), f.exported);
  const archive = await execute(python, ['-c', 'import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).read("game.dat").decode())', f.exported]);
  assert.equal(archive.stdout.trim(), 'edited');
  const result = await f.commit(temporaryId);
  const image = path.join(f.localRoot, account, 'PPSA10001', 'sdimg_SLOT');
  assert.deepEqual(Array.from(result.paths), [image]);
  assert.equal(result.saveCount, 1);
  assert.equal(await fs.readFile(image, 'utf8'), 'edited');
  assert.equal(await fs.readFile(path.join(folder, 'game.dat'), 'utf8'), 'original');
  const inventory = await f.pcStore.inventory();
  assert.equal(inventory.entries[0].owner, account);
  assert.equal(inventory.entries[0].files[0].file, 'sdimg_SLOT');
  await fs.writeFile(image, 'newer original');
  const workerRuns = f.calls.length;
  await assert.rejects(f.commit(temporaryId), /already exists/);
  assert.equal(f.calls.length, workerRuns);
  assert.equal(await fs.readFile(image, 'utf8'), 'newer original');
  await fs.unlink(path.join(workspace, 'sce_sys', 'keystone'));
  await assert.rejects(f.commit(temporaryId), /keystone/i);
  assert.equal(f.calls.length, workerRuns);
  await f.call('release-temporary', temporaryId);
  await assert.rejects(fs.access(workspace), { code: 'ENOENT' });
  await assert.rejects(f.commit(temporaryId), /Open a decrypted save/);
});

test('a batch encrypts each edited slot with the selected owner and region and is indexed under that destination', async t => {
  const f = await fixture(t);
  const folder = path.join(f.root, 'batch');
  await makeSave(path.join(folder, 'sdimg_FIRST'), 'PPSA10001', account, 'sdimg_FIRST');
  await makeSave(path.join(folder, 'sdimg_SECOND'), 'PPSA10002', '8877665544332211', 'sdimg_SECOND');
  const { temporaryId, workspace } = await f.call('prepare-external-encrypt', folder);
  await f.call('write', { root: workspace, path: 'sdimg_SECOND/game.dat', data: Buffer.from('second edited').toString('base64') });
  const target = '33445566778899aa';
  const ownerRoot = path.join(f.localRoot, account);
  await fs.mkdir(ownerRoot);
  await f.pcStore.setRoot(ownerRoot);
  const mixed = await f.commit(temporaryId, { localRoot: ownerRoot });
  assert.equal(mixed.needsLocalFolder, true);
  assert.equal(mixed.reason, 'multiple-accounts');
  const resigned = await f.commit(temporaryId, { localRoot: ownerRoot, useCurrentAccount: false, accountId: target });
  assert.equal(resigned.needsLocalFolder, true);
  assert.equal(resigned.reason, 'account');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await fs.readdir(ownerRoot), []);
  const firstGame = path.join(ownerRoot, 'PPSA10001');
  await fs.mkdir(firstGame);
  await f.pcStore.setRoot(firstGame);
  const secondGame = await f.commit(temporaryId, { localRoot: firstGame, useCurrentAccount: false, accountId: account });
  assert.equal(secondGame.needsLocalFolder, true);
  assert.equal(secondGame.reason, 'game');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await fs.readdir(firstGame), []);
  await f.pcStore.setRoot(f.localRoot);
  const result = await f.commit(temporaryId, { useCurrentAccount: false, accountId: target, targetTitleId: 'ppsa99999' });
  assert.equal(result.saveCount, 2);
  const game = path.join(f.localRoot, target, 'PPSA99999');
  assert.deepEqual(Array.from(result.paths), [path.join(game, 'sdimg_FIRST'), path.join(game, 'sdimg_SECOND')]);
  assert.equal(await fs.readFile(result.paths[1], 'utf8'), 'second edited');
  assert.ok(f.calls.every(job => job.account_id === 'aa99887766554433' && job.target_title_id === 'PPSA99999'));
  assert.deepEqual((await f.pcStore.inventory()).entries.map(entry => [entry.title, entry.owner, entry.files.length]),
    [['PPSA99999', target, 2]]);
  await f.call('release-temporary', temporaryId);
});

test('ReRegion asks for a compatible folder before encryption and keeps the edited save for retry', async t => {
  const f = await fixture(t);
  const title = 'PPSA10001';
  const target = 'PPSA99999';
  const input = path.join(f.root, 'decrypted');
  await makeSave(input, title, account, 'sdimg_SLOT');
  const { temporaryId, workspace } = await f.call('prepare-external-encrypt', input);
  await f.call('write', { root: workspace, path: 'game.dat', data: Buffer.from('edited').toString('base64') });

  const accountRoot = path.join(f.localRoot, account);
  const oldGame = path.join(accountRoot, title);
  await fs.mkdir(oldGame, { recursive: true });
  await fs.writeFile(path.join(oldGame, 'sdimg_SLOT'), 'existing');
  await f.pcStore.setRoot(oldGame);
  const options = { localRoot: oldGame, targetTitleId: target.toLowerCase() };
  const request = await f.commit(temporaryId, options);
  assert.equal(request.needsLocalFolder, true);
  assert.equal(request.reason, 'game');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await fs.readdir(accountRoot), [title]);

  await f.pcStore.setRoot(accountRoot);
  const saved = await f.commit(temporaryId, { ...options, localRoot: accountRoot });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].target_title_id, target);
  const output = path.join(accountRoot, target, 'sdimg_SLOT');
  assert.deepEqual(Array.from(saved.paths), [output]);
  assert.equal(await fs.readFile(output, 'utf8'), 'edited');
  assert.equal(await fs.readFile(path.join(oldGame, 'sdimg_SLOT'), 'utf8'), 'existing');
  assert.equal(await fs.readFile(path.join(input, 'game.dat'), 'utf8'), 'original');
  await f.call('release-temporary', temporaryId);
});

test('changing Save storage rejects a stale destination before the worker runs', async t => {
  const f = await fixture(t);
  const folder = path.join(f.root, 'save');
  await makeSave(folder, 'PPSA22222', account, 'sdimg_SLOT');
  const { temporaryId } = await f.call('prepare-external-encrypt', folder);
  const another = path.join(f.root, 'Another');
  await fs.mkdir(another);
  await f.pcStore.setRoot(another);
  await assert.rejects(f.commit(temporaryId), /Save storage changed\. Refresh the library before encrypting\./);
  await assert.rejects(f.commit(temporaryId, { localRoot: another, useRemoteOracle: true, targetTitleId: 'PPSA99999' }), /keystone/i);
  await fs.rmdir(another);
  const missing = await f.commit(temporaryId, { localRoot: another });
  assert.equal(missing.needsLocalFolder, true);
  assert.equal(missing.reason, 'unavailable');
  assert.equal(f.calls.length, 0);
  await f.call('release-temporary', temporaryId);
  assert.deepEqual(await fs.readdir(f.temp), []);
});

test('external saves scan once per operation, unwrap their tree and ignore renderer scan data', async t => {
  const f = await fixture(t);
  const wrapper = path.join(f.root, 'wrapper');
  await makeSave(path.join(wrapper, 'slot'), 'PPSA10001', account, 'sdimg_SLOT');
  const reads = new Map(), opens = new Map();
  const readdir = fs.readdir, open = fs.open;
  t.mock.method(fs, 'readdir', async (filename, ...args) => {
    const selected = path.resolve(filename);
    reads.set(selected, (reads.get(selected) || 0) + 1);
    return readdir(filename, ...args);
  });
  t.mock.method(fs, 'open', async (filename, ...args) => {
    const selected = path.resolve(filename);
    opens.set(selected, (opens.get(selected) || 0) + 1);
    return open(filename, ...args);
  });
  const { temporaryId, workspace, info } = await f.call('prepare-external-encrypt', wrapper);
  const once = () => {
    assert.equal(reads.get(workspace), 1);
    assert.equal(reads.get(path.join(workspace, 'sce_sys')), 1);
    assert.equal(opens.get(path.join(workspace, 'sce_sys', 'param.sfo')), 1);
    assert.equal(opens.get(path.join(workspace, 'chives.json')), 1);
  };
  once();
  assert.equal(info.root, workspace);
  assert.deepEqual(Array.from(info.files, file => file.path), ['chives.json', 'game.dat', 'sce_sys/keystone', 'sce_sys/param.sfo']);
  const forged = await inspectExternalWorkspace(workspace);
  const owner = '1122334455667788';
  await fs.writeFile(path.join(workspace, 'sce_sys', 'param.sfo'), makeSfo(owner, 'PPSA10001'));
  const metadataPath = path.join(workspace, 'chives.json');
  const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
  await fs.writeFile(metadataPath, JSON.stringify({ ...metadata, encrypted_name: 'sdimg_FRESH' }));
  reads.clear(); opens.clear();
  const result = await f.commit(temporaryId, { sourceScan: forged.scan, trustedInspection: forged });
  once();
  assert.equal(result.paths[0], path.join(f.localRoot, owner, 'PPSA10001', 'sdimg_FRESH'));
  assert.equal(f.calls[0].account_id, '8877665544332211');
  await fs.writeFile(metadataPath, '{broken');
  reads.clear(); opens.clear();
  await assert.rejects(f.call('job', {
    operation: 'encrypt', workspace, accountId: owner, output: path.join(f.root, 'forged.zip'),
    useRemoteOracle: false, oracleHost: '127.0.0.1', sourceScan: forged.scan, trustedInspection: forged,
  }), /Invalid metadata.*chives\.json/);
  assert.equal(reads.get(workspace), 1);
  assert.equal(opens.get(metadataPath), 1);
  assert.equal(f.calls.length, 1);
  await f.call('release-temporary', temporaryId);
});
