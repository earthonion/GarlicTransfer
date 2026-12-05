const assert = require('node:assert/strict');
const test = require('node:test');
const { deflateRawSync } = require('node:zlib');
const { askSaveAssistant } = require('../electron/save_assistant.cjs');
const { readWildsInventory } = require('../electron/wilds_inventory.cjs');

test('Wilds inventory decodes separate stacks and ignores slot padding', async () => {
  const stack = [2, 0xc344ffc4, 0xddf90b11, 6, 2, 0xffff0003, 0x620075e0, 5, 2, 0xbeef0009];
  const array = (field, entries) => [field, 0xffffffff, 17, 8, entries.length, 1, ...entries.flat()];
  const words = [0, 3, 0x827fccdc, 118, 0xd32f821c, 0x69dbae94, 4, 1, 1,
    0xa616d4d9, 17, 16, 0xa1d55147,
    ...array(0xf60b0dac, [stack]), ...array(0xf029351c, []), ...array(0xc86b01b6, [stack]), ...Array(10).fill(0)];
  const raw = Buffer.alloc(words.length * 4);
  words.forEach((word, index) => raw.writeUInt32LE(word, index * 4));
  const payload = deflateRawSync(raw);
  const header = Buffer.alloc(40);
  header.write('DSSS');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(8, 8);
  header.writeUInt32LE(payload.length, 28);
  header.writeBigUInt64LE(BigInt(raw.length), 32);
  const rows = await readWildsInventory(Buffer.concat([header, payload]));
  assert.deepEqual(rows.map(({ location, item, amount }) => [location, item, amount]), [
    ['Item Pouch', 'Mega Potion', 9], ['Item Box', 'Mega Potion', 9],
  ]);
  await assert.rejects(readWildsInventory(Buffer.alloc(20)), /supported/);
});

test('assistant supplies a game-agnostic file sample to the local Ollama endpoint', async context => {
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(options.redirect, 'error');
    const request = JSON.parse(options.body);
    assert.equal(request.model, 'qwen2.5:3b');
    assert.equal(request.stream, false);
    assert.deepEqual(JSON.parse(request.messages[1].content), {
      question: 'What format is this?', game: 'Another Game', filename: 'my-save.bin',
      fileBytes: 10240, sampledBytes: 3, offset: 0, sample: { encoding: 'hex', value: '002aff' },
    });
    return { ok: true, json: async () => ({ message: { content: 'Example answer' } }) };
  });
  assert.equal(await askSaveAssistant({
    question: 'What format is this?', game: 'Another Game', filename: 'my-save.bin',
    size: 10240, bytes: Buffer.from([0, 42, 255]),
  }), 'Example answer');
});
