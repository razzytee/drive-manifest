'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { scanDrive, META_VERSION } = require('../src/core/scanner');
const { Store } = require('../src/core/store');
const { QueryEngine, compileQuery, parseSize } = require('../src/core/query');
const { Log } = require('../src/core/log');
const media = require('../src/core/media');

const FIX = path.join(__dirname, 'fixtures');

function makeDrive(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-drive-'));
  for (const [rel, content] of Object.entries(spec)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (content && content.copy) fs.copyFileSync(path.join(FIX, content.copy), abs);
    else if (content === null) fs.mkdirSync(abs, { recursive: true });
    else fs.writeFileSync(abs, content);
  }
  return root;
}

const driveA = makeDrive({
  'Photos/2023/sunset.jpg': { copy: 'sunset.jpg' },
  'Photos/2023/plain.png': { copy: 'plain.png' },
  'Footage/A001/clip.mp4': { copy: 'clip.mp4' },
  'Docs/notes.txt': 'hello world',
  'Docs/budget.xlsx': 'x'.repeat(2000),
  'Empty/Nested': null,
  '.DS_Store': 'junk',
  '._sunset.jpg': 'junk',
});
const driveB = makeDrive({
  'Backup/sunset.jpg': { copy: 'sunset.jpg' },
  'Docs/notes.txt': 'hello world, edited',
  'Docs/budget.xlsx': 'x'.repeat(2000),
  'Other/only-on-b.mov': 'mov',
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-data-'));
let store, engine, A, B;
const drives = () => store.listDrives().map((d) => ({ id: d.id, name: d.name }));

/** Scan a folder into the store the same way the app does. */
async function catalog(root, { id, name, previous = true, ...opts } = {}) {
  id = id || store.newId();
  const writer = store.beginCatalog(id);
  const prev = previous ? store.openPrevious(id) : null;
  const thumbs = store.thumbsFor(id);
  fs.mkdirSync(thumbs, { recursive: true });
  try {
    const scan = await scanDrive({
      root, previous: prev,
      sink: { file: (f) => writer.addFile(f), dir: (d) => writer.addDir(d), error: (e) => writer.addError(e) },
      saveThumb: (key, buf) => fs.promises.writeFile(path.join(thumbs, `${key}.jpg`), buf),
      probeVideo: media.probeVideo,
      ...opts,
    });
    if (prev) prev.close();
    if (engine) engine.close(id);
    writer.commit({ metaVersion: META_VERSION });
    await store.finishCatalog({ id, name: name || path.basename(root), rootPath: root, scannedAt: Date.now(), fileCount: scan.fileCount, bytes: scan.bytes });
    return { id, scan };
  } catch (e) {
    writer.abort();
    if (prev) prev.close();
    throw e;
  }
}

const sortedPaths = (r) => r.items.map((i) => i.f.p).sort();

test('scan writes a catalog database with metadata and previews', async () => {
  store = new Store(dataDir);
  engine = new QueryEngine(dataDir);
  const progress = [];
  const res = await catalog(driveA, {
    name: 'Archive A',
    onProgress: (p) => progress.push(p),
    thumbnailer: async (abs, kind) => (kind === 'video' ? media.videoFrame(abs) : fs.readFileSync(abs)),
  });
  A = res.id;
  assert.strictEqual(res.scan.fileCount, 5);
  assert.ok(progress.length > 0);
  const all = engine.search(drives(), { query: '', kind: null, sort: 'path' });
  assert.strictEqual(all.total, 0, 'an empty query returns nothing');
  const files = engine.search(drives(), { query: '*', sort: 'path' });
  assert.deepStrictEqual(files.items.map((i) => i.f.p), [
    'Docs/budget.xlsx', 'Docs/notes.txt', 'Footage/A001/clip.mp4', 'Photos/2023/plain.png', 'Photos/2023/sunset.jpg',
  ]);
  const jpg = files.items.find((i) => i.f.n === 'sunset.jpg').f;
  assert.strictEqual(jpg.k, 'image');
  assert.deepStrictEqual([jpg.x.make, jpg.x.model, jpg.x.iso, jpg.x.lens], ['SONY', 'ILCE-7M4', 1600, 'FE 35mm F1.8']);
  assert.ok(jpg.t && fs.existsSync(store.thumbPath(A, jpg.t)), 'jpg has a preview on disk');
  if (media.hasFfprobe) {
    const mp4 = files.items.find((i) => i.f.k === 'video').f;
    assert.strictEqual(mp4.x.w, 320);
    assert.strictEqual(mp4.x.codec, 'h264');
    assert.ok(Math.abs(mp4.x.dur - 3) < 0.2);
    assert.ok(mp4.t, 'video has a preview frame');
  }
  B = (await catalog(driveB, { name: 'Backup B', previews: false })).id;
  // Reopen from disk to prove persistence.
  store = new Store(dataDir);
  assert.deepStrictEqual(store.listDrives().map((d) => d.name).sort(), ['Archive A', 'Backup B']);
  assert.ok(store.thumbBytes(A) > 0);
});

test('rescan reuses metadata and previews for unchanged files, and reports changes', async () => {
  let thumbCalls = 0;
  // Only media files without a preview (e.g. video when ffmpeg isn't installed) should be retried.
  const missing = engine.search(drives(), { query: 'drive:archive kind:image,raw,video -has:preview' }).total;
  fs.writeFileSync(path.join(driveA, 'Docs/new.txt'), 'new');
  let scan;
  try {
    ({ scan } = await catalog(driveA, { id: A, name: 'Archive A', thumbnailer: async () => { thumbCalls++; return Buffer.from('x'); } }));
  } finally {
    fs.rmSync(path.join(driveA, 'Docs/new.txt'));
  }
  assert.strictEqual(thumbCalls, missing, 'files that already had a preview were not redone');
  assert.deepStrictEqual(scan.diff, { added: 1, removed: 0, changed: 0 });
  const jpg = engine.search(drives(), { query: 'sunset drive:archive' }).items[0].f;
  assert.strictEqual(jpg.x.model, 'ILCE-7M4');
  assert.ok(fs.existsSync(store.thumbPath(A, jpg.t)), 'reused preview was kept');
  await catalog(driveA, { id: A, name: 'Archive A', thumbnailer: async () => Buffer.from('x') });
});

test('query language', () => {
  assert.strictEqual(parseSize('1.5gb'), 1.5e9);
  const paths = (q) => sortedPaths(engine.search(drives(), { query: q, sort: 'path' }));
  assert.deepStrictEqual(paths('sunset'), ['Backup/sunset.jpg', 'Photos/2023/sunset.jpg']);
  assert.deepStrictEqual(paths('SUNSET'), ['Backup/sunset.jpg', 'Photos/2023/sunset.jpg']);
  assert.deepStrictEqual(paths('camera:sony iso:>800'), ['Backup/sunset.jpg', 'Photos/2023/sunset.jpg']);
  assert.deepStrictEqual(paths('lens:"35mm" drive:archive'), ['Photos/2023/sunset.jpg']);
  assert.deepStrictEqual(paths('taken:2023-05'), ['Backup/sunset.jpg', 'Photos/2023/sunset.jpg']);
  assert.deepStrictEqual(paths('taken:<2023'), []);
  assert.deepStrictEqual(paths('kind:document size:>1kb'), ['Docs/budget.xlsx', 'Docs/budget.xlsx']);
  assert.deepStrictEqual(paths('ext:png,mov'), ['Other/only-on-b.mov', 'Photos/2023/plain.png']);
  assert.deepStrictEqual(paths('*.TXT -drive:backup'), ['Docs/notes.txt']);
  assert.deepStrictEqual(paths('in:footage'), ['Footage/A001/clip.mp4']);
  assert.deepStrictEqual(paths('has:exif kind:image -in:backup'), ['Photos/2023/sunset.jpg']);
  assert.deepStrictEqual(paths('kind:image -iso:>800'), ['Photos/2023/plain.png'], 'negation includes files without the field');
  assert.deepStrictEqual(paths('100%'), [], 'LIKE wildcards in the query are literal');
  if (media.hasFfprobe) assert.deepStrictEqual(paths('kind:video duration:2..4 codec:h264'), ['Footage/A001/clip.mp4']);
  assert.deepStrictEqual(compileQuery('bogus:1').errors, ['Unknown filter "bogus:"']);
  assert.deepStrictEqual(compileQuery('size:huge').errors, ['Couldn\'t read "size:huge"']);
  const bySize = engine.search(drives(), { query: 'kind:document', sort: 'size' });
  assert.strictEqual(bySize.items[0].f.n, 'budget.xlsx');
  const limited = engine.search(drives(), { query: '*', sort: 'name', limit: 3 });
  assert.strictEqual(limited.items.length, 3);
  assert.strictEqual(limited.total, 9);
  assert.ok(limited.truncated);
});

test('browse folders with rolled-up sizes', () => {
  const root = engine.browse(A, '');
  assert.deepStrictEqual(root.folders.map((f) => f.name), ['Docs', 'Empty', 'Footage', 'Photos']);
  const docs = root.folders.find((f) => f.name === 'Docs');
  assert.strictEqual(docs.count, 2);
  assert.strictEqual(docs.bytes, 2000 + 11);
  assert.strictEqual(root.folders.find((f) => f.name === 'Photos').count, 2);
  assert.deepStrictEqual(engine.browse(A, 'Empty').folders.map((f) => f.name), ['Nested']);
  assert.deepStrictEqual(engine.browse(A, 'Photos/2023').files.map((f) => f.n), ['plain.png', 'sunset.jpg']);
  assert.strictEqual(engine.browse(A, 'nope').exists, false);
});

test('compare drives', () => {
  const byPath = engine.compare(A, B, 'path');
  assert.deepStrictEqual(byPath.counts, { onlyA: 3, onlyB: 2, changed: 1, both: 1 });
  assert.strictEqual(byPath.changed[0].a.p, 'Docs/notes.txt');
  const byName = engine.compare(A, B, 'name');
  assert.deepStrictEqual(byName.counts, { onlyA: 3, onlyB: 2, changed: 0, both: 2 });
});

test('duplicates and single-copy files', () => {
  const d = engine.copies(drives(), { mode: 'duplicates' });
  assert.deepStrictEqual(d.groups.map((g) => g.name).sort(), ['budget.xlsx', 'sunset.jpg']);
  assert.strictEqual(d.groups.find((g) => g.name === 'sunset.jpg').locations.length, 2);
  const u = engine.copies(drives(), { mode: 'unique', driveId: A });
  assert.deepStrictEqual(u.groups.map((g) => g.name).sort(), ['clip.mp4', 'notes.txt', 'plain.png']);
  assert.strictEqual(engine.copies(drives(), { mode: 'duplicates', minSize: 1e6 }).total, 0);
  assert.deepStrictEqual(fs.readdirSync(path.join(dataDir, 'tmp')), [], 'scratch database is cleaned up');
});

test('drive stats', () => {
  const st = engine.stats(A);
  assert.deepStrictEqual(st.cameras.map((c) => c.key), ['Sony a7 IV']);
  assert.ok(st.exts.find((e) => e.key === 'mp4'));
  assert.ok(st.years.length >= 1);
});

test('rescan honours settings that were turned off', async () => {
  await catalog(driveA, { id: A, name: 'Archive A', metadata: false, previews: false });
  const all = engine.search(drives(), { query: 'drive:archive *' });
  assert.ok(all.items.every((i) => !i.f.t && !i.f.x), 'old previews/metadata are not carried over');
  assert.strictEqual(store.thumbBytes(A), 0, 'unused previews deleted');
  await catalog(driveA, { id: A, name: 'Archive A', thumbnailer: async (abs) => fs.readFileSync(abs) });
});

test('stripCatalog removes previews and metadata in place', async () => {
  assert.ok(store.thumbBytes(A) > 0);
  engine.close(A);
  const freed = await store.stripCatalog(A, { previews: true });
  assert.ok(freed > 0);
  assert.strictEqual(store.thumbBytes(A), 0);
  let files = engine.search(drives(), { query: 'drive:archive *' }).items.map((i) => i.f);
  assert.ok(files.every((f) => !f.t));
  assert.ok(files.some((f) => f.x), 'metadata kept');
  engine.close(A);
  await store.stripCatalog(A, { metadata: true });
  files = engine.search(drives(), { query: 'drive:archive *' }).items.map((i) => i.f);
  assert.ok(files.every((f) => !f.x));
  assert.strictEqual(files.length, 5);
});

test('a drive that disappears aborts the scan and keeps the old catalog', async () => {
  await assert.rejects(catalog(path.join(os.tmpdir(), 'shelf-not-there-' + Date.now()), { id: B }), /Can't read/);
  assert.strictEqual(engine.search(drives(), { query: 'drive:backup *' }).total, 4);
  assert.ok(!fs.existsSync(`${store.catalogFile(B)}.tmp`), 'temporary catalog removed');
});

test('renaming a drive', () => {
  store.updateDrive(B, { name: 'Renamed B' });
  assert.strictEqual(engine.search(drives(), { query: 'drive:renamed *' }).total, 4);
});

test('catalogs from older versions are upgraded', async () => {
  const s2 = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-legacy-')));
  // v1: one JSON document
  s2.drives.push({ id: 'v1', name: 'Old one', rootPath: '/x', scannedAt: 1 });
  fs.writeFileSync(s2.legacyFiles('v1')[1], zlib.gzipSync(JSON.stringify({
    version: 1, files: [{ p: 'Old/clip.mov', s: 5, m: 1, k: 'video', x: { dur: 12 } }], dirs: ['Old'], errors: [],
  })));
  // v2: gzipped NDJSON
  s2.drives.push({ id: 'v2', name: 'Old two', rootPath: '/y', scannedAt: 1 });
  const lines = [{ version: 2 }, 'A', 'A/B', { p: 'A/B/x.jpg', s: 9, m: 2, k: 'image', x: { make: 'Canon' } }, { p: 'top.txt', s: 1, m: 3, k: 'document' }, { error: 'EACCES', p: 'Locked' }];
  fs.writeFileSync(s2.legacyFiles('v2')[0], zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n')));
  s2._writeIndex();
  assert.strictEqual(s2.legacyDrives().length, 2);
  assert.strictEqual(await s2.migrateLegacy(), 2);
  assert.strictEqual(s2.legacyDrives().length, 0);
  assert.ok(!fs.existsSync(s2.legacyFiles('v2')[0]), 'old file removed');
  const e2 = new QueryEngine(s2.dir);
  const ds = s2.listDrives();
  assert.strictEqual(e2.search(ds, { query: 'duration:>10' }).items[0].f.p, 'Old/clip.mov');
  assert.strictEqual(e2.search(ds, { query: 'camera:canon' }).items[0].f.p, 'A/B/x.jpg');
  assert.deepStrictEqual(e2.browse('v2', '').folders.map((f) => [f.name, f.count]), [['A', 1]]);
  assert.deepStrictEqual(e2.stats('v2').errors.map((r) => ({ ...r })), [{ p: 'Locked', error: 'EACCES' }]);
  e2.closeAll();
});

test('a catalog with millions of files: constant memory, fast queries', async () => {
  const N = Number(process.env.SHELF_BIG_TEST || 300000);
  const big = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-big-')));
  const w = big.beginCatalog('big');
  const heapBefore = process.memoryUsage().heapUsed;
  for (let day = 0; day < 300; day++) w.addDir(`Shoots/Day ${day}`);
  w.addDir('Shoots');
  w.addDir('');
  for (let i = 0; i < N; i++) {
    w.addFile({ p: `Shoots/Day ${i % 300}/C${String(i).padStart(8, '0')}.MOV`, s: 1000 + i, m: i, k: 'video', x: i % 2 ? { make: 'SONY', iso: 800 } : undefined });
  }
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
  w.commit({});
  await big.finishCatalog({ id: 'big', name: 'Big', rootPath: '/x', scannedAt: 1 });
  assert.ok(heapGrowth < 200e6, `writing should not hold files in memory (grew ${Math.round(heapGrowth / 1e6)} MB)`);
  const e = new QueryEngine(big.dir);
  const ds = big.listDrives();
  const t = Date.now();
  const r = e.search(ds, { query: 'camera:sony C0000', sort: 'size', limit: 100 });
  const took = Date.now() - t;
  assert.ok(r.total > 0 && r.items.length <= 100);
  assert.strictEqual(e.browse('big', 'Shoots').folders.length, 300);
  assert.strictEqual(e.browse('big', '').folders[0].count, N);
  console.log(`# ${N.toLocaleString()} files: heap +${Math.round(heapGrowth / 1e6)} MB while writing, search ${took} ms, db ${Math.round(big.catalogBytes('big') / 1e6)} MB`);
  e.closeAll();
});

test('activity log records, lists, reports and rotates', () => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-log-'));
  const seen = [];
  const log = new Log(logDir, { version: '9.9', onEntry: (e) => seen.push(e) });
  log.info('scan', 'Scanning Archive', { root: '/Volumes/Archive' });
  const err = Object.assign(new Error('ENAMETOOLONG: name too long'), { code: 'ENAMETOOLONG' });
  log.error('scan', err, { drive: 'Macintosh HD' });
  log.warn('scan', '3 files couldn\'t be read', { examples: ['a: EPERM'] });
  assert.strictEqual(seen.length, 3);
  const all = log.list();
  assert.deepStrictEqual(all.map((e) => e.level), ['warn', 'error', 'info'], 'newest first');
  assert.strictEqual(all[1].code, 'ENAMETOOLONG');
  assert.match(all[1].stack, /core\.test\.js/);
  assert.deepStrictEqual(log.list({ level: 'problems' }).map((e) => e.level), ['warn', 'error']);
  const report = log.report();
  assert.match(report, /^Drive Manifest 9\.9/);
  assert.match(report, /ERROR \[scan\] ENAMETOOLONG: name too long {2}\(drive=Macintosh HD code=ENAMETOOLONG\)/);
  // Rotation keeps the log bounded.
  const filler = 'x'.repeat(1000);
  for (let i = 0; i < 5300; i++) log.info('test', filler);
  assert.ok(fs.existsSync(log.old));
  assert.ok(fs.statSync(log.file).size < 5.5e6);
  log.clear();
  assert.deepStrictEqual(log.list().map((e) => e.message), ['Log cleared']);
});

test.after(() => engine && engine.closeAll());

test('scans never enter folders on the skip list (other drives, system volumes)', async () => {
  const root = makeDrive({ 'Users/me/a.txt': 'a', 'Volumes/External/b.txt': 'b', 'System/Volumes/Data/c.txt': 'c' });
  const s3 = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-skip-')));
  const w = s3.beginCatalog('x');
  const { arraySink } = require('../src/core/scanner');
  const sink = arraySink();
  await scanDrive({ root, sink, skip: [path.join(root, 'Volumes'), path.join(root, 'System/Volumes'), root] });
  w.abort();
  assert.deepStrictEqual(sink.out.files.map((f) => f.p), ['Users/me/a.txt']);
});

test('a folder that fails partway through listing loses only the bad entry', async () => {
  const root = makeDrive({ 'dev/fd/0': 'a', 'dev/fd/1': 'b', 'dev/fd/2': 'c', 'ok.txt': 'ok' });
  const { arraySink } = require('../src/core/scanner');
  const realOpendir = fs.promises.opendir;
  const realLstat = fs.promises.lstat;
  // Simulate macOS /dev/fd: iteration throws EBADF after the first entry, and one entry can't be lstat'ed.
  fs.promises.opendir = async (dir, ...rest) => {
    const d = await realOpendir(dir, ...rest);
    if (!dir.endsWith(path.join('dev', 'fd'))) return d;
    return {
      // Fail on the entry "1" itself, whatever order the file system lists entries in.
      async *[Symbol.asyncIterator]() {
        for await (const e of d) {
          if (e.name === '1') throw Object.assign(new Error(`EBADF: bad file descriptor, lstat '${dir}/1'`), { code: 'EBADF' });
          yield e;
        }
      },
    };
  };
  fs.promises.lstat = async (p, ...rest) => {
    if (p.endsWith(path.join('fd', '1'))) throw Object.assign(new Error('EBADF'), { code: 'EBADF' });
    return realLstat(p, ...rest);
  };
  try {
    const sink = arraySink();
    const r = await scanDrive({ root, sink });
    const files = sink.out.files.map((f) => f.p).sort();
    assert.ok(files.includes('ok.txt'));
    assert.strictEqual(files.filter((f) => f.startsWith('dev/fd/')).length, 2, 'two of three /dev/fd entries survive');
    assert.deepStrictEqual(sink.out.errors.map((e) => e.error), ['EBADF']);
    assert.strictEqual(r.errorCount, 1);
  } finally {
    fs.promises.opendir = realOpendir;
    fs.promises.lstat = realLstat;
  }
});

test('a drive given as a link is scanned at its real path, so skip rules apply', async () => {
  const real = makeDrive({ 'Users/me/a.txt': 'a', 'dev/fd/0': 'x' });
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-link-')), 'Macintosh HD');
  fs.symlinkSync(real, link);
  const { arraySink } = require('../src/core/scanner');
  const sink = arraySink();
  await scanDrive({ root: link, sink, skip: [path.join(fs.realpathSync(real), 'dev')] });
  assert.deepStrictEqual(sink.out.files.map((f) => f.p), ['Users/me/a.txt']);
});

// ---------- video metadata without ffmpeg ----------

const SONY_XML = (model, lens) => `<?xml version="1.0" encoding="UTF-8"?><NonRealTimeMeta xmlns="urn:schemas-professionalDisc:nonRealTimeMeta:ver.2.20"><CreationDate value="2024-03-09T17:45:12+00:00"/><VideoFormat><VideoFrame videoCodec="AVC_3840_2160_HP@L51" captureFps="119.88p" formatFps="23.98p"/></VideoFormat><Device manufacturer="Sony" modelName="${model}" serialNo="1"/><Lens modelName="${lens}"/></NonRealTimeMeta>`;

/** A copy of the fixture clip with Sony's XML appended in a top-level uuid box, as XAVC files carry it. */
function sonyClip(dir, name, model, lens) {
  const file = path.join(dir, name);
  fs.copyFileSync(path.join(FIX, 'clip.mp4'), file);
  const body = Buffer.concat([Buffer.alloc(16), Buffer.from(SONY_XML(model, lens))]);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write('uuid', 4, 'latin1');
  fs.appendFileSync(file, Buffer.concat([head, body]));
  return file;
}

test('MP4/MOV files are read directly, including Sony camera details (embedded and sidecar)', async () => {
  const { readMp4 } = require('../src/core/mp4');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-mp4-'));
  const plain = await readMp4(path.join(FIX, 'clip.mp4'));
  assert.deepStrictEqual([plain.dur, plain.w, plain.h, plain.codec, plain.fps], [3, 320, 240, 'h264', 24]);

  const fx6 = await readMp4(sonyClip(dir, 'C0001.MP4', 'ILME-FX6V', 'FE 24-70mm F2.8 GM II'));
  assert.strictEqual(fx6.make, 'Sony');
  assert.strictEqual(fx6.model, 'ILME-FX6V');
  assert.strictEqual(fx6.lens, 'FE 24-70mm F2.8 GM II');
  assert.strictEqual(fx6.date, Date.parse('2024-03-09T17:45:12Z'));
  assert.strictEqual(fx6.dur, 3, 'still reads the clip itself');

  fs.copyFileSync(path.join(FIX, 'clip.mp4'), path.join(dir, 'C0002.MP4'));
  fs.writeFileSync(path.join(dir, 'C0002M01.XML'), SONY_XML('ILCE-7SM3', 'FE 35mm F1.4 GM'));
  const a7s3 = await readMp4(path.join(dir, 'C0002.MP4'));
  assert.deepStrictEqual([a7s3.model, a7s3.lens], ['ILCE-7SM3', 'FE 35mm F1.4 GM']);

  fs.writeFileSync(path.join(dir, 'notes.mp4'), 'not really a video');
  assert.strictEqual(await readMp4(path.join(dir, 'notes.mp4')), null);
});

test('ProRes and Apple camera tags are read without ffmpeg', { skip: !media.hasFfmpeg && 'needs ffmpeg to make the test files' }, async () => {
  const { readMp4 } = require('../src/core/mp4');
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-mov-'));
  const ff = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', ...args]);
  ff('-i', 'testsrc2=duration=1:size=1920x1080:rate=50', '-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', path.join(dir, 'hq.mov'));
  ff('-i', 'testsrc2=duration=2:size=1280x720:rate=24000/1001', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart+use_metadata_tags',
    '-metadata', 'com.apple.quicktime.make=Apple', '-metadata', 'com.apple.quicktime.model=iPhone 15 Pro', path.join(dir, 'phone.mov'));
  const hq = await readMp4(path.join(dir, 'hq.mov'));
  assert.deepStrictEqual([hq.codec, hq.w, hq.h, hq.fps, hq.dur], ['prores 422 hq', 1920, 1080, 50, 1]);
  const phone = await readMp4(path.join(dir, 'phone.mov'));
  assert.deepStrictEqual([phone.make, phone.model, phone.fps], ['Apple', 'iPhone 15 Pro', 23.98]);
});

test('camera search understands friendly names for model codes', async () => {
  const { modelCodesMatching, norm } = require('../src/core/cameras');
  assert.strictEqual(norm('α7S III'), 'a7s3');
  assert.strictEqual(norm('Sony a7siii'), 'a7s3');
  assert.ok(modelCodesMatching('a7siii').includes('ILCE-7SM3'));
  assert.ok(modelCodesMatching('a7s3').includes('ILCE-7SM3'));
  assert.ok(!modelCodesMatching('a7s3').includes('ILCE-7SM2'));
  assert.ok(modelCodesMatching('fx6').includes('ILME-FX6V'));
  assert.ok(modelCodesMatching('a7rv').includes('ILCE-7RM5'));

  const footage = makeDrive({ 'Day 1/readme.txt': 'x' });
  sonyClip(path.join(footage, 'Day 1'), 'C0001.MP4', 'ILME-FX6V', 'FE 24-70mm F2.8 GM II');
  fs.copyFileSync(path.join(FIX, 'clip.mp4'), path.join(footage, 'Day 1', 'C0002.MP4'));
  fs.writeFileSync(path.join(footage, 'Day 1', 'C0002M01.XML'), SONY_XML('ILCE-7SM3', 'FE 35mm F1.4 GM'));
  fs.writeFileSync(path.join(footage, 'GOPR0001.GPR'), 'gopro raw');
  const { id } = await catalog(footage, { name: 'Sony card', previews: false });
  const find = (q) => engine.search(drives(), { query: `drive:"sony card" ${q}`, sort: 'path' }).items.map((i) => i.f.n);
  assert.deepStrictEqual(find('camera:fx6'), ['C0001.MP4']);
  assert.deepStrictEqual(find('camera:a7siii'), ['C0002.MP4']);
  assert.deepStrictEqual(find('camera:"Sony a7S III"'), ['C0002.MP4']);
  assert.deepStrictEqual(find('camera:sony kind:video'), ['C0001.MP4', 'C0002.MP4']);
  assert.deepStrictEqual(find('lens:"24-70"'), ['C0001.MP4']);
  assert.deepStrictEqual(find('kind:raw'), ['GOPR0001.GPR'], 'GoPro RAW counts as a RAW photo');
  const clip = engine.search(drives(), { query: 'camera:fx6' }).items[0].f;
  assert.strictEqual(clip.x.alias, 'FX6');
  assert.deepStrictEqual(engine.stats(id).cameras.map((c) => c.key).sort(), ['Sony FX6', 'Sony a7S III']);
});

test('a rescan re-reads video metadata saved by an older version, even for unchanged clips', async () => {
  const card = makeDrive({});
  fs.copyFileSync(path.join(FIX, 'clip.mp4'), path.join(card, 'C0003.MP4'));
  const id = store.newId();
  // An old catalog: the clip was read without its Sony details, and no metadata version recorded.
  const w = store.beginCatalog(id);
  const st = fs.statSync(path.join(card, 'C0003.MP4'));
  w.addDir('');
  w.addFile({ p: 'C0003.MP4', s: st.size, m: Math.round(st.mtimeMs), k: 'video', x: { dur: 3 } });
  w.commit({});
  await store.finishCatalog({ id, name: 'Old card', rootPath: card, scannedAt: 1 });
  fs.writeFileSync(path.join(card, 'C0003M01.XML'), SONY_XML('ILME-FX3', 'FE 20mm F1.8 G'));
  await catalog(card, { id, name: 'Old card', previews: false, metadata: true });
  assert.deepStrictEqual(engine.search(drives(), { query: 'camera:fx3' }).items.map((i) => i.f.n), ['C0003.MP4']);
});

test('folder search: names, where they sit, size and drive; kind:folder in the query', async () => {
  const root = makeDrive({
    'Clients/Anu Patel/2024 Wedding/a.mov': 'x'.repeat(5000),
    'Clients/Anu Patel/notes.txt': 'n',
    'Clients/Manuel/b.mov': 'y'.repeat(100),
    'Personal/Annual report/c.pdf': 'z',
    'Personal/Anu holiday/d.jpg': 'p'.repeat(50),
  });
  await catalog(root, { name: 'Folder test', previews: false });
  const names = (opts) => engine.search(drives(), { sort: 'path', ...opts, query: `drive:"folder test" ${opts.query || ''}` });
  const r = names({ query: 'anu', kind: 'folder' });
  assert.ok(r.folders);
  assert.deepStrictEqual(r.items.map((i) => i.folder.p), ['Clients/Anu Patel', 'Clients/Manuel', 'Personal/Anu holiday'], '"Annual" doesn\'t contain "anu"');
  const anuPatel = r.items[0].folder;
  assert.deepStrictEqual([anuPatel.n, anuPatel.parent, anuPatel.count, anuPatel.bytes], ['Anu Patel', 'Clients', 2, 5001]);
  // Typed instead of chosen from the menu, with a wildcard on the whole name.
  assert.deepStrictEqual(names({ query: 'kind:folder anu*' }).items.map((i) => i.folder.n), ['Anu Patel', 'Anu holiday']);
  assert.deepStrictEqual(names({ query: 'kind:folder anu in:personal' }).items.map((i) => i.folder.n), ['Anu holiday']);
  assert.deepStrictEqual(names({ query: 'kind:folder nnu' }).items.map((i) => i.folder.n), ['Annual report']);
  assert.deepStrictEqual(names({ query: 'kind:folder size:>1kb' }).items.map((i) => i.folder.p), ['Clients', 'Clients/Anu Patel', 'Clients/Anu Patel/2024 Wedding']);
  const bySize = names({ query: 'anu', kind: 'folder', sort: 'size' }).items.map((i) => i.folder.n);
  assert.strictEqual(bySize[0], 'Anu Patel');
  assert.deepStrictEqual(names({ query: 'kind:folder camera:sony' }).errors, ['"camera:" doesn\'t apply to folders']);
  assert.strictEqual(engine.search(drives(), { query: 'drive:nomatch kind:folder anu' }).total, 0);
  // Plain searches still return files.
  assert.ok(!names({ query: 'anu' }).folders);
});
