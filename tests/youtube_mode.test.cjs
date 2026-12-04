const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { create } = require('../electron/youtube_mode.js');

const root = path.resolve(__dirname, '..');
const pause = () => new Promise(resolve => setTimeout(resolve, 5));

// Function = Privacy Fixture
async function fixture(t, { enabled = false, save = async value => value } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><input id="youtubeMode" type="checkbox"><p id="youtubeModeStatus" role="status"></p><button id="privacyRetryBtn" hidden>Retry</button></body></html>', {
    url: `file:///demo/index.html?youtubeMode=${enabled ? 1 : 0}`,
  });
  const privacy = create(dom.window.document, { bridge: { setYouTubeMode: save } });
  t.after(() => { privacy.destroy(); dom.window.close(); });
  await pause();
  return { window: dom.window, document: dom.window.document, privacy };
}

// Function = Example Option
function option(document, select, { value = '0102030405060708', text = 'Demo Player', label } = {}) {
  const item = document.createElement('option');
  if (value !== null) item.value = value;
  item.textContent = text;
  if (label !== undefined) item.label = label;
  item.dataset.name = 'Actual demo name';
  item.title = '0102030405060708';
  select.appendChild(item);
  return item;
}

test('the startup flag applies before personal content is added', async t => {
  const f = await fixture(t, { enabled: true });
  assert.equal(f.privacy.enabled, true);
  assert.equal(f.document.documentElement.classList.contains('youtube-mode'), true);
  assert.equal(f.document.getElementById('youtubeMode').checked, true);
  const input = f.document.createElement('input'); input.id = 'oracleHost'; input.value = '192.0.2.10';
  f.document.body.appendChild(input);
  assert.equal(input.value, '192.0.2.10');
});

test('the idle watcher does no tree scans while Privacy mode is off', async t => {
  const f = await fixture(t);
  let scans = 0;
  const documentQuery = f.document.querySelectorAll.bind(f.document);
  const elementQuery = f.window.Element.prototype.querySelectorAll;
  t.mock.method(f.document, 'querySelectorAll', (...args) => { scans++; return documentQuery(...args); });
  t.mock.method(f.window.Element.prototype, 'querySelectorAll', function (...args) { scans++; return elementQuery.apply(this, args); });
  const rows = f.document.createDocumentFragment();
  for (let index = 0; index < 1000; index++) {
    const row = f.document.createElement('button'); row.className = 'cmp-file-open'; row.textContent = `sdimg_Demo_${index}`;
    rows.appendChild(row);
  }
  f.document.body.appendChild(rows);
  await pause();
  assert.equal(scans, 0);
  f.privacy.setEnabled(true);
  f.privacy.setEnabled(false);
  scans = 0;
  f.document.body.lastChild.textContent = 'sdimg_Updated';
  f.document.body.lastChild.title = 'Demo personal tooltip';
  await pause();
  assert.equal(scans, 0);
  assert.equal(f.document.body.lastChild.title, 'Demo personal tooltip');
});

test('enabling privacy synchronously masks content added while its watcher was off', async t => {
  const f = await fixture(t);
  const select = f.document.createElement('select'); select.id = 'targetAccountSelect'; f.document.body.appendChild(select);
  const item = option(f.document, select);
  const path = f.document.createElement('strong'); path.id = 'editorFileName'; path.textContent = 'C:\\Demo\\private-folder\\save.dat';
  f.document.body.appendChild(path);
  await pause();
  assert.equal(item.label, 'Demo Player');
  assert.equal(item.title, '0102030405060708');
  assert.equal(path.hasAttribute('data-youtube-path'), false);
  f.privacy.setEnabled(true);
  assert.equal(f.document.documentElement.classList.contains('youtube-mode'), true);
  assert.equal(item.label, 'Account 1');
  assert.equal(item.title, 'Hidden in Privacy mode');
  assert.equal(path.hasAttribute('data-youtube-path'), true);
  const next = option(f.document, select, { value: '1020304050607080', text: 'Another demo account' });
  await pause();
  assert.equal(next.label, 'Account 2');
  assert.equal(next.title, 'Hidden in Privacy mode');
});

test('one successful privacy activation scans the document once and deactivation does not rescan', async t => {
  let finish;
  const f = await fixture(t, { save: value => new Promise(resolve => { finish = () => resolve(value); }) });
  const selectors = [], changes = [];
  const query = f.document.querySelectorAll.bind(f.document);
  t.mock.method(f.document, 'querySelectorAll', selector => { selectors.push(selector); return query(selector); });
  f.document.addEventListener('youtube-mode-changed', event => changes.push(event.detail.enabled));
  const saved = f.privacy.setPreference(true);
  assert.equal(selectors.length, 3);
  assert.deepEqual(changes, [true]);
  finish();
  assert.equal(await saved, true);
  await pause();
  assert.equal(selectors.length, 3);
  assert.deepEqual(changes, [true]);
  f.privacy.setEnabled(false);
  assert.equal(selectors.length, 3);
  assert.deepEqual(changes, [true, false]);
});

test('native select labels hide names without changing text, values or metadata', async t => {
  const f = await fixture(t, { enabled: true });
  for (const id of ['consoleSelect', 'cmpUserSelect', 'localUserSelect', 'userSelect', 'targetAccountSelect', 'resignAccountSelect', 'uploadSaveSelect']) {
    const select = f.document.createElement('select'); select.id = id; f.document.body.appendChild(select);
    const selected = option(f.document, select);
    select.value = selected.value;
    const other = option(f.document, select, { value: '__other__', text: 'Other…' });
    await pause();
    assert.match(selected.label, /^(?:Console|User|Account|Save) 1$/);
    assert.equal(selected.textContent, 'Demo Player');
    assert.equal(selected.value, '0102030405060708');
    assert.equal(selected.dataset.name, 'Actual demo name');
    assert.equal(select.value, '0102030405060708');
    assert.equal(other.label, 'Other…');
    assert.equal(selected.title, 'Hidden in Privacy mode');
  }
});

test('save choices keep their useful names while account details remain private', async t => {
  const f = await fixture(t, { enabled: true });
  const select = f.document.createElement('select'); select.id = 'uploadSaveSelect'; f.document.body.appendChild(select);
  const item = option(f.document, select, { value: '0102030405060708/PPSA12345', text: 'Demo Game — Demo Player — entry 0102030405060708/PPSA12345' });
  item.dataset.privacyLabel = 'Demo Game (PPSA12345)';
  await pause();
  assert.equal(item.label, 'Demo Game (PPSA12345)');
  assert.equal(item.value, '0102030405060708/PPSA12345');
  assert.match(item.textContent, /Demo Player/);
  item.dataset.privacyLabel = 'External: sdimg_SaveSlot';
  await pause();
  assert.equal(item.label, 'External: sdimg_SaveSlot');
  f.privacy.setEnabled(false);
  assert.equal(item.hasAttribute('label'), false);
  assert.match(item.label, /Demo Player/);
});

test('turning privacy off restores explicit labels, implicit values and empty titles', async t => {
  const f = await fixture(t, { enabled: true });
  const select = f.document.createElement('select'); select.id = 'targetAccountSelect'; f.document.body.appendChild(select);
  const explicit = option(f.document, select, { label: 'Display nickname' });
  const implicit = option(f.document, select, { value: null, text: 'Implicit demo value' });
  const empty = f.document.createElement('span'); empty.title = ''; f.document.body.appendChild(empty);
  await pause();
  assert.equal(implicit.value, 'Implicit demo value');
  f.privacy.setEnabled(false);
  assert.equal(explicit.getAttribute('label'), 'Display nickname');
  assert.equal(implicit.hasAttribute('label'), false);
  assert.equal(implicit.value, 'Implicit demo value');
  assert.equal(explicit.title, '0102030405060708');
  assert.equal(empty.title, '');
});

test('new option labels and tooltips remain private and restore their latest values', async t => {
  const f = await fixture(t, { enabled: true });
  const select = f.document.createElement('select'); select.id = 'resignAccountSelect'; f.document.body.appendChild(select);
  const item = option(f.document, select);
  await pause();
  item.textContent = 'Renamed demo account'; item.label = 'New display label'; item.title = 'Updated demo tooltip';
  await pause();
  assert.equal(item.label, 'Account 1');
  assert.equal(item.textContent, 'Renamed demo account');
  assert.equal(item.title, 'Hidden in Privacy mode');
  f.privacy.setEnabled(false);
  assert.equal(item.label, 'New display label');
  assert.equal(item.title, 'Updated demo tooltip');
});

test('fixed privacy and pairing tips remain readable while personal tooltips stay hidden', async t => {
  const f = await fixture(t, { enabled: true });
  f.document.body.insertAdjacentHTML('beforeend', `
    <label id="privacyToggleLabel" title="Hides personal details. System file dialogs are not hidden.">Privacy</label>
    <table><tbody id="consoleLocatorRows"><tr><td><button class="console-pair-button" title="This PS5 has been paired and saved.">Paired</button></td></tr></tbody></table>
    <button id="personalTip" title="Demo Player at 192.0.2.10">Demo</button>
    <button id="otherPairButton" class="console-pair-button" title="Demo Player at 192.0.2.11">Demo</button>`);
  await pause();
  const privacy = f.document.getElementById('privacyToggleLabel');
  const pair = f.document.querySelector('#consoleLocatorRows .console-pair-button');
  assert.equal(privacy.title, 'Hides personal details. System file dialogs are not hidden.');
  assert.equal(pair.title, 'This PS5 has been paired and saved.');
  assert.equal(f.document.getElementById('personalTip').title, 'Hidden in Privacy mode');
  assert.equal(f.document.getElementById('otherPairButton').title, 'Hidden in Privacy mode');
  pair.title = 'PlayStation has updated OFW and needs to be paired again.';
  await pause();
  assert.equal(pair.title, 'PlayStation has updated OFW and needs to be paired again.');
  f.privacy.setEnabled(false);
  assert.equal(f.document.getElementById('personalTip').title, 'Demo Player at 192.0.2.10');
  assert.equal(f.document.getElementById('otherPairButton').title, 'Demo Player at 192.0.2.11');
});

for (const settleRemoval of [false, true]) test(`detached controls restore before reuse with privacy off (${settleRemoval ? 'settled' : 'queued'} removal)`, async t => {
  const f = await fixture(t, { enabled: true });
  const select = f.document.createElement('select'); select.id = 'targetAccountSelect'; f.document.body.appendChild(select);
  const item = option(f.document, select, { label: 'Demo nickname' });
  await pause();
  assert.equal(item.label, 'Account 1');
  select.remove();
  if (settleRemoval) await pause();
  f.privacy.setEnabled(false);
  f.document.body.appendChild(select);
  assert.equal(item.label, 'Demo nickname');
  assert.equal(item.title, '0102030405060708');
  assert.equal(item.textContent, 'Demo Player');
  assert.equal(item.value, '0102030405060708');
  await pause();
  assert.equal(item.label, 'Demo nickname');
  f.privacy.setEnabled(true);
  assert.equal(item.label, 'Account 1');
  assert.equal(item.title, 'Hidden in Privacy mode');
});

test('console option clones retain their real label when rediscovered and privacy is turned off', async t => {
  const f = await fixture(t, { enabled: true });
  const select = f.document.createElement('select'); select.id = 'consoleSelect'; f.document.body.appendChild(select);
  const original = option(f.document, select, { value: '192.0.2.10', text: 'Demo console — 192.0.2.10', label: 'Saved demo console' });
  await pause();
  const clone = f.privacy.cloneOption(original);
  assert.equal(clone.label, 'Saved demo console');
  assert.equal(clone.title, '0102030405060708');
  select.replaceChildren(clone);
  await pause();
  assert.equal(clone.label, 'Console 1');
  f.privacy.setEnabled(false);
  assert.equal(clone.label, 'Saved demo console');
  assert.equal(clone.textContent, 'Demo console — 192.0.2.10');
});

test('masked manual input remains editable without changing its type or caret', async t => {
  const f = await fixture(t);
  const input = f.document.createElement('input'); input.id = 'resignAccountId'; input.value = '0102030405060708';
  f.document.body.appendChild(input); input.focus(); input.setSelectionRange(3, 7);
  f.privacy.setEnabled(true);
  assert.equal(input.type, 'text');
  assert.equal(input.value, '0102030405060708');
  assert.equal(f.document.activeElement, input);
  assert.equal(input.selectionStart, 3); assert.equal(input.selectionEnd, 7);
});

test('privacy turns on immediately and turns off only after persistence succeeds', async t => {
  let finish;
  const values = [], f = await fixture(t, { save: value => { values.push(value); return new Promise(resolve => { finish = resolve; }); } });
  const on = f.privacy.setPreference(true);
  assert.equal(f.privacy.enabled, true);
  assert.equal(f.document.getElementById('youtubeMode').disabled, true);
  finish(true); assert.equal(await on, true);
  const off = f.privacy.setPreference(false);
  assert.equal(f.privacy.enabled, true);
  assert.equal(f.document.getElementById('youtubeMode').checked, true);
  finish({ youtubeMode: false }); assert.equal(await off, true);
  assert.equal(f.privacy.enabled, false);
  assert.deepEqual(values, [true, false]);
});

test('persistence failures never reveal details or a private configuration path', async t => {
  const f = await fixture(t, { save: async () => { throw new Error('Could not write C:\\Demo\\private-folder\\config.ini'); } });
  assert.equal(await f.privacy.setPreference(true), false);
  assert.equal(f.privacy.enabled, true);
  assert.equal(await f.privacy.setPreference(false), false);
  assert.equal(f.privacy.enabled, true);
  assert.equal(f.document.getElementById('youtubeMode').checked, true);
  assert.equal(f.document.getElementById('youtubeModeStatus').textContent.includes('private-folder'), false);
  assert.equal(f.document.getElementById('youtubeModeStatus').dataset.state, 'error');
  const select = f.document.createElement('select'); select.id = 'targetAccountSelect'; f.document.body.appendChild(select);
  const item = option(f.document, select);
  await pause();
  assert.equal(item.label, 'Account 1');
  assert.equal(item.title, 'Hidden in Privacy mode');
});

for (const requested of [true, false]) test(`Retry resends the failed Privacy ${requested ? 'on' : 'off'} choice without revealing data early`, async t => {
  const writes = [];
  const f = await fixture(t, {
    enabled: !requested,
    save: value => new Promise((resolve, reject) => writes.push({ value, resolve, reject })),
  });
  const checkbox = f.document.getElementById('youtubeMode'), retry = f.document.getElementById('privacyRetryBtn');
  const transitions = [];
  f.document.addEventListener('youtube-mode-changed', event => transitions.push(event.detail.enabled));
  assert.equal(retry.hidden, true);
  checkbox.click();
  assert.equal(f.privacy.enabled, true);
  writes[0].reject(new Error('Storage unavailable')); await pause();
  assert.equal(retry.hidden, false);
  assert.equal(checkbox.checked, true);
  retry.focus(); retry.click(); retry.click();
  assert.equal(retry.hidden, true);
  assert.equal(checkbox.disabled, true);
  assert.equal(f.privacy.enabled, true);
  writes[1].reject(new Error('Storage still unavailable')); await pause();
  assert.equal(retry.hidden, false);
  assert.equal(f.document.activeElement, retry);
  retry.click(); writes[2].resolve(requested); await pause();
  assert.deepEqual(writes.map(entry => entry.value), [requested, requested, requested]);
  assert.deepEqual(transitions, [requested]);
  assert.equal(retry.hidden, true);
  assert.equal(f.document.activeElement, checkbox);
  assert.equal(checkbox.checked, requested);
});

test('a new checkbox choice supersedes the previous Privacy retry', async t => {
  const values = [], f = await fixture(t, { save: async value => {
    values.push(value);
    if (values.length < 3) throw new Error('Storage unavailable');
    return value;
  } });
  const checkbox = f.document.getElementById('youtubeMode'), retry = f.document.getElementById('privacyRetryBtn');
  checkbox.click(); await pause();
  assert.equal(retry.hidden, false);
  checkbox.click(); await pause();
  assert.equal(f.privacy.enabled, true);
  assert.equal(retry.hidden, false);
  retry.click(); await pause();
  retry.click(); await pause();
  assert.deepEqual(values, [true, false, false]);
  assert.equal(f.privacy.enabled, false);
  assert.equal(retry.hidden, true);
});

test('a missing persistence bridge keeps requested privacy enabled', async t => {
  const f = await fixture(t, { save: null });
  assert.equal(await f.privacy.setPreference(true), false);
  assert.equal(f.privacy.enabled, true);
});

test('a pending Privacy save cannot update the footer after its controller closes', async t => {
  let reject;
  const f = await fixture(t, { save: () => new Promise((_resolve, fail) => { reject = fail; }) });
  const status = f.document.getElementById('youtubeModeStatus');
  const pending = f.privacy.setPreference(true);
  f.privacy.destroy();
  const before = status.textContent;
  reject(new Error('Storage closed'));
  assert.equal(await pending, false);
  assert.equal(status.textContent, before);
  assert.equal(status.dataset.state, 'saving');
});

test('incremental progress and row updates do not rebuild the page or replace log nodes', async t => {
  const f = await fixture(t, { enabled: true });
  const log = f.document.createElement('pre'); log.id = 'log';
  const line = f.document.createTextNode('Demo account 0102030405060708: 1 byte'); log.appendChild(line); f.document.body.appendChild(log);
  const row = f.document.createElement('button'); f.document.body.appendChild(row);
  await pause();
  let scans = 0;
  const select = f.document.querySelectorAll.bind(f.document);
  t.mock.method(f.document, 'querySelectorAll', (...args) => { scans++; return select(...args); });
  for (let count = 2; count < 100; count++) { line.data = `Demo account 0102030405060708: ${count} bytes`; row.setAttribute('aria-selected', String(count % 2)); }
  await pause();
  assert.equal(scans, 0);
  assert.equal(log.firstChild, line);
  assert.match(log.textContent, /99 bytes/);
  assert.equal(f.privacy.copyText(log.textContent), 'Activity log hidden in Privacy mode.');
  f.privacy.setEnabled(false);
  assert.equal(f.privacy.copyText(log.textContent), log.textContent);
});

test('personal fields, dialogs, paths and raw activity stay blurred across layout changes', async t => {
  const f = await fixture(t, { enabled: true });
  const style = f.document.createElement('style'); style.textContent = fs.readFileSync(path.join(root, 'electron/youtube_mode.css'), 'utf8');
  f.document.head.appendChild(style);
  f.document.body.insertAdjacentHTML('beforeend', `
    <input id="oracleHost" value="192.0.2.10"><input id="resignAccountId" value="0102030405060708">
    <span id="workspaceAccountId">Demo Player</span><p id="saveStoragePath">C:\\Demo\\Saves</p>
    <pre id="log">Demo raw transfer metadata</pre><pre id="mySavesLog">Demo save metadata</pre>
    <p id="importWarning">Replace Demo Player's file?</p><p id="consoleLocatorStatus" role="status">Demo connection 192.0.2.10</p>
    <p id="workspaceBatchWarning">Could not inspect C:\\Demo\\file</p>
    <div class="cmp-file-placeholder"><span class="cmp-tree-label">C:\\Demo\\external-save</span></div>
    <table><tbody id="workspaceFiles"><tr><td>Demo save filename</td><td>123 B</td></tr></tbody></table>
    <button class="cmp-file-open">sdimg_SaveSlot</button><span class="workspace-tree-label">sce_sys/param.sfo</span>
    <strong id="editorFileName">sdimg_SaveSlot/sce_sys/param.sfo</strong>
    <p id="localDownloadSessionStatus" role="status">Finish the download session to use local save actions.</p>
    <textarea id="fileEditor">Demo private file contents</textarea>
    <dialog><p id="resignResultSummary" data-youtube-private>Account 0102030405060708</p></dialog>`);
  const targets = ['#oracleHost', '#resignAccountId', '#workspaceAccountId', '#saveStoragePath', '#log', '#mySavesLog',
    '#importWarning', '#consoleLocatorStatus', '#workspaceBatchWarning', '.cmp-file-placeholder > .cmp-tree-label',
    '#fileEditor', '#resignResultSummary'];
  const visible = ['.cmp-file-open', '.workspace-tree-label', '#editorFileName', '#workspaceFiles td:first-child', '#localDownloadSessionStatus'];
  for (const layout of ['classic', 'cmp', 'ebt']) {
    f.document.body.dataset.layout = layout === 'classic' ? 'classic' : 'cmp';
    f.document.body.dataset.themeLayout = layout === 'ebt' ? 'ebt' : '';
    f.privacy.setEnabled(true);
    f.document.getElementById('resignAccountId').focus();
    for (const target of targets) assert.equal(f.window.getComputedStyle(f.document.querySelector(target)).filter, 'blur(7px)', `${layout}: ${target}`);
    for (const target of visible) assert.equal(f.window.getComputedStyle(f.document.querySelector(target)).filter, '', `${layout}: ${target}`);
    f.privacy.setEnabled(false);
    for (const target of targets) assert.equal(f.window.getComputedStyle(f.document.querySelector(target)).filter, '', `${layout}: ${target}`);
  }
  assert.equal(f.document.getElementById('oracleHost').value, '192.0.2.10');
  assert.equal(f.document.getElementById('fileEditor').value, 'Demo private file contents');
});

test('absolute file paths stay private when filenames and relative editor paths are visible', async t => {
  const f = await fixture(t, { enabled: true });
  const style = f.document.createElement('style'); style.textContent = fs.readFileSync(path.join(root, 'electron/youtube_mode.css'), 'utf8');
  f.document.head.appendChild(style);
  const heading = f.document.createElement('strong'); heading.id = 'editorFileName';
  heading.textContent = 'sdimg_SaveSlot/sce_sys/param.sfo'; f.document.body.appendChild(heading);
  await pause();
  assert.equal(f.window.getComputedStyle(heading).filter, '');
  heading.textContent = 'C:\\Demo\\private-folder\\sdimg_SaveSlot';
  await pause();
  assert.equal(f.window.getComputedStyle(heading).filter, 'blur(7px)');
  assert.equal(heading.textContent, 'C:\\Demo\\private-folder\\sdimg_SaveSlot');
  heading.textContent = 'sdimg_SaveSlot/game.dat';
  await pause();
  assert.equal(f.window.getComputedStyle(heading).filter, '');
  const table = f.document.createElement('table');
  table.innerHTML = '<tbody id="workspaceFiles"><tr><td>C:\\Demo\\private-folder\\save.dat</td><td>12 B</td></tr></tbody>';
  f.document.body.appendChild(table);
  await pause();
  assert.equal(f.window.getComputedStyle(table.querySelector('td')).filter, 'blur(7px)');
});

// Function = Browser Privacy Fixture
async function browser(t, fallback = false) {
  const copies = [], errors = [], virtualConsole = new VirtualConsole();
  let appearanceReady = false;
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(root, 'electron/index.html')}?youtubeMode=1`, runScripts: 'dangerously', resources: 'usable', virtualConsole,
    beforeParse(window) {
      window.TextEncoder = TextEncoder; window.TextDecoder = TextDecoder;
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const loader = require('../electron/skins.cjs'), bundled = path.join(root, 'electron/skins');
      window.saveTransfer.getSkins = async () => loader.loadSkins(bundled, '/nonexistent');
      window.saveTransfer.getSkinMascot = async id => loader.getSkinMascot(bundled, '/nonexistent', id);
      window.saveTransfer.checkForUpdates = async () => ({ updateAvailable: false });
      window.saveTransfer.setYouTubeMode = async value => value;
      window.saveTransfer.appearanceReady = async () => { appearanceReady = true; };
      Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async value => {
        if (fallback) throw new Error('Clipboard unavailable');
        copies.push(value);
      } } });
      window.document.execCommand = () => { copies.push(window.document.activeElement.value); return true; };
    },
  });
  t.after(() => { dom.window.close(); assert.deepEqual(errors, []); });
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  for (let count = 0; count < 200 && (!dom.window.document.getElementById('appVersion').textContent || !appearanceReady); count++) await pause();
  assert.ok(dom.window.document.getElementById('appVersion').textContent);
  assert.equal(appearanceReady, true);
  return { window: dom.window, document: dom.window.document, copies };
}

test('Privacy has one footer control above connection status and saves immediately', async t => {
  const f = await browser(t), checkbox = f.document.getElementById('youtubeMode');
  const sidebar = f.document.getElementById('privacySidebar');
  assert.equal(f.document.querySelectorAll('#youtubeMode').length, 1);
  assert.equal(f.document.querySelectorAll('#youtubeModeStatus').length, 1);
  assert.equal(f.document.querySelectorAll('#privacyRetryBtn').length, 1);
  assert.equal(sidebar.querySelector('#privacyRetryBtn').hidden, true);
  assert.equal(sidebar.parentElement, f.document.querySelector('.sidebar-footer'));
  assert.equal(sidebar.nextElementSibling, f.document.getElementById('sidebarConsole'));
  assert.equal(f.document.getElementById('settingsPage').querySelector('#youtubeMode'), null);
  assert.equal(sidebar.classList.contains('card'), false);
  assert.equal(f.document.querySelector('.sidebar > .nav').contains(sidebar), false);
  const label = f.document.getElementById('privacyToggleLabel'), hint = f.document.getElementById('privacyModeHint');
  assert.equal(label.textContent.trim(), 'Privacy');
  assert.equal(label.title, hint.textContent);
  assert.match(label.title, /Hides personal details.*Save filenames stay visible.*System file dialogs are not hidden/);
  assert.equal(hint.hidden, true);
  assert.equal(f.window.getComputedStyle(f.document.getElementById('youtubeModeStatus')).position, 'absolute');
  const saved = [];
  f.window.saveTransfer.setYouTubeMode = async value => { saved.push(value); return value; };
  checkbox.checked = false;
  checkbox.dispatchEvent(new f.window.Event('change'));
  for (let count = 0; count < 200 && checkbox.disabled; count++) await pause();
  assert.deepEqual(saved, [false]);
  assert.equal(f.window.YouTubeMode.enabled, false);
  f.document.querySelector('.nav-item[data-page="settings"]').click();
  assert.equal(f.window.YouTubeMode.enabled, false);
  assert.equal(checkbox.isConnected, true);
  assert.equal(f.document.getElementById('youtubeModeStatus').dataset.state, 'saved');
});

test('footer Privacy reports a failed save without revealing a private configuration path', async t => {
  const f = await browser(t), checkbox = f.document.getElementById('youtubeMode');
  const status = f.document.getElementById('youtubeModeStatus');
  f.window.saveTransfer.setYouTubeMode = async () => { throw new Error('C:\\Demo\\private-folder\\config.ini is locked'); };
  checkbox.click();
  for (let count = 0; count < 200 && checkbox.disabled; count++) await pause();
  assert.equal(checkbox.checked, true);
  assert.equal(f.window.YouTubeMode.enabled, true);
  assert.equal(status.dataset.state, 'error');
  assert.equal(status.textContent, 'Privacy is still on. Retry to turn it off.');
  const retry = f.document.getElementById('privacyRetryBtn');
  assert.equal(retry.hidden, false);
  assert.equal(retry.getAttribute('aria-describedby'), status.id);
  assert.equal(f.window.getComputedStyle(status).position, 'static');
  assert.doesNotMatch(status.textContent, /private-folder|config\.ini/);
  assert.match(f.document.getElementById('privacyToggleLabel').title, /Hides personal details/);
});

for (const fallback of [false, true]) test(`privacy log copy uses neutral text through ${fallback ? 'fallback' : 'clipboard'} copying`, async t => {
  const f = await browser(t, fallback), log = f.document.getElementById('log');
  log.textContent = 'Demo account 0102030405060708 at C:\\Demo\\private-save';
  f.document.getElementById('logCopyBtn').click();
  for (let count = 0; count < 200 && !f.copies.length; count++) await pause();
  assert.deepEqual(f.copies, ['Activity log hidden in Privacy mode.']);
  assert.match(log.textContent, /0102030405060708/);
});

test('turning privacy on while clipboard access fails also protects fallback copying', async t => {
  const f = await browser(t, true), log = f.document.getElementById('log');
  log.textContent = 'Demo private account 0102030405060708';
  f.window.YouTubeMode.setEnabled(false);
  f.document.getElementById('logCopyBtn').click();
  f.window.YouTubeMode.setEnabled(true);
  for (let count = 0; count < 200 && !f.copies.length; count++) await pause();
  assert.deepEqual(f.copies, ['Activity log hidden in Privacy mode.']);
});
