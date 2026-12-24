const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../electron/guided_mode.js');

function fixture() {
  const ids = new Map();
  const element = () => ({
    children: [], hidden: false, disabled: false, textContent: '',
    classList: { toggle() {} },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(_name, fn) { this.clicked = fn; },
    click() { if (!this.disabled) return this.clicked?.(); },
  });
  const doc = {
    getElementById(id) { if (!ids.has(id)) ids.set(id, element()); return ids.get(id); },
    createElement: element,
  };
  const $ = id => doc.getElementById(id);
  return { doc, $ };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('guided page only enables PS5 upload after a verified backup and prepared replacement', async () => {
  const { doc, $ } = fixture();
  const events = [];
  const user = { id: 'aabbccdd', name: 'Test user', accountId: '0102030405060708' };
  const selected = { id: 3, owner: user.id, kind: 'save', title: 'PPSA12345', name: 'Test title' };
  const otherAccount = { id: 4, owner: 'missing', kind: 'save', title: 'PPSA54321' };
  const api = {
    guidedBegin: async () => ({ id: 'test-session', root: 'backup' }),
    guidedCatalog: async title => { assert.equal(title, selected.title); return [{ id: 7, title: 'Community', description: 'Example', score: 1 }]; },
    guidedBackup: async (_id, data) => { assert.equal(data.libraryEntryId, 100); events.push('verified'); },
    guidedPrepare: async (_id, entryId) => { assert.equal(entryId, 7); events.push('prepared'); },
  };
  const actions = {
    authorized: () => true, busy: () => false, consoles: () => [],
    target: () => ({ hostId: 'AABBCCDDEEFF', pairing: 'paired' }),
    browse: async () => { events.push('browse'); return true; },
    download: async ids => { assert.deepEqual(ids, [3]); events.push('download'); return true; },
    finish: async () => { events.push('finish'); },
    confirm: async () => true,
    upload: async () => { events.push('upload'); },
  };
  const view = create({ document: doc, api, actions });
  view.render();
  $('guidedPair').click(); await tick();
  view.handle({ type: 'entries', entries: [selected, otherAccount], users: [user] });
  view.handle({ type: 'ready', users: [user] });
  assert.equal($('guidedGameList').children.length, 1);
  assert.equal($('guidedUpload').disabled, true);
  $('guidedGameList').children[0].click(); await tick();
  $('guidedMatchList').children[0].click();
  $('guidedBackup').click(); await tick();
  view.handle({ type: 'downloaded', entryIds: [3] });
  view.handle({ type: 'entries', entries: [{ ...selected, libraryEntryId: 100 }], users: [user] });
  view.handle({ type: 'ready' }); await tick();
  assert.deepEqual(events, ['browse', 'download', 'verified', 'finish']);
  assert.equal($('guidedUpload').disabled, true);
  view.handle({ type: 'done' }); await tick();
  assert.equal($('guidedUpload').disabled, false);
  $('guidedUpload').click(); await tick();
  assert.deepEqual(events, ['browse', 'download', 'verified', 'finish', 'prepared', 'upload']);
  view.handle({ type: 'done' });
  assert.equal($('guidedUpload').hidden, true);
});
