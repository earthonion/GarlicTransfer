// The commands of the backend (src-tauri/core), as the page uses them:
// window.saveTransfer, window.saveAccounts, window.saveEditor.
// Loaded first. Every command goes through `call`, every event through one
// channel, in the order the backend sent them.
import { Channel, invoke } from '@tauri-apps/api/core';

type Listener = (detail: any) => void;
type Command = (...args: any[]) => Promise<any>;

const root = window as any;

/** `call('transfer:download')` is the function that starts a download. */
function call(command: string): Command {
  return async (...args) => {
    try {
      return await invoke('call', { command, args });
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  };
}

/** One function for each command of a group: { chooseOutput: 'output' } calls 'dialog:output'. */
function group(prefix: string, names: Record<string, string>): Record<string, Command> {
  return Object.fromEntries(Object.entries(names).map(([name, command]) => [name, call(`${prefix}:${command}`)]));
}

// ---- Events ----

const listeners = new Map<string, Set<Listener>>();

function on(name: string) {
  return (listener: Listener) => {
    const all = listeners.get(name) || new Set();
    listeners.set(name, all.add(listener));
    return () => { all.delete(listener); };
  };
}

function receive({ name, detail }: { name: string; detail: any }) {
  for (const listener of [...(listeners.get(name) || [])]) {
    try { listener(detail); } catch (error) { console.error(error); }
  }
}

// The tests and the browser preview bring their own backend.
if ('__TAURI_INTERNALS__' in window) connect();

function connect() {
  // ---- Preferences of the versions made with Electron, the first time ----

  const start = root.garlicStart || {};
  try {
    for (const [key, value] of Object.entries(start.preferences || {})) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, String(value));
    }
  } catch { /* storage unavailable */ }

  // ---- Files dropped on the window ----
  // The webview keeps the path of dropped files for the app only: the drag is
  // replayed on the page as the usual events, with files that know their path.

  let over: Element | null = null;
  let accepted = false; // by the last dragover: a drop anywhere else does nothing

  function replay(type: string, target: Element, files: any[], x: number, y: number) {
    const event: any = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, relatedTarget: type === 'dragleave' ? over : null });
    const items = files.map(file => ({ kind: 'file', type: '', getAsFile: () => file, webkitGetAsEntry: () => null }));
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files, items, dropEffect: 'none', effectAllowed: 'all' } });
    target.dispatchEvent(event);
    return event.defaultPrevented && event.dataTransfer.dropEffect !== 'none';
  }

  on('app:drag')(({ type, paths, x, y }) => {
    const [left, top] = [x / devicePixelRatio, y / devicePixelRatio];
    const target = type === 'dragleave' ? null : document.elementFromPoint(left, top) || document.body;
    const files = paths.map((path: string) => ({ path, name: path.split(/[\\/]/).pop() }));
    const before = over;
    over = target;
    if (before && before !== target) replay('dragleave', before, [], left, top);
    if (target && before !== target) replay('dragenter', target, files, left, top);
    if (target && type === 'dragover') accepted = replay(type, target, files, left, top);
    if (type === 'drop') {
      if (target) replay(accepted ? 'drop' : 'dragleave', target, files, left, top);
      over = null;
      accepted = false;
    }
  });
  // A link or an image dropped on the window never replaces the page.
  for (const type of ['dragover', 'drop']) window.addEventListener(type, event => { if (event.isTrusted) event.preventDefault(); });

  // ---- The three groups of the page ----

  const withOptions = (command: string, name: string) => (value: any) => call(command)({ [name]: value });

  root.saveAccounts = {
    ...group('accounts', { getState: 'get', add: 'add', rename: 'rename', remove: 'remove', select: 'select', setDisplayMode: 'display-mode', setUseCurrent: 'use-current' }),
    /** `flush` saves the names being typed before the window closes; `resume` when it stays open. */
    onBeforeClose(flush: () => Promise<void>, resume: () => void) {
      const stop = [
        on('accounts:flush')(async () => {
          try {
            await flush();
            await invoke('flushed', { error: null });
          } catch (error: any) {
            await invoke('flushed', { error: String(error?.message || 'Could not save account names.').slice(0, 2048) });
          }
        }),
        on('accounts:close-cancelled')(() => resume()),
      ];
      return () => stop.forEach(end => end());
    },
  };

  root.saveTransfer = {
    ...group('app', { confirm: 'confirm', version: 'version' }),
    ...group('skins', { getSkins: 'list', getSkinMascot: 'mascot', getSkinTheme: 'theme', openSkinsFolder: 'open' }),
    ...group('windows', { runFirewallHelper: 'firewall-helper', getNetworkStatus: 'network-status', openAdapterProperties: 'adapter-properties', setNetworkProfile: 'set-network-profile' }),
    ...group('dialog', { chooseOutput: 'output', chooseMetadata: 'metadata', chooseAssets: 'assets', chooseExternalFolder: 'external-folder' }),
    ...group('transfer', {
      pair: 'pair', pairingStatus: 'pair-status', pairingInfo: 'pair-info', pairingInfos: 'pair-infos', forgetPairing: 'forget-pairing', clearPairings: 'clear-pairings',
      download: 'download', openDownloadFolder: 'open-download-folder', select: 'select', finish: 'finish', upload: 'upload', users: 'users',
      inventory: 'inventory', discover: 'discover', power: 'power', cancel: 'cancel',
    }),
    ...group('local', { localSaves: 'inventory', localProfiles: 'profiles', exportLocalSave: 'export', importLocalSave: 'import' }),
    ...group('guided', { guidedBegin: 'begin', guidedCatalog: 'catalog', guidedAvailableTitles: 'available-titles' }),
    guidedBackup: (id: string, selection: object) => call('guided:backup')({ id, selection }),
    guidedPrepare: (id: string, entryId?: number, inputs?: string[]) => call('guided:prepare')({ id, entryId, inputs }),
    guidedUpload: (id: string, options: object) => call('guided:upload')({ id, options }),
    onGuidedEvent: on('guided:event'),
    ...group('storage', { storageState: 'state', storageInventory: 'inventory' }),
    ...group('settings', { getSettings: 'get', saveSettings: 'set', setWorkerMode: 'worker-mode', setYouTubeMode: 'youtube-mode', testProxy: 'test-proxy', reloadLanguage: 'reload-language' }),
    ...group('updates', { checkForUpdates: 'check', openUpdate: 'open', openReleaseLink: 'open-link' }),
    ...group('help', { bugReport: 'bug-report', bugSummary: 'bug-summary', openIssues: 'open-issues', openErrorLookup: 'error-lookup' }),
    ...group('network', { networkCheck: 'check', networkRepair: 'repair', openNetworkSettings: 'open-settings' }),
    ...group('history', { history: 'list', clearHistory: 'clear' }),
    ...group('support', { supportLinks: 'links', openSupport: 'open' }),
    ...group('priority', { priorityStatus: 'status', priorityOpen: 'open' }),
    localOracleTest: call('local-oracle:test'),
    openGarlicStats: call('garlic:open-stats'),
    garlicStatus: (force = false) => call('garlic:status')({ force }),
    watchGarlicStatus: (on: boolean) => call('garlic:status-watch')({ on: on === true }),
    onGarlicStatus: on('garlic:status-update'),
    authorizeDevice: call('device:authorize'),
    chooseExternalSave: withOptions('dialog:external-save', 'output'),
    chooseExternalZip: withOptions('dialog:external-zip', 'output'),
    externalInfo: withOptions('upload:external-info', 'image'),
    useDroppedUploadItem: (droppedPath: string, output: string) => call('upload:dropped-item')({ droppedPath, output }),
    exportEntryZip: (output: string, entryId: number | string, suggestedName: string, storage = false) => call('dialog:export-zip')({ output, entryId, suggestedName, storage }),
    appearanceReady: () => { void invoke('appearance_ready'); },
    pairingAvailable: true,
    firewallAvailable: start.platform === 'win32',
    networkStatusAvailable: ['win32', 'linux'].includes(start.platform),
    onDeviceEvent: on('device:event'),
    onEvent: on('transfer:event'),
  };

  root.saveEditor = {
    ...group('save-editor', {
      cancel: 'cancel', chooseInput: 'choose-input', chooseSaveZip: 'choose-zip', chooseKeystone: 'choose-keystone', readKeystone: 'read-keystone',
      prepareExternalEncrypt: 'prepare-external-encrypt', encryptExternal: 'encrypt-external', openLocalFolder: 'localfolder-open',
      publishLocalFolder: 'publish-localfolder', prepareResign: 'prepare-resign', decryptSelection: 'decrypt-selection',
      exportOriginalSelection: 'export-original-selection', finishResign: 'finish-resign', releaseResign: 'release-resign',
      chooseWorkspace: 'choose-workspace', chooseOutput: 'choose-output', localFile: 'local-file', backupLocal: 'backup-local', encryptLocal: 'encrypt-local',
      info: 'info', read: 'read', write: 'write', readPage: 'read-page', askAssistant: 'ask-assistant', wildsInventory: 'wilds-inventory', writePages: 'write-pages', replace: 'replace',
      replaceWithFile: 'replace-with-file', delete: 'delete', downloadFile: 'download-file', exportDecrypted: 'export-decrypted', show: 'show', run: 'job',
      releaseTemporary: 'release-temporary',
    }),
    add: withOptions('save-editor:add', 'root'),
    downloadArchive: withOptions('save-editor:download-archive', 'archivePath'),
    onEvent: on('save-editor:event'),
  };

  const events = new Channel<any>();
  events.onmessage = receive;
  void invoke('connect', { events });
}
