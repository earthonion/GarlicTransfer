const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { catalog, createGuidedSaves } = require('../electron/guided_savedb.cjs');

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
  await guided.prepare({ id: session.id, entryId: 123 }, {
    signal: new AbortController().signal,
    runZip: async (_python, _resource, _cwd, _command, input, output) => { await fs.mkdir(output, { recursive: true }); },
    workspaceInfo: async () => ({ titleId: game, platform: 'ps5', saves: [] }),
    runSaveJob: async options => {
      assert.equal(options.accountId, accountId);
      assert.equal(options.operation, 'encrypt');
      assert.equal(options.singleSaveOnly, true);
      await fs.writeFile(options.output, 'replacement'); encrypted = true;
    },
    readEncryptedResult: async directory => {
      const image = path.join(directory, 'replacement');
      await fs.writeFile(image, 'encrypted replacement');
      return { image };
    },
  });
  assert.equal(encrypted, true);
  assert.equal(await fs.readFile(original, 'utf8'), 'ORIGINAL SAVE');
  assert.throws(() => guided.uploadOptions(session.id, { hostId: '112233445566' }), /receiving PS5 changed/);
  const upload = guided.uploadOptions(session.id, { hostId, userId: 'wrong' });
  assert.equal(upload.userId, userId);
  assert.equal(upload.externalAccountId, accountId);
  assert.equal(upload.titleId, game);
  assert.equal(upload.uploadKind, 'external');
  assert.notEqual(upload.externalImage, original);
});
