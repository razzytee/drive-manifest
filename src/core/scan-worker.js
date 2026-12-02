'use strict';
// Runs one drive scan in its own thread, so the app stays responsive however big the drive is.
// Walking the drive, reading metadata, writing the catalog database and building its indexes all
// happen here. Previews need Electron's image tools, which only exist in the main process, so
// those are requested from it.
//
// Messages to the main process:   progress, thumb (request), scanned, committed, discarded, error
// Messages from the main process: thumb (reply), abort, commit, discard
const fs = require('fs');
const path = require('path');
const { parentPort, workerData } = require('worker_threads');
const { scanDrive } = require('./scanner');
const { CatalogWriter, PreviousCatalog } = require('./db');
const { Store } = require('./store');
const media = require('./media');

const { dataDir, id, root, options, skip, usePrevious } = workerData;
const catalogFile = path.join(dataDir, 'catalogs', `${id}.db`);
const thumbDir = path.join(dataDir, 'thumbs', id);
const controller = new AbortController();

let nextThumb = 0;
const pendingThumbs = new Map();
let decide = null; // resolves with the main process's commit/discard decision

parentPort.on('message', (m) => {
  if (m.type === 'thumb') {
    const resolve = pendingThumbs.get(m.n);
    pendingThumbs.delete(m.n);
    if (resolve) resolve(m.buf ? { buf: Buffer.from(m.buf), oriented: m.oriented } : null);
  } else if (m.type === 'abort') {
    controller.abort();
    for (const resolve of pendingThumbs.values()) resolve(null);
    pendingThumbs.clear();
    if (decide) decide({ type: 'discard' });
  } else if (m.type === 'commit' || m.type === 'discard') {
    if (decide) decide(m);
  }
});

/** Ask the main process for a preview; it replies with JPEG bytes or nothing. */
function thumbnailer(abs, kind, ext, size) {
  if (controller.signal.aborted) return Promise.resolve(null);
  const n = ++nextThumb;
  return new Promise((resolve) => {
    pendingThumbs.set(n, resolve);
    parentPort.postMessage({ type: 'thumb', n, abs, kind, ext, size });
  });
}

function errorMessage(e) {
  return { type: 'error', message: e.message, code: e.code, stack: e.stack };
}

(async () => {
  fs.mkdirSync(thumbDir, { recursive: true });
  const writer = new CatalogWriter(catalogFile);
  let previous = null;
  try {
    if (usePrevious && fs.existsSync(catalogFile)) {
      try { previous = new PreviousCatalog(catalogFile); } catch { previous = null; }
    }
    const unreadable = [];
    const summary = await scanDrive({
      root, previous, signal: controller.signal, skip,
      metadata: options.metadata, previews: options.previews, hidden: options.hidden,
      onProgress: (p) => parentPort.postMessage({ type: 'progress', p }),
      thumbnailer,
      saveThumb: (key, buf) => fs.promises.writeFile(path.join(thumbDir, `${key}.jpg`), buf),
      probeVideo: media.probeVideo,
      sink: {
        file: (f) => writer.addFile(f),
        dir: (d) => writer.addDir(d),
        error: (e) => {
          if (unreadable.length < 10) unreadable.push(`${e.p || '/'}: ${e.error}`);
          writer.addError(e);
        },
      },
    });
    // The main process checks the drive is still the same one, then says whether to keep the result.
    const decision = await new Promise((resolve) => {
      decide = resolve;
      parentPort.postMessage({ type: 'scanned', summary, unreadable });
    });
    if (previous) { previous.close(); previous = null; }
    if (decision.type !== 'commit') {
      writer.abort();
      parentPort.postMessage({ type: 'discarded' });
      return;
    }
    parentPort.postMessage({ type: 'progress', p: { phase: 'finish', files: summary.fileCount, bytes: summary.bytes } });
    writer.commit(decision.meta || {}); // builds indexes and folder totals: the slow part on big drives
    new Store(dataDir)._pruneThumbs(id); // delete previews the new catalog no longer uses
    parentPort.postMessage({ type: 'committed' });
  } catch (e) {
    try { writer.abort(); } catch { /* already gone */ }
    if (previous) { try { previous.close(); } catch { /* ignore */ } }
    parentPort.postMessage(errorMessage(e));
  }
})();
