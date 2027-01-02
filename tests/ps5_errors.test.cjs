// PS5 errors: the code and what to do, only when the PS5 stops a transfer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const errors = require('../dist/ui/ps5_errors.js');

const UPLOAD_LOG = [
  '[cmd] request cmd=0x91 sub=1 version=0x140 size=88',
  '[dt] power-button simulation signalled',
  '[cmd] response cmd=0x91 result=0 body=104 seq=2',
  '[cmd] response complete cmd=0x91',
  '[cmd] session ended: connection closed after 0/24 bytes',
];

test('an upload the PS5 ends right after the power step shows NW-102264 once', () => {
  const tracker = errors.tracker();
  tracker.start('upload');
  for (const line of UPLOAD_LOG) assert.equal(tracker.line(line), null);
  const error = tracker.error('The console closed the connection before any save data was sent. Please retry Data Transfer.');
  assert.equal(error.code, 'NW-102264');
  assert.match(error.onPs5, /Can't transfer data/);
  assert.match(error.description, /0\/24 bytes/);
  assert.ok(error.steps.some(step => /firewall/.test(step)) && error.steps.some(step => /Account ID/.test(step)));
  assert.equal(tracker.error('again'), null, 'once per code');
  tracker.start('upload');
  assert.equal(tracker.error('The PS5 ended Data Transfer right after the power button step, before asking for any save (connection closed after 0/24 bytes).').code, 'NW-102264');
});

test('nothing is shown when the PS5 closed after sending data, or for other transfers and errors', () => {
  const tracker = errors.tracker();
  tracker.start('upload');
  for (const line of [...UPLOAD_LOG.slice(0, 4), '[data] connection from (\'192.168.0.20\', 51000)', UPLOAD_LOG[4]]) tracker.line(line);
  assert.equal(tracker.error('The console closed the connection before any save data was sent. Please retry Data Transfer.'), null);
  tracker.start('download');
  for (const line of UPLOAD_LOG) tracker.line(line);
  assert.equal(tracker.error('Pairing stopped (EOFError): connection closed after 0/24 bytes'), null);
  tracker.start('upload');
  assert.equal(tracker.error('GarlicSaves did not answer in time.'), null);
  assert.equal(tracker.error(''), null);
});

test('Data Transfer results of the power request are named', () => {
  const tracker = errors.tracker();
  tracker.start('browse');
  const user = tracker.error('Pairing stopped (RuntimeError): client rejected Data Transfer with result 0x11. Check that the decimal PSN account ID belongs to a user logged in on this console.');
  assert.deepEqual([user.code, user.title], ['Data Transfer result 0x11', 'PS5 user not found']);
  const hardware = tracker.error('client rejected Data Transfer with a hardware mismatch (0x17). Power request used hardware ID 3');
  assert.deepEqual([hardware.code, hardware.title], ['Data Transfer result 0x17', 'Hardware mismatch']);
  const other = tracker.error('power request failed with result 0x2b');
  assert.deepEqual([other.code, other.title], ['Data Transfer result 0x2b', 'Data Transfer refused']);
  assert.match(other.description, /0x2b/);
});

test('a code the PS5 shows on screen is kept as it is', () => {
  const tracker = errors.tracker();
  tracker.start('upload');
  const error = tracker.error('Upload failed: the PS5 shows CE-112069-9');
  assert.deepEqual([error.code, error.onPs5], ['CE-112069-9', 'CE-112069-9']);
  assert.equal(tracker.error('CE-1120-9 is not a code'), null);
});

test('the window shows the code, the PS5 text, the meaning and the steps, and copies them', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  const document = dom.window.document;
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const copied = [], opened = [];
  const closed = errors.show(errors.closedAfterPower(), { document, copy: async value => { copied.push(value); }, openLink: async url => { opened.push(url); } });
  const dialog = document.querySelector('.ps5-error-dialog');
  assert.equal(dialog.querySelector('h2').textContent, 'PS5 error');
  assert.equal(dialog.querySelector('.ps5-error-code').textContent, 'NW-102264');
  assert.match(dialog.querySelector('.ps5-error-screen').textContent, /On the PS5: Can't transfer data/);
  assert.equal(dialog.querySelectorAll('.ps5-error-steps li').length, 4);
  const [lookup, copy, ok] = dialog.querySelectorAll('.modal-actions button');
  assert.equal(lookup.textContent, 'Look up on GarlicSaves');
  lookup.click();
  assert.deepEqual(opened, ['https://garlicsaves.com/tools/error-lookup?q=NW-102264&platform=all']);
  copy.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(copied[0], /^PS5 error NW-102264: The PS5 stopped Data Transfer/);
  assert.match(copied[0], /\n- Let GarlicTransfer through the firewall/);
  assert.equal(copy.textContent, 'Copied');
  ok.click();
  assert.equal(await closed, true);
  assert.equal(document.querySelector('.ps5-error-dialog'), null);
  const user = errors.resultError(0x11);
  errors.show(user, { document });
  assert.equal(document.querySelector('.ps5-error-screen'), null, 'no "On the PS5" line when the PS5 shows nothing known');
  assert.equal(document.querySelector('.ps5-error-lookup'), null, 'no lookup for a Data Transfer result');
  dom.window.close();
});

test('the GarlicSaves lookup link is only for codes the PS5 shows', () => {
  assert.equal(errors.lookupUrl('ce-30001-4'), 'https://garlicsaves.com/tools/error-lookup?q=CE-30001-4&platform=all');
  assert.equal(errors.lookupUrl('NW-102264'), 'https://garlicsaves.com/tools/error-lookup?q=NW-102264&platform=all');
  assert.equal(errors.lookupUrl('Data Transfer result 0x11'), '');
  assert.equal(errors.lookupUrl(''), '');
  assert.match(errors.text(errors.screenCode('CE-30001-4')), /Lookup: https:\/\/garlicsaves\.com\/tools\/error-lookup\?q=CE-30001-4&platform=all$/);
});

test('the lookup button opens the code through the main process when no opener is given', () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const asked = [];
  global.window = dom.window;
  dom.window.saveTransfer = { openErrorLookup: async code => { asked.push(code); } };
  try {
    delete require.cache[require.resolve('../dist/ui/ps5_errors.js')];
    const fresh = require('../dist/ui/ps5_errors.js');
    fresh.show(fresh.screenCode('CE-30001-4'), { document: dom.window.document });
    dom.window.document.querySelector('.ps5-error-lookup').click();
    assert.deepEqual(asked, ['CE-30001-4']);
  } finally {
    delete global.window;
    delete require.cache[require.resolve('../dist/ui/ps5_errors.js')];
  }
  dom.window.close();
});
