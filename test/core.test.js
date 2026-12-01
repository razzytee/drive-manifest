'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { scanDrive } = require('../src/core/scanner');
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
    writer.commit({});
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
  assert.deepStrictEqual(st.cameras.map((c) => c.key), ['SONY ILCE-7M4']);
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
      async *[Symbol.asyncIterator]() {
        let n = 0;
        for await (const e of d) {
          if (n++ === 1) throw Object.assign(new Error(`EBADF: bad file descriptor, lstat '${dir}/1'`), { code: 'EBADF' });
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

test('shortcut folder for duplicates: one folder per file, largest first, real files untouched', () => {
  const { buildShortcutFolder, safeName } = require('../src/core/reveal');
  const a = makeDrive({ 'Footage/clip.mov': 'x'.repeat(50), 'Docs/report.pdf': 'pdf', 'gone.txt': 'g' });
  const b = makeDrive({ 'Backup/clip.mov': 'x'.repeat(50), 'Backup/report.pdf': 'pdf' });
  fs.rmSync(path.join(a, 'gone.txt')); // catalogued, then deleted from the drive
  const roots = { A: a, B: b, C: null }; // C isn't connected
  const groups = [
    { name: 'clip.mov', size: 50, locations: [{ d: 'A', p: 'Footage/clip.mov' }, { d: 'B', p: 'Backup/clip.mov' }, { d: 'C', p: 'x/clip.mov' }] },
    { name: 'report.pdf', size: 3, locations: [{ d: 'A', p: 'Docs/report.pdf' }, { d: 'B', p: 'Backup/report.pdf' }] },
    { name: 'gone.txt', size: 1, locations: [{ d: 'A', p: 'gone.txt' }, { d: 'C', p: 'gone.txt' }] },
  ];
  const opts = {
    resolve: (d, p) => (roots[d] ? path.join(roots[d], p) : null),
    driveName: (d) => ({ A: 'Archive', B: 'Backup', C: 'Shelf drive' })[d],
  };
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-links-')), 'Duplicates');
  const r = buildShortcutFolder(dir, groups, opts);
  assert.deepStrictEqual(r, { linked: 4, offline: 2, missing: 1, groups: 2 });
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['1 clip.mov — 3 copies, 50 B', '2 report.pdf — 2 copies, 3 B']);
  const clipDir = path.join(dir, '1 clip.mov — 3 copies, 50 B');
  assert.deepStrictEqual(fs.readdirSync(clipDir).sort(), ['Archive – clip.mov', 'Backup – clip.mov']);
  assert.strictEqual(fs.readlinkSync(path.join(clipDir, 'Archive – clip.mov')), path.join(a, 'Footage/clip.mov'));
  // Removing the shortcuts never touches the real files.
  fs.rmSync(dir, { recursive: true });
  assert.ok(fs.existsSync(path.join(a, 'Footage/clip.mov')) && fs.existsSync(path.join(b, 'Backup/clip.mov')));
  // Rebuilding replaces the old folder; "unique" mode lists files directly, with clashing names numbered.
  const u = buildShortcutFolder(dir, [
    { name: 'clip.mov', size: 50, locations: [{ d: 'A', p: 'Footage/clip.mov' }] },
    { name: 'clip.mov', size: 9, locations: [{ d: 'A', p: 'Footage/clip.mov' }] },
  ], { ...opts, mode: 'unique' });
  assert.strictEqual(u.linked, 2);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['Archive – clip (2).mov', 'Archive – clip.mov']);
  assert.strictEqual(safeName('a/b:c?.mov'), 'a-b-c-.mov');
});
