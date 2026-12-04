const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const consoleInfo = { host: '192.0.2.55', hostId: '001122334455', firmware: '14400000', name: 'Synthetic PS5', type: 'PS5' };
const adapter = { interfaceAlias: 'Wi-Fi', interfaceIndex: 11, profile: 'Public', ipv6Enabled: true,
  ipv6BindingAvailable: true, linkLocalAddress: 'fe80::1234%11' };

// Function = Wait For Network
async function until(condition, message = 'The network display did not settle') {
  const end = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() >= end) assert.fail(message);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// Function = Network Privacy Fixture
async function fixture(t) {
  const errors = [], saves = [], virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  let ready = false, inspect = async () => ({ ...adapter });
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'electron/index.html'), 'utf8'), {
    url: `file://${path.join(root, 'electron/index.html')}?language=en&youtubeMode=1`,
    runScripts: 'dangerously', resources: 'usable', virtualConsole,
    beforeParse(window) {
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const loader = require('../electron/skins.cjs'), bundled = path.join(root, 'electron/skins');
      const getSettings = window.saveTransfer.getSettings;
      Object.assign(window.saveTransfer, {
        getSettings: async () => ({ ...await getSettings(), uiLayout: 'classic', oracleHost: '' }),
        getSkins: async () => loader.loadSkins(bundled, '/nonexistent'),
        getSkinMascot: async id => loader.getSkinMascot(bundled, '/nonexistent', id),
        appearanceReady: async () => { ready = true; },
        checkForUpdates: async () => ({ updateAvailable: false }),
        discover: async () => [{ ...consoleInfo }],
        networkStatusAvailable: true,
        getNetworkStatus: async () => inspect(),
        setYouTubeMode: async value => { saves.push(value); return value; },
      });
    },
  });
  t.after(() => dom.window.close());
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const { window } = dom, { document } = window, el = id => document.getElementById(id);
  await until(() => ready && el('appVersion').textContent, 'The interface did not finish starting');
  el('discoverBtn').click();
  await until(() => !el('discoverBtn').disabled && document.querySelector('#consoleLocatorRows input[data-role="ofw"]'));
  document.querySelector('#consoleLocatorRows input[data-role="ofw"]').click();
  await until(() => el('networkStatus').textContent.includes('Automatic: IPv6') && !el('networkRefresh').disabled);
  return { window, document, el, errors, saves, setInspect: callback => { inspect = callback; },
    blurred: node => window.getComputedStyle(node).filter.includes('blur(') };
}

test('Privacy leaves the successful adapter summary readable while addresses and the IPv6 hover stay hidden', async t => {
  const f = await fixture(t), summary = f.el('networkStatus');
  assert.equal(f.window.YouTubeMode.enabled, true);
  assert.equal(summary.textContent, 'Wi-Fi · Public · IPv6 ready · Automatic: IPv6');
  assert.equal(f.blurred(summary), false);
  assert.equal(f.blurred(f.el('networkProfile')), false);
  assert.equal(f.blurred(f.el('transferConsoleHost')), true);
  assert.equal(f.el('transferConsoleHost').value, consoleInfo.host);
  await until(() => summary.title === 'Hidden in Privacy mode');
  assert.ok(!summary.textContent.includes(adapter.linkLocalAddress));
  assert.ok(!summary.textContent.includes(consoleInfo.host));

  await f.window.YouTubeMode.setPreference(false);
  assert.equal(summary.title, adapter.linkLocalAddress);
  assert.equal(f.blurred(f.el('transferConsoleHost')), false);
  await f.window.YouTubeMode.setPreference(true);
  await until(() => summary.title === 'Hidden in Privacy mode');
  assert.equal(f.blurred(summary), false);
  assert.equal(f.blurred(f.el('transferConsoleHost')), true);
  assert.deepEqual(f.saves, [false, true]);
  assert.deepEqual(f.errors, []);
});

test('Privacy hides checking and network errors, then shows the next successful IPv4 summary', async t => {
  const f = await fixture(t), summary = f.el('networkStatus');
  let reject;
  f.setInspect(() => new Promise((_resolve, fail) => { reject = fail; }));
  f.el('networkRefresh').click();
  await until(() => reject && summary.textContent.includes('Checking network'));
  assert.equal(f.blurred(summary), true);
  reject(new Error('Synthetic failure for 192.0.2.55 at C:\\Demo\\private-config'));
  await until(() => !f.el('networkRefresh').disabled && summary.textContent.includes('Synthetic failure'));
  assert.equal(f.blurred(summary), true);
  assert.ok(summary.textContent.includes('192.0.2.55'));
  assert.ok(summary.textContent.includes('private-config'));

  f.setInspect(async () => ({ ...adapter, profile: 'Private', ipv6Enabled: false, linkLocalAddress: '' }));
  f.el('networkRefresh').click();
  await until(() => !f.el('networkRefresh').disabled && summary.textContent.includes('Automatic: IPv4'));
  assert.equal(summary.textContent, 'Wi-Fi · Private · IPv6 off · Automatic: IPv4');
  assert.equal(f.blurred(summary), false);
  assert.equal(f.blurred(f.el('transferConsoleHost')), true);
  assert.equal(summary.hasAttribute('title'), false);
  assert.deepEqual(f.errors, []);
});

test('Privacy masks custom adapter names on screen and in profile confirmations', async t => {
  const f = await fixture(t), summary = f.el('networkStatus'), profile = f.el('networkProfile');
  const custom = 'Test User – 192.0.2.42', prompts = [];
  f.window.saveTransfer.confirm = async message => { prompts.push(message); return false; };
  f.window.saveTransfer.setNetworkProfile = () => assert.fail('Cancelled profile change reached Windows');
  for (const [name, mask] of [['Wi-Fi 2', false], ['Ethernet 3', false], [custom, true]]) {
    f.setInspect(async () => ({ ...adapter, interfaceAlias: name }));
    f.el('networkRefresh').click();
    await until(() => !profile.disabled && summary.textContent.startsWith(`${name} ·`));
    assert.equal(f.blurred(summary.firstElementChild), mask);
    assert.equal(f.blurred(summary), false);
    assert.equal(f.blurred(profile), false);
  }
  profile.click();
  await until(() => prompts.length === 1 && !profile.disabled);
  assert.ok(!prompts[0].includes(custom));
  assert.match(prompts[0], /Public to Private/);
  await f.window.YouTubeMode.setPreference(false);
  assert.equal(f.blurred(summary.firstElementChild), false);
  profile.click();
  await until(() => prompts.length === 2 && !profile.disabled);
  assert.ok(prompts[1].includes(custom));
  assert.deepEqual(f.errors, []);
});
