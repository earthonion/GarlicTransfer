const { archiveFileName } = window.ArchiveName;

const myControls: any = {};
for (const id of [
  'mySavesTab', 'mySavesSearch', 'mySavesSearchCount', 'localUserSelect',
  'refreshMySavesBtn', 'decryptExternalBtn', 'encryptExternalBtn', 'selectedSavePanel',
  'selectedSaveName', 'selectedSaveDetails', 'mySaveDecryptBtn', 'mySaveResignBtn', 'mySaveExportBtn',
  'saveMoreBtn', 'saveMoreOptions', 'decryptExportBtn', 'saveEncryptFileBtn',
  'uploadSaveBtn', 'uploadEncryptedBtn', 'workspaceMoreBtn', 'workspaceMoreOptions', 'fileMoreBtn', 'fileMoreOptions',
  'mySaveImportBtn', 'resignDialog', 'resignForm', 'resignAccountSelect', 'resignAccountId', 'confirmResignBtn',
  'resignHeading', 'resignAccountInputLabel', 'resignError', 'resignStatus', 'cancelResignBtn', 'readyResignDialog',
  'resignResultSummary', 'resignResultError', 'resignExportBtn', 'resignMoveBtn', 'cancelResignResultBtn', 'workspacePanel',
  'workspaceSummary', 'closeWorkspaceBtn', 'exportDecryptedBtn', 'addFilesBtn', 'encryptSaveBtn',
  'workspaceCounts', 'workspaceGameId', 'workspaceGameName', 'workspaceBatchWarning',
  'workspaceAccountControls', 'workspaceCurrentAccount', 'workspaceAccountSlot', 'workspaceAccountId', 'workspaceBatchAccountId', 'addCurrentAccountBtn', 'reRegionScope',
  'encryptPanel', 'encryptAccountId', 'confirmEncryptBtn', 'workspaceFiles', 'fileEditorPanel',
  'editorFileName', 'editorMode', 'editorScroll', 'editorScrollTrack', 'fileEditor', 'editorHint', 'editorSearch', 'editorFindNext',
  'editorOffset', 'editorGoOffset', 'editorRevert', 'editorByteCount', 'saveFileBtn', 'downloadFileBtn',
  'replaceFileBtn', 'deleteFileBtn', 'mySavesStatus', 'mySavesLog',
  'targetTitleId', 'targetTitleIdHint', 'chooseRegionKeystoneBtn', 'clearRegionKeystoneBtn',
  'regionKeystoneDropZone', 'regionKeystoneName', 'regionKeystoneHint',
  'fileEditorDialog', 'closeFileEditorBtn', 'editorStatus', 'reRegionBtn', 'resignReRegionBtn',
  'reRegionDialog', 'reRegionForm', 'reRegionCurrentTitle', 'reRegionError', 'applyReRegionBtn', 'cancelReRegionBtn', 'workspaceTargetTitle',
]) myControls[id] = document.getElementById(id);
myControls.mySavesTab = document.getElementById('libraryPage');
const editorButtons = [...myControls.fileEditorDialog.querySelectorAll('button')];
const editorInputs = [...myControls.fileEditorDialog.querySelectorAll('.editor-tools input')];
const libraryPanels = [...myControls.mySavesTab.querySelectorAll('.wizard-panel')];
const librarySteps = [...myControls.mySavesTab.querySelectorAll('.wizard-step')];
const libraryBackButtons = [...myControls.mySavesTab.querySelectorAll('.wizard-back')];
const workspaceHeader = document.querySelector('.workspace-header');

let currentWizardStep = 0, libraryFocus = null, libraryBusy = false;
// Function = Library Step
function goToLibraryStep(step) {
  if (step === 2 && !decryptedWorkspace) step = selectedLocalSave ? 1 : 0;
  if (step === 1 && !selectedLocalSave) step = 0;
  if (step !== currentWizardStep) {
    libraryFocus = step === 1 ? myControls.mySaveDecryptBtn : step === 2
      ? librarySteps.find(button => button.dataset.step === '2') : myControls.mySavesSearch;
  }
  currentWizardStep = step;
  const accountControls = myControls.workspaceAccountControls;
  const accountHost = step <= 1 ? myControls.selectedSavePanel : workspaceHeader;
  if (accountControls && accountHost && accountControls.parentElement !== accountHost) {
    if (step === 0) myControls.selectedSavePanel.append(accountControls);
    else if (step === 1) accountHost.prepend(accountControls);
    else accountHost.append(accountControls);
  }
  const currentAccount = myControls.workspaceCurrentAccount;
  const currentAccountHost = step === 1 ? accountControls : myControls.workspaceAccountSlot;
  if (currentAccount.parentElement !== currentAccountHost) currentAccountHost.prepend(currentAccount);
  for (const panel of libraryPanels) {
    const isTarget = panel.dataset.wizard === String(step);
    panel.classList.toggle('active', isTarget);
    panel.hidden = !isTarget;
  }
  for (const btn of librarySteps) {
    const s = Number(btn.dataset.step);
    btn.classList.toggle('active', s === step);
    btn.classList.toggle('done', s < step);
  }
  updateLibrarySteps();
  updateTitleControls();
}
// Function = Step Controls
function updateLibrarySteps() {
  const blocked = saveControlsBlocked();
  for (const button of librarySteps) {
    const step = Number(button.dataset.step);
    button.disabled = blocked || (step === 1 && !selectedLocalSave) || (step === 2 && !decryptedWorkspace);
  }
  for (const button of libraryBackButtons) button.disabled = blocked;
  if (!blocked && libraryFocus) {
    const target = libraryFocus;
    libraryFocus = null;
    if (!myControls.mySavesTab.hidden && !target.disabled && !target.closest('[hidden]')) target.focus({ preventScroll: true });
  }
}
for (const btn of librarySteps) {
  btn.addEventListener('click', () => {
    if (saveControlsBlocked()) return;
    const target = Number(btn.dataset.step);
    if (target === 1 && !selectedLocalSave) return;
    if (target === 2 && !decryptedWorkspace) return;
    goToLibraryStep(target);
  });
}
for (const btn of libraryBackButtons) {
  btn.addEventListener('click', () => {
    if (!saveControlsBlocked()) goToLibraryStep(Number(btn.dataset.go));
  });
}

let mySaves = [];
let cmpLocalUsers = [];
let cmpInventoryRequest = 0;
let loadedLocalPath = null;
let appliedLocalOwner = '';
let storageInventory = { root: '', entries: [], users: [], warnings: [] };
let storageRequest = 0;
let selectedLocalSave = null;
let decryptedWorkspace = null;
let decryptedTemporaryId = null;
let encryptToSaveStorage = false;
let workspaceDetails = null;
let accountWorkspace = null;
let selectedWorkspaceFile = null;
let selectedWorkspacePath = '';
let editorOpener = null;
let reRegionDraft = null;
let resignDraft = null, resignResult = null, resignReleasing = false;
let regionKeystone = null;
let regionKeystoneLoading = false;
let selectedFileBytes = null;
let editorDirty = false;
let workspaceModified = false;
let mySaveOperation = false;
let myOperationSequence = 0;
let myStatusRevision = 0;
let myCancelOperation = 0;
let myCancellationSequence = 0;
let workspaceTree = null;
let editorRevision = 0;
let editorCountTimer = null;
let editorParsedDraft = null;
let editorSearchState = null;
const PAGED_EDITOR_THRESHOLD = 256 * 1024;
let pagedEditor = null;
let editorPageStart = 0;
let editorPageChanged = false;
let editorVisibleLength = 0;
const editorScroller = window.EditorScroll?.create({
  editor: myControls.fileEditor,
  rail: myControls.editorScroll,
  track: myControls.editorScrollTrack,
  getView: () => pagedEditor && {
    key: pagedEditor, start: editorPageStart, length: editorVisibleLength,
    size: pagedEditor.size - selectedFileBytes.length + editorVisibleLength,
    mode: myControls.editorMode.value, dirty: editorPageChanged, blocked: saveControlsBlocked(),
  },
  move: scrollEditorTo,
  onError: error => myStatus(error.message),
});

function myStatus(message) {
  myStatusRevision++;
  myControls.mySavesStatus.textContent = message;
  if (myControls.fileEditorDialog.open) myControls.editorStatus.textContent = message;
}

function myLog(message) {
  myControls.mySavesLog.textContent += `${message}\n`;
  myControls.mySavesLog.scrollTop = myControls.mySavesLog.scrollHeight;
}

const pendingAccountOffers = new Map(), dismissedDownloadAccounts = new Set();
let offeringAccount = false;

// Function = Account Removal
function resetAccountOfferHistory(ids) {
  for (const id of ids) dismissedDownloadAccounts.delete(id);
}

// Function = Account Selection
const savedAccounts = window.saveAccounts && window.SavedAccounts?.create(document, window.saveAccounts, {
  isBusy: saveControlsBlocked,
  onAccountsRemoved: resetAccountOfferHistory,
  onTargetChange: id => {
    myControls.encryptAccountId.value = id || workspaceAccountId();
    const fixedAccount = savedAccounts.isUsingCurrent() || Boolean(savedAccounts.getSelectedId());
    myControls.encryptAccountId.readOnly = fixedAccount;
  },
});

// Function = Offer Account
async function offerPendingAccounts() {
  if (offeringAccount || !savedAccounts?.offerAccount || saveControlsBlocked() || document.querySelector('dialog[open]')) return;
  offeringAccount = true;
  try {
    while (pendingAccountOffers.size && !saveControlsBlocked() && !document.querySelector('dialog[open]')) {
      const [id, account] = pendingAccountOffers.entries().next().value;
      if (account.kind !== 'resign' && dismissedDownloadAccounts.has(id)) { pendingAccountOffers.delete(id); continue; }
      try {
        const result = await savedAccounts.offerAccount(id, { name: account.name, kind: account.kind });
        if (!result) break;
        if (account.kind !== 'resign' && result === 'dismissed') dismissedDownloadAccounts.add(id);
      } catch (error) { myLog(`Could not offer the downloaded account: ${error.message}`); }
      pendingAccountOffers.delete(id);
    }
  } finally { offeringAccount = false; }
}

document.addEventListener('download-accounts-ready', event => {
  for (const account of Array.isArray(event.detail) ? event.detail : []) {
    const id = String(account?.id || '').trim().toLowerCase();
    if (/^[0-9a-f]{16}$/.test(id) && !/^0+$/.test(id) && !dismissedDownloadAccounts.has(id)) {
      pendingAccountOffers.set(id, { name: typeof account.name === 'string' ? account.name : '' });
    }
  }
  void offerPendingAccounts();
});
document.addEventListener('close', () => { void offerPendingAccounts(); }, true);

// Function = Account Closing
window.saveAccounts?.onBeforeClose?.(async () => {
  setAccountClosing(true);
  savedAccounts?.setBusy(true);
  await flushWorkerMode();
  await savedAccounts?.prepareClose();
  closeResignAccount(false);
  if (resignResult) await discardResignResult({ closing: true });
}, () => {
  setAccountClosing(false);
  savedAccounts?.setBusy(mySaveOperation);
  if (resignResult && !myControls.readyResignDialog.open) showResignResult(resignResult);
  updateResignControls();
});
document.addEventListener('transfer-state-changed', () => {
  savedAccounts?.setBusy(mySaveOperation || accountClosing);
  workspaceTree?.setBusy(mySaveOperation || accountClosing || Boolean(activeTransfer) || browseSessionActive);
  updateTitleControls();
  updateMyFileActions();
  void offerPendingAccounts();
});

// Function = Title Selection
function updateTitleControls() {
  const remote = controls.useRemoteOracle.checked;
  // GarlicSaves workers encrypt compatible saves together; only ReRegion of
  // a whole batch still needs the local worker.
  const remoteBatch = remote && workspaceSaves().length > 1;
  const batchHint = uiText('ReRegion a batch with the local worker, or encrypt the saves one at a time.');
  const blocked = saveControlsBlocked();
  const disabled = blocked || regionKeystoneLoading;
  for (const button of [myControls.uploadSaveBtn, myControls.uploadEncryptedBtn]) {
    button.disabled = blocked || localFolderSave();
    button.title = localFolderSave() ? uiText('Resign or encrypt this save into an account folder before uploading.') : '';
  }
  myControls.targetTitleId.disabled = disabled;
  myControls.applyReRegionBtn.disabled = disabled;
  const ps4Workspace = decryptedWorkspace && workspacePlatform() === 'ps4';
  const ps4Selection = savePlatform(selectedLocalSave?.entry) === 'ps4';
  const ps4RegionHint = uiText('PS4 ReRegion is not available in this editor.');
  myControls.reRegionBtn.disabled = disabled || !decryptedWorkspace || remoteBatch || ps4Workspace;
  myControls.reRegionBtn.title = ps4Workspace ? ps4RegionHint : remoteBatch ? batchHint : '';
  myControls.resignReRegionBtn.disabled = disabled || !selectedLocalSave || ps4Selection;
  myControls.resignReRegionBtn.title = ps4Selection ? ps4RegionHint : '';
  myControls.cancelReRegionBtn.disabled = blocked;
  myControls.chooseRegionKeystoneBtn.disabled = disabled;
  myControls.clearRegionKeystoneBtn.disabled = disabled || !regionKeystone;
  myControls.targetTitleIdHint.textContent = remoteBatch && reRegionDraft?.workspace !== false
    ? batchHint : remote
    ? uiText('Enter the target PPSA and choose its region keystone before encrypting.')
    : encryptToSaveStorage ? uiText('Leave blank to keep the title. The encrypted save will use this PPSA in Save storage.')
    : uiText('Leave blank to keep the title. A changed PPSA exports a new encrypted ZIP.');
  myControls.regionKeystoneHint.textContent = remote
    ? uiText('Decrypt a save from your destination region and use its sce_sys/keystone file to ReRegion this save.')
    : uiText('Keystone is optional. If the save does not appear on the console, replacing it with your destination region’s keystone may be required.');
  myControls.regionKeystoneName.textContent = regionKeystone?.name || uiText('No replacement keystone selected.');
  const title = myControls.targetTitleId.value.trim().toUpperCase();
  myControls.workspaceTargetTitle.hidden = !title && !regionKeystone;
  myControls.workspaceTargetTitle.textContent = title ? uiText`ReRegion to ${title} when encrypting`
    : regionKeystone ? uiText('Replace the keystone when encrypting') : '';
}

// Function = Region Reset
function resetRegionSelection() {
  myControls.targetTitleId.value = '';
  regionKeystone = null;
  updateTitleControls();
}

// Function = Region Dialog
function openReRegion(opener = document.activeElement) {
  const workspace = opener !== myControls.saveMoreBtn;
  if (workspace && controls.useRemoteOracle.checked && workspaceSaves().length > 1) {
    myStatus(uiText('ReRegion a batch with the local worker, or encrypt the saves one at a time.'));
    return;
  }
  if (myControls.targetTitleId.disabled || (!decryptedWorkspace && !selectedLocalSave) || reRegionDraft) return;
  closeExportMenu();
  reRegionDraft = { value: myControls.targetTitleId.value, keystone: regionKeystone, opener, workspace };
  const sources = workspace ? workspaceSaves().map(save => save.titleId) : [];
  const currentTitle = workspace ? workspaceDetails?.titleId || selectedLocalSave?.entry.title : selectedLocalSave?.entry.title;
  const titles = [...new Set(sources.length ? sources : [currentTitle || ''])].filter(Boolean);
  myControls.reRegionCurrentTitle.textContent = titles.length > 1 ? uiText('Multiple PPSAs') : titles[0] || uiText('Not available');
  myControls.reRegionCurrentTitle.title = titles.join(', ');
  const scope = myControls.reRegionScope;
  scope.hidden = sources.length < 2;
  scope.textContent = sources.length > 1 ? uiText`Applies to all ${sources.length} saves when encrypting.` : '';
  myControls.reRegionError.textContent = '';
  myControls.targetTitleId.removeAttribute('aria-invalid');
  updateTitleControls();
  openSaveDialog(myControls.reRegionDialog);
  myControls.targetTitleId.focus();
  myControls.targetTitleId.select();
}

// Function = Region Closing
function closeReRegion(restore = true) {
  if (!reRegionDraft) return;
  const previous = reRegionDraft;
  reRegionDraft = null;
  regionKeystoneLoading = false;
  if (restore) {
    myControls.targetTitleId.value = previous.value;
    regionKeystone = previous.keystone;
  }
  myControls.regionKeystoneDropZone.classList.remove('drag-active');
  closeSaveDialog(myControls.reRegionDialog);
  updateTitleControls();
  if (previous.opener?.isConnected) previous.opener.focus();
}

// Function = Save Dialogs
function openSaveDialog(dialog) {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeSaveDialog(dialog) {
  if (!dialog.open) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

// Function = Choose Keystone
async function chooseRegionKeystone(filePath?) {
  if (!reRegionDraft || saveControlsBlocked() || regionKeystoneLoading) return;
  const draft = reRegionDraft;
  regionKeystoneLoading = true;
  myControls.reRegionError.textContent = '';
  updateTitleControls();
  try {
    const selected = filePath ? await window.saveEditor.readKeystone(filePath) : await window.saveEditor.chooseKeystone();
    if (reRegionDraft !== draft || saveControlsBlocked() || !selected) return;
    if (typeof selected.data !== 'string' || !selected.data || typeof selected.name !== 'string') {
      throw new Error('Choose a valid PS5 keystone file.');
    }
    regionKeystone = selected;
  } catch (error) {
    if (reRegionDraft === draft) myControls.reRegionError.textContent = uiText(error.message);
  } finally {
    if (reRegionDraft === draft) {
      regionKeystoneLoading = false;
      updateTitleControls();
    }
  }
}

myControls.chooseRegionKeystoneBtn.addEventListener('click', () => chooseRegionKeystone());
myControls.clearRegionKeystoneBtn.addEventListener('click', () => {
  if (saveControlsBlocked() || regionKeystoneLoading) return;
  regionKeystone = null;
  myControls.reRegionError.textContent = '';
  updateTitleControls();
});
myControls.targetTitleId.addEventListener('input', () => {
  myControls.targetTitleId.value = myControls.targetTitleId.value.toUpperCase();
  myControls.targetTitleId.removeAttribute('aria-invalid');
  myControls.reRegionError.textContent = '';
});

// Function = Keystone Drop
{
  const zone = myControls.regionKeystoneDropZone;
  const filesDragged = event => Array.from(event.dataTransfer?.types || []).includes('Files') || event.dataTransfer?.files?.length;
  for (const type of ['dragenter', 'dragover']) zone.addEventListener(type, event => {
    if (!filesDragged(event)) return;
    event.preventDefault(); event.stopPropagation();
    const ready = Boolean(reRegionDraft) && !saveControlsBlocked() && !regionKeystoneLoading;
    const valid = !event.dataTransfer.files?.length || event.dataTransfer.files.length === 1;
    event.dataTransfer.dropEffect = ready && valid ? 'copy' : 'none';
    zone.classList.toggle('drag-active', ready && valid);
  });
  zone.addEventListener('dragleave', event => {
    if (zone.contains(event.relatedTarget)) return;
    zone.classList.remove('drag-active');
  });
  zone.addEventListener('drop', event => {
    event.preventDefault(); event.stopPropagation();
    zone.classList.remove('drag-active');
    if (!reRegionDraft || saveControlsBlocked() || regionKeystoneLoading) return;
    const files = Array.from<File>(event.dataTransfer?.files || []);
    if (files.length !== 1) {
      myControls.reRegionError.textContent = uiText('Drop one PS5 keystone file at a time.');
      return;
    }
    if (typeof files[0].path !== 'string' || !files[0].path.trim()) {
      myControls.reRegionError.textContent = uiText('This keystone has no local file path. Drop it from your file manager.');
      return;
    }
    void chooseRegionKeystone(files[0].path);
  });
}

myControls.reRegionBtn.addEventListener('click', () => openReRegion(myControls.workspaceMoreBtn));
myControls.resignReRegionBtn.addEventListener('click', () => openReRegion(myControls.saveMoreBtn));
myControls.reRegionForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!reRegionDraft || myControls.applyReRegionBtn.disabled) return;
  const title = myControls.targetTitleId.value.trim().toUpperCase();
  const remote = controls.useRemoteOracle.checked;
  if ((title && !/^PPSA\d{5}$/.test(title)) || (remote && regionKeystone && !title)) {
    myControls.reRegionError.textContent = uiText('Enter PPSA followed by five digits, for example PPSA12345.');
    myControls.targetTitleId.setAttribute('aria-invalid', 'true');
    myControls.targetTitleId.focus();
    return;
  }
  if (remote && title && !regionKeystone) {
    myControls.reRegionError.textContent = uiText('Choose the target region keystone before using GarlicWorker for ReRegion.');
    return;
  }
  myControls.targetTitleId.value = title;
  myControls.targetTitleId.removeAttribute('aria-invalid');
  closeReRegion(false);
});
myControls.cancelReRegionBtn.addEventListener('click', () => { if (!myControls.cancelReRegionBtn.disabled) closeReRegion(); });
myControls.reRegionDialog.addEventListener('cancel', event => { event.preventDefault(); if (!myControls.cancelReRegionBtn.disabled) closeReRegion(); });
myControls.reRegionDialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); if (!myControls.cancelReRegionBtn.disabled) closeReRegion(); }
});

function selectedTargetTitleId(sourceTitleId, saves = []) {
  const title = myControls.targetTitleId.value.trim().toUpperCase();
  if (!title) {
    if (controls.useRemoteOracle.checked && regionKeystone) throw new Error('Enter the target PPSA before using GarlicWorker for ReRegion.');
    return '';
  }
  if (!/^PPSA\d{5}$/.test(title)) throw new Error('Enter a target title as PPSA followed by five digits, for example PPSA12345.');
  if (controls.useRemoteOracle.checked && !regionKeystone) throw new Error('Choose the target region keystone before using GarlicWorker for ReRegion.');
  myControls.targetTitleId.value = title;
  const sources = saves.map(save => save.titleId);
  if (regionKeystone) return title;
  return (sources.length ? sources : [sourceTitleId]).every(source => title === String(source || '').toUpperCase()) ? '' : title;
}

// Function = Workspace Saves
function workspaceSaves() {
  return Array.isArray(workspaceDetails?.saves) && workspaceDetails.saves.length > 1 ? workspaceDetails.saves : [];
}

// Function = Workspace Account
function workspaceAccountId() {
  const saves = workspaceSaves();
  if (!saves.length) return workspaceDetails?.accountId || '';
  const ids = new Set(saves.map(save => String(save.accountId || '').toLowerCase()));
  return ids.size === 1 ? [...ids][0] : '';
}

for (const control of [controls.useRemoteOracle, document.getElementById('cmpWorker')]) {
  control?.addEventListener('change', () => {
    if (reRegionDraft?.workspace && controls.useRemoteOracle.checked && workspaceSaves().length > 1) {
      closeReRegion();
      myStatus(uiText('ReRegion a batch with the local worker, or encrypt the saves one at a time.'));
    }
    updateTitleControls();
  });
}

function setMyOperation(value) {
  if (value) editorScroller?.pause();
  mySaveOperation = value;
  myControls.localUserSelect.disabled = value;
  for (const button of document.querySelectorAll('#libraryPage button')) button.disabled = value;
  myControls.resignAccountId.disabled = value;
  myControls.encryptAccountId.disabled = value;
  myControls.workspaceFiles.style.pointerEvents = value ? 'none' : '';
  workspaceTree?.setBusy(value || accountClosing);
  savedAccounts?.setBusy(value || accountClosing);
  updateMyFileActions();
  updateTitleControls();
  if (!value) editorScroller?.sync();
}

async function runMyOperation(action) {
  if (saveControlsBlocked()) {
    myStatus(uiText('Finish the current transfer or save operation first.'));
    return null;
  }
  const operation = ++myOperationSequence;
  activeTransfer = 'save-editor';
  setMyOperation(true);
  busy(true);
  try {
    return await action();
  } catch (error) {
    if (myCancelOperation === operation) {
      myStatus(uiText('Save operation canceled.'));
      showStatus(uiText('Save operation canceled.'));
      myLog('Save operation canceled.');
    } else {
      myStatus(error.uiMessage || uiText(error.message));
      myLog(`Error: ${error.message}`);
    }
    return null;
  } finally {
    if (myOperationSequence === operation) {
      if (myCancelOperation === operation) myCancelOperation = 0;
      if (activeTransfer === 'save-editor') activeTransfer = null;
      setMyOperation(false);
      busy(Boolean(activeTransfer));
    }
  }
}

// Function = Check Save Request
function saveRequestCurrent(cancellation) {
  return !accountClosing && cancellation === myCancellationSequence;
}

// Function = Save Confirmation
async function confirmSaveAction(message) {
  const cancellation = myCancellationSequence;
  const confirmed = await confirmAction(message);
  return confirmed && saveRequestCurrent(cancellation);
}

// Function = Replace Choice
// Asks whether to replace a save that already exists. Uses the in-app dialog
// when there is one, otherwise the normal confirmation (OK = replace).
// Returns undefined when no question can be shown.
async function chooseReplace(message, title, detail, choices) {
  if (window.GarlicDialog?.supported?.()) return window.GarlicDialog.choose(message, { title, detail, choices });
  if (typeof window.saveTransfer?.confirm !== 'function' || typeof confirmAction !== 'function') return undefined;
  return await confirmSaveAction(`${message} ${detail}`) ? 'replace' : null;
}

// Function = Save Cancellation
async function cancelMySaveOperation() {
  if (!mySaveOperation || activeTransfer !== 'save-editor') return;
  const operation = myOperationSequence;
  if (myCancelOperation === operation) return;
  myCancelOperation = operation;
  myCancellationSequence++;
  controls.cancelBtn.disabled = true;
  myStatus(uiText('Canceling the save operation…'));
  showStatus(uiText('Canceling the save operation…'));
  try {
    const canceled = typeof window.saveEditor.cancel === 'function' && await window.saveEditor.cancel();
    if (myOperationSequence !== operation || !mySaveOperation || activeTransfer !== 'save-editor') return;
    if (!canceled) {
      if (myCancelOperation === operation) myCancelOperation = 0;
      if (mySaveOperation) {
        const message = 'Close any open file dialog or wait for this step to finish.';
        myStatus(message);
        showStatus(message);
      }
    }
  } catch (error) {
    if (myCancelOperation === operation) myCancelOperation = 0;
    if (myOperationSequence === operation && mySaveOperation && activeTransfer === 'save-editor') {
      myStatus(uiText`Could not cancel the save operation: ${error.message}`);
      showStatus(uiText`Could not cancel the save operation: ${error.message}`);
    }
  } finally {
    if (myOperationSequence === operation && mySaveOperation && activeTransfer === 'save-editor' && myCancelOperation !== operation) controls.cancelBtn.disabled = false;
  }
}

// Function = Save File Key
function localSaveKey(save) { return window.SaveTreeBridge.fileKey(save.entry, save.file); }

// Function = Save Source
function localSaveOptions(save = selectedLocalSave) {
  return { localSource: save.entry.localSource || 'pc', storageRoot: loadedLocalPath, entryId: save.entry.id, filename: save.file.file };
}

// Function = Save Platform
function savePlatform(entry) {
  if (entry?.platform === 'ps4' || entry?.platform === 'ps5') return entry.platform;
  const title = String(entry?.titleId || entry?.title || '').toUpperCase();
  return /^CUSA\d{5}$/.test(title) ? 'ps4' : /^PPSA\d{5}$/.test(title) ? 'ps5' : undefined;
}

// Function = Workspace Platform
function workspacePlatform() {
  return savePlatform(workspaceDetails) || savePlatform(selectedLocalSave?.entry) || 'ps5';
}

// Function = Local Folder Save
function localFolderSave(save = selectedLocalSave) {
  return save?.entry.localSource === 'localfolder';
}

// Function = Save Options
function saveJobOptions() {
  const current = options();
  return { serverUrl: current.serverUrl, workerKey: current.workerKey, proxyUrl: current.proxyUrl,
    useRemoteOracle: current.useRemoteOracle, oracleHost: current.oracleHost };
}

// Function = Temporary Release
async function releaseSaveTemporary(id) {
  if (!id || typeof window.saveEditor.releaseTemporary !== 'function') return;
  try { await window.saveEditor.releaseTemporary(id); }
  catch (error) { myLog(`Could not clear temporary save files: ${error.message}`); }
}

// Function = Empty Source
function emptyLocalMessage() {
  return storageInventory.root
    ? uiText('No saves found in this view. Put mixed saves in Saves\\LocalFolder, then refresh.')
    : uiText('Choose Save storage to get started.');
}

// Function = Source Users
function renderLocalUsers(ids, users) {
  const previous = myControls.localUserSelect.value;
  myControls.localUserSelect.replaceChildren();
  const all = document.createElement('option'); all.value = ''; all.textContent = uiText('All users');
  myControls.localUserSelect.appendChild(all);
  for (const value of ids) {
    const id = String(value).toLowerCase(), name = users.find(user => String(user.id).toLowerCase() === id)?.name;
    const option = document.createElement('option'); option.value = id;
    option.textContent = id === 'localfolder' ? uiText('LocalFolder') : id === 'unassigned' ? uiText('Unassigned') : name && name !== id ? `${name} (${id})` : id;
    myControls.localUserSelect.appendChild(option);
  }
  myControls.localUserSelect.value = ids.some(id => String(id).toLowerCase() === previous) ? previous : '';
  appliedLocalOwner = myControls.localUserSelect.value.toLowerCase();
}

// Function = Local Tree
const libraryTree = window.SaveTreeBridge.library({
  layout: cmpLayout, onOpen: (save) => selectMySave(save),
  getActions: localSaveActions,
  getGameActions: localGameActions,
  isBusy: saveControlsBlocked,
});
const classicTreeLayout = window.CmpSkin.createTree(document.getElementById('classicLibraryTree'));
const classicLibraryTree = window.SaveTreeBridge.library({
  layout: { setLibrary: (value) => classicTreeLayout.render(value) },
  onOpen: (save) => selectMySave(save),
  getActions: localSaveActions,
  getGameActions: localGameActions,
  isBusy: saveControlsBlocked,
});

// Function = Search Saves
function searchedMySaves() {
  const query = myControls.mySavesSearch.value;
  const found = !query.trim() ? mySaves : mySaves.filter((save) => window.DownloadSearch.matches(
    { ...save.entry, files: [save.file] }, query, cmpLocalUsers,
  ));
  // Platform, size and sort (library_filters.js).
  const filters = window.GarlicLibraryFilters;
  if (!filters) return found;
  const choice = filters.read();
  return filters.active(choice) || choice.sort !== 'default' ? filters.apply(found, choice) : found;
}

// Function = Library Filtered
// True when the search or a filter hides saves.
function libraryNarrowed() {
  return Boolean(myControls.mySavesSearch.value.trim()) || Boolean(window.GarlicLibraryFilters?.active(window.GarlicLibraryFilters.read()));
}

// Function = Count Titles
function myTitleCount(saves) {
  return new Set(saves.map(save => save.entry.title || save.entry.name)).size;
}

// Function = Save Actions
function localSaveActions(save) {
  const action = (label, control?) => ({
    id: control || null,
    label,
    run: async () => {
      if (saveControlsBlocked()) return;
      if (!await selectMySave(save)) return;
      if (control) myControls[control].click();
    },
  });
  return [
    action('Select save'),
    action('Decrypt & edit', 'mySaveDecryptBtn'),
    { ...action('Upload to PS5', 'uploadSaveBtn'), disabled: localFolderSave(save) },
    action('Decrypt and export', 'decryptExportBtn'),
    action('Export', 'mySaveExportBtn'),
    action('Replace', 'mySaveImportBtn'),
    action('Resign', 'mySaveResignBtn'),
  ];
}

// Function = Game Snapshot
function gameSnapshot(saves) {
  const key = window.SaveTreeBridge.gameKey(saves[0].entry);
  const group = window.SaveTreeBridge.gameIndex(mySaves).get(key);
  return { key, signature: group.signature, storageRoot: loadedLocalPath };
}

// Function = Current Game
function currentGame(snapshot) {
  const group = window.SaveTreeBridge.gameIndex(mySaves).get(snapshot.key);
  if (!group || loadedLocalPath !== snapshot.storageRoot || group.signature !== snapshot.signature) {
    throw new Error('The game files changed. Refresh the library and choose the action again.');
  }
  return group;
}

// Function = Game Selection
function gameSelection(snapshot) {
  const saves = currentGame(snapshot).saves;
  const first = saves[0], titleId = String(first.entry.title || '').trim().toUpperCase();
  return { ...localSaveOptions(first), files: saves.map(save => ({ entryId: save.entry.id, filename: save.file.file })),
    scope: { owner: String(first.entry.owner || '').toLowerCase(), titleId: /^(?:PPSA|CUSA)\d{5}$/.test(titleId) ? titleId : '',
      platform: savePlatform(first.entry) || 'other' } };
}

// Function = Game Actions
function localGameActions(saves) {
  if (!saves.length) return [];
  const snapshot = gameSnapshot(saves);
  const usable = saves.every(save => !save.entry.orphanCompanion) && Boolean(savePlatform(saves[0].entry));
  const cryptoReason = usable ? '' : 'This game contains a missing save companion or an unrecognized save format.';
  const upload = usable && saves.every(save => save.entry.localSource === 'pc' && /^[0-9a-f]{16}$/i.test(save.entry.accountId || save.entry.owner || ''));
  const action = (id, label, run, disabled = false, title = '') => ({ id, label, disabled, title: uiText(title), run: async () => {
    if (saveControlsBlocked()) return;
    try {
      const first = currentGame(snapshot).saves[0];
      if (!await selectMySave(first) || saveControlsBlocked()) return;
      currentGame(snapshot);
      await run(snapshot);
    } catch (error) { myStatus(uiText(error.message)); myLog(`Game action: ${error.message}`); }
  } });
  return [
    action('game-decrypt', 'Decrypt all & edit', value => decryptGame(value, false), !usable, cryptoReason),
    action('game-decrypt-export', 'Decrypt all and export', value => decryptGame(value, true), !usable, cryptoReason),
    action('game-resign', 'Resign all', value => openResignAccount(null, value), !usable, cryptoReason),
    action('game-export', 'Export all', exportGame),
    action('game-upload', 'Upload all to PS5', uploadGame, !upload, upload ? '' : 'Only recognized saves in an Account ID folder can be uploaded together.'),
  ];
}

// Function = Decrypt Game
async function decryptGame(snapshot, exporting) {
  return runMyOperation(async () => {
    if (decryptedWorkspace && !await confirmSaveAction(workspaceModified || editorDirty
      ? 'Discard changes that have not been encrypted and decrypt this game’s saves?'
      : 'Close the current decrypted files and decrypt this game’s saves?')) return;
    const selection = gameSelection(snapshot);
    myStatus(uiText('Decrypting the game’s saves…'));
    const result = await openSaveWorkspace(window.saveEditor.decryptSelection({ ...selection, ...saveJobOptions() }));
    if (!result) return;
    if (exporting) {
      const destination = await exportDecryptedWorkspace();
      if (destination) { await closeMyWorkspace(true); myStatus(uiText`Decrypted saves exported to ${destination}`); }
    } else myStatus(uiText('The game’s saves are decrypted. Select a file to edit.'));
  });
}

// Function = Export Game
async function exportGame(snapshot) {
  return runMyOperation(async () => {
    const result = await window.saveEditor.exportOriginalSelection(gameSelection(snapshot));
    if (result && !result.canceled) myStatus(uiText`Original saves exported to ${result.output}`);
  });
}

// Function = Upload Game
async function uploadGame(snapshot) {
  if (decryptedWorkspace && (workspaceModified || editorDirty) && !await confirmSaveAction('Upload the original encrypted saves? Workspace edits are not included.')) return;
  const selection = gameSelection(snapshot);
  document.querySelector('[data-page="upload"]').click();
  await startUpload({ entryIds: [...new Set(selection.files.map(file => file.entryId))], storage: true,
    storageRoot: selection.storageRoot, accountId: selection.scope.owner });
}

// Function = Render Saves
function renderMySaves() {
  myControls.selectedSavePanel.hidden = !selectedLocalSave;
  goToLibraryStep(currentWizardStep);
  const query = myControls.mySavesSearch.value.trim();
  const searched = searchedMySaves();
  const narrowed = libraryNarrowed();
  myControls.mySavesSearchCount.hidden = !narrowed || !mySaves.length;
  myControls.mySavesSearchCount.textContent = narrowed
    ? uiText`· ${searched.length} of ${mySaves.length} saves in ${myTitleCount(searched)} titles` : '';
  const filteredEmpty = !query && narrowed && mySaves.length && !searched.length ? uiText('No saves match these filters.') : '';
  if (cmpLayout.active) {
    libraryTree.render({ saves: searched, allSaves: mySaves, users: cmpLocalUsers,
      filter: myControls.localUserSelect.value.toLowerCase(), busy: saveControlsBlocked(), selected: selectedLocalSave,
      emptyText: filteredEmpty || (query && mySaves.length ? uiText`No saves match “${query}”.` : undefined) });
    return;
  }
  renderClassicMySaves(searched, query);
}

// Function = Render Classic Saves
function renderClassicMySaves(saves, query) {
  classicLibraryTree.render({
    saves,
    allSaves: mySaves,
    users: cmpLocalUsers,
    filter: myControls.localUserSelect.value.toLowerCase(),
    busy: saveControlsBlocked(),
    selected: selectedLocalSave,
    emptyText: (!query && libraryNarrowed() && mySaves.length ? uiText('No saves match these filters.') : '')
      || (query && mySaves.length ? uiText`No saves match “${query}”.` : emptyLocalMessage()),
  });
}

myControls.mySavesSearch.addEventListener('input', () => renderMySaves());
window.GarlicLibraryFilters?.wire(document, () => renderMySaves());
myControls.mySavesSearch.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && myControls.mySavesSearch.value) {
    event.preventDefault();
    event.stopPropagation();
    myControls.mySavesSearch.value = '';
    renderMySaves();
  }
});

// Function = Save Selection
function applyMySaveSelection(save) {
  if (!selectedLocalSave || localSaveKey(selectedLocalSave) !== localSaveKey(save)) resetRegionSelection();
  selectedLocalSave = save;
  myControls.selectedSavePanel.hidden = false;
  myControls.selectedSaveName.textContent = save.entry.name || save.entry.title;
  const entry = document.createElement('span'); entry.dataset.youtubePrivate = '';
  entry.textContent = uiText`Entry ${save.entry.id}`;
  myControls.selectedSaveDetails.replaceChildren(document.createTextNode(`${save.file.file} · `), entry,
    document.createTextNode(` · ${(save.file.size / 0x100000).toFixed(1)} MiB · ${save.entry.title}`));
  renderMySaves();
  goToLibraryStep(1);
  myStatus(uiText`${save.file.file} selected. Choose what you want to do next.`);
  return true;
}

function selectMySave(save) {
  if (saveControlsBlocked()) return false;
  if (!decryptedWorkspace || (selectedLocalSave && localSaveKey(save) === localSaveKey(selectedLocalSave))) {
    return applyMySaveSelection(save);
  }
  return runMyOperation(async () => {
    if (!await confirmSaveAction(workspaceModified || editorDirty
      ? 'Discard changes that have not been encrypted and select another save?'
      : 'Close the current decrypted files before selecting another save?')) return false;
    await closeMyWorkspace(true);
    return applyMySaveSelection(save);
  });
}

// Function = Storage Loading
async function loadSaveStorage({ background = false }: any = {}) {
  const request = ++storageRequest;
  const root = profileRoot || options().profileRoot;
  updateSaveStoragePath();
  const inventory = await window.saveTransfer.storageInventory();
  if (request !== storageRequest || root !== (profileRoot || options().profileRoot) || accountClosing || (background && mySaveOperation)) return false;
  const switching = loadedLocalPath !== inventory.root;
  if (background && switching && decryptedWorkspace) return false;
  if (switching && decryptedWorkspace && !await confirmSaveAction(workspaceModified || editorDirty
    ? 'Change save storage and discard changes that have not been encrypted?'
    : 'Change save storage and close the current decrypted files?')) return false;
  if (request !== storageRequest || accountClosing || (background && mySaveOperation)) return false;
  ++cmpInventoryRequest;
  if (switching) {
    cmpLayout.resetLibrary();
    if (decryptedWorkspace) await closeMyWorkspace(true);
    if (request !== storageRequest || accountClosing) return false;
    selectedLocalSave = null;
    myControls.selectedSavePanel.hidden = true;
    myControls.localUserSelect.value = '';
  }
  loadedLocalPath = inventory.root;
  controls.assets.value = loadedLocalPath;
  controls.metadata.value = '';
  await refreshMySaves(inventory);
  if (!background) myStatus(mySaves.length ? uiText`Save storage: ${mySaves.length} save file(s).` : emptyLocalMessage());
  return true;
}

myControls.localUserSelect.addEventListener('change', () => {
  if (saveControlsBlocked()) {
    myControls.localUserSelect.value = appliedLocalOwner;
    return;
  }
  void runMyOperation(async () => {
    selectedLocalSave = null;
    myControls.selectedSavePanel.hidden = true;
    if (!await refreshMySaves(storageInventory)) {
      myControls.localUserSelect.value = appliedLocalOwner;
      return;
    }
    myStatus(uiText`${mySaves.length} save file(s) in this view.`);
  });
});

// Function = Save Refresh
async function refreshMySaves(inventory?) {
  const root = loadedLocalPath, owner = myControls.localUserSelect.value.toLowerCase();
  const request = ++cmpInventoryRequest;
  const result = inventory || await window.saveTransfer.storageInventory();
  if (request !== cmpInventoryRequest || root !== loadedLocalPath || result.root !== loadedLocalPath
      || owner !== myControls.localUserSelect.value.toLowerCase() || accountClosing) return false;
  storageInventory = result; cmpLocalUsers = result.users || [];
  renderLocalUsers(cmpLocalUsers.map(user => user.id), cmpLocalUsers);
  const filter = myControls.localUserSelect.value.toLowerCase();
  mySaves = (result.entries || [])
    .filter((entry) => !filter || entry.owner.toLowerCase() === filter)
    .flatMap((entry) => entry.files.map((file) => ({ entry, file })));
  if (selectedLocalSave) {
    selectedLocalSave = mySaves.find((save) => localSaveKey(save) === localSaveKey(selectedLocalSave)) || null;
    myControls.selectedSavePanel.hidden = !selectedLocalSave;
  }
  renderMySaves();
  for (const warning of result.warnings || []) myLog(`Skipped invalid save metadata: ${warning}`);
  return true;
}

// Function = Save Busy
function saveControlsBlocked() {
  return mySaveOperation || accountClosing || Boolean(activeTransfer) || browseSessionActive
    || Boolean(resignDraft || resignResult || resignReleasing);
}

// Function = Editor Controls
function updateMyFileActions() {
  const blocked = saveControlsBlocked();
  myControls.localUserSelect.disabled = blocked;
  myControls.refreshMySavesBtn.disabled = blocked;
  myControls.decryptExternalBtn.disabled = blocked;
  document.getElementById('chooseSaveStorageBtn').disabled = blocked;
  document.getElementById('chooseSaveStorageSettingsBtn').disabled = blocked;
  document.getElementById('openLocalFolderBtn').disabled = blocked;
  if (libraryBusy !== blocked) {
    libraryBusy = blocked;
    cmpLayout.setLibraryBusy(blocked);
    classicTreeLayout.setBusy(blocked);
  }
  updateLibrarySteps();
  myControls.encryptExternalBtn.disabled = blocked;
  const readOnly = Boolean(selectedWorkspaceFile?.readOnly);
  const editable = !blocked && selectedWorkspaceFile && !readOnly;
  const encryptionBlocked = blocked || !decryptedWorkspace || Boolean(workspaceDetails?.batchError);
  for (const button of editorButtons) button.disabled = blocked;
  myControls.fileEditor.disabled = blocked || readOnly;
  myControls.editorMode.disabled = blocked;
  for (const input of editorInputs) input.disabled = blocked;
  myControls.deleteFileBtn.disabled = !editable || selectedWorkspaceFile.protected;
  myControls.saveFileBtn.disabled = !editable || selectedFileBytes === null;
  myControls.saveEncryptFileBtn.disabled = myControls.saveFileBtn.disabled || encryptionBlocked;
  myControls.encryptSaveBtn.disabled = encryptionBlocked;
  myControls.confirmEncryptBtn.disabled = encryptionBlocked;
  myControls.downloadFileBtn.disabled = blocked || !selectedWorkspaceFile;
  if (myControls.replaceFileBtn) myControls.replaceFileBtn.disabled = !editable;
}

// Function = Workspace Tree
workspaceTree = window.WorkspaceTree?.create(document, myControls.workspaceFiles, {
  onSelect: file => { selectedWorkspacePath = file.path; },
  getWorkspaceActions: () => [
    { action: 'add-account', label: 'Add Account…', disabled: myControls.addCurrentAccountBtn.disabled, title: myControls.addCurrentAccountBtn.title },
    { action: 'reregion', label: 'ReRegion…', disabled: myControls.reRegionBtn.disabled, title: myControls.reRegionBtn.title },
  ],
  onOpen: file => runMyOperation(() => openWorkspaceFile(file)),
  onAction: (action, file) => {
    if (action === 'add-account') { savedAccounts?.addCurrentAccount(document.activeElement); closeExportMenu(); return; }
    if (action === 'reregion') return openReRegion();
    return runMyOperation(() => {
      if (action === 'replace') return replaceWorkspaceFile(file);
      if (action === 'export') return exportWorkspaceFile(file);
      if (action === 'delete') return deleteWorkspaceFile(file);
    });
  },
  isBusy: saveControlsBlocked,
});

// Function = Update Header
function renderWorkspaceSummary(saves) {
  const titles = new Set(saves.map(save => save.titleId));
  myControls.workspaceCounts.textContent = saves.length
    ? uiText`${saves.length} saves · ${workspaceDetails.files.length} file(s)`
    : uiText`1 save · ${workspaceDetails.files.length} file(s)`;
  const titleId = saves.length ? (titles.size === 1 ? [...titles][0] : '') : workspaceDetails.titleId;
  myControls.workspaceGameId.textContent = titles.size > 1 ? uiText('Multiple Game IDs') : titleId || uiText('Unknown title');
  myControls.workspaceGameId.title = [...titles].join(', ');
  const nameFor = (id, name) => {
    if (name && name !== 'Unknown title') return name;
    return selectedLocalSave?.entry.title === id && selectedLocalSave.entry.name
      ? selectedLocalSave.entry.name : uiText('Unknown title');
  };
  const gameNames = [...new Set(saves.length ? saves.map(save => nameFor(save.titleId, save.gameName)) : [nameFor(titleId, workspaceDetails.gameName)])];
  myControls.workspaceGameName.textContent = gameNames.length > 1 ? uiText('Multiple games') : gameNames[0];
  myControls.workspaceGameName.title = gameNames.join(', ');
}

function renderWorkspace() {
  myControls.workspacePanel.hidden = !decryptedWorkspace;
  const error = workspaceDetails?.batchError;
  myControls.workspaceBatchWarning.hidden = !error;
  myControls.workspaceBatchWarning.textContent = error ? uiText`Encryption unavailable: ${error}` : '';
  updateMyFileActions();
  if (!decryptedWorkspace || !workspaceDetails) return;
  goToLibraryStep(2);
  const saves = workspaceSaves();
  renderWorkspaceSummary(saves);
  myControls.encryptSaveBtn.textContent = saves.length ? uiText`Encrypt all ${saves.length} saves` : uiText('Save & encrypt');
  const newAccountWorkspace = accountWorkspace !== decryptedWorkspace;
  if (newAccountWorkspace) resetRegionSelection();
  accountWorkspace = decryptedWorkspace;
  const currentAccountId = workspaceAccountId();
  savedAccounts?.setCurrentAccount(currentAccountId);
  const mixedAccounts = saves.length > 1 && !currentAccountId;
  myControls.workspaceAccountId.hidden = mixedAccounts;
  myControls.workspaceBatchAccountId.hidden = !mixedAccounts;
  myControls.encryptAccountId.value = savedAccounts
    ? savedAccounts.getTargetId(newAccountWorkspace ? currentAccountId : myControls.encryptAccountId.value || currentAccountId)
    : currentAccountId || myControls.encryptAccountId.value;
  if (workspaceTree) {
    workspaceTree.render(workspaceDetails.files, selectedWorkspacePath, decryptedWorkspace);
    return;
  }
  myControls.workspaceFiles.replaceChildren();
  for (const file of workspaceDetails.files) {
    const row = document.createElement('tr');
    row.dataset.filePath = file.path;
    if (file.readOnly) row.title = uiText('chives.json is read-only.');
    if (selectedWorkspacePath === file.path) row.className = 'selected';
    const name = document.createElement('td');
    name.textContent = file.path;
    const size = document.createElement('td');
    size.textContent = file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KiB`;
    row.append(name, size);
    row.addEventListener('click', () => { selectedWorkspacePath = file.path; renderWorkspace(); });
    row.addEventListener('dblclick', () => runMyOperation(() => openWorkspaceFile(file)));
    myControls.workspaceFiles.appendChild(row);
  }
}

function bytesToHex(bytes, offset = 0) {
  return window.EditorBytes.formatHex(bytes, offset);
}

function editorBytes(mode = myControls.editorMode.value) {
  return window.EditorBytes.parse(myControls.fileEditor.value, mode);
}

// Function = Check Text
function losslessEditorText(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  // A textarea converts CR and CRLF to LF.
  if (!text.includes('\r')) {
    const encoded = new TextEncoder().encode(text);
    if (encoded.length === bytes.length && bytes.every((byte, index) => byte === encoded[index])) return text;
  }
  throw new Error('Text would change the file bytes.');
}

// Function = Count Bytes
function updateEditorByteCount() {
  let count = selectedFileBytes?.length || 0;
  if (pagedEditor ? editorPageChanged : editorDirty) {
    try { count = window.EditorBytes.count(myControls.fileEditor.value, myControls.editorMode.value); } catch {}
  }
  if (pagedEditor) {
    const resized = editorPageChanged && count !== editorVisibleLength;
    editorVisibleLength = count;
    count += pagedEditor.size - selectedFileBytes.length;
    if (resized) editorScroller.sync();
  }
  myControls.editorByteCount.textContent = uiText`${count} byte${count === 1 ? '' : 's'}`;
}

// Function = Reset Draft
function resetEditorDraft() {
  clearTimeout(editorCountTimer);
  editorCountTimer = null;
  editorRevision++;
  editorParsedDraft = null;
  editorSearchState = null;
}

// Function = Queue Count
function queueEditorByteCount() {
  clearTimeout(editorCountTimer);
  const revision = editorRevision;
  editorCountTimer = setTimeout(() => {
    editorCountTimer = null;
    if (revision === editorRevision && selectedWorkspaceFile && myControls.fileEditorDialog.open) updateEditorByteCount();
  }, 100);
}

// Function = Select Bytes
function selectEditorBytes(offset, length = 1) {
  const editor = myControls.fileEditor;
  const range = window.EditorBytes.byteRange(editor.value, myControls.editorMode.value, offset, length);
  if (!range) return;
  editor.focus();
  editor.setSelectionRange(range.start, range.end);
  editor.scrollTop = Math.max(0, editor.scrollHeight * (range.start / Math.max(1, editor.value.length)) - 40);
}

// Function = Find Text
function findEditorText(text, query, cursor) {
  const folded = text.toLowerCase();
  const needle = query.toLowerCase();
  const expanded = folded.length !== text.length;
  const from = expanded ? text.slice(0, cursor).toLowerCase().length : cursor;
  let index = folded.indexOf(needle, from);
  if (index < 0 && from > 0) index = folded.indexOf(needle);
  if (index < 0) return null;
  const end = index + needle.length;
  if (!expanded) return { start: index, end };

  let original = 0, foldedOffset = 0, start = 0;
  for (const character of text) {
    if (foldedOffset <= index) start = original;
    original += character.length;
    foldedOffset += character.toLowerCase().length;
    if (foldedOffset >= end) return { start, end: original };
  }
  return null;
}

// Function = Search Bytes
function editorSearchBytes(query) {
  const compact = query.replace(/\s+/g, '');
  if (compact.length % 2 === 0 && /^[0-9a-f]+$/i.test(compact)) {
    const needle = new Uint8Array(compact.length / 2);
    for (let index = 0; index < needle.length; index++) needle[index] = parseInt(compact.slice(index * 2, index * 2 + 2), 16);
    return needle;
  }
  return new TextEncoder().encode(query);
}

// Function = Find Match
function findInEditor() {
  if (!selectedFileBytes) return;
  const query = myControls.editorSearch.value;
  if (!query) return;
  if (pagedEditor) return navigateInEditor(() => findInPages(query));
  if (myControls.editorMode.value === 'text') {
    const editor = myControls.fileEditor;
    const match = findEditorText(editor.value, query, editor.selectionEnd);
    if (!match) { myStatus(uiText`Could not find ${query}.`); return; }
    editor.focus();
    editor.setSelectionRange(match.start, match.end);
    return;
  }
  const needle = editorSearchBytes(query);
  try {
    if (editorParsedDraft?.revision !== editorRevision) editorParsedDraft = { revision: editorRevision, bytes: editorBytes() };
  } catch (error) { myStatus(error.message); return; }
  const start = editorSearchState?.query === query && editorSearchState.revision === editorRevision ? editorSearchState.next : 0;
  const index = window.EditorBytes.find(editorParsedDraft.bytes, needle, start);
  if (index < 0) {
    myStatus(uiText`Could not find ${query}.`);
    return;
  }
  editorSearchState = { query, revision: editorRevision, next: index + 1 };
  selectEditorBytes(index, needle.length);
  myStatus(uiText`Found ${query} at 0x${index.toString(16)}.`);
}

// Function = Focus Match
async function navigateInEditor(action) {
  if (await runMyOperation(action)) myControls.fileEditor.focus({ preventScroll: true });
}

// Function = Find Across Pages
async function findInPages(query) {
  stageEditorPage();
  const mode = myControls.editorMode.value;
  const editor = myControls.fileEditor;
  let start = editorPageStart;
  if (editorSearchState?.query === query && editorSearchState.revision === editorRevision) start = editorSearchState.next;
  else if (mode === 'text') start += new TextEncoder().encode(editor.value.slice(0, editor.selectionEnd)).length;
  myStatus(uiText('Searching file…'));
  let match;
  if (mode === 'text') match = await pagedEditor.findText(query, start);
  else {
    const needle = editorSearchBytes(query);
    const offset = await pagedEditor.find(needle, start);
    if (offset >= 0) match = { offset, length: needle.length };
  }
  if (!match) { myStatus(uiText`Could not find ${query}.`); return; }
  await showEditorPage(match.offset, mode, match.length);
  const localOffset = match.offset - editorPageStart;
  selectEditorBytes(localOffset, Math.min(match.length, selectedFileBytes.length - localOffset));
  editorScroller.reveal(match.offset);
  editorSearchState = { query, revision: editorRevision, next: match.offset + (mode === 'text' ? match.length : 1) };
  myStatus(uiText`Found ${query} at 0x${match.offset.toString(16)}.`);
  return true;
}

// Function = Jump Offset
function goToEditorOffset() {
  if (!selectedFileBytes) return;
  const value = myControls.editorOffset.value.trim();
  if (!/^[0-9a-f]+$/i.test(value)) {
    myStatus(uiText('Enter a hexadecimal offset, for example 1b8.'));
    return;
  }
  if (pagedEditor) return navigateInEditor(async () => {
    stageEditorPage();
    if (!pagedEditor.size) { myStatus(uiText('The edited file is empty.')); return; }
    const offset = Math.min(parseInt(value, 16), pagedEditor.size - 1);
    await showEditorPage(offset);
    selectEditorBytes(offset - editorPageStart);
    editorScroller.reveal(offset);
    myStatus(uiText`Moved to offset 0x${offset.toString(16)}.`);
    return true;
  });
  let length;
  try { length = window.EditorBytes.count(myControls.fileEditor.value, myControls.editorMode.value); }
  catch (error) { myStatus(error.message); return; }
  if (!length) { myStatus(uiText('The edited file is empty.')); return; }
  const offset = Math.min(parseInt(value, 16), length - 1);
  selectEditorBytes(offset);
  myStatus(uiText`Moved to offset 0x${offset.toString(16)}.`);
}

// Function = Show Draft
function renderEditor(draft, mode, dirty) {
  window.SaveInspector?.setFile({
    root: decryptedWorkspace, path: selectedWorkspaceFile.path, game: workspaceDetails?.gameName,
  });
  myControls.fileEditorPanel.hidden = false;
  openSaveDialog(myControls.fileEditorDialog);
  myControls.editorFileName.textContent = selectedWorkspaceFile.path;
  myControls.editorMode.value = mode;
  myControls.fileEditor.value = draft;
  myControls.editorScroll.hidden = !pagedEditor;
  myControls.editorScroll.parentElement.classList.toggle('virtual-scroll', Boolean(pagedEditor));
  myControls.fileEditor.wrap = pagedEditor && mode === 'hex' ? 'off' : 'soft';
  editorPageChanged = false;
  resetEditorDraft();
  editorDirty = dirty;
  myControls.saveFileBtn.textContent = dirty ? uiText('Save changes *') : uiText('Save changes');
  myControls.editorHint.textContent = mode === 'hex'
    ? uiText('Offsets and hex bytes are on the left. The ASCII preview is on the right.')
    : uiText('Edit text directly. Switch to hex mode for byte-level editing.');
  updateEditorByteCount();
  updateMyFileActions();
}

async function openWorkspaceFile(file) {
  if (file.readOnly) { myStatus(uiText('chives.json is read-only.')); return; }
  if (editorDirty && !await confirmSaveAction('Discard unsaved changes to this file?')) return;
  const opener = [...myControls.workspaceFiles.querySelectorAll('tr[data-file-path]')].find(row => row.dataset.filePath === file.path) || document.activeElement;
  await readEditorFile(decryptedWorkspace, file.path, file);
  selectedWorkspacePath = file.path;
  editorOpener = opener;
  myControls.editorStatus.textContent = '';
  renderWorkspace();
}

// Function = Read Editor
async function readEditorFile(root, path, file = selectedWorkspaceFile, offset = 0, mode = 'hex') {
  let model = null, start = 0, bytes;
  if (file.size <= PAGED_EDITOR_THRESHOLD) {
    const result = await window.saveEditor.read({ root, path });
    if (!result.paged) bytes = window.EditorBytes.fromBase64(result.data);
  }
  if (!bytes) {
    model = await window.PagedEditor.open(range => window.saveEditor.readPage({ root, path, ...range }));
    if (mode === 'text') await model.validateText();
    ({ start, bytes } = await model.windowAt(offset, mode));
  }
  const draft = mode === 'text' ? losslessEditorText(bytes) : bytesToHex(bytes, start);
  editorScroller?.reset();
  selectedWorkspaceFile = file;
  pagedEditor = model;
  editorPageStart = start;
  selectedFileBytes = bytes;
  renderEditor(draft, mode, false);
  if (pagedEditor) { editorScroller.sync(); editorScroller.reveal(offset); }
}

// Function = Keep Page Edits
function stageEditorPage(mode = myControls.editorMode.value) {
  if (!editorPageChanged) return;
  const bytes = editorBytes(mode);
  pagedEditor.replace(editorPageStart, selectedFileBytes.length, bytes);
  selectedFileBytes = bytes;
  editorVisibleLength = bytes.length;
  editorPageChanged = false;
}

// Function = Display Page
async function showEditorPage(offset, mode = myControls.editorMode.value, span = 1, canRender?) {
  const model = pagedEditor;
  const page = await model.windowAt(offset, mode, span);
  if (pagedEditor !== model || (canRender && !canRender())) return false;
  const draft = mode === 'text' ? losslessEditorText(page.bytes) : bytesToHex(page.bytes, page.start);
  editorPageStart = page.start;
  selectedFileBytes = page.bytes;
  renderEditor(draft, mode, pagedEditor.dirty);
  return true;
}

// Function = Scroll File
async function scrollEditorTo(offset) {
  if (!pagedEditor || saveControlsBlocked()) return false;
  const operation = myOperationSequence, revision = editorRevision;
  stageEditorPage();
  return showEditorPage(offset, myControls.editorMode.value, 1,
    () => operation === myOperationSequence && revision === editorRevision && !saveControlsBlocked());
}

// Function = Editor Closing
function hideEditorWindow() {
  window.SaveInspector?.setFile(null);
  resetEditorDraft();
  editorScroller?.reset();
  closeSaveDialog(myControls.fileEditorDialog);
  closeExportMenu();
  myControls.fileEditorPanel.hidden = true;
  myControls.fileEditor.value = '';
  selectedWorkspaceFile = null;
  selectedFileBytes = null;
  pagedEditor = null;
  editorPageStart = 0;
  editorPageChanged = false;
  editorDirty = false;
  const opener = editorOpener;
  editorOpener = null;
  if (opener?.isConnected && !opener.hidden) opener.focus();
}

async function closeFileEditor() {
  if (editorDirty && !await confirmSaveAction('Discard unsaved changes to this file?')) return;
  hideEditorWindow();
}

myControls.closeFileEditorBtn.addEventListener('click', () => runMyOperation(closeFileEditor));
// Function = Dismiss Editor
function dismissFileEditor(event) {
  event.preventDefault();
  event.stopPropagation();
  if (!myControls.fileMoreOptions.hidden) {
    closeExportMenu();
    myControls.fileMoreBtn.focus();
    return;
  }
  void runMyOperation(closeFileEditor);
}
myControls.fileEditorDialog.addEventListener('cancel', dismissFileEditor);
myControls.fileEditorDialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') dismissFileEditor(event);
});

// Function = Replace File
async function replaceWorkspaceFile(file, droppedPath = '') {
  const root = decryptedWorkspace;
  const current = workspaceDetails?.files.find(candidate => candidate.path === file.path);
  if (!root || !current || current.readOnly || typeof window.saveEditor.replace !== 'function') return;
  const path = current.path;
  const replacingEditor = selectedWorkspaceFile?.path === path;
  if (replacingEditor && editorDirty
    && !await confirmSaveAction('Discard unsaved changes to this file and replace it?')) return;
  const result = droppedPath
    ? await window.saveEditor.replaceWithFile({ root, path, filePath: droppedPath })
    : await window.saveEditor.replace({ root, path });
  if (!result || root !== decryptedWorkspace) return;
  workspaceDetails = result;
  workspaceModified = true;
  let editorNotice = '';
  if (replacingEditor) {
    const replacement = result.files.find(candidate => candidate.path === path);
    if (replacement) {
      try {
        await readEditorFile(root, path, replacement);
      } catch (error) {
        hideEditorWindow();
        editorNotice = ' Select the file again to retry opening it.';
        myLog(`Replaced ${path}, but could not open it in the editor: ${error.message}`);
      }
    } else hideEditorWindow();
  } else if (selectedWorkspaceFile) {
    selectedWorkspaceFile = result.files.find(candidate => candidate.path === selectedWorkspaceFile.path) || selectedWorkspaceFile;
  }
  renderWorkspace();
  myStatus(uiText`${path} replaced in the decrypted workspace.${editorNotice}`);
  myLog(`Replaced ${path} in the decrypted workspace.`);
}

// Function = Drop File Replacement
{
  const panel = myControls.workspacePanel;
  const clear = () => panel.classList.remove('drag-active');
  panel.addEventListener('dragover', event => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault(); event.stopPropagation();
    panel.classList.add('drag-active');
    event.dataTransfer.dropEffect = 'copy';
  });
  panel.addEventListener('dragleave', event => {
    event.preventDefault(); event.stopPropagation(); clear();
  });
  panel.addEventListener('drop', event => {
    event.preventDefault(); event.stopPropagation(); clear();
    if (saveControlsBlocked()) { myStatus(uiText('Finish the current transfer or save operation first.')); return; }
    const files = Array.from<File>(event.dataTransfer.files || []);
    if (files.length !== 1) { myStatus(uiText('Drop one replacement file at a time.')); return; }
    const file: any = files[0];
    if (typeof file.path !== 'string' || !file.path.trim()) {
      myStatus(uiText('This item has no local file path. Drop it from your file manager.'));
      return;
    }
    const row = event.target.closest?.('tr[data-file-path]');
    const path = row?.dataset.filePath || selectedWorkspaceFile?.path;
    const current = workspaceDetails?.files.find(candidate => candidate.path === path);
    if (!current) { myStatus(uiText('Select a file in the decrypted workspace before dropping a replacement.')); return; }
    if (current.readOnly) { myStatus(uiText`${current.path} is protected and cannot be replaced.`); return; }
    void runMyOperation(() => replaceWorkspaceFile(current, file.path));
  });
  document.addEventListener('dragend', clear);
  window.addEventListener('blur', clear);
}

// Function = Export File
async function exportWorkspaceFile(file) {
  if (!decryptedWorkspace || !workspaceDetails?.files.some(candidate => candidate.path === file.path)) return;
  const destination = await window.saveEditor.downloadFile({ root: decryptedWorkspace, path: file.path });
  if (destination) myStatus(uiText`File exported to ${destination}`);
}

// Function = Delete File
async function deleteWorkspaceFile(file) {
  const root = decryptedWorkspace;
  const current = workspaceDetails?.files.find(candidate => candidate.path === file.path);
  if (!root || !current || current.protected || current.readOnly) return;
  if (!await confirmSaveAction(`Delete ${current.path} from the decrypted workspace?`)) return;
  const result = await window.saveEditor.delete({ root, path: current.path });
  if (!result || root !== decryptedWorkspace) return;
  workspaceDetails = result;
  workspaceModified = true;
  myLog(`Deleted ${current.path} from the decrypted workspace.`);
  if (selectedWorkspaceFile?.path === current.path) {
    hideEditorWindow();
  }
  renderWorkspace();
}

// Function = Close Workspace
async function closeMyWorkspace(confirmed = false) {
  if ((editorDirty || workspaceModified) && confirmed !== true
    && !await confirmSaveAction('Discard changes that have not been encrypted and close the decrypted files?')) return;
  const temporaryId = decryptedTemporaryId;
  decryptedTemporaryId = null;
  encryptToSaveStorage = false;
  decryptedWorkspace = null;
  workspaceDetails = null;
  hideEditorWindow();
  closeReRegion();
  selectedWorkspacePath = '';
  resetRegionSelection();
  workspaceTree?.reset();
  accountWorkspace = null;
  workspaceModified = false;
  renderWorkspace();
  myControls.encryptPanel.hidden = true;
  savedAccounts?.setCurrentAccount('');
  myControls.workspaceAccountId.hidden = false;
  myControls.workspaceBatchAccountId.hidden = true;
  goToLibraryStep(selectedLocalSave ? 1 : 0);
  myStatus(selectedLocalSave ? uiText('Decrypted files closed. Your original save is still selected.') : uiText('Decrypted files closed.'));
  await releaseSaveTemporary(temporaryId);
}

// Function = Decrypt Inputs
async function decryptInputs(inputSelection, { external = false }: any = {}) {
  const cancellation = myCancellationSequence;
  const inputs = await inputSelection;
  if (!inputs.length || !saveRequestCurrent(cancellation)) return false;
  if (decryptedWorkspace && !await confirmSaveAction(workspaceModified || editorDirty
    ? 'Discard changes that have not been encrypted and decrypt another save?'
    : 'Close the current decrypted files before decrypting another save?')) return false;
  myStatus(uiText('Decrypting your save…'));
  const opened = await openSaveWorkspace(window.saveEditor.run({
    operation: 'decrypt',
    inputs,
    ...(!external && savePlatform(selectedLocalSave?.entry) ? { platform: savePlatform(selectedLocalSave.entry) } : {}),
    ...saveJobOptions(),
  }), { external });
  if (!opened) return false;
  myStatus(uiText('Your save is decrypted. Select a file to edit, or export the decrypted ZIP.'));
  myLog('Decrypted files are ready to edit.');
  return true;
}

// Function = Open Workspace
async function openSaveWorkspace(pending, { external = false, saveToStorage = false }: any = {}) {
  const cancellation = myCancellationSequence;
  const result = await pending;
  if (!result) return null;
  if (!saveRequestCurrent(cancellation)) {
    if (result.temporaryId !== decryptedTemporaryId) await releaseSaveTemporary(result.temporaryId);
    return null;
  }
  const previousTemporaryId = decryptedTemporaryId;
  decryptedTemporaryId = result.temporaryId || null;
  encryptToSaveStorage = saveToStorage;
  if (external) {
    selectedLocalSave = null;
    myControls.selectedSavePanel.hidden = true;
  }
  decryptedWorkspace = result.workspace;
  workspaceDetails = result.info;
  hideEditorWindow();
  closeReRegion();
  selectedWorkspacePath = '';
  resetRegionSelection();
  workspaceModified = false;
  renderWorkspace();
  if (previousTemporaryId !== decryptedTemporaryId) await releaseSaveTemporary(previousTemporaryId);
  return saveRequestCurrent(cancellation) ? result : null;
}

// Function = Open Decrypted Save
async function openExternalEncrypt(droppedPath?) {
  const opened = await runMyOperation(async () => {
    const cancellation = myCancellationSequence;
    const input = droppedPath || await window.saveEditor.chooseSaveZip();
    if (!input || !saveRequestCurrent(cancellation)) return false;
    if (decryptedWorkspace && !await confirmSaveAction(editorDirty || workspaceModified
      ? 'Discard changes that have not been encrypted and open another save?'
      : 'Close the current decrypted files and open another save?')) return false;
    myStatus(uiText('Opening decrypted save…'));
    const result = await openSaveWorkspace(window.saveEditor.prepareExternalEncrypt(input), { external: true, saveToStorage: true });
    if (!result) return false;
    myStatus(uiText('Edit your save, then use Save & encrypt to write it to Save storage.'));
    return true;
  });
  if (opened) myControls.encryptSaveBtn.focus();
}

myControls.encryptExternalBtn.addEventListener('click', () => openExternalEncrypt());
myControls.refreshMySavesBtn.addEventListener('click', () => runMyOperation(async () => {
  await loadSaveStorage();
  myStatus(mySaves.length ? uiText`Found ${mySaves.length} local save file(s).` : emptyLocalMessage());
}));

// Function = Storage Path
function updateSaveStoragePath() {
  const root = profileRoot || options().profileRoot;
  document.getElementById('saveStorageRoot').value = root;
  document.getElementById('saveStoragePath').textContent = uiText`Save storage: ${root}`;
}

// Function = Storage Selection
async function chooseSaveStorage() {
  return runMyOperation(async () => {
    const root = await window.saveTransfer.chooseOutput();
    if (!root || accountClosing) return;
    if (decryptedWorkspace && !await confirmSaveAction(workspaceModified || editorDirty
      ? 'Change save storage and discard changes that have not been encrypted?'
      : 'Change save storage and close the current decrypted save?')) return;
    const settings = await window.saveTransfer.getSettings();
    if (accountClosing) return;
    await window.saveTransfer.saveSettings({ ...settings, output: root, assets: root, metadata: '' });
    if (accountClosing) return;
    if (decryptedWorkspace) await closeMyWorkspace(true);
    resetUploadUI();
    profileRoot = root;
    loadedLocalPath = null;
    storageInventory = { root: '', entries: [], users: [], warnings: [] };
    mySaves = []; cmpLocalUsers = [];
    selectedLocalSave = null;
    renderLocalUsers([], []);
    renderMySaves();
    applyConsoleProfile();
    updateSaveStoragePath();
    await loadSaveStorage();
    myStatus(uiText`Save storage changed to ${root}. Existing files were not moved.`);
  });
}
document.getElementById('chooseSaveStorageBtn').addEventListener('click', chooseSaveStorage);
document.getElementById('chooseSaveStorageSettingsBtn').addEventListener('click', chooseSaveStorage);

// Function = Open Local Folder
document.getElementById('openLocalFolderBtn').addEventListener('click', () => runMyOperation(async () => {
  await window.saveEditor.openLocalFolder(profileRoot || options().profileRoot);
  await refreshMySaves();
  myControls.localUserSelect.value = 'localfolder';
  selectedLocalSave = null;
  myControls.selectedSavePanel.hidden = true;
  await refreshMySaves(storageInventory);
}));

// Function = Decrypt Another Save
function decryptAnotherSave(droppedPath?) {
  return runMyOperation(() => decryptInputs(droppedPath ? [droppedPath] : window.saveEditor.chooseInput(), { external: true }));
}
myControls.decryptExternalBtn.addEventListener('click', () => decryptAnotherSave());

// Function Theme Save Actions
function showLibraryWorkspace() {
  showPage('library');
  myControls.mySavesTab.hidden = false;
  goToLibraryStep(decryptedWorkspace ? 2 : selectedLocalSave ? 1 : 0);
}
function refreshLibraryPage() {
  goToLibraryStep(decryptedWorkspace ? 2 : selectedLocalSave ? 1 : 0);
  if (!mySaveOperation && (activeTransfer || browseSessionActive)) return refreshPublishedSaves();
  return runMyOperation(async () => {
    if (await loadSaveStorage()) myStatus(mySaves.length ? uiText('Select a save to get started.') : emptyLocalMessage());
  });
}
function themeSaveAction(action) {
  if (saveControlsBlocked()) {
    myStatus(uiText('Finish the current transfer or save operation first.'));
    return null;
  }
  showLibraryWorkspace();
  return action();
}
window.GarlicUiActions.register('open-library', ({ refresh = true }: any = {}) => {
  showLibraryWorkspace();
  return refresh ? refreshLibraryPage() : true;
});
window.GarlicUiActions.register('decrypt-save', ({ path }: any = {}) => themeSaveAction(() => decryptAnotherSave(path)));
window.GarlicUiActions.register('encrypt-save', ({ path }: any = {}) => themeSaveAction(() => openExternalEncrypt(path)));
window.GarlicUiActions.register('encrypt-current-save', () => themeSaveAction(() => runMyOperation(encryptWorkspace)));


// Function = Save Drop Targets
{
  const zones: [HTMLElement, boolean][] = [
    [document.getElementById('decryptExternalDropZone'), true],
    [document.getElementById('encryptExternalDropZone'), false],
  ];
  const fileDrag = event => {
    const transfer = event.dataTransfer;
    return Boolean(transfer && (Array.from(transfer.types || []).includes('Files')
      || transfer.files?.length || Array.from(transfer.items || []).some((item: any) => item.kind === 'file')));
  };
  let activeZone = null, dragDepth = 0;
  const clear = () => {
    activeZone?.classList.remove('drag-active');
    activeZone = null; dragDepth = 0;
  };
  for (const [zone, decrypt] of zones) {
    if (!zone) continue;
    const highlight = event => {
      const files = Array.from<File>(event.dataTransfer.files || []);
      const items = Array.from(event.dataTransfer.items || []).filter((item: any) => item.kind === 'file');
      const valid = files.length ? files.length === 1 && (!decrypt || /\.zip$/i.test(files[0].name)) : items.length <= 1;
      const canDrop = valid && !saveControlsBlocked();
      zone.classList.toggle('drag-active', canDrop);
      event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
    };
    zone.addEventListener('dragenter', event => {
      if (!fileDrag(event)) return;
      event.preventDefault(); event.stopPropagation();
      if (zone !== activeZone) { clear(); activeZone = zone; }
      dragDepth++;
      highlight(event);
    });
    zone.addEventListener('dragover', event => {
      if (!fileDrag(event)) return;
      event.preventDefault(); event.stopPropagation();
      if (zone !== activeZone) { clear(); activeZone = zone; }
      highlight(event);
    });
    zone.addEventListener('dragleave', event => {
      if (activeZone !== zone) return;
      event.preventDefault(); event.stopPropagation();
      if (--dragDepth <= 0) clear();
    });
    zone.addEventListener('drop', event => {
      clear();
      if (!fileDrag(event)) return;
      event.preventDefault(); event.stopPropagation();
      if (saveControlsBlocked()) { myStatus(uiText('Finish the current transfer or save operation first.')); return; }
      const files = Array.from<File>(event.dataTransfer.files || []);
      if (files.length !== 1) {
        myStatus(decrypt ? uiText('Drop one encrypted save ZIP at a time.') : uiText('Drop one save folder or ZIP at a time.'));
        return;
      }
      const [file] = files;
      if (decrypt && !/\.zip$/i.test(file.name)) { myStatus(uiText('Drop an encrypted save ZIP (.zip).')); return; }
      if (typeof file.path !== 'string' || !file.path.trim()) {
        myStatus(decrypt ? uiText('This ZIP has no local file path. Drop it from your file manager.')
          : uiText('This item has no local file path. Drop it from your file manager.'));
        return;
      }
      if (decrypt) void decryptAnotherSave(file.path);
      else void openExternalEncrypt(file.path);
    });
  }
  document.addEventListener('dragover', event => {
    if (!fileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
    clear();
  });
  document.addEventListener('drop', event => { if (fileDrag(event)) { event.preventDefault(); clear(); } });
  document.addEventListener('dragend', clear);
  document.addEventListener('transfer-state-changed', () => { if (saveControlsBlocked()) clear(); });
  window.addEventListener('blur', clear);
}

myControls.mySaveDecryptBtn.addEventListener('click', () => runMyOperation(async () => {
  if (!selectedLocalSave) return;
  await decryptInputs(window.saveEditor.localFile(localSaveOptions()));
}));

async function uploadCurrentSave() {
  if (localFolderSave()) {
    myStatus(uiText('Resign or encrypt this save into an account folder before uploading.'));
    return;
  }
  if (encryptToSaveStorage) {
    myStatus(uiText('Use Save & encrypt, then select the encrypted save in Save storage to upload.'));
    return;
  }
  if (workspaceSaves().length) {
    myStatus(uiText('Extract the encrypted batch ZIP and add its saves to Local files before uploading.'));
    return;
  }
  if (accountClosing || !selectedLocalSave) return;
  const targetTitle = myControls.targetTitleId.value.trim().toUpperCase();
  const sourceTitle = String(workspaceDetails?.titleId || selectedLocalSave.entry.title || '').toUpperCase();
  if (targetTitle && targetTitle !== sourceTitle) {
    myStatus(uiText('Export the encrypted PPSA copy and add it under its target PPSA before uploading.'));
    return;
  }
  if (regionKeystone) {
    myStatus(uiText('Export the encrypted region copy and add it to Local files before uploading.'));
    return;
  }
  let selection;
  if (selectedLocalSave.entry.localSource === 'pc') {
    selection = { entryIds: [selectedLocalSave.entry.id], storage: true, storageRoot: loadedLocalPath,
      accountId: selectedLocalSave.entry.accountId || selectedLocalSave.entry.owner };
  } else {
    selection = { entryIds: [selectedLocalSave.entry.id], userId: selectedLocalSave.entry.owner,
      accountId: selectedLocalSave.entry.accountId || null, sourceAssets: options().assets };
  }
  if (accountClosing) return;
  document.querySelector('[data-page="upload"]').click();
  offerCloseAfterUpload();
  await startUpload(selection);
}

// Once this save is on the PS5, offer to close its decrypted files.
let closeAfterUpload = null;
function offerCloseAfterUpload() {
  closeAfterUpload = decryptedWorkspace ? { temporaryId: decryptedTemporaryId, uploading: false } : null;
}
window.saveTransfer.onEvent(async event => {
  const pending = closeAfterUpload;
  if (!pending) return;
  if (activeTransfer === 'upload') pending.uploading = true;
  if (['error', 'canceled'].includes(event.type) || event.type === 'status' && event.message === 'Transfer stopped.') closeAfterUpload = null;
  if (event.type !== 'done' || event.metadataOnly) return;
  closeAfterUpload = null;
  if (!pending.uploading || !decryptedWorkspace || decryptedTemporaryId !== pending.temporaryId) return;
  if (await confirmSaveAction(uiText('The save is on your PS5. Close the decrypted files?'))) await closeMyWorkspace();
});

myControls.uploadSaveBtn.addEventListener('click', uploadCurrentSave);
myControls.uploadEncryptedBtn.addEventListener('click', uploadCurrentSave);

function closeExportMenu() {
  for (const [button, options] of [
    ['saveMoreBtn', 'saveMoreOptions'],
    ['workspaceMoreBtn', 'workspaceMoreOptions'],
    ['fileMoreBtn', 'fileMoreOptions'],
  ]) {
    myControls[options].hidden = true;
    myControls[button].setAttribute('aria-expanded', 'false');
  }
}

for (const [button, options] of [
  ['saveMoreBtn', 'saveMoreOptions'],
  ['workspaceMoreBtn', 'workspaceMoreOptions'],
  ['fileMoreBtn', 'fileMoreOptions'],
]) {
  myControls[button].addEventListener('click', (event) => {
    event.stopPropagation();
    const wasOpen = !myControls[options].hidden;
    closeExportMenu();
    myControls[options].hidden = wasOpen;
    myControls[button].setAttribute('aria-expanded', String(!wasOpen));
  });
}
document.addEventListener('click', (event) => {
  if (!event.target.closest('.dropdown')) closeExportMenu();
});

// Function = Export Workspace
function exportDecryptedWorkspace() {
  if (!decryptedWorkspace) return null;
  if (encryptToSaveStorage) return window.saveEditor.downloadArchive(decryptedWorkspace);
  return decryptedTemporaryId ? window.saveEditor.exportDecrypted(decryptedTemporaryId) : null;
}

// Function = Decrypt and Export
myControls.decryptExportBtn.addEventListener('click', () => runMyOperation(async function decryptAndExportSave() {
  closeExportMenu();
  if (!selectedLocalSave) return;
  if (!await decryptInputs(window.saveEditor.localFile(localSaveOptions()))) return;
  const destination = await exportDecryptedWorkspace();
  if (destination) {
    await closeMyWorkspace();
    myStatus(uiText`Decrypted save exported to ${destination}`);
  }
}));

myControls.mySaveExportBtn.addEventListener('click', () => runMyOperation(async () => {
  closeExportMenu();
  if (!selectedLocalSave) return;
  const result = await window.saveTransfer.exportLocalSave(localSaveOptions());
  if (result) myStatus(uiText`Original save exported to ${result.destination}`);
}));

myControls.mySaveImportBtn.addEventListener('click', () => {
  if (selectedLocalSave) chooseImportReplacement(selectedLocalSave.entry, selectedLocalSave.file);
});

// Function = Resign Controls
function updateResignControls() {
  const loading = Boolean(resignDraft?.loading);
  myControls.resignAccountSelect.disabled = loading;
  myControls.resignAccountId.disabled = loading;
  myControls.confirmResignBtn.disabled = loading;
  myControls.cancelResignBtn.disabled = false;
  myControls.resignAccountInputLabel.hidden = myControls.resignAccountSelect.value !== '__other__';
  for (const button of [myControls.resignExportBtn, myControls.resignMoveBtn, myControls.cancelResignResultBtn]) {
    button.disabled = mySaveOperation || resignReleasing;
  }
  updateMyFileActions();
  updateTitleControls();
}

// Function = Resign Focus
function restoreResignFocus(opener) {
  const target = [opener, myControls.mySaveResignBtn, myControls.refreshMySavesBtn].find(control =>
    control?.isConnected && !control.disabled && !control.hidden && !control.closest('[hidden]')
    && !control.closest('dialog:not([open])'));
  target?.focus({ preventScroll: true });
}

// Function = Resign Dialog Closing
function closeResignAccount(restoreFocus = true) {
  if (!resignDraft) return;
  const draft = resignDraft;
  resignDraft = null;
  closeSaveDialog(myControls.resignDialog);
  updateResignControls();
  if (restoreFocus) restoreResignFocus(draft.opener);
}

// Function = Resign Account Picker
async function openResignAccount(_event?, group = null) {
  if (saveControlsBlocked() || !selectedLocalSave || document.querySelector('dialog[open]')) return;
  closeExportMenu();
  const draft = { save: selectedLocalSave, key: localSaveKey(selectedLocalSave), opener: document.activeElement,
    options: group ? null : localSaveOptions(), group, loading: true };
  resignDraft = draft;
  myControls.resignHeading.textContent = uiText(group ? 'Resign game saves' : 'Resign save');
  myControls.resignError.textContent = '';
  myControls.resignStatus.textContent = uiText('Loading saved accounts…');
  myControls.resignAccountSelect.replaceChildren();
  myControls.resignAccountId.value = '';
  myControls.resignAccountId.readOnly = false;
  openSaveDialog(myControls.resignDialog);
  updateResignControls();
  try {
    await savedAccounts?.waitForChanges();
    const state = typeof window.saveAccounts?.getState === 'function' ? await window.saveAccounts.getState() : {};
    if (resignDraft !== draft || accountClosing) return;
    const seen = new Set();
    for (const account of Array.isArray(state.accounts) ? state.accounts : []) {
      const id = String(account?.id || '').trim().toLowerCase();
      if (!/^[0-9a-f]{16}$/.test(id) || /^0+$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const option = document.createElement('option');
      option.value = id;
      option.textContent = state.displayMode === 'id' ? id : account.name || id;
      option.title = id;
      myControls.resignAccountSelect.append(option);
    }
    const other = document.createElement('option');
    other.value = '__other__'; other.textContent = uiText('Other…');
    myControls.resignAccountSelect.append(other);
    const selected = String(state.selectedId || '').toLowerCase();
    myControls.resignAccountSelect.value = seen.has(selected) ? selected : '__other__';
    myControls.resignStatus.textContent = group
      ? uiText`${currentGame(group).saves.length} save(s) selected for this game. Choose the target account.`
      : uiText('Choose a saved account or select Other to enter an Account ID.');
    draft.loading = false;
    updateResignControls();
    (myControls.resignAccountSelect.value === '__other__' ? myControls.resignAccountId : myControls.resignAccountSelect).focus();
  } catch (error) {
    if (resignDraft !== draft) return;
    myControls.resignError.textContent = uiText(error.message || 'Could not load saved accounts.');
    myControls.resignStatus.textContent = uiText('Close this window and try again.');
  }
}

// Function = Resign Result
function showResignResult(ready, error = '') {
  resignResult = ready;
  myControls.resignResultSummary.textContent = uiText`${ready.saveCount || 1} save(s) ready for Account ID ${ready.accountId}.`;
  myControls.resignResultError.textContent = error;
  openSaveDialog(myControls.readyResignDialog);
  updateResignControls();
  myControls.resignExportBtn.focus();
}

// Function = Release Resigned Save
async function discardResignResult({ closing = false }: any = {}) {
  if (!resignResult || (mySaveOperation && !closing) || resignReleasing) return;
  const ready = resignResult;
  resignResult = null;
  resignReleasing = true;
  closeSaveDialog(myControls.readyResignDialog);
  updateResignControls();
  try {
    await window.saveEditor.releaseResign(ready.temporaryId);
    if (!closing) myStatus(uiText('Resigned copy discarded. The original save was kept.'));
  } catch (error) {
    if (closing) { resignResult = ready; throw error; }
    showResignResult(ready, uiText(error.message || 'Could not discard the resigned copy.'));
  } finally {
    resignReleasing = false;
    updateResignControls();
    if (!resignResult && !closing) restoreResignFocus(ready.opener);
  }
}

// Function = Prepare Resign
async function prepareResign(event) {
  event?.preventDefault();
  const draft = resignDraft;
  if (!draft || draft.loading || mySaveOperation || accountClosing) return;
  const accountId = (myControls.resignAccountSelect.value === '__other__'
    ? myControls.resignAccountId.value : myControls.resignAccountSelect.value).trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(accountId) || /^0+$/.test(accountId)) {
    myControls.resignError.textContent = uiText('Enter a nonzero 16-digit hexadecimal Account ID.');
    myControls.resignAccountId.setAttribute('aria-invalid', 'true');
    myControls.resignAccountId.focus();
    return;
  }
  let targetTitleId;
  try {
    if (draft.group) draft.options = gameSelection(draft.group);
    targetTitleId = selectedTargetTitleId(draft.save.entry.title);
  }
  catch (error) { myControls.resignError.textContent = uiText(error.message); return; }
  const job = { ...draft.options, accountId, useCurrentAccount: false, platform: savePlatform(draft.save.entry),
    ...saveJobOptions(), ...(targetTitleId ? { targetTitleId } : {}),
    ...(regionKeystone?.data ? { replacementKeystone: regionKeystone.data } : {}) };
  const cancellation = myCancellationSequence;
  closeResignAccount(false);
  let failure;
  const ready = await runMyOperation(async () => {
    myStatus(uiText('Resigning your save…'));
    try {
      const prepared = await window.saveEditor.prepareResign(job);
      if (!prepared || typeof prepared.temporaryId !== 'string' || !prepared.temporaryId || prepared.accountId !== accountId) {
        if (prepared?.temporaryId) await window.saveEditor.releaseResign(prepared.temporaryId)
          .catch(error => myLog(`Could not release the resigned copy: ${error.message}`));
        throw new Error('The resigned save result is invalid.');
      }
      return { ...prepared, storageRoot: draft.options.storageRoot, opener: draft.opener };
    } catch (error) { failure = error; throw error; }
  });
  if (ready && (accountClosing || cancellation !== myCancellationSequence)) {
    await window.saveEditor.releaseResign(ready.temporaryId).catch(error => myLog(`Could not release the resigned copy: ${error.message}`));
    return;
  }
  if (accountClosing) return;
  if (ready) { showResignResult(ready); return; }
  if (failure && cancellation === myCancellationSequence && selectedLocalSave && localSaveKey(selectedLocalSave) === draft.key) {
    resignDraft = draft;
    myControls.resignError.textContent = uiText(failure.message);
    openSaveDialog(myControls.resignDialog);
    updateResignControls();
  }
}

// Function = Finish Resign
const SAVE_EXISTS = /An encrypted save with this name already exists/i;

// Function = Readable Error
// Without "Error invoking remote method …" and with the catalog translation.
function readableSaveError(error) {
  const message = window.GarlicBackendText?.clean?.(error?.message || '') ?? error?.message ?? '';
  return uiText(message);
}

async function finishResign(action, { replace = false }: any = {}) {
  const ready = resignResult;
  if (!ready || mySaveOperation || resignReleasing || accountClosing) return;
  resignResult = null;
  closeSaveDialog(myControls.readyResignDialog);
  let failure;
  const result = await runMyOperation(async () => {
    try {
      const finished = await window.saveEditor.finishResign({ temporaryId: ready.temporaryId, action, storageRoot: ready.storageRoot,
        replace });
      if (finished && !finished.canceled && action === 'move') {
        try { await refreshMySaves(); }
        catch (error) { myLog(`Could not refresh Save storage: ${error.message}`); }
      }
      return finished;
    } catch (error) { failure = error; throw error; }
  });
  if (accountClosing) return;
  // The account folder already has a different save
  // with this name. Asking again showed the same error in a loop: ask once
  // whether to replace it (the old file is kept as a backup).
  if (action === 'move' && !replace && failure && SAVE_EXISTS.test(failure.message)) {
    resignResult = ready;
    const inApp = Boolean(window.GarlicDialog?.supported?.());
    const choice = await chooseReplace(uiText('The account folder already has a save with this name.'),
      uiText('Save already in the account folder'),
      uiText('Replace it with the resigned copy? The previous file is kept in the backup folder. You can also export the resigned copy as a ZIP instead.'),
      [
        { value: 'replace', primary: true, label: uiText('Replace it (keep a backup)') },
        { value: 'export', label: uiText('Export as ZIP instead') },
      ]);
    if (choice === 'replace' || choice === 'export') {
      await finishResign(choice === 'replace' ? 'move' : 'export', { replace: choice === 'replace' });
      return;
    }
    if (inApp) {
      myStatus(uiText('The resigned copy was not moved. The original save was kept.'));
      await discardResignResult();
      return;
    }
    // Without the in-app dialog, keep the result open so Export stays available.
    showResignResult(ready, readableSaveError(failure));
    return;
  }
  if (!result || result.canceled) {
    showResignResult(ready, failure ? readableSaveError(failure) : '');
    return;
  }
  if (action === 'move') {
    myStatus(uiText`Saved ${result.saveCount || ready.saveCount || 1} resigned save(s) to the account folder. The original save was kept.`);
    for (const destination of result.paths || []) myLog(`Resigned copy: ${destination}`);
    pendingAccountOffers.set(ready.accountId, { name: '', kind: 'resign' });
    void offerPendingAccounts();
  } else {
    myStatus(uiText`Resigned save exported to ${result.output}`);
    myLog(`Resigned copy: ${result.output}`);
  }
  updateResignControls();
  restoreResignFocus(ready.opener);
}

myControls.mySaveResignBtn.addEventListener('click', openResignAccount);
myControls.resignForm.addEventListener('submit', prepareResign);
myControls.resignAccountSelect.addEventListener('change', () => {
  myControls.resignError.textContent = '';
  myControls.resignAccountId.removeAttribute('aria-invalid');
  updateResignControls();
  if (myControls.resignAccountSelect.value === '__other__') myControls.resignAccountId.focus();
});
myControls.resignAccountId.addEventListener('input', () => {
  myControls.resignError.textContent = '';
  myControls.resignAccountId.removeAttribute('aria-invalid');
});
myControls.cancelResignBtn.addEventListener('click', () => closeResignAccount());
myControls.resignDialog.addEventListener('cancel', event => { event.preventDefault(); closeResignAccount(); });
myControls.resignExportBtn.addEventListener('click', () => finishResign('export'));
myControls.resignMoveBtn.addEventListener('click', () => finishResign('move'));
myControls.cancelResignResultBtn.addEventListener('click', () => discardResignResult());
myControls.readyResignDialog.addEventListener('cancel', event => { event.preventDefault(); void discardResignResult(); });

// Function = Export Edited ZIP
myControls.exportDecryptedBtn.addEventListener('click', () => runMyOperation(async function exportEditedZip() {
  const destination = await exportDecryptedWorkspace();
  if (destination) myStatus(uiText`Decrypted ZIP exported to ${destination}`);
}));

myControls.addFilesBtn.addEventListener('click', () => runMyOperation(async () => {
  if (!decryptedWorkspace) return;
  const result = await window.saveEditor.add(decryptedWorkspace);
  if (result) {
    workspaceDetails = result;
    workspaceModified = true;
    renderWorkspace();
    myStatus(uiText('Files added to the decrypted workspace.'));
  }
}));

myControls.encryptSaveBtn.addEventListener('click', () => runMyOperation(encryptWorkspace));

// Function = Storage Encryption
async function encryptExternalToStorage(accountOptions) {
  const job = { temporaryId: decryptedTemporaryId, platform: workspacePlatform(), ...saveJobOptions(), ...accountOptions };
  const cancellation = myCancellationSequence;
  const { root } = await window.saveTransfer.storageState();
  if (!root || cancellation !== myCancellationSequence || accountClosing) return null;
  myStatus(uiText('Encrypting to Save storage…'));
  let result;
  try {
    result = await window.saveEditor.encryptExternal({ ...job, localRoot: root, replace: accountOptions.replace === true });
  } catch (error) {
    // Save storage already has a save with this name. Ask once to replace it (the old file goes to the backup folder).
    if (accountOptions.replace || !SAVE_EXISTS.test(error?.message || '')) throw error;
    const choice = await chooseReplace(uiText('Save storage already has a save with this name.'),
      uiText('Save already in Save storage'),
      uiText('Replace it with your edited save? The previous file is kept in the backup folder.'),
      [{ value: 'replace', primary: true, label: uiText('Replace it (keep a backup)') }]);
    if (choice === undefined) throw error;
    if (choice !== 'replace' || cancellation !== myCancellationSequence || accountClosing) {
      myStatus(uiText('Nothing was encrypted. The save in Save storage was kept.'));
      return null;
    }
    return encryptExternalToStorage({ ...accountOptions, replace: true });
  }
  if (!result || cancellation !== myCancellationSequence || accountClosing) return null;
  if (result.needsLocalFolder) throw new Error(uiText('Save storage changed or is unavailable. Choose Save storage again and retry.'));
  workspaceModified = false;
  try { await refreshMySaves(); }
  catch (error) { myLog(`Could not refresh Save storage: ${error.message}`); }
  myStatus(uiText`Saved ${result.saveCount} encrypted save(s) to ${root}.`);
  for (const destination of result.paths) myLog(`Encrypted copy: ${destination}`);
  return result;
}

// Function = Publish Local Folder
async function publishLocalFolderSave(operation, accountOptions) {
  const cancellation = myCancellationSequence;
  const result = await window.saveEditor.publishLocalFolder({ ...localSaveOptions(), operation,
    ...(operation === 'encrypt' ? { workspace: decryptedWorkspace } : {}),
    platform: operation === 'encrypt' ? workspacePlatform() : savePlatform(selectedLocalSave.entry),
    ...saveJobOptions(), ...accountOptions });
  if (!result || cancellation !== myCancellationSequence || accountClosing) return null;
  if (operation === 'encrypt') workspaceModified = false;
  await refreshMySaves();
  myStatus(uiText`Saved ${result.saveCount} encrypted save(s) to the account folder. LocalFolder originals were kept.`);
  for (const destination of result.paths || []) myLog(`Encrypted copy: ${destination}`);
  return result;
}

async function encryptWorkspace() {
  if (!decryptedWorkspace || workspaceDetails?.batchError) return null;
  await savedAccounts?.waitForChanges();
  const saves = workspaceSaves();
  const batch = saves.length > 1;
  // GarlicSaves workers: PS5 saves are encrypted in batches. PS4 batches
  // still go through LocalFolder.
  if (batch && controls.useRemoteOracle.checked && !localFolderSave() && workspacePlatform() === 'ps4') {
    myStatus(uiText('Publish these PS4 saves from LocalFolder or encrypt them one at a time.'));
    return null;
  }
  const targetTitleId = selectedTargetTitleId(workspaceDetails?.titleId || selectedLocalSave?.entry.title, saves);
  const replacementKeystone = regionKeystone?.data;
  const useCurrentAccount = Boolean(savedAccounts?.isUsingCurrent());
  const accountId = savedAccounts?.getTargetId(myControls.encryptAccountId.value.trim()) || myControls.encryptAccountId.value.trim();
  if (!(batch && useCurrentAccount) && !/^[0-9a-f]{16}$/i.test(accountId)) {
    myStatus(uiText('Enter a 16-digit hexadecimal account ID before encrypting.'));
    return null;
  }
  if (encryptToSaveStorage) return encryptExternalToStorage({ accountId, useCurrentAccount, targetTitleId, ...(replacementKeystone ? { replacementKeystone } : {}) });
  if (localFolderSave()) return publishLocalFolderSave('encrypt', { accountId, useCurrentAccount, targetTitleId,
    ...(replacementKeystone ? { replacementKeystone } : {}) });
  myStatus(batch && controls.useRemoteOracle.checked ? uiText`Encrypting ${saves.length} saves, in batches…`
    : batch ? uiText`Encrypting ${saves.length} saves…` : uiText('Encrypting your edited save…'));
  let result;
  const declaredAccount = selectedLocalSave?.entry.accountId || (selectedLocalSave?.entry.localSource === 'pc' ? selectedLocalSave.entry.owner : '');
  const sameOwner = !/^[0-9a-f]{16}$/i.test(declaredAccount) || useCurrentAccount
    || declaredAccount.toLowerCase() === accountId.toLowerCase();
  const replaceOriginal = Boolean(selectedLocalSave && sameOwner && !targetTitleId && !replacementKeystone && !batch);
  if (replaceOriginal) {
    if (!await confirmSaveAction(`Replace ${selectedLocalSave.file.file} with your edited save? A backup will be created first.`)) return null;
    const pc = selectedLocalSave.entry.localSource === 'pc';
    const selection = localSaveOptions();
    let backup = pc ? null : await window.saveEditor.backupLocal(selection);
    result = await window.saveEditor.encryptLocal({
      workspace: decryptedWorkspace, accountId, platform: workspacePlatform(),
      ...saveJobOptions(),
      useCurrentAccount,
    });
    if (!result) return null;
    try {
      const replacement = await window.saveTransfer.importLocalSave({
        ...selection,
        source: result.output,
      });
      if (pc) backup = replacement?.backup;
      await refreshMySaves();
      if (backup) myLog(`Backup: ${backup}`);
    } finally { await releaseSaveTemporary(result.temporaryId); }
  } else {
    const output = await window.saveEditor.chooseOutput(
      archiveFileName(workspaceDetails.gameName, targetTitleId || workspaceDetails.titleId, 'encrypt'));
    if (!output) return null;
    result = await window.saveEditor.run({
      operation: 'encrypt', workspace: decryptedWorkspace, accountId, output, platform: workspacePlatform(),
      ...saveJobOptions(),
      useCurrentAccount,
      ...(targetTitleId ? { targetTitleId } : {}),
      ...(replacementKeystone ? { replacementKeystone } : {}),
    });
  }
  if (result) {
    workspaceModified = false;
    myControls.encryptPanel.hidden = true;
    myStatus(replaceOriginal
      ? uiText`${selectedLocalSave.file.file} was replaced with your edited save. A backup is available.`
      : batch ? uiText`${saves.length} encrypted saves exported to ${result.output}. Extract the ZIP and add its saves to Local files to upload.`
      : targetTitleId ? uiText`Encrypted save for ${targetTitleId} exported to ${result.output}. Add it under ${targetTitleId} to upload.`
      : uiText`Encrypted save exported to ${result.output}`);
    myLog(replaceOriginal ? `Encrypted save updated: ${selectedLocalSave.file.file}` : `Encrypted copy: ${result.output}`);
  }
  return result;
}

myControls.confirmEncryptBtn.addEventListener('click', () => runMyOperation(encryptWorkspace));

myControls.closeWorkspaceBtn.addEventListener('click', () => runMyOperation(() => closeMyWorkspace()));
myControls.editorMode.addEventListener('change', () => {
  if (!selectedFileBytes) return;
  const mode = myControls.editorMode.value;
  const previousMode = mode === 'hex' ? 'text' : 'hex';
  if (pagedEditor) {
    myControls.editorMode.value = previousMode;
    const offset = editorScroller.offset();
    return runMyOperation(async () => {
      stageEditorPage(previousMode);
      if (mode === 'text') {
        myStatus(uiText('Checking text conversion…'));
        try { await pagedEditor.validateText(); }
        catch (error) {
          myStatus(error.message === 'Cant be converted to text mode' ? uiText('Cant be converted to text mode') : error.message);
          return;
        }
      }
      await showEditorPage(offset, mode);
      editorScroller.sync();
      editorScroller.reveal(offset);
      myControls.editorStatus.textContent = '';
    });
  }
  try {
    const bytes = editorDirty ? editorBytes(previousMode) : selectedFileBytes;
    const draft = mode === 'hex' ? bytesToHex(bytes) : losslessEditorText(bytes);
    renderEditor(draft, mode, editorDirty);
    myControls.editorStatus.textContent = '';
  } catch (error) {
    myControls.editorMode.value = previousMode;
    myStatus(mode === 'text' ? uiText('Cant be converted to text mode') : error.message);
  }
});
myControls.editorFindNext.addEventListener('click', findInEditor);
myControls.editorSearch.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') findInEditor();
});
myControls.editorSearch.addEventListener('input', () => { editorSearchState = null; });
myControls.editorGoOffset.addEventListener('click', goToEditorOffset);
myControls.editorOffset.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') goToEditorOffset();
});
myControls.editorRevert.addEventListener('click', () => runMyOperation(async () => {
  if (selectedWorkspaceFile) await openWorkspaceFile(selectedWorkspaceFile);
}));
myControls.fileEditor.addEventListener('keydown', event => {
  if (pagedEditor && !event.defaultPrevented && !event.altKey && !event.shiftKey
      && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    myStatus(uiText('Selected the loaded section. Use Export file for the entire file.'));
  }
});
myControls.fileEditor.addEventListener('input', () => {
  resetEditorDraft();
  editorDirty = true;
  editorPageChanged = Boolean(pagedEditor);
  if (pagedEditor) editorScroller.pause();
  myControls.saveFileBtn.textContent = uiText('Save changes *');
  queueEditorByteCount();
});
async function saveCurrentEditorFile(keepOpen = true) {
  if (!selectedWorkspaceFile || selectedWorkspaceFile.readOnly || selectedFileBytes === null) return false;
  if (!editorDirty) return true;
  const root = decryptedWorkspace, path = selectedWorkspaceFile.path;
  const offset = pagedEditor && keepOpen ? editorScroller.offset() : 0;
  if (pagedEditor) {
    stageEditorPage();
    if (pagedEditor.dirty) {
      workspaceDetails = await window.saveEditor.writePages({ root, path, version: pagedEditor.version, edits: pagedEditor.edits() });
    }
  } else {
    const bytes = editorBytes();
    workspaceDetails = await window.saveEditor.write({ root, path, data: window.EditorBytes.toBase64(bytes) });
    selectedFileBytes = bytes;
  }
  selectedWorkspaceFile = workspaceDetails.files.find(file => file.path === path) || selectedWorkspaceFile;
  workspaceModified = true;
  resetEditorDraft();
  editorDirty = false;
  if (keepOpen && (pagedEditor || selectedFileBytes.length > PAGED_EDITOR_THRESHOLD)) {
    try {
      await readEditorFile(root, path, selectedWorkspaceFile, offset, myControls.editorMode.value);
    } catch (error) {
      hideEditorWindow();
      renderWorkspace();
      throw Object.assign(new Error(`Saved ${path}, but could not reopen it: ${error.message}`), {
        uiMessage: uiText`Saved ${path}, but could not reopen it: ${error.message}`,
      });
    }
  }
  if (keepOpen) updateEditorByteCount();
  myControls.saveFileBtn.textContent = uiText('Save changes');
  renderWorkspace();
  return true;
}

myControls.saveFileBtn.addEventListener('click', () => runMyOperation(async () => {
  if (!editorDirty) { myStatus(uiText('No changes to save.')); return; }
  if (await saveCurrentEditorFile()) myStatus(uiText`${selectedWorkspaceFile.path} updated in the decrypted workspace.`);
}));
myControls.saveEncryptFileBtn.addEventListener('click', () => runMyOperation(async () => {
  if (workspaceDetails?.batchError) return;
  if (await saveCurrentEditorFile(false)) {
    hideEditorWindow();
    await encryptWorkspace();
  }
}));
myControls.downloadFileBtn.addEventListener('click', () => runMyOperation(async () => {
  if (!selectedWorkspaceFile) return;
  await exportWorkspaceFile(selectedWorkspaceFile);
}));
myControls.replaceFileBtn?.addEventListener('click', () => runMyOperation(async () => {
  if (selectedWorkspaceFile) await replaceWorkspaceFile(selectedWorkspaceFile);
}));
myControls.deleteFileBtn.addEventListener('click', () => runMyOperation(async () => {
  if (selectedWorkspaceFile) await deleteWorkspaceFile(selectedWorkspaceFile);
}));

for (const tab of document.querySelectorAll('.nav-item')) {
  tab.addEventListener('click', () => {
    myControls.mySavesTab.hidden = tab.dataset.page !== 'library';
    if (tab.dataset.page === 'library') {
      void refreshLibraryPage();
    }
  });
}

// Function = Refresh Replacement
async function refreshReplacedSave() {
  const root = loadedLocalPath, revision = myStatusRevision, operation = myOperationSequence;
  const refresh = refreshMySaves(), request = cmpInventoryRequest;
  const current = () => request === cmpInventoryRequest && root === loadedLocalPath
    && revision === myStatusRevision && operation === myOperationSequence && !saveControlsBlocked();
  try {
    if (await refresh && current()) myStatus(uiText('Save replaced in Save storage. A backup is available.'));
  } catch (error) {
    myLog(`Could not refresh Save storage: ${error.message}`);
    if (current()) myStatus(uiText`Could not refresh Save storage: ${error.message}`);
  }
}
document.addEventListener('local-save-replaced', () => { void refreshReplacedSave(); });

// Function = Refresh Published Saves
async function refreshPublishedSaves() {
  if (mySaveOperation || accountClosing) return false;
  const root = profileRoot || options().profileRoot, operation = myOperationSequence, revision = myStatusRevision;
  const refresh = loadSaveStorage({ background: true }), request = storageRequest;
  try { return await refresh; }
  catch (error) {
    myLog(`Could not refresh Save storage: ${error.message}`);
    if (request === storageRequest && root === (profileRoot || options().profileRoot) && operation === myOperationSequence
        && revision === myStatusRevision && currentPage === 'library' && !mySaveOperation && !accountClosing) {
      myStatus(uiText`Could not refresh Save storage: ${error.message}`);
    }
    return false;
  }
}
document.addEventListener('save-storage-updated', () => { void refreshPublishedSaves(); });

function saveOperationStatus(message) {
  let match = /^(Preparing) (decrypt|encrypt|resign)…$/.exec(message);
  if (match) return uiText`Preparing ${uiText(match[2])}…`;
  match = /^Uploading (encrypted save|save files)…$/.exec(message);
  if (match) return uiText`Uploading ${uiText(match[1])}…`;
  match = /^Uploading the save: (\d+) of (\d+) MB$/.exec(message);
  if (match) return uiText`Uploading the save: ${match[1]} of ${match[2]} MB`;
  match = /^(decrypt|encrypt|resign): (.+)$/.exec(message);
  if (match) return uiText`${uiText(match[1])}: ${uiText(match[2])}`;
  match = /^Encrypting Save (\d+) of (\d+): ([\s\S]+)$/.exec(message);
  if (match) return uiText`Encrypting save ${match[1]} of ${match[2]}: ${match[3]}`;
  match = /^Save (\d+) of (\d+): (.*?) — ([\s\S]+)$/.exec(message);
  if (match) return uiText`Save ${match[1]} of ${match[2]}: ${match[3]} — ${saveOperationStatus(match[4])}`;
  match = /^Collecting (\d+) encrypted saves…$/.exec(message);
  if (match) return uiText`Collecting ${match[1]} encrypted saves…`;
  match = /^(\d+) encrypted saves are ready\.$/.exec(message);
  if (match) return uiText`${match[1]} encrypted saves are ready.`;
  return uiText(message);
}

window.saveEditor.onEvent((event) => {
  if (event.type === 'status') myStatus(saveOperationStatus(event.message));
  if (event.type === 'log') myLog(event.message);
  if (event.type === 'error') myStatus(event.message);
});

// Refresh alternate layout.
document.addEventListener('cmp-layout-changed', renderMySaves);
