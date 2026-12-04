const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Function = Private Temporary Folder
async function privateDirectory(directory, uid) {
  try { await fs.mkdir(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await fs.lstat(directory);
  const wrongAccess = uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0);
  if (!stat.isDirectory() || stat.isSymbolicLink() || wrongAccess) {
    throw new Error('The temporary save folder is not a private directory owned by this user.');
  }
}

// Function = Temporary Folders
class SaveTemps {
  constructor(root) {
    this.root = path.resolve(root);
    this.records = new Map();
    this.closed = false;
    this.closeTask = null;
  }

  // Function = System Temporary Store
  static system(base) {
    const uid = process.geteuid?.();
    const store = new this(path.join(base, uid === undefined ? 'GarlicTransfer' : `GarlicTransfer-${uid}`, 'save-editor'));
    store.systemBase = path.resolve(base);
    store.systemUid = uid;
    return store;
  }

  // Function = Prepare Temporary Root
  async prepareRoot() {
    if (!this.systemBase) {
      await fs.mkdir(this.root, { recursive: true });
      return fs.realpath(this.root);
    }
    await fs.mkdir(this.systemBase, { recursive: true, mode: 0o700 });
    const base = await fs.realpath(this.systemBase);
    const directory = path.join(base, path.basename(path.dirname(this.root)));
    await privateDirectory(directory, this.systemUid);
    const root = path.join(directory, 'save-editor');
    await privateDirectory(root, this.systemUid);
    return root;
  }

  // Function = Temporary Creation
  async create(prefix = 'upload-') {
    if (this.closed) throw new Error('The temporary save store has been closed.');
    const parent = await this.prepareRoot();
    const directory = await fs.mkdtemp(path.join(parent, prefix));
    const identity = await fs.lstat(directory, { bigint: true });
    const id = randomUUID();
    this.records.set(id, { id, directory, parent, dev: identity.dev, ino: identity.ino, uses: 0, released: false });
    if (this.closed) {
      await this.release(id);
      throw new Error('The temporary save store has been closed.');
    }
    return { id, directory };
  }

  // Function = Temporary Use
  use(selected) {
    if (this.closed) throw new Error('The temporary save store has been closed.');
    const target = selected ? path.resolve(selected) : '';
    const records = [...this.records.values()].filter(record => target === record.directory || target.startsWith(record.directory + path.sep));
    for (const record of records) {
      if (record.released) throw new Error('The temporary save workspace has already been closed.');
      record.uses++;
    }
    let retained = true;
    return async () => {
      if (!retained) return;
      retained = false;
      for (const record of records) {
        record.uses--;
        if (record.released && !record.uses) await this.remove(record);
      }
    };
  }

  // Function = Temporary Release
  async release(id) {
    const record = typeof id === 'string' ? this.records.get(id) : null;
    if (!record) return false;
    record.released = true;
    if (record.uses) return false;
    await this.remove(record);
    return true;
  }

  // Function = Temporary Shutdown
  async close() {
    this.closed = true;
    if (!this.closeTask) {
      this.closeTask = Promise.allSettled([...this.records.keys()].map(id => this.release(id)))
        .then(results => {
          const failure = results.find(result => result.status === 'rejected');
          if (failure) throw failure.reason;
        }).finally(() => { this.closeTask = null; });
    }
    await this.closeTask;
  }

  // Function = Temporary Removal
  async remove(record) {
    if (record.removing) return record.removing;
    record.removing = (async () => {
      try {
        if ((await fs.realpath(record.parent)) !== record.parent) throw new Error('The temporary folder location has changed.');
        const stat = await fs.lstat(record.directory, { bigint: true });
        if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== record.dev || stat.ino !== record.ino ||
            await fs.realpath(record.directory) !== record.directory) {
          throw new Error('The temporary save folder has changed.');
        }
        await fs.rm(record.directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      this.records.delete(record.id);
    })();
    try {
      await record.removing;
    } finally {
      record.removing = null;
    }
  }
}

module.exports = { SaveTemps };
