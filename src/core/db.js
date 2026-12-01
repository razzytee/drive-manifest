'use strict';
// One SQLite database per catalogued drive. Nothing about a catalog is held in memory,
// so a drive can have any number of files.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { cameraAlias } = require('./cameras');

const SCHEMA_VERSION = 3;

// Photo/video metadata is stored in real columns so it can be filtered in SQL.
const XCOLS = ['make', 'model', 'lens', 'date', 'iso', 'f', 'exp', 'fl', 'w', 'h', 'lat', 'lon', 'o', 'dur', 'fps', 'codec'];

const SCHEMA = `
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
CREATE TABLE files (
  dir TEXT NOT NULL, n TEXT NOT NULL, ext TEXT, k TEXT NOT NULL, s INTEGER NOT NULL, m INTEGER, c INTEGER,
  t TEXT, tr INTEGER,
  make TEXT, model TEXT, lens TEXT, date INTEGER, iso REAL, f REAL, exp REAL, fl REAL, w INTEGER, h INTEGER,
  lat REAL, lon REAL, o INTEGER, dur REAL, fps REAL, codec TEXT
);
CREATE TABLE dirs (
  path TEXT PRIMARY KEY, parent TEXT, name TEXT NOT NULL, depth INTEGER NOT NULL,
  tb INTEGER NOT NULL DEFAULT 0, tc INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE errors (p TEXT, error TEXT);
`;

// Built after the bulk insert, which is much faster than maintaining them row by row.
const INDEXES = `
CREATE INDEX files_dir_n ON files (dir, n);
CREATE INDEX files_name_size ON files (n COLLATE NOCASE, s);
CREATE INDEX files_thumb ON files (t) WHERE t IS NOT NULL;
CREATE INDEX dirs_parent ON dirs (parent, name COLLATE NOCASE);
CREATE INDEX dirs_depth ON dirs (depth);
`;

function splitPath(p) {
  const i = p.lastIndexOf('/');
  return i < 0 ? ['', p] : [p.slice(0, i), p.slice(i + 1)];
}

function extOf(n) {
  const i = n.lastIndexOf('.');
  return i > 0 ? n.slice(i + 1).toLowerCase() : null;
}

const nul = (v) => (v === undefined ? null : v);

/** Turn a files row back into the file object the rest of the app uses. */
function rowToFile(r) {
  const f = { p: r.dir ? `${r.dir}/${r.n}` : r.n, n: r.n, s: r.s, m: r.m, k: r.k };
  if (r.c != null) f.c = r.c;
  if (r.t) f.t = r.t;
  if (r.tr) f.tr = r.tr;
  let x = null;
  for (const c of XCOLS) {
    if (r[c] != null) (x ||= {})[c] = r[c];
  }
  if (x) {
    const alias = cameraAlias(x.model);
    if (alias) x.alias = alias;
    f.x = x;
  }
  return f;
}

function open(file, { readOnly = true } = {}) {
  const db = new DatabaseSync(file, { readOnly });
  if (!readOnly) db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/**
 * Builds a catalog database in a temporary file. `commit()` finishes it and moves it into place,
 * so a failed or cancelled scan never touches the previous catalog.
 */
class CatalogWriter {
  constructor(file) {
    this.file = file;
    this.tmp = `${file}.tmp`;
    fs.rmSync(this.tmp, { force: true });
    this.db = new DatabaseSync(this.tmp);
    this.db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = FILE; PRAGMA cache_size = -65536;');
    this.db.exec(SCHEMA);
    this.insFile = this.db.prepare(`INSERT INTO files (dir, n, ext, k, s, m, c, t, tr, ${XCOLS.join(', ')})
      VALUES (${Array(9 + XCOLS.length).fill('?').join(', ')})`);
    this.insDir = this.db.prepare('INSERT OR IGNORE INTO dirs (path, parent, name, depth) VALUES (?, ?, ?, ?)');
    this.insErr = this.db.prepare('INSERT INTO errors (p, error) VALUES (?, ?)');
    this.pending = 0;
    this.db.exec('BEGIN');
  }

  _tick() {
    if (++this.pending >= 5000) {
      this.db.exec('COMMIT; BEGIN');
      this.pending = 0;
    }
  }

  addDir(p) {
    const [parent, name] = splitPath(p);
    this.insDir.run(p, p === '' ? null : parent, p === '' ? '' : name, p === '' ? 0 : p.split('/').length);
    this._tick();
  }

  addFile(f) {
    const [dir, n] = splitPath(f.p);
    const x = f.x || {};
    this.insFile.run(dir, n, extOf(n), f.k, f.s, nul(f.m), nul(f.c), nul(f.t), nul(f.tr), ...XCOLS.map((c) => nul(x[c])));
    this._tick();
  }

  addError(e) {
    this.insErr.run(nul(e.p), nul(e.error));
    this._tick();
  }

  /** Finish: folder totals, indexes, summary. Returns the summary stored in meta. */
  commit(summary = {}) {
    const db = this.db;
    db.exec('COMMIT');
    // Every folder that holds files must exist, even if the scanner didn't report it.
    db.exec(`INSERT OR IGNORE INTO dirs (path, parent, name, depth) SELECT DISTINCT dir, NULL, '', 0 FROM files`);
    db.exec(INDEXES);
    db.exec('BEGIN');
    // Repair parent/name/depth for any folders added above.
    const fix = db.prepare('UPDATE dirs SET parent = ?, name = ?, depth = ? WHERE path = ?');
    for (const r of db.prepare(`SELECT path FROM dirs WHERE path <> '' AND depth = 0`).all()) {
      const [parent, name] = splitPath(r.path);
      fix.run(parent, name, r.path.split('/').length, r.path);
    }
    db.exec(`UPDATE dirs SET tb = a.b, tc = a.c FROM (SELECT dir, sum(s) AS b, count(*) AS c FROM files GROUP BY dir) AS a WHERE dirs.path = a.dir`);
    // Roll folder totals up to their parents, deepest first.
    const maxDepth = db.prepare('SELECT coalesce(max(depth), 0) AS d FROM dirs').get().d;
    const roll = db.prepare(`UPDATE dirs SET tb = tb + x.b, tc = tc + x.c
      FROM (SELECT parent, sum(tb) AS b, sum(tc) AS c FROM dirs WHERE depth = ? GROUP BY parent) AS x WHERE dirs.path = x.parent`);
    for (let d = maxDepth; d >= 1; d--) roll.run(d);
    const setMeta = db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)');
    setMeta.run('version', String(SCHEMA_VERSION));
    setMeta.run('summary', JSON.stringify(summary));
    if (summary.metaVersion) setMeta.run('metaVersion', String(summary.metaVersion));
    db.exec('COMMIT');
    db.exec('ANALYZE');
    db.close();
    fs.renameSync(this.tmp, this.file);
  }

  abort() {
    try {
      this.db.close();
    } catch { /* already closed */ }
    fs.rmSync(this.tmp, { force: true });
  }
}

/** Look up files of an existing catalog by path (used to reuse metadata when rescanning). */
class PreviousCatalog {
  constructor(file) {
    this.db = open(file);
    this.size = this.db.prepare('SELECT count(*) AS c FROM files').get().c;
    this.stmt = this.db.prepare('SELECT * FROM files WHERE dir = ? AND n = ?');
    try {
      const row = this.db.prepare("SELECT v FROM meta WHERE k = 'metaVersion'").get();
      this.metaVersion = row ? Number(row.v) || 1 : 1;
    } catch {
      this.metaVersion = 1;
    }
  }

  get(p) {
    const [dir, n] = splitPath(p);
    const r = this.stmt.get(dir, n);
    return r ? rowToFile(r) : undefined;
  }

  close() {
    this.db.close();
  }
}

module.exports = { CatalogWriter, PreviousCatalog, rowToFile, open, splitPath, XCOLS, SCHEMA_VERSION };
