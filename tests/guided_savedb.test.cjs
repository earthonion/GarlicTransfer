const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { catalog, availableTitles, createGuidedSaves } = require('../electron/guided_savedb.cjs');
const { makeSfo } = require('./fixtures/sfo.cjs');

const game = 'PPSA12345', userId = 'aabbccdd', accountId = '0102030405060708', hostId = 'AABBCCDDEEFF';
const settings = { serverUrl: 'https://example.test', workerKey: 'test-only', installationId: 'test-installation' };

test('catalog loads exact title across every page with installation authentication', async () => {
  const request = [];
  const entries = await catalog(settings, game, async (url, options) => {
    request.push(url);
    assert.equal(options.headers['X-Worker-Key'], 'test-only');
    assert.equal(options.redirect, 'error');
    const page = Number(new URL(url).searchParams.get('page'));
    return Response.json({ entries: [{ id: page, title: 'Game', title_id: game, description: 'Example' }], has_next: page < 2 });
  });
  assert.deepEqual(entries.map(entry => entry.id), [1, 2]);
  assert.equal(request.length, 2);
  await assert.rejects(catalog(settings, game, async () => Response.json({ entries: [{ id: 1, title_id: 'PPSA00000' }] })), /invalid game match/);
});

test('availability checks only the first page of each unique title', async () => {
  const requested = [];
  const result = await availableTitles(settings, ['PPSA12345', 'ppsa12345', 'CUSA54321'], async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('page'), '1');
    const title = params.get('title_id'); requested.push(title);
    return Response.json({ entries: title === game ? [{ id: 1, title_id: title }] : [], has_next: title === game });
  });
  assert.deepEqual(result, { titles: [game], incomplete: false });
  assert.deepEqual(requested, [game, 'CUSA54321']);
});

test('fresh backup is required, original stays untouched, and upload is locked to the selected user and console', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guided-save-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const server = http.createServer((req, res) => {
    assert.equal(req.headers['x-worker-key'], 'test-only');
    assert.equal(req.url, '/api/v1/savedb/123/download?title_id=PPSA12345');
    res.end('synthetic archive');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const guided = createGuidedSaves({ storageRoot: () => root, loadSettings: () => ({
    ...settings, serverUrl: `http://127.0.0.1:${server.address().port}`,
  }), assertNoTransfer() {} });
  const session = await guided.begin(hostId);
  await assert.rejects(guided.prepare({ id: session.id, entryId: 123 }, {}), /Back up/);
  assert.throws(() => guided.uploadOptions(session.id, { hostId }), /Prepare/);
  await fs.mkdir(path.dirname(session.metadata), { recursive: true });
  await fs.writeFile(session.metadata, JSON.stringify({ format: 'garlic-console-manifest', version: 2,
    consoleId: hostId, deviceInfo: [], users: { [userId]: { userId, accountId, userInfo: {}, registry: {} } } }));
  const original = path.join(session.root, 'Saves', accountId, game, 'sdimg_DATA');
  await fs.mkdir(path.dirname(original), { recursive: true });
  await fs.writeFile(original, 'ORIGINAL SAVE');
  const libraryEntryId = (createHash('sha256').update(`${accountId}:${game}:savedata_prospero`).digest().readUInt32LE(0) & 0x7fffffff) || 1;
  assert.throws(() => guided.verifyBackup(session.id, { libraryEntryId, titleId: game, userId: '11223344' }), /does not match/);
  assert.equal(guided.verifyBackup(session.id, { libraryEntryId, titleId: game, userId }).fileCount, 1);
  let encrypted = false;
  let slots = ['DATA', 'SECOND'], workerSlot;
  const dependencies = {
    signal: new AbortController().signal,
    runZip: async (_python, _resource, _cwd, command, input, output) => {
      await fs.mkdir(output, { recursive: true });
      if (command === 'extract-community') {
        for (const [index, slot] of slots.entries()) {
          const system = path.join(output, `slot-${index}`, 'sce_sys');
          await fs.mkdir(system, { recursive: true });
          await fs.writeFile(path.join(system, 'param.sfo'), makeSfo(accountId, game, 0, slot));
        }
      } else {
        await fs.copyFile(input, path.join(output, `sdimg_${await fs.readFile(input, 'utf8')}`));
      }
    },
    runSaveJob: async options => {
      assert.equal(options.accountId, accountId);
      assert.equal(options.operation, 'encrypt');
      assert.equal(options.singleSaveOnly, true);
      await fs.writeFile(options.output, workerSlot || slots[Number(path.basename(options.workspace).slice(5))]);
      encrypted = true;
    },
    readEncryptedResult: async directory => {
      const [filename] = await fs.readdir(directory);
      return { image: path.join(directory, filename) };
    },
  };
  const prepared = await guided.prepare({ id: session.id, entryId: 123 }, dependencies);
  assert.equal(prepared.slotCount, 2);
  assert.equal(encrypted, true);
  assert.equal(await fs.readFile(original, 'utf8'), 'ORIGINAL SAVE');
  assert.throws(() => guided.uploadOptions(session.id, { hostId: '112233445566' }), /receiving PS5 changed/);
  const upload = guided.uploadOptions(session.id, { hostId, userId: 'wrong' });
  assert.equal(upload.userId, userId);
  assert.equal(upload.externalAccountId, accountId);
  assert.equal(upload.titleId, game);
  assert.equal(upload.uploadKind, 'external');
  assert.deepEqual(upload.entryIds, [libraryEntryId]);
  assert.deepEqual((await fs.readdir(upload.externalImage)).sort(), ['sdimg_DATA', 'sdimg_SECOND']);
  workerSlot = 'OTHER';
  await assert.rejects(guided.prepare({ id: session.id, entryId: 123 }, dependencies), /different save slot/);
  assert.throws(() => guided.uploadOptions(session.id, { hostId }), /Prepare/);
  slots = ['DATA', 'sdimg_data'];
  await assert.rejects(guided.prepare({ id: session.id, entryId: 123 }, dependencies), /duplicate save slot names/);
  assert.throws(() => guided.uploadOptions(session.id, { hostId }), /Prepare/);
});

for (const platform of ['ps5', 'ps4']) test(`guided ${platform} resigns decrypted community data for the destination with correct wire byte order`, async t => {
  const { SaveTemps } = require('../electron/save_temps.cjs');
  const { runZip, workspaceInfo, runSaveJob, readEncryptedResult } = require('../electron/save_editor.cjs');
  const resources = path.resolve(__dirname, '..');
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const title = platform === 'ps5' ? 'PPSA12345' : 'CUSA12345';
  const saveType = platform === 'ps5' ? 'savedata_prospero' : 'savedata';
  const sourceAccount = '1122334455667788';
  const targetAccount = '0123456789abcdef';
  const expectedWireAccount = 'efcdab8967452301';

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guided-resign-wire-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'community');
  await fs.mkdir(path.join(workspace, 'sce_sys'), { recursive: true });
  await fs.writeFile(path.join(workspace, 'sce_sys', 'param.sfo'), makeSfo(sourceAccount, title, 0, 'DATA'));
  await fs.writeFile(path.join(workspace, 'data.bin'), 'synthetic community data');
  const input = path.join(root, 'community.zip');
  await runZip(python, resources, resources, 'pack', workspace, input);

  const encrypted = path.join(root, 'encrypted-fixture');
  await fs.mkdir(encrypted);
  const image = Buffer.alloc(0x900);
  if (platform === 'ps5') image.write('pfsSKKey', 0x800);
  else image[0] = 1;
  await fs.writeFile(path.join(encrypted, 'sdimg_DATA'), image);
  if (platform === 'ps4') {
    const key = Buffer.alloc(96); key.write('pfsSKKey'); key.writeUInt16LE(12, 8);
    await fs.writeFile(path.join(encrypted, 'DATA.bin'), key);
  }
  const output = path.join(root, 'worker-result.zip');
  await runZip(python, resources, resources, 'pack', encrypted, output);

  const requests = [];
  let decryptedResult = input;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/v1/savedb/99/download') {
      assert.equal(url.searchParams.get('title_id'), title);
      res.end(await fs.readFile(input));
    } else if (req.method === 'POST' && url.pathname === '/api/v1/jobs') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push(Buffer.concat(chunks).toString('latin1'));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ job_id: requests.at(-1).includes('name="operation"\r\n\r\ndecrypt') ? 'decrypt-job' : 'encrypt-job', status: 'queued' }));
    } else if (url.pathname.endsWith('/result')) {
      res.setHeader('Content-Type', 'application/zip');
      res.end(await fs.readFile(url.pathname.includes('decrypt-job') ? decryptedResult : output));
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: 'test-job', status: 'done', logs: [] }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });

  const guided = createGuidedSaves({
    storageRoot: () => root,
    loadSettings: () => ({ ...settings, serverUrl: `http://127.0.0.1:${server.address().port}`,
      // A stale editor setting must not retain the community save's account.
      useCurrentAccount: true }),
    assertNoTransfer() {},
  });
  const session = await guided.begin(hostId);
  await fs.mkdir(path.dirname(session.metadata), { recursive: true });
  await fs.writeFile(session.metadata, JSON.stringify({ format: 'garlic-console-manifest', version: 2,
    consoleId: hostId, deviceInfo: [], users: { [userId]: { userId, accountId: targetAccount, userInfo: {}, registry: {} } } }));
  const backup = path.join(session.root, 'Saves', targetAccount, title);
  await fs.mkdir(backup, { recursive: true });
  await fs.writeFile(path.join(backup, 'sdimg_DATA'), image);
  if (platform === 'ps4') await fs.copyFile(path.join(encrypted, 'DATA.bin'), path.join(backup, 'DATA.bin'));
  const libraryEntryId = (createHash('sha256').update(`${targetAccount}:${title}:${saveType}`).digest().readUInt32LE(0) & 0x7fffffff) || 1;
  guided.verifyBackup(session.id, { libraryEntryId, titleId: title, userId });

  await guided.prepare({ id: session.id, entryId: 99 }, {
    signal: new AbortController().signal, python, resourceRoot: resources, workDir: resources,
    runZip, workspaceInfo, runSaveJob, readEncryptedResult,
  });

  assert.equal(requests.length, 1, 'one targeted encryption job performs the resign');
  assert.ok(requests[0].includes('name="operation"\r\n\r\nencrypt\r\n'));
  assert.ok(requests[0].includes(`name="account_id"\r\n\r\n${expectedWireAccount}\r\n`));
  assert.ok(requests[0].includes(`name="platform"\r\n\r\n${platform}\r\n`));
  const upload = guided.uploadOptions(session.id, { hostId });
  assert.equal(upload.externalAccountId, targetAccount, 'transfer metadata keeps canonical ID');
  assert.equal(upload.userId, userId);
  assert.deepEqual(await fs.readFile(path.join(backup, 'sdimg_DATA')), image);

  const temporaryStore = new SaveTemps(path.join(root, 'temps'));
  try {
    const dependencies = { signal: new AbortController().signal, python, resourceRoot: resources, workDir: resources,
      runZip, workspaceInfo, runSaveJob, readEncryptedResult, temporaryStore };
    const localImage = path.join(encrypted, 'sdimg_DATA');
    await guided.prepare({ id: session.id, inputs: [localImage] }, dependencies);
    assert.equal(requests.length, 3);
    assert.ok(requests[1].includes('name="operation"\r\n\r\ndecrypt\r\n'));
    assert.ok(requests[2].includes(`name="account_id"\r\n\r\n${expectedWireAccount}\r\n`));
    assert.equal(guided.uploadOptions(session.id, { hostId }).externalAccountId, targetAccount);

    await guided.prepare({ id: session.id, inputs: [input] }, dependencies);
    assert.equal(requests.length, 4, 'decrypted local ZIP only needs encryption');
    assert.ok(requests[3].includes(`name="account_id"\r\n\r\n${expectedWireAccount}\r\n`));

    decryptedResult = path.join(root, 'different-game.zip');
    await fs.writeFile(path.join(workspace, 'sce_sys', 'param.sfo'),
      makeSfo(sourceAccount, platform === 'ps5' ? 'PPSA54321' : 'CUSA54321'));
    await fs.writeFile(path.join(workspace, 'chives.json'), JSON.stringify({ title_id: title }));
    await runZip(python, resources, resources, 'pack', workspace, decryptedResult);
    await assert.rejects(guided.prepare({ id: session.id, inputs: [localImage] }, dependencies), /does not match/);
    assert.equal(requests.length, 5, 'a wrong-title import does not submit encryption');
    assert.throws(() => guided.uploadOptions(session.id, { hostId }), /Prepare/);
    assert.deepEqual(await fs.readFile(path.join(backup, 'sdimg_DATA')), image);
  } finally { await temporaryStore.close(); }

});
