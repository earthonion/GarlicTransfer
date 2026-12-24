const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const mainPath = path.join(__dirname, '../electron/main.cjs');
const originalRequire = createRequire(mainPath);
const tick = () => new Promise(resolve => setImmediate(resolve));

// Function Transfer Fixture
function fixture(t, pendingHelper = false, network) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-session-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'metadata.db'), 'fixture');
  const children = [], helpers = [], revealedFiles = [];
  let resolveHelper;
  const helper = pendingHelper ? new Promise(resolve => { resolveHelper = resolve; }) : Promise.resolve();
  const handlers = new Map();
  class Store {}
  const context = vm.createContext({
    require(name) {
      if (network && name === './windows_network.cjs') return network;
      if (name === 'electron') return { app: { getPath: () => root, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, dialog: {},
        shell: { showItemInFolder: file => revealedFiles.push(file) } };
      if (name === 'node:child_process') return { spawn(command, args) {
        const child = new EventEmitter();
        child.args = args; child.command = command; child.exitCode = null;
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        child.stdin = { writable: true, write() {}, end() {} };
        child.kill = () => { child.killed = true; };
        children.push(child); return child;
      } };
      if (name === './local_pc.cjs') return { LocalPcStore: Store };
      if (name === './local_helper.cjs') return { LocalHelper: class {
        ensureTransfer(host, port) { helpers.push([host, port]); return helper; }
        ensure() { return helper; } stop() {}
      } };
      if (name === './paths.cjs') return { resourceRoot: root, localWorkerElf: '/helper.elf', workDir: root, pythonBin: () => 'fixture-python' };
      if (name === './titles.cjs') return { titleName: title => title };
      if (name === './config.cjs') return { loadSettings() {}, saveSettings() {} };
      return originalRequire(name);
    },
    __dirname: path.dirname(mainPath), process: network ? { platform: 'win32' } : process, Buffer, console, setTimeout, clearTimeout,
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
  const options = { accountId: '0123456789abcdef', hostId: 'AABBCCDDEEFF', systemVersion: '13600000', output: root, assets: root, metadata: path.join(root, 'metadata.db'),
    useRemoteOracle: false, oracleHost: '192.168.0.42', userId: '1', userName: 'Demo', uploadKind: 'external',
    externalImage: '/staged', titleId: 'PPSA12345' };
  return { context, root, options, children, helpers, resolveHelper, handlers, revealedFiles };
}

test('Windows adapter settings accept the app page and exclude overlapping transfers', async t => {
  const { pathToFileURL } = require('node:url');
  let rejectProperties;
  const network = { openAdapterProperties: () => new Promise((_resolve, reject) => { rejectProperties = reject; }) };
  const f = fixture(t, false, network);
  const frame = { url: pathToFileURL(path.join(path.dirname(mainPath), 'index.html')).href + '?language=en' };
  const sender = { mainFrame: frame, isDestroyed: () => false, send() {} };
  f.context.appWindow = { isDestroyed: () => false, webContents: sender };
  vm.runInContext('window = appWindow', f.context);
  const openProperties = f.handlers.get('windows:adapter-properties');
  await assert.rejects(openProperties({ sender, senderFrame: { ...frame } }, '192.0.2.40', 7), /GarlicTransfer window/);
  const event = { sender, senderFrame: frame };
  const pending = openProperties(event, '192.0.2.40', 7);
  for (const start of ['startUpload', 'startPairing', 'startDownload']) {
    assert.throws(() => f.context[start](f.options), /network settings change/);
  }
  await assert.rejects(openProperties(event, '192.0.2.40', 7), /network settings change/);
  rejectProperties(new Error('Canceled'));
  await assert.rejects(pending, /Canceled/);
  f.context.startDownload(f.options);
  await assert.rejects(openProperties(event, '192.0.2.40', 7), /Finish the active transfer/);
  f.context.stopActive();
});

test('network profile changes share the adapter settings lock and release it after cancellation', async t => {
  const { pathToFileURL } = require('node:url');
  let rejectProfile;
  const requests = [];
  const f = fixture(t, false, {
    setNetworkProfile: (...args) => {
      requests.push(args);
      return new Promise((_resolve, reject) => { rejectProfile = reject; });
    },
    openAdapterProperties: () => assert.fail('Overlapping adapter settings must not open'),
  });
  const frame = { url: pathToFileURL(mainPath.replace(/main\.cjs$/, 'index.html')).href };
  const sender = { mainFrame: frame, isDestroyed: () => false, send() {} };
  f.context.appWindow = { isDestroyed: () => false, webContents: sender };
  vm.runInContext('window = appWindow', f.context);
  const event = { sender, senderFrame: frame };
  const setProfile = f.handlers.get('windows:set-network-profile');
  await assert.rejects(setProfile({ sender, senderFrame: { ...frame } }, '192.0.2.40', 7, 'Private'), /GarlicTransfer window/);
  const pending = setProfile(event, '192.0.2.40', 7, 'Private');
  assert.deepEqual(requests, [['192.0.2.40', 7, 'Private']]);
  await assert.rejects(f.handlers.get('windows:adapter-properties')(event, '192.0.2.40', 7), /network settings change/);
  await assert.rejects(setProfile(event, '192.0.2.40', 7, 'Public'), /network settings change/);
  for (const start of ['startUpload', 'startPairing', 'startDownload']) {
    assert.throws(() => f.context[start](f.options), /network settings change/);
  }
  rejectProfile(new Error('Approval canceled'));
  await assert.rejects(pending, /Approval canceled/);
  f.context.startDownload(f.options);
  await assert.rejects(setProfile(event, '192.0.2.40', 7, 'Public'), /Finish the active transfer/);
  f.context.stopActive();
});

test('each saved entry reveals its actual downloaded file, including nested and legacy files', t => {
  const f = fixture(t);
  const openFolder = f.handlers.get('transfer:open-download-folder');
  const root = path.join(f.root, 'downloaded', 'console-a');
  const entries = [
    { id: 122, source: '/user/home/11223344/savedata_prospero/PPSA12345/sdimg_DATA', relative: 'Saves/11223344/PPSA12345/sdimg_DATA' },
    { id: 123, source: '/user/home/22aabbcc/savedata_prospero/PPSA54321/nested/sdimg_DATA', relative: 'Saves/22aabbcc/PPSA54321/nested/sdimg_DATA' },
    { id: 124, source: '/user/home/11223344/savedata_prospero/PPSA99999/legacy', relative: '124/legacy' },
  ];
  const manifest = {};
  for (const entry of entries) {
    entry.file = path.join(root, entry.relative);
    fs.mkdirSync(path.dirname(entry.file), { recursive: true });
    fs.writeFileSync(entry.file, 'save');
    manifest[entry.id] = { files: [{ file: 'missing', path: entry.source }, { file: path.basename(entry.file), path: entry.source }] };
  }
  fs.mkdirSync(path.join(root, 'Transfer-Metadata'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Transfer-Metadata', 'manifest.json'), JSON.stringify(manifest));
  for (const entry of entries) {
    assert.equal(openFolder({}, { output: 'downloaded/console-a', entryId: entry.id }), entry.file);
  }
  assert.deepEqual(f.revealedFiles, entries.map(entry => entry.file));
  fs.unlinkSync(entries[0].file);
  assert.throws(() => openFolder({}, { output: root, entryId: 122 }), /no longer exists/);
  assert.equal(f.revealedFiles.length, 3);
});

test('file location requires a valid saved entry and never opens a metadata-only folder', t => {
  const f = fixture(t);
  const openFolder = f.handlers.get('transfer:open-download-folder');
  assert.throws(() => openFolder(), /Select a downloaded save/);
  assert.throws(() => openFolder({}, { output: f.root, entryId: '../elsewhere' }), /Select a downloaded save/);
  assert.throws(() => openFolder({}, { output: f.root, entryId: 122 }), /manifest/);
  assert.deepEqual(f.revealedFiles, []);
});

test('canceling during shared helper startup cannot spawn an orphan download', async t => {
  const f = fixture(t, true);
  f.context.startDownload({ ...f.options });
  assert.equal(f.helpers.length, 1);
  f.context.stopActive();
  f.resolveHelper(); await tick();
  assert.equal(f.children.length, 0);
  assert.equal(vm.runInContext('active', f.context), null);
});

test('cached metadata does not skip pairing in a fresh app session', t => {
  const f = fixture(t);
  vm.runInContext('let requestedPairing = false; startPairing = () => { requestedPairing = true; };', f.context);
  f.context.startDownload({ ...f.options, accountId: '' });
  assert.equal(vm.runInContext('requestedPairing', f.context), true);
  assert.equal(f.children.length, 0);
});

// Function = Upload Profile
function stagedOptions(f) {
  const handle = path.join(f.root, 'Transfer-Metadata', f.options.hostId);
  fs.mkdirSync(handle, { recursive: true });
  const metadata = path.join(handle, 'manifest.json');
  fs.writeFileSync(metadata, JSON.stringify({ format: 'garlic-console-manifest', version: 1,
    consoleId: f.options.hostId, users: {}, saves: {}, deviceInfo: [] }));
  return { ...f.options, metadata, output: handle, consoleManifest: true };
}

// Function = Upload Stage
function uploadStage(f) {
  const args = f.children[0].args;
  return path.dirname(args[args.indexOf('--output') + 1]);
}

// Function = Stage Cleanup
async function cleaned(stage) {
  const deadline = Date.now() + 3000;
  while (fs.existsSync(stage)) {
    if (Date.now() > deadline) assert.fail('Upload staging was not removed after child close');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('canceling metadata preparation keeps fresh upload staging until that child closes', async t => {
  const f = fixture(t);
  f.context.startUpload(stagedOptions(f));
  assert.equal(f.children.length, 1);
  const stage = uploadStage(f);
  assert.equal(fs.existsSync(stage), true);
  f.context.stopActive();
  assert.equal(f.children[0].killed, true);
  assert.equal(fs.existsSync(stage), true);
  f.children[0].emit('close', 0); await cleaned(stage);
  assert.deepEqual(f.helpers, []);
  assert.equal(f.children.length, 1);
});

test('canceling an active upload removes fresh staging only after the source process closes', async t => {
  const f = fixture(t);
  f.context.startUpload(stagedOptions(f));
  const stage = uploadStage(f);
  f.children[0].emit('close', 0); await tick();
  assert.equal(f.children.length, 2);
  const source = f.children[1];
  f.context.stopActive();
  assert.equal(source.killed, true);
  assert.equal(fs.existsSync(stage), true);
  source.emit('close', 1); await cleaned(stage);
});

test('a completed upload removes its fresh staging after source close', async t => {
  const f = fixture(t);
  f.context.startUpload(stagedOptions(f));
  const stage = uploadStage(f);
  f.children[0].emit('close', 0); await tick();
  const source = f.children[1];
  source.stdout.emit('data', Buffer.from('[cmd] response complete cmd=0xb3\n'));
  assert.equal(fs.existsSync(stage), true);
  source.emit('close', 0); await cleaned(stage);
  assert.equal(vm.runInContext('active', f.context), null);
});

async function uploadCompletionFixture(t) {
  const f = fixture(t);
  const messages = [];
  const timers = new Set();
  f.context.setTimeout = (run, delay) => {
    const timer = { run, delay };
    timers.add(timer);
    return timer;
  };
  f.context.clearTimeout = timer => timers.delete(timer);
  f.context.capture = (type, detail) => messages.push({ type, detail });
  vm.runInContext('send = capture', f.context);
  f.context.startUpload(stagedOptions(f));
  const stage = uploadStage(f);
  f.children[0].emit('close', 0); await tick();
  const source = f.children[1];
  return { source, stage, timers, messages, cancel: f.handlers.get('transfer:cancel'),
    log: (...lines) => source.stdout.emit('data', Buffer.from(lines.join('\n') + '\n')) };
}

test('an upload still completes when the console exchanges B0 and 93 before acknowledging the save', async t => {
  const f = await uploadCompletionFixture(t);
  f.log('[cmd] response complete cmd=0xb0', '[tcp] waiting for the next command connection on 1004',
    '[tcp] connection from console', '[cmd] response complete cmd=0x93', '[data] connection from console',
    '[cmd] response complete cmd=0xb3', '[cmd] response complete cmd=0x94');
  assert.equal(f.messages.filter(event => event.type === 'done').length, 1);
  assert.equal(f.source.killed, true);
  f.source.emit('close', 0); await cleaned(f.stage);
});

test('Cancel emits a terminal event and clears the acknowledged upload timer', async t => {
  const f = await uploadCompletionFixture(t);
  f.log('[cmd] response complete cmd=0xb3', '[tcp] waiting for the next command connection on 1004',
    '[data] connection closed');
  assert.equal(f.timers.size, 1);
  f.cancel();
  assert.equal(f.timers.size, 0);
  assert.equal(f.source.killed, true);
  f.log('[cmd] response complete cmd=0x94');
  f.source.emit('close', 0); await cleaned(f.stage);
  assert.equal(f.messages.filter(event => event.type === 'done').length, 0);
  assert.equal(f.messages.filter(event => event.type === 'canceled').length, 1);
});

test('acknowledged upload finishes when both channels close without an explicit disconnect', async t => {
  const f = await uploadCompletionFixture(t);
  f.log('[cmd] response complete cmd=0xb3', '[tcp] waiting for the next command connection on 1004',
    '[data] session ended: connection closed after 0/24 bytes');
  assert.equal(f.messages.filter(event => event.type === 'done').length, 0);
  assert.equal(f.timers.size, 1);
  assert.equal([...f.timers][0].delay, 5000);
  [...f.timers][0].run();
  assert.equal(f.source.killed, true);
  assert.equal(f.messages.filter(event => event.type === 'done').length, 1);
  assert.equal(fs.existsSync(f.stage), true);
  f.source.emit('close', 0); await cleaned(f.stage);
  assert.equal(f.messages.filter(event => event.type === 'done').length, 1);
});

test('a command reconnect after a data-channel acknowledgement preserves reboot authentication', async t => {
  const f = await uploadCompletionFixture(t);
  f.log('[data] response complete cmd=0xb3', '[tcp] waiting for the next command connection on 1004');
  assert.equal(f.timers.size, 1);
  f.log('[tcp] connection from console', '[cmd] response complete cmd=0xb0',
    '[tcp] waiting for the next command connection on 1004');
  assert.equal(f.timers.size, 0);
  assert.equal(f.source.killed, undefined);
  f.log('[tcp] connection from console', '[cmd] response complete cmd=0x93',
    '[cmd] session ended: connection closed after 0/24 bytes');
  assert.equal(f.messages.filter(event => event.type === 'done').length, 1);
  f.source.emit('close', 0); await cleaned(f.stage);
});

test('a B3 request without an acknowledgement does not turn an early disconnect into success', async t => {
  const f = await uploadCompletionFixture(t);
  f.log('[data] cmd=0xb3 sub=1 version=0x1 body=0', '[tcp] waiting for the next command connection on 1004',
    '[data] session ended: connection closed after 0/24 bytes');
  assert.equal(f.timers.size, 0);
  assert.equal(f.messages.filter(event => event.type === 'done').length, 0);
  assert.equal(f.messages.filter(event => event.type === 'error').length, 1);
  f.source.emit('close', 0); await cleaned(f.stage);
});

test('a canceled old child cannot finish a newer transfer session', async t => {
  const f = fixture(t);
  f.context.startDownload({ ...f.options }); await tick();
  const old = f.children[0];
  f.context.stopActive();
  f.context.startDownload({ ...f.options }); await tick();
  const current = f.children[1];
  old.emit('close', 1); await tick();
  assert.equal(vm.runInContext('active.process', f.context), current);
  assert.equal(current.killed, undefined);
  f.context.stopActive(); current.emit('close', 0);
});
