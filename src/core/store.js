'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { CatalogWriter, PreviousCatalog, open } = require('./db');

/**
 * Persists drive catalogs on disk:
 *   <dataDir>/drives.json            summaries of every catalogued drive
 *   <dataDir>/catalogs/<id>.db       SQLite catalog of one drive (see db.js)
 *   <dataDir>/thumbs/<id>/<key>.jpg  offline previews
 * Older versions stored catalogs as <id>.json.gz or <id>.ndjson.gz; migrateLegacy() converts them.
 */
class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    this.catDir = path.join(dataDir, 'catalogs');
    this.thumbDir = path.join(dataDir, 'thumbs');
    fs.mkdirSync(this.catDir, { recursive: true });
    fs.mkdirSync(this.thumbDir, { recursive: true });
    this.indexFile = path.join(dataDir, 'drives.json');
    this.drives = this._readIndex();
  }

  _readIndex() {
    try {
      return JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
    } catch {
      return [];
    }
  }

  _writeIndex() {
    const tmp = this.indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.drives, null, 2));
    fs.renameSync(tmp, this.indexFile);
  }

  newId() {
    return crypto.randomBytes(8).toString('hex');
  }

  listDrives() {
    return this.drives.slice();
  }

  getDrive(id) {
    return this.drives.find((d) => d.id === id) || null;
  }

  updateDrive(id, patch) {
    const d = this.getDrive(id);
    if (!d) throw new Error('Unknown drive');
    Object.assign(d, patch);
    this._writeIndex();
    return d;
  }

  catalogFile(id) {
    return path.join(this.catDir, `${id}.db`);
  }

  legacyFiles(id) {
    return [path.join(this.catDir, `${id}.ndjson.gz`), path.join(this.catDir, `${id}.json.gz`)];
  }

  hasCatalog(id) {
    return fs.existsSync(this.catalogFile(id));
  }

  thumbsFor(id) {
    return path.join(this.thumbDir, id);
  }

  thumbPath(id, key) {
    return path.join(this.thumbDir, id, `${key}.jpg`);
  }

  /** Start writing a new catalog for `id`. Call writer.commit() (or abort()) and then finishCatalog(). */
  beginCatalog(id) {
    return new CatalogWriter(this.catalogFile(id));
  }

  /** After a catalog was committed: clean up previews, record the drive summary. */
  async finishCatalog(drive, { prune = true } = {}) {
    for (const f of this.legacyFiles(drive.id)) fs.rmSync(f, { force: true });
    if (prune) this._pruneThumbs(drive.id);
    drive.thumbBytes = await this._measureThumbs(drive.id);
    const i = this.drives.findIndex((d) => d.id === drive.id);
    if (i >= 0) this.drives[i] = drive;
    else this.drives.push(drive);
    this._writeIndex();
    return drive;
  }

  /** The current catalog of a drive, for reusing metadata during a rescan (or null). */
  openPrevious(id) {
    if (!this.hasCatalog(id)) return null;
    try {
      return new PreviousCatalog(this.catalogFile(id));
    } catch {
      return null;
    }
  }

  /** Delete previews that the catalog no longer references. */
  _pruneThumbs(id) {
    const dir = this.thumbsFor(id);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    if (!names.length) return;
    if (!this.hasCatalog(id)) {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    }
    const db = open(this.catalogFile(id));
    try {
      const has = db.prepare('SELECT 1 FROM files WHERE t = ? LIMIT 1');
      for (const n of names) {
        if (!n.endsWith('.jpg') || !has.get(n.slice(0, -4))) fs.rmSync(path.join(dir, n), { force: true });
      }
    } finally {
      db.close();
    }
  }

  async _measureThumbs(id) {
    const dir = this.thumbsFor(id);
    let names;
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      return 0;
    }
    let total = 0;
    for (let i = 0; i < names.length; i += 256) {
      const sizes = await Promise.all(names.slice(i, i + 256).map((n) => fs.promises.stat(path.join(dir, n)).then((st) => st.size, () => 0)));
      for (const sz of sizes) total += sz;
    }
    return total;
  }

  /**
   * Drop stored previews and/or metadata from a catalog without rescanning
   * (used when a drive's settings turn them off). Returns bytes of previews freed.
   * The caller must make sure no other connection is writing to this catalog.
   */
  async stripCatalog(id, opts) {
    if (!this.hasCatalog(id)) return 0;
    const before = this.thumbBytes(id);
    this.stripCatalogFiles(id, opts);
    const after = await this.refreshThumbBytes(id);
    return opts.previews ? Math.max(0, before - after) : 0;
  }

  /** The slow part of stripCatalog: rewrite the database and delete previews (run off the main thread). */
  stripCatalogFiles(id, { previews = false, metadata = false }) {
    if (!this.hasCatalog(id)) return;
    const db = open(this.catalogFile(id), { readOnly: false });
    try {
      if (previews) db.exec('UPDATE files SET t = NULL, tr = NULL WHERE t IS NOT NULL');
      if (metadata) {
        const { XCOLS } = require('./db');
        db.exec(`UPDATE files SET ${XCOLS.map((c) => `${c} = NULL`).join(', ')}`);
      }
      db.exec('VACUUM');
    } finally {
      db.close();
    }
    if (previews) this._pruneThumbs(id);
  }

  /** Re-measure a drive's previews and save the figure. Returns the new size. */
  async refreshThumbBytes(id) {
    const d = this.getDrive(id);
    if (!d) return 0;
    d.thumbBytes = await this._measureThumbs(id);
    this._writeIndex();
    return d.thumbBytes;
  }

  /** Bytes of previews stored for a drive (measured when it was last saved). */
  thumbBytes(id) {
    const d = this.getDrive(id);
    return (d && d.thumbBytes) || 0;
  }

  /** Bytes the catalog itself uses on disk. */
  catalogBytes(id) {
    for (const f of [this.catalogFile(id), ...this.legacyFiles(id)]) {
      try {
        return fs.statSync(f).size;
      } catch { /* try next */ }
    }
    return 0;
  }

  /** Drives whose catalog is still in an older format. */
  legacyDrives() {
    return this.drives.filter((d) => !this.hasCatalog(d.id) && this.legacyFiles(d.id).some((f) => fs.existsSync(f)));
  }

  /** Convert catalogs from older versions into databases. Safe to run every launch. */
  async migrateLegacy(onProgress = () => {}, onError = (d, e) => console.error(`Couldn't convert catalog for ${d.name}:`, e)) {
    const todo = this.legacyDrives();
    for (let i = 0; i < todo.length; i++) {
      const d = todo[i];
      onProgress({ drive: d.name, index: i, total: todo.length });
      const w = this.beginCatalog(d.id);
      try {
        await readLegacy(this.legacyFiles(d.id), {
          dir: (p) => w.addDir(p),
          file: (f) => w.addFile(f),
          error: (e) => w.addError(e),
        });
        w.addDir('');
        w.commit({ migrated: true });
      } catch (e) {
        w.abort();
        onError(d, e);
        continue;
      }
      await this.finishCatalog(d);
    }
    return todo.length;
  }

  removeDrive(id) {
    this.drives = this.drives.filter((d) => d.id !== id);
    this._writeIndex();
    fs.rmSync(this.catalogFile(id), { force: true });
    for (const f of this.legacyFiles(id)) fs.rmSync(f, { force: true });
    fs.rmSync(this.thumbsFor(id), { recursive: true, force: true });
  }
}

/** Stream an old-format catalog (v2 NDJSON or v1 single JSON document) into a sink. */
async function readLegacy([ndjson, json], sink) {
  if (fs.existsSync(ndjson)) {
    let first = true;
    await readLines(ndjson, (line) => {
      if (first) { first = false; return; } // header
      const v = JSON.parse(line);
      if (typeof v === 'string') sink.dir(v);
      else if (v.error !== undefined) sink.error(v);
      else sink.file(v);
    });
    return;
  }
  const body = JSON.parse(zlib.gunzipSync(fs.readFileSync(json)).toString('utf8'));
  for (const d of body.dirs || []) sink.dir(d);
  for (const f of body.files || []) sink.file(f);
  for (const e of body.errors || []) sink.error(e);
}

/** Call `onLine` for every line of a gzip file. */
function readLines(file, onLine) {
  return new Promise((resolve, reject) => {
    const input = fs.createReadStream(file);
    const gunzip = zlib.createGunzip();
    let rest = '';
    input.on('error', reject);
    gunzip.on('error', reject);
    gunzip.setEncoding('utf8');
    gunzip.on('data', (text) => {
      const parts = (rest + text).split('\n');
      rest = parts.pop();
      try {
        for (const line of parts) if (line) onLine(line);
      } catch (e) {
        input.destroy();
        reject(e);
      }
    });
    gunzip.on('end', () => {
      try {
        if (rest) onLine(rest);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
    input.pipe(gunzip);
  });
}

module.exports = { Store };
