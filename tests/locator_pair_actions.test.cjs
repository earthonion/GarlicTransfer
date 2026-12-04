const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pairingInfos, pairingPrefixPath } = require('../electron/pairing_store.cjs');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.join(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const consoles = [
  { host: '192.0.2.10', hostId: '001122334455', firmware: '13600000', name: 'First PS5', type: 'PS5' },
  { host: '192.0.2.20', hostId: 'AABBCCDDEEFF', firmware: '14220000', name: 'Second PS5', type: 'PS5' },
  { host: '192.0.2.30', hostId: '112233445566', firmware: '13020000', name: 'Helper PS5', type: 'PS5' },
];

// Function = Wait For Pairing
async function until(condition, message = 'The pairing UI did not settle') {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

// Function = Pairing Fixture
async function app(t, configure = () => {}) {
  const errors = [], calls = { pairs: [], forgotten: [], ready: false };
  const states = new Map(consoles.map((console, index) => [console.hostId, index === 0 ? 'unpaired' : index === 1 ? 'previous' : 'paired']));
  let discovered = plain(consoles);
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(root, 'electron/index.html')}`, runScripts: 'dangerously', resources: 'usable', virtualConsole,
    beforeParse(window) {
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const skins = require('../electron/skins.cjs'), bundled = path.join(root, 'electron/skins');
      Object.assign(window.saveTransfer, {
        getSkins: async () => skins.loadSkins(bundled, '/nonexistent'),
        getSkinMascot: async id => skins.getSkinMascot(bundled, '/nonexistent', id),
        appearanceReady: async () => { calls.ready = true; },
        version: async () => '0.4.22', checkForUpdates: async () => ({ updateAvailable: false }),
        discover: async () => plain(discovered),
        pairingInfos: async identities => identities.map(identity => ({ status: states.get(identity.hostId) || 'unpaired' })),
        pair: async value => { calls.pairs.push(plain(value)); },
        forgetPairing: async identity => { calls.forgotten.push(plain(identity)); states.set(identity.hostId, 'unpaired'); return { status: 'unpaired', removed: 1 }; },
      });
      configure({ window, calls, states, setConsoles: values => { discovered = plain(values); } });
    },
  });
  t.after(() => dom.window.close());
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const { window } = dom, { document } = window, el = id => document.getElementById(id);
  await until(() => calls.ready && el('appVersion').textContent);
  const f = { window, document, calls, states, errors, el,
    role: (role, index) => document.querySelector(`#consoleLocatorRows input[data-role="${role}"][data-host="${consoles[index].host}"]`),
    button: index => document.querySelector(`#consoleLocatorRows .console-pair-button[data-host="${consoles[index].host}"]`),
  };
  f.find = async () => {
    el('discoverBtn').click();
    await until(() => !el('discoverBtn').disabled && document.querySelectorAll('#consoleLocatorRows tr[data-host]').length);
    await until(() => !document.querySelector('#consoleLocatorRows [data-pairing="checking"]'));
  };
  f.forget = index => {
    f.button(index).dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    const item = document.querySelector('#consolePairingMenu [role="menuitem"]');
    assert.ok(item && !item.disabled, 'The row has no available Forget action');
    item.click();
  };
  await f.find();
  return f;
}

test('row buttons replace the separate pairing panel and pair the clicked console with unchanged worker options', async t => {
  const f = await app(t);
  assert.equal(f.el('pairBtn'), null);
  assert.equal(f.el('pairingState'), null);
  assert.ok(f.el('pairingCard').contains(f.el('rememberPairing')));
  assert.deepEqual([0, 1, 2].map(index => f.button(index).textContent), ['Pair', 'Re-Pair', 'Paired']);
  assert.match(f.button(0).title, /Pair your PS5 once/);
  assert.match(f.button(1).title, /updated OFW/);
  assert.match(f.button(2).title, /paired and saved/i);
  f.role('ofw', 0).click();
  f.role('jb', 2).click();
  f.button(2).click();
  assert.equal(f.calls.pairs.length, 0, 'Paired is a status, not an implicit re-pair');
  f.button(1).click();
  await until(() => f.calls.pairs.length === 1);
  const request = f.calls.pairs[0];
  assert.equal(request.clientHost, consoles[1].host);
  assert.equal(request.hostId, consoles[1].hostId);
  assert.equal(request.systemVersion, consoles[1].firmware);
  assert.equal(request.oracleHost, consoles[2].host);
  assert.equal(request.useRemoteOracle, true);
  assert.equal(request.preferIpv6, 'auto');
  assert.equal(f.el('consoleSelect').value, consoles[1].host);
  assert.equal(f.el('consolePage').hidden, false);
  assert.equal(f.el('pairingModal').open, true);
  assert.ok([0, 1, 2].every(index => f.button(index).disabled));
  f.states.set(consoles[1].hostId, 'paired');
  f.window.cmpFixture.emit({ type: 'paired', message: 'Pairing saved' });
  await until(() => f.button(1).textContent === 'Paired');
  assert.equal(f.el('pairingModal').open, false);
  assert.equal(f.button(1).disabled, false);
  assert.deepEqual(f.errors, []);
});

test('a rejected row pairing recovers its modal and controls', async t => {
  const f = await app(t, ({ window }) => { window.saveTransfer.pair = async () => { throw new Error('Synthetic pairing failure'); }; });
  f.button(0).click();
  await until(() => f.el('status').textContent.includes('Synthetic pairing failure'));
  assert.equal(f.el('pairingModal').open, false);
  assert.equal(f.button(0).disabled, false);
  assert.equal(f.el('discoverBtn').disabled, false);
  assert.deepEqual(f.errors, []);
});

test('a late rejected pairing cannot close the newer row pairing after cancellation', async t => {
  const pending = [];
  const f = await app(t, ({ window, calls }) => {
    window.saveTransfer.pair = value => { calls.pairs.push(plain(value)); return new Promise((resolve, reject) => pending.push({ resolve, reject })); };
  });
  f.button(0).click(); await until(() => pending.length === 1);
  f.el('pairingCancelBtn').click(); await until(() => !f.el('pairingModal').open);
  f.button(1).click(); await until(() => pending.length === 2);
  pending[0].reject(new Error('Old pairing failed')); await tick();
  assert.equal(f.el('pairingModal').open, true);
  assert.equal(f.button(1).disabled, true);
  assert.ok(!f.el('status').textContent.includes('Old pairing failed'));
  pending[1].resolve();
  f.window.cmpFixture.emit({ type: 'paired', message: 'New pairing saved' });
  await until(() => !f.el('pairingModal').open);
  assert.deepEqual(f.errors, []);
});

test('Forget locks other actions, clears all firmware aliases of only that console and resets it to Pair', async t => {
  let complete;
  const f = await app(t, ({ window, calls, setConsoles }) => {
    setConsoles([...consoles, { ...consoles[1], host: '192.0.2.21', firmware: '13600000' }]);
    window.saveTransfer.forgetPairing = identity => { calls.forgotten.push(plain(identity)); return new Promise(resolve => { complete = resolve; }); };
  });
  f.role('ofw', 0).click();
  f.forget(1); await until(() => typeof complete === 'function');
  assert.deepEqual(f.calls.forgotten, [{ hostId: consoles[1].hostId, systemVersion: consoles[1].firmware }]);
  assert.equal(f.el('discoverBtn').disabled, true);
  assert.equal(f.el('downloadBtn').disabled, true);
  assert.ok([0, 1, 2].every(index => f.button(index).disabled));
  f.button(0).dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  f.role('ofw', 2).checked = true;
  f.role('ofw', 2).dispatchEvent(new f.window.Event('change', { bubbles: true }));
  assert.equal(f.calls.pairs.length, 0);
  assert.equal(f.el('consoleSelect').value, consoles[0].host);
  complete({ status: 'unpaired', removed: 2 });
  await until(() => f.button(1).textContent === 'Pair' && !f.button(1).disabled);
  const alias = f.document.querySelector('.console-pair-button[data-host="192.0.2.21"]');
  assert.equal(alias.textContent, 'Pair');
  assert.equal(f.button(2).textContent, 'Paired');
  assert.equal(f.el('consoleSelect').value, consoles[0].host);
  assert.equal(f.el('discoverBtn').disabled, false);
  assert.deepEqual(f.errors, []);
});

test('Forget failure retains the saved status and restores usable controls', async t => {
  const f = await app(t, ({ window }) => { window.saveTransfer.forgetPairing = async () => { throw new Error('Synthetic file error'); }; });
  f.forget(2);
  await until(() => f.el('status').textContent.includes('Synthetic file error'));
  assert.equal(f.button(2).textContent, 'Paired');
  assert.equal(f.button(2).disabled, false);
  assert.equal(f.el('discoverBtn').disabled, false);
  assert.deepEqual(f.errors, []);
});

// Function = Partial Forget Test
test('a partial Forget failure rechecks both firmware rows and keeps the file error visible', async function partialForget(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-partial-forget-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const selected = consoles[2], alias = { ...selected, host: '192.0.2.31', firmware: '12600000' };
  const files = [selected, alias].map(console => {
    const file = pairingPrefixPath(directory, { hostId: console.hostId, systemVersion: console.firmware });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(32));
    return file;
  });
  const f = await app(t, ({ window, setConsoles }) => {
    setConsoles([...consoles, alias]);
    window.saveTransfer.pairingInfos = async identities => pairingInfos(directory, identities);
    window.saveTransfer.forgetPairing = async () => {
      fs.unlinkSync(files[0]);
      throw new Error('Remaining pairing file is locked');
    };
  });
  const aliasButton = f.document.querySelector(`.console-pair-button[data-host="${alias.host}"]`);
  assert.equal(f.button(2).textContent, 'Paired');
  assert.equal(aliasButton.textContent, 'Paired');
  f.forget(2);
  await until(() => f.el('status').textContent.includes('Remaining pairing file is locked'));
  await until(() => f.button(2).textContent === 'Re-Pair' && !f.button(2).disabled);
  assert.equal(aliasButton.textContent, 'Paired');
  assert.equal(f.button(0).textContent, 'Pair');
  assert.match(f.el('status').textContent, /Remaining pairing file is locked/);
  assert.deepEqual(f.errors, []);
});

test('pairing refreshes cannot restore saved status or strand other rows while Forget is pending', async t => {
  let completeForget, reads = 0;
  const f = await app(t, ({ window }) => {
    window.saveTransfer.forgetPairing = () => new Promise(resolve => { completeForget = resolve; });
  });
  f.forget(2); await until(() => typeof completeForget === 'function');
  f.window.saveTransfer.pairingInfos = async identities => { reads++; return identities.map(identity => ({ status: f.states.get(identity.hostId) || 'unpaired' })); };
  await f.window.refreshLocatorPairing();
  assert.equal(reads, 0, 'A refresh must not read credentials being forgotten');
  f.states.set(consoles[2].hostId, 'unpaired');
  completeForget({ status: 'unpaired', removed: 1 });
  await until(() => f.button(2).textContent === 'Pair' && reads === 1);
  assert.equal(f.button(0).textContent, 'Pair');
  assert.equal(f.button(1).textContent, 'Re-Pair');
  assert.equal(f.button(0).disabled, false);
  assert.equal(f.button(1).disabled, false);
  assert.deepEqual(f.errors, []);
});

test('Forget completion cannot reset a replacement console reusing the same IP', async t => {
  let complete;
  const f = await app(t, ({ window }) => {
    window.saveTransfer.forgetPairing = () => new Promise(resolve => { complete = resolve; });
  });
  f.forget(2); await until(() => typeof complete === 'function');
  const replacement = { ...consoles[2], hostId: '123456789ABC' };
  f.states.set(replacement.hostId, 'paired');
  f.window.showLocatedConsoles([consoles[0], consoles[1], replacement]);
  assert.equal(f.button(2).textContent, 'Checking…');
  complete({ status: 'unpaired', removed: 1 });
  await until(() => !f.el('discoverBtn').disabled && f.button(2).textContent === 'Paired');
  assert.equal(f.button(2).textContent, 'Paired');
  assert.deepEqual(f.errors, []);
});

test('choosing JB or OFW clears the other role and its actual fields for the same console', async t => {
  const f = await app(t);
  f.role('ofw', 0).click();
  f.role('jb', 0).click();
  assert.equal(f.el('consoleSelect').value, '');
  assert.equal(f.el('transferConsoleHost').value, '');
  assert.equal(f.el('oracleHost').value, consoles[0].host);
  assert.equal(f.el('cmpOracleHost').value, consoles[0].host);
  assert.equal(f.el('sidebarConsole').classList.contains('connected'), false);
  assert.equal(f.window.options().skipPower, false);
  f.role('ofw', 0).click();
  assert.equal(f.el('oracleHost').value, '');
  assert.equal(f.el('cmpOracleHost').value, '');
  assert.equal(f.el('consoleSelect').value, consoles[0].host);
  f.role('jb', 2).click();
  assert.equal(f.el('consoleSelect').value, consoles[0].host, 'A different helper must remain available');
  f.role('ofw', 2).click();
  assert.equal(f.el('oracleHost').value, '');
  assert.equal(f.el('consoleSelect').value, consoles[2].host);
  assert.deepEqual(f.errors, []);
});

test('role exclusivity applies to aliases sharing a Console ID and typed helper addresses', async t => {
  const alias = { ...consoles[0], host: '192.0.2.11' };
  const f = await app(t, ({ setConsoles }) => { setConsoles([...consoles, alias]); });
  f.role('jb', 0).click();
  f.document.querySelector('input[data-role="ofw"][data-host="192.0.2.11"]').click();
  assert.equal(f.el('oracleHost').value, '');
  assert.equal(f.el('consoleSelect').value, alias.host);
  f.el('oracleHost').value = consoles[0].host;
  f.el('oracleHost').dispatchEvent(new f.window.Event('input', { bubbles: true }));
  assert.equal(f.el('consoleSelect').value, '');
  assert.equal(f.el('oracleHost').value, consoles[0].host);
  f.role('ofw', 0).click();
  assert.equal(f.el('oracleHost').value, '');
  assert.equal(f.document.querySelectorAll('#consoleLocatorRows input:checked').length, 1);
  assert.deepEqual(f.errors, []);
});

test('transfers, open browse sessions and app closing prevent forced pairing actions', async t => {
  const f = await app(t);
  f.window.cmpFixture.emit({ type: 'ready', message: 'Browse open', users: [] });
  f.button(0).dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  assert.equal(f.calls.pairs.length, 0);
  assert.equal(f.button(0).disabled, true);
  f.window.cmpFixture.emit({ type: 'done', message: 'Browse closed' });
  f.window.setAccountClosing(true);
  f.button(0).dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  assert.equal(f.calls.pairs.length, 0);
  assert.equal(f.button(0).disabled, true);
  f.window.setAccountClosing(false);
  f.button(0).click();
  await until(() => f.calls.pairs.length === 1);
  assert.deepEqual(f.errors, []);
});

test('a late cancel cannot close a newer pairing', async t => {
  let resolveCancel;
  const f = await app(t, ({ window }) => {
    window.saveTransfer.cancel = () => new Promise(resolve => { resolveCancel = resolve; });
  });
  f.button(0).click();
  await until(() => f.calls.pairs.length === 1);
  f.el('pairingCancelBtn').click();
  f.states.set(consoles[0].hostId, 'paired');
  f.window.cmpFixture.emit({ type: 'paired', message: 'First console paired' });
  await until(() => f.button(0).textContent === 'Paired');
  f.button(1).click();
  await until(() => f.calls.pairs.length === 2);
  resolveCancel(); await tick();
  assert.equal(f.el('pairingModal').open, true);
  assert.equal(f.el('consoleSelect').value, consoles[1].host);
  assert.equal(f.button(2).disabled, true);
  assert.deepEqual(f.errors, []);
});

test('both Cancel buttons share one request and a rejected cancel can be retried', async t => {
  const cancellations = [];
  const f = await app(t, ({ window }) => {
    window.saveTransfer.cancel = () => new Promise((resolve, reject) => cancellations.push({ resolve, reject }));
  });
  f.button(0).click();
  await until(() => f.calls.pairs.length === 1);
  f.el('pairingCancelBtn').click();
  f.el('cancelBtn').click();
  assert.equal(cancellations.length, 1);
  cancellations[0].reject(new Error('Busy'));
  await until(() => f.el('status').textContent.includes('Busy'));
  assert.equal(f.el('pairingModal').open, true);
  assert.equal(f.el('pairingCancelBtn').disabled, false);
  f.el('pairingCancelBtn').click();
  assert.equal(cancellations.length, 2);
  cancellations[1].resolve();
  await until(() => !f.el('pairingModal').open);
  assert.equal(f.button(0).disabled, false);
  assert.deepEqual(f.errors, []);
});

// Function = Pairing Escape Test
test('Escape cancels pairing once and keeps the dialog open until a retry succeeds', async function escapePairing(t) {
  const cancellations = [];
  const f = await app(t, ({ window }) => {
    window.saveTransfer.cancel = () => new Promise((resolve, reject) => cancellations.push({ resolve, reject }));
  });
  const dialog = f.el('pairingModal');
  // Function = Dialog Escape
  function escape() {
    const event = new f.window.Event('cancel', { cancelable: true });
    if (dialog.dispatchEvent(event)) dialog.close();
  }
  f.button(0).click();
  await until(() => f.calls.pairs.length === 1);
  escape();
  assert.equal(cancellations.length, 1, 'Escape must start cancellation');
  escape(); f.el('pairingCancelBtn').click(); f.el('cancelBtn').click();
  assert.equal(cancellations.length, 1);
  assert.equal(dialog.open, true);
  assert.equal(f.el('discoverBtn').disabled, true);
  cancellations[0].reject(new Error('Busy'));
  await until(() => f.el('status').textContent.includes('Busy'));
  assert.equal(dialog.open, true);
  assert.equal(f.el('pairingCancelBtn').disabled, false);
  escape();
  assert.equal(cancellations.length, 2);
  assert.equal(dialog.open, true);
  cancellations[1].resolve();
  await until(() => !dialog.open);
  assert.equal(f.el('discoverBtn').disabled, false);
  assert.deepEqual(f.errors, []);
});
