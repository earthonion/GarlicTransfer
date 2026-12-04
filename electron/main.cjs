const { loadSkins, getSkinMascot, getSkinTheme, resolveSkinAsset, externalSkinsFolder } = require('./skins.cjs');
const { registerSkinScheme, registerSkinHandler } = require('./skin_protocol.cjs');
const { resolveMetadata, readManifestEntry, localSaveFile, consoleManifest } = require('./download_layout.cjs');
const { metadataPath, otherDataPath, consoleProfilePath } = require('./folder_paths.js');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { getNetworkStatus, openAdapterProperties, setNetworkProfile } = require('./windows_network.cjs');
const { allowFirewallAccess } = require('./windows_firewall.cjs');
const { startRemoteOracle, stopRemoteOracle } = require('./remote_oracle.cjs');
const { loadSettings, saveSettings } = require('./config.cjs');
const { authorizeDevice } = require('./device_auth.cjs');
const { checkForUpdates, isUpdateUrl } = require('./updates.cjs');
const { normalizeProxyUrl, testProxy } = require('./proxy.cjs');
const i18n = require('./i18n.js');
const { titleName } = require('./titles.cjs');
const { pairingPrefixPath, existingPairingPrefix, pairingInfo, pairingInfos } = require('./pairing_store.cjs');
const { registerSaveEditor, stopSaveJobs, hasActiveSaveJob } = require('./save_editor.cjs');
const { LocalPcStore } = require('./local_pc.cjs');
const { LocalFolderStore } = require('./local_folder.cjs');
const { inspectInputs, inspectArchives } = require('./save_platform.cjs');
const { AccountStore } = require('./account_store.cjs');
const { registerAccountClose } = require('./account_close.cjs');
const { createStartup } = require('./window_startup.cjs');
const { LocalHelper } = require('./local_helper.cjs');
const { recordConsoleNames } = require('./console_names.cjs');
const { resourceRoot, localWorkerElf, workDir, pythonBin } = require('./paths.cjs');
registerSkinScheme(protocol);
let window;
let interfaceLanguage = 'en';
let active = null;
let networkChangePending = false;
let oracleRelay = null;
let confirmationPending = false;
let deviceAuthorizationPending = false;
const localPcRoot = path.join(app.getPath('userData'), 'local-pc');
const accountStore = new AccountStore(path.join(app.getPath('userData'), 'account-list.json'));
const pcStore = new LocalPcStore({
  persistState: false,
  canonicalAccountsOnly: true,
  backupRoot: path.join(localPcRoot, 'backups'),
  onWarning: message => send('log', { message: `[storage] ${message}` }),
});
const localFolder = new LocalFolderStore({
  backupRoot: path.join(localPcRoot, 'local-folder-backups'),
  onWarning: message => send('log', { message: `[storage] ${message}` }),
  inspectInputs: (inputs, options) => inspectInputs(inputs, { ...options, python: pythonBin(), resourceRoot, workDir }),
  inspectArchives: (inputs, options) => inspectArchives(inputs, { ...options, python: pythonBin(), resourceRoot, workDir }),
});
let storageQueue = Promise.resolve(), storageOperations = 0;

// Function = Storage Root
function configuredStorageRoot(settings = loadSettings()) {
  if (typeof settings?.output !== 'string' || !settings.output.trim()) throw new Error('Choose Save storage first.');
  return path.resolve(settings.output);
}

// Function = Storage Paths
async function syncStorageRoot() {
  const libraryRoot = configuredStorageRoot();
  await fs.promises.mkdir(libraryRoot, { recursive: true });
  if (fs.lstatSync(libraryRoot).isSymbolicLink()) throw new Error('Linked save storage is not supported.');
  const root = path.join(await fs.promises.realpath(libraryRoot), 'Saves');
  await fs.promises.mkdir(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Linked save storage is not supported.');
  const current = await pcStore.status();
  if (current.root !== root) await pcStore.setRoot(root, { inventory: false });
  return { libraryRoot: path.dirname(root), root };
}

// Function = Storage Check
function runStorageCommand(command, libraryRoot, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-m', 'poc.dt_storage', command, libraryRoot, ...args],
      { cwd: workDir, env: { ...process.env, PYTHONPATH: resourceRoot } });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(output.trim() || 'Could not validate Save storage.'));
      try { resolve(JSON.parse(output.trim().split('\n').pop())); }
      catch (error) { reject(error); }
    });
  });
}

// Function = Storage Access
function withStorage(action, entryId, expectedRoot) {
  storageOperations++;
  const result = storageQueue.then(async () => {
    const paths = await syncStorageRoot();
    if (expectedRoot && path.resolve(expectedRoot) !== paths.root) throw new Error('Save storage changed. Refresh the library.');
    if (entryId !== undefined) {
      if (String(entryId).startsWith('LocalFolder/')) {
        await localFolder.folder(paths.libraryRoot);
        await localFolder.validate(entryId);
      }
      else await runStorageCommand('validate', paths.libraryRoot, String(entryId));
    }
    return action(paths);
  }).catch(error => {
    if (typeof error?.message === 'string') error.message = storageMessage(error.message);
    throw error;
  }).finally(() => { storageOperations--; });
  storageQueue = result.catch(() => {});
  return result;
}

// Function = Storage Message
function storageMessage(message) {
  return String(message).replace(/Local PC(?: saves)? folder/g, 'Save storage').replace(/Local PC save/g, 'stored save')
    .replace(/Choose it again\./g, 'Choose Save storage again.').replace(/Choose the destination again\./g, 'Refresh the library.');
}

// Function = Storage Inventory
function storageInventory() {
  return withStorage(async paths => {
    const [inventory, validated, local] = await Promise.all([
      pcStore.inventory(), runStorageCommand('inventory', paths.libraryRoot),
      localFolder.inventory(paths.libraryRoot).catch(error => ({ entries: [], warnings: [`Could not read LocalFolder: ${error.message}`] })),
    ]);
    const allowed = new Set(validated.entryIds || []);
    const entries = inventory.entries.filter(entry => allowed.has(entry.id)).map(entry => ({ ...entry,
      name: titleName(entry.title), accountId: entry.owner, storage: true, storageRoot: paths.root,
      libraryRoot: paths.libraryRoot, kind: 'save', downloaded: true }));
    entries.push(...local.entries.map(entry => ({ ...entry, storageRoot: paths.root, libraryRoot: paths.libraryRoot,
      name: entry.titleId ? titleName(entry.titleId) : entry.name })));
    const owners = new Set(entries.map(entry => entry.owner));
    const names = new Map((await accountStore.getState()).accounts.map(account => [account.id, account.name]));
    return { ...inventory, ...paths, active: true, entries,
      users: [...inventory.users.filter(user => owners.has(user.id)).map(user => ({ ...user, name: names.get(user.id) || user.name })),
        { id: 'localfolder', name: 'LocalFolder' }],
      warnings: [...(inventory.warnings || []), ...(validated.warnings || []), ...(local.warnings || [])].map(storageMessage) };
  });
}
const localHelper = new LocalHelper({
  elfPath: localWorkerElf,
  onLog: message => send('log', { message }),
});
let closeServicesTask;
const downloadSessions = new Set();

// Function = Local Shutdown
function closeLocalServices() {
  if (!closeServicesTask) closeServicesTask = (async () => {
    stopActive();
    await stopSaveJobs();
    await storageQueue;
    await localHelper.shutdown();
    await Promise.all([...downloadSessions].map(session => session.downloadCleanup));
  })();
  return closeServicesTask;
}

function send(type, detail = {}) {
  if (type === 'entries' && Array.isArray(detail.entries)) {
    detail = {
      ...detail,
      entries: detail.entries.map((entry) => ({ ...entry, name: titleName(entry.title) })),
    };
  }
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('transfer:event', { type, ...detail });
  }
}

function stopOracle() {
  stopRemoteOracle(oracleRelay);
  oracleRelay = null;
}

async function ensureOracle(options, session) {
  if (options.useRemoteOracle) {
    if (!options.workerKey) {
      if (window && !window.isDestroyed()) window.webContents.send('device:event', { type: 'required' });
      throw new Error('Authorize the app first!');
    }
    const relay = await startRemoteOracle({
      serverUrl: options.serverUrl,
      workerKey: options.workerKey,
      proxyUrl: options.proxyUrl,
      onLog: (message) => { if (!session || active === session) send('log', { message }); },
    });
    if (session && active !== session) { stopRemoteOracle(relay); return; }
    oracleRelay = relay;
    options.oracleHost = '127.0.0.1';
    options.oraclePort = oracleRelay.port;
    send('log', { message: `[oracle] using volunteer workers through ${options.serverUrl}` });
    return;
  }

  const host = options.oracleHost;
  const port = Number(options.oraclePort || 9022);
  await localHelper.ensureTransfer(host, port);
  send('log', { message: `[oracle] using ${host}:${port}` });
}

// Function = Upload Cleanup
function releaseUploadSession(session) {
  if (!session || !session.releaseStage || session.preparing ||
      (session.process && !session.processClosed) || (session.metadataProcess && !session.metadataClosed)) return;
  const release = session.releaseStage;
  session.releaseStage = null;
  release().catch(error => send('log', { message: `[local] Upload cleanup: ${error.message}` }));
}

function stopActive() {
  const session = active;
  active = null;
  if (session) session.canceled = true;
  if (session && session.powerTimer) clearTimeout(session.powerTimer);
  if (session && session.metadataProcess && !session.metadataClosed) session.metadataProcess.kill();
  if (session && session.process && session.process.exitCode === null) {
    if (session.kind === 'upload' && session.process.stdin.writable) session.process.stdin.end();
    session.process.kill();
  }
  releaseUploadSession(session);
  stopOracle();
}

// Function = Download Staging
function createDownloadSession(session) {
  const root = app.getPath('temp');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  session.downloadRoot = fs.mkdtempSync(path.join(root, 'garlic-download-session-'));
  session.downloadCleanup = new Promise(resolve => { session.resolveDownloadCleanup = resolve; });
  downloadSessions.add(session);
  return session.downloadRoot;
}

// Function = Download Cleanup
function releaseDownloadSession(session) {
  if (!session.downloadRoot || session.downloadReleasing) return;
  session.downloadReleasing = true;
  fs.promises.rm(session.downloadRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    .catch(error => send('log', { message: `[local] Download cleanup: ${error.message}` }))
    .finally(() => {
      downloadSessions.delete(session);
      session.resolveDownloadCleanup();
    });
}

// Keep the storage choice stable during transfers; changes apply on restart.
const rememberPairing = loadSettings()?.rememberPairing !== false;
let pairingSessionDirectory;

function pairingSessionRoot() {
  if (rememberPairing) return app.getPath('userData');
  pairingSessionDirectory ??= fs.mkdtempSync(path.join(app.getPath('temp'), 'garlic-pairing-'));
  return pairingSessionDirectory;
}

// Function = Transfer Guard
function requireTransferAvailable() {
  requireStableNetwork();
  if (active) throw new Error('another transfer is already running');
  if (hasActiveSaveJob()) throw new Error('Finish the current save operation first.');
  if (storageOperations) throw new Error('Finish the current save storage operation first.');
}

// Function = Adapter Guard
function requireStableNetwork() {
  if (networkChangePending) throw new Error('Wait for the network settings change to finish.');
}

function startDownload(options) {
  requireTransferAvailable();
  options = { ...options };
  delete options._downloadSessionRoot;
  if (options.consoleManifest) {
    const libraryRoot = options.libraryRoot || options.profileRoot;
    if (typeof libraryRoot !== 'string' || !libraryRoot.trim()) throw new Error('Choose the saves library folder.');
    options = { ...options, libraryRoot: path.resolve(libraryRoot),
      output: consoleProfilePath(path.resolve(libraryRoot), options.hostId) };
  }
  // The renderer never chooses a local credential file. Resolve it only from
  // the console identity reported by discovery, inside the main process.
  delete options.approvalPrefixPath;
  let paired = null;
  if (options.hostId && options.systemVersion) {
    paired = existingPairingPrefix(pairingSessionRoot(), options);
    if (paired) options.approvalPrefixPath = paired;
  }
  if (!String(options.accountId || '').trim() && !paired) {
    startPairing(options);
    return;
  }
  const session = { kind: 'download', completed: false, awaitingSelection: false, process: null };
  active = session;
  (async () => {
    await ensureOracle(options, session);
    if (active !== session) return;
    const environment = { ...process.env, PYTHONPATH: resourceRoot };
    delete environment.DT_DOWNLOAD_SESSION_ROOT;
    if (options.consoleManifest) environment.DT_DOWNLOAD_SESSION_ROOT = createDownloadSession(session);
    const child = spawn(pythonBin(), ['-u', '-m', 'poc.dt_backend', 'download', '-'], {
      cwd: workDir,
      env: environment,
    });
    session.process = child;
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      while (active === session && buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === 'done') session.completed = true;
          if (event.type === 'ready') session.awaitingSelection = true;
          send(event.type, event);
        } catch {
          send('log', { message: line });
        }
      }
    });
    child.stderr.on('data', (data) => { if (active === session) send('log', { message: String(data).trim() }); });
    child.on('error', (error) => finish(error, session));
    child.on('close', (code) => {
      releaseDownloadSession(session);
      if (active === session && !session.completed && code !== 0) {
        finish(new Error(`download backend exited with status ${code}`), session);
      } else {
        finish(undefined, session);
      }
    });
    child.stdin.on?.('error', error => finish(error, session));
    child.stdin.write(`${JSON.stringify(options)}\n`);
  })().catch((error) => {
    if (!session.process) releaseDownloadSession(session);
    finish(error, session);
  });
}

function startPairing(options) {
  requireTransferAvailable();
  if (net.isIP(options.clientHost) !== 4) throw new Error('Discover and select a PS5 IPv4 address first');
  const prefixPath = pairingPrefixPath(pairingSessionRoot(), options);
  fs.mkdirSync(path.dirname(prefixPath), { recursive: true, mode: 0o700 });
  active = { kind: 'pair', completed: false, process: null };
  const session = active;
  send('pairingStarted');
  (async () => {
    await ensureOracle(options, session);
    if (active !== session) {
      if (!active) stopOracle();
      return;
    }
    const python = pythonBin();
    let command = python;
    let args = ['-u', '-m', 'poc.dt_pair', '-'];
    let environment = { ...process.env, PYTHONPATH: resourceRoot };
    if (process.platform === 'linux' && process.getuid() !== 0) {
      command = 'pkexec';
      args = [
        '/usr/bin/env',
        `DT_PAIRING_UID=${process.getuid()}`, `DT_PAIRING_GID=${process.getgid()}`,
        python, '-u', '-c',
        `import sys, runpy; sys.path.insert(0, ${JSON.stringify(resourceRoot)}); sys.argv = ['poc.dt_pair', '-']; runpy.run_module('poc.dt_pair', run_name='__main__')`,
      ];
      environment = process.env;
    }
    const child = spawn(command, args, {
      cwd: workDir,
      env: environment,
    });
    session.process = child;
    child.stdin.end(`${JSON.stringify({
      ps5Ip: options.clientHost,
      hostId: options.hostId,
      systemVersion: options.systemVersion,
      oracleHost: options.oracleHost,
      oraclePort: Number(options.oraclePort || 9022),
      prefixPath,
      duration: 300,
    })}\n`);
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      while (active === session && buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        try {
          const event = JSON.parse(line);
          if (event.type === 'status') send('status', { message: String(event.message || '') });
          if (event.type === 'error') session.error = String(event.message || 'Pairing failed');
          if (event.type === 'paired') {
            if (!existingPairingPrefix(pairingSessionRoot(), options)) {
              session.error = 'Pairing helper did not save a valid identifier';
            } else {
              session.completed = true;
            }
          }
        } catch {
          // Do not forward unrecognized helper output; it could contain request data.
          session.error = 'Pairing helper sent an unreadable response';
        }
      }
    });
    child.stderr.on('data', (data) => {
      if (active !== session) return;
      send('log', { message: `[helper] ${String(data).trim()}` });
      session.error ||= 'Pairing helper failed';
    });
    child.on('error', (error) => {
      if (active === session) finish(error, session);
    });
    child.on('close', (code) => {
      if (active !== session) return;
      if (!session.completed || code !== 0) finish(new Error(session.error || `Pairing exited with status ${code}`), session);
      else {
        finish(undefined, session);
        send('paired', { message: rememberPairing
          ? 'Pairing saved for this PS5. Return to its home screen, then browse saves.'
          : 'PS5 paired for this session. Return to its home screen, then browse saves.' });
      }
    });
  })().catch((error) => {
    if (active === session) finish(error, session);
  });
}

function getConsoles(options) {
  return new Promise((resolve, reject) => {
    const { discoveryRoutes } = require('./discovery.cjs');
    const routes = net.isIP(options.targetHost) === 4
      ? [{ bind: '', target: options.targetHost }]
      : discoveryRoutes();
    const port = String(Number(options.discoveryPort) || 1006);
    const child = spawn(pythonBin(), [
      '-m', 'poc.dt_discovery', '--routes', JSON.stringify(routes), '--port', port,
    ], { cwd: workDir, env: { ...process.env, PYTHONPATH: resourceRoot } });
    let buffer = '';
    child.stdout.on('data', (data) => { buffer += data; });
    child.stderr.on('data', (data) => { buffer += data; });
    child.on('error', reject);
    child.on('close', async (code) => {
      if (code !== 0) return reject(new Error(buffer.trim() || 'console discovery failed'));
      try {
        const consoles = JSON.parse(buffer).consoles || [];
        const selectedId = String(options.hostId || '').trim().toUpperCase();
        const namedConsoles = consoles.map(console => typeof options.profileId === 'string' && selectedId
          && typeof console.hostId === 'string' && console.hostId.trim().toUpperCase() === selectedId
          ? { ...console, profileId: options.profileId } : console);
        try {
          await recordConsoleNames(options.profileRoot || options.output, namedConsoles);
        } catch (error) {
          send('log', { message: `[discovery] Consoles found, but their names could not be saved: ${error.message}` });
        }
        resolve(consoles);
      } catch (error) {
        reject(error);
      }
    });
  });
}

function getUsers(metadataPath) {
  const manifest = consoleManifest(metadataPath);
  if (manifest) return runConsoleInventory('users', manifest.path).then(result => result.users || []);
  metadataPath = resolveMetadata(metadataPath, path.dirname(metadataPath));
  if (!fs.existsSync(metadataPath)) return Promise.reject(new Error('Browse the console to obtain user metadata.'));
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-m', 'poc.dt_backend', 'users', metadataPath], { cwd: workDir, env: { ...process.env, PYTHONPATH: resourceRoot } });
    let buffer = '';
    child.stdout.on('data', (data) => { buffer += data; });
    child.stderr.on('data', (data) => { buffer += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(buffer.trim() || 'could not read metadata users'));
      try {
        const event = JSON.parse(buffer.trim().split('\n').pop());
        resolve(event.users || []);
      } catch (error) {
        reject(error);
      }
    });
  });
}

// Read upload inventory.
function getInventory(metadataPath) {
  const request = metadataPath && typeof metadataPath === 'object' ? metadataPath : null;
  const selected = request ? request.metadata : metadataPath;
  if (typeof selected !== 'string' || !selected) return Promise.reject(new Error('Browse the receiving PS5 to save its console profile.'));
  const manifest = consoleManifest(selected);
  if (manifest && request?.storage) return Promise.all([runConsoleInventory('users', manifest.path), storageInventory()])
    .then(([profile, inventory]) => ({ users: profile.users || [], entries: inventory.entries.filter(entry => entry.localSource !== 'localfolder'), warnings: inventory.warnings,
      root: inventory.root, libraryRoot: inventory.libraryRoot }));
  if (manifest) return runConsoleInventory('inventory', manifest.path, request?.assets).then(result => ({ ...result,
    entries: (result.entries || []).map(entry => ({ ...entry, name: titleName(entry.title) })) }));
  metadataPath = selected;
  metadataPath = resolveMetadata(metadataPath, path.dirname(metadataPath));
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-m', 'poc.dt_backend', 'inventory', metadataPath], { cwd: workDir, env: { ...process.env, PYTHONPATH: resourceRoot } });
    let buffer = '';
    child.stdout.on('data', (data) => { buffer += data; });
    child.stderr.on('data', (data) => { buffer += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(buffer.trim() || 'could not read metadata inventory'));
      try {
        const event = JSON.parse(buffer.trim().split('\n').pop());
        resolve({
          users: event.users || [],
          entries: (event.entries || []).map((entry) => ({ ...entry, name: titleName(entry.title) })),
        });
      } catch (error) {
        reject(error);
      }
    });
  });
}

// Function = Console Inventory
function runConsoleInventory(command, manifest, assets) {
  return new Promise((resolve, reject) => {
    const args = ['-m', 'poc.dt_console_manifest', command, manifest];
    if (assets) args.push('--assets', assets);
    const child = spawn(pythonBin(), args, { cwd: workDir, env: { ...process.env, PYTHONPATH: resourceRoot } });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(output.trim() || 'Could not read the console profile.'));
      try { resolve(JSON.parse(output.trim().split('\n').pop())); }
      catch (error) { reject(error); }
    });
  });
}

function runLocalSaveOperation(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-m', 'poc.dt_local_saves', command, ...args], {
      cwd: workDir,
      env: { ...process.env, PYTHONPATH: resourceRoot },
    });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(output.trim() || `local save ${command} failed`));
      try {
        const result = JSON.parse(output.trim().split('\n').pop());
        if (command === 'list' && Array.isArray(result.entries)) {
          result.entries = result.entries.map((entry) => ({ ...entry, name: titleName(entry.title) }));
        }
        resolve(result);
      } catch (error) {
        reject(error);
      }
    });
  });
}

// Function = Upload Stage
function createUploadStage(session) {
  if (!session) throw new Error('An upload session is required.');
  const root = app.getPath('temp');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(root, 'garlic-upload-'));
  const releasePrevious = session.releaseStage;
  session.releaseStage = async () => {
    try { await fs.promises.rm(stage, { recursive: true, force: true }); }
    finally { if (releasePrevious) await releasePrevious(); }
  };
  return stage;
}

// Function = Upload Metadata
function createMetadata(options, session) {
  if (Array.isArray(options.entryIds) && options.entryIds.some(id => String(id).startsWith('LocalFolder/'))) {
    throw new Error('Decrypt and resign LocalFolder saves to an account before uploading.');
  }
  if (options.storage) {
    const libraryRoot = fs.realpathSync(configuredStorageRoot());
    const root = path.join(libraryRoot, 'Saves');
    const selectedLibrary = options.libraryRoot || options.profileRoot;
    if (typeof selectedLibrary !== 'string' || fs.realpathSync(selectedLibrary) !== libraryRoot
        || typeof options.storageRoot !== 'string' || fs.realpathSync(options.storageRoot) !== root
        || typeof options.assets !== 'string' || fs.realpathSync(options.assets) !== root) {
      throw new Error('Save storage changed. Refresh the library before uploading.');
    }
    options.libraryRoot = libraryRoot;
    options.assets = root;
  }
  options.metadata = resolveMetadata(options.metadata, options.output);
  const receivingManifest = consoleManifest(options.metadata);
  if (options.consoleManifest && !receivingManifest) throw new Error('Browse the receiving PS5 to save its console profile before uploading.');
  if (receivingManifest && String(options.hostId || '').toUpperCase() !== receivingManifest.document.consoleId.toUpperCase()) {
    throw new Error('The saved console profile does not match the receiving PS5. Select the console again.');
  }
  return new Promise((resolve, reject) => {
    const stage = receivingManifest ? createUploadStage(session) : null;
    const destination = stage || metadataPath(options.output);
    fs.mkdirSync(destination, { recursive: true });
    const generatedMetadata = path.join(destination, 'generated-metadata.db');
    const generatedManifest = path.join(destination, 'generated-upload-manifest.json');
    const generatedRegistry = stage ? path.join(stage, 'user-registry.json') : null;
    const generatedAssets = stage ? path.join(stage, 'assets') : null;
    if (!stage && options.uploadKind === 'external') options.assets = otherDataPath(options.output, `external-save-${Date.now()}`);
    const args = [
      '-m', 'poc.dt_metadata',
      '--output', generatedMetadata,
      '--user-id', options.userId,
      '--assets', options.assets,
      '--user-name', options.userName || 'user',
      '--manifest-output', generatedManifest,
    ];
    const sourceMetadata = resolveMetadata(options.metadata, options.output);
    if (stage) {
      if (options.uploadKind === 'other') throw new Error('Console manifests currently support save uploads.');
      args.push('--console-manifest', receivingManifest.path,
        '--registry-output', generatedRegistry, '--payload-output', generatedAssets);
      if (options.uploadKind === 'external') {
        args.push('--external-image', options.externalImage, '--title-id', options.titleId || '');
        if (options.externalAccountId) args.push('--external-account-id', String(options.externalAccountId));
      }
    } else if (options.uploadKind === 'external') {
      args.push('--external-image', options.externalImage, '--title-id', options.titleId || '', '--source', sourceMetadata);
    } else if (options.uploadKind === 'other') {
      args.push('--other', '--source', sourceMetadata);
    } else {
      args.push('--source', sourceMetadata);
      if (options.serverUrl) args.push('--server-url', options.serverUrl);
      if (options.workerKey) args.push('--worker-key', options.workerKey);
    }
    const entryIds = Array.isArray(options.entryIds) ? options.entryIds : [];
    if (options.storage) {
      if (!stage || options.uploadKind === 'external' || options.uploadKind === 'other') throw new Error('Select shared storage saves separately from external files.');
      const libraryRoot = options.libraryRoot;
      const selection = path.join(stage, 'storage-selection.json');
      fs.writeFileSync(selection, JSON.stringify(entryIds), { mode: 0o600, flag: 'wx' });
      args.push('--storage-root', libraryRoot, '--storage-selection', selection);
    } else {
      for (const entryId of entryIds) args.push('--entry-id', String(entryId));
    }
    const child = spawn(pythonBin(), args, { cwd: workDir, env: { ...process.env, PYTHONPATH: resourceRoot } });
    if (session) session.metadataProcess = child;
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (session) { session.metadataClosed = true; releaseUploadSession(session); }
      if (session && active !== session) return reject(new Error('Upload canceled.'));
      if (code !== 0) return reject(new Error(output.trim() || 'metadata generation failed'));
      options.metadata = generatedMetadata;
      options.uploadManifest = generatedManifest;
      if (stage) {
        options.assets = generatedAssets;
        options.userRegistry = generatedRegistry;
        options.transferLog = path.join(stage, 'dt-source.log');
      }
      send('log', { message: `[metadata] generated ${options.metadata} for ${entryIds.length || 1} save(s)` });
      resolve();
    });
  });
}

function startUpload(options) {
  requireTransferAvailable();
  const session = { kind: 'upload', completed: false, process: null, preparing: true };
  active = session;
  (async () => {
    await createMetadata(options, session);
    if (active !== session) return;
    await ensureOracle(options, session);
    if (active !== session) return;
    const prefixPath = pairingPrefixPath(pairingSessionRoot(), options);
    fs.mkdirSync(path.dirname(prefixPath), { recursive: true, mode: 0o700 });
    const sourceEnvironment = {
      DT_METADATA: path.resolve(options.metadata),
      DT_ASSETS: path.resolve(options.assets),
      DT_MANIFEST: path.resolve(options.uploadManifest),
      DT_USER_REGISTRY: options.userRegistry || metadataPath(path.resolve(options.output), 'user-registry.json'),
      DT_UPLOAD_KIND: options.uploadKind || 'save',
      DT_LOG: options.transferLog || metadataPath(path.resolve(options.output), 'dt-source.log'),
      DT_PAIRING_PREFIX: prefixPath,
      DT_EXPECTED_HOST_ID: String(options.hostId),
      DT_EXIT_ON_EOF: '1',
      DT_AUTO_POWER: '1',
      DT_PORT: String(options.sourcePort || 1004),
      DT_DATA_PORT: String(options.dataPort || 1005),
      DT_DISCOVERY_PORT: String(options.discoveryPort || 1006),
      DT_HOST_NAME: String(options.uploadDisplayName || 'GarlicTransfer'),
      // ensureOracle() has already resolved these: for the volunteer oracle it
      // points at the local relay it just started, otherwise at the configured
      // console.  dt_source used to fall back to its own 192.168.0.125:9022
      // default, so upload could never derive keys off the developer's LAN.
      DT_ORACLE_HOST: String(options.oracleHost || '127.0.0.1'),
      DT_ORACLE_PORT: String(options.oraclePort || 9022),
    };
    if (process.platform !== 'win32') {
      sourceEnvironment.DT_PAIRING_UID = String(process.getuid());
      sourceEnvironment.DT_PAIRING_GID = String(process.getgid());
    }
    if (options.advertiseAddress) {
      sourceEnvironment.DT_ADVERTISE = String(options.advertiseAddress);
    }
    if (options.systemVersion) {
      sourceEnvironment.DT_SYSTEM_VERSION = String(options.systemVersion);
    }
    const needsRoot = process.platform === 'linux' && process.getuid() !== 0 &&
      [sourceEnvironment.DT_PORT, sourceEnvironment.DT_DATA_PORT, sourceEnvironment.DT_DISCOVERY_PORT]
        .some((port) => Number(port) < 1024);
    const python = pythonBin();
    let command = python;
    let args = ['-u', '-m', 'poc.dt_source'];
    let environment = { ...process.env, PYTHONPATH: resourceRoot, ...sourceEnvironment };
    if (needsRoot) {
      command = 'pkexec';
      args = [
        '/usr/bin/env', `PYTHONPATH=${resourceRoot}`,
        ...Object.entries(sourceEnvironment).map(([name, value]) => `${name}=${value}`),
        python, '-u', '-m', 'poc.dt_source',
      ];
      environment = process.env;
      send('log', { message: '[privilege] authenticate to bind Data Transfer ports 1004–1006' });
    }
    const child = spawn(command, args, { cwd: workDir, env: environment });
    session.process = child;
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      while (active === session && buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        send('log', { message: line });
        if (line.includes("type 'power'")) {
          send('status', { step: 3, message: 'Sending the source power signal automatically in 1 second.' });
        }
        if (line.toLowerCase().includes('cmd=0xb3')) {
          session.transferFinished = true;
          send('status', { step: 3, message: 'Save data sent. Waiting for the console to disconnect.' });
        }
        if (line.toLowerCase().includes('response complete cmd=0xb0')) {
          session.rebootRequested = true;
          send('status', { step: 3, message: 'Reboot requested. Waiting for the console to reconnect for reboot authentication.' });
        }
        if (session.rebootRequested && line.toLowerCase().includes('response complete cmd=0x93')) {
          session.rebootAuthenticated = true;
          send('status', { step: 3, message: 'Reboot authentication acknowledged. Finishing the transfer.' });
        }
        if (session.transferFinished && !session.rebootRequested && line.toLowerCase().includes('response complete cmd=0x94')) {
          session.completed = true;
          send('done', { message: 'Save upload completed. The client may reboot to finish.' });
          stopActive();
          return;
        }
        if (session.rebootAuthenticated && line.includes('[cmd] session ended:')) {
          session.completed = true;
          send('done', { message: 'Save upload and reboot authentication completed.' });
          stopActive();
          return;
        }
        if (!session.transferFinished && !session.rebootRequested
            && (line.includes('[cmd] session ended:') || line.includes('[data] session ended:'))) {
          finish(new Error('The console closed the connection before any save data was sent. Please retry Data Transfer.'), session);
          return;
        }
      }
    });
    child.stderr.on('data', (data) => { if (active === session) send('log', { message: String(data).trim() }); });
    child.on('error', (error) => finish(error, session));
    child.on('close', (code) => {
      session.processClosed = true;
      releaseUploadSession(session);
      if (active !== session) return;
      if (active === session && session.transferFinished && !session.completed && code === 0) {
        session.completed = true;
        send('done', { message: 'Save upload completed. The console closed the transfer session.' });
      }
      if (active === session && !session.completed && code !== 0) {
        finish(new Error(`source emulator exited with status ${code}`), session);
      } else {
        finish(undefined, session);
      }
    });
  })().catch((error) => finish(error, session)).finally(() => {
    session.preparing = false;
    releaseUploadSession(session);
  });
}

function finish(error, session = active) {
  if (active !== session) return;
  const current = active;
  stopActive();
  if (error) send('error', { message: error.message });
  else if (current && !current.completed) send('status', { message: 'Transfer stopped.' });
}

function resolvedInterfaceLanguage(preference) {
  return i18n.resolve(preference, app.getPreferredSystemLanguages());
}

async function loadInterface(language, page) {
  const previous = interfaceLanguage;
  interfaceLanguage = language;
  i18n.setLanguage(language);
  const query = { ...(page ? { language, page } : { language }), youtubeMode: loadSettings().youtubeMode === true ? '1' : '0' };
  try {
    await window.loadFile(path.join(__dirname, 'index.html'), { query });
  } catch (error) {
    interfaceLanguage = previous;
    i18n.setLanguage(previous);
    throw error;
  }
}

app.whenReady().then(() => {
  let startup;
  try {
    registerSkinHandler(protocol, url => resolveSkinAsset(path.join(__dirname, 'skins'), skinsFolder(), url));
    window = new BrowserWindow({
      show: false,
      width: 1380,
      height: 900,
      minWidth: 1000,
      minHeight: 680,
      autoHideMenuBar: process.platform !== 'darwin',
      backgroundColor: '#11151b',
      icon: path.join(__dirname, 'icon.png'),
      webPreferences: {
        backgroundThrottling: false,
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    startup = createStartup(window, {
      ipcMain, pageUrl: pathToFileURL(path.join(__dirname, 'index.html')).href,
      onWarning: message => {
        console.warn(`[startup] ${message}`);
        send('log', { message: `[startup] ${message}` });
      },
    });
    registerAccountClose({ app, window, ipcMain, dialog,
      beforeClose: closeLocalServices,
      onError: error => send('log', { message: `Account close: ${error.message}` }) });
    let language = 'en';
    try { language = resolvedInterfaceLanguage(loadSettings().uiLanguage); }
    catch (error) { console.warn('Could not read startup preferences:', error.message); }
    return loadInterface(language).catch(error => {
      startup.fail(`The interface could not start: ${error.message}`);
      dialog.showErrorBox('GarlicTransfer could not load', String(error.message || error));
    });
  } catch (error) {
    if (startup) startup.fail(`The interface could not start: ${error.message}`);
    else {
      console.error('Could not start GarlicTransfer:', error);
      dialog.showErrorBox('GarlicTransfer could not start', String(error.message || error));
      app.quit();
    }
  }
});

app.on('will-quit', stopActive);
app.on('will-quit', () => {
  if (!pairingSessionDirectory) return;
  try {
    fs.rmSync(pairingSessionDirectory, { recursive: true, force: true });
  } catch (error) {
    console.warn('Could not remove session pairing files:', error.message);
  }
});
app.on('will-quit', () => localHelper.stop());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('dialog:output', async () => {
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:metadata', async () => {
  const result = await dialog.showOpenDialog(window, {
    properties: ['openFile'],
    filters: [{ name: i18n.t('SQLite metadata'), extensions: ['db'] }, { name: i18n.t('All files'), extensions: ['*'] }],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:assets', async () => {
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:external-folder', async () => {
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:external-save', async () => {
  const result = await dialog.showOpenDialog(window, {
    properties: ['openFile'],
    filters: [{ name: i18n.t('All files'), extensions: ['*'] }],
  });
  return result.canceled ? null : result.filePaths[0];
});

function runExportZip(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-m', 'poc.dt_export_zip', ...args], {
      cwd: workDir,
      env: { ...process.env, PYTHONPATH: resourceRoot },
    });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(output.trim() || 'zip operation failed'));
      try {
        resolve(JSON.parse(output.trim().split('\n').pop()));
      } catch (error) {
        reject(error);
      }
    });
  });
}

ipcMain.handle('dialog:export-zip', async (_event, { output, entryId, suggestedName, storage = false }) => {
  const result = await dialog.showSaveDialog(window, {
    defaultPath: suggestedName || `save-entry-${entryId}.zip`,
    filters: [{ name: i18n.t('ZIP archive'), extensions: ['zip'] }],
  });
  if (result.canceled || !result.filePath) return null;
  if (storage) return withStorage(paths => runStorageCommand('export', paths.libraryRoot,
    '--entry', String(entryId), '--out', result.filePath), entryId, output);
  return runExportZip(['export', '--library', output, '--entry-id', String(entryId), '--out', result.filePath]);
});

// Function = Choose ZIP
async function chooseSaveZip() {
  const result = await dialog.showOpenDialog(window, {
    properties: ['openFile'],
    filters: [{ name: i18n.t('ZIP archive'), extensions: ['zip'] }],
  });
  return result.canceled ? null : result.filePaths[0] || null;
}

ipcMain.handle('save-editor:choose-zip', chooseSaveZip);
ipcMain.handle('dialog:external-zip', async (_event, { output }) => {
  const archive = await chooseSaveZip();
  if (!archive) return null;
  const workspace = otherDataPath(output, `external-zip-${Date.now()}`);
  const { title_id: titleId } = await runExportZip(['extract', '--archive', archive, '--out', workspace]);
  return { folder: workspace, titleId };
});

ipcMain.handle('transfer:download', (_event, options) => startDownload(options));
ipcMain.handle('transfer:open-download-folder', (_event, { output, entryId } = {}) => {
  if (typeof output !== 'string' || !output.trim() || !String(entryId ?? '').trim()
      || !Number.isSafeInteger(Number(entryId)) || Number(entryId) < 0) {
    throw new Error('Select a downloaded save to open its location.');
  }
  const root = path.resolve(workDir, output);
  const entry = readManifestEntry(root, entryId);
  let selected, failure;
  for (const item of entry.files) {
    try { selected = localSaveFile(root, entryId, item?.file); break; }
    catch (error) { failure = error; }
  }
  if (!selected) throw failure || new Error('The downloaded save files no longer exist.');
  shell.showItemInFolder(selected);
  return selected;
});
ipcMain.handle('transfer:pair', (_event, options) => startPairing(options));
ipcMain.handle('transfer:pair-status', (_event, identity) => {
  if (!identity?.hostId || !identity?.systemVersion) return false;
  return Boolean(existingPairingPrefix(pairingSessionRoot(), identity));
});
ipcMain.handle('transfer:pair-info', (_event, identity) => pairingInfo(pairingSessionRoot(), identity));
ipcMain.handle('transfer:pair-infos', (_event, identities) => pairingInfos(pairingSessionRoot(), identities));
ipcMain.handle('transfer:select', (_event, entryIds) => {
  if (!active || active.kind !== 'download' || !active.awaitingSelection || !active.process) {
    throw new Error('no download session is waiting for a selection');
  }
  if (!Array.isArray(entryIds) || !entryIds.length) throw new Error('select at least one save');
  active.awaitingSelection = false;
  active.process.stdin.write(`${JSON.stringify({ entryIds })}\n`);
});
ipcMain.handle('transfer:finish', () => {
  if (!active || active.kind !== 'download' || !active.awaitingSelection || !active.process) {
    throw new Error('no download session is ready to finish');
  }
  active.awaitingSelection = false;
  active.process.stdin.write(`${JSON.stringify({ action: 'finish' })}\n`);
});
ipcMain.handle('transfer:upload', (_event, options) => startUpload(options));
ipcMain.handle('transfer:users', (_event, metadataPath) => getUsers(metadataPath));
ipcMain.handle('transfer:inventory', (_event, metadataPath) => getInventory(metadataPath));
ipcMain.handle('local:inventory', (_event, assets) => runLocalSaveOperation('list', [assets]));
ipcMain.handle('local:profiles', (_event, assets) => runLocalSaveOperation('profiles', [assets]));

// Function = Storage State
ipcMain.handle('storage:state', () => withStorage(async paths => ({ ...await pcStore.status(), ...paths, active: true })));
ipcMain.handle('storage:inventory', storageInventory);

ipcMain.handle('local:export', async (_event, { assets, entryId, filename, localSource, storageRoot }) => {
  if (active) throw new Error('stop the active transfer before exporting a local save');
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled) return null;
  if (active) throw new Error('stop the active transfer before exporting a local save');
  if (localSource === 'localfolder') return withStorage(() => localFolder.export(entryId, filename, result.filePaths[0]), entryId, storageRoot);
  if (localSource === 'pc') return withStorage(() => pcStore.export(entryId, filename, result.filePaths[0]), entryId, storageRoot);
  return runLocalSaveOperation('export', [assets, String(entryId), filename, result.filePaths[0]]);
});
ipcMain.handle('local:import', (_event, { assets, entryId, filename, source, localSource, storageRoot }) => {
  if (active) throw new Error('stop the active transfer before replacing a local save');
  if (localSource === 'localfolder') return withStorage(() => localFolder.replace(entryId, filename, source), entryId, storageRoot);
  if (localSource === 'pc') return withStorage(() => pcStore.replace(entryId, filename, source), entryId, storageRoot);
  return runLocalSaveOperation('import', [assets, String(entryId), filename, source]);
});
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('updates:check', () => checkForUpdates(app.getVersion(), { proxyUrl: loadSettings().proxyUrl }));
ipcMain.handle('updates:open', (_event, downloadUrl) => {
  if (!isUpdateUrl(downloadUrl)) {
    throw new Error('Invalid update download URL');
  }
  return shell.openExternal(downloadUrl);
});
// Function = Network Actions
function requireNetworkWindow(event) {
  if (!['win32', 'linux'].includes(process.platform)) throw new Error('Network settings are only available on Windows and Linux.');
  const frame = event.senderFrame;
  const appPage = pathToFileURL(path.join(__dirname, 'index.html')).href;
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      !frame || frame !== event.sender.mainFrame || frame.url.split(/[?#]/, 1)[0] !== appPage) {
    throw new Error('Open network settings from the GarlicTransfer window.');
  }
}

ipcMain.handle('windows:firewall-helper', event => {
  requireNetworkWindow(event);
  return allowFirewallAccess();
});
ipcMain.handle('windows:network-status', (event, host) => {
  requireNetworkWindow(event);
  return getNetworkStatus(host);
});
// Function = Network Change
async function changeNetwork(event, action) {
  requireNetworkWindow(event);
  requireStableNetwork();
  if (active || hasActiveSaveJob()) throw new Error('Finish the active transfer or save operation before changing network settings.');
  networkChangePending = true;
  try {
    return await action();
  } finally {
    networkChangePending = false;
  }
}
ipcMain.handle('windows:adapter-properties', (event, host, interfaceIndex) =>
  changeNetwork(event, () => openAdapterProperties(host, interfaceIndex)));
ipcMain.handle('windows:set-network-profile', (event, host, interfaceIndex, profile) =>
  changeNetwork(event, () => setNetworkProfile(host, interfaceIndex, profile)));
ipcMain.handle('transfer:discover', (_event, options) => getConsoles(options));
ipcMain.handle('transfer:power', () => {
  if (active && active.kind === 'upload' && active.process && active.process.exitCode === null) {
    active.process.stdin.write('power\n');
  }
});
ipcMain.handle('transfer:cancel', stopActive);
ipcMain.handle('device:authorize', async (_event, options) => {
  if (deviceAuthorizationPending) throw new Error('Installation authorization is already in progress');
  const settings = loadSettings();
  const serverUrl = String(options?.serverUrl || settings.serverUrl);
  const proxyUrl = normalizeProxyUrl(options?.proxyUrl ?? settings.proxyUrl);
  deviceAuthorizationPending = true;
  try {
    const result = await authorizeDevice({
      serverUrl,
      proxyUrl,
      name: settings.uploadDisplayName || 'GarlicTransfer installation',
      onPending: detail => {
        if (window && !window.isDestroyed()) window.webContents.send('device:event', { type: 'pending', ...detail });
      },
      openExternal: uri => shell.openExternal(uri),
      onBrowserOpenFailed: (detail, error) => {
        if (window && !window.isDestroyed()) window.webContents.send('device:event', { type: 'browser-open-failed', ...detail });
        const code = String(error?.message || '').match(/0x[0-9a-f]+/i)?.[0];
        send('log', { message: `[authorization] Could not open the default browser${code ? ` (${code})` : ''}. Copy the authorization link into a browser to continue.` });
      },
    });
    saveSettings({ ...loadSettings(), serverUrl, proxyUrl, ...result });
    return { installationId: result.installationId, authorizedUser: result.authorizedUser };
  } finally {
    deviceAuthorizationPending = false;
  }
});
ipcMain.handle('settings:get', () => loadSettings());
// Function = Save Privacy Mode
ipcMain.handle('settings:youtube-mode', (_event, enabled) => {
  if (typeof enabled !== 'boolean') throw new TypeError('Choose whether Privacy mode is enabled.');
  saveSettings({ ...loadSettings(), youtubeMode: enabled });
  return enabled;
});
// Function = Save Worker Mode
ipcMain.handle('settings:worker-mode', (_event, enabled) => {
  if (typeof enabled !== 'boolean') throw new TypeError('Choose local or GarlicWorker mode.');
  saveSettings({ ...loadSettings(), useRemoteOracle: enabled });
  return enabled;
});
ipcMain.handle('settings:test-proxy', async (_event, options) => {
  try { return await testProxy(options); }
  catch (error) { return { error: error.message }; }
});
ipcMain.handle('settings:set', (_event, settings) => {
  const previous = loadSettings();
  const storageChanged = typeof settings?.output === 'string' && previous?.output
    && path.resolve(settings.output) !== path.resolve(previous.output);
  if (storageChanged && (active || hasActiveSaveJob() || storageOperations)) {
    throw new Error('Finish the current transfer or save operation before changing Save storage.');
  }
  const updated = { ...settings };
  if (typeof previous?.useRemoteOracle === 'boolean') updated.useRemoteOracle = previous.useRemoteOracle;
  if (typeof previous?.youtubeMode === 'boolean') updated.youtubeMode = previous.youtubeMode;
  saveSettings(updated);
  return resolvedInterfaceLanguage(settings.uiLanguage) !== interfaceLanguage;
});
ipcMain.handle('settings:reload-language', async (event) => {
  if (!window || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame || active || confirmationPending) return false;
  const language = resolvedInterfaceLanguage(loadSettings().uiLanguage);
  if (language !== interfaceLanguage) await loadInterface(language, 'settings');
  return true;
});

// Function = Confirmation
ipcMain.handle('app:confirm', async (event, message) => {
  if (typeof message !== 'string' || !message.trim() || message.length > 4096) {
    throw new Error('Enter a confirmation message up to 4096 characters.');
  }
  const owner = window;
  if (!owner || owner.isDestroyed() || event?.sender !== owner.webContents
      || event.sender.isDestroyed?.() || confirmationPending) return false;
  confirmationPending = true;
  try {
    const result = await dialog.showMessageBox(owner, {
      type: 'question', title: 'GarlicTransfer', message: message.trim(),
      buttons: [i18n.t('Cancel'), i18n.t('Continue')], defaultId: 0, cancelId: 0, noLink: true,
    });
    return window === owner && !owner.isDestroyed() && !event.sender.isDestroyed?.() && result.response === 1;
  } finally {
    confirmationPending = false;
  }
});

// Function = Account Actions
ipcMain.handle('accounts:get', () => accountStore.getState());
ipcMain.handle('accounts:add', (_event, id, name) => accountStore.add(id, name));
ipcMain.handle('accounts:rename', (_event, id, name) => accountStore.rename(id, name));
ipcMain.handle('accounts:remove', (_event, id) => accountStore.remove(id));
ipcMain.handle('accounts:select', (_event, id) => accountStore.select(id));
ipcMain.handle('accounts:display-mode', (_event, mode) => accountStore.setDisplayMode(mode));
ipcMain.handle('accounts:use-current', (_event, value) => accountStore.setUseCurrent(value));

registerSaveEditor({
  titleName,
  ipcMain,
  app,
  dialog,
  shell,
  python: pythonBin(),
  resourceRoot,
  workDir,
  pcStore,
  storageAccess: withStorage,
  localFolder,
  requireLocalFolderAvailable: requireTransferAvailable,
  requireStableNetwork,
  ensureLocalWorker: host => localHelper.ensure(host),
});

// Function = Skin Folder
function skinsFolder() { return externalSkinsFolder(app.isPackaged, app.getPath('exe'), app.getAppPath()); }
ipcMain.handle('skins:list', () => loadSkins(path.join(__dirname, 'skins'), skinsFolder()));
ipcMain.handle('skins:mascot', (_event, id) => getSkinMascot(path.join(__dirname, 'skins'), skinsFolder(), id));
ipcMain.handle('skins:theme', (_event, id) => getSkinTheme(path.join(__dirname, 'skins'), skinsFolder(), id));
ipcMain.handle('skins:open', async () => {
  const folder = skinsFolder(); fs.mkdirSync(folder, { recursive: true });
  const error = await shell.openPath(folder); if (error) throw new Error(error);
  return folder;
});
