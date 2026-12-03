'use strict';
// Search, browse, compare and copies, answered by SQL over the per-drive catalog databases.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { open, rowToFile } = require('./db');
const { cameraAlias, modelCodesMatching } = require('./cameras');

// ---------- parsing helpers ----------

const SIZE_UNITS = { b: 1, k: 1e3, kb: 1e3, m: 1e6, mb: 1e6, g: 1e9, gb: 1e9, t: 1e12, tb: 1e12 };

function parseSize(s) {
  const m = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(s.trim());
  if (!m) return NaN;
  const unit = SIZE_UNITS[m[2].toLowerCase() || 'b'];
  return unit ? parseFloat(m[1]) * unit : NaN;
}

/** Parse YYYY, YYYY-MM or YYYY-MM-DD into a [start, end) local-time range in ms. */
function parseDateRange(s) {
  const m = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(s.trim());
  if (!m) return null;
  const y = +m[1], mo = m[2] ? +m[2] - 1 : null, d = m[3] ? +m[3] : null;
  if (mo === null) return [new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()];
  if (d === null) return [new Date(y, mo, 1).getTime(), new Date(y, mo + 1, 1).getTime()];
  return [new Date(y, mo, d).getTime(), new Date(y, mo, d + 1).getTime()];
}

/** Split a query into tokens, keeping "quoted phrases" (also after field:) together. */
function tokenize(q) {
  const out = [];
  const re = /(-?)(?:([a-z]+):)?(?:"([^"]*)"|(\S+))/gi;
  let m;
  while ((m = re.exec(q))) {
    out.push({ neg: m[1] === '-', field: m[2] ? m[2].toLowerCase() : null, value: m[3] !== undefined ? m[3] : m[4], quoted: m[3] !== undefined });
  }
  return out;
}

// ---------- query language -> SQL ----------

const PATH = `(CASE WHEN dir = '' THEN n ELSE dir || '/' || n END)`;
const CAMERA = `(coalesce(make, '') || ' ' || coalesce(model, ''))`;
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const contains = (v) => `%${likeEscape(v)}%`;
const globToLike = (g) => likeEscape(g).replace(/\*/g, '%').replace(/\?/g, '_');

/** ">5", "<=2", "3..8" or "7" against a numeric column. */
function numericSql(col, v, parse) {
  const range = /^(.+)\.\.(.+)$/.exec(v);
  if (range) {
    const a = parse(range[1]), b = parse(range[2]);
    if (isNaN(a) || isNaN(b)) return null;
    return [`${col} BETWEEN ? AND ?`, [a, b]];
  }
  const m = /^(>=|<=|>|<|=)?(.+)$/.exec(v);
  const n = parse(m[2]);
  if (isNaN(n)) return null;
  return [`${col} ${m[1] || '='} ?`, [n]];
}

/** "2024", ">2023-06", "2022..2023-03", "<=2021-12-31" against a ms-timestamp column. */
function dateSql(col, v) {
  const range = /^(.+)\.\.(.+)$/.exec(v);
  if (range) {
    const a = parseDateRange(range[1]), b = parseDateRange(range[2]);
    if (!a || !b) return null;
    return [`${col} >= ? AND ${col} < ?`, [a[0], b[1]]];
  }
  const m = /^(>=|<=|>|<|=)?(.+)$/.exec(v);
  const r = parseDateRange(m[2]);
  if (!r) return null;
  switch (m[1]) {
    case '>': return [`${col} >= ?`, [r[1]]];
    case '>=': return [`${col} >= ?`, [r[0]]];
    case '<': return [`${col} < ?`, [r[0]]];
    case '<=': return [`${col} < ?`, [r[1]]];
    default: return [`${col} >= ? AND ${col} < ?`, [r[0], r[1]]];
  }
}

const KIND_ALIASES = { photo: 'image', photos: 'image', images: 'image', picture: 'image', videos: 'video', movie: 'video', footage: 'video', doc: 'document', docs: 'document', music: 'audio', sound: 'audio', raws: 'raw' };
const NUMERIC = { iso: 'iso', f: 'f', aperture: 'f', width: 'w', height: 'h' };
const TEXT = { make: 'make', lens: 'lens', codec: 'codec' };

/**
 * Compile a query string into SQL. Returns { where, params, driveOk, errors, empty }.
 * `driveOk(name)` applies drive: filters, which are decided per drive rather than per row.
 * Unknown or malformed filters are reported, not silently dropped.
 */
function compileQuery(q) {
  const parts = [];
  const params = [];
  const errors = [];
  const driveTests = [];
  for (const t of tokenize(q || '')) {
    const v = t.value;
    if (!v && !t.quoted) continue;
    let r = null;
    switch (t.field) {
      case null:
        r = /[*?]/.test(v) ? [`n LIKE ? ESCAPE '\\'`, [globToLike(v)]] : [`${PATH} LIKE ? ESCAPE '\\'`, [contains(v)]];
        break;
      case 'name':
        r = /[*?]/.test(v) ? [`n LIKE ? ESCAPE '\\'`, [globToLike(v)]] : [`n LIKE ? ESCAPE '\\'`, [contains(v)]];
        break;
      case 'in': case 'path': case 'folder':
        r = [`dir LIKE ? ESCAPE '\\'`, [contains(v)]];
        break;
      case 'kind': case 'type': case 'is': {
        const kinds = v.toLowerCase().split(',').map((k) => KIND_ALIASES[k] || k);
        r = [`k IN (${kinds.map(() => '?').join(', ')})`, kinds];
        break;
      }
      case 'ext': {
        const exts = v.toLowerCase().split(',').map((e) => e.replace(/^\./, ''));
        r = [`ext IN (${exts.map(() => '?').join(', ')})`, exts];
        break;
      }
      case 'drive': case 'disk': case 'volume': {
        const needle = v.toLowerCase();
        driveTests.push((name) => name.toLowerCase().includes(needle) !== t.neg);
        continue;
      }
      case 'camera': case 'model': {
        // Also match model codes whose friendly name fits, e.g. "a7siii" finds ILCE-7SM3.
        const col = t.field === 'camera' ? CAMERA : 'model';
        const codes = modelCodesMatching(v);
        r = codes.length
          ? [`(${col} LIKE ? ESCAPE '\\' OR upper(model) IN (${codes.map(() => '?').join(', ')}))`, [contains(v), ...codes]]
          : [`${col} LIKE ? ESCAPE '\\'`, [contains(v)]];
        break;
      }
      case 'make': case 'lens': case 'codec':
        r = [`${TEXT[t.field]} LIKE ? ESCAPE '\\'`, [contains(v)]];
        break;
      case 'iso': case 'f': case 'aperture': case 'width': case 'height':
        r = numericSql(NUMERIC[t.field], v, Number);
        break;
      case 'focal': case 'mm':
        r = numericSql('fl', v.replace(/mm$/i, ''), Number);
        break;
      case 'duration': case 'dur':
        r = numericSql('dur', v.replace(/s$/i, ''), Number);
        break;
      case 'size':
        r = numericSql('s', v, parseSize);
        break;
      case 'modified': case 'date':
        r = dateSql('m', v);
        break;
      case 'taken': case 'shot':
        r = dateSql('date', v);
        break;
      case 'has': {
        const w = v.toLowerCase();
        if (w === 'gps' || w === 'location') r = ['lat IS NOT NULL', []];
        else if (w === 'exif' || w === 'metadata' || w === 'camera') r = ['(make IS NOT NULL OR model IS NOT NULL OR date IS NOT NULL OR iso IS NOT NULL)', []];
        else if (w === 'preview' || w === 'thumb') r = ['t IS NOT NULL', []];
        break;
      }
      default:
        errors.push(`Unknown filter "${t.field}:"`);
        continue;
    }
    if (!r) {
      errors.push(`Couldn't read "${t.field}:${v}"`);
      continue;
    }
    // A missing value (NULL) never matches, and its negation always does.
    parts.push(t.neg ? `NOT coalesce((${r[0]}), 0)` : `(${r[0]})`);
    params.push(...r[1]);
  }
  return {
    where: parts.length ? parts.join(' AND ') : '1',
    params,
    driveOk: (name) => driveTests.every((f) => f(name)),
    errors,
    empty: parts.length === 0 && driveTests.length === 0,
  };
}

const ORDER = {
  name: 'n COLLATE NOCASE, dir',
  size: 's DESC',
  modified: 'm DESC',
  taken: 'date DESC NULLS LAST',
  path: 'dir, n',
};
// The same orders in JS, for merging results from several drives.
const lower = (s) => s.toLowerCase();
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const MERGE = {
  name: (a, b) => cmpStr(lower(a.n), lower(b.n)) || cmpStr(a.p, b.p),
  size: (a, b) => b.s - a.s,
  modified: (a, b) => b.m - a.m,
  taken: (a, b) => ((b.x && b.x.date) || -Infinity) - ((a.x && a.x.date) || -Infinity),
  path: (a, b) => cmpStr(a.p, b.p),
};


/** "Sony a7S III" for a Sony ILCE-7SM3; otherwise the make and model without the brand repeated. */
function cameraName(make, model) {
  const alias = cameraAlias(model);
  const brand = make && /^sony$/i.test(make) ? 'Sony' : make;
  if (alias) return brand ? `${brand} ${alias}` : alias;
  if (!make) return model;
  if (!model) return make;
  return model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0]) ? model : `${make} ${model}`;
}

/** Top cameras on a drive, by number of files, with friendly names. */
function cameraRows(db) {
  const merged = new Map();
  const rows = db.prepare('SELECT make, model, count(*) AS count, sum(s) AS bytes FROM files WHERE make IS NOT NULL OR model IS NOT NULL GROUP BY make, model').all();
  for (const r of rows) {
    const key = cameraName(r.make, r.model);
    const e = merged.get(key) || { key, count: 0, bytes: 0 };
    e.count += r.count;
    e.bytes += r.bytes;
    merged.set(key, e);
  }
  return [...merged.values()].sort((a, b) => b.count - a.count).slice(0, 8);
}

// ---------- engine ----------

class QueryEngine {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.conns = new Map();
  }

  file(id) {
    return path.join(this.dataDir, 'catalogs', `${id}.db`);
  }

  /** A read-only connection to a drive's catalog, or null if it has none yet. */
  db(id) {
    let c = this.conns.get(id);
    if (c) return c;
    if (!fs.existsSync(this.file(id))) return null;
    c = open(this.file(id));
    this.conns.set(id, c);
    return c;
  }

  /** Release a catalog (before it is replaced or deleted). */
  close(id) {
    const c = this.conns.get(id);
    if (c) c.close();
    this.conns.delete(id);
  }

  closeAll() {
    for (const id of [...this.conns.keys()]) this.close(id);
  }

  /** drives: [{ id, name }]. Search all of them; `limit` caps returned rows, totals are exact. */
  search(drives, { query = '', driveIds = null, kind = null, sort = 'name', limit = 1000 } = {}) {
    // Folders instead of files: chosen in the Kind menu, or typed as kind:folder.
    const wantsFolders = (k) => /^folders?$/i.test(k || '');
    const tokens = tokenize(query);
    if (wantsFolders(kind) || tokens.some((t) => ['kind', 'type', 'is'].includes(t.field) && !t.neg && wantsFolders(t.value))) {
      return this.searchFolders(drives, { query, driveIds, sort, limit });
    }
    const q = compileQuery(query);
    if (q.empty && !kind) return { total: 0, bytes: 0, items: [], errors: q.errors, truncated: false };
    const where = kind ? `${q.where} AND k = ?` : q.where;
    const params = kind ? [...q.params, kind] : q.params;
    const order = ORDER[sort] || ORDER.name;
    let total = 0, bytes = 0;
    let items = [];
    const finite = Number.isFinite(limit);
    for (const d of drives) {
      if (driveIds && driveIds.length && !driveIds.includes(d.id)) continue;
      if (!q.driveOk(d.name)) continue;
      const db = this.db(d.id);
      if (!db) continue;
      const agg = db.prepare(`SELECT count(*) AS c, coalesce(sum(s), 0) AS b FROM files WHERE ${where}`).get(...params);
      total += agg.c;
      bytes += agg.b;
      if (!agg.c) continue;
      const rows = db.prepare(`SELECT * FROM files WHERE ${where} ORDER BY ${order}${finite ? ' LIMIT ?' : ''}`)
        .all(...params, ...(finite ? [limit] : []));
      for (const r of rows) items.push({ d: d.id, f: rowToFile(r) });
    }
    const cmp = MERGE[sort] || MERGE.name;
    items.sort((a, b) => cmp(a.f, b.f));
    if (finite) items = items.slice(0, limit);
    return { total, bytes, items, errors: q.errors, truncated: total > items.length };
  }

  /**
   * Folders whose name matches. Words (and wildcards) match the folder's own name; in: matches where
   * it sits; size: is its total size; drive: limits drives. Returns items of { d, folder }.
   */
  searchFolders(drives, { query = '', driveIds = null, sort = 'name', limit = 1000 } = {}) {
    const parts = ["path <> ''"];
    const params = [];
    const errors = [];
    const driveTests = [];
    for (const t of tokenize(query)) {
      const v = t.value;
      if (!v && !t.quoted) continue;
      let r = null;
      switch (t.field) {
        case null: case 'name':
          r = /[*?]/.test(v) ? [`name LIKE ? ESCAPE '\\'`, [globToLike(v)]] : [`name LIKE ? ESCAPE '\\'`, [contains(v)]];
          break;
        case 'in': case 'path': case 'folder':
          r = [`coalesce(parent, '') LIKE ? ESCAPE '\\'`, [contains(v)]];
          break;
        case 'size':
          r = numericSql('tb', v, parseSize);
          if (!r) errors.push(`Couldn't read "size:${v}"`);
          break;
        case 'drive': case 'disk': case 'volume': {
          const needle = v.toLowerCase();
          driveTests.push((name) => name.toLowerCase().includes(needle) !== t.neg);
          continue;
        }
        case 'kind': case 'type': case 'is':
          continue; // that's what chose folders
        default:
          errors.push(`"${t.field}:" doesn't apply to folders`);
          continue;
      }
      if (!r) continue;
      parts.push(t.neg ? `NOT coalesce((${r[0]}), 0)` : `(${r[0]})`);
      params.push(...r[1]);
    }
    const where = parts.join(' AND ');
    const order = { size: 'tb DESC', path: 'path', name: 'name COLLATE NOCASE, path' }[sort] || 'name COLLATE NOCASE, path';
    let total = 0;
    let items = [];
    for (const d of drives) {
      if (driveIds && driveIds.length && !driveIds.includes(d.id)) continue;
      if (!driveTests.every((f) => f(d.name))) continue;
      const db = this.db(d.id);
      if (!db) continue;
      total += db.prepare(`SELECT count(*) AS c FROM dirs WHERE ${where}`).get(...params).c;
      for (const r of db.prepare(`SELECT path, name, parent, tb, tc FROM dirs WHERE ${where} ORDER BY ${order} LIMIT ?`).all(...params, limit)) {
        items.push({ d: d.id, folder: { p: r.path, n: r.name, parent: r.parent || '', bytes: r.tb, count: r.tc } });
      }
    }
    const cmp = sort === 'size' ? (a, b) => b.folder.bytes - a.folder.bytes
      : sort === 'path' ? (a, b) => cmpStr(a.folder.p, b.folder.p)
        : (a, b) => cmpStr(lower(a.folder.n), lower(b.folder.n)) || cmpStr(a.folder.p, b.folder.p);
    items.sort(cmp);
    items = items.slice(0, limit);
    return { folders: true, total, bytes: null, items, errors, truncated: total > items.length };
  }

  /** Every match as a stream of { d, f }, drive by drive (for CSV export). */
  *iterate(drives, { query = '', driveIds = null, kind = null, sort = 'name' } = {}) {
    const q = compileQuery(query);
    if (q.empty && !kind) return;
    const where = kind ? `${q.where} AND k = ?` : q.where;
    const params = kind ? [...q.params, kind] : q.params;
    for (const d of drives) {
      if (driveIds && driveIds.length && !driveIds.includes(d.id)) continue;
      if (!q.driveOk(d.name)) continue;
      const db = this.db(d.id);
      if (!db) continue;
      for (const r of db.prepare(`SELECT * FROM files WHERE ${where} ORDER BY ${ORDER[sort] || ORDER.name}`).iterate(...params)) {
        yield { d: d.id, f: rowToFile(r) };
      }
    }
  }

  /** One folder of a drive: subfolders (with totals) and up to `limit` files. */
  browse(id, dir = '', limit = 5000) {
    const db = this.db(id);
    if (!db || !db.prepare('SELECT 1 FROM dirs WHERE path = ?').get(dir)) return { dir, exists: false, folders: [], files: [], fileTotal: 0 };
    const folders = db.prepare('SELECT name, tb AS bytes, tc AS count FROM dirs WHERE parent = ? ORDER BY name COLLATE NOCASE').all(dir);
    const fileTotal = db.prepare('SELECT count(*) AS c FROM files WHERE dir = ?').get(dir).c;
    const files = db.prepare('SELECT * FROM files WHERE dir = ? ORDER BY n COLLATE NOCASE LIMIT ?').all(dir, limit).map(rowToFile);
    return { dir, exists: true, folders, files, fileTotal };
  }

  /** Overview numbers for one drive. */
  stats(id) {
    const db = this.db(id);
    if (!db) return { exts: [], cameras: [], lenses: [], years: [], errors: [] };
    return {
      exts: db.prepare(`SELECT coalesce(ext, '(none)') AS key, count(*) AS count, sum(s) AS bytes FROM files GROUP BY 1 ORDER BY bytes DESC LIMIT 12`).all(),
      cameras: cameraRows(db),
      lenses: db.prepare('SELECT lens AS key, count(*) AS count, sum(s) AS bytes FROM files WHERE lens IS NOT NULL GROUP BY 1 ORDER BY count DESC LIMIT 8').all(),
      years: db.prepare(`SELECT strftime('%Y', coalesce(date, m) / 1000, 'unixepoch', 'localtime') AS key, count(*) AS count, sum(s) AS bytes
        FROM files WHERE coalesce(date, m) IS NOT NULL GROUP BY 1 ORDER BY 1`).all(),
      errors: db.prepare('SELECT p, error FROM errors LIMIT 50').all(),
    };
  }

  /** A scratch connection with the given catalogs attached as a, b, … */
  _attach(ids) {
    const db = new DatabaseSync(':memory:');
    ids.forEach((id, i) => db.prepare(`ATTACH DATABASE ? AS d${i}`).run(this.file(id)));
    return db;
  }

  /**
   * Compare two drives.
   *  mode 'path': same folder + name; same path but different size is "changed".
   *  mode 'name': same file name + size anywhere on the drive (good for reorganised backups).
   */
  compare(a, b, mode = 'path', limit = 5000) {
    if (!fs.existsSync(this.file(a)) || !fs.existsSync(this.file(b))) throw new Error('Both drives need a catalog.');
    const db = this._attach([a, b]);
    try {
      const match = (x, y) => (mode === 'name'
        ? `EXISTS (SELECT 1 FROM ${y}.files o WHERE o.n = ${x}.n COLLATE NOCASE AND o.s = ${x}.s)`
        : `EXISTS (SELECT 1 FROM ${y}.files o WHERE o.dir = ${x}.dir AND o.n = ${x}.n)`);
      const only = (x, y) => {
        const where = `NOT ${match(x, y)}`;
        const agg = db.prepare(`SELECT count(*) AS c, coalesce(sum(s), 0) AS b FROM ${x}.files AS ${x} WHERE ${where}`).get();
        const rows = db.prepare(`SELECT * FROM ${x}.files AS ${x} WHERE ${where} ORDER BY s DESC LIMIT ?`).all(limit).map(rowToFile);
        return { count: agg.c, bytes: agg.b, rows };
      };
      const onlyA = only('d0', 'd1');
      const onlyB = only('d1', 'd0');
      let changed = [], changedCount = 0;
      let both;
      if (mode === 'path') {
        const join = 'FROM d0.files AS x JOIN d1.files AS y ON y.dir = x.dir AND y.n = x.n';
        changedCount = db.prepare(`SELECT count(*) AS c ${join} WHERE y.s <> x.s`).get().c;
        changed = db.prepare(`SELECT x.*, y.s AS bs, y.m AS bm ${join} WHERE y.s <> x.s ORDER BY x.s DESC LIMIT ?`).all(limit)
          .map((r) => ({ a: rowToFile(r), b: { ...rowToFile(r), s: r.bs, m: r.bm } }));
        both = db.prepare(`SELECT count(*) AS c, coalesce(sum(x.s), 0) AS b ${join} WHERE y.s = x.s`).get();
      } else {
        both = db.prepare(`SELECT count(*) AS c, coalesce(sum(s), 0) AS b FROM d0.files AS d0 WHERE ${match('d0', 'd1')}`).get();
      }
      return {
        mode,
        counts: { onlyA: onlyA.count, onlyB: onlyB.count, changed: changedCount, both: both.c },
        bytes: { onlyA: onlyA.bytes, onlyB: onlyB.bytes, both: both.b },
        onlyA: onlyA.rows,
        onlyB: onlyB.rows,
        changed,
      };
    } finally {
      db.close();
    }
  }

  /**
   * mode 'duplicates': files (name + size) that exist in more than one place.
   * mode 'unique': files that exist on only one drive — not backed up on any other catalogued drive.
   * Works on disk in a scratch database, so memory use doesn't depend on how many files there are.
   */
  copies(drives, { mode = 'duplicates', driveId = null, minSize = 0, kind = null, limit = 2000 } = {}) {
    drives = drives.filter((d) => fs.existsSync(this.file(d.id)));
    const scratchDir = path.join(this.dataDir, 'tmp');
    fs.mkdirSync(scratchDir, { recursive: true });
    const scratch = path.join(scratchDir, `copies-${process.pid}-${Date.now()}.db`);
    const db = new DatabaseSync(scratch);
    try {
      db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = FILE;');
      db.exec('CREATE TABLE keys (n TEXT COLLATE NOCASE, s INTEGER, d INTEGER)');
      const filter = `s >= ?${kind ? ' AND k = ?' : ''}`;
      const fparams = kind ? [minSize, kind] : [minSize];
      drives.forEach((d, i) => {
        db.prepare('ATTACH DATABASE ? AS src').run(this.file(d.id));
        db.prepare(`INSERT INTO keys SELECT n, s, ? FROM src.files WHERE ${filter}`).run(i, ...fparams);
        db.exec('DETACH DATABASE src');
      });
      const focus = driveId ? drives.findIndex((d) => d.id === driveId) : -1;
      db.prepare(`CREATE TABLE g AS SELECT n, s, count(*) AS c, count(DISTINCT d) AS dc, max(d = ?) AS focus FROM keys GROUP BY n, s`).run(focus);
      db.exec('DROP TABLE keys');
      let where = mode === 'duplicates' ? 'c >= 2' : 'dc = 1';
      if (driveId) where += ' AND focus = 1';
      const tot = db.prepare(`SELECT count(*) AS total,
          coalesce(sum(${mode === 'unique' ? 's * c' : 's'}), 0) AS totalBytes,
          coalesce(sum(s * (c - 1)), 0) AS wasted FROM g WHERE ${where}`).get();
      const top = db.prepare(`SELECT n, s FROM g WHERE ${where} ORDER BY s DESC LIMIT ?`).all(limit);
      const groups = top.map((t) => {
        const locations = [];
        for (const d of drives) {
          for (const r of this.db(d.id).prepare('SELECT * FROM files WHERE n = ? COLLATE NOCASE AND s = ?').all(t.n, t.s)) {
            if (kind && r.k !== kind) continue;
            locations.push({ d: d.id, f: rowToFile(r) });
          }
        }
        const first = locations[0] ? locations[0].f : { n: t.n, k: 'other' };
        return { name: first.n, size: t.s, kind: first.k, driveCount: new Set(locations.map((l) => l.d)).size, locations };
      });
      return {
        mode,
        total: tot.total,
        totalBytes: tot.totalBytes,
        wasted: mode === 'duplicates' ? tot.wasted : 0,
        groups,
        truncated: tot.total > groups.length,
      };
    } finally {
      db.close();
      fs.rmSync(scratch, { force: true });
    }
  }
}

module.exports = { QueryEngine, compileQuery, parseSize, parseDateRange, tokenize, cameraName };
