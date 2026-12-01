'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { kindOf, extOf } = require('./kinds');

// Folders that are OS bookkeeping, never user content.
const SKIP_DIRS = new Set([
  '.Spotlight-V100', '.Trashes', '.fseventsd', '.DocumentRevisions-V100', '.TemporaryItems',
  '$RECYCLE.BIN', 'System Volume Information', '.Trash-1000', 'lost+found',
]);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.shelf-volume-id', '.drive-manifest-id']);

// exifr translates Orientation to text; map back to the EXIF number.
const ORIENT = { 'Horizontal (normal)': 1, 'Mirror horizontal': 2, 'Rotate 180': 3, 'Mirror vertical': 4, 'Mirror horizontal and rotate 270 CW': 5, 'Rotate 90 CW': 6, 'Mirror horizontal and rotate 90 CW': 7, 'Rotate 270 CW': 8 };

const EXIF_KINDS = new Set(['image', 'raw']);

// Bump when the metadata we read for a kind of file improves, so a rescan reads those files again
// even if they haven't changed. 2: videos read directly from MP4/MOV, plus Sony camera details.
const META_VERSION = 2;
const MEDIA_KINDS = new Set(['image', 'raw', 'video']);

function thumbKey(relPath) {
  return crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 20);
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

let exifr = null;
function getExifr() {
  if (!exifr) exifr = require('exifr');
  return exifr;
}

async function readExif(abs) {
  try {
    const d = await getExifr().parse(abs, {
      tiff: true, exif: true, gps: true, ifd1: false, xmp: false, icc: false, iptc: false,
      interop: false, translateValues: true, reviveValues: true,
    });
    if (!d) return null;
    const x = {};
    if (d.Make) x.make = String(d.Make).trim();
    if (d.Model) x.model = String(d.Model).trim();
    if (d.LensModel || d.Lens) x.lens = String(d.LensModel || d.Lens).trim();
    const taken = d.DateTimeOriginal || d.CreateDate || d.ModifyDate;
    if (taken instanceof Date && !isNaN(taken)) x.date = taken.getTime();
    if (d.ISO) x.iso = Number(Array.isArray(d.ISO) ? d.ISO[0] : d.ISO);
    if (d.FNumber) x.f = Number(d.FNumber);
    if (d.ExposureTime) x.exp = Number(d.ExposureTime);
    if (d.FocalLength) x.fl = Number(d.FocalLength);
    const w = d.ExifImageWidth || d.ImageWidth, h = d.ExifImageHeight || d.ImageHeight;
    if (w && h) { x.w = Number(w); x.h = Number(h); }
    const o = ORIENT[d.Orientation] || (typeof d.Orientation === 'number' ? d.Orientation : 0);
    if (o > 1) x.o = o;
    if (typeof d.latitude === 'number' && typeof d.longitude === 'number') { x.lat = d.latitude; x.lon = d.longitude; }
    for (const k of Object.keys(x)) if (typeof x[k] === 'number' && !isFinite(x[k])) delete x[k];
    return Object.keys(x).length ? x : null;
  } catch {
    return null;
  }
}

/** Run `fn` over items with at most `n` in flight. */
async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

/** Collects scan output in arrays. Handy for tests and small folders. */
function arraySink() {
  const out = { files: [], dirs: [], errors: [] };
  return {
    out,
    file: (f) => out.files.push(f),
    dir: (d) => out.dirs.push(d),
    error: (e) => out.errors.push(e),
  };
}

/**
 * Walk `root`, sending every folder, file and unreadable path to `sink` as it goes, so memory use
 * doesn't grow with the size of the drive.
 *
 * `previous` (optional) has get(relPath) and size: files whose size and mtime are unchanged reuse
 * their metadata and preview instead of reading the file again.
 *
 * Returns a summary: { fileCount, dirCount, bytes, kinds, errorCount, diff }.
 */
async function scanDrive({
  root, sink, previous = null, signal, onProgress = () => {},
  metadata = true, previews = true, hidden = false,
  thumbnailer = null, saveThumb = null, probeVideo = null, skip = [],
}) {
  // Follow shortcuts first (e.g. /Volumes/Macintosh HD -> /), so skip rules see real paths.
  root = path.resolve(root);
  try {
    root = await fs.promises.realpath(root);
  } catch { /* checked when the walk starts */ }
  // Absolute folders never to enter: other mounted drives, OS-managed volumes.
  const skipSet = new Set(skip.map((p) => path.resolve(p)).filter((p) => p !== root));
  let fileCount = 0, dirCount = 0, bytes = 0, errorCount = 0, mediaDone = 0;
  let matched = 0, changed = 0, added = 0;
  const kinds = {};
  let lastEmit = 0;
  let current = '';
  const emit = (force) => {
    const now = Date.now();
    if (!force && now - lastEmit < 150) return;
    lastEmit = now;
    onProgress({ phase: 'scan', files: fileCount, dirs: dirCount, bytes, current, mediaDone });
  };
  const aborted = () => signal && signal.aborted;

  async function processFile(childRel) {
    if (aborted()) return;
    const abs = path.join(root, childRel);
    let st;
    try {
      st = await fs.promises.stat(abs);
    } catch (e) {
      errorCount++;
      sink.error({ p: toPosix(childRel), error: e.code || e.message });
      return;
    }
    const p = toPosix(childRel);
    const f = { p, s: st.size, m: Math.round(st.mtimeMs), k: kindOf(p) };
    if (st.birthtimeMs && Math.abs(st.birthtimeMs - st.mtimeMs) > 1000) f.c = Math.round(st.birthtimeMs);

    const prev = previous ? previous.get(p) : undefined;
    const unchanged = prev && prev.s === f.s && prev.m === f.m;
    // Video metadata from an older version of the app is read again.
    const staleMeta = f.k === 'video' && (!previous || (previous.metaVersion || 1) < META_VERSION);
    if (prev) {
      matched++;
      if (!unchanged) changed++;
    } else if (previous) {
      added++;
    }

    if (MEDIA_KINDS.has(f.k) && (metadata || previews)) {
      if (unchanged) {
        if (metadata && prev.x && !staleMeta) f.x = prev.x;
        if (previews && prev.t) {
          f.t = prev.t;
          if (prev.tr) f.tr = prev.tr;
        }
      }
      if (metadata && !(unchanged && prev.x && !staleMeta)) {
        if (EXIF_KINDS.has(f.k)) {
          const x = await readExif(abs);
          if (x) f.x = x;
        } else if (f.k === 'video' && probeVideo) {
          const x = await probeVideo(abs).catch(() => null);
          if (x) f.x = x;
        }
      }
      if (previews && thumbnailer && saveThumb && !(unchanged && prev.t)) {
        try {
          // A thumbnailer returns a Buffer, or { buf, oriented } when it already applied EXIF rotation.
          const res = await thumbnailer(abs, f.k, extOf(f.p), f.s);
          const buf = Buffer.isBuffer(res) ? res : res && res.buf;
          if (buf && buf.length) {
            f.t = thumbKey(f.p);
            await saveThumb(f.t, buf);
            const oriented = !Buffer.isBuffer(res) && res.oriented;
            if (!oriented && f.x && f.x.o > 1) f.tr = f.x.o;
            else delete f.tr;
          }
        } catch { /* preview is best effort */ }
      }
      mediaDone++;
    }

    fileCount++;
    bytes += f.s;
    const k = (kinds[f.k] ||= { count: 0, bytes: 0 });
    k.count++;
    k.bytes += f.s;
    current = p;
    sink.file(f);
    emit(false);
  }

  const stack = [''];
  while (stack.length) {
    if (aborted()) throw new Error('Scan cancelled');
    const rel = stack.pop();
    const absDir = path.join(root, rel);
    let dh;
    try {
      dh = await fs.promises.opendir(absDir);
    } catch (e) {
      // If the top folder is unreadable the drive is gone (unplugged mid-scan). Never save a near-empty catalog.
      if (!rel) throw new Error(`Can't read ${root} (${e.code || e.message})`);
      errorCount++;
      sink.error({ p: toPosix(rel), error: e.code || e.message });
      continue;
    }
    sink.dir(toPosix(rel));
    dirCount++;
    const batch = [];
    const seen = new Set();
    const take = (name, isDir, isFile, isLink) => {
      seen.add(name);
      if (!hidden && name.startsWith('.')) return;
      if (SKIP_FILES.has(name) || name.startsWith('._')) return;
      if (isLink) return;
      const childRel = rel ? path.join(rel, name) : name;
      if (isDir) {
        // macOS bundles (e.g. .fcpbundle, .photoslibrary) are indexed as folders too, which keeps them browsable.
        if (!SKIP_DIRS.has(name) && !skipSet.has(path.join(root, childRel))) stack.push(childRel);
      } else if (isFile) {
        batch.push(childRel);
      }
    };
    try {
      for await (const ent of dh) take(ent.name, ent.isDirectory(), ent.isFile(), ent.isSymbolicLink());
    } catch (e) {
      if (!fs.existsSync(root)) throw new Error(`Can't read ${root} (${e.code || e.message})`);
      // One unreadable entry (e.g. a vanished /dev/fd handle: EBADF) aborts directory iteration.
      // Re-list the folder by name and check entries one at a time, skipping only the ones that fail.
      let names = [];
      try {
        names = await fs.promises.readdir(absDir);
      } catch (e2) {
        errorCount++;
        sink.error({ p: toPosix(rel), error: e2.code || e2.message });
      }
      for (const name of names) {
        if (seen.has(name)) continue;
        try {
          const st = await fs.promises.lstat(path.join(absDir, name));
          take(name, st.isDirectory(), st.isFile(), st.isSymbolicLink());
        } catch (e3) {
          errorCount++;
          sink.error({ p: toPosix(rel ? path.join(rel, name) : name), error: e3.code || e3.message });
        }
      }
    }
    // Stat files in parallel; media work (EXIF, previews) is the slow part, so keep that pool modest.
    await pool(batch, 8, processFile);
    current = toPosix(rel);
    emit(false);
  }
  if (aborted()) throw new Error('Scan cancelled');
  emit(true);

  const diff = previous ? { added, removed: Math.max(0, previous.size - matched), changed } : null;
  return { fileCount, dirCount, bytes, kinds, errorCount, diff };
}

module.exports = { scanDrive, arraySink, thumbKey, readExif, META_VERSION };
