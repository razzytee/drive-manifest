'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, Menu } = require('electron');
const { Worker } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const exifr = require('exifr');
const { Store } = require('./core/store');
const { META_VERSION } = require('./core/scanner');
const { QueryClient } = require('./core/query-client');
const { Log } = require('./core/log');
const media = require('./core/media');

const APP_NAME = 'Drive Manifest';
const STUDIO = 'Pew Pew Studio';
app.setName(APP_NAME);
if (process.env.SHELF_DATA_DIR) {
  app.setPath('userData', process.env.SHELF_DATA_DIR);
} else {
  app.setPath('userData', path.join(app.getPath('appData'), APP_NAME));
  adoptOldLibrary();
}

/** The app used to be called Shelf; bring its library across the first time Drive Manifest starts. */
function adoptOldLibrary() {
  const now = app.getPath('userData');
  const old = path.join(app.getPath('appData'), 'Shelf');
  if (!fs.existsSync(path.join(old, 'drives.json')) || fs.existsSync(path.join(now, 'drives.json'))) return;
  try {
    if (!fs.existsSync(now)) {
      fs.renameSync(old, now);
    } else {
      for (const name of ['drives.json', 'catalogs', 'thumbs', 'logs']) {
        const from = path.join(old, name);
        if (fs.existsSync(from) && !fs.existsSync(path.join(now, name))) fs.renameSync(from, path.join(now, name));
      }
    }
  } catch (e) {
    console.error('Could not move the old Shelf library', e);
  }
}

// Mac App Store build: runs in Apple's sandbox, so it can only read drives the user picked.
const MAS = process.mas === true;
const MARKER = '.drive-manifest-id';
const OLD_MARKER = '.shelf-volume-id'; // written by versions called Shelf
let store;
let queries;
let log;
let win;
let activeScan = null;

// ---------- volumes & drive status ----------

function listVolumeRoots() {
  const roots = [];
  const addChildren = (dir) => {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() || e.isSymbolicLink()) roots.push(path.join(dir, e.name));
      }
    } catch { /* not present on this OS */ }
  };
  if (process.platform === 'darwin') {
    addChildren('/Volumes');
    return roots.filter((r) => {
      try { return fs.realpathSync(r) !== '/'; } catch { return false; }
    });
  } else if (process.platform === 'win32') {
    for (let c = 65; c <= 90; c++) {
      const r = `${String.fromCharCode(c)}:\\`;
      if (fs.existsSync(r)) roots.push(r);
    }
  } else {
    const user = os.userInfo().username;
    addChildren(`/media/${user}`);
    addChildren(`/run/media/${user}`);
    addChildren('/media');
    addChildren('/mnt');
  }
  return [...new Set(roots)];
}

// Never descend into these while scanning: they're other drives or macOS's own duplicate views of the disk.
const MAC_SYSTEM_SKIP = ['/Volumes', '/System/Volumes', '/dev', '/private/var/vm', '/cores', '/.vol', '/net', '/home'];

function scanSkipList(root) {
  const skip = listVolumeRoots();
  if (process.platform === 'darwin') skip.push(...MAC_SYSTEM_SKIP);
  if (process.platform === 'linux') skip.push('/proc', '/sys', '/dev', '/run', '/media', '/mnt', '/snap');
  return skip.filter((p) => path.resolve(p) !== path.resolve(root));
}

/** The Mac's internal startup disk, offered alongside external drives. */
function startupDisk() {
  if (process.platform !== 'darwin' || MAS) return null; // the sandbox can't read the whole disk
  let name = 'Macintosh HD';
  try {
    for (const e of fs.readdirSync('/Volumes')) {
      try {
        if (fs.realpathSync(path.join('/Volumes', e)) === '/') name = e;
      } catch { /* skip */ }
    }
  } catch { /* keep default */ }
  return { path: '/', name, startup: true };
}

function readMarker(root) {
  for (const name of [MARKER, OLD_MARKER]) {
    try {
      return fs.readFileSync(path.join(root, name), 'utf8').trim();
    } catch { /* try the next name */ }
  }
  return null;
}

function writeMarker(root, id) {
  const file = path.join(root, MARKER);
  try {
    fs.writeFileSync(file, id);
    if (process.platform === 'win32') {
      require('child_process').execFile('attrib', ['+h', file], () => {});
    }
    fs.rmSync(path.join(root, OLD_MARKER), { force: true });
    return true;
  } catch {
    return false;
  }
}

function diskSpace(root) {
  try {
    const s = fs.statfsSync(root);
    return { capacity: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

// ---------- sandbox access (Mac App Store build) ----------

// Drive id -> function that ends access. In the sandbox a drive can only be read while access to its
// security-scoped bookmark (saved when the user picked it) is active.
const access = new Map();

function startAccess(id, bookmark, rootPath) {
  if (!MAS || !bookmark || access.has(id)) return;
  let stop;
  try {
    stop = app.startAccessingSecurityScopedResource(bookmark);
  } catch {
    return; // bookmark can't be resolved right now (drive not connected)
  }
  // Keep access only once the drive is actually there, so a drive plugged in later is retried.
  if (rootPath && !fs.existsSync(rootPath)) {
    if (typeof stop === 'function') stop();
    return;
  }
  access.set(id, typeof stop === 'function' ? stop : () => {});
}

function endAccess(id) {
  const stop = access.get(id);
  if (stop) {
    try { stop(); } catch { /* already ended */ }
  }
  access.delete(id);
}

/** Work out whether a catalogued drive is plugged in, following it if it was remounted elsewhere. */
function driveStatus(d) {
  if (MAS) {
    startAccess(d.id, d.bookmark, d.rootPath);
    if (access.has(d.id) && !fs.existsSync(d.rootPath)) endAccess(d.id); // unplugged: retry when it's back
  }
  if (fs.existsSync(d.rootPath)) {
    const m = readMarker(d.rootPath);
    if (m === d.id) return { online: true, rootPath: d.rootPath };
    if (!d.markerWritten) return { online: true, rootPath: d.rootPath };
  }
  if (d.markerWritten) {
    for (const r of listVolumeRoots()) {
      if (readMarker(r) === d.id) {
        store.updateDrive(d.id, { rootPath: r });
        return { online: true, rootPath: r };
      }
    }
  }
  return { online: false, rootPath: d.rootPath };
}

function drivesWithStatus() {
  return store.listDrives().map((d) => ({ ...d, ...driveStatus(d) }));
}

// ---------- previews ----------

const DIRECT_DECODE = new Set(['jpg', 'jpeg', 'png']);
const THUMB = 320;

function toJpeg(img) {
  if (!img || img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const scaled = width > THUMB || height > THUMB
    ? img.resize(width >= height ? { width: THUMB, quality: 'good' } : { height: THUMB, quality: 'good' })
    : img;
  return scaled.toJPEG(78);
}

async function thumbnailer(abs, kind, ext, size) {
  // macOS/Windows: the OS thumbnailer handles RAW, HEIC, video, PSD… and applies rotation.
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const img = await nativeImage.createThumbnailFromPath(abs, { width: THUMB, height: THUMB });
      const buf = toJpeg(img);
      if (buf) return { buf, oriented: true };
    } catch { /* fall through */ }
  }
  if (kind === 'video') {
    const buf = await media.videoFrame(abs, THUMB).catch(() => null);
    return buf ? { buf, oriented: true } : null;
  }
  if (DIRECT_DECODE.has(ext) && size < 80e6) {
    const buf = toJpeg(nativeImage.createFromPath(abs));
    if (buf) return buf;
  }
  // RAW and TIFF files usually carry an embedded JPEG preview.
  try {
    const emb = await exifr.thumbnail(abs);
    if (emb) {
      const buf = toJpeg(nativeImage.createFromBuffer(Buffer.from(emb)));
      if (buf) return buf;
    }
  } catch { /* no embedded preview */ }
  if (media.hasFfmpeg && size < 300e6) {
    const buf = await media.videoFrame(abs, THUMB, 0).catch(() => null);
    if (buf) return buf;
  }
  return null;
}

// ---------- helpers ----------

function absPathFor(driveId, rel) {
  const d = store.getDrive(driveId);
  if (!d) throw new Error('Unknown drive');
  const st = driveStatus(d);
  if (!st.online) throw new Error(`"${d.name}" isn't connected. Plug it in to open files.`);
  const abs = path.join(st.rootPath, ...rel.split('/'));
  if (!fs.existsSync(abs)) throw new Error('That file is no longer on the drive. Rescan to update the catalog.');
  return abs;
}


/** Run a query in the worker; failures are logged before they reach the UI. */
async function q(fn, ...args) {
  try {
    return await queries.call(fn, ...args);
  } catch (e) {
    log.error(`query:${fn}`, e);
    throw e;
  }
}

// ---------- scanning (one at a time, queued) ----------

const DEFAULT_OPTIONS = { metadata: true, previews: true, hidden: false, autoRescan: true };
const driveOptions = (d) => ({ ...DEFAULT_OPTIONS, ...((d && d.options) || {}) });
let scanChain = Promise.resolve();
const queuedAuto = new Set();

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function runScan(opts, { background }) {
  const job = scanChain.then(() => doScan(opts, { background })).catch((e) => {
    if (!e.logged) log.error('scan', e, { root: opts.root, background });
    throw e;
  });
  scanChain = job.catch(() => {});
  return job;
}

// Previews use Electron's image tools, which only run on the main thread, and decoding a large photo
// takes a while. Make them one at a time, letting clicks and other requests through between each,
// so the window stays responsive while a drive is scanned.
const thumbQueue = [];
let thumbBusy = false;
function queuedThumbnail(abs, kind, ext, size) {
  return new Promise((resolve) => {
    thumbQueue.push({ abs, kind, ext, size, resolve });
    if (!thumbBusy) drainThumbs();
  });
}
async function drainThumbs() {
  thumbBusy = true;
  while (thumbQueue.length) {
    const t = thumbQueue.shift();
    let res = null;
    try { res = await thumbnailer(t.abs, t.kind, t.ext, t.size); } catch { res = null; }
    t.resolve(res);
    await new Promise((r) => setImmediate(r)); // let waiting events run before the next preview
  }
  thumbBusy = false;
}

/**
 * Start a scan in its own thread. Returns { scanned, commit(meta), discard(), stop() }:
 *  scanned  resolves with { summary, unreadable } once the drive has been read
 *  commit   saves the new catalog (indexes are built in the thread) and resolves when done
 *  discard  throws the new catalog away and keeps the previous one
 * Previews are made here, in the main process, when the thread asks for them.
 */
function startScanWorker({ id, root, options, skip, usePrevious, signal, onProgress }) {
  const file = path.join(__dirname, 'core', 'scan-worker.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const worker = new Worker(file, { workerData: { dataDir: store.dir, id, root, options, skip, usePrevious } });
  let onScanned, onDone;
  let failed = null;
  const fail = (e) => {
    failed = e;
    if (onScanned) onScanned.reject(e);
    if (onDone) onDone.reject(e);
  };
  const scanned = new Promise((resolve, reject) => { onScanned = { resolve, reject }; });
  scanned.catch(() => {});
  worker.on('message', async (m) => {
    switch (m.type) {
      case 'progress': onProgress(m.p); break;
      case 'thumb': {
        const res = await queuedThumbnail(m.abs, m.kind, m.ext, m.size);
        const buf = res && (Buffer.isBuffer(res) ? res : res.buf);
        if (buf) {
          const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          worker.postMessage({ type: 'thumb', n: m.n, buf: ab, oriented: !Buffer.isBuffer(res) && !!res.oriented }, [ab]);
        } else {
          worker.postMessage({ type: 'thumb', n: m.n, buf: null });
        }
        break;
      }
      case 'scanned': onScanned.resolve({ summary: m.summary, unreadable: m.unreadable || [] }); break;
      case 'committed': case 'discarded': if (onDone) onDone.resolve(); break;
      case 'error': {
        const e = new Error(m.message);
        if (m.code) e.code = m.code;
        if (m.stack) e.stack = m.stack;
        fail(e);
        break;
      }
      default: break;
    }
  });
  worker.on('error', (e) => fail(e));
  worker.on('exit', (code) => {
    if (!failed && code !== 0) fail(new Error(`The scan stopped unexpectedly (code ${code}).`));
    else if (onDone) onDone.resolve();
  });
  if (signal) signal.addEventListener('abort', () => worker.postMessage({ type: 'abort' }), { once: true });
  const finish = (type, meta) => new Promise((resolve, reject) => {
    if (failed) return reject(failed);
    onDone = { resolve, reject };
    worker.postMessage({ type, meta });
  });
  return {
    scanned,
    commit: (meta) => finish('commit', meta),
    discard: () => finish('discard'),
    stop: () => { worker.terminate().catch(() => {}); },
  };
}

async function doScan({ root, name, id, metadata, previews, hidden, autoRescan, bookmark }, { background }) {
  root = path.resolve(root);
  const known = id ? store.getDrive(id) : null;
  bookmark = bookmark || (known && known.bookmark);
  if (MAS) startAccess(id || `new:${root}`, bookmark, root);
  if (!fs.existsSync(root)) throw new Error(`Can't find ${root}`);
  // "/Volumes/Macintosh HD" is a link to "/": catalog the real location.
  try {
    root = fs.realpathSync(root);
  } catch { /* keep as given */ }
  if (!id) {
    const marker = readMarker(root);
    if (marker && store.getDrive(marker)) id = marker; // this drive is already catalogued
  }
  const existing = id ? store.getDrive(id) : null;
  id = existing ? existing.id : store.newId();
  if (MAS && access.has(`new:${root}`)) {
    access.set(id, access.get(`new:${root}`));
    access.delete(`new:${root}`);
  }
  bookmark = bookmark || (existing && existing.bookmark);
  const options = { ...driveOptions(existing) };
  for (const [k, v] of Object.entries({ metadata, previews, hidden, autoRescan })) if (typeof v === 'boolean') options[k] = v;

  const controller = new AbortController();
  activeScan = { controller, id, background };
  const started = Date.now();
  const thumbDir = store.thumbsFor(id);
  fs.mkdirSync(thumbDir, { recursive: true });
  const label = (name && name.trim()) || (existing && existing.name) || path.basename(root) || root;
  send('scan-state', { id, name: label, background, running: true });
  log.info('scan', `${background ? 'Updating' : 'Scanning'} ${label}`, { root, drive: id, options });
  const unreadable = []; // first few unreadable paths, for the log
  // The scan runs in its own thread (scan-worker.js) so the app stays responsive. The new catalog is
  // written to disk as it goes; the old one is only replaced if the scan succeeds.
  const job = startScanWorker({
    id, root, options, skip: scanSkipList(root), usePrevious: !!existing,
    signal: controller.signal,
    onProgress: (p) => send('scan-progress', { id, background, ...p }),
  });
  try {
    const { summary: scan, unreadable: found } = await job.scanned;
    unreadable.push(...found);
    // The drive must still be there with the same identity, or the result can't be trusted.
    if (!fs.existsSync(root) || (existing && existing.markerWritten && readMarker(root) !== id)) {
      await job.discard();
      throw new Error(`${label} was disconnected during the scan. The previous catalog was kept.`);
    }
    const markerWritten = writeMarker(root, id) || (existing ? existing.markerWritten && readMarker(root) === id : false);
    const space = diskSpace(root) || {};
    const drive = {
      id,
      name: label,
      rootPath: root,
      notes: existing ? existing.notes || '' : '',
      addedAt: existing ? existing.addedAt : Date.now(),
      scannedAt: Date.now(),
      scanMs: Date.now() - started,
      bytes: scan.bytes,
      fileCount: scan.fileCount,
      dirCount: scan.dirCount,
      kinds: scan.kinds,
      errorCount: scan.errorCount,
      capacity: space.capacity || null,
      free: space.free || null,
      markerWritten: !!markerWritten,
      options,
    };
    if (bookmark) drive.bookmark = bookmark;
    await q('close', id); // release the old catalog so it can be replaced
    await job.commit({ fileCount: scan.fileCount, bytes: scan.bytes, metaVersion: options.metadata ? META_VERSION : undefined });
    await store.finishCatalog(drive, { prune: false }); // the scan thread already removed unused previews
    const diff = scan.diff;
    log.info('scan', `${label}: ${scan.fileCount.toLocaleString()} files, ${Math.round((Date.now() - started) / 1000)}s`, {
      drive: id, diff: diff || undefined,
    });
    if (scan.errorCount) {
      const blocked = process.platform === 'darwin' && unreadable.some((u) => /EPERM|EACCES/.test(u));
      log.warn('scan', `${label}: ${scan.errorCount.toLocaleString()} files or folders couldn't be read`, {
        drive: id, root, examples: unreadable,
        hint: blocked && !MAS ? 'macOS blocked access. Give Drive Manifest Full Disk Access in System Settings › Privacy & Security › Full Disk Access, then rescan.' : undefined,
      });
    }
    // We just scanned it, so the watcher must not treat it as newly plugged in.
    if (lastOnline) lastOnline.set(id, root);
    const result = { ...drive, ...driveStatus(drive), diff };
    send('scan-state', { id, name: label, background, running: false, ok: true, drive: result });
    return result;
  } catch (e) {
    job.stop();
    if (!existing) fs.rmSync(thumbDir, { recursive: true, force: true });
    const cancelled = controller.signal.aborted;
    if (cancelled) log.info('scan', `${background ? 'Update' : 'Scan'} of ${label} cancelled`, { drive: id });
    else log.error('scan', e, { drive: label, root, background });
    e.logged = true;
    send('scan-state', { id, name: label, background, running: false, ok: false, cancelled, error: e.message });
    throw e;
  } finally {
    activeScan = null;
  }
}

// ---------- watching for drives being plugged in ----------

const AUTO_COOLDOWN_MS = Number(process.env.SHELF_AUTO_COOLDOWN_MS) || 2 * 60 * 1000; // don't rescan a drive that was just scanned
let lastOnline = null; // id -> rootPath of connected drives
let lastVolumes = null;

function queueAutoScan(id, rootPath, force) {
  if (queuedAuto.has(id) || (activeScan && activeScan.id === id)) return;
  const d = store.getDrive(id);
  if (!d) return;
  if (!force && (!driveOptions(d).autoRescan || Date.now() - d.scannedAt < AUTO_COOLDOWN_MS)) return;
  queuedAuto.add(id);
  runScan({ root: rootPath, id }, { background: true })
    .catch(() => { /* reported via scan-state */ })
    .finally(() => queuedAuto.delete(id));
}

function pollDrives() {
  try {
    const now = new Map();
    for (const d of store.listDrives()) {
      const st = driveStatus(d);
      if (st.online) now.set(d.id, st.rootPath);
    }
    const changed = !lastOnline || now.size !== lastOnline.size || [...now].some(([id, p]) => lastOnline.get(id) !== p);
    for (const [id, rootPath] of now) {
      if (!lastOnline || !lastOnline.has(id)) queueAutoScan(id, rootPath, false);
    }
    if (changed && lastOnline) {
      const nameOf = (id) => (store.getDrive(id) || {}).name || id;
      for (const [id, p] of now) if (!lastOnline.has(id)) log.info('drives', `${nameOf(id)} connected`, { root: p });
      for (const id of lastOnline.keys()) if (!now.has(id)) log.info('drives', `${nameOf(id)} disconnected`);
      send('drives-changed', {});
    }
    // Drives that appear while the app is open and aren't catalogued yet.
    const vols = new Set(listVolumeRoots());
    if (lastVolumes) {
      for (const v of vols) {
        if (lastVolumes.has(v)) continue;
        const m = readMarker(v);
        if (!m || !store.getDrive(m)) send('volume-new', { path: v, name: path.basename(v) || v });
      }
    }
    lastVolumes = vols;
    lastOnline = now;
  } catch (e) {
    if (!pollDrives.failed) log.error('drives', e); // log once, not every 3 seconds
    pollDrives.failed = true;
  }
}

/** Convert catalogs from older versions of the app to the database format. */
async function migrateLibrary() {
  const todo = store.legacyDrives();
  if (!todo.length) return;
  log.info('upgrade', `Upgrading ${todo.length} catalog${todo.length === 1 ? '' : 's'} to the new format`);
  send('migration', { running: true, total: todo.length });
  try {
    await store.migrateLegacy((p) => send('migration', { running: true, ...p }), (d, e) => log.error('upgrade', e, { drive: d.name }));
    log.info('upgrade', 'Catalogs upgraded');
  } catch (e) {
    log.error('upgrade', e);
  }
  send('migration', { running: false });
  send('drives-changed', {});
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    thumbBase: pathToFileURL(store.thumbDir).href,
    ffmpeg: media.hasFfmpeg,
    ffprobe: media.hasFfprobe,
    dataDir: store.dir,
    mas: MAS,
  }));

  ipcMain.handle('app:library', () => {
    let catalogBytes = 0, thumbBytes = 0;
    for (const d of store.listDrives()) {
      catalogBytes += store.catalogBytes(d.id);
      thumbBytes += store.thumbBytes(d.id);
    }
    return { path: store.dir, catalogBytes, thumbBytes };
  });
  ipcMain.handle('app:show-library', () => shell.openPath(store.dir));

  ipcMain.handle('log:list', (_e, opts) => log.list(opts));
  ipcMain.handle('log:report', () => log.report());
  ipcMain.handle('log:reveal', () => shell.showItemInFolder(log.file));
  ipcMain.handle('log:clear', () => log.clear());
  ipcMain.handle('log:add', (_e, level, area, message, details) => log.add(['error', 'warn', 'info'].includes(level) ? level : 'error', `ui:${area}`, message, details));

  ipcMain.handle('drives:list', () => drivesWithStatus());

  ipcMain.handle('drives:volumes', () => {
    // In the sandbox, drives can't be listed; they're chosen in the macOS picker instead.
    if (MAS) return [];
    const known = new Map(store.listDrives().map((d) => [d.id, d]));
    const boot = startupDisk();
    const list = listVolumeRoots().map((r) => ({ path: r, name: path.basename(r) || r }));
    if (boot) list.push(boot);
    return list.map(({ path: r, name, startup }) => {
      const marker = readMarker(r);
      const space = diskSpace(r);
      return { path: r, name, startup: !!startup, knownId: marker && known.has(marker) ? marker : null, ...space };
    });
  });

  // Returns [{ path, bookmark }]. In the App Store build several drives can be picked at once, and each
  // comes with a bookmark that lets the app read it again later.
  ipcMain.handle('drives:choose', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: MAS ? 'Choose the drives to catalog' : 'Choose a drive or folder to catalog',
      buttonLabel: 'Choose',
      defaultPath: process.platform === 'darwin' ? '/Volumes' : undefined,
      properties: ['openDirectory', ...(MAS ? ['multiSelections'] : [])],
      securityScopedBookmarks: MAS,
    });
    if (res.canceled) return null;
    return res.filePaths.map((p, i) => ({ path: p, bookmark: res.bookmarks ? res.bookmarks[i] || undefined : undefined }));
  });

  ipcMain.handle('drives:scan', (_e, opts) => runScan(opts, { background: false }));

  ipcMain.handle('drives:cancel', (_e, id) => {
    if (activeScan && (!id || activeScan.id === id)) activeScan.controller.abort();
    return true;
  });

  ipcMain.handle('drives:update', async (_e, id, patch) => {
    const allowed = {};
    if (typeof patch.name === 'string' && patch.name.trim()) allowed.name = patch.name.trim();
    if (typeof patch.notes === 'string') allowed.notes = patch.notes;
    let result = {};
    if (patch.options && typeof patch.options === 'object') {
      const d = store.getDrive(id);
      const before = driveOptions(d);
      const after = { ...before };
      for (const k of Object.keys(DEFAULT_OPTIONS)) if (typeof patch.options[k] === 'boolean') after[k] = patch.options[k];
      allowed.options = after;
      store.updateDrive(id, allowed);
      // Turning something off takes effect now; turning something on needs a scan.
      const strip = { previews: before.previews && !after.previews, metadata: before.metadata && !after.metadata };
      if (strip.previews || strip.metadata) {
        if (activeScan && activeScan.id === id) throw new Error('Wait for the current scan of this drive to finish.');
        const before = store.thumbBytes(id);
        await q('strip', id, strip); // rewrites the catalog on the background thread
        const after = await store.refreshThumbBytes(id);
        result.freed = strip.previews ? Math.max(0, before - after) : 0;
      }
      const needsScan = (!before.previews && after.previews) || (!before.metadata && after.metadata) || before.hidden !== after.hidden;
      if (needsScan) {
        const st = driveStatus(store.getDrive(id));
        if (st.online) {
          queueAutoScan(id, st.rootPath, true);
          result.rescanning = true;
        } else {
          result.pending = true;
        }
      }
      return { drive: store.getDrive(id), ...result };
    }
    return { drive: store.updateDrive(id, allowed) };
  });

  ipcMain.handle('drives:remove', async (_e, id) => {
    const d = store.getDrive(id);
    if (!d) return false;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Remove "${d.name}" from Drive Manifest?`,
      detail: 'This deletes the catalog and previews stored on this computer. Nothing on the drive itself is touched.',
    });
    if (response !== 0) return false;
    const st = driveStatus(d);
    if (st.online && readMarker(st.rootPath) === id) {
      for (const name of [MARKER, OLD_MARKER]) fs.rmSync(path.join(st.rootPath, name), { force: true });
    }
    if (activeScan && activeScan.id === id) activeScan.controller.abort();
    await q('close', id);
    endAccess(id);
    store.removeDrive(id);
    return true;
  });

  const names = () => store.listDrives().map((d) => ({ id: d.id, name: d.name }));

  ipcMain.handle('catalog:browse', (_e, id, dir) => q('browse', id, dir || ''));

  ipcMain.handle('catalog:search', async (_e, opts) => {
    const r = await q('search', names(), opts);
    if (r.folders) return { ...r, items: r.items.map((i) => ({ d: i.d, ...i.folder })) };
    return { ...r, items: r.items.map((i) => ({ d: i.d, ...i.f })) };
  });

  ipcMain.handle('catalog:compare', (_e, a, b, mode) => q('compare', a, b, mode));

  ipcMain.handle('catalog:copies', async (_e, opts) => {
    const r = await q('copies', names(), opts);
    return { ...r, groups: r.groups.map((g) => ({ ...g, locations: g.locations.map((l) => ({ d: l.d, ...l.f })) })) };
  });

  // Show each copy of the files selected in the Copies view in its own folder in Finder, with the file selected.
  ipcMain.handle('copies:reveal', async (_e, opts) => {
    const groups = (Array.isArray(opts.groups) ? opts.groups : []).filter((g) => g && Array.isArray(g.locations));
    const drives = new Map(drivesWithStatus().map((d) => [d.id, d]));
    const targets = [];
    let offline = 0, missing = 0;
    for (const g of groups) {
      for (const l of g.locations) {
        if (!l || typeof l.d !== 'string' || typeof l.p !== 'string' || l.p.split('/').includes('..')) continue;
        const d = drives.get(l.d);
        if (!d || !d.online) { offline++; continue; }
        const abs = path.join(d.rootPath, ...l.p.split('/'));
        if (!fs.existsSync(abs)) { missing++; continue; }
        targets.push(abs);
      }
    }
    const app = process.platform === 'darwin' ? 'Finder' : process.platform === 'win32' ? 'Explorer' : 'file manager';
    if (targets.length > 20) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: [`Open ${targets.length} Windows`, 'Cancel'], defaultId: 1, cancelId: 1,
        message: `Open ${targets.length} ${app} windows?`,
        detail: 'Each copy opens in its own folder, with the file selected.',
      });
      if (response !== 0) return { revealed: 0, offline, missing, total: groups.length, cancelled: true };
    }
    for (const abs of targets) {
      shell.showItemInFolder(abs);
      await new Promise((r) => setTimeout(r, 150)); // give Finder a moment between windows
    }
    log.info('copies', `Showed ${targets.length} copies of ${groups.length} selected files in ${app}`, {
      offline: offline || undefined, missing: missing || undefined,
    });
    return { revealed: targets.length, offline, missing, total: groups.length };
  });

  ipcMain.handle('catalog:stats', async (_e, id) => ({
    ...(await q('stats', id)),
    thumbBytes: store.thumbBytes(id),
    scanning: activeScan && activeScan.id === id ? { background: activeScan.background } : null,
  }));

  ipcMain.handle('file:open', async (_e, id, rel) => {
    const err = await shell.openPath(absPathFor(id, rel));
    if (err) log.warn('open', err, { file: rel });
    return err;
  });
  // Open a catalogued folder in Finder (the drive must be connected).
  ipcMain.handle('folder:open', async (_e, id, rel) => {
    const abs = rel ? absPathFor(id, rel) : absPathFor(id, '');
    const err = await shell.openPath(abs);
    if (err) throw new Error(err);
    return true;
  });

  ipcMain.handle('file:reveal', (_e, id, rel) => {
    shell.showItemInFolder(absPathFor(id, rel));
    return true;
  });

  ipcMain.handle('file:export', async (_e, opts) => {
    const res = await dialog.showSaveDialog(win, { title: 'Export results', defaultPath: 'drive-manifest-results.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (res.canceled) return null;
    const r = await q('exportCsv', names(), opts, res.filePath);
    return { path: res.filePath, rows: r.rows };
  });
}

// ---------- window ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 900,
    minHeight: 560,
    title: APP_NAME,
    backgroundColor: '#16171a',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

app.whenReady().then(() => {
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion(), copyright: `© 2026 ${STUDIO}`, credits: `by ${STUDIO}` });
  const dataDir = app.getPath('userData');
  log = new Log(dataDir, { version: app.getVersion(), onEntry: (e) => send('log-entry', e) });
  process.on('uncaughtException', (e) => log.error('app', e));
  process.on('unhandledRejection', (e) => log.error('app', e));
  log.info('app', `${APP_NAME} ${app.getVersion()} started`, { platform: `${process.platform} ${os.release()} ${process.arch}` });
  store = new Store(dataDir);
  queries = new QueryClient(dataDir, {
    // Log the first crash and then only occasionally, so a thread that can't start doesn't flood the log.
    onCrash: (e, inARow) => { if (inARow === 1 || inARow % 10 === 0) log.error('search', e, { inARow }); },
  });
  registerIpc();
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  createWindow();
  // Start watching once the UI has loaded so it receives the first events.
  win.webContents.once('did-finish-load', async () => {
    await migrateLibrary();
    pollDrives();
    setInterval(pollDrives, Number(process.env.SHELF_POLL_MS) || 3000);
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (activeScan) activeScan.controller.abort();
  if (queries) queries.stop();
  if (process.platform !== 'darwin') app.quit();
});
