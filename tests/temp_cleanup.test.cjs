const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const nativeFs = require('node:fs');
const vm = require('node:vm');
const { SaveTemps } = require('../electron/save_temps.cjs');

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'garlic-owned-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

// Function = Temporary Store Fixture
function isolatedStore(overrides, runtime = process) {
  const module = { exports: {} }, filename = path.resolve(__dirname, '../electron/save_temps.cjs');
  vm.runInNewContext(nativeFs.readFileSync(filename, 'utf8'), { module, process: runtime,
    require: name => name === 'node:fs/promises' ? { ...fs, ...overrides } : require(name) }, { filename });
  return module.exports.SaveTemps;
}

test('temporary release accepts only owned IDs and preserves selected folders and backups', async t => {
  const root = await fixture(t);
  const temps = new SaveTemps(path.join(root, 'temporary'));
  const selected = path.join(root, 'user-files');
  await fs.mkdir(selected);
  await fs.writeFile(path.join(selected, 'save.dat'), 'user save');
  const owned = await temps.create();
  await fs.writeFile(path.join(owned.directory, 'input.zip'), 'input');
  assert.equal(await temps.release(selected), false);
  assert.equal(await temps.release(owned.directory), false);
  assert.equal(await temps.release(owned.id), true);
  assert.equal(await temps.release(owned.id), false);
  assert.equal(await fs.readFile(path.join(selected, 'save.dat'), 'utf8'), 'user save');
});

test('closing an owned workspace defers deletion until its active job releases it', async t => {
  const root = await fixture(t);
  const temps = new SaveTemps(path.join(root, 'temporary'));
  const owned = await temps.create();
  const workspace = path.join(owned.directory, 'workspace');
  await fs.mkdir(workspace);
  const releaseUse = temps.use(workspace);
  assert.equal(await temps.release(owned.id), false);
  assert.equal((await fs.stat(workspace)).isDirectory(), true);
  assert.throws(() => temps.use(workspace), /already been closed/);
  await releaseUse();
  await assert.rejects(fs.access(owned.directory), { code: 'ENOENT' });
});

test('store shutdown removes its idle folders while preserving another store and user exports', async t => {
  const root = await fixture(t), shared = path.join(root, 'temporary');
  const first = new SaveTemps(shared), second = new SaveTemps(shared);
  const owned = await first.create(), other = await second.create();
  await fs.writeFile(path.join(shared, 'user-export.zip'), 'export');
  await first.close();
  await assert.rejects(fs.access(owned.directory), { code: 'ENOENT' });
  assert.equal((await fs.stat(other.directory)).isDirectory(), true);
  assert.equal(await fs.readFile(path.join(shared, 'user-export.zip'), 'utf8'), 'export');
  await assert.rejects(first.create(), /closed/);
  assert.throws(() => first.use(other.directory), /closed/);
  await first.close(); await second.close();
});

test('store shutdown does not wait for an open export lease and cleans it after the copy finishes', async t => {
  const root = await fixture(t), temps = new SaveTemps(path.join(root, 'temporary'));
  const owned = await temps.create(), file = path.join(owned.directory, 'decrypted.zip');
  await fs.writeFile(file, 'decrypted archive');
  const release = temps.use(file);
  await temps.close();
  assert.equal(await fs.readFile(file, 'utf8'), 'decrypted archive');
  const output = path.join(root, 'exported.zip'); await fs.copyFile(file, output);
  await release();
  await assert.rejects(fs.access(owned.directory), { code: 'ENOENT' });
  assert.equal(await fs.readFile(output, 'utf8'), 'decrypted archive');
});

test('failed shutdown cleanup retains ownership and can be retried', async t => {
  const root = await fixture(t); let blocked = true;
  const Store = isolatedStore({ rm: async (...arguments_) => {
    if (blocked) throw Object.assign(new Error('Synthetic file lock'), { code: 'EPERM' });
    return fs.rm(...arguments_);
  } });
  const temps = new Store(path.join(root, 'temporary')), owned = await temps.create();
  await assert.rejects(temps.close(), /Synthetic file lock/);
  assert.equal(temps.records.has(owned.id), true);
  assert.equal((await fs.stat(owned.directory)).isDirectory(), true);
  blocked = false; await temps.close();
  assert.equal(temps.records.size, 0);
  await assert.rejects(fs.access(owned.directory), { code: 'ENOENT' });
});

test('shutdown finishes other idle deletions before reporting a locked folder', async t => {
  const root = await fixture(t);
  let locked, held, deleting, blocking, resume;
  const blocked = new Promise(resolve => { blocking = resolve; });
  const started = new Promise(resolve => { deleting = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const Store = isolatedStore({ rm: async (directory, options) => {
    if (directory === locked) {
      blocking();
      throw Object.assign(new Error('Synthetic file lock'), { code: 'EPERM' });
    }
    if (directory === held) { deleting(); await gate; }
    return fs.rm(directory, options);
  } });
  const temps = new Store(path.join(root, 'temporary'));
  const first = await temps.create(), second = await temps.create();
  locked = first.directory; held = second.directory;
  let reported = false;
  const closing = assert.rejects(temps.close(), /Synthetic file lock/).then(() => { reported = true; });
  try {
    await Promise.all([started, blocked]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reported, false);
  } finally { resume(); await closing; }
  assert.equal(temps.records.has(first.id), true);
  assert.equal(temps.records.has(second.id), false);
  locked = undefined;
  await temps.close();
});

test('a temporary creation already in flight is removed if shutdown wins the race', async t => {
  const root = await fixture(t); let resume, created;
  const started = new Promise(resolve => { created = resolve; });
  const Store = isolatedStore({ mkdtemp: async (...arguments_) => {
    const directory = await fs.mkdtemp(...arguments_);
    await new Promise(resolve => { resume = resolve; created(directory); });
    return directory;
  } });
  const temps = new Store(path.join(root, 'temporary'));
  const creation = temps.create(), directory = await started;
  await temps.close(); resume();
  await assert.rejects(creation, /closed/);
  assert.equal(temps.records.size, 0);
  await assert.rejects(fs.access(directory), { code: 'ENOENT' });
});

test('shutdown refuses a replaced workspace link and preserves its external target', async t => {
  const root = await fixture(t), temps = new SaveTemps(path.join(root, 'temporary'));
  const owned = await temps.create(), displaced = owned.directory + '-original', external = path.join(root, 'user-files');
  await fs.mkdir(external); await fs.writeFile(path.join(external, 'keep.dat'), 'original');
  await fs.rename(owned.directory, displaced);
  try { await fs.symlink(external, owned.directory, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('Symbolic links are not available.'); return; }
    throw error;
  }
  await assert.rejects(temps.close(), /folder has changed/);
  assert.equal(await fs.readFile(path.join(external, 'keep.dat'), 'utf8'), 'original');
  await fs.unlink(owned.directory); await fs.rename(displaced, owned.directory);
  await temps.close();
  assert.equal(await fs.readFile(path.join(external, 'keep.dat'), 'utf8'), 'original');
});

test('system temp keeps the Windows layout and separates POSIX users', async t => {
  const base = await fixture(t);
  assert.equal(isolatedStore({}, {}).system(base).root, path.join(base, 'GarlicTransfer', 'save-editor'));
  for (const uid of [501, 502]) {
    assert.equal(isolatedStore({}, { geteuid: () => uid }).system(base).root,
      path.join(base, `GarlicTransfer-${uid}`, 'save-editor'));
  }
});

test('system temp refuses links at both app-managed levels', async t => {
  const base = await fixture(t), external = path.join(base, 'user-files');
  await fs.mkdir(external); await fs.writeFile(path.join(external, 'keep.dat'), 'original');
  const store = SaveTemps.system(base), app = path.dirname(store.root);
  for (const directory of [app, store.root]) {
    try { await fs.symlink(external, directory, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('Symbolic links are not available.'); return; }
      throw error;
    }
    await assert.rejects(store.create(), /private directory/);
    assert.deepEqual(await fs.readdir(external), ['keep.dat']);
    await fs.unlink(directory);
    await fs.mkdir(directory, { mode: 0o700 });
  }
  await store.close();
});

test('POSIX system temp requires owner-only access on both managed folders', { skip: process.platform === 'win32' }, async t => {
  const base = await fixture(t), store = SaveTemps.system(base), app = path.dirname(store.root);
  const owned = await store.create();
  for (const directory of [app, store.root]) {
    const stat = await fs.lstat(directory);
    assert.equal(stat.uid, process.geteuid());
    assert.equal(stat.mode & 0o777, 0o700);
    await fs.chmod(directory, 0o755);
    await assert.rejects(store.create(), /private directory/);
    await fs.chmod(directory, 0o700);
    const Foreign = isolatedStore({ lstat: async name => {
      const info = await fs.lstat(name);
      if (name === directory) info.uid++;
      return info;
    } });
    await assert.rejects(Foreign.system(base).create(), /private directory/);
    assert.deepEqual(await fs.readdir(store.root), [path.basename(owned.directory)]);
  }
  await store.close();
});

test('shutdown preserves an unrelated directory moved into an owned workspace path', async t => {
  const base = await fixture(t), store = SaveTemps.system(base), owned = await store.create();
  const displaced = owned.directory + '-original';
  await fs.rename(owned.directory, displaced);
  await fs.mkdir(owned.directory); await fs.writeFile(path.join(owned.directory, 'export.dat'), 'keep');
  await assert.rejects(store.close(), /folder has changed/);
  assert.equal(await fs.readFile(path.join(owned.directory, 'export.dat'), 'utf8'), 'keep');
  await fs.rename(owned.directory, path.join(base, 'original-exports'));
  await fs.rename(displaced, owned.directory); await store.close();
});
