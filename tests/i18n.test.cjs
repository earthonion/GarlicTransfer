const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { JSDOM, VirtualConsole } = require('jsdom');
const i18n = require('../electron/i18n.js');
require('../electron/locales/zh-CN.js');

test('automatic language follows preferred system languages and defaults to English', () => {
  assert.equal(i18n.resolve('auto', ['zh-CN', 'en-US']), 'zh-CN');
  assert.equal(i18n.resolve(undefined, ['fr-FR', 'zh_HK']), 'zh-CN');
  assert.equal(i18n.resolve('old-locale', ['en-US', 'zh-CN']), 'en');
  assert.equal(i18n.resolve('auto', ['ja-JP']), 'en');
  assert.equal(i18n.resolve('en', ['zh-CN']), 'en');
  assert.equal(i18n.resolve('zh-CN', ['en-US']), 'zh-CN');
});

test('translation preserves interpolation values and falls back per message', () => {
  i18n.setLanguage('zh-CN');
  try {
    const file = 'save-{1}.bin';
    assert.equal(i18n.t`Could not export ${file}: ${'<error>'}`, '无法导出 save-{1}.bin：<error>');
    assert.equal(i18n.t`File not found: ${file}`, 'File not found: save-{1}.bin');
    assert.equal(i18n.t('constructor'), 'constructor');
  } finally {
    i18n.setLanguage('en');
  }
});

test('config.ini preserves valid selections and uses Automatic for missing or invalid values', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garlic-i18n-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(__dirname, '../electron/config.cjs');
  const requireConfig = createRequire(file);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module,
    require(name) {
      if (name === 'electron') return { app: { isPackaged: true, getPath: () => root } };
      if (name === './paths.cjs') return { defaultDownloads: root };
      return requireConfig(name);
    },
  });
  const { loadSettings, saveSettings } = module.exports;
  assert.equal(loadSettings().uiLanguage, 'auto');
  for (const locale of ['zh-CN', 'en', 'auto']) {
    saveSettings({ ...loadSettings(), uiLanguage: locale });
    assert.equal(loadSettings().uiLanguage, locale);
  }
  saveSettings({ ...loadSettings(), uiLanguage: 'invalid\noutput=unexpected' });
  assert.equal(loadSettings().uiLanguage, 'auto');
  assert.equal(loadSettings().output, root);
});

test('Chinese renderer localizes settings, markup, and dynamic status and saves the selected preference', async t => {
  const html = path.join(__dirname, '../electron/index.html');
  const url = pathToFileURL(html);
  url.searchParams.set('language', 'zh-CN');
  url.searchParams.set('page', 'settings');
  const problems = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => problems.push(error.message));
  const dom = new JSDOM(fs.readFileSync(html, 'utf8'), {
    url: url.href, resources: 'usable', runScripts: 'dangerously', virtualConsole,
    beforeParse(window) {
      window.eval(fs.readFileSync(path.join(__dirname, 'fixtures/cmp_bridge.js'), 'utf8'));
      const getSettings = window.saveTransfer.getSettings;
      window.saveTransfer.getSettings = async () => ({ ...await getSettings(), uiLayout: 'classic', uiLanguage: 'auto', rememberPairing: false });
      window.saveTransfer.getSkins = async () => ({ skins: [] });
      window.saveTransfer.discover = async () => [];
    },
  });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const byId = id => document.getElementById(id);
  assert.equal(document.documentElement.lang, 'zh-CN');
  assert.equal(document.querySelector('[data-page="console"]').textContent, '主机');
  assert.equal(document.querySelector('[data-page="settings"]').textContent, '设置');
  assert.equal(byId('settingsPage').hidden, false);
  assert.equal(byId('downloadBtn').querySelector('small').textContent, '在主机上启动数据传输以列出存档');
  assert.match(byId('saveSearch').placeholder, /游戏 ID/);
  assert.equal(byId('pairingState'), null);
  assert.equal(byId('pairBtn'), null);
  assert.equal(byId('pairingCard').querySelector('h3'), null);
  const select = byId('uiLanguage');
  assert.deepEqual(Array.from(select.options, option => option.value), ['auto', 'en', 'zh-CN']);
  assert.equal(select.value, 'auto');
  assert.equal(select.options[0].textContent, '自动（跟随系统）');
  assert.equal(byId('rememberPairing').checked, false);
  assert.match(byId('rememberPairingLabel').textContent, /记住 PS5 配对/);
  assert.match(byId('rememberPairingHint').textContent, /下次启动自动复用/);
  assert.equal(byId('rememberPairing').closest('.page').id, 'consolePage');
  assert.equal(byId('settingsPage').querySelector('#rememberPairing'), null);
  assert.equal(byId('proxyTestBtn').textContent, '测试代理');
  assert.equal(byId('reRegionHeading').textContent, '更改地区');
  assert.match(byId('logToggle').textContent, /活动日志/);
  assert.equal(byId('logCopyBtn').textContent, '复制');
  dom.window.cmpFixture.emit({ type: 'error', message: 'Connection failed' });
  assert.match(byId('log').textContent, /\[error\] Connection failed/);
  assert.doesNotMatch(byId('log').textContent, /错误/);
  await dom.window.eval("runMyOperation(async () => { throw new Error('worker failed'); })");
  assert.match(byId('mySavesLog').textContent, /Error: worker failed/);
  assert.equal(dom.window.eval("saveOperationStatus('Preparing decrypt…')"), '正在准备解密…');
  assert.equal(dom.window.eval("saveOperationStatus('encrypt: queued')"), '加密：排队中');
  assert.equal(dom.window.eval("saveOperationStatus('Save 2 of 3: Folder/PPSA12345 — Uploading save files…')"),
    '第 2／3 个存档：Folder/PPSA12345 — 正在上传存档文件…');

  byId('proxyTestBtn').click();
  assert.equal(byId('proxyTestStatus').textContent, '请先填写代理地址。');
  let finishTest;
  dom.window.saveTransfer.testProxy = () => new Promise(resolve => { finishTest = resolve; });
  byId('proxyUrl').value = 'http://127.0.0.1:7890';
  byId('proxyTestBtn').click();
  assert.equal(byId('proxyTestBtn').disabled, true);
  byId('proxyUrl').value = 'http://127.0.0.1:7891';
  byId('proxyUrl').dispatchEvent(new dom.window.Event('input'));
  finishTest({ target: 'https://server.test', elapsedMs: 12, status: 200 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('proxyTestStatus').textContent, '地址已修改，请重新测试当前配置。');
  assert.equal(byId('proxyTestBtn').disabled, false);
  dom.window.saveTransfer.testProxy = async options => {
    assert.equal(options.proxyUrl, 'http://127.0.0.1:7891');
    return { target: 'https://server.test', elapsedMs: 12, status: 200 };
  };
  byId('proxyTestBtn').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(byId('proxyTestStatus').textContent, /代理已生效.*12 毫秒/);
  dom.window.saveTransfer.testProxy = async () => { throw new Error('connection refused'); };
  byId('proxyTestBtn').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('proxyTestStatus').textContent, '代理测试失败：connection refused');
  dom.window.saveTransfer.testProxy = async () => ({ error: 'net::ERR_PROXY_CONNECTION_FAILED' });
  byId('proxyTestBtn').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('proxyTestStatus').textContent, '代理测试失败：无法连接代理，请检查代理地址和端口。');

  assert.equal(byId('privacySidebar').querySelector('h3'), null);
  assert.equal(byId('privacyToggleLabel').textContent.trim(), '隐私');
  assert.equal(byId('privacySidebar').nextElementSibling, byId('sidebarConsole'));
  assert.equal(byId('settingsPage').querySelector('#youtubeMode'), null);
  assert.equal(byId('privacyModeHint').hidden, true);
  assert.equal(byId('privacyToggleLabel').title, byId('privacyModeHint').textContent);
  assert.equal(byId('privacyModeHint').textContent,
    '隐藏 GarlicTransfer 中的个人信息、网络地址、账号 ID、本地路径和活动日志。存档文件名仍然可见。系统文件对话框不会隐藏。');
  assert.equal(byId('youtubeModeStatus').textContent, '隐私模式已关闭。');
  dom.window.saveTransfer.setYouTubeMode = async value => value;
  byId('youtubeMode').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('youtubeModeStatus').textContent, '隐私模式已开启。个人信息已隐藏。');
  assert.equal(byId('privacyToggleLabel').title, byId('privacyModeHint').textContent);
  byId('youtubeMode').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('youtubeModeStatus').textContent, '隐私模式已关闭。');

  assert.equal(byId('updateRequiredHeading').textContent, '有可用更新');
  assert.equal(byId('updateRequiredDescription').textContent, '立即下载最新版本，或选择“稍后下载”以继续当前会话。');
  assert.equal(byId('updateRequiredNotesHeading').textContent, '更新说明');
  assert.equal(byId('updateRequiredDownload').textContent, '下载更新');
  assert.equal(byId('updateRequiredLater').textContent, '稍后下载');
  dom.window.saveTransfer.openUpdate = async () => true;
  dom.window.eval(`requiredUpdate.offer({
    updateAvailable: true, currentVersion: '0.4.21', latestVersion: '0.4.22',
    downloadUrl: 'https://example.invalid/update', systemLabel: 'Windows',
    assetName: 'GarlicTransfer-Setup.exe', downloadMatched: true, releaseNotes: 'Bug fixes',
  }, { force: true })`);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('updateRequiredDialog').open, true);
  assert.equal(byId('updateRequiredVersions').textContent, '当前版本: 0.4.21 · 可用版本: 0.4.22');
  assert.equal(byId('updateRequiredPackage').textContent, '下载适用于 Windows: GarlicTransfer-Setup.exe');
  byId('updateRequiredDownload').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('updateRequiredStatus').textContent, '下载链接已打开。请安装更新，并在准备好后重启应用。');
  byId('updateRequiredLater').click();
  assert.equal(byId('updateRequiredDialog').open, false);
  assert.equal(dom.window.GarlicI18n.t('Do you want to replace {0}?'), '要替换 {0} 吗？');

  document.querySelector('[data-page="console"]').click();
  byId('rememberPairing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dom.window.cmpFixture.settings.rememberPairing, true);
  assert.equal(byId('rememberPairing').disabled, false);
  assert.equal(byId('rememberPairingStatus').textContent, '已保存 · 重启后生效');

  document.querySelector('[data-page="settings"]').click();
  select.value = 'en';
  byId('settingsSave').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dom.window.cmpFixture.settings.uiLanguage, 'en');
  assert.equal(dom.window.cmpFixture.settings.proxyUrl, 'http://127.0.0.1:7891');
  assert.equal(dom.window.cmpFixture.settings.rememberPairing, true);
  assert.equal(byId('settingsStatus').textContent, '设置已保存到 config.ini。');

  byId('discoverBtn').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('status').textContent, '未找到主机。请检查网络和防火墙。');
  assert.deepEqual(problems, []);

  const saveSettings = dom.window.saveTransfer.saveSettings;
  dom.window.saveTransfer.saveSettings = async value => {
    await saveSettings(value);
    return value.uiLanguage !== 'zh-CN';
  };
  let reloads = 0;
  dom.window.saveTransfer.reloadLanguage = async () => { reloads++; return true; };
  const saveLanguage = async locale => {
    select.value = locale;
    byId('settingsSave').click();
    await new Promise(resolve => setImmediate(resolve));
  };

  await saveLanguage('zh-CN');
  assert.equal(reloads, 0);
  dom.window.eval("decryptedWorkspace = '/editing';");
  await saveLanguage('en');
  assert.equal(reloads, 0);
  assert.equal(dom.window.cmpFixture.settings.uiLanguage, 'en');
  assert.match(byId('settingsStatus').textContent, /完成当前操作/);
  dom.window.eval('decryptedWorkspace = null;');
  await saveLanguage('en');
  assert.equal(reloads, 1);
});
