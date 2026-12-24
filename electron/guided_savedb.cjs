'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { fetchRemote } = require('./proxy.cjs');
const { inspectInputs } = require('./save_platform.cjs');
const { consoleProfilePath, consoleManifestPath } = require('./folder_paths.js');
const { readManifestEntry, localSaveFile } = require('./download_layout.cjs');
const { readSfoFile, readChivesFile, scanWorkspace } = require('./workspace_saves.cjs');
const { saveFileName } = require('./save_names.cjs');

const TITLE = /^(?:PPSA|CUSA)\d{5}$/;
const MAX_ARCHIVE_BYTES = 520 * 1024 * 1024;

function titleId(value) {
  const title = String(value || '').toUpperCase();
  if (!TITLE.test(title)) throw new Error('Choose a valid PS4 or PS5 game.');
  return title;
}

function remoteSettings(settings) {
  if (!settings.workerKey || !settings.installationId) throw new Error('Sign in to GarlicSaves first.');
  const base = new URL(settings.serverUrl);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('Invalid GarlicSaves server URL.');
  }
  return { base: base.href.replace(/\/+$/, ''), headers: { 'X-Worker-Key': settings.workerKey } };
}

async function responseError(response) {
  if (response.status === 404) return new Error('Save DB is unavailable on this server or the save was removed.');
  if (response.status === 401 || response.status === 403) return new Error('Authorize GarlicTransfer with your GarlicSaves account again.');
  return new Error(`GarlicSaves returned HTTP ${response.status}.`);
}

async function catalogPage(settings, title, page, fetchImpl) {
  const { base, headers } = remoteSettings(settings);
  const url = `${base}/api/v1/savedb?title_id=${encodeURIComponent(title)}&page=${page}`;
  const response = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20000) }, settings.proxyUrl);
  if (!response.ok) throw await responseError(response);
  const body = await response.json();
  if (!Array.isArray(body.entries)) throw new Error('Invalid Save DB catalog response.');
  return { hasNext: body.has_next, entries: body.entries.map(entry => {
    if (!Number.isSafeInteger(entry.id) || entry.id < 1 || entry.title_id !== title) throw new Error('Save DB returned an invalid game match.');
    return { id: entry.id, title: String(entry.title || title), titleId: title,
      description: String(entry.description || ''), score: Number(entry.score || 0) };
  }) };
}

async function catalog(settings, title, fetchImpl = fetchRemote) {
  title = titleId(title);
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const result = await catalogPage(settings, title, page, fetchImpl);
    rows.push(...result.entries);
    if (!result.hasNext) return rows;
  }
  throw new Error('Save DB returned too many pages.');
}

async function availableTitles(settings, titles, fetchImpl = fetchRemote) {
  const ids = [...new Set(titles.map(titleId))];
  const found = new Set();
  let next = 0;
  let incomplete = false;
  // Only read the first page, with bounded parallelism across unique title IDs.
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (next < ids.length) {
      const title = ids[next++];
      try {
        if ((await catalogPage(settings, title, 1, fetchImpl)).entries.length) found.add(title);
      } catch {
        incomplete = true;
      }
    }
  }));
  return { titles: ids.filter(title => found.has(title)), incomplete };
}

async function downloadArchive(settings, title, id, output, signal, fetchImpl = fetchRemote) {
  const { base, headers } = remoteSettings(settings);
  const response = await fetchImpl(`${base}/api/v1/savedb/${id}/download?title_id=${encodeURIComponent(title)}`,
    { headers, redirect: 'error', signal }, settings.proxyUrl);
  if (!response.ok) throw await responseError(response);
  const size = Number(response.headers.get('content-length') || 0);
  if (size > MAX_ARCHIVE_BYTES || !response.body) throw new Error('Save DB archive is too large or empty.');
  let length = 0;
  const limit = new Transform({ transform(chunk, _encoding, callback) {
    length += chunk.length;
    callback(length > MAX_ARCHIVE_BYTES ? new Error('Save DB archive is too large.') : null, chunk);
  } });
  const handle = await fs.open(output, 'wx', 0o600);
  try { await pipeline(Readable.fromWeb(response.body), limit, handle.createWriteStream(), { signal }); }
  finally { await handle.close(); }
  if (!length || (size && length !== size)) throw new Error('Save DB archive download was incomplete.');
}

function slotKey(filename) {
  return filename.toLowerCase().replace(/^sdimg_/, '');
}

async function replacementSlots(workspace, game, platform, signal) {
  const scan = await scanWorkspace(workspace, undefined, undefined, signal);
  if (scan.error) throw scan.error;
  const slots = new Map();
  if (!scan.candidates.length || scan.candidates.length !== scan.sfoCandidates.length) {
    throw new Error('Each save slot needs its own sce_sys/param.sfo.');
  }
  for (const { root, sfo } of scan.candidates) {
    const { titleId: slotTitle, saveDirectory } = await readSfoFile(sfo, scan.sfoInfo);
    if (slotTitle !== game) throw new Error('The save metadata does not match the selected game.');
    let filename = saveDirectory;
    if (platform === 'ps5') {
      try {
        const metadata = await readChivesFile(scan, path.join(root, 'chives.json'));
        if (metadata.title_id && metadata.title_id !== game) throw new Error('The save metadata does not match the selected game.');
        filename = metadata.encrypted_name || filename;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (!saveFileName(filename) || !slotKey(filename) || (platform === 'ps4' && /\.bin$/i.test(filename))) {
      throw new Error('The archive does not identify a valid save slot name.');
    }
    const key = slotKey(filename);
    if (slots.has(key)) throw new Error('The archive contains duplicate save slot names.');
    slots.set(key, root);
  }
  const roots = [...slots.values()];
  for (const { filename } of scan.files) {
    if (roots.filter(root => filename.startsWith(root + path.sep)).length !== 1) {
      throw new Error('Keep each save slot in its own folder with its metadata and files.');
    }
  }
  return slots;
}

function createGuidedSaves({ storageRoot, loadSettings, assertNoTransfer, fsImpl = fs }) {
  const sessions = new Map();
  function session(id) {
    const record = sessions.get(id);
    if (!record) throw new Error('Start a new guided session.');
    return record;
  }
  async function begin(hostId) {
    if (!/^[0-9a-f]{12}$/i.test(hostId || '')) throw new Error('Select a paired PS5 with a known console ID.');
    remoteSettings(loadSettings());
    const library = storageRoot();
    await fsImpl.mkdir(library, { recursive: true });
    const root = path.join(await fsImpl.realpath(library), 'Guided Backups');
    await fsImpl.mkdir(root, { recursive: true, mode: 0o700 });
    if ((await fsImpl.lstat(root)).isSymbolicLink()) throw new Error('Linked backup folders are not supported.');
    const backupRoot = await fsImpl.mkdtemp(path.join(root, 'PS5-'));
    const id = randomUUID();
    const record = { id, hostId, root: backupRoot, metadata: consoleManifestPath(backupRoot, hostId),
      output: consoleProfilePath(backupRoot, hostId), assets: path.join(backupRoot, 'Saves') };
    sessions.set(id, record);
    return { ...record };
  }
  function verifyBackup(id, selection) {
    const record = session(id);
    const game = titleId(selection.titleId);
    const entry = readManifestEntry(record.metadata, selection.libraryEntryId);
    if (entry.titleId !== game || entry.userId !== selection.userId
        || !/^(?!0+$)[0-9a-f]{16}$/i.test(entry.accountId)
        || (selection.accountId && selection.accountId.toLowerCase() !== entry.accountId.toLowerCase())) {
      throw new Error('The downloaded backup does not match the chosen game and PS5 user.');
    }
    const files = entry.files.map(file => localSaveFile(record.metadata, selection.libraryEntryId, file.file)).sort();
    if (!files.length) throw new Error('The original save backup is missing.');
    const previous = record.backup?.files;
    if (previous && (previous.length !== files.length || previous.some((file, index) => file !== files[index]))) {
      throw new Error('The original backup has changed. Back up the game again before uploading.');
    }
    record.backup = { libraryEntryId: selection.libraryEntryId, titleId: game, userId: entry.userId,
      accountId: entry.accountId, files };
    return { fileCount: files.length, folder: record.root };
  }
  async function prepare({ id, entryId, inputs }, { signal, python, resourceRoot, workDir, runZip, runSaveJob, readEncryptedResult, titleName, sender, temporaryStore }) {
    await assertNoTransfer();
    const record = session(id);
    if (!record.backup) throw new Error('Back up the original console save first.');
    const importing = Array.isArray(inputs) && inputs.length > 0;
    if (importing ? entryId != null || inputs.length > 2 || inputs.some(file => typeof file !== 'string' || !path.isAbsolute(file))
      : !Number.isSafeInteger(entryId) || entryId < 1) throw new Error('Choose one save to import or select a Save DB entry.');
    verifyBackup(id, record.backup);
    const { titleId: game, accountId } = record.backup;
    const settings = loadSettings();
    const replacement = await fsImpl.mkdtemp(path.join(record.root, 'replacement-'));
    const input = path.join(replacement, 'community.zip'), extracted = path.join(replacement, 'workspace');
    let workspace = extracted, decrypted;
    const platform = game.startsWith('PPSA') ? 'ps5' : 'ps4';
    record.prepared = null;
    try {
      if (importing) {
        const localZip = inputs.length === 1 && /\.zip$/i.test(inputs[0]);
        if (!localZip && inputs.some(file => /\.zip$/i.test(file))) throw new Error('Choose the ZIP by itself.');
        let inspection;
        try { inspection = await inspectInputs(inputs, { python, resourceRoot, workDir, signal }); }
        catch (error) {
          if (!localZip || signal?.aborted) throw error;
        }
        if (!inspection?.saveCount && localZip) {
          await runZip(python, resourceRoot, workDir, 'extract-community', inputs[0], workspace, { signal });
        } else {
          if (inspection?.saveCount !== 1 || inspection.platform !== platform
              || (!localZip && inspection.inputs.length !== (platform === 'ps4' ? 2 : 1))) {
            throw new Error('Choose one encrypted save for the selected PS4 or PS5 game.');
          }
          // Decrypt first so we can check the save's own title ID before signing it.
          decrypted = await runSaveJob({ ...settings, operation: 'decrypt', inputs: inspection.inputs, platform, titleId: game,
            useRemoteOracle: true, retainDecryptedArchive: false, temporaryStore, python, resourceRoot, workDir, sender, signal, titleName });
          workspace = decrypted.workspace;
        }
      } else {
        await downloadArchive(settings, game, entryId, input, signal);
        await runZip(python, resourceRoot, workDir, 'extract-community', input, workspace, { signal });
      }
      const slots = await replacementSlots(workspace, game, platform, signal);
      const images = path.join(replacement, 'encrypted');
      await fsImpl.mkdir(images);
      const output = path.join(replacement, 'encrypted.zip'), result = path.join(replacement, 'result');
      for (const [slot, root] of slots) {
        await runSaveJob({ ...settings, operation: 'encrypt', platform, workspace: root, output, accountId, expectedTitleId: game,
          useCurrentAccount: false, targetTitleId: undefined, replacementKeystone: undefined,
          useRemoteOracle: true, singleSaveOnly: true, temporaryStore, python, resourceRoot, workDir, sender, signal, titleName });
        await runZip(python, resourceRoot, workDir, 'extract', output, result, { signal });
        const { image, companion } = await readEncryptedResult(result, platform, signal);
        if (slotKey(path.basename(image)) !== slot) throw new Error('GarlicSaves returned a different save slot.');
        for (const file of [image, companion].filter(Boolean)) {
          const filename = path.basename(file);
          if (!saveFileName(filename)) throw new Error('GarlicSaves returned an invalid save filename.');
          await fsImpl.copyFile(file, path.join(images, filename), constants.COPYFILE_EXCL);
        }
        await fsImpl.rm(result, { recursive: true, force: true });
        await fsImpl.unlink(output);
      }
      record.prepared = { entryId, accountId, titleId: game, userId: record.backup.userId,
        externalImage: images };
      return { titleId: game, backupFolder: record.root, slotCount: slots.size };
    } finally {
      if (decrypted?.temporaryId) await temporaryStore.release(decrypted.temporaryId).catch(() => {});
      await fsImpl.rm(extracted, { recursive: true, force: true }).catch(() => {});
      await fsImpl.rm(input, { force: true }).catch(() => {});
      if (!record.prepared) await fsImpl.rm(replacement, { recursive: true, force: true }).catch(() => {});
    }
  }
  function uploadOptions(id, options) {
    const record = session(id);
    if (!record.prepared || !record.backup) throw new Error('Prepare the replacement after backing up the original save.');
    if (String(options.hostId).toLowerCase() !== record.hostId.toLowerCase()) throw new Error('The receiving PS5 changed. Start again.');
    verifyBackup(id, record.backup);
    if (record.prepared.accountId !== record.backup.accountId || record.prepared.titleId !== record.backup.titleId
        || record.prepared.userId !== record.backup.userId) {
      throw new Error('The replacement must be resigned again for the selected PS5 user.');
    }
    return { ...options, useRemoteOracle: true, consoleManifest: true, profileRoot: record.root,
      libraryRoot: record.root, metadata: record.metadata, output: record.output, assets: record.assets,
      storage: false, userId: record.backup.userId, userName: 'user', entryIds: [record.backup.libraryEntryId], uploadKind: 'external',
      externalImage: record.prepared.externalImage, externalAccountId: record.backup.accountId,
      titleId: record.backup.titleId, historyTitles: [record.backup.titleId] };
  }
  return { begin, verifyBackup, prepare, uploadOptions, catalog: game => catalog(loadSettings(), game),
    availableTitles: titles => availableTitles(loadSettings(), titles) };
}

module.exports = { createGuidedSaves, catalog, availableTitles, titleId };
