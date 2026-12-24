const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const pause = () => new Promise(resolve => setTimeout(resolve, 5));
const pkg = '/user/app/PPSA01325/app.pkg';
const total = 11709579264;

// Function = Wait For Browser
async function until(condition, message = 'The browser did not settle') {
  const end = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() >= end) assert.fail(message);
    await pause();
  }
}

// Function = Progress Fixture
async function fixture(t, layout = 'cmp') {
  const errors = [], copies = [], virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(root, 'electron/index.html')}`, runScripts: 'dangerously', resources: 'usable', virtualConsole,
    beforeParse(window) {
      window.TextEncoder = TextEncoder; window.TextDecoder = TextDecoder;
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const loader = require('../electron/skins.cjs'), bundled = path.join(root, 'electron/skins');
      window.saveTransfer.getSkins = async () => loader.loadSkins(bundled, '/nonexistent');
      window.saveTransfer.getSkinMascot = async id => loader.getSkinMascot(bundled, '/nonexistent', id);
      window.saveTransfer.checkForUpdates = async () => ({ updateAvailable: false });
      Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async value => copies.push(value) } });
    },
  });
  t.after(() => { dom.window.close(); assert.deepEqual(errors, []); });
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const { window } = dom, { document } = window, el = id => document.getElementById(id);
  await until(() => el('appVersion').textContent);
  if (layout === 'classic') {
    el('uiLayout').value = 'classic'; el('uiLayout').dispatchEvent(new window.Event('change'));
    await until(() => document.body.dataset.layout === 'classic');
  }
  el('discoverBtn').click();
  await until(() => document.querySelector('#consoleLocatorRows input[data-role="ofw"]'));
  document.querySelector('#consoleLocatorRows input[data-role="ofw"]').click();
  await until(() => el('consoleSelect').value);
  document.querySelector('[data-page="download"]').click();
  const emit = event => window.cmpFixture.emit(event);
  const f = { window, document, el, copies, emit,
    rows: () => [...el('log').childNodes].filter(node => node.nodeType === 3 && node.data.startsWith('[progress] ')),
    progress: (received, complete = false, file = pkg, size = total, etaSeconds = null, bytesPerSecond = null) => emit({ type: 'file-progress', entryId: 122, path: file, received, total: size, complete, etaSeconds, bytesPerSecond }),
    open: async () => { el('downloadBtn').click(); await until(() => !el('finishBtn').hidden); },
    begin: () => window.startDownload([122]),
    ready: () => emit({ type: 'ready', users: window.cmpFixture.users, message: 'Select another batch' }),
  };
  await f.open();
  return f;
}

test('the status banner stops waiting after the upload cancellation event', async t => {
  const f = await fixture(t, 'classic');
  const banner = f.el('gtmodStatus');
  const stage = banner.querySelector('.gtm-stage');
  f.emit({ type: 'status', message: 'Save data sent. Waiting for the console to disconnect.' });
  await until(() => banner.dataset.state === 'active' && stage.textContent.includes('Waiting for the console'));
  f.emit({ type: 'canceled', message: 'Transfer cancelled.' });
  await until(() => banner.dataset.state === 'canceled');
  assert.equal(stage.textContent, 'Transfer cancelled.');
  assert.equal(banner.dataset.mode, 'determinate');
});

for (const layout of ['cmp', 'classic']) {
  test(`${layout} updates one large-file log row and copies the current bytes with interleaved logs`, async t => {
    const f = await fixture(t, layout);
    await f.begin();
    const log = f.el('log'), originalNodes = log.childNodes.length;
    f.progress(0);
    const row = f.rows()[0];
    assert.match(row.data, /0 \/ 11,709,579,264 bytes \(0\.0%\)/);
    for (let i = 1; i <= 60; i++) f.progress(i * 1000000);
    f.emit({ type: 'log', message: '[data] waiting for the next block' });
    f.progress(4294967296);
    assert.equal(f.rows().length, 1);
    assert.equal(f.rows()[0], row);
    assert.equal(log.childNodes.length, originalNodes + 2);
    assert.equal(row.data, `[progress] ${pkg}: 4,294,967,296 / 11,709,579,264 bytes (36.7%) · Estimating time…\n`);
    assert.ok(log.textContent.includes('[data] waiting for the next block\n'));
    f.el('logCopyBtn').click();
    await until(() => f.copies.length === 1);
    assert.equal(f.copies[0], log.textContent);
    assert.ok(!f.copies[0].includes('60,000,000 /'));
    f.progress(total, true);
    assert.equal(f.rows()[0], row);
    assert.match(row.data, /11,709,579,264 \/ 11,709,579,264 bytes \(100\.0%\) · Saved\n$/);
  });
}

test('new files retain history and downloading the same file again begins at zero', async t => {
  const f = await fixture(t);
  await f.begin();
  f.progress(25, false, '/save/first.bin', 100);
  const first = f.rows()[0];
  f.progress(0, false, '/save/second.bin', 100);
  assert.match(first.data, /25 \/ 100 bytes \(25\.0%\) · Interrupted/);
  const second = f.rows()[1];
  f.progress(100, true, '/save/first.bin', 100);
  assert.match(first.data, /Interrupted/);
  f.progress(100, false, '/save/second.bin', 100);
  assert.match(second.data, /100\.0%\) · Estimating time…\n$/);
  assert.ok(!second.data.includes('Saved'));
  f.progress(100, true, '/save/second.bin', 100);
  assert.match(second.data, /Saved/);
  f.progress(0, false, '/save/second.bin', 100);
  assert.match(second.data, /Saved/);
  f.emit({ type: 'downloaded', entryIds: [122], destination: '/profiles/Saves' });
  f.progress(1, false, '/save/late.bin', 100);
  assert.equal(f.rows().length, 2);
  f.ready();
  await f.begin();
  f.progress(0, false, '/save/second.bin', 100);
  assert.equal(f.rows().length, 3);
  assert.notEqual(f.rows()[2], second);
  assert.match(f.rows()[2].data, /0 \/ 100 bytes \(0\.0%\)/);
  assert.match(second.data, /Saved/);
});

test('zero-byte files become Saved only after completion', async t => {
  const f = await fixture(t);
  await f.begin();
  f.progress(0, false, '/save/empty.bin', 0);
  assert.match(f.rows()[0].data, /0 \/ 0 bytes \(0\.0%\) · Estimating time…\n$/);
  f.progress(0, true, '/save/empty.bin', 0);
  assert.match(f.rows()[0].data, /0 \/ 0 bytes \(100\.0%\) · Saved\n$/);
});

for (const [reason, ending] of [['cancel', 'Cancelled'], ['error', 'Failed'], ['stopped', 'Stopped'], ['done', 'Interrupted']]) {
  test(`${reason} keeps received bytes and rejects late updates before a new session`, async t => {
    const f = await fixture(t);
    await f.begin();
    f.progress(25, false, pkg, 100);
    const row = f.rows()[0];
    let resolveCancel;
    if (reason === 'cancel') {
      f.window.saveTransfer.cancel = () => new Promise(resolve => { resolveCancel = resolve; });
      f.el('cancelBtn').click();
      await until(() => resolveCancel);
      f.progress(100, true, pkg, 100);
      assert.match(row.data, /25 \/ 100 bytes/);
      resolveCancel();
    } else if (reason === 'error') f.emit({ type: 'error', message: 'Connection closed' });
    else if (reason === 'stopped') f.emit({ type: 'status', message: 'Transfer stopped.' });
    else f.emit({ type: 'done', message: 'Transfer ended' });
    await until(() => f.el('finishBtn').hidden && f.el('cancelBtn').disabled);
    assert.match(row.data, new RegExp(`25 / 100 bytes \\(25\\.0%\\) · ${ending}\\n$`));
    const ended = row.data;
    f.progress(100, true, pkg, 100);
    f.progress(0, false, '/save/late.bin', 100);
    assert.equal(row.data, ended);
    assert.equal(f.rows().length, 1);
    await f.open(); await f.begin();
    f.progress(0, false, pkg, 100);
    assert.equal(f.rows().length, 2);
    assert.match(f.rows()[1].data, /0 \/ 100 bytes \(0\.0%\)/);
  });
}

test('invalid, mismatched and decreasing progress cannot replace valid counts', async t => {
  const f = await fixture(t);
  f.progress(25, false, pkg, 100);
  assert.equal(f.rows().length, 0);
  await f.begin();
  f.progress(25, false, pkg, 100);
  const event = { type: 'file-progress', entryId: 122, path: pkg, received: 26, total: 100, complete: false };
  const invalid = [
    { entryId: 123 }, { entryId: '122' }, { entryId: -1 }, { path: '' }, { path: '/save/\nforged' },
    { received: -1 }, { received: 24 }, { received: 101 }, { received: 1.5 }, { received: NaN },
    { received: '26' }, { total: 101 }, { total: Number.MAX_SAFE_INTEGER + 1 },
    { total: Infinity }, { complete: true }, { complete: 'false' },
  ];
  const before = f.rows()[0].data;
  for (const changes of invalid) f.emit({ ...event, ...changes });
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].data, before);
  f.emit(event);
  assert.match(f.rows()[0].data, /26 \/ 100 bytes \(26\.0%\)/);
});

test('current-file time is estimated from measured progress and clears on terminal states', async t => {
  const f = await fixture(t);
  await f.begin();
  f.progress(0);
  const row = f.rows()[0];
  assert.match(row.data, /Estimating time…/);
  f.progress(1000, false, pkg, total, 151, 10485760);
  assert.match(row.data, /10\.0 MiB\/s · ~2m 31s remaining\n$/);
  f.progress(2000, false, pkg, total, 3723, 1536);
  assert.match(row.data, /1\.5 KiB\/s · ~1h 2m 3s remaining\n$/);
  f.progress(total, false, pkg, total, 1);
  assert.match(row.data, /100\.0%\) · ~1s remaining/);
  assert.ok(!row.data.includes('Saved'));
  f.progress(total, true, pkg, total, 0);
  assert.match(row.data, /Saved\n$/);
  assert.ok(!row.data.includes('remaining'));
  f.progress(1, false, '/save/next.bin', 100, 60);
  assert.match(f.rows()[1].data, /~1m 0s remaining/);
  f.emit({ type: 'error', message: 'Connection closed' });
  assert.match(f.rows()[1].data, /Failed\n$/);
  assert.ok(!f.rows()[1].data.includes('remaining'));
});

test('invalid estimates leave valid byte progress readable without a countdown', async t => {
  const f = await fixture(t);
  await f.begin();
  for (const eta of [undefined, null, -1, 0, NaN, Infinity, '10', 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    f.progress(1000, false, pkg, total, eta);
    assert.match(f.rows()[0].data, /1,000 \/ 11,709,579,264 bytes/);
    assert.match(f.rows()[0].data, /Estimating time…\n$/);
  }
  for (const rate of [undefined, null, -1, 0, NaN, Infinity, '10', Number.MAX_SAFE_INTEGER + 1]) {
    f.progress(1000, false, pkg, total, 10, rate);
    assert.match(f.rows()[0].data, / · ~10s remaining\n$/);
    assert.ok(!f.rows()[0].data.includes('B/s'));
  }
  assert.equal(f.rows().length, 1);
});

test('a stalled estimate waits for fresh data and restarts on the next file update', async t => {
  const f = await fixture(t);
  await f.begin();
  t.mock.timers.enable(['setTimeout']);
  try {
    f.progress(1000, false, pkg, total, 60, 1048576);
    const row = f.rows()[0];
    t.mock.timers.tick(9999);
    assert.match(row.data, /~1m 0s remaining/);
    t.mock.timers.tick(1);
    assert.match(row.data, /Waiting for data…\n$/);
    assert.ok(!row.data.includes('B/s'));
    assert.match(row.data, /1,000 \/ 11,709,579,264 bytes/);
    f.progress(2000, false, pkg, total, 120);
    assert.equal(f.rows()[0], row);
    assert.match(row.data, /~2m 0s remaining/);
    f.progress(total, true, pkg, total, 0);
    t.mock.timers.tick(10000);
    assert.match(row.data, /Saved\n$/);
  } finally {
    t.mock.timers.reset();
  }
});

test('live updates preserve manual scroll and follow the bottom when already there', async t => {
  const f = await fixture(t);
  await f.begin();
  const log = f.el('log');
  let height = 1000;
  Object.defineProperty(log, 'scrollHeight', { get: () => height });
  Object.defineProperty(log, 'clientHeight', { value: 200 });
  log.scrollTop = 300;
  f.progress(0);
  assert.equal(log.scrollTop, 300);
  height = 1200;
  f.progress(1000);
  assert.equal(log.scrollTop, 300);
  log.scrollTop = 1000;
  f.progress(2000);
  assert.equal(log.scrollTop, 1200);
});
