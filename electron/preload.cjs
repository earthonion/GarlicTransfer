const { contextBridge, ipcRenderer } = require('electron');

// Function Account Bridge
contextBridge.exposeInMainWorld('saveAccounts', {
  getState: () => ipcRenderer.invoke('accounts:get'),
  add: (id, name = '') => ipcRenderer.invoke('accounts:add', id, name),
  rename: (id, name) => ipcRenderer.invoke('accounts:rename', id, name),
  remove: id => ipcRenderer.invoke('accounts:remove', id),
  select: id => ipcRenderer.invoke('accounts:select', id),
  setDisplayMode: mode => ipcRenderer.invoke('accounts:display-mode', mode),
  setUseCurrent: value => ipcRenderer.invoke('accounts:use-current', value),
  onBeforeClose: (flush, resume) => {
    if (typeof flush !== 'function' || typeof resume !== 'function') throw new TypeError('Account close callbacks are required.');
    const listener = async (_event, token) => {
      if (typeof token !== 'string' || token.length > 128) return;
      try {
        await flush();
        ipcRenderer.send('accounts:flushed', token, { ok: true });
      } catch (error) {
        ipcRenderer.send('accounts:flushed', token, { ok: false, error: String(error?.message || 'Could not save account names.').slice(0, 2048) });
      }
    };
    const canceled = () => resume();
    ipcRenderer.on('accounts:flush', listener);
    ipcRenderer.on('accounts:close-cancelled', canceled);
    ipcRenderer.send('accounts:ready');
    return () => {
      ipcRenderer.removeListener('accounts:flush', listener);
      ipcRenderer.removeListener('accounts:close-cancelled', canceled);
    };
  },
});

contextBridge.exposeInMainWorld('saveTransfer', {
  appearanceReady: () => ipcRenderer.send('app:appearance-ready'),
  confirm: (message) => ipcRenderer.invoke('app:confirm', message),
  garlicStatus: (force = false) => ipcRenderer.invoke('garlic:status', { force }),
  watchGarlicStatus: on => ipcRenderer.invoke('garlic:status-watch', { on: on === true }),
  onGarlicStatus: callback => {
    const listener = (_event, update) => callback(update);
    ipcRenderer.on('garlic:status-update', listener);
    return () => ipcRenderer.removeListener('garlic:status-update', listener);
  },
  openGarlicStats: () => ipcRenderer.invoke('garlic:open-stats'),
  bugReport: (log, problem) => ipcRenderer.invoke('help:bug-report', log, problem),
  bugSummary: problem => ipcRenderer.invoke('help:bug-summary', problem),
  openIssues: () => ipcRenderer.invoke('help:open-issues'),
  openErrorLookup: code => ipcRenderer.invoke('help:error-lookup', code),
  networkCheck: ps5 => ipcRenderer.invoke('network:check', ps5),
  openNetworkSettings: kind => ipcRenderer.invoke('network:open-settings', kind),
  networkRepair: () => ipcRenderer.invoke('network:repair'),
  history: () => ipcRenderer.invoke('history:list'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  getSkins: () => ipcRenderer.invoke('skins:list'),
  getSkinMascot: (id) => ipcRenderer.invoke('skins:mascot', id),
  getSkinTheme: (id) => ipcRenderer.invoke('skins:theme', id),
  openSkinsFolder: () => ipcRenderer.invoke('skins:open'),
  pairingAvailable: true,
  firewallAvailable: process.platform === 'win32',
  networkStatusAvailable: process.platform === 'win32' || process.platform === 'linux',
  runFirewallHelper: () => ipcRenderer.invoke('windows:firewall-helper'),
  getNetworkStatus: host => ipcRenderer.invoke('windows:network-status', host),
  openAdapterProperties: (host, interfaceIndex) => ipcRenderer.invoke('windows:adapter-properties', host, interfaceIndex),
  setNetworkProfile: (host, interfaceIndex, profile) => ipcRenderer.invoke('windows:set-network-profile', host, interfaceIndex, profile),
  chooseOutput: () => ipcRenderer.invoke('dialog:output'),
  chooseMetadata: () => ipcRenderer.invoke('dialog:metadata'),
  chooseAssets: () => ipcRenderer.invoke('dialog:assets'),
  chooseExternalFolder: () => ipcRenderer.invoke('dialog:external-folder'),
  chooseExternalSave: (output) => ipcRenderer.invoke('dialog:external-save', { output }),
  chooseExternalZip: (output) => ipcRenderer.invoke('dialog:external-zip', { output }),
  externalInfo: (image) => ipcRenderer.invoke('upload:external-info', { image }),
  useDroppedUploadItem: (droppedPath, output) => ipcRenderer.invoke('upload:dropped-item', { droppedPath, output }),
  exportEntryZip: (output, entryId, suggestedName, storage = false) => ipcRenderer.invoke('dialog:export-zip', { output, entryId, suggestedName, storage }),
  pair: (options) => ipcRenderer.invoke('transfer:pair', options),
  guidedBegin: hostId => ipcRenderer.invoke('guided:begin', hostId),
  guidedCatalog: titleId => ipcRenderer.invoke('guided:catalog', titleId),
  guidedAvailableTitles: titles => ipcRenderer.invoke('guided:available-titles', titles),
  guidedBackup: (id, selection) => ipcRenderer.invoke('guided:backup', { id, selection }),
  guidedPrepare: (id, entryId, inputs) => ipcRenderer.invoke('guided:prepare', { id, entryId, inputs }),
  guidedUpload: (id, options) => ipcRenderer.invoke('guided:upload', { id, options }),
  onGuidedEvent: callback => {
    const listener = (_event, detail) => callback(detail);
    ipcRenderer.on('guided:event', listener);
    return () => ipcRenderer.removeListener('guided:event', listener);
  },

  pairingStatus: (identity) => ipcRenderer.invoke('transfer:pair-status', identity),
  pairingInfo: (identity) => ipcRenderer.invoke('transfer:pair-info', identity),
  pairingInfos: (identities) => ipcRenderer.invoke('transfer:pair-infos', identities),
  forgetPairing: (identity) => ipcRenderer.invoke('transfer:forget-pairing', identity),
  clearPairings: () => ipcRenderer.invoke('transfer:clear-pairings'),
  supportLinks: () => ipcRenderer.invoke('support:links'),
  openSupport: (id) => ipcRenderer.invoke('support:open', id),
  priorityStatus: () => ipcRenderer.invoke('priority:status'),
  localOracleTest: host => ipcRenderer.invoke('local-oracle:test', host),
  priorityOpen: (kind) => ipcRenderer.invoke('priority:open', kind),
  download: (options) => ipcRenderer.invoke('transfer:download', options),
  openDownloadFolder: (selected) => ipcRenderer.invoke('transfer:open-download-folder', selected),
  select: (entryIds) => ipcRenderer.invoke('transfer:select', entryIds),
  finish: () => ipcRenderer.invoke('transfer:finish'),
  upload: (options) => ipcRenderer.invoke('transfer:upload', options),
  users: (metadataPath) => ipcRenderer.invoke('transfer:users', metadataPath),
  inventory: (metadataPath) => ipcRenderer.invoke('transfer:inventory', metadataPath),
  localSaves: (assets) => ipcRenderer.invoke('local:inventory', assets),
  localProfiles: (assets) => ipcRenderer.invoke('local:profiles', assets),
  storageState: () => ipcRenderer.invoke('storage:state'),
  storageInventory: () => ipcRenderer.invoke('storage:inventory'),
  exportLocalSave: (options) => ipcRenderer.invoke('local:export', options),
  importLocalSave: (options) => ipcRenderer.invoke('local:import', options),
  discover: (options) => ipcRenderer.invoke('transfer:discover', options),
  power: () => ipcRenderer.invoke('transfer:power'),
  cancel: () => ipcRenderer.invoke('transfer:cancel'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:set', settings),
  setWorkerMode: enabled => ipcRenderer.invoke('settings:worker-mode', enabled),
  setYouTubeMode: enabled => ipcRenderer.invoke('settings:youtube-mode', enabled),
  testProxy: (options) => ipcRenderer.invoke('settings:test-proxy', options),
  authorizeDevice: (options) => ipcRenderer.invoke('device:authorize', options),
  onDeviceEvent: (callback) => {
    const listener = (_event, detail) => callback(detail);
    ipcRenderer.on('device:event', listener);
    return () => ipcRenderer.removeListener('device:event', listener);
  },
  reloadLanguage: () => ipcRenderer.invoke('settings:reload-language'),
  version: () => ipcRenderer.invoke('app:version'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  openUpdate: (downloadUrl) => ipcRenderer.invoke('updates:open', downloadUrl),
  openReleaseLink: (url) => ipcRenderer.invoke('updates:open-link', url),
  onEvent: (callback) => {
    const listener = (_event, detail) => callback(detail);
    ipcRenderer.on('transfer:event', listener);
    return () => ipcRenderer.removeListener('transfer:event', listener);
  },
});

contextBridge.exposeInMainWorld('saveEditor', {
  cancel: () => ipcRenderer.invoke('save-editor:cancel'),
  chooseInput: () => ipcRenderer.invoke('save-editor:choose-input'),
  chooseSaveZip: () => ipcRenderer.invoke('save-editor:choose-zip'),
  chooseKeystone: () => ipcRenderer.invoke('save-editor:choose-keystone'),
  readKeystone: path => ipcRenderer.invoke('save-editor:read-keystone', path),
  prepareExternalEncrypt: path => ipcRenderer.invoke('save-editor:prepare-external-encrypt', path),
  encryptExternal: options => ipcRenderer.invoke('save-editor:encrypt-external', options),
  openLocalFolder: root => ipcRenderer.invoke('save-editor:localfolder-open', root),
  publishLocalFolder: options => ipcRenderer.invoke('save-editor:publish-localfolder', options),
  prepareResign: options => ipcRenderer.invoke('save-editor:prepare-resign', options),
  decryptSelection: options => ipcRenderer.invoke('save-editor:decrypt-selection', options),
  exportOriginalSelection: options => ipcRenderer.invoke('save-editor:export-original-selection', options),
  finishResign: options => ipcRenderer.invoke('save-editor:finish-resign', options),
  releaseResign: id => ipcRenderer.invoke('save-editor:release-resign', id),
  chooseWorkspace: () => ipcRenderer.invoke('save-editor:choose-workspace'),
  chooseOutput: (defaultPath) => ipcRenderer.invoke('save-editor:choose-output', defaultPath),
  localFile: (options) => ipcRenderer.invoke('save-editor:local-file', options),
  backupLocal: (options) => ipcRenderer.invoke('save-editor:backup-local', options),
  encryptLocal: (options) => ipcRenderer.invoke('save-editor:encrypt-local', options),
  info: (root) => ipcRenderer.invoke('save-editor:info', root),
  read: (options) => ipcRenderer.invoke('save-editor:read', options),
  write: (options) => ipcRenderer.invoke('save-editor:write', options),
  readPage: (options) => ipcRenderer.invoke('save-editor:read-page', options),
  askAssistant: options => ipcRenderer.invoke('save-editor:ask-assistant', options),
  wildsInventory: options => ipcRenderer.invoke('save-editor:wilds-inventory', options),
  writePages: (options) => ipcRenderer.invoke('save-editor:write-pages', options),
  add: (root) => ipcRenderer.invoke('save-editor:add', { root }),
  replace: (options) => ipcRenderer.invoke('save-editor:replace', options),
  replaceWithFile: (options) => ipcRenderer.invoke('save-editor:replace-with-file', options),
  delete: (options) => ipcRenderer.invoke('save-editor:delete', options),
  downloadFile: (options) => ipcRenderer.invoke('save-editor:download-file', options),
  // Function = Export Decrypted ZIP
  exportDecrypted: (temporaryId) => ipcRenderer.invoke('save-editor:export-decrypted', temporaryId),
  downloadArchive: (archivePath) => ipcRenderer.invoke('save-editor:download-archive', { archivePath }),
  show: (path) => ipcRenderer.invoke('save-editor:show', path),
  run: (options) => ipcRenderer.invoke('save-editor:job', options),
  releaseTemporary: (id) => ipcRenderer.invoke('save-editor:release-temporary', id),
  onEvent: (callback) => {
    const listener = (_event, detail) => callback(detail);
    ipcRenderer.on('save-editor:event', listener);
    return () => ipcRenderer.removeListener('save-editor:event', listener);
  },
});
