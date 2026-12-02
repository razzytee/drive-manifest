'use strict';
// Runs catalog queries off the main thread, so a slow query never freezes the app or the drive watcher.
const fs = require('fs');
const { parentPort, workerData } = require('worker_threads');
const { QueryEngine } = require('./query');
const { Store } = require('./store');

const engine = new QueryEngine(workerData.dataDir);

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportCsv(drives, opts, file) {
  const names = new Map(drives.map((d) => [d.id, d.name]));
  const cols = ['drive', 'path', 'name', 'kind', 'size', 'modified', 'taken', 'camera', 'lens', 'iso', 'aperture', 'shutter', 'focal', 'width', 'height', 'duration', 'codec'];
  const out = fs.createWriteStream(file);
  const write = (text) => (out.write(text) ? null : new Promise((ok) => out.once('drain', ok)));
  await write(cols.join(',') + '\n');
  let rows = 0;
  let chunk = [];
  for (const { d, f } of engine.iterate(drives, opts)) {
    const x = f.x || {};
    chunk.push([
      names.get(d), f.p, f.n, f.k, f.s, f.m ? new Date(f.m).toISOString() : '', x.date ? new Date(x.date).toISOString() : '',
      [x.make, x.model].filter(Boolean).join(' '), x.lens, x.iso, x.f, x.exp, x.fl, x.w, x.h, x.dur, x.codec,
    ].map(csvCell).join(','));
    rows++;
    if (chunk.length >= 5000) {
      await write(chunk.join('\n') + '\n');
      chunk = [];
    }
  }
  if (chunk.length) await write(chunk.join('\n') + '\n');
  await new Promise((ok, fail) => { out.on('error', fail); out.end(ok); });
  return { rows };
}

const handlers = {
  search: (drives, opts) => engine.search(drives, opts),
  browse: (id, dir) => engine.browse(id, dir),
  stats: (id) => engine.stats(id),
  compare: (a, b, mode) => engine.compare(a, b, mode),
  copies: (drives, opts) => engine.copies(drives, opts),
  exportCsv,
  close: (id) => engine.close(id),
  // Drop previews and/or metadata from a catalog (a slow rewrite on big drives, so it runs here).
  strip: (id, opts) => {
    engine.close(id);
    new Store(workerData.dataDir).stripCatalogFiles(id, opts);
  },
  closeAll: () => engine.closeAll(),
};

// One request at a time keeps SQLite usage simple and results in order.
let chain = Promise.resolve();
parentPort.on('message', ({ id, fn, args }) => {
  chain = chain.then(async () => {
    try {
      parentPort.postMessage({ id, ok: true, result: await handlers[fn](...args) });
    } catch (e) {
      parentPort.postMessage({ id, ok: false, error: { message: e.message, stack: e.stack, code: e.code } });
    }
  });
});
