const { localSaveFile, consoleManifest, readManifestEntry } = require('./download_layout.cjs');
const { archiveFileName } = require('./archive_name.cjs');
const { otherDataPath } = require('./folder_paths.js');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { isIP } = require('node:net');
const { runLocalWorkerJob } = require('./local_worker.cjs');
const { fetchRemote, requestRemote } = require('./proxy.cjs');
const i18n = require('./i18n.js');
const { SaveTemps } = require('./save_temps.cjs');
const { prepareDecryptedSave, inspectExternalWorkspace } = require('./external_save.cjs');
const { validateReplacementKeystone, readRegionKeystone, prepareRegionWorkspace } = require('./region_prepare.cjs');
const { readInlineFile, readWorkspacePage, applyWorkspacePages } = require('./editor_pages.cjs');
const { askSaveAssistant, SAMPLE_BYTES } = require('./save_assistant.cjs');
const { readWildsInventory } = require('./wilds_inventory.cjs');
const { planWorkspaceSaves, scanWorkspace, readSfoFile, readChivesFile } = require('./workspace_saves.cjs');
const { titlePlatform, inspectInputs, createInspectionContext } = require('./save_platform.cjs');
const {
  isReadOnlyFile, requireWritableFile, checkExportDestination,
  writeEditedFile, addWorkspaceFiles, prepareWorkspaceReplacement, replaceWorkspaceFile,
} = require('./workspace_io.cjs');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

const MAX_EDITOR_BYTES = 8 * 1024 * 1024;
const PROTECTED_FILES = new Set(['PS5IMAGE', 'PS5KEY', 'PS5PARAM', 'PS5PARAM_SIZE']);
let activeJob = null;
let jobsClosing = false;
const externalWorkspaces = new Map();
const preparedResigns = new Map();
const decryptedResults = new Map();
const temporaryStores = new Set();

// Function = Save Temporary Store
function createTemporaryStore(root = os.tmpdir()) {
  const store = SaveTemps.system(root);
  temporaryStores.add(store);
  return store;
}

// Function = Resolve Export Path
async function resolveExportPath(selected) {
  try { return await fsPromises.realpath(selected); }
  catch (error) {
    const parent = path.dirname(selected);
    if (error.code !== 'ENOENT' || parent === selected) throw error;
    // A dangling link has no usable export destination.
    const entry = await fsPromises.lstat(selected).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (entry) throw new Error(i18n.t('Choose an export destination without broken links.'));
    return path.join(await resolveExportPath(parent), path.basename(selected));
  }
}

// Function = Check Export Folder
async function requireExportPath(destination) {
  const selected = path.resolve(destination);
  const parent = await resolveExportPath(path.dirname(selected));
  const throughParent = path.join(parent, path.basename(selected));
  const target = await resolveExportPath(throughParent);
  for (const store of temporaryStores) {
    const canonical = path.join(await resolveExportPath(store.systemBase), path.relative(store.systemBase, store.root));
    for (const [root, candidate] of [[store.root, selected], [canonical, throughParent], [canonical, target]]) {
      const relative = path.relative(root, candidate);
      if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        throw new Error(i18n.t('Choose an export folder outside GarlicTransfer’s temporary workspaces.'));
      }
    }
  }
  return target;
}

// Function = Cleanup Warning
function warnTemporaryCleanup(error) {
  console.warn('Could not remove temporary save:', error.message);
}

// Function = Save Shutdown
async function stopSaveJobs() {
  jobsClosing = true;
  const job = activeJob;
  if (job) {
    job.controller.abort();
    await job.done;
  }
  const records = [...externalWorkspaces.values(), ...preparedResigns.values(), ...decryptedResults.values()];
  await Promise.all(records.map(record => record.release().catch(warnTemporaryCleanup)));
  await Promise.all([...temporaryStores].map(async store => {
    await store.close().catch(warnTemporaryCleanup);
    if (!store.records.size) temporaryStores.delete(store);
  }));
  externalWorkspaces.clear(); preparedResigns.clear(); decryptedResults.clear();
}

// Function Save Cancellation
function cancellationError() {
  return Object.assign(new Error('Save operation canceled.'), { name: 'AbortError', code: 'ABORT_ERR' });
}

function checkCanceled(signal) {
  if (signal?.aborted) throw cancellationError();
}

// Function = Read Encrypted Result
async function readEncryptedResult(directory, platform, signal) {
  checkCanceled(signal);
  const children = await fsPromises.readdir(directory, { withFileTypes: true });
  if (children.some(item => !item.isFile())) throw new Error('The worker result contains linked files, folders or special paths.');
  const names = children.map(item => item.name);
  let imageName, companionName;
  if (platform === 'ps4') {
    const namesByCase = new Map(names.map(name => [name.toLowerCase(), name]));
    const pairs = names.filter(name => namesByCase.has(`${name}.bin`.toLowerCase())
      || namesByCase.has(`${name.replace(/^sdimg_/i, '')}.bin`.toLowerCase()));
    if (names.length !== 2 || pairs.length !== 1) throw new Error('The PS4 worker must return one save image and its matching .bin companion.');
    imageName = pairs[0];
    companionName = names.find(name => name !== imageName);
    if ((await inspectInputs(names.map(name => path.join(directory, name)), { signal })).platform !== 'ps4') {
      throw new Error('The PS4 worker result is not a valid save image and sealed-key pair.');
    }
  } else {
    if (names.length !== 1) throw new Error('Expected one PS5 encrypted save image in the worker result.');
    imageName = names[0];
  }
  checkCanceled(signal);
  return { image: path.join(directory, imageName),
    companion: companionName ? path.join(directory, companionName) : null };
}

// Function Remote Deadline
async function withRemoteDeadline({ signal, timeoutMs, operation }, action) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fffffff) {
    throw new Error('invalid remote save timeout');
  }
  const controller = new AbortController();
  let failure;
  const abort = error => {
    if (controller.signal.aborted) return;
    failure = error;
    controller.abort(error);
  };
  const canceled = () => abort(cancellationError());
  const unit = timeoutMs >= 60000 ? 'minute' : 'second';
  const amount = Math.ceil(timeoutMs / (timeoutMs >= 60000 ? 60000 : 1000));
  const duration = `${amount} ${unit}${amount === 1 ? '' : 's'}`;
  const timer = setTimeout(() => abort(Object.assign(new Error(`${operation} timed out after ${duration}`), {
    name: 'TimeoutError', code: 'ETIMEDOUT',
  })), timeoutMs);
  timer.unref?.();
  signal?.addEventListener('abort', canceled, { once: true });
  if (signal?.aborted) canceled();
  try {
    checkCanceled(controller.signal);
    return await action(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw failure;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', canceled);
    controller.abort();
  }
}

// Function Save Waiting
function waitForSave(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const canceled = () => reject(cancellationError());
    signal.addEventListener('abort', canceled, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', canceled));
    if (signal.aborted) canceled();
  });
}

function resolveInside(root, relative) {
  const base = path.resolve(root);
  const destination = path.resolve(base, relative);
  if (destination !== base && !destination.startsWith(`${base}${path.sep}`)) {
    throw new Error('the selected path is outside the save workspace');
  }
  return destination;
}

function protectedFile(relative) {
  const normalized = relative.split(path.sep).join('/');
  return PROTECTED_FILES.has(path.basename(normalized)) || normalized.split('/').includes('sce_sys');
}

// Function = Read Workspace SFO
async function firstWorkspaceSfo(root, candidates = null, cache = new Map(), signal) {
  signal?.throwIfAborted();
  if (candidates === null) candidates = (await scanWorkspace(root, undefined, fsPromises, signal)).sfoCandidates;
  const primary = path.join(path.resolve(root), 'sce_sys', 'param.sfo');
  const ordered = candidates.includes(primary) ? [primary, ...candidates.filter(candidate => candidate !== primary)] : candidates;
  for (const candidate of ordered) {
    signal?.throwIfAborted();
    try {
      const result = await readSfoFile(candidate, cache);
      signal?.throwIfAborted();
      return result;
    }
    catch (error) {
      signal?.throwIfAborted();
      if (error.name === 'AbortError') throw error;
      if (error.code && !['ENOENT', 'ELOOP'].includes(error.code)) throw error;
    }
  }
  return { accountId: '', titleId: '' };
}

// Function = Read Account
async function accountIdFromSfo(root, candidates, cache) {
  return (await firstWorkspaceSfo(root, candidates, cache)).accountId;
}

// Function = Check Metadata
async function workspaceMetadata(scan, allowBatch = true, signal) {
  signal?.throwIfAborted();
  let titleId = '', batchError = '', saves = [];
  const files = scan.files.filter(file => isReadOnlyFile(file.filename))
    .sort((left, right) => left.filename.localeCompare(right.filename));
  for (const { filename } of files) {
    signal?.throwIfAborted();
    try {
      const metadata = await readChivesFile(scan, filename);
      signal?.throwIfAborted();
      if (!titleId && typeof metadata.title_id === 'string') titleId = metadata.title_id;
    } catch (error) {
      signal?.throwIfAborted();
      if (error.name === 'AbortError') throw error;
      const relative = path.relative(scan.root, filename).split(path.sep).join('/');
      batchError ||= `Invalid metadata in ${relative}: ${error.message}`;
    }
  }
  if (!batchError && scan.sfoCandidates.length > 1) {
    try {
      const candidates = scan.sfoCandidates.filter(filename => path.basename(filename) === 'param.sfo'
        && path.basename(path.dirname(filename)) === 'sce_sys');
      const records = await Promise.all(candidates.map(async filename => ({
        root: path.dirname(path.dirname(filename)), ...(await readSfoFile(filename, scan.sfoInfo)),
      })));
      const platforms = new Set(records.map(record => titlePlatform(record.titleId)).filter(Boolean));
      if (platforms.size > 1) throw new Error('This workspace mixes PS4 and PS5 saves. Process each platform separately.');
      if (platforms.has('ps4')) {
        if (records.length !== scan.sfoCandidates.length || records.some(record => titlePlatform(record.titleId) !== 'ps4')) {
          throw new Error('Each PS4 save needs its own sce_sys/param.sfo with a CUSA Game ID.');
        }
        if (records.some(record => records.some(other => record.root !== other.root && record.root.startsWith(other.root + path.sep)))) {
          throw new Error('PS4 save folders overlap. Keep each save in its own folder.');
        }
        saves = records.map(record => ({ ...record, label: path.relative(scan.root, record.root).split(path.sep).join('/'),
          encryptedName: path.basename(record.root), platform: 'ps4' }));
      } else if (allowBatch) saves = await planWorkspaceSaves(scan.root, scan, false, signal);
    }
    catch (error) {
      signal?.throwIfAborted();
      if (error.name === 'AbortError') throw error;
      batchError = error.message;
    }
  }
  return { saves, titleId: titleId || saves[0]?.titleId || '', batchError };
}

// Function = Scope Workspace Scan
function inspectionScan(root, inspection) {
  const base = path.resolve(root), scan = inspection.scan;
  if (path.resolve(inspection.workspace) !== base || !scan) throw new Error('The workspace inspection belongs to another folder.');
  resolveInside(scan.root, path.relative(scan.root, base));
  if (scan.root === base) return scan;
  const inside = filename => filename === base || filename.startsWith(base + path.sep);
  return { ...scan, root: base, files: scan.files.filter(file => inside(file.filename)),
    sfoCandidates: scan.sfoCandidates.filter(inside), candidates: scan.candidates.filter(item => inside(item.root)) };
}

// Function = Workspace Info
async function workspaceInfoFromScan(scan, titleName, signal) {
  signal?.throwIfAborted();
  const base = scan.root;
  const files = scan.files.map(({ filename, size }) => {
    const relative = path.relative(base, filename);
    const readOnly = isReadOnlyFile(relative);
    return { path: relative.split(path.sep).join('/'), size, protected: readOnly || protectedFile(relative), readOnly };
  }).sort((left, right) => left.path.localeCompare(right.path));
  const sfo = await firstWorkspaceSfo(base, scan.sfoCandidates, scan.sfoInfo, signal);
  const metadata = await workspaceMetadata(scan, true, signal);
  const titleId = metadata.titleId || sfo.titleId;
  const gameName = id => (typeof titleName === 'function' && titleName(id)) || 'Unknown title';
  return {
    root: base,
    files,
    accountId: sfo.accountId,
    titleId,
    platform: titlePlatform(titleId),
    gameName: gameName(titleId),
    saves: metadata.saves.map(save => ({ ...save, gameName: gameName(save.titleId) })),
    batchError: metadata.batchError,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
  };
}

// Function = Scan Workspace
async function workspaceInfo(root, ignoredPaths = new Set(), titleName, signal) {
  return workspaceInfoFromScan(await scanWorkspace(root, ignoredPaths, fsPromises, signal), titleName, signal);
}

async function readWorkspaceFile(root, relative) {
  const selected = resolveInside(root, relative);
  const result = await readInlineFile(selected, MAX_EDITOR_BYTES);
  return { path: relative.split(path.sep).join('/'), ...result };
}

async function writeWorkspaceFile(root, relative, encoded, titleName) {
  const selected = resolveInside(root, relative);
  if (typeof encoded !== 'string') throw new Error('the edited file is not valid base64 data');
  const data = Buffer.from(encoded, 'base64');
  if (data.toString('base64') !== encoded) throw new Error('the edited file is not valid base64 data');
  await writeEditedFile(selected, data);
  return workspaceInfo(root, undefined, titleName);
}

// Function = Save Pages
async function writeWorkspacePages(options, titleName) {
  const editorVersion = await applyWorkspacePages(options);
  try {
    const workspace = await workspaceInfo(options.root, undefined, titleName);
    return { ...workspace, editorVersion };
  } catch (error) {
    throw new Error(`The file was saved, but the workspace could not refresh. Reopen the workspace. ${error.message}`, { cause: error });
  }
}

async function runZip(python, resourceRoot, cwd, command, ...files) {
  const options = files.length && typeof files[files.length - 1] === 'object' ? files.pop() : {};
  const { signal } = options;
  checkCanceled(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-m', 'poc.dt_save_editor', command, ...files], {
      cwd,
      env: { ...process.env, PYTHONPATH: resourceRoot },
    });
    let output = '';
    let failure;
    let killTimer;
    let settled = false;
    const settle = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', canceled);
      if (error) reject(error); else resolve(result);
    };
    const canceled = () => {
      failure = cancellationError();
      try { child.kill(); } catch {}
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1000);
      killTimer.unref?.();
    };
    signal?.addEventListener('abort', canceled, { once: true });
    if (signal?.aborted) canceled();
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', error => {
      failure ||= error;
      if (!child.pid && !signal?.aborted) settle(error);
    });
    child.on('close', code => {
      if (signal?.aborted) return settle(cancellationError());
      if (failure) return settle(failure);
      if (code !== 0) return settle(new Error(output.trim() || `ZIP ${command} failed`));
      try { settle(null, JSON.parse(output.trim().split('\n').pop())); }
      catch (error) { settle(error); }
    });
  });
}

function apiOrigin(serverUrl) {
  const origin = String(serverUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(origin)) throw new Error('enter a valid GarlicSaves server URL in Settings');
  return origin;
}

async function apiResponse(url, options, proxyUrl) {
  const response = await fetchRemote(url, options, proxyUrl);
  if (!response.ok) {
    const text = await response.text();
    let message = text.slice(0, 300);
    try {
      message = JSON.parse(text).error || message;
    } catch {}
    const error = new Error(`GarlicSaves returned HTTP ${response.status}: ${message}`);
    error.status = response.status;
    error.retryAfter = response.headers?.get?.('retry-after');
    throw error;
  }
  return response;
}

function apiHeaders(workerKey, jobToken = '') {
  return { 'X-Worker-Key': workerKey, 'X-Job-Token': jobToken };
}

// Function = Worker Account
function sfoAccountId(accountId) {
  return Buffer.from(accountId, 'hex').reverse().toString('hex');
}

async function postMultipart({ serverUrl, workerKey, proxyUrl, operation, accountId, inputs, platform, signal, uploadIds = [] }) {
  checkCanceled(signal);
  const crypto = require('node:crypto');
  const { once } = require('node:events');
  const boundary = `----GarlicTransfer${crypto.randomBytes(16).toString('hex')}`;
  const url = new URL(`${apiOrigin(serverUrl)}/api/v1/jobs`);
  const fields = [['operation', operation]];
  if (operation === 'decrypt') fields.push(['include_sce_sys', 'true']);
  if (operation === 'encrypt' || operation === 'resign') fields.push(['account_id', accountId]);
  if (platform) fields.push(['platform', platform]);
  if (uploadIds.length) fields.push(['upload_ids', JSON.stringify(uploadIds)]);
  const encodedFields = fields.map(([name, value]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const encodedFiles = inputs.map(selected => {
    const filename = path.basename(selected).replace(/["\r\n]/g, '_');
    return {
      selected,
      size: fs.statSync(selected).size,
      header: `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    };
  });
  const closing = `--${boundary}--\r\n`;
  const contentLength = encodedFields.reduce((total, field) => total + Buffer.byteLength(field), 0) +
    encodedFiles.reduce((total, file) => total + Buffer.byteLength(file.header) + file.size + 2, 0) +
    Buffer.byteLength(closing);
  const request = await requestRemote(url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': contentLength,
      'X-Worker-Key': workerKey,
    },
  }, proxyUrl);
  const requestClosed = new Promise(resolve => request.once('close', resolve));
  const responsePromise = new Promise((resolve, reject) => {
    request.on('response', (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
      response.on('error', reject);
    });
    request.on('error', reject);
  });
  responsePromise.catch(() => {});
  async function write(data) {
    checkCanceled(signal);
    if (!request.write(data)) await once(request, 'drain', { signal });
  }
  let response;
  try {
    for (const field of encodedFields) await write(field);
    for (const file of encodedFiles) {
      await write(file.header);
      await pipeline(fs.createReadStream(file.selected), request, { end: false, signal });
      await write('\r\n');
    }
    request.end(closing);
    response = await responsePromise;
    checkCanceled(signal);
  } catch (error) {
    if (proxyUrl) request.abort();
    request.destroy();
    await requestClosed;
    const earlyResponse = await Promise.race([responsePromise, Promise.resolve(null)]);
    if (earlyResponse) {
      throw new Error(`GarlicSaves returned HTTP ${earlyResponse.status}: ${earlyResponse.body.slice(0, 300)}`);
    }
    throw error;
  }

  let result;
  try {
    result = JSON.parse(response.body);
  } catch {
    throw new Error(`GarlicSaves returned an invalid response (HTTP ${response.status})`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`GarlicSaves returned HTTP ${response.status}: ${result.error || response.body.slice(0, 300)}`);
  }
  return result;
}

const UPLOAD_CHUNK_SIZE = 10 * 1024 * 1024;
const MULTIPART_BODY_LIMIT = 10 * 1024 * 1024;
const UPLOAD_RETRIES = 3;

async function uploadLargeFile({ serverUrl, workerKey, proxyUrl, selected, chunkSize, signal, onProgress }) {
  const origin = apiOrigin(serverUrl);
  const size = fs.statSync(selected).size;
  const filename = path.basename(selected).replace(/["\r\n]/g, '_');
  const initResponse = await apiResponse(`${origin}/api/upload/init`, {
    method: 'POST',
    headers: { ...apiHeaders(workerKey), 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, total_size: size, chunk_size: chunkSize }),
    signal,
  }, proxyUrl);
  const { upload_id: uploadId } = await initResponse.json();
  const handle = await fsPromises.open(selected, 'r');
  try {
    const totalChunks = Math.ceil(size / chunkSize);
    for (let index = 0; index < totalChunks; index++) {
      const start = index * chunkSize;
      const length = Math.min(chunkSize, size - start);
      const body = Buffer.alloc(length);
      const { bytesRead } = await handle.read(body, 0, length, start);
      if (bytesRead !== length) throw new Error(`${filename} changed while it was being uploaded`);
      let lastError;
      for (let attempt = 0; attempt < UPLOAD_RETRIES; attempt++) {
        checkCanceled(signal);
        try {
          await apiResponse(`${origin}/api/upload/${uploadId}/chunk/${index}`, {
            method: 'POST',
            headers: { ...apiHeaders(workerKey), 'Content-Type': 'application/octet-stream' },
            body,
            signal,
          }, proxyUrl);
          lastError = null;
          break;
        } catch (error) {
          if (signal?.aborted) throw error;
          lastError = error;
          if (attempt + 1 < UPLOAD_RETRIES) await wait(error.status === 429 ? retryDelay(error.retryAfter) : 1000 * 2 ** attempt, undefined, { signal });
        }
      }
      if (lastError) throw lastError;
      onProgress?.(start + length, size);
    }
  } finally {
    await handle.close();
  }
  await apiResponse(`${origin}/api/upload/${uploadId}/complete`, {
    method: 'POST', headers: apiHeaders(workerKey), signal,
  }, proxyUrl);
  return uploadId;
}

// gtmod: throttled progress events for the status box.
function gtmodProgress(emit, phase) {
  let last = 0;
  return (done, total) => {
    const now = Date.now();
    const finished = total > 0 && done >= total;
    if (!finished && now - last < 250) return;
    last = now;
    emit('progress', { phase, done, total });
  };
}

async function createRemoteJob(options) {
  const chunkSize = options.uploadChunkSize || UPLOAD_CHUNK_SIZE;
  const bodyLimit = options.uploadBodyLimit || MULTIPART_BODY_LIMIT;
  const sizes = options.inputs.map(selected => fs.statSync(selected).size);
  const totalBytes = sizes.reduce((total, size) => total + size, 0);
  if (totalBytes <= bodyLimit) {
    return postMultipart(options);
  }
  const uploadIds = [];
  let gtmodSent = 0;
  for (const [gtmodIndex, selected] of options.inputs.entries()) {
    checkCanceled(options.signal);
    const gtmodBefore = gtmodSent;
    uploadIds.push(await uploadLargeFile({ ...options, selected, chunkSize,
      onProgress: (sent) => options.onUploadProgress?.(gtmodBefore + sent, totalBytes) }));
    gtmodSent += sizes[gtmodIndex];
  }
  return postMultipart({ ...options, inputs: [], uploadIds });
}

async function downloadRemoteResult({ serverUrl, workerKey, proxyUrl, jobId, jobToken = '', output, signal, onProgress }) {
  checkCanceled(signal);
  let response;
  try {
    response = await apiResponse(`${apiOrigin(serverUrl)}/api/v1/jobs/${jobId}/result`, {
      headers: apiHeaders(workerKey, jobToken), signal,
    }, proxyUrl);
    if (!response.body) throw new Error('GarlicSaves returned an empty result');
    await fsPromises.mkdir(path.dirname(output), { recursive: true });
    const temporary = `${output}.download-${randomUUID()}`;
    try {
      const gtmodTotal = Number(response.headers?.get?.('content-length')) || 0;
      let gtmodReceived = 0;
      const gtmodCounter = new (require('node:stream').Transform)({
        transform(chunk, _encoding, callback) { gtmodReceived += chunk.length; onProgress?.(gtmodReceived, gtmodTotal); callback(null, chunk); },
      });
      await pipeline(Readable.fromWeb(response.body), gtmodCounter, fs.createWriteStream(temporary, { flags: 'wx' }), { signal });
      onProgress?.(gtmodReceived, gtmodReceived);
      checkCanceled(signal);
      await fsPromises.rename(temporary, output);
    } finally {
      await fsPromises.rm(temporary, { force: true });
    }
  } finally {
    if (response?.body) await response.body.cancel().catch(() => {});
  }
}

// Function Output Location
async function batchOutputPath(output, workspace, createParent = false) {
  const destination = path.resolve(output);
  const parentDirectory = path.dirname(destination);
  const base = await fsPromises.realpath(workspace);
  const requireOutside = selected => {
    const relative = path.relative(base, selected);
    if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
      throw new Error('Choose a batch output outside the decrypted workspace.');
    }
    return selected;
  };
  requireOutside(destination);
  let ancestor = parentDirectory;
  while (true) {
    try {
      requireOutside(await fsPromises.realpath(ancestor));
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
  if (!createParent) return destination;
  await fsPromises.mkdir(parentDirectory, { recursive: true });
  const parent = requireOutside(await fsPromises.realpath(parentDirectory));
  return path.join(parent, path.basename(destination));
}

// Function = Publish ZIP
async function publishWorkspaceZip(options, command, source) {
  const { output, workspace, signal, python, resourceRoot, workDir } = options;
  const destination = await batchOutputPath(output, workspace, true);
  checkCanceled(signal);
  const staging = await fsPromises.mkdtemp(path.join(path.dirname(destination), '.garlic-batch-'));
  try {
    const staged = path.join(staging, 'result.zip');
    await runZip(python, resourceRoot, workDir, command, source, staged, { signal });
    checkCanceled(signal);
    await fsPromises.rename(staged, destination);
  } finally {
    await fsPromises.rm(staging, { recursive: true, force: true });
  }
}

function retryDelay(value) {
  const seconds = value && /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value || '') - Date.now();
  return Math.max(3000, Number.isFinite(seconds) ? seconds : 60000);
}
async function pollHostedJob(options, created, operation, remoteSignal, emit) {
  const jobId = created.job_id, jobToken = created.job_token || '';
  let logCount = 0;
  let previousStatus = '';
  let previousQueuePosition = 0;
  while (true) {
    checkCanceled(remoteSignal);
    let response;
    try { response = await apiResponse(`${apiOrigin(options.serverUrl)}/api/v1/jobs/${jobId}`, {
      headers: apiHeaders(options.workerKey, jobToken), signal: remoteSignal,
    }, options.proxyUrl); } catch (error) {
      if (error.status !== 429 && ![502, 503, 504].includes(error.status)) throw error;
      await wait(retryDelay(error.retryAfter), undefined, { signal: remoteSignal });
      continue;
    }
    const job = await response.json();
    for (const entry of (job.logs || []).slice(logCount)) {
      if (entry.msg) emit('log', { message: entry.msg });
    }
    logCount = (job.logs || []).length;
    const queueChanged = job.status === 'queued' && job.queue_position > 0 && job.queue_position !== previousQueuePosition;
    if (job.status !== previousStatus || queueChanged) {
      if (queueChanged) {
        previousQueuePosition = job.queue_position;
        emit('status', { message: `${operation}: queued at position ${job.queue_position} of ${job.queue_total}` });
      } else {
        emit('status', { message: `${operation}: ${job.status}` });
      }
      previousStatus = job.status;
    }
    if (job.status === 'failed') throw new Error(job.error || `${operation} failed`);
    if (job.status === 'done') break;
    if (!['queued', 'running'].includes(job.status)) throw new Error(`unexpected job status: ${job.status}`);
    await wait(Math.max(options.pollIntervalMs ?? 5000, job.status === 'queued' ? 10000 : 3000), undefined, { signal: remoteSignal });
  }

}
// Function Batch Encryption
async function runBatchSaveJob(options, saves, temporary, temps, emit) {
  const { signal, accountId, targetTitleId = '', output, workspace } = options;
  const destination = await batchOutputPath(output, workspace);
  const results = [];
  const jobIds = [];
  const names = new Set();
  for (const save of saves) {
    const titleId = targetTitleId || save.titleId;
    const name = `${titleId}/${save.encryptedName}`.toLowerCase();
    if (names.has(name)) throw new Error(`Batch results would duplicate ${titleId}/${save.encryptedName}. Rename the save folders or process them separately.`);
    names.add(name);
    if (!/^[0-9a-fA-F]{16}$/.test(options.useCurrentAccount === true ? save.accountId : accountId)) {
      throw new Error(`Could not read the Account ID for ${save.label}. Choose a target account or repair its param.sfo.`);
    }
  }
  if (options.useRemoteOracle !== false) {
    if (targetTitleId || options.replacementKeystone) throw new Error('ReRegion a batch with the local worker.');
    const groups = [];
    for (const save of saves) {
      const scan = await scanWorkspace(save.root, undefined, fsPromises, signal);
      if (scan.error) throw scan.error;
      const metadata = await readChivesFile(scan, path.join(save.root, 'chives.json'));
      const owner = (options.useCurrentAccount === true ? save.accountId : accountId).toLowerCase();
      let bytes = 4096;
      for (const file of scan.files) bytes += (await fsPromises.stat(file.filename)).size + 1024 + Buffer.byteLength(file.filename) * 2;
      const imageBytes = metadata.original_image_size_bytes + 1024;
      const cap = 1024 * 1024 * 1024;
      if (bytes > cap || imageBytes > cap) throw new Error('A save exceeds the hosted batch size limit.');
      let group = groups.at(-1);
      if (!group || group.titleId !== save.titleId || group.owner !== owner || group.saves.length >= 20 ||
          group.bytes + bytes > cap || group.imageBytes + imageBytes > cap) {
        group = { titleId: save.titleId, owner, saves: [], bytes: 0, imageBytes: 0 };
        groups.push(group);
      }
      group.saves.push({ ...save, imageBytes: metadata.original_image_size_bytes });
      group.bytes += bytes;
      group.imageBytes += imageBytes;
    }
    for (const [index, group] of groups.entries()) {
      checkCanceled(signal);
      const manifest = path.join(temporary.directory, `hosted-${index}.json`);
      const input = path.join(temporary.directory, `hosted-${index}.zip`);
      const result = path.join(temporary.directory, `hosted-result-${index}.zip`);
      const normalized = path.join(temporary.directory, `hosted-normalized-${index}.zip`);
      await fsPromises.writeFile(manifest, JSON.stringify({ saves: group.saves }));
      await runZip(options.python, options.resourceRoot, options.workDir, 'hosted-pack', manifest, input, { signal });
      emit('status', { message: `Encrypting batch ${index + 1} of ${groups.length} (${group.saves.length} saves)…` });
      const id = await withRemoteDeadline({ signal, timeoutMs: options.timeoutMs ?? 3600000, operation: 'encrypt' }, async remoteSignal => {
        const created = await createRemoteJob({ ...options, operation: 'encrypt', platform: 'ps5',
          accountId: sfoAccountId(group.owner), inputs: [input], signal: remoteSignal, onUploadProgress: gtmodProgress(emit, 'upload') });
        if (!created.job_id) throw new Error('GarlicSaves did not return a job ID. Check the dashboard before retrying.');
        emit('job', { jobId: created.job_id, operation: 'encrypt' });
        await pollHostedJob(options, created, 'encrypt', remoteSignal, emit);
        await downloadRemoteResult({ ...options, jobId: created.job_id, jobToken: created.job_token || '', output: result, signal: remoteSignal, onProgress: gtmodProgress(emit, 'download') });
        return created.job_id;
      });
      jobIds.push(id);
      await runZip(options.python, options.resourceRoot, options.workDir, 'hosted-result', manifest, result, normalized, { signal });
      results.push(normalized);
    }
    const manifest = path.join(temporary.directory, 'hosted-results.json');
    await fsPromises.writeFile(manifest, JSON.stringify({ archives: results }));
    await publishWorkspaceZip(options, 'hosted-merge', manifest);
    return { operation: 'encrypt', jobIds, output: destination, saveCount: saves.length };
  }
  for (const [index, save] of saves.entries()) {
    checkCanceled(signal);
    const prefix = `Save ${index + 1} of ${saves.length}: ${save.label}`;
    emit('status', { message: `Encrypting ${prefix}` });
    const sender = options.sender ? {
      isDestroyed: () => options.sender.isDestroyed(),
      send(channel, event) {
        if (channel === 'save-editor:event' && event.type === 'error') return;
        if (channel === 'save-editor:event' && ['status', 'log'].includes(event.type)) {
          options.sender.send(channel, { ...event, message: `${prefix} — ${event.message}` });
        } else options.sender.send(channel, event);
      },
    } : undefined;
    const archive = path.join(temporary.directory, `result-${index + 1}.zip`);
    let result;
    try {
      result = await runSaveJob({
        ...options, sender, temporaryStore: temps,
        workspace: save.root, output: archive,
        batchSaveName: save.encryptedName,
        accountId: options.useCurrentAccount === true ? save.accountId : accountId,
        useCurrentAccount: false,
      });
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error;
      throw Object.assign(new Error(`${prefix} — ${error.message}`, { cause: error }), { name: error.name, code: error.code });
    }
    jobIds.push(result.jobId);
    results.push({ archive, titleId: targetTitleId || save.titleId, encryptedName: save.encryptedName });
  }
  checkCanceled(signal);
  emit('status', { message: `Collecting ${saves.length} encrypted saves…` });
  const manifest = path.join(temporary.directory, 'results.json');
  await fsPromises.writeFile(manifest, JSON.stringify({ results }));
  await publishWorkspaceZip(options, 'bundle-results', manifest);
  emit('status', { message: `${saves.length} encrypted saves are ready.` });
  return { operation: 'encrypt', jobIds, output: destination, saveCount: saves.length };
}

// Function = Run Save Job
async function runSaveJob(options, trustedInspection) {
  const {
    sender, serverUrl, workerKey, operation, accountId = '', inputs: selectedInputs = [], workspace: sourceWorkspace,
    output, python, resourceRoot, workDir, platform: requestedPlatform,
    pollIntervalMs = 1000, timeoutMs = 60 * 60 * 1000,
    useRemoteOracle = true, oracleHost, ensureLocalWorker, temporaryStore, signal,
  } = options;
  let workspace = sourceWorkspace;
  let inputs = selectedInputs, platform = requestedPlatform || 'ps5';
  let encryptionScan;
  checkCanceled(signal);
  if (!['decrypt', 'encrypt', 'resign'].includes(operation)) throw new Error('unsupported save operation');
  if (operation !== 'encrypt' && inputs.length) {
    const detected = await inspectInputs(inputs, { python, resourceRoot, workDir, signal, inspection: trustedInspection?.inputInspection });
    inputs = detected.inputs;
    const hinted = titlePlatform(options.titleId);
    if (detected.platform && hinted && detected.platform !== hinted) throw new Error('The save header does not match its Game ID. Check the selected save folder.');
    platform = detected.platform || hinted || platform;
  } else if (operation === 'encrypt' && workspace) {
    encryptionScan = trustedInspection ? inspectionScan(workspace, trustedInspection)
      : await scanWorkspace(workspace, undefined, fsPromises, signal);
    if (encryptionScan.error) throw encryptionScan.error;
    const sfo = await firstWorkspaceSfo(workspace, encryptionScan.sfoCandidates, encryptionScan.sfoInfo, signal);
    if (options.expectedTitleId && sfo.titleId !== options.expectedTitleId) {
      throw new Error('The save’s param.sfo title ID does not match the selected game.');
    }
    platform = titlePlatform(sfo.titleId) || platform;
  }
  const local = useRemoteOracle === false;
  const replacementKeystone = validateReplacementKeystone(options.replacementKeystone);
  if (replacementKeystone && (platform !== 'ps5' || !['encrypt', 'resign'].includes(operation))) {
    throw new Error('A replacement keystone is available when encrypting or resigning a PS5 save.');
  }
  // Function Target Title
  if (options.targetTitleId !== undefined && typeof options.targetTitleId !== 'string') {
    throw new Error('Enter the target PPSA as PPSA followed by five digits.');
  }
  const targetTitleId = (options.targetTitleId || '').trim().toUpperCase();
  if (targetTitleId) {
    if (!/^PPSA\d{5}$/.test(targetTitleId)) throw new Error('Enter the target PPSA as PPSA followed by five digits.');
    if (platform !== 'ps5' || !['encrypt', 'resign'].includes(operation)) {
      throw new Error('Changing the PPSA is available when encrypting or resigning a PS5 save.');
    }
  }
  if (!local && (targetTitleId || replacementKeystone) && (!targetTitleId || !replacementKeystone)) {
    throw new Error('Choose a target PPSA and the destination region\'s PS5 keystone before using GarlicWorker ReRegion.');
  }
  const localHost = String(oracleHost || '').trim();
  if (local) {
    if (!isIP(localHost)) throw new Error('enter a valid local oracle IP in Settings');
    if (!['ps4', 'ps5'].includes(platform)) throw new Error('unsupported local save platform');
    if (typeof ensureLocalWorker !== 'function') throw new Error('the local save helper is not available; restart GarlicTransfer');
  } else if (!String(workerKey || '').trim()) {
    if (sender && !sender.isDestroyed()) sender.send('device:event', { type: 'required' });
    throw new Error('Authorize the app first!');
  }
  const currentBatchAccount = operation === 'encrypt' && options.useCurrentAccount === true;
  if ((operation === 'encrypt' || operation === 'resign') && !currentBatchAccount && !/^[0-9a-fA-F]{16}$/.test(accountId)) {
    throw new Error('enter a 16-digit hexadecimal account ID');
  }
  if (operation !== 'encrypt' && !inputs.length) throw new Error('choose at least one encrypted save file');
  if (operation === 'encrypt' && !workspace) throw new Error('open a decrypted workspace first');
  if (operation !== 'decrypt' && !output) throw new Error('choose where to save the encrypted result');
  if (operation !== 'decrypt') requireWritableFile(output);
  const emit = (type, detail) => {
    if (sender && !sender.isDestroyed()) sender.send('save-editor:event', { type, ...detail });
  };
  emit('status', { message: `Preparing ${operation}…` });
  const temps = temporaryStore || createTemporaryStore();
  const releaseWorkspace = temps.use(workspace);
  let temporary;
  let keepWorkspace = false;
  try {
    // Function = ReRegion Encrypted Save
    if (operation === 'resign' && ((!local && targetTitleId) || replacementKeystone)) {
      const phaseSender = sender ? {
        isDestroyed: () => sender.isDestroyed(),
        send(channel, event) {
          if (channel === 'save-editor:event' && event.type === 'error') return;
          sender.send(channel, event);
        },
      } : undefined;
      const decrypted = await runSaveJob({
        ...options, sender: phaseSender, temporaryStore: temps, operation: 'decrypt', output: undefined,
        targetTitleId: undefined, replacementKeystone: undefined,
      }, trustedInspection);
      try {
        const encrypted = await runSaveJob({
          ...options, sender: phaseSender, temporaryStore: temps, operation: 'encrypt', inputs: [],
          workspace: decrypted.workspace, targetTitleId,
        });
        return { ...encrypted, operation: 'resign' };
      } finally {
        await temps.release(decrypted.temporaryId).catch(error => emit('log', { message: `Temporary cleanup: ${error.message}` }));
      }
    }
    temporary = await temps.create();
    const uploadRoot = temporary.directory;
    const resultPath = operation === 'decrypt' ? path.join(uploadRoot, 'decrypted.zip') : path.resolve(output);
    if (operation === 'encrypt') {
      const scan = encryptionScan;
      if (scan.error) throw scan.error;
      const { saves, batchError } = await workspaceMetadata(scan, platform === 'ps5', signal);
      if (batchError) throw new Error(batchError);
      checkCanceled(signal);
      if (saves.length > 1) {
        // Hosted PS5 encryption uses bounded compatible batches.
        if (!local && platform === 'ps4') throw new Error('Publish these PS4 saves from LocalFolder or encrypt them one at a time.');
        if (!local && targetTitleId) throw new Error('ReRegion a batch with the local worker, or encrypt the saves one at a time.');
        if (options.singleSaveOnly) throw new Error('Export multiple saves as a new ZIP.');
        return await runBatchSaveJob({ ...options, useRemoteOracle: !local, targetTitleId }, saves, temporary, temps, emit);
      }
      if (!/^[0-9a-fA-F]{16}$/.test(accountId)) throw new Error('enter a 16-digit hexadecimal account ID');
      if (replacementKeystone || (!local && targetTitleId)) {
        workspace = await prepareRegionWorkspace(workspace, path.join(uploadRoot, 'region-workspace'), {
          targetTitleId, replacementKeystone: options.replacementKeystone, signal, sourceScan: scan,
        });
      }
    }
    let jobId;
    if (local) {
      // Function Local Save Job
      emit('status', { message: 'Preparing local save files…' });
      const inputArchive = path.join(uploadRoot, 'local-input.zip');
      if (operation === 'encrypt') {
        await runZip(python, resourceRoot, workDir, 'local-pack', workspace, inputArchive, { signal });
      } else {
        await runZip(python, resourceRoot, workDir, 'local-inputs', inputArchive, ...inputs, { signal });
      }
      checkCanceled(signal);
      emit('status', { message: 'Connecting to the local PS5 save helper…' });
      await waitForSave(ensureLocalWorker(localHost), signal);
      checkCanceled(signal);
      // The local PS4 worker converts the canonical account ID itself.
      const params = operation === 'decrypt' ? { include_sce_sys: true }
        : { account_id: platform === 'ps4' ? accountId : sfoAccountId(accountId) };
      if (options.batchSaveName) params.savename = options.batchSaveName;
      if (targetTitleId) params.target_title_id = targetTitleId;
      const completed = await runLocalWorkerJob({
        host: localHost, operation, platform, params, inputArchive, resultPath, timeoutMs, signal,
        onLog: (message) => emit('log', { message }),
        onStatus: (message) => emit('status', { message: `${operation}: ${message}` }),
      });
      jobId = completed.jobId;
      emit('job', { jobId, operation });
    } else {
      let uploadInputs = inputs;
      if (operation === 'encrypt') {
        const archive = path.join(uploadRoot, 'workspace.zip');
        await runZip(python, resourceRoot, workDir, 'pack', workspace, archive, { signal });
        uploadInputs = [archive];
      }
      await withRemoteDeadline({ signal, timeoutMs, operation }, async remoteSignal => {
        emit('status', { message: `Uploading ${operation === 'decrypt' ? 'encrypted save' : 'save files'}…` });
        const created = await createRemoteJob({
          serverUrl, workerKey, proxyUrl: options.proxyUrl, operation,
          accountId: operation === 'decrypt' ? '' : sfoAccountId(accountId),
          inputs: uploadInputs, platform, signal: remoteSignal, onUploadProgress: gtmodProgress(emit, 'upload'),
        });
        jobId = created.job_id;
        const jobToken = created.job_token || '';
        if (!jobId) throw new Error('GarlicSaves did not return a job ID');
        emit('job', { jobId, operation });
        await pollHostedJob({ ...options, pollIntervalMs }, created, operation, remoteSignal, emit);
        emit('status', { message: 'Downloading the result…' });
        await downloadRemoteResult({ serverUrl, workerKey, proxyUrl: options.proxyUrl, jobId, jobToken, output: resultPath, signal: remoteSignal, onProgress: gtmodProgress(emit, 'download') });
      });
    }
    if (operation === 'decrypt') {
      checkCanceled(signal);
      const workspaceRoot = path.join(uploadRoot, 'workspace');
      await runZip(python, resourceRoot, workDir, 'extract', resultPath, workspaceRoot, { signal });
      emit('status', { message: 'Decrypted save is ready to edit.' });
      const info = await workspaceInfo(workspaceRoot, undefined, options.titleName, signal);
      if (info.platform && info.platform !== platform) throw new Error('The decrypted save platform does not match the selected encrypted save.');
      info.platform = platform;
      checkCanceled(signal);
      await fsPromises.rm(path.join(uploadRoot, 'local-input.zip'), { force: true });
      const result = { operation, platform, jobId, workspace: workspaceRoot, info, temporaryId: temporary.id };
      if (options.retainDecryptedArchive !== false) result.archivePath = resultPath;
      else await fsPromises.unlink(resultPath);
      keepWorkspace = true;
      return result;
    }
    emit('status', { message: `${operation === 'resign' ? 'Resigned' : 'Encrypted'} save is ready.` });
    return { operation, platform, jobId, output: resultPath };
  } catch (error) {
    if (signal?.aborted && error?.name !== 'TimeoutError') error = cancellationError();
    emit('error', { message: error.message });
    throw error;
  } finally {
    if (temporary && !keepWorkspace) await temps.release(temporary.id).catch(error => emit('log', { message: `Temporary cleanup: ${error.message}` }));
    await releaseWorkspace().catch(error => emit('log', { message: `Workspace cleanup: ${error.message}` }));
    if (!temporaryStore && !temps.records.size) temporaryStores.delete(temps);
  }
}

// Function = Encrypted Name
function requireEncryptedName(filename) {
  if (typeof filename !== 'string' || !filename || Buffer.byteLength(filename) > 255
      || filename.startsWith('.') || /[\\/<>:"|?*\x00-\x1f]|[. ]$/.test(filename)
      || /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) {
    throw new Error('The save has an invalid encrypted filename.');
  }
}

// Function = LocalFolder Plan
async function planLocalFolderSaves(workspace, options, signal) {
  const scan = await scanWorkspace(workspace, undefined, fsPromises, signal);
  if (scan.error) throw scan.error;
  const candidates = [...new Set(scan.sfoCandidates.filter(filename => path.basename(filename) === 'param.sfo'
    && path.basename(path.dirname(filename)) === 'sce_sys').map(filename => path.dirname(path.dirname(filename))))];
  if (!candidates.length) throw new Error('The decrypted save has no sce_sys/param.sfo Game ID.');
  if (candidates.some(root => candidates.some(other => root !== other && root.startsWith(other + path.sep)))) {
    throw new Error('Decrypted save folders overlap. Keep each save in its own folder before publishing.');
  }
  const planned = [];
  for (const root of candidates) {
    const sfo = await readSfoFile(path.join(root, 'sce_sys', 'param.sfo'), scan.sfoInfo);
    const platform = titlePlatform(sfo.titleId);
    if (!platform) throw new Error('The decrypted param.sfo needs a valid PPSA/CUSA Game ID.');
    const accountId = options.useCurrentAccount === true ? sfo.accountId : options.accountId;
    if (!/^[0-9a-f]{16}$/i.test(accountId || '') || /^0+$/.test(accountId)) throw new Error('Choose a valid 16-digit target Account ID.');
    let filename = candidates.length === 1 && !/\.zip$/i.test(options.filename) ? options.filename : path.basename(root);
    try {
      const metadata = await readChivesFile(scan, path.join(root, 'chives.json'));
      if (metadata.encrypted_name) filename = metadata.encrypted_name;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    requireEncryptedName(filename);
    planned.push({ root, platform, accountId, titleId: options.targetTitleId || sfo.titleId, filename });
  }
  if (new Set(planned.map(save => save.platform)).size !== 1) throw new Error('This workspace mixes PS4 and PS5 saves. Process each platform separately.');
  if (new Set(planned.map(save => `${save.accountId}/${save.titleId}/${save.filename}`.toLowerCase())).size !== planned.length) {
    throw new Error('The resigned saves would have duplicate filenames in the same game folder. Process them separately.');
  }
  return planned;
}

// Function = Register Save Editor
function registerSaveEditor({ guidedSaves, ipcMain, app, dialog, shell, python, resourceRoot, workDir, pcStore, storageAccess = action => action(), localFolder,
  requireLocalFolderAvailable, ensureLocalWorker, titleName, requireStableNetwork }) {
  const temporaryStore = createTemporaryStore(app.getPath('temp'));

  // Function = Release Job Files
  async function releaseJobFiles(event, cleanup) {
    try { await cleanup(); }
    catch (error) {
      const sender = event?.sender;
      if (sender && !sender.isDestroyed?.()) sender.send('save-editor:event', { type: 'log', message: `Temporary cleanup: ${error.message}` });
    }
  }

  // Function Workspace Use
  async function useWorkspace(event, selected, action) {
    const release = temporaryStore.use(selected);
    try { return await action(); }
    finally { await releaseJobFiles(event, release); }
  }
  ipcMain.handle('save-editor:release-temporary', (event, id) => {
    const resigned = preparedResigns.get(id) || decryptedResults.get(id);
    if (resigned) return resigned.sender === event.sender && resigned.release();
    const record = externalWorkspaces.get(id);
    if (!record) return temporaryStore.release(id);
    return record.sender === event.sender && record.release();
  });
  ipcMain.handle('save-editor:choose-input', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: i18n.t('All files'), extensions: ['*'] }],
    });
    return result.canceled ? [] : result.filePaths;
  });
  // Function = Choose Region Keystone
  ipcMain.handle('save-editor:choose-keystone', async () => {
    const result = await dialog.showOpenDialog({ title: i18n.t("Choose the destination region's PS5 keystone"), properties: ['openFile'] });
    return result.canceled || !result.filePaths[0] ? null : readRegionKeystone(result.filePaths[0]);
  });
  ipcMain.handle('save-editor:read-keystone', (_event, filename) => readRegionKeystone(filename));
  ipcMain.handle('save-editor:choose-workspace', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return result.canceled ? null : workspaceInfo(result.filePaths[0], undefined, titleName);
  });
  ipcMain.handle('save-editor:choose-output', async (_event, defaultPath) => {
    const result = await dialog.showSaveDialog({ defaultPath });
    return result.canceled ? null : result.filePath;
  });
  ipcMain.handle('save-editor:local-file', async (_event, { assets, entryId, filename, localSource, storageRoot }) => {
    if (localSource === 'localfolder') {
      if (!localFolder) throw new Error('LocalFolder is unavailable. Restart GarlicTransfer.');
      return storageAccess(() => localFolder.inputs(entryId, filename), entryId, storageRoot);
    }
    if (localSource === 'pc') {
      if (!pcStore) throw new Error('Choose Save storage first.');
      return storageAccess(() => pcStore.inputs(entryId, filename), entryId, storageRoot);
    }
    const selected = localSaveFile(assets, entryId, filename);
    const paths = [selected];
    // PS4 sealed key: export naming (<NAME> + <NAME>.bin) or the console's own
    // naming kept by Data Transfer (sdimg_<NAME> + <NAME>.bin). Same order as
    // the worker's find_ps4_companion_bin.
    const stem = path.basename(selected).replace(/^sdimg_/, '');
    const entry = consoleManifest(assets) ? readManifestEntry(assets, entryId) : null;
    const key = [`${selected}.bin`, path.join(path.dirname(selected), `${stem}.bin`)]
      .find(candidate => {
        if (entry && !entry.files.some(file => file.file === path.basename(candidate))) return false;
        if (!fs.existsSync(candidate)) return false;
        if (entry) localSaveFile(assets, entryId, path.basename(candidate));
        return true;
      });
    if (key) paths.push(key);
    return paths;
  });
  ipcMain.handle('save-editor:info', (event, root) => useWorkspace(event, root, () => workspaceInfo(root, undefined, titleName)));
  ipcMain.handle('save-editor:read', (event, { root, path: relative }) => useWorkspace(event, root, () => readWorkspaceFile(root, relative)));
  ipcMain.handle('save-editor:write', (event, { root, path: relative, data }) => useWorkspace(event, root, () => writeWorkspaceFile(root, relative, data, titleName)));
  ipcMain.handle('save-editor:read-page', (event, options) => useWorkspace(event, options.root, () => readWorkspacePage(options)));
  ipcMain.handle('save-editor:ask-assistant', (event, { root, path: relative, question, game }) =>
    useWorkspace(event, root, async () => {
      const sample = await readWorkspacePage({ root, path: relative, offset: 0, length: SAMPLE_BYTES });
      return askSaveAssistant({
        question, game, filename: path.win32.basename(relative),
        size: sample.size, bytes: Buffer.from(sample.data, 'base64'),
      });
    }));
  ipcMain.handle('save-editor:wilds-inventory', (event, { root, path: relative }) =>
    useWorkspace(event, root, async () => {
      if (path.win32.basename(relative).toLowerCase() !== 'data001slot.bin') throw new Error('Select data001Slot.bin.');
      const length = 1024 * 1024;
      const first = await readWorkspacePage({ root, path: relative, offset: 0, length });
      if (first.size > MAX_EDITOR_BYTES) throw new Error('The Wilds save exceeds the inventory reader size limit.');
      const chunks = [Buffer.from(first.data, 'base64')];
      for (let offset = length; offset < first.size; offset += length) {
        const page = await readWorkspacePage({ root, path: relative, offset, length, version: first.version });
        chunks.push(Buffer.from(page.data, 'base64'));
      }
      return readWildsInventory(Buffer.concat(chunks));
    }));
  ipcMain.handle('save-editor:write-pages', (event, options) => useWorkspace(event, options.root, () => writeWorkspacePages(options, titleName)));
  ipcMain.handle('save-editor:add', (event, { root }) => useWorkspace(event, root, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
    if (result.canceled) return null;
    return addWorkspaceFiles(root, result.filePaths, () => workspaceInfo(root, undefined, titleName));
  }));
  // Function File Replacement
  ipcMain.handle('save-editor:replace', (event, { root, path: relative }) => useWorkspace(event, root, async () => {
    const target = await prepareWorkspaceReplacement(root, relative);
    const result = await dialog.showOpenDialog({
      title: i18n.t`Replace ${path.basename(target.selected)}`,
      properties: ['openFile'],
    });
    if (result.canceled) return null;
    if (!Array.isArray(result.filePaths) || result.filePaths.length !== 1) throw new Error('choose one replacement file');
    return replaceWorkspaceFile(target, result.filePaths[0], ignored => workspaceInfo(target.root, ignored, titleName));
  }));
  ipcMain.handle('save-editor:replace-with-file', (event, { root, path: relative, filePath }) => useWorkspace(event, root, async () => {
    const target = await prepareWorkspaceReplacement(root, relative);
    const confirmation = await dialog.showMessageBox({
      type: 'question',
      title: 'GarlicTransfer',
      message: i18n.t`Do you want to replace ${path.basename(target.selected)}?`,
      buttons: [i18n.t('No'), i18n.t('Yes')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (confirmation.response !== 1) return null;
    if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('choose one replacement file');
    return replaceWorkspaceFile(target, filePath, ignored => workspaceInfo(target.root, ignored, titleName));
  }));
  ipcMain.handle('save-editor:delete', (event, { root, path: relative }) => useWorkspace(event, root, async () => {
    const selected = resolveInside(root, relative);
    requireWritableFile(selected);
    if (protectedFile(path.relative(root, selected))) throw new Error('metadata required to rebuild the save cannot be deleted');
    await fsPromises.unlink(selected);
    return workspaceInfo(root, undefined, titleName);
  }));
  // Function = Export Workspace File
  function exportWorkspaceFile(event, { root, path: relative }) {
    return useWorkspace(event, root, async () => {
      const result = await dialog.showSaveDialog({ defaultPath: path.basename(relative) });
      if (result.canceled) return null;
      const target = await requireExportPath(result.filePath);
      await checkExportDestination(target, root);
      await fsPromises.copyFile(resolveInside(root, relative), target);
      return result.filePath;
    });
  }
  ipcMain.handle('save-editor:download-file', exportWorkspaceFile);
  // Function = Export Decrypted ZIP
  function exportDecryptedZip(event, temporaryId) {
    return saveOperation(event, signal => {
      const record = decryptedResults.get(temporaryId);
      if (!record || record.sender !== event.sender || record.closed) throw new Error(i18n.t('This decrypted save result is no longer available.'));
      return useWorkspace(event, record.workspace, async () => {
        record.finishing = activeJob;
        try {
          const result = await waitForSave(dialog.showSaveDialog({ defaultPath: record.defaultName }), signal);
          if (result.canceled || !result.filePath) return null;
          await requireExportPath(result.filePath);
          return await exportResignedResult(record, result.filePath, signal);
        } finally { record.finishing = null; }
      });
    });
  }
  ipcMain.handle('save-editor:export-decrypted', exportDecryptedZip);

  // Function = Download Archive
  function downloadArchive(event, { archivePath }) {
    return useWorkspace(event, archivePath, async () => {
      const external = [...externalWorkspaces.values()].some(record => record.workspace === archivePath && record.sender === event.sender);
      const info = external ? await workspaceInfo(archivePath, undefined, titleName) : null;
      const defaultPath = external ? archiveFileName(info.gameName, info.titleId, 'decrypt') : path.basename(archivePath);
      const result = await dialog.showSaveDialog({ defaultPath });
      if (result.canceled) return null;
      await requireExportPath(result.filePath);
      await checkExportDestination(result.filePath);
      if (external) {
        await publishWorkspaceZip({ output: result.filePath, workspace: archivePath, python, resourceRoot, workDir }, 'pack', archivePath);
      } else {
        await fsPromises.copyFile(archivePath, result.filePath);
      }
      return result.filePath;
    });
  }
  ipcMain.handle('save-editor:download-archive', downloadArchive);
  ipcMain.handle('save-editor:show', (_event, selected) => shell.showItemInFolder(selected));
  ipcMain.handle('save-editor:backup-local', async (_event, { assets, entryId, filename, localSource, storageRoot }) => {
    if (localSource === 'localfolder') {
      if (!localFolder) throw new Error('LocalFolder is unavailable. Restart GarlicTransfer.');
      return storageAccess(() => localFolder.backup(entryId, filename), entryId, storageRoot);
    }
    if (localSource === 'pc') {
      if (!pcStore) throw new Error('Choose Save storage first.');
      return storageAccess(() => pcStore.backup(entryId, filename), entryId, storageRoot);
    }
    const selected = localSaveFile(assets, entryId, filename);
    const backupDirectory = otherDataPath(assets, 'Backups', String(entryId));
    await fsPromises.mkdir(backupDirectory, { recursive: true });
    const backup = path.join(backupDirectory, `${filename}.backup-${Date.now()}`);
    await fsPromises.copyFile(selected, backup);
    return backup;
  });
  // Function Save Operation
  async function saveOperation(event, action) {
    if (jobsClosing) throw new Error('GarlicTransfer is closing.');
    requireStableNetwork?.();
    if (activeJob) throw new Error('another save operation is already running');
    const controller = new AbortController();
    let completed;
    const done = new Promise(resolve => { completed = resolve; });
    const job = { controller, done, sender: event.sender };
    activeJob = job;
    try { return await action(controller.signal); }
    finally {
      if (activeJob === job) activeJob = null;
      completed();
    }
  }

  if (guidedSaves) ipcMain.handle('guided:prepare', (event, options) => saveOperation(event, signal =>
    guidedSaves.prepare(options, {
      signal, python, resourceRoot, workDir, runZip, runSaveJob, readEncryptedResult, titleName, temporaryStore,
      sender: {
        isDestroyed: () => event.sender.isDestroyed(),
        send(channel, detail) { event.sender.send(channel === 'save-editor:event' ? 'guided:event' : channel, detail); },
      },
    })));
  // Function Save Cancel
  ipcMain.handle('save-editor:cancel', async event => {
    const job = activeJob;
    if (!job || (job.sender && event?.sender && job.sender !== event.sender)) return false;
    job.controller.abort();
    await job.done;
    return true;
  });

  ipcMain.handle('save-editor:encrypt-local', (event, options) => saveOperation(event, async signal => {
    let replacement;
    let retained = false;
    try {
      checkCanceled(signal);
      replacement = await temporaryStore.create('replacement-');
      const output = path.join(replacement.directory, 'encrypted.zip');
      const result = await runSaveJob({
        ...options, operation: 'encrypt', output, singleSaveOnly: true,
        sender: event.sender, python, resourceRoot, workDir,
        ensureLocalWorker, temporaryStore, signal, titleName,
      });
      const imageRoot = path.join(replacement.directory, 'image');
      await runZip(python, resourceRoot, workDir, 'extract', output, imageRoot, { signal });
      const { image } = await readEncryptedResult(imageRoot, result.platform, signal);
      retained = true;
      return { ...result, output: image, archivePath: output, temporaryId: replacement.id };
    } finally {
      if (replacement && !retained) await temporaryStore.release(replacement.id).catch(() => {});
    }
  }));
  // Function = Worker Options
  function jobOptions(event, options, signal) {
    return { ...options, sender: event.sender, python, resourceRoot, workDir,
      ensureLocalWorker, temporaryStore, signal, titleName };
  }

  // Function = Selection Key
  function selectionKey(entryId, filename) { return JSON.stringify([String(entryId), filename]); }

  // Function = Save Selection
  async function inspectSaveSelection(options, paths, signal, crypto = false) {
    if (!pcStore || !['pc', 'localfolder'].includes(options?.localSource)) throw new Error('Choose saves from Save storage.');
    if (typeof options.storageRoot !== 'string' || !options.storageRoot) throw new Error('Refresh Save storage before using the selected saves.');
    const source = options.localSource === 'localfolder' ? localFolder : pcStore;
    if (!source) throw new Error('LocalFolder is unavailable. Restart GarlicTransfer.');
    const grouped = options.files !== undefined;
    const descriptors = grouped ? options.files : [{ entryId: options.entryId, filename: options.filename }];
    if (!Array.isArray(descriptors) || !descriptors.length || descriptors.some(item => !item || typeof item.filename !== 'string'
        || !['string', 'number'].includes(typeof item.entryId))) throw new Error('Choose the saves in one game folder.');
    const keys = descriptors.map(item => selectionKey(item.entryId, item.filename));
    const keySet = new Set(keys);
    if (keySet.size !== keys.length) throw new Error('A save was selected more than once.');
    const context = { titles: new Map(), children: new Map(), inspection: createInspectionContext({ signal }) };
    const scope = grouped ? options.scope : null;
    if (grouped) {
      if (!scope || typeof scope.owner !== 'string' || typeof scope.titleId !== 'string'
          || !['ps4', 'ps5', 'other'].includes(scope.platform)
          || scope.titleId && !/^(?:PPSA|CUSA)\d{5}$/.test(scope.titleId)) throw new Error('Refresh the game folder before using its actions.');
      if (!keySet.has(selectionKey(options.entryId, options.filename))) throw new Error('The selected game folder changed. Refresh the library.');
      let entries;
      if (options.localSource === 'pc') {
        const title = await pcStore.selectedTitle(options.entryId);
        context.titles.set(String(options.entryId), title);
        entries = [title.record.entry];
      } else entries = (await localFolder.inventory(paths.libraryRoot, { signal, inspection: context.inspection })).entries;
      const members = entries.filter(entry => {
        const titleId = titlePlatform(entry.titleId || entry.title) ? String(entry.titleId || entry.title).toUpperCase() : '';
        const platform = entry.platform || titlePlatform(titleId) || 'other';
        return String(entry.owner).toLowerCase() === scope.owner.toLowerCase() && titleId === scope.titleId && platform === scope.platform;
      }).flatMap(entry => entry.files.map(file => selectionKey(entry.id, file.file)));
      if (members.length !== keys.length || members.some(key => !keySet.has(key))) {
        throw new Error('The saves in this game folder changed. Refresh the library and try again.');
      }
    }
    const selections = [], originals = new Map();
    for (const item of descriptors) {
      checkCanceled(signal);
      const selected = await source.selection(item.entryId, item.filename, context);
      const inspection = crypto ? await inspectInputs(selected.inputs, {
        python, resourceRoot, workDir, signal, inspection: context.inspection,
      }) : null;
      if (inspection && (!inspection.saveCount || !['ps4', 'ps5'].includes(inspection.platform)
          || scope && inspection.platform !== scope.platform)) throw new Error('This game folder contains unsupported or mismatched save files. Process them separately.');
      if (inspection && (inspection.saveCount > 64 || new Set(inspection.saveNames.map(name => name.toLowerCase())).size !== inspection.saveCount)) {
        throw new Error('This save ZIP exceeds the worker batch limit or repeats save filenames. Split it before processing.');
      }
      selections.push({ ...selected, descriptor: item, inspection });
      for (const filename of selected.inputs) {
        const requested = path.resolve(filename);
        if (!originals.has(requested)) originals.set(requested, { path: requested, realPath: await fsPromises.realpath(requested),
          identity: await fsPromises.lstat(requested, { bigint: true }) });
      }
    }
    const platforms = new Set(selections.map(selected => selected.inspection?.platform).filter(Boolean));
    if (platforms.size > 1) throw new Error('This selection mixes PS4 and PS5 saves. Process each platform separately.');
    return { selections, originals: [...originals.values()], scope, grouped, inputInspection: context.inspection,
      platform: [...platforms][0] || scope?.platform || titlePlatform(selections[0].record.entry.title),
      saveCount: selections.reduce((sum, selected) => sum + (selected.inspection?.saveCount || 1), 0) };
  }

  // Function = Selection Snapshot
  async function checkSelectionSnapshot(originals) {
    for (const original of originals) {
      const current = await fsPromises.lstat(original.path, { bigint: true });
      const before = original.identity;
      if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino || current.size !== before.size
          || current.mtimeNs !== before.mtimeNs || current.ctimeNs !== before.ctimeNs) {
        throw new Error('A selected save changed while processing. Refresh the library and try again.');
      }
    }
  }

  // Function = Decrypted Selection
  async function checkDecryptedSelection(result, names, scope, signal) {
    const scan = await scanWorkspace(result.workspace, undefined, fsPromises, signal);
    if (scan.error) throw scan.error;
    const candidates = scan.sfoCandidates.filter(filename => path.basename(filename) === 'param.sfo' && path.basename(path.dirname(filename)) === 'sce_sys');
    if (candidates.length !== names.length) throw new Error('The worker did not decrypt every selected save. No partial result was published.');
    const expected = new Set(names.map(name => name.toLowerCase())), found = new Set();
    const roots = candidates.map(filename => path.dirname(path.dirname(filename)));
    if (roots.some(root => roots.some(other => root !== other && root.startsWith(other + path.sep)))) {
      throw new Error('The worker returned overlapping decrypted save folders.');
    }
    for (const filename of candidates) {
      const sfo = await readSfoFile(filename, scan.sfoInfo);
      if (scope?.titleId && sfo.titleId !== scope.titleId) throw new Error('A decrypted save belongs to a different Game ID than this game folder.');
      if (scope?.platform && titlePlatform(sfo.titleId) !== scope.platform) throw new Error('A decrypted save platform does not match this game folder.');
      if (names.length > 1) {
        const root = path.dirname(path.dirname(filename));
        let name = path.basename(root);
        try { name = (await readChivesFile(scan, path.join(root, 'chives.json'))).encrypted_name || name; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (!expected.has(name.toLowerCase()) || found.has(name.toLowerCase())) throw new Error('The worker returned mismatched or duplicate decrypted saves.');
        found.add(name.toLowerCase());
      }
    }
  }

  // Function = Decrypt Selected Saves
  async function decryptSelectedSaves(event, options, selected, signal) {
    const chunks = [];
    let count = 0;
    for (const save of selected.selections) {
      if (options.localSource !== 'pc' || !chunks.length || count + save.inspection.saveCount > 64) {
        chunks.push([]);
        count = 0;
      }
      chunks[chunks.length - 1].push(save);
      count += save.inspection.saveCount;
    }
    const outputs = [];
    let combined, kept;
    try {
      for (const [index, chunk] of chunks.entries()) {
        checkCanceled(signal);
        if (!event.sender.isDestroyed?.()) event.sender.send('save-editor:event', { type: 'status', message: `Decrypting save group ${index + 1} of ${chunks.length}…` });
        const names = chunk.flatMap(save => save.inspection.saveNames);
        const result = await runSaveJob(jobOptions(event, { ...options, operation: 'decrypt',
          inputs: [...new Set(chunk.flatMap(save => save.inputs))], platform: selected.platform,
          workspace: undefined, output: undefined, targetTitleId: undefined, replacementKeystone: undefined,
          titleId: selected.scope?.titleId || undefined, retainDecryptedArchive: false,
        }, signal), { inputInspection: selected.inputInspection });
        outputs.push({ result, names });
        await checkDecryptedSelection(result, names, selected.scope, signal);
      }
      await checkSelectionSnapshot(selected.originals);
      if (outputs.length === 1) { kept = outputs[0].result.temporaryId; return outputs[0].result; }
      combined = await temporaryStore.create('decrypted-group-');
      const workspace = path.join(combined.directory, 'workspace');
      await fsPromises.mkdir(workspace);
      for (const [index, { result, names }] of outputs.entries()) {
        let destination = path.join(workspace, `source-${index + 1}`);
        if (names.length === 1 && await fsPromises.lstat(path.join(result.workspace, 'sce_sys', 'param.sfo')).catch(() => null)) {
          requireEncryptedName(names[0]);
          destination = path.join(destination, names[0]);
        }
        await fsPromises.cp(result.workspace, destination, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true });
        checkCanceled(signal);
      }
      const info = await workspaceInfo(workspace, undefined, titleName, signal);
      const result = { operation: 'decrypt', platform: selected.platform, workspace, info, temporaryId: combined.id };
      kept = combined.id;
      return result;
    } finally {
      for (const { result } of outputs) if (result.temporaryId !== kept) {
        await releaseJobFiles(event, () => temporaryStore.release(result.temporaryId));
      }
      if (combined && combined.id !== kept) await releaseJobFiles(event, () => temporaryStore.release(combined.id));
    }
  }

  // Function = LocalFolder Results
  async function localFolderResults(event, options, planned, temp, signal) {
    const files = [], archives = [];
    for (const [index, save] of planned.entries()) {
      const output = path.join(temp.directory, `result-${index}.zip`);
      await runSaveJob(jobOptions(event, {
        ...options, operation: 'encrypt', platform: save.platform, workspace: save.root,
        output, accountId: save.accountId, useCurrentAccount: false, batchSaveName: save.filename,
      }, signal));
      const directory = path.join(temp.directory, `images-${index}`);
      await runZip(python, resourceRoot, workDir, 'extract', output, directory, { signal });
      const { image, companion } = await readEncryptedResult(directory, save.platform, signal);
      const file = { source: image, titleId: save.titleId, accountId: save.accountId, filename: save.filename };
      if (companion) {
        file.companion = { source: companion, filename: `${save.filename.replace(/^sdimg_/i, '')}.bin` };
      }
      files.push(file);
      archives.push(output);
    }
    return { files, archives };
  }

  // Function = Resign Result
  function resignedResult(event, id) {
    const record = typeof id === 'string' ? preparedResigns.get(id) : null;
    if (!record || record.sender !== event.sender || record.closed) throw new Error('The resigned save is no longer available. Run Resign again.');
    return record;
  }

  // Function = Keep Save Result
  function keepOwnedResult(registry, event, temp, details) {
    const sender = event.sender;
    const record = { ...details, sender, directory: temp.directory, temporaryId: temp.id, closed: false, finishing: null };
    const closed = () => { record.release().catch(warnTemporaryCleanup); };
    record.release = async (cancel = true) => {
      record.closed = true;
      if (cancel && record.finishing && activeJob === record.finishing) activeJob.controller.abort();
      sender.removeListener?.('destroyed', closed);
      await temporaryStore.release(temp.id);
      if (registry.get(temp.id) === record) registry.delete(temp.id);
      return true;
    };
    registry.set(temp.id, record);
    sender.once?.('destroyed', closed);
    return record;
  }

  // Function = Resign Archive
  async function resignArchive(record, signal) {
    if (record.archive) return record.archive;
    record.exportFiles ||= new Map();
    const results = [];
    for (const [index, file] of record.files.entries()) {
      requireEncryptedName(file.filename);
      const folder = path.join(record.directory, `export-${index}`);
      await fsPromises.mkdir(folder, { recursive: true });
      const inputs = [];
      for (const item of [file, file.companion].filter(Boolean)) {
        const target = path.join(folder, item.filename);
        const previous = record.exportFiles.get(target);
        if (previous) {
          const current = await fsPromises.lstat(target, { bigint: true });
          if (!current.isFile() || current.dev !== previous.dev || current.ino !== previous.ino
              || current.size !== previous.size || current.mtimeNs !== previous.mtimeNs || current.ctimeNs !== previous.ctimeNs) {
            throw new Error('The prepared resigned save changed. Run Resign again.');
          }
        } else {
          try { await fsPromises.link(item.source, target); }
          catch (error) {
            if (!['EPERM', 'EXDEV', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP'].includes(error.code)) throw error;
            await fsPromises.copyFile(item.source, target, fs.constants.COPYFILE_EXCL);
          }
          record.exportFiles.set(target, await fsPromises.lstat(target, { bigint: true }));
        }
        inputs.push(target);
      }
      const archive = path.join(record.directory, `export-${index}.zip`);
      await runZip(python, resourceRoot, workDir, 'local-inputs', archive, ...inputs, { signal });
      results.push({ archive, titleId: file.titleId, encryptedName: file.filename });
    }
    const manifest = path.join(record.directory, 'export-results.json');
    await fsPromises.writeFile(manifest, JSON.stringify({ results }));
    const output = path.join(record.directory, 'resigned-saves.zip');
    await runZip(python, resourceRoot, workDir, 'bundle-results', manifest, output, { signal });
    record.archive = output;
    return output;
  }

  // Function = Protect Original Save
  async function checkResignExport(record, destination) {
    const requested = path.resolve(destination);
    const selected = await fsPromises.realpath(destination).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return requested;
    });
    const current = await fsPromises.lstat(destination, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (current && (!current.isFile() || current.isSymbolicLink())) throw new Error('Choose a regular ZIP file destination.');
    for (const original of record.originals) {
      const fresh = await fsPromises.stat(original.path, { bigint: true }).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (requested === original.path || selected === original.realPath
          || (current && [original.identity, fresh].some(value => value && value.dev === current.dev && value.ino === current.ino))) {
        throw new Error('Export the ZIP separately from the original save.');
      }
    }
    return current;
  }

  // Function = Export ZIP
  async function exportResignedResult(record, destination, signal) {
    const target = await batchOutputPath(destination, record.directory, true);
    requireWritableFile(target);
    await checkExportDestination(target);
    const before = await checkResignExport(record, target);
    const stage = await fsPromises.mkdtemp(path.join(path.dirname(target), '.garlic-resign-'));
    try {
      const output = path.join(stage, 'result.zip');
      if (record.workspace) {
        await runZip(python, resourceRoot, workDir, 'pack', record.workspace, output, { signal });
      } else {
        const archive = await resignArchive(record, signal);
        await fsPromises.copyFile(archive, output, fs.constants.COPYFILE_EXCL);
      }
      const file = await fsPromises.open(output, 'r+');
      try { await file.sync(); } finally { await file.close(); }
      checkCanceled(signal);
      const after = await checkResignExport(record, target);
      if (Boolean(before) !== Boolean(after) || before && (before.dev !== after.dev || before.ino !== after.ino
          || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs)) {
        throw new Error('The export destination changed. Choose it again.');
      }
      await fsPromises.rename(output, target);
      return target;
    } finally { await releaseJobFiles({ sender: record.sender }, () => fsPromises.rm(stage, { recursive: true, force: true })); }
  }

  // Function = Decrypt Game Selection
  ipcMain.handle('save-editor:decrypt-selection', (event, options) => saveOperation(event, signal => storageAccess(async function openGameWorkspace(paths) {
    const selected = await inspectSaveSelection(options, paths, signal, true);
    let result, retained = false;
    try {
      result = await decryptSelectedSaves(event, options, selected, signal);
      checkCanceled(signal);
      if (event.sender.isDestroyed?.()) throw cancellationError();
      keepOwnedResult(decryptedResults, event, { id: result.temporaryId, directory: path.dirname(result.workspace) }, {
        originals: selected.originals, workspace: result.workspace,
        defaultName: archiveFileName(titleName(selected.scope?.titleId), selected.scope?.titleId, 'decrypt'),
      });
      retained = true;
      return { ...result, saveCount: selected.saveCount };
    } finally {
      if (result && !retained) await releaseJobFiles(event, () => temporaryStore.release(result.temporaryId));
    }
  }, options?.entryId, options?.storageRoot)));

  // Function = Export Original Selection
  ipcMain.handle('save-editor:export-original-selection', (event, options) => saveOperation(event, signal => storageAccess(async paths => {
    const selected = await inspectSaveSelection(options, paths, signal);
    const names = selected.originals.map(file => path.basename(file.path).toLowerCase());
    if (new Set(names).size !== names.length) throw new Error('These saves have duplicate original filenames. Export them separately.');
    const chosen = await waitForSave(dialog.showSaveDialog({ defaultPath: archiveFileName(titleName(selected.scope?.titleId), selected.scope?.titleId, 'encrypt'),
      filters: [{ name: i18n.t('ZIP files'), extensions: ['zip'] }] }), signal);
    if (chosen.canceled || !chosen.filePath) return { canceled: true };
    const temp = await temporaryStore.create('original-export-');
    try {
      const archive = path.join(temp.directory, 'originals.zip');
      const record = { directory: temp.directory, originals: selected.originals, archive, sender: event.sender };
      await checkResignExport(record, chosen.filePath);
      await checkSelectionSnapshot(selected.originals);
      await runZip(python, resourceRoot, workDir, 'original-inputs', archive, ...selected.originals.map(file => file.path), { signal });
      await checkSelectionSnapshot(selected.originals);
      const output = await exportResignedResult(record, chosen.filePath, signal);
      return { output, saveCount: selected.selections.length };
    } finally { await releaseJobFiles(event, () => temporaryStore.release(temp.id)); }
  }, options?.entryId, options?.storageRoot)));

  // Function = Prepare Resign
  ipcMain.handle('save-editor:prepare-resign', (event, options) => saveOperation(event, signal => storageAccess(async function prepareResign(paths) {
    if ([...preparedResigns.values()].some(record => record.sender === event.sender && !record.closed)) {
      throw new Error('Finish or cancel the prepared resigned save before resigning another save.');
    }
    if (!pcStore || !['pc', 'localfolder'].includes(options?.localSource)) throw new Error('Choose a save from Save storage.');
    if (typeof options.storageRoot !== 'string' || !options.storageRoot) throw new Error('Refresh Save storage before resigning the save.');
    const accountId = String(options.accountId || '').trim().toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(accountId) || /^0+$/.test(accountId)) throw new Error('Choose a valid 16-digit target Account ID.');
    const selected = await inspectSaveSelection(options, paths, signal, true);
    const settings = { ...options, accountId, useCurrentAccount: false,
      targetTitleId: typeof options.targetTitleId === 'string' ? options.targetTitleId.trim().toUpperCase() : options.targetTitleId };
    const originals = selected.originals;
    let temp, decrypted;
    let retained = false;
    try {
      temp = await temporaryStore.create('resigned-');
      let files, archives, platform;
      if (options.localSource === 'localfolder') {
        decrypted = await decryptSelectedSaves(event, settings, selected, signal);
        const planned = await planLocalFolderSaves(decrypted.workspace, settings, signal);
        ({ files, archives } = await localFolderResults(event, settings, planned, temp, signal));
        platform = planned[0].platform;
      } else {
        files = []; archives = []; platform = selected.platform;
        for (const [index, selection] of selected.selections.entries()) {
          const titleId = selection.record.entry.title;
          const output = path.join(temp.directory, `resigned-${index}.zip`);
          const result = await runSaveJob(jobOptions(event, { ...settings, operation: 'resign', inputs: selection.inputs,
            workspace: undefined, output, platform, titleId, batchSaveName: undefined }, signal), { inputInspection: selected.inputInspection });
          const images = path.join(temp.directory, `images-${index}`);
          await runZip(python, resourceRoot, workDir, 'extract', output, images, { signal });
          const { image, companion } = await readEncryptedResult(images, result.platform, signal);
          const file = { source: image, titleId: settings.targetTitleId || titleId, accountId, filename: selection.descriptor.filename };
          if (companion) file.companion = { source: companion, filename: `${file.filename.replace(/^sdimg_/i, '')}.bin` };
          files.push(file); archives.push(output);
        }
      }
      await checkSelectionSnapshot(originals);
      checkCanceled(signal);
      if (event.sender.isDestroyed?.()) throw cancellationError();
      const defaultName = archiveFileName(titleName(files[0].titleId), files[0].titleId, 'encrypt');
      keepOwnedResult(preparedResigns, event, temp, { accountId, files, platform, originals, defaultName,
        archive: archives.length === 1 ? archives[0] : null });
      retained = true;
      return { temporaryId: temp.id, accountId, saveCount: files.length, platform, defaultName };
    } finally {
      if (decrypted?.temporaryId) await releaseJobFiles(event, () => temporaryStore.release(decrypted.temporaryId));
      if (temp && !retained) await releaseJobFiles(event, () => temporaryStore.release(temp.id));
    }
  }, options?.entryId, options?.storageRoot)));

  // Function = Finish Resign
  ipcMain.handle('save-editor:finish-resign', (event, options) => saveOperation(event, async signal => {
    const record = resignedResult(event, options?.temporaryId);
    if (!['export', 'move'].includes(options?.action)) throw new Error('Choose Export or Move for the resigned save.');
    const release = temporaryStore.use(record.directory);
    record.finishing = activeJob;
    try {
      let result;
      if (options.action === 'export') {
        const chosen = await waitForSave(dialog.showSaveDialog({ defaultPath: record.defaultName,
          filters: [{ name: i18n.t('ZIP files'), extensions: ['zip'] }] }), signal);
        checkCanceled(signal);
        if (chosen.canceled || !chosen.filePath) return { action: 'export', canceled: true };
        const output = await exportResignedResult(record, chosen.filePath, signal);
        result = { action: 'export', output, accountId: record.accountId, saveCount: record.files.length };
      } else {
        if (typeof options.storageRoot !== 'string' || !options.storageRoot) throw new Error('Choose Save storage before moving the resigned save.');
        result = await storageAccess(async paths => ({ action: 'move', accountId: record.accountId,
          saveCount: record.files.length, paths: await pcStore.importEncrypted(paths.root, record.files, signal, { replace: options.replace === true }) }), undefined, options.storageRoot);
      }
      record.finishing = null;
      await releaseJobFiles(event, () => record.release(false));
      return result;
    } finally {
      record.finishing = null;
      await releaseJobFiles(event, release);
    }
  }));

  // Function = Release Resign
  ipcMain.handle('save-editor:release-resign', (event, id) => {
    const record = typeof id === 'string' ? preparedResigns.get(id) : null;
    return Boolean(record && record.sender === event.sender) && record.release();
  });

  // Function = LocalFolder State
  ipcMain.handle('save-editor:localfolder-state', (_event, root) => storageAccess(async paths => {
    if (!localFolder) throw new Error('LocalFolder is unavailable. Restart GarlicTransfer.');
    return { root: await localFolder.folder(paths.libraryRoot) };
  }));
  // Function = Open LocalFolder
  ipcMain.handle('save-editor:localfolder-open', (_event, root) => {
    requireLocalFolderAvailable?.();
    return storageAccess(async paths => {
      if (!localFolder) throw new Error('LocalFolder is unavailable. Restart GarlicTransfer.');
      const folder = await localFolder.folder(paths.libraryRoot);
      const error = await shell.openPath(folder);
      if (error) throw new Error(error);
      return folder;
    });
  });

  // Function = Publish LocalFolder
  ipcMain.handle('save-editor:publish-localfolder', (event, options) => {
    requireLocalFolderAvailable?.();
    return saveOperation(event, signal => storageAccess(async paths => {
      if (!localFolder || !pcStore) throw new Error('Choose Save storage first.');
      if (typeof options?.storageRoot !== 'string' || !options.storageRoot) throw new Error('Refresh Save storage before publishing the LocalFolder save.');
      if (!['resign', 'encrypt'].includes(options?.operation)) throw new Error('Choose Encrypt or Resign for the LocalFolder save.');
      const selection = await localFolder.selection(options.entryId, options.filename);
      let decrypted, temp;
      let releaseWorkspace = async () => {};
      try {
        let workspace = options.workspace;
        if (options.operation === 'resign') {
          decrypted = await runSaveJob(jobOptions(event, {
            ...options, operation: 'decrypt', inputs: selection.inputs, output: undefined,
            targetTitleId: undefined, replacementKeystone: undefined,
          }, signal));
          workspace = decrypted.workspace;
        }
        if (!workspace) throw new Error('Decrypt the LocalFolder save before encrypting it.');
        releaseWorkspace = temporaryStore.use(workspace);
        const planned = await planLocalFolderSaves(workspace, options, signal);
        temp = await temporaryStore.create('localfolder-result-');
        const { files } = await localFolderResults(event, options, planned, temp, signal);
        const imported = await pcStore.importEncrypted(paths.root, files, signal);
        return { saveCount: files.length, paths: imported };
      } finally {
        await releaseJobFiles(event, releaseWorkspace);
        if (decrypted?.temporaryId) await releaseJobFiles(event, () => temporaryStore.release(decrypted.temporaryId));
        if (temp) await releaseJobFiles(event, () => temporaryStore.release(temp.id));
      }
    }, options?.entryId, options?.storageRoot));
  });

  ipcMain.handle('save-editor:prepare-external-encrypt', (event, source) => saveOperation(event, async signal => {
    const temp = await temporaryStore.create('external-');
    const { sender } = event;
    try {
      const inspected = await prepareDecryptedSave(source, {
        scratch: temp.directory, signal,
        zip: (command, ...files) => runZip(python, resourceRoot, workDir, command, ...files, { signal }),
      });
      const { workspace } = inspected;
      const info = await workspaceInfoFromScan(inspectionScan(workspace, inspected), titleName, signal);
      checkCanceled(signal);
      if (sender.isDestroyed?.()) throw cancellationError();
      const release = () => {
        externalWorkspaces.delete(temp.id);
        sender.removeListener?.('destroyed', closed);
        return temporaryStore.release(temp.id);
      };
      const closed = () => { release().catch(error => console.warn('Could not remove external save:', error.message)); };
      externalWorkspaces.set(temp.id, { workspace, sender, release });
      sender.once?.('destroyed', closed);
      return { temporaryId: temp.id, workspace, info };
    } catch (error) {
      await releaseJobFiles(event, () => temporaryStore.release(temp.id));
      throw error;
    }
  }));

  // Function = Encrypt Into Local Saves
  ipcMain.handle('save-editor:encrypt-external', (event, options) => saveOperation(event, signal => storageAccess(async () => {
    const record = externalWorkspaces.get(options.temporaryId);
    if (!record || record.sender !== event.sender) throw new Error('Open a decrypted save with Encrypt Your Save first.');
    if (!options.localRoot || (await pcStore?.status())?.root !== options.localRoot) {
      throw new Error('Save storage changed. Refresh the library before encrypting.');
    }
    return useWorkspace(event, record.workspace, async () => {
      const inspected = await inspectExternalWorkspace(record.workspace, signal);
      const { workspace, saves } = inspected;
      const useCurrent = options.useCurrentAccount === true;
      const first = saves[0], batch = saves.length > 1;
      const accountId = useCurrent ? first.accountId : options.accountId;
      const targetTitleId = (options.targetTitleId || '').trim().toUpperCase();
      const outputs = saves.map(save => ({
        titleId: targetTitleId || save.titleId,
        accountId: useCurrent ? save.accountId : accountId,
        filename: save.encryptedName,
      }));
      const folderChoice = await pcStore.checkImportFolder(options.localRoot, outputs);
      checkCanceled(signal);
      if (folderChoice) return folderChoice;
      // A save with this name already in Save storage is reported before the
      // encryption job, so the app can ask to replace it instead of failing
      // after the work is done.
      const replace = options.replace === true;
      if (!replace) await pcStore.planImport(options.localRoot, outputs);
      checkCanceled(signal);

      const temp = await temporaryStore.create('external-result-');
      try {
        const output = path.join(temp.directory, 'result.zip');
        await runSaveJob(jobOptions(event, {
          serverUrl: options.serverUrl, workerKey: options.workerKey, useRemoteOracle: options.useRemoteOracle,
          proxyUrl: options.proxyUrl,
          oracleHost: options.oracleHost, operation: 'encrypt', platform: 'ps5', workspace,
          output, accountId, useCurrentAccount: useCurrent, targetTitleId,
          replacementKeystone: options.replacementKeystone,
          batchSaveName: batch ? undefined : first.encryptedName,
        }, signal), inspected);
        const images = path.join(temp.directory, 'images');
        await runZip(python, resourceRoot, workDir, 'extract', output, images, { signal });
        let single;
        if (!batch) {
          const entries = await fsPromises.readdir(images, { withFileTypes: true });
          if (entries.length !== 1 || !entries[0].isFile()) throw new Error('Expected one encrypted save image in the worker result.');
          single = path.join(images, entries[0].name);
        }
        const files = outputs.map(file => ({ ...file, source: single || path.join(images, file.titleId, file.filename) }));
        checkCanceled(signal);
        const paths = await pcStore.importEncrypted(options.localRoot, files, signal, { replace });
        return { saveCount: paths.length, paths };
      } finally {
        await releaseJobFiles(event, () => temporaryStore.release(temp.id));
      }
    });
  }, undefined, options.localRoot)));

  // Function = Save Job
  ipcMain.handle('save-editor:job', (event, options) => saveOperation(event, async function runEditorJob(signal) {
    if (options.operation !== 'decrypt') return runSaveJob(jobOptions(event, options, signal));
    const inspection = createInspectionContext({ signal });
    const selected = await inspectInputs(options.inputs || [], { python, resourceRoot, workDir, signal, inspection });
    const originals = await Promise.all(selected.inputs.map(async filename => ({
      path: filename, realPath: await fsPromises.realpath(filename), identity: await fsPromises.lstat(filename, { bigint: true }),
    })));
    let result, retained = false;
    try {
      result = await runSaveJob(jobOptions(event, { ...options, inputs: selected.inputs, retainDecryptedArchive: false }, signal), { inputInspection: inspection });
      await checkSelectionSnapshot(originals);
      checkCanceled(signal);
      if (event.sender.isDestroyed?.()) throw cancellationError();
      keepOwnedResult(decryptedResults, event, { id: result.temporaryId, directory: path.dirname(result.workspace) }, {
        originals, workspace: result.workspace, defaultName: 'decrypted.zip',
      });
      retained = true;
      return result;
    } finally {
      if (result && !retained) await releaseJobFiles(event, () => temporaryStore.release(result.temporaryId));
    }
  }));
}

module.exports = {
  MAX_EDITOR_BYTES,
  accountIdFromSfo,
  createRemoteJob,
  downloadRemoteResult,
  readWorkspaceFile,
  readWorkspacePage,
  readEncryptedResult,
  registerSaveEditor,
  hasActiveSaveJob: () => activeJob !== null,
  stopSaveJobs,
  resolveInside,
  runSaveJob,
  runZip,
  workspaceInfo,
  writeWorkspaceFile,
  writeWorkspacePages,
};
