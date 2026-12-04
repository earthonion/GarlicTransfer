const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM, VirtualConsole } = require('jsdom');

const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t) {
  const html = path.join(__dirname, '../electron/index.html');
  const url = pathToFileURL(html);
  url.searchParams.set('language', 'zh-CN');
  url.searchParams.set('page', 'settings');
  let notify, approve, fail;
  const copied = [], problems = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => problems.push(error.message));
  const dom = new JSDOM(fs.readFileSync(html, 'utf8'), {
    url: url.href, resources: 'usable', runScripts: 'dangerously', virtualConsole,
    beforeParse(window) {
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const getSettings = window.saveTransfer.getSettings;
      window.saveTransfer.getSettings = async () => ({ ...await getSettings(), uiLayout: 'classic', uiLanguage: 'zh-CN' });
      window.saveTransfer.getSkins = async () => ({ skins: [] });
      window.saveTransfer.onDeviceEvent = callback => { notify = callback; };
      window.saveTransfer.authorizeDevice = () => new Promise((resolve, reject) => { approve = resolve; fail = reject; });
      Object.defineProperty(window.navigator, 'clipboard', { value: {
        writeText: async value => { copied.push(value); },
      } });
    },
  });
  t.after(() => dom.window.close());
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const byId = id => dom.window.document.getElementById(id);
  notify({ type: 'required' });
  byId('authorizationNowBtn').click();
  const pending = { verificationUri: 'https://garlicsaves.test/device?code=TEST-1234', userCode: 'TEST-1234', expiresIn: 600 };
  notify({ type: 'pending', ...pending });
  notify({ type: 'browser-open-failed', ...pending });
  return { dom, byId, pending, copied, problems, approve: value => approve(value), fail: error => fail(error) };
}

test('browser failure leaves a Chinese manual-authorization link visible and polling active', async t => {
  const f = await fixture(t);
  for (const id of ['deviceAuthFallback', 'authorizationFallback']) assert.equal(f.byId(id).hidden, false);
  for (const id of ['deviceAuthUrl', 'authorizationUrl']) assert.equal(f.byId(id).value, f.pending.verificationUri);
  assert.equal(f.byId('deviceAuthCode').textContent, 'TEST-1234');
  assert.equal(f.byId('authorizationCode').textContent, 'TEST-1234');
  assert.match(f.byId('deviceAuthStatus').textContent, /无法打开默认浏览器.*复制.*10 分钟/);
  assert.match(f.byId('authorizationDescription').textContent, /无法打开默认浏览器/);
  assert.doesNotMatch(f.byId('deviceAuthStatus').textContent, /授权失败|\ufffd|Error invoking/);
  assert.equal(f.byId('authorizeDeviceBtn').disabled, true);
  f.byId('authorizationCopyBtn').click();
  await tick();
  assert.deepEqual(f.copied, [f.pending.verificationUri]);
  assert.equal(f.byId('authorizationCopyBtn').textContent, '已复制');

  f.approve({ installationId: 'installation-id', authorizedUser: 'test-user' });
  await tick();
  assert.match(f.byId('deviceAuthStatus').textContent, /授权成功.*test-user/);
  assert.equal(f.byId('authorizeDeviceBtn').disabled, false);
  assert.equal(f.byId('deviceAuthFallback').hidden, true);
  assert.equal(f.byId('authorizationModal').open, false);
  assert.deepEqual(f.problems, []);
});

test('an actual authorization failure removes the IPC wrapper and permits a new attempt', async t => {
  const f = await fixture(t);
  f.fail(new Error("Error invoking remote method 'device:authorize': Error: denied by server"));
  await tick();
  assert.equal(f.byId('deviceAuthStatus').textContent, '授权失败：denied by server');
  assert.equal(f.byId('authorizationDescription').textContent, '授权失败：denied by server');
  assert.equal(f.byId('authorizeDeviceBtn').disabled, false);
  assert.equal(f.byId('authorizationNowBtn').disabled, false);
  assert.equal(f.byId('authorizationNowBtn').textContent, '重试');
  assert.deepEqual(f.problems, []);
});
