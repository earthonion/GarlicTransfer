const { inflateRaw } = require('node:zlib');
const { promisify } = require('node:util');
const names = require('./wilds_items.json');

const inflate = promisify(inflateRaw);
const MAX_BYTES = 64 * 1024 * 1024;
const POUCH = 0xf60b0dac;

async function readWildsInventory(file) {
  if (file.length < 40 || file.toString('ascii', 0, 4) !== 'DSSS' ||
      file.readUInt32LE(4) !== 2 || file.readUInt32LE(8) !== 8) {
    throw new Error('This file is not a supported decrypted Monster Hunter Wilds PS5 save.');
  }
  const packed = file.readUInt32LE(28);
  const size = file.readBigUInt64LE(32);
  if (!packed || packed > file.length - 40 || size < 40n || size > BigInt(MAX_BYTES)) {
    throw new Error('The Wilds save has an unsupported size.');
  }
  const data = await inflate(file.subarray(40, 40 + packed), { maxOutputLength: Number(size) });
  const u = offset => data.readUInt32LE(offset);
  if (data.length !== Number(size) || u(8) !== 0x827fccdc) {
    throw new Error('The file does not contain a supported Wilds hunter save.');
  }

  const rows = [];
  let hunter = 0, inventories = 0, active = false, loadout = 0;
  function array(position, field, location) {
    if (position > data.length - 24 || u(position) !== field || u(position + 4) !== 0xffffffff ||
        u(position + 8) !== 17 || u(position + 12) !== 8 || u(position + 20) !== 1) {
      throw new Error(`Unsupported layout for ${location}.`);
    }
    const count = u(position + 16);
    position += 24;
    if (count > 10000 || position + count * 40 > data.length) throw new Error('Invalid Wilds slot count.');
    for (let slot = 1; slot <= count; slot++, position += 40) {
      if (u(position) !== 2 || u(position + 4) !== 0xc344ffc4 ||
          u(position + 8) !== 0xddf90b11 || u(position + 12) !== 6 || u(position + 16) !== 2 ||
          u(position + 24) !== 0x620075e0 || u(position + 28) !== 5 || u(position + 32) !== 2) {
        throw new Error(`Unsupported layout for slot ${slot} in ${location}.`);
      }
      const id = data.readUInt16LE(position + 20);
      const amount = data.readInt16LE(position + 36);
      if (active && id > 1) rows.push({ hunter, location, slot, id, item: names[id] || `Unknown item (${id})`, amount });
    }
    return position;
  }

  for (let p = 12; p <= data.length - 40; p += 4) {
    const hash = u(p);
    if (hash === 0xd32f821c && u(p + 4) === 0x69dbae94 && u(p + 8) === 4 && u(p + 12) === 1) {
      if (inventories !== hunter) throw new Error('A Wilds hunter inventory could not be located.');
      hunter++;
      active = data[p + 16] !== 0;
      loadout = 0;
    }
    if (!hunter) continue;
    if (hash === 0xa1d55147 && u(p - 12) === 0xa616d4d9 && u(p - 8) === 17) {
      const ammo = array(p + 4, POUCH, 'Item Pouch');
      const box = array(ammo, 0xf029351c, 'Ammo Pouch');
      p = array(box, 0xc86b01b6, 'Item Box') - 4;
      inventories++;
    } else if (active && hash === 0xe7883bb0 && u(p + 4) === 0x98b8134d && u(p + 8) === 15) {
      const length = u(p + 12);
      const end = p + 16 + length * 2;
      if (length > 256 || end > data.length) throw new Error('Invalid Wilds loadout name.');
      const name = data.toString('utf16le', p + 16, end).replace(/\0+$/, '');
      const label = `Loadout ${++loadout}`;
      p = array((end + 3) & ~3, POUCH, name && name !== label ? `${label} · ${name}` : label) - 4;
    }
  }
  if (!hunter || inventories !== hunter) throw new Error('The Wilds inventory layout is unsupported.');
  return rows;
}

module.exports = { readWildsInventory };
