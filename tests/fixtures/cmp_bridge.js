/* Offline UI fixture: no console or worker connections. */
(function installFixture(window) {
  const users = [{ id: '11223344', name: 'Alex' }, { id: '22aabbcc', name: 'Taylor' }];
  const entries = [
    { id: 122, owner: users[0].id, title: 'PPSA12345', name: 'Adventure Game', kind: 'save', size: 0x1800000, downloaded: true },
    { id: 123, owner: users[0].id, title: 'PPSA54321', name: 'Racing Game', kind: 'save', size: 0x800000, downloaded: true },
    { id: 124, owner: users[1].id, title: 'PPSA12345', name: 'Adventure Game', kind: 'save', size: 0x1000000, downloaded: true },
  ];
  const local = entries.map((entry) => ({ ...entry, files: [
    { file: 'sdimg_DATA', path: `/user/home/${entry.owner}/savedata_prospero/${entry.title}/sdimg_DATA`, size: entry.size - 2048, sha256: 'demo' },
    { file: 'sdimg_sce_sdmemory', path: `/user/home/${entry.owner}/savedata_prospero/${entry.title}/sdimg_sce_sdmemory`, size: 2048, sha256: 'demo' },
  ] }));
  const calls = { downloads: [], uploads: [], exports: [], imports: [], settings: [], workerModes: [] };
  // Like the app, several parts of the page can listen at once.
  const listeners = [];
  const listener = (event) => { for (const callback of [...listeners]) callback(event); };
  let settings = { uiLayout: 'cmp', output: '/profiles', assets: '/profiles', metadata: '', useRemoteOracle: true, serverUrl: 'https://example.invalid', workerKey: 'TEST-ONLY' };
  window.cmpFixture = { users, entries, local, calls, emit: (event) => listener(event), get settings() { return settings; } };
  window.confirm = () => true;
  window.alert = () => {};
  if (window.HTMLDialogElement && !window.HTMLDialogElement.prototype.showModal) {
    window.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    window.HTMLDialogElement.prototype.close = function close() { this.open = false; };
  }
  window.saveTransfer = {
    confirm: async message => window.confirm(message),
    pairingAvailable: true, firewallAvailable: false,
    getSettings: async () => ({ ...settings }), saveSettings: async (value) => { settings = { ...value }; calls.settings.push(value); },
    setWorkerMode: async enabled => { settings = { ...settings, useRemoteOracle: enabled }; calls.workerModes.push(enabled); return enabled; },
    version: async () => '0.3.1-cmp-skin1', pairingStatus: async () => true,
    discover: async () => [{ type: 'PS5', host: '192.168.0.125', hostId: 'HOST1', firmware: '13600000', name: 'PS5 · Demo' }],
    localProfiles: async () => ({ profiles: [{ id: 'HOST1', name: 'Demo console', path: '/profiles/HOST1', users: users.map((user) => user.id), save_count: 6 }] }),
    localSaves: async () => ({ entries: local, warnings: [] }), users: async () => users,
    storageState: async () => ({ libraryRoot: settings.output, root: `${settings.output.replace(/[\\/]+$/, '')}/Saves`, warnings: [] }),
    storageInventory: async () => {
      const state = await window.saveTransfer.storageState();
      const result = await window.saveTransfer.localSaves(state.root);
      return { ...result, ...state, users: result.users || users, entries: (result.entries || []).map(entry => ({ ...entry,
        accountId: entry.accountId || entry.owner, localSource: 'pc', storage: true, kind: 'save', downloaded: true })) };
    },
    inventory: async () => ({ entries, users }),
    onEvent: (callback) => { listeners.push(callback); },
    download: async (value) => { calls.downloads.push(value); listener({ type: 'entries', entries, users }); listener({ type: 'ready', message: 'Offline preview · choose the saves to download', users }); },
    select: async (ids) => { calls.downloads.push(ids); },
    cancel: async () => {}, finish: async () => listener({ type: 'done', message: 'Session finished.' }),
    upload: async (value) => { calls.uploads.push(value); listener({ type: 'error', message: 'Offline test: no upload was sent.' }); },
    exportLocalSave: async (value) => { calls.exports.push(value); return { destination: '/exports/save' }; },
    importLocalSave: async (value) => { calls.imports.push(value); },
    chooseExternalFolder: async () => '/external/PPSA99999', chooseExternalSave: async () => '/external/PPSA99999/sdimg_DATA',
    chooseOutput: async () => null, chooseAssets: async () => null, chooseMetadata: async () => null,
    power: async () => {}, pair: async () => {}, runFirewallHelper: async () => {},
    openAdapterProperties: async () => ({ opened: 'connections', interfaceAlias: '' }),
  };
  // Function = Resign Fixture
  const resigned = new Map();
  let resignSequence = 0;
  window.saveEditor = new Proxy({
    onEvent: () => {},
    async prepareResign(options) {
      const defaultName = `${options.targetTitleId ? `${options.targetTitleId}-` : ''}${options.filename}-resigned.zip`;
      const inputs = await window.saveEditor.localFile(options);
      const result = await window.saveEditor.run({ ...options, operation: 'resign', inputs, output: '/fixture/resigned.zip' });
      if (!result) return null;
      const temporaryId = `fixture-resign-${++resignSequence}`;
      resigned.set(temporaryId, { options, defaultName });
      return { temporaryId, accountId: options.accountId, saveCount: 1, platform: options.platform || 'ps5', defaultName };
    },
    async finishResign({ temporaryId, action }) {
      const ready = resigned.get(temporaryId);
      if (!ready) throw new Error('The prepared resign result was released.');
      if (action === 'export') {
        const output = await window.saveEditor.chooseOutput(ready.defaultName);
        if (!output) return { canceled: true };
        resigned.delete(temporaryId);
        return { action, output };
      }
      const moved = Object.prototype.hasOwnProperty.call(window.saveEditor, 'publishLocalFolder')
        ? await window.saveEditor.publishLocalFolder({ ...ready.options, operation: 'resign' }) : { saveCount: 1, paths: [] };
      resigned.delete(temporaryId);
      return { action, accountId: ready.options.accountId, ...moved };
    },
    async releaseResign(id) { resigned.delete(id); return true; },
  }, { get: (target, key) => target[key] || (async () => null) });
})(window);
