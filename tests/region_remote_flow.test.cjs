const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { makeSfo } = require('./fixtures/sfo.cjs');
const { runSaveJob, runZip, workspaceInfo } = require('../electron/save_editor.cjs');
const { SaveTemps } = require('../electron/save_temps.cjs');

const project = path.resolve(__dirname, '..');
const python = process.platform === 'win32' ? 'python' : 'python3';
const currentAccount = '0102030405060708';
const targetAccount = '8877665544332211';
const sourceTitle = 'PPSA12345';
const targetTitle = 'PPSA54321';
const imageFiles = ['PS5IMAGE', 'PS5PARAM', 'PS5KEY', 'PS5PARAM_SIZE'];
const replacement = Buffer.alloc(1024, 0x75);

// Function = Make Remote Save
async function fixture(t, { failOperation = '' } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-region-api-')));
  const temporaryStore = new SaveTemps(path.join(root, 'temporary'));
  let server;
  t.after(async () => {
    if (server) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    await temporaryStore.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const workspace = path.join(root, 'workspace');
  await fs.mkdir(path.join(workspace, 'sce_sys'), { recursive: true });
  const originalSfo = makeSfo(currentAccount, sourceTitle);
  const originalKeystone = Buffer.alloc(1024, 0x17);
  const metadata = {
    schema_version: 1, platform: 'PS5', title_id: sourceTitle,
    encrypted_name: 'sdimg_SLOT', original_image_size_bytes: 524288,
    pfs: { version: 2, block_size_bytes: 65536, block_count: 8 },
  };
  await fs.writeFile(path.join(workspace, 'sce_sys', 'param.sfo'), originalSfo);
  await fs.writeFile(path.join(workspace, 'sce_sys', 'keystone'), originalKeystone);
  await fs.writeFile(path.join(workspace, 'chives.json'), JSON.stringify(metadata));
  await fs.writeFile(path.join(workspace, 'game.dat'), 'edited game payload');
  for (const name of imageFiles) await fs.writeFile(path.join(workspace, name), `original ${name}`);
  const decryptedResult = path.join(root, 'decrypted-result.zip');
  await runZip(python, project, project, 'pack', workspace, decryptedResult);
  const images = path.join(root, 'images');
  await fs.mkdir(images);
  await fs.writeFile(path.join(images, 'sdimg_SLOT'), 'new encrypted save');
  const encryptedResult = path.join(root, 'encrypted-result.zip');
  await runZip(python, project, project, 'pack', images, encryptedResult);
  const jobs = [], requests = [], errors = [];
  server = http.createServer(async (request, response) => {
    requests.push([request.method, request.url]);
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'POST' && url.pathname === '/api/v1/jobs') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const form = await new Response(Buffer.concat(chunks), {
          headers: { 'Content-Type': request.headers['content-type'] },
        }).formData();
        const inputs = await Promise.all(form.getAll('files').map(async file => Buffer.from(await file.arrayBuffer())));
        const job = { operation: form.get('operation'), accountId: form.get('account_id'), inputs,
          includeSceSys: form.get('include_sce_sys'), key: request.headers['x-worker-key'] };
        jobs.push(job);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ job_id: `job-${jobs.length}`, status: 'queued' }));
        return;
      }
      const match = /^\/api\/v1\/jobs\/job-(\d+)(\/result)?$/.exec(url.pathname);
      if (!match || !jobs[Number(match[1]) - 1]) {
        response.writeHead(404).end();
        return;
      }
      const job = jobs[Number(match[1]) - 1];
      if (match[2]) {
        response.setHeader('Content-Type', 'application/zip');
        response.end(await fs.readFile(job.operation === 'decrypt' ? decryptedResult : encryptedResult));
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      const failed = job.operation === failOperation;
      response.end(JSON.stringify({ status: failed ? 'failed' : 'done',
        logs: [{ msg: `${job.operation} processing` }],
        error: failed ? `Expected ${job.operation} failure` : null }));
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end(error.message);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const events = [];
  const userDataRoot = path.join(root, 'user-data');
  const options = {
    sender: { isDestroyed: () => false, send: (_channel, event) => events.push(event) },
    serverUrl: `http://127.0.0.1:${server.address().port}`, workerKey: 'test-key',
    useRemoteOracle: true, platform: 'ps5', accountId: targetAccount,
    python, resourceRoot: project, workDir: project, userDataRoot, temporaryStore,
    pollIntervalMs: 1, timeoutMs: 10000,
  };
  async function uploadedWorkspace(index) {
    const archive = path.join(root, `upload-${index}.zip`);
    await fs.writeFile(archive, jobs[index].inputs[0]);
    const extracted = path.join(root, `upload-${index}`);
    await runZip(python, project, project, 'extract', archive, extracted);
    return extracted;
  }
  async function assertOriginal() {
    assert.deepEqual(await fs.readFile(path.join(workspace, 'sce_sys', 'param.sfo')), originalSfo);
    assert.deepEqual(await fs.readFile(path.join(workspace, 'sce_sys', 'keystone')), originalKeystone);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(workspace, 'chives.json'), 'utf8')), metadata);
    for (const name of imageFiles) assert.equal(await fs.readFile(path.join(workspace, name), 'utf8'), `original ${name}`);
    assert.deepEqual(errors, []);
  }
  return { root, workspace, options, jobs, requests, errors, events, userDataRoot, metadata, uploadedWorkspace, assertOriginal };
}

// Function = Check Region Upload
async function assertRegionUpload(f, index, expectedKeystone = replacement) {
  const job = f.jobs[index];
  assert.equal(job.operation, 'encrypt');
  assert.equal(job.accountId, '1122334455667788');
  assert.equal(job.key, 'test-key');
  assert.equal(job.inputs.length, 1);
  const uploaded = await f.uploadedWorkspace(index);
  assert.equal((await workspaceInfo(uploaded)).titleId, targetTitle);
  assert.deepEqual(await fs.readFile(path.join(uploaded, 'sce_sys', 'keystone')), expectedKeystone);
  assert.equal(await fs.readFile(path.join(uploaded, 'game.dat'), 'utf8'), 'edited game payload');
  const metadata = JSON.parse(await fs.readFile(path.join(uploaded, 'chives.json'), 'utf8'));
  assert.equal(metadata.title_id, targetTitle);
  assert.deepEqual(metadata.pfs, f.metadata.pfs);
  assert.equal(metadata.original_image_size_bytes, f.metadata.original_image_size_bytes);
  for (const name of imageFiles) await assert.rejects(fs.access(path.join(uploaded, name)), { code: 'ENOENT' });
  await f.assertOriginal();
}

for (const size of [96, 1024]) {
  test(`remote ReRegion encrypts a private copy with its target SFO and ${size}-byte keystone`, async t => {
    const f = await fixture(t);
    const output = path.join(f.root, 'region-result.zip');
    const selectedKeystone = Buffer.alloc(size, 0x75);
    const result = await runSaveJob({ ...f.options, operation: 'encrypt', workspace: f.workspace,
      output, targetTitleId: targetTitle.toLowerCase(), replacementKeystone: selectedKeystone.toString('base64') });
    assert.equal(result.output, output);
    assert.equal(f.jobs.length, 1);
    await assertRegionUpload(f, 0, selectedKeystone);
    assert.equal((await fs.stat(output)).size > 0, true);
    assert.deepEqual(await fs.readdir(f.options.temporaryStore.root), []);
  });
}

test('remote ReRegion rejects a missing or invalid PS5 keystone before submitting a job', async t => {
  const f = await fixture(t);
  const output = path.join(f.root, 'invalid-result.zip');
  for (const replacementKeystone of [undefined, '', 'not base64', ...[95, 97, 1023, 1025].map(size => Buffer.alloc(size).toString('base64'))]) {
    await assert.rejects(runSaveJob({ ...f.options, operation: 'encrypt', workspace: f.workspace,
      output, targetTitleId: targetTitle, replacementKeystone }), /keystone|1024/i);
  }
  assert.deepEqual(f.requests, []);
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  await f.assertOriginal();
});

test('remote ReRegion of an encrypted save decrypts then encrypts with the chosen key and owner', async t => {
  const f = await fixture(t);
  const input = path.join(f.root, 'sdimg_INPUT');
  const output = path.join(f.root, 'resigned-region.zip');
  await fs.writeFile(input, 'original encrypted image');
  const result = await runSaveJob({ ...f.options, operation: 'resign', inputs: [input], output,
    targetTitleId: targetTitle, replacementKeystone: replacement.toString('base64') });
  assert.equal(result.operation, 'resign');
  assert.equal(result.output, output);
  assert.deepEqual(f.jobs.map(job => job.operation), ['decrypt', 'encrypt']);
  assert.equal(f.jobs[0].includeSceSys, 'true');
  await assertRegionUpload(f, 1);
  assert.equal(await fs.readFile(input, 'utf8'), 'original encrypted image');
  assert.deepEqual(await fs.readdir(f.options.temporaryStore.root), []);
});

for (const phase of ['decrypt', 'encrypt']) {
  test(`encrypted-save ReRegion reports ${phase} failure once and removes its temporary files`, async t => {
    const f = await fixture(t, { failOperation: phase });
    const input = path.join(f.root, 'sdimg_INPUT');
    const output = path.join(f.root, 'failed-region.zip');
    await fs.writeFile(input, 'original encrypted image');
    const message = `Expected ${phase} failure`;
    await assert.rejects(runSaveJob({ ...f.options, operation: 'resign', inputs: [input], output,
      targetTitleId: targetTitle, replacementKeystone: replacement.toString('base64') }), { message });
    assert.deepEqual(f.events.filter(event => event.type === 'error').map(event => event.message), [message]);
    const expectedJobs = phase === 'decrypt' ? ['decrypt'] : ['decrypt', 'encrypt'];
    assert.deepEqual(f.jobs.map(job => job.operation), expectedJobs);
    assert.deepEqual(f.events.filter(event => event.type === 'job').map(event => event.operation), expectedJobs);
    assert.ok(f.events.some(event => event.type === 'log' && event.message === `${phase} processing`));
    assert.ok(f.events.some(event => event.type === 'status' && event.message === `${phase}: failed`));
    assert.equal(await fs.readFile(input, 'utf8'), 'original encrypted image');
    await assert.rejects(fs.access(output), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(f.options.temporaryStore.root), []);
    await f.assertOriginal();
  });
}


test('local ReRegion keeps its keystone by default and uses a chosen replacement on encrypt', async t => {
  const f = await fixture(t);
  const editorPath = path.join(project, 'electron', 'save_editor.cjs');
  const actualRequire = createRequire(editorPath);
  const localJobs = [];
  const context = vm.createContext({
    module: { exports: {} }, process, Buffer, URL, console, setTimeout, clearTimeout, AbortController,
    require(name) {
      if (name !== './local_worker.cjs') return actualRequire(name);
      return { runLocalWorkerJob: async options => {
        localJobs.push({ params: options.params, bytes: await fs.readFile(options.inputArchive) });
        await fs.copyFile(path.join(f.root, 'encrypted-result.zip'), options.resultPath);
        return { jobId: 'local-region-job' };
      } };
    },
  });
  vm.runInContext(await fs.readFile(editorPath, 'utf8'), context, { filename: editorPath });
  for (const [index, replacementKeystone] of [undefined, replacement.toString('base64')].entries()) {
    await context.module.exports.runSaveJob({
      ...f.options, useRemoteOracle: false, oracleHost: '127.0.0.1', ensureLocalWorker: async () => {},
      operation: 'encrypt', workspace: f.workspace, output: path.join(f.root, `local-${index}.zip`),
      targetTitleId: targetTitle, replacementKeystone,
    });
    const archive = path.join(f.root, `local-input-${index}.zip`);
    const unpacked = path.join(f.root, `local-input-${index}`);
    await fs.writeFile(archive, localJobs[index].bytes);
    await runZip(python, project, project, 'extract', archive, unpacked);
    assert.deepEqual(await fs.readFile(path.join(unpacked, 'sce_sys', 'keystone')),
      index ? replacement : Buffer.alloc(1024, 0x17));
    assert.equal(localJobs[index].params.target_title_id, targetTitle);
    assert.equal(localJobs[index].params.account_id, '1122334455667788');
    await f.assertOriginal();
  }
  assert.deepEqual(f.requests, []);
  assert.deepEqual(await fs.readdir(f.options.temporaryStore.root), []);
});
