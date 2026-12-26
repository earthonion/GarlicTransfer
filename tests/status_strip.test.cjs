// The strip at the top of the pages (status_strip.js): what it says for the
// events of a transfer and of a GarlicSaves job.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { create, size, duration } = require('../dist/ui/status_strip.js');

function strip(t) {
  const { window } = new JSDOM('<div class="main"><div class="status-bar"><div class="status-content"><p id="status">Ready.</p></div></div></div>');
  let time = 1000;
  const view = create({ document: window.document, now: () => time });
  t.after(() => { view.stop(); window.close(); });
  const text = name => view.box.querySelector(`.status-strip-${name}`).textContent;
  return { ...view, window, wait: ms => { time += ms; }, read: () => [view.box.dataset.state, text('operation'), text('stage'), text('meta')], text };
}

test('an upload shows the file, its progress, the speed and the time left', t => {
  const s = strip(t);
  assert.deepEqual(s.read(), ['idle', 'Ready', 'Ready.', '']);
  s.transfer({ type: 'log', message: '[data] GFP5 id=7 type=2 path=/user/home/1/sdimg_SAVE size=10485760' });
  s.wait(2000);
  s.transfer({ type: 'log', message: '[data] GFP5 chunk id=7 offset=5242880 bytes=1024' });
  assert.deepEqual(s.read(), ['active', 'Upload to PS5', 'Sending to the PS5 · sdimg_SAVE', '50% · 5.0 MB / 10.0 MB · 2.5 MB/s · 2 s left']);
  assert.equal(s.box.dataset.mode, 'determinate');
  s.transfer({ type: 'log', message: '[data] GFP5 file complete id=7 bytes=10485760' });
  assert.equal(s.text('stage'), 'Waiting for the PS5 to finish');
  assert.equal(s.box.dataset.mode, 'indeterminate');
  s.wait(3000);
  s.transfer({ type: 'done', message: 'Save upload completed.' });
  assert.deepEqual(s.read(), ['done', 'Upload to PS5', 'Save upload completed.', '5 s']);
});

test('a GarlicSaves job goes from the queue to the result', t => {
  const s = strip(t);
  s.saveJob({ type: 'status', message: 'Preparing decrypt…' });
  s.saveJob({ type: 'progress', phase: 'upload', done: 1048576, total: 4194304 });
  s.saveJob({ type: 'status', message: 'Uploading the save: 1 of 4 MB' });
  assert.deepEqual(s.read().slice(0, 4), ['active', 'Decrypt', 'Uploading to GarlicSaves', '25% · 1.0 MB / 4.0 MB']);
  s.saveJob({ type: 'status', message: 'decrypt: queued at position 3 of 8, about 2 min left' });
  assert.equal(s.text('stage'), 'In the queue: 3 of 8');
  s.saveJob({ type: 'status', message: 'decrypt: running' });
  s.wait(61000);
  s.saveJob({ type: 'status', message: 'decrypt: running for 1 min' });
  assert.deepEqual(s.read(), ['active', 'Decrypt', 'Running on a volunteer PS5', '1 min 1 s']);
  // The lines of the page do not hide the job.
  s.page('Save library refreshed.');
  assert.equal(s.text('stage'), 'Running on a volunteer PS5');
  s.saveJob({ type: 'status', message: 'Save 2 of 3: SLOT — encrypt: running' });
  assert.equal(s.text('stage'), 'Running on a volunteer PS5 · Save 2 of 3');
  s.saveJob({ type: 'error', message: 'GarlicSaves returned HTTP 500.' });
  assert.deepEqual(s.read().slice(0, 3), ['error', 'Encrypt', 'GarlicSaves returned HTTP 500.']);
  assert.equal(s.box.querySelector('button').hidden, false);
});

test('a canceled transfer, then the messages of the page', t => {
  const s = strip(t);
  s.transfer({ type: 'pairingStarted' });
  assert.deepEqual(s.read().slice(0, 3), ['active', 'Pairing', 'Waiting for the PS5 to pair']);
  s.transfer({ type: 'status', message: 'Transfer stopped.' });
  s.transfer({ type: 'canceled', message: 'Transfer stopped.' });
  assert.deepEqual(s.read().slice(0, 3), ['canceled', 'Pairing', 'Transfer stopped.']);
  s.page('Transfer stopped.');
  assert.equal(s.box.dataset.state, 'canceled');
  s.wait(5000);
  s.page('Looking for consoles…');
  assert.deepEqual(s.read().slice(0, 3), ['active', 'Working', 'Looking for consoles']);
  s.page('No consoles found.');
  assert.deepEqual(s.read().slice(0, 3), ['idle', 'Ready', 'No consoles found.']);
});

test('sizes and durations are short', () => {
  assert.deepEqual([size(0), size(1536), size(3 * 1024 ** 3)], ['0 B', '1.5 KB', '3.00 GB']);
  assert.deepEqual([duration(5), duration(65), duration(3700)], ['5 s', '1 min 5 s', '1 h 1 min']);
});
