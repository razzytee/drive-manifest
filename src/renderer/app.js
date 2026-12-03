'use strict';
/* global shelf */

// ---------- tiny DOM helper (never uses innerHTML for data) ----------

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
      else if (k === 'value') n.value = v;
      else if (k === 'checked') n.checked = !!v;
      else n.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return n;
}

/** replaceChildren that skips null/false and flattens arrays. */
function setKids(node, ...kids) {
  node.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.5-4.5',
  drive: 'M3 13h18v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5zM3 13l2.5-7h13l2.5 7M7 17h.01M11 17h.01',
  copies: 'M8 8h11v11H8zM5 16V5h11',
  compare: 'M8 3v18M16 3v18M3 8l5-5 5 5M11 16l5 5 5-5',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  raw: 'M4 8h3l2-3h6l2 3h3v11H4zM12 11a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  audio: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  document: 'M6 3h8l5 5v13H6zM14 3v5h5M9 13h7M9 17h7',
  project: 'M4 4h16v16H4zM4 9h16M9 9v11',
  archive: 'M4 4h16v4H4zM5 8v12h14V8M10 12h4',
  code: 'M9 8l-5 4 5 4M15 8l5 4-5 4',
  other: 'M6 3h8l5 5v13H6zM14 3v5h5',
  open: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  reveal: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5zM12 11v5M9.5 13.5 12 16l2.5-2.5',
  copy: 'M9 9h11v11H9zM5 15V4h11',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  rescan: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  export: 'M12 3v12M7 10l5 5 5-5M4 19h16',
  x: 'M6 6l12 12M18 6 6 18',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
};
function icon(name, cls) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  if (cls) s.setAttribute('class', cls);
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.other);
  s.append(p);
  return s;
}

// ---------- formatting ----------

function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1000) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 1000 && i < u.length - 1);
  return `${n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)} ${u[i]}`;
}
const fmtNum = (n) => (n == null ? '—' : n.toLocaleString());
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const fmtDateTime = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
function fmtAgo(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(ms);
}
function fmtDur(sec) {
  if (sec == null) return '—';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
/** How long something took: "8s", "41 min", "2 h 5 min". */
function fmtElapsed(ms) {
  const s = Math.max(1, Math.round((ms || 0) / 1000));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
const fmtExp = (e) => (e == null ? null : e >= 1 ? `${e}s` : `1/${Math.round(1 / e)}s`);
// Many makers repeat the brand in the model ("Canon" + "Canon EOS R5"); show it once.
function cameraLabel(x) {
  if (x.alias) {
    const brand = x.make && /^sony$/i.test(x.make) ? 'Sony' : x.make;
    return `${brand ? `${brand} ` : ''}${x.alias}${x.model ? ` (${x.model})` : ''}`;
  }
  if (!x.make) return x.model || null;
  if (!x.model) return x.make;
  return x.model.toLowerCase().startsWith(x.make.toLowerCase().split(' ')[0]) ? x.model : `${x.make} ${x.model}`;
}
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

const KIND_LABEL = { image: 'Images', raw: 'RAW photos', video: 'Video', audio: 'Audio', document: 'Documents', project: 'Project files', archive: 'Archives', code: 'Code', other: 'Other' };
const KINDS = Object.keys(KIND_LABEL);
const kindColor = (k) => `var(--k-${k})`;

// ---------- state ----------

const state = {
  info: null,
  drives: [],
  view: 'search',
  driveId: null,
  driveTab: 'overview',
  dir: '',
  selected: null, // { d, file }
  search: { query: '', kind: '', drive: '', sort: 'name', layout: 'list' },
  browseLayout: 'list',
  compare: { a: '', b: '', mode: 'path', show: 'onlyA', result: null },
  copies: { mode: 'duplicates', drive: '', kind: '', minSize: '1mb', result: null, selected: new Set(), anchor: null },
  scanning: null, // manual scan in the modal
  bg: null, // background (automatic) scan: { id, name, files, mediaDone, mediaTotal }
  unseenErrors: 0,
  activity: { filter: 'all', open: new Set() },
};
try {
  const saved = JSON.parse(localStorage.getItem('shelf.prefs') || '{}');
  if (saved.searchLayout) state.search.layout = saved.searchLayout;
  if (saved.browseLayout) state.browseLayout = saved.browseLayout;
  if (saved.sort) state.search.sort = saved.sort;
} catch { /* defaults */ }
function savePrefs() {
  try {
    localStorage.setItem('shelf.prefs', JSON.stringify({ searchLayout: state.search.layout, browseLayout: state.browseLayout, sort: state.search.sort }));
  } catch { /* ignore */ }
}

const driveById = (id) => state.drives.find((d) => d.id === id);
const thumbUrl = (d, t) => `${state.info.thumbBase}/${d}/${t}.jpg`;
const $main = document.getElementById('main');
const $insp = document.getElementById('inspector');

function toast(msg, isErr) {
  const t = document.getElementById('toast');
  setKids(t, el('span', null, msg),
    isErr ? el('button', { class: 'toast-link', onclick: () => { t.hidden = true; go('activity'); } }, 'Details') : null);
  t.className = isErr ? 'err' : '';
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, isErr ? 10000 : 2600);
}
function errMsg(e) {
  return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------- sidebar ----------

async function refreshDrives() {
  state.drives = await shelf.drives();
  renderSidebar();
}

function renderSidebar() {
  const nav = document.getElementById('nav');
  const item = (view, ic, label, extra) => el('button', {
    class: `nav-item${state.view === view ? ' active' : ''}`,
    onclick: () => go(view),
  }, icon(ic), el('span', { class: 'grow' }, label), extra);
  setKids(nav, 
    item('search', 'search', 'Search'),
    item('copies', 'copies', 'Copies & backups'),
    item('compare', 'compare', 'Compare drives'),
    item('activity', 'activity', 'Activity', state.unseenErrors ? el('span', { class: 'badge num', title: 'New errors' }, String(state.unseenErrors)) : null),
  );

  const list = document.getElementById('drive-list');
  if (!state.drives.length) {
    setKids(list, el('div', { class: 'empty-side' }, 'No drives yet. Click + to catalog one.'));
  } else {
    const sorted = state.drives.slice().sort((a, b) => a.name.localeCompare(b.name));
    setKids(list, ...sorted.map((d) => {
      const used = d.capacity ? (d.capacity - d.free) / d.capacity : null;
      return el('button', {
        class: `drive-item${state.view === 'drive' && state.driveId === d.id ? ' active' : ''}`,
        onclick: () => go('drive', { driveId: d.id }),
        title: d.online ? `Connected at ${d.rootPath}` : 'Not connected — browsing the catalog',
      },
      el('div', { class: 'drive-row' }, el('span', { class: `dot${d.online ? ' on' : ''}` }), el('span', { class: 'drive-name' }, d.name)),
      used != null ? el('div', { class: 'usage' }, el('span', { style: { width: `${Math.round(used * 100)}%` } })) : null,
      state.bg && state.bg.id === d.id ? bgLine() : el('div', { class: 'drive-meta' }, el('span', { class: 'num' }, `${fmtNum(d.fileCount)} files`), el('span', { class: 'num' }, fmtBytes(d.bytes))));
    }));
  }
  renderLibrary();
  const total = state.drives.reduce((s, d) => s + d.fileCount, 0);
  const bytes = state.drives.reduce((s, d) => s + d.bytes, 0);
  document.getElementById('side-stats').textContent = state.drives.length
    ? `${state.drives.length} drive${state.drives.length === 1 ? '' : 's'} · ${fmtNum(total)} files · ${fmtBytes(bytes)}`
    : 'Catalogs stay on this computer.';
}

// Size of the library on this computer, refreshed whenever the drive list changes.
let libSeq = 0;
async function renderLibrary() {
  const seq = ++libSeq;
  const lib = await shelf.library();
  if (seq !== libSeq) return;
  const where = state.info.platform === 'darwin' ? 'Show in Finder' : state.info.platform === 'win32' ? 'Show in Explorer' : 'Show folder';
  setKids(document.getElementById('side-lib'),
    el('span', { title: `${lib.path}\nCatalogs ${fmtBytes(lib.catalogBytes)} · Previews ${fmtBytes(lib.thumbBytes)}` }, `Library ${fmtBytes(lib.catalogBytes + lib.thumbBytes)}`),
    el('span', { class: 'link', onclick: () => shelf.showLibrary() }, where));
}

function bgText() {
  const b = state.bg;
  return b.phase === 'finish' ? 'Saving catalog…' : `Updating · ${fmtNum(b.files || 0)} files`;
}

function bgLine() {
  return el('div', { class: 'drive-meta updating' },
    el('span', { class: 'upd' }, el('span', { class: 'spin' }), el('span', { class: 'num' }, bgText())),
    el('span', {
      class: 'link', title: 'Stop this update (the previous catalog is kept)',
      onclick: (e) => { e.stopPropagation(); shelf.cancelScan(b.id); },
    }, 'Stop'));
}

function go(view, extra = {}) {
  Object.assign(state, { view }, extra);
  if (view === 'drive' && !extra.driveTab && extra.driveId) {
    state.driveTab = 'overview';
    state.dir = '';
  }
  renderSidebar();
  render();
}

// ---------- shared file rendering ----------

function thumbOrIcon(d, f, size) {
  if (f.t) {
    const img = el('img', { src: thumbUrl(d, f.t), loading: 'lazy', alt: '', draggable: 'false', class: f.tr ? `rot-${f.tr}` : null });
    img.onerror = () => img.replaceWith(icon(f.k, `k-${f.k}`));
    return img;
  }
  return icon(f.k, `k-${f.k}`);
}

function select(d, f) {
  state.selected = { d, file: f };
  document.querySelectorAll('.row.sel, .tile.sel').forEach((n) => n.classList.remove('sel'));
  const key = `${d}:${f.p}`;
  document.querySelectorAll('[data-key]').forEach((n) => { if (n.dataset.key === key) n.classList.add('sel'); });
  renderInspector();
}

/** A table of files. opts: { showDrive, showFolder, folders, onFolder } */
function fileTable(items, opts = {}) {
  const head = el('tr', null,
    el('th', { style: { width: '42%' } }, 'Name'),
    opts.showDrive ? el('th', { style: { width: '17%' } }, 'Drive') : null,
    opts.showFolder ? el('th', null, 'Folder') : null,
    el('th', { class: 'r', style: { width: '90px' } }, 'Size'),
    el('th', { class: 'r', style: { width: '120px' } }, 'Modified'));
  const rows = [];
  for (const fo of opts.folders || []) {
    rows.push(el('tr', { class: 'row', ondblclick: () => opts.onFolder(fo.name), onclick: () => opts.onFolder(fo.name) },
      el('td', null, el('div', { class: 'name-cell' }, el('span', { class: 'mini' }, icon('folder', 'k-folder')), el('span', { class: 'label' }, fo.name))),
      opts.showDrive ? el('td') : null,
      opts.showFolder ? el('td') : null,
      el('td', { class: 'r num muted' }, fmtBytes(fo.bytes)),
      el('td', { class: 'r num muted' }, `${fmtNum(fo.count)} items`)));
  }
  for (const { d, f } of items) {
    const sel = state.selected && state.selected.d === d && state.selected.file.p === f.p;
    const drive = driveById(d);
    rows.push(el('tr', {
      class: `row${sel ? ' sel' : ''}`, 'data-key': `${d}:${f.p}`,
      onclick: () => select(d, f),
      ondblclick: () => openFile(d, f),
    },
    el('td', { title: f.p }, el('div', { class: 'name-cell' }, el('span', { class: 'mini' }, thumbOrIcon(d, f)), el('span', { class: 'label' }, f.n))),
    opts.showDrive ? el('td', null, el('span', { class: 'tag' }, el('span', { class: `dot${drive && drive.online ? ' on' : ''}` }), drive ? drive.name : '?')) : null,
    opts.showFolder ? el('td', { class: 'muted mono', title: dirOf(f.p) }, dirOf(f.p) || '/') : null,
    el('td', { class: 'r num' }, fmtBytes(f.s)),
    el('td', { class: 'r num muted' }, fmtDate(f.m))));
  }
  return el('table', { class: 'files' }, el('thead', null, head), el('tbody', null, rows));
}

function fileGrid(items, opts = {}) {
  const tiles = [];
  for (const fo of opts.folders || []) {
    tiles.push(el('div', { class: 'tile', onclick: () => opts.onFolder(fo.name) },
      el('div', { class: 'thumb' }, icon('folder', 'k-folder')),
      el('div', { class: 't-name' }, fo.name),
      el('div', { class: 't-sub' }, `${fmtNum(fo.count)} items · ${fmtBytes(fo.bytes)}`)));
  }
  for (const { d, f } of items) {
    const sel = state.selected && state.selected.d === d && state.selected.file.p === f.p;
    const drive = driveById(d);
    tiles.push(el('div', {
      class: `tile${sel ? ' sel' : ''}`, 'data-key': `${d}:${f.p}`, title: f.p,
      onclick: () => select(d, f), ondblclick: () => openFile(d, f),
    },
    el('div', { class: 'thumb' }, thumbOrIcon(d, f)),
    el('div', { class: 't-name' }, f.n),
    el('div', { class: 't-sub' }, opts.showDrive && drive ? `${drive.name} · ${fmtBytes(f.s)}` : fmtBytes(f.s))));
  }
  return el('div', { class: 'grid' }, tiles);
}

function layoutToggle(current, onChange) {
  return el('div', { class: 'seg', title: 'Layout' },
    el('button', { class: current === 'list' ? 'on' : '', onclick: () => onChange('list'), title: 'List' }, icon('list')),
    el('button', { class: current === 'grid' ? 'on' : '', onclick: () => onChange('grid'), title: 'Thumbnails' }, icon('grid')));
}

async function openFile(d, f) {
  try {
    const err = await shelf.open(d, f.p);
    if (err) toast(err, true);
  } catch (e) {
    toast(errMsg(e), true);
  }
}
async function revealFile(d, f) {
  try {
    await shelf.reveal(d, f.p);
  } catch (e) {
    toast(errMsg(e), true);
  }
}

// ---------- inspector ----------

function renderInspector() {
  const sel = state.selected;
  if (!sel) {
    $insp.hidden = true;
    return;
  }
  const { d, file: f } = sel;
  const drive = driveById(d);
  const x = f.x || {};
  const online = drive && drive.online;
  const rows = [];
  const add = (k, v) => { if (v != null && v !== '') rows.push(el('dt', null, k), el('dd', null, v)); };

  add('Drive', drive ? drive.name : 'Unknown');
  add('Folder', el('span', { class: 'mono' }, dirOf(f.p) || '/'));
  add('Size', `${fmtBytes(f.s)} (${fmtNum(f.s)} bytes)`);
  add('Kind', `${KIND_LABEL[f.k] || f.k}`);
  add('Modified', fmtDateTime(f.m));
  if (f.c) add('Created', fmtDateTime(f.c));

  const media = [];
  const addM = (k, v) => { if (v != null && v !== '') media.push(el('dt', null, k), el('dd', null, v)); };
  addM('Camera', cameraLabel(x));
  addM('Lens', x.lens);
  const settings = [x.f && `ƒ/${x.f}`, fmtExp(x.exp), x.iso && `ISO ${x.iso}`, x.fl && `${Math.round(x.fl)}mm`].filter(Boolean).join(' · ');
  addM('Exposure', settings);
  if (x.w && x.h) addM('Dimensions', `${x.w} × ${x.h}${x.w * x.h > 1e6 && f.k !== 'video' ? ` (${(x.w * x.h / 1e6).toFixed(1)} MP)` : ''}`);
  if (x.dur != null) addM('Duration', fmtDur(x.dur));
  if (x.fps) addM('Frame rate', `${x.fps} fps`);
  if (x.codec) addM('Codec', x.codec);
  if (x.date) addM(f.k === 'video' ? 'Recorded' : 'Taken', fmtDateTime(x.date));
  if (x.lat != null) addM('Location', `${x.lat.toFixed(5)}, ${x.lon.toFixed(5)}`);

  const preview = el('div', { class: 'insp-preview' },
    f.t ? el('img', { src: thumbUrl(d, f.t), alt: '', class: f.tr ? `rot-${f.tr}` : null }) : icon(f.k, `k-${f.k}`),
    el('button', { class: 'icon-btn insp-close', title: 'Close (Esc)', onclick: () => { state.selected = null; renderInspector(); document.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel')); } }, icon('x')));

  const revealLabel = state.info.platform === 'darwin' ? 'Show in Finder' : state.info.platform === 'win32' ? 'Show in Explorer' : 'Show in folder';
  setKids($insp, preview, el('div', { class: 'insp-body' },
    el('h2', null, f.n),
    el('div', { class: 'muted mono', style: { wordBreak: 'break-all', fontSize: '11px' } }, f.p),
    el('div', { class: 'insp-actions' },
      el('button', { class: 'btn', disabled: !online, onclick: () => openFile(d, f) }, icon('open'), 'Open'),
      el('button', { class: 'btn', disabled: !online, onclick: () => revealFile(d, f) }, icon('reveal'), revealLabel),
      el('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(online ? joinPath(drive.rootPath, f.p) : f.p); toast('Path copied'); } }, icon('copy'), 'Copy path'),
      el('button', { class: 'btn', onclick: () => go('drive', { driveId: d, driveTab: 'browse', dir: dirOf(f.p) }) }, icon('folder'), 'Go to folder')),
    online ? null : el('div', { class: 'offline-note' }, `${drive ? drive.name : 'This drive'} isn't connected. You're seeing the offline catalog.`),
    el('dl', { class: 'meta' }, rows),
    media.length ? [el('div', { class: 'insp-section' }, f.k === 'video' ? 'Video' : 'Photo'), el('dl', { class: 'meta' }, media)] : null));
  $insp.hidden = false;
}

function joinPath(root, rel) {
  const sep = state.info.platform === 'win32' ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep);
}

// ---------- views ----------

function render() {
  if (state.view === 'search') return renderSearch();
  if (state.view === 'drive') return renderDrive();
  if (state.view === 'compare') return renderCompare();
  if (state.view === 'copies') return renderCopies();
  if (state.view === 'activity') return renderActivity();
}

// ----- search -----

const EXAMPLES = ['kind:raw camera:sony', 'kind:video size:>2gb', 'taken:2024-06', 'lens:35mm iso:>3200', 'ext:prproj,aep', 'has:gps', 'in:"client work" -ext:xmp', '*.braw duration:>60'];
const SYNTAX = [
  ['sunset beach', 'file path contains every word'],
  ['*.mov  IMG_12??.jpg', 'wildcards match the file name'],
  ['kind:video', 'image, raw, video, audio, document, project, archive, code'],
  ['kind:folder anu', 'folders whose name contains the words (or choose Folders in the menu)'],
  ['ext:cr3,arw', 'file extensions'],
  ['size:>500mb  size:1gb..4gb', 'file size with kb / mb / gb / tb'],
  ['modified:2023  taken:>2024-03', 'year, month or day; also ranges with ..'],
  ['camera:"fx3"  lens:24-70  iso:>1600  f:<2  focal:50', 'photo metadata'],
  ['duration:>120  codec:prores  width:3840', 'video metadata (needs ffprobe)'],
  ['drive:archive  in:footage', 'limit to a drive or a folder'],
  ['has:gps  has:exif  has:preview', 'files carrying that metadata'],
  ['-ext:xmp', 'a leading minus excludes matches'],
];

let searchSeq = 0;
function renderSearch() {
  const s = state.search;
  const input = el('input', {
    id: 'q', type: 'search', placeholder: 'Search every drive — try kind:raw taken:2024', value: s.query, spellcheck: 'false', autocomplete: 'off',
    oninput: (e) => { s.query = e.target.value; debouncedSearch(); },
  });
  const kindSel = el('select', { onchange: (e) => { s.kind = e.target.value; runSearch(); } },
    el('option', { value: '' }, 'All kinds'),
    el('option', { value: 'folder', selected: s.kind === 'folder' }, 'Folders'),
    KINDS.map((k) => el('option', { value: k, selected: s.kind === k }, KIND_LABEL[k])));
  const driveSel = el('select', { onchange: (e) => { s.drive = e.target.value; runSearch(); } },
    el('option', { value: '' }, 'All drives'), state.drives.map((d) => el('option', { value: d.id, selected: s.drive === d.id }, d.name)));
  const sortSel = el('select', { onchange: (e) => { s.sort = e.target.value; savePrefs(); runSearch(); }, title: 'Sort' },
    [['name', 'Name'], ['size', 'Largest'], ['modified', 'Recently modified'], ['taken', 'Recently taken'], ['path', 'Path']].map(([v, l]) => el('option', { value: v, selected: s.sort === v }, l)));

  setKids($main, 
    el('div', { class: 'toolbar' },
      el('div', { class: 'search-box' }, icon('search'), input),
      kindSel, driveSel, sortSel,
      layoutToggle(s.layout, (l) => { s.layout = l; savePrefs(); renderSearch(); }),
      el('button', { class: 'btn', title: 'Export all matches to CSV', onclick: exportCsv }, icon('export'), 'CSV')),
    el('div', { class: 'status-line', id: 'search-status' }),
    el('div', { class: 'content', id: 'results' }));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  runSearch();
}

let searchTimer;
function debouncedSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 160);
}

function searchOpts() {
  const s = state.search;
  return { query: s.query, kind: s.kind || null, driveIds: s.drive ? [s.drive] : null, sort: s.sort, limit: s.layout === 'grid' ? 600 : 1500 };
}

async function runSearch() {
  const seq = ++searchSeq;
  const status = document.getElementById('search-status');
  const results = document.getElementById('results');
  if (!results) return;
  const s = state.search;
  if (!state.drives.length) {
    setKids(status, );
    setKids(results, welcome());
    return;
  }
  if (!s.query.trim() && !s.kind) {
    const total = state.drives.reduce((a, d) => a + d.fileCount, 0);
    setKids(status, el('span', null, `${fmtNum(total)} files across ${state.drives.length} drive${state.drives.length === 1 ? '' : 's'}, searchable offline.`));
    setKids(results, searchHelp());
    return;
  }
  const r = await shelf.search(searchOpts());
  if (seq !== searchSeq) return; // a newer search started
  if (r.folders) return showFolderResults(r, status, results);
  setKids(status, 
    el('span', { class: 'num' }, `${fmtNum(r.total)} match${r.total === 1 ? '' : 'es'} · ${fmtBytes(r.bytes)}`),
    r.truncated ? el('span', { class: 'faint' }, `showing the first ${fmtNum(r.items.length)} — export CSV for all`) : null,
    r.errors.length ? el('span', { class: 'warn' }, r.errors.join(' · ')) : null);
  const items = r.items.map((f) => ({ d: f.d, f }));
  if (!items.length) {
    setKids(results, el('div', { class: 'empty' }, el('h2', null, 'Nothing matches'), el('p', null, 'Check the spelling, or loosen a filter.')));
    return;
  }
  setKids(results, s.layout === 'grid' ? fileGrid(items, { showDrive: true }) : fileTable(items, { showDrive: true, showFolder: true }));
}

function searchHelp() {
  const setQ = (q) => {
    state.search.query = q;
    const i = document.getElementById('q');
    i.value = q;
    i.focus();
    runSearch();
  };
  return el('div', { class: 'empty' },
    icon('search', 'big-icon'),
    el('h2', null, 'Find anything, plugged in or not'),
    el('p', null, 'Type part of a name, or combine filters. Everything here is read from the catalogs on this computer.'),
    el('div', { class: 'chips' }, EXAMPLES.map((q) => el('button', { class: 'chip', onclick: () => setQ(q) }, q))),
    el('div', { class: 'syntax' }, SYNTAX.map(([c, d]) => [el('code', null, c), el('span', { class: 'muted' }, d)])));
}

function welcome() {
  return el('div', { class: 'empty' },
    icon('drive', 'big-icon'),
    el('h2', null, 'Catalog your first drive'),
    el('p', null, 'Drive Manifest scans a drive once and keeps a catalog on this computer: names, sizes, dates, camera metadata and small previews. After that you can search and browse it with the drive unplugged.'),
    el('div', { class: 'chips' }, el('button', { class: 'btn primary', onclick: () => openAddDrive() }, 'Add a drive')));
}

/** Folder search results: one row per folder, opening it in Browse when clicked. */
function showFolderResults(r, status, results) {
  setKids(status,
    el('span', { class: 'num' }, `${fmtNum(r.total)} folder${r.total === 1 ? '' : 's'}`),
    r.truncated ? el('span', { class: 'faint' }, `showing the first ${fmtNum(r.items.length)}`) : null,
    r.errors.length ? el('span', { class: 'warn' }, r.errors.join(' · ')) : null);
  if (!r.items.length) {
    setKids(results, el('div', { class: 'empty' }, el('h2', null, 'No folders match'), el('p', null, 'Folder search matches folder names. Check the spelling, or loosen a filter.')));
    return;
  }
  const rows = r.items.map((fo) => {
    const drive = driveById(fo.d);
    const open = () => go('drive', { driveId: fo.d, driveTab: 'browse', dir: fo.p });
    return el('tr', { class: 'row', onclick: open, title: `Open ${fo.p} in Browse` },
      el('td', null, el('div', { class: 'name-cell' }, el('span', { class: 'mini' }, icon('folder', 'k-folder')), el('span', { class: 'label' }, fo.n))),
      el('td', null, el('span', { class: 'tag' }, el('span', { class: `dot${drive && drive.online ? ' on' : ''}` }), drive ? drive.name : '?')),
      el('td', { class: 'muted mono', title: fo.parent || '/' }, fo.parent || '/'),
      el('td', { class: 'r num' }, fmtBytes(fo.bytes)),
      el('td', { class: 'r num muted' }, `${fmtNum(fo.count)} files`));
  });
  setKids(results, el('table', { class: 'files' },
    el('thead', null, el('tr', null,
      el('th', { style: { width: '34%' } }, 'Folder'),
      el('th', { style: { width: '17%' } }, 'Drive'),
      el('th', null, 'Inside'),
      el('th', { class: 'r', style: { width: '90px' } }, 'Size'),
      el('th', { class: 'r', style: { width: '120px' } }, 'Contains'))),
    el('tbody', null, rows)));
}

async function exportCsv() {
  if (!state.search.query.trim() && !state.search.kind) return toast('Search for something first, then export.', true);
  if (state.search.kind === 'folder' || /\bkind:folders?\b/i.test(state.search.query)) return toast('CSV export lists files. Choose a kind other than Folders to export.', true);
  try {
    const r = await shelf.exportCsv(searchOpts());
    if (r) toast(`Exported ${fmtNum(r.rows)} rows`);
  } catch (e) {
    toast(errMsg(e), true);
  }
}

// ----- drive -----

async function renderDrive() {
  const d = driveById(state.driveId);
  if (!d) return go('search');
  const tabs = el('div', { class: 'seg' },
    el('button', { class: state.driveTab === 'overview' ? 'on' : '', onclick: () => { state.driveTab = 'overview'; renderDrive(); } }, 'Overview'),
    el('button', { class: state.driveTab === 'browse' ? 'on' : '', onclick: () => { state.driveTab = 'browse'; renderDrive(); } }, 'Browse'));
  const toolbar = el('div', { class: 'toolbar' },
    el('h1', null, d.name),
    el('span', { class: 'tag' }, el('span', { class: `dot${d.online ? ' on' : ''}` }), d.online ? 'Connected' : 'Offline'),
    tabs,
    el('span', { class: 'spacer' }),
    state.driveTab === 'browse' ? layoutToggle(state.browseLayout, (l) => { state.browseLayout = l; savePrefs(); renderDrive(); }) : null,
    el('button', {
      class: 'btn', disabled: !d.online || !!state.scanning || (state.bg && state.bg.id === d.id),
      title: d.online ? 'Scan again to pick up changes' : 'Connect the drive to rescan',
      onclick: () => startScan({ root: d.rootPath, id: d.id, name: d.name }),
    }, icon('rescan'), 'Rescan'));
  const content = el('div', { class: 'content' });
  setKids($main, toolbar, content);
  if (state.driveTab === 'browse') return renderBrowse(d, content);
  return renderOverview(d, content);
}

async function renderOverview(d, content) {
  const stats = await shelf.stats(d.id);
  const kinds = Object.entries(d.kinds || {}).sort((a, b) => b[1].bytes - a[1].bytes);
  const totalB = d.bytes || 1;
  const searchFor = (q) => { state.search.query = q; state.search.kind = ''; state.search.drive = d.id; go('search'); };

  const stat = (l, v, s) => el('div', { class: 'stat' }, el('div', { class: 'l' }, l), el('div', { class: 'v num' }, v), s ? el('div', { class: 's' }, s) : null);
  const barList = (items, q, by = 'count') => {
    const max = Math.max(...items.map((i) => i[by]), 1);
    return el('div', { class: 'bars' }, items.map((i) => el('div', { class: 'bar-row' },
      el('button', { class: 'label', title: `Search ${i.key}`, onclick: () => searchFor(q(i.key)) }, i.key),
      el('div', { class: 'track' }, el('span', { style: { width: `${(i[by] / max) * 100}%` } })),
      el('span', { class: 'num muted' }, by === 'count' ? fmtNum(i.count) : fmtBytes(i.bytes)))));
  };
  const quote = (s) => (/\s/.test(s) ? `"${s.replace(/"/g, '')}"` : s);
  const maxYear = Math.max(...stats.years.map((y) => y.count), 1);

  const notes = el('textarea', { class: 'notes', placeholder: 'Where this drive lives, what’s on it, which client…', value: d.notes || '' });
  notes.addEventListener('change', async () => {
    await shelf.updateDrive(d.id, { notes: notes.value });
    await refreshDrives();
    toast('Notes saved');
  });

  setKids(content, el('div', { class: 'pad' },
    el('div', { class: 'drive-head', style: { marginBottom: '14px' } },
      el('span', { class: 'path' }, d.rootPath),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn', onclick: () => renameDrive(d) }, 'Rename'),
      el('button', { class: 'btn danger', onclick: () => removeDrive(d) }, 'Remove')),
    el('div', { class: 'stats' },
      stat('Files', fmtNum(d.fileCount), `${fmtNum(d.dirCount)} folders`),
      stat('Catalogued', fmtBytes(d.bytes), d.capacity ? `of ${fmtBytes(d.capacity)} disk` : null),
      stat('Free space', d.free != null ? fmtBytes(d.free) : '—', d.capacity ? `${Math.round((d.free / d.capacity) * 100)}% free at last scan` : null),
      state.bg && state.bg.id === d.id
        ? stat('Last scanned', 'Updating…', `previous scan ${fmtAgo(d.scannedAt)}`)
        : stat('Last scanned', fmtAgo(d.scannedAt), `took ${fmtElapsed(d.scanMs)}${d.errorCount ? ` · ${d.errorCount} unreadable` : ''}`)),
    el('div', { class: 'card' },
      el('h3', null, 'What’s on it'),
      el('div', { class: 'stack' }, kinds.map(([k, v]) => el('span', { title: `${KIND_LABEL[k]}: ${fmtBytes(v.bytes)}`, style: { width: `${(v.bytes / totalB) * 100}%`, background: kindColor(k) } }))),
      el('div', { class: 'legend' }, kinds.map(([k, v]) => el('span', null, el('i', { style: { background: kindColor(k) } }),
        el('button', { class: 'chip', style: { fontFamily: 'inherit', padding: '1px 8px' }, onclick: () => { state.search.query = ''; state.search.kind = k; state.search.drive = d.id; go('search'); } }, KIND_LABEL[k]),
        el('span', { class: 'muted num' }, `${fmtNum(v.count)} · ${fmtBytes(v.bytes)}`))))),
    el('div', { class: 'cols' },
      stats.exts.length ? el('div', { class: 'card' }, el('h3', null, 'Largest file types'), barList(stats.exts, (k) => `ext:${k}`, 'bytes')) : null,
      stats.cameras.length ? el('div', { class: 'card' }, el('h3', null, 'Cameras'), barList(stats.cameras, (k) => `camera:${quote(k)}`)) : null,
      stats.lenses.length ? el('div', { class: 'card' }, el('h3', null, 'Lenses'), barList(stats.lenses, (k) => `lens:${quote(k)}`)) : null),
    stats.years.length > 1 ? el('div', { class: 'card' }, el('h3', null, 'Files by year'),
      el('div', { class: 'years' }, stats.years.map((y) => el('div', { class: 'yb', title: `${y.key}: ${fmtNum(y.count)} files, ${fmtBytes(y.bytes)}` },
        el('span', { style: { height: `${(y.count / maxYear) * 70}px` } }), el('small', null, `’${y.key.slice(2)}`))))) : null,
    scanSettingsCard(d, stats),
    el('div', { class: 'card' }, el('h3', null, 'Notes'), notes),
    stats.errors.length ? el('div', { class: 'card' }, el('h3', null, 'Couldn’t read'),
      el('div', { class: 'mono muted' }, stats.errors.map((e) => el('div', null, `${e.p || '/'} — ${e.error}`)))) : null));
}

const OPTION_DEFAULTS = { metadata: true, previews: true, hidden: false, autoRescan: true };
const driveOpts = (d) => ({ ...OPTION_DEFAULTS, ...(d.options || {}) });

function scanSettingsCard(d, stats) {
  const o = driveOpts(d);
  const box = (key, label, hint) => el('label', { class: 'check' },
    el('input', { type: 'checkbox', checked: o[key], onchange: (e) => changeOption(d, key, e.target.checked, e.target) }),
    el('span', null, label, el('small', null, hint)));
  return el('div', { class: 'card' },
    el('h3', null, 'Scan settings'),
    box('autoRescan', 'Update automatically when connected', 'Rescans in the background each time this drive is plugged in.'),
    box('metadata', 'Read photo & video metadata', 'Camera, lens, exposure, GPS, duration, resolution. Turning it off removes it from the catalog.'),
    box('previews', 'Save previews', o.previews
      ? `Using ${fmtBytes(stats.thumbBytes)} on this computer. Turning it off deletes them.`
      : 'Off. Scans are faster and use no extra space.'),
    box('hidden', 'Include hidden files', 'Dot-files and folders. System folders are always skipped.'));
}

async function changeOption(d, key, value, input) {
  input.disabled = true;
  try {
    const r = await shelf.updateDrive(d.id, { options: { [key]: value } });
    if (r.freed) toast(`Previews deleted · ${fmtBytes(r.freed)} freed`);
    else if (r.rescanning) toast(`Updating ${d.name} with the new settings…`);
    else if (r.pending) toast(`Saved. It applies the next time ${d.name} is connected.`);
    else toast('Saved');
    await refreshDrives();
    if (state.view === 'drive' && state.driveId === d.id) renderDrive();
  } catch (e) {
    toast(errMsg(e), true);
    input.disabled = false;
  }
}

async function renderBrowse(d, content) {
  const r = await shelf.browse(d.id, state.dir);
  if (!r.exists && state.dir) {
    state.dir = '';
    return renderBrowse(d, content);
  }
  const parts = state.dir ? state.dir.split('/') : [];
  const crumbs = el('div', { class: 'crumbs' },
    el('button', { onclick: () => { state.dir = ''; renderDrive(); } }, d.name),
    parts.map((p, i) => [el('span', { class: 'sep' }, '›'), el('button', { onclick: () => { state.dir = parts.slice(0, i + 1).join('/'); renderDrive(); } }, p)]));
  const onFolder = (name) => { state.dir = state.dir ? `${state.dir}/${name}` : name; renderDrive(); };
  const items = r.files.map((f) => ({ d: d.id, f }));
  const total = r.files.reduce((s, f) => s + f.s, 0) + r.folders.reduce((s, f) => s + f.bytes, 0);
  const finderLabel = state.info.platform === 'darwin' ? 'Show in Finder' : state.info.platform === 'win32' ? 'Show in Explorer' : 'Open folder';
  const showHere = d.online ? el('button', {
    class: 'btn btn-inline', title: 'Open this folder on the drive',
    onclick: async () => { try { await shelf.openFolder(d.id, state.dir); } catch (e) { toast(errMsg(e), true); } },
  }, icon('reveal'), finderLabel) : null;
  const status = el('div', { class: 'status-line' }, crumbs, el('span', { class: 'spacer' }), showHere,
    el('span', { class: 'num' }, `${fmtNum(r.folders.length)} folders · ${fmtNum(r.fileTotal)} files · ${fmtBytes(total)}`),
    r.fileTotal > r.files.length ? el('span', { class: 'faint' }, `showing the first ${fmtNum(r.files.length)}; use Search with in:"${state.dir}" to find the rest`) : null);
  const body = !r.folders.length && !items.length
    ? el('div', { class: 'empty' }, el('h2', null, 'Empty folder'))
    : state.browseLayout === 'grid' ? fileGrid(items, { folders: r.folders, onFolder }) : fileTable(items, { folders: r.folders, onFolder });
  setKids(content, status, body);
  content.scrollTop = 0;
}

async function renameDrive(d) {
  const name = await prompt('Rename drive', 'Name', d.name);
  if (!name || name === d.name) return;
  await shelf.updateDrive(d.id, { name });
  await refreshDrives();
  render();
}

async function removeDrive(d) {
  if (await shelf.removeDrive(d.id)) {
    if (state.selected && state.selected.d === d.id) { state.selected = null; renderInspector(); }
    await refreshDrives();
    go('search');
    toast(`Removed ${d.name}`);
  }
}

// ----- compare -----

function renderCompare() {
  const c = state.compare;
  const ds = state.drives;
  if (!c.a && ds[0]) c.a = ds[0].id;
  if (!c.b && ds[1]) c.b = ds[1].id;
  const sel = (key) => el('select', { onchange: (e) => { c[key] = e.target.value; c.result = null; renderCompare(); } },
    ds.map((d) => el('option', { value: d.id, selected: c[key] === d.id }, d.name)));
  const mode = el('select', { onchange: (e) => { c.mode = e.target.value; c.result = null; renderCompare(); }, title: 'How files are matched' },
    el('option', { value: 'path', selected: c.mode === 'path' }, 'Match by folder + name'),
    el('option', { value: 'name', selected: c.mode === 'name' }, 'Match by name + size, anywhere'));
  const content = el('div', { class: 'content' });
  setKids($main, el('div', { class: 'toolbar' },
    el('h1', null, 'Compare drives'), sel('a'), el('span', { class: 'muted' }, 'with'), sel('b'), mode,
    el('button', { class: 'btn primary', disabled: ds.length < 2 || c.a === c.b, onclick: runCompare }, 'Compare')), content);

  if (ds.length < 2) {
    setKids(content, el('div', { class: 'empty' }, icon('compare', 'big-icon'), el('h2', null, 'Catalog two drives to compare them'), el('p', null, 'See what’s missing from a backup, or what changed between a working drive and its archive.')));
    return;
  }
  if (c.a === c.b) {
    setKids(content, el('div', { class: 'empty' }, el('p', null, 'Pick two different drives.')));
    return;
  }
  if (!c.result) {
    setKids(content, el('div', { class: 'empty' }, icon('compare', 'big-icon'), el('h2', null, 'Is your backup complete?'),
      el('p', null, '“Folder + name” is for mirrored backups. “Name + size, anywhere” ignores folders, which helps when the backup was reorganised.')));
    return;
  }
  const r = c.result;
  const A = driveById(c.a), B = driveById(c.b);
  const card = (key, label, count, bytes) => el('button', { class: `stat${c.show === key ? ' on' : ''}`, onclick: () => { c.show = key; renderCompare(); } },
    el('div', { class: 'l' }, label), el('div', { class: 'v num' }, fmtNum(count)), bytes != null ? el('div', { class: 's num' }, fmtBytes(bytes)) : null);
  let list;
  if (c.show === 'onlyA') list = r.onlyA.map((f) => ({ d: c.a, f }));
  else if (c.show === 'onlyB') list = r.onlyB.map((f) => ({ d: c.b, f }));
  else list = r.changed.map((x) => ({ d: c.a, f: x.a }));
  const truncated = (c.show === 'onlyA' && r.counts.onlyA > r.onlyA.length) || (c.show === 'onlyB' && r.counts.onlyB > r.onlyB.length);
  setKids(content, 
    el('div', { class: 'summary' },
      card('onlyA', `Only on ${A.name}`, r.counts.onlyA, r.bytes.onlyA),
      card('onlyB', `Only on ${B.name}`, r.counts.onlyB, r.bytes.onlyB),
      r.mode === 'path' ? card('changed', 'Different size', r.counts.changed, null) : null,
      el('div', { class: 'stat' }, el('div', { class: 'l' }, 'On both'), el('div', { class: 'v num' }, fmtNum(r.counts.both)), el('div', { class: 's num' }, fmtBytes(r.bytes.both)))),
    truncated ? el('div', { class: 'status-line' }, `Showing the ${fmtNum(list.length)} largest.`) : null,
    list.length ? fileTable(list, { showFolder: true }) : el('div', { class: 'empty' }, el('p', null, 'Nothing here.')));
}

async function runCompare() {
  const c = state.compare;
  c.result = await shelf.compare(c.a, c.b, c.mode);
  c.show = c.result.counts.onlyA ? 'onlyA' : c.result.counts.onlyB ? 'onlyB' : 'changed';
  renderCompare();
}

// ----- copies -----

function renderCopies() {
  const c = state.copies;
  const content = el('div', { class: 'content' });
  const seg = el('div', { class: 'seg' },
    el('button', { class: c.mode === 'duplicates' ? 'on' : '', onclick: () => { c.mode = 'duplicates'; runCopies(); } }, 'Duplicates'),
    el('button', { class: c.mode === 'unique' ? 'on' : '', onclick: () => { c.mode = 'unique'; runCopies(); } }, 'Only one copy'));
  setKids($main, el('div', { class: 'toolbar' },
    el('h1', null, 'Copies & backups'), seg,
    el('select', { onchange: (e) => { c.drive = e.target.value; runCopies(); } },
      el('option', { value: '' }, c.mode === 'unique' ? 'On any drive' : 'Involving any drive'),
      state.drives.map((d) => el('option', { value: d.id, selected: c.drive === d.id }, d.name))),
    el('select', { onchange: (e) => { c.kind = e.target.value; runCopies(); } },
      el('option', { value: '' }, 'All kinds'), KINDS.map((k) => el('option', { value: k, selected: c.kind === k }, KIND_LABEL[k]))),
    el('select', { onchange: (e) => { c.minSize = e.target.value; runCopies(); }, title: 'Ignore small files' },
      [['0', 'Any size'], ['1mb', '≥ 1 MB'], ['100mb', '≥ 100 MB'], ['1gb', '≥ 1 GB']].map(([v, l]) => el('option', { value: v, selected: c.minSize === v }, l))),
    el('span', { class: 'spacer' }),
    el('button', {
      class: 'btn', id: 'reveal-copies', onclick: revealCopies, disabled: true,
      title: c.mode === 'unique'
        ? 'Open the folder of each selected file, with the file selected'
        : 'Open the folder of every copy of the selected files, each in its own window, with the file selected',
    }, icon('reveal'), revealLabel(0))),
  el('div', { class: 'status-line', id: 'copies-status' }), content);
  content.id = 'copies-body';
  if (!state.drives.length) {
    setKids(content, welcome());
    return;
  }
  runCopies(true);
}

const SIZE = { 0: 0, '1mb': 1e6, '100mb': 1e8, '1gb': 1e9 };
function revealLabel(n) {
  const app = state.info.platform === 'darwin' ? 'Finder' : state.info.platform === 'win32' ? 'Explorer' : 'Files';
  return n ? `Show ${fmtNum(n)} in ${app}` : `Show in ${app}`;
}

const groupKey = (g) => `${g.name.toLowerCase()}|${g.size}`;

/** Keep the checkboxes, highlights, "Select all" and the button in step with the selection. */
function syncCopiesSelection() {
  const c = state.copies;
  const groups = (c.result && c.result.groups) || [];
  document.querySelectorAll('#copies-body .group').forEach((node) => {
    const on = c.selected.has(node.dataset.key);
    node.classList.toggle('sel', on);
    const box = node.querySelector('.group-check');
    if (box) box.checked = on;
  });
  const all = document.getElementById('copies-all');
  if (all) {
    all.checked = groups.length > 0 && c.selected.size === groups.length;
    all.indeterminate = c.selected.size > 0 && c.selected.size < groups.length;
  }
  const btn = document.getElementById('reveal-copies');
  if (btn && !btn.dataset.busy) {
    btn.disabled = c.selected.size === 0;
    setKids(btn, icon('reveal'), revealLabel(c.selected.size));
  }
}

/** Click a file to highlight it; Shift-click selects a range, like Finder. */
function toggleGroup(i, ev) {
  const c = state.copies;
  const groups = c.result.groups;
  const key = groupKey(groups[i]);
  if (ev && ev.shiftKey && c.anchor != null) {
    const [a, b] = [Math.min(c.anchor, i), Math.max(c.anchor, i)];
    const on = !c.selected.has(key) || c.selected.has(groupKey(groups[c.anchor]));
    for (let k = a; k <= b; k++) {
      if (on) c.selected.add(groupKey(groups[k]));
      else c.selected.delete(groupKey(groups[k]));
    }
  } else {
    if (c.selected.has(key)) c.selected.delete(key);
    else c.selected.add(key);
    c.anchor = i;
  }
  syncCopiesSelection();
}

/** Open a folder of shortcuts to everything the Copies view lists (with its current filters). */
async function revealCopies() {
  const c = state.copies;
  const chosen = ((c.result && c.result.groups) || []).filter((g) => c.selected.has(groupKey(g)));
  if (!chosen.length) return toast('Select the files to show first.');
  const btn = document.getElementById('reveal-copies');
  btn.disabled = true;
  btn.dataset.busy = '1';
  setKids(btn, el('span', { class: 'spin' }), 'Preparing…');
  try {
    const r = await shelf.revealCopies({
      mode: c.mode,
      groups: chosen.map((g) => ({ name: g.name, size: g.size, locations: g.locations.map((l) => ({ d: l.d, p: l.p })) })),
    });
    const what = c.mode === 'unique' ? 'file' : 'copy';
    const plural = (n, w) => `${fmtNum(n)} ${w === 'copy' ? (n === 1 ? 'copy' : 'copies') : (n === 1 ? w : `${w}s`)}`;
    const away = r.offline ? `${plural(r.offline, what)} ${r.offline === 1 ? 'is' : 'are'} on drives that aren't connected` : null;
    if (r.cancelled) return;
    if (!r.revealed) toast(`None of the selected ${what === 'copy' ? 'copies' : 'files'} are on a connected drive. Plug a drive in to show them.`, true);
    else toast([`Showing ${plural(r.revealed, what)} in ${revealLabel(0).replace('Show in ', '')}`, away, r.missing ? `${fmtNum(r.missing)} no longer on the drive` : null].filter(Boolean).join(' · '));
  } catch (e) {
    toast(errMsg(e), true);
  } finally {
    delete btn.dataset.busy;
    syncCopiesSelection();
  }
}

async function runCopies(noRerender) {
  const c = state.copies;
  if (!noRerender) return renderCopies();
  const body = document.getElementById('copies-body');
  const status = document.getElementById('copies-status');
  setKids(body, el('div', { class: 'empty' }, el('div', { class: 'spin', style: { margin: '0 auto' } })));
  const r = await shelf.copies({ mode: c.mode, driveId: c.drive || null, kind: c.kind || null, minSize: SIZE[c.minSize] || 0, limit: 1500 });
  // A new list starts with nothing selected.
  c.result = r;
  c.selected = new Set();
  c.anchor = null;
  if (c.mode === 'duplicates') {
    setKids(status, el('span', { class: 'num' }, `${fmtNum(r.total)} files exist in more than one place · ${fmtBytes(r.wasted)} in extra copies`),
      el('span', { class: 'faint' }, 'Matched by file name + exact size.'));
  } else {
    setKids(status, el('span', { class: 'num' }, `${fmtNum(r.total)} files have no copy on another catalogued drive · ${fmtBytes(r.totalBytes)}`),
      el('span', { class: 'faint' }, 'If that drive fails, these are gone.'));
  }
  if (!r.groups.length) {
    setKids(body, el('div', { class: 'empty' }, el('h2', null, c.mode === 'duplicates' ? 'No duplicates found' : 'Everything has a second copy'),
      el('p', null, state.drives.length < 2 && c.mode === 'unique' ? 'Catalog your backup drives too, so Drive Manifest can check them.' : '')));
    return;
  }
  status.prepend(el('label', { class: 'select-all-copies', title: 'Select every file in this list' },
    el('input', { type: 'checkbox', id: 'copies-all', onchange: (e) => {
      c.selected = e.target.checked ? new Set(r.groups.map(groupKey)) : new Set();
      syncCopiesSelection();
    } }), 'Select all'));
  setKids(body, ...r.groups.map((g, i) => el('div', { class: 'group', 'data-key': groupKey(g) },
    el('div', { class: 'group-head', onclick: (e) => { if (!e.target.closest('.group-check')) toggleGroup(i, e); } },
      el('input', { type: 'checkbox', class: 'group-check', 'aria-label': `Select ${g.name}`, onclick: (e) => {
        // Let the box tick itself, then apply the click (keeping Shift for range selection).
        const shiftKey = e.shiftKey;
        setTimeout(() => toggleGroup(i, { shiftKey }));
      } }),
      el('span', { class: 'mini' }, g.locations[0].t ? thumbOrIcon(g.locations[0].d, g.locations[0]) : icon(g.kind, `k-${g.kind}`)),
      el('span', { class: 'label' }, g.name),
      c.mode === 'duplicates' ? el('span', { class: 'tag' }, `${g.locations.length} copies · ${g.driveCount} drive${g.driveCount === 1 ? '' : 's'}`) : null,
      el('span', { class: 'num muted' }, fmtBytes(g.size))),
    g.locations.map((l) => {
      const dr = driveById(l.d);
      return el('div', { class: 'loc', onclick: () => select(l.d, l) },
        el('span', { class: 'tag' }, el('span', { class: `dot${dr && dr.online ? ' on' : ''}` }), dr ? dr.name : '?'),
        el('span', { class: 'p' }, l.p));
    }))));
  if (r.truncated) body.append(el('div', { class: 'status-line' }, `Showing the ${fmtNum(r.groups.length)} largest of ${fmtNum(r.total)}.`));
  syncCopiesSelection();
}

// ----- activity & error log -----

const AREA_LABEL = { scan: 'Scan', drives: 'Drives', upgrade: 'Upgrade', app: 'App', open: 'Open file' };
const areaLabel = (a) => AREA_LABEL[a] || (a.startsWith('query:') ? `Query · ${a.slice(6)}` : a.startsWith('ui:') ? `Window · ${a.slice(3)}` : a);
const LOG_HIDDEN = new Set(['t', 'level', 'area', 'message']);

async function renderActivity() {
  const a = state.activity;
  state.unseenErrors = 0;
  try { localStorage.setItem('shelf.logSeen', String(Date.now())); } catch { /* ignore */ }
  renderSidebar();
  const list = el('div', { class: 'content', id: 'log-list' });
  setKids($main,
    el('div', { class: 'toolbar' },
      el('h1', null, 'Activity'),
      el('div', { class: 'seg' },
        el('button', { class: a.filter === 'all' ? 'on' : '', onclick: () => { a.filter = 'all'; renderActivity(); } }, 'Everything'),
        el('button', { class: a.filter === 'problems' ? 'on' : '', onclick: () => { a.filter = 'problems'; renderActivity(); } }, 'Problems')),
      el('span', { class: 'spacer' }),
      el('button', {
        class: 'btn', title: 'Copy the log as text, ready to paste into an email or bug report',
        onclick: async () => { navigator.clipboard.writeText(await shelf.logReport()); toast('Log copied'); },
      }, icon('copy'), 'Copy report'),
      el('button', { class: 'btn', onclick: () => shelf.logReveal() }, icon('reveal'), 'Show log file'),
      el('button', {
        class: 'btn', onclick: async () => { if (confirm('Clear the activity log?')) { await shelf.logClear(); renderActivity(); } },
      }, 'Clear')),
    list);
  const entries = await shelf.logList({ limit: 500, level: a.filter === 'problems' ? 'problems' : null });
  if (state.view !== 'activity') return;
  if (!entries.length) {
    setKids(list, el('div', { class: 'empty' }, icon('activity', 'big-icon'), el('h2', null, a.filter === 'problems' ? 'No problems logged' : 'Nothing logged yet'),
      el('p', null, 'Scans, connected drives and any errors are recorded here, so you can look back at them later.')));
    return;
  }
  setKids(list, el('div', { class: 'log' }, entries.map(logRow)));
}

function logRow(e) {
  const key = `${e.t}:${e.message}`;
  const open = state.activity.open.has(key);
  const details = Object.entries(e).filter(([k]) => !LOG_HIDDEN.has(k));
  const row = el('div', { class: `log-row lv-${e.level}${open ? ' open' : ''}` },
    el('button', {
      class: 'log-head', disabled: !details.length,
      onclick: () => {
        if (open) state.activity.open.delete(key); else state.activity.open.add(key);
        row.replaceWith(logRow(e));
      },
    },
    el('span', { class: 'lv-dot', title: e.level }),
    el('span', { class: 'log-time num', title: new Date(e.t).toLocaleString() }, fmtDateTime(e.t)),
    el('span', { class: 'tag' }, areaLabel(e.area)),
    el('span', { class: 'log-msg' }, e.message),
    details.length ? el('span', { class: 'faint' }, open ? 'Hide' : 'Details') : null),
    open ? el('dl', { class: 'meta log-details' }, details.map(([k, v]) => [
      el('dt', null, k),
      el('dd', { class: k === 'stack' || typeof v === 'object' ? 'mono pre' : null }, typeof v === 'string' ? v : Array.isArray(v) ? v.join('\n') : JSON.stringify(v, null, 1)),
    ])) : null);
  return row;
}

shelf.onLogEntry((e) => {
  if (state.view === 'activity') {
    const list = document.querySelector('#log-list .log');
    if (list && (state.activity.filter === 'all' || e.level !== 'info')) list.prepend(logRow(e));
    else if (!list) renderActivity();
    return;
  }
  if (e.level === 'error') {
    state.unseenErrors++;
    renderSidebar();
  }
});

// Errors inside the window itself go to the log too.
window.addEventListener('error', (ev) => shelf.logAdd('error', 'error', ev.message, { stack: ev.error && ev.error.stack, source: `${ev.filename}:${ev.lineno}` }));
window.addEventListener('unhandledrejection', (ev) => {
  const r = ev.reason || {};
  shelf.logAdd('error', 'promise', errMsg(r.message || r), { stack: r.stack });
});

// Converting catalogs from an older version runs once after an update.
shelf.onMigration((m) => {
  document.querySelectorAll('.notice.migrate').forEach((n) => n.remove());
  if (!m.running) {
    refreshDrives().then(render);
    return;
  }
  document.body.append(el('div', { class: 'notice migrate' }, el('span', { class: 'spin' }),
    el('span', null, m.drive ? `Upgrading catalogs to the new format · ${m.drive} (${m.index + 1} of ${m.total})` : 'Upgrading catalogs to the new format…')));
});

// ---------- modals ----------

function modal(build) {
  const root = document.getElementById('modal-root');
  const overlay = el('div', { class: 'overlay' });
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape' && !overlay.dataset.locked) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && !overlay.dataset.locked) close(); });
  const m = el('div', { class: 'modal' });
  overlay.append(m);
  root.append(overlay);
  build(m, close, overlay);
  return close;
}

function prompt(title, label, value) {
  return new Promise((resolve) => {
    modal((m, close) => {
      const input = el('input', { class: 'input', value });
      const done = (v) => { close(); resolve(v); };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value.trim()); });
      m.append(el('header', null, el('h2', null, title)),
        el('div', { class: 'body' }, el('div', { class: 'field' }, el('label', null, label), input)),
        el('footer', null, el('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), el('button', { class: 'btn primary', onclick: () => done(input.value.trim()) }, 'Save')));
      setTimeout(() => { input.focus(); input.select(); });
    });
  });
}

const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;

// The scan options shown under each drive in the add-drives window.
const DRIVE_OPTIONS = [
  ['metadata', 'Photo & video metadata', 'Camera, lens, exposure, GPS, duration, resolution.'],
  ['previews', 'Previews', 'Small thumbnails you can see offline.'],
  ['autoRescan', 'Update automatically', 'Rescan in the background whenever this drive is plugged in.'],
  ['hidden', 'Hidden files', 'Include dot-files and folders. System folders are always skipped.'],
];

async function openAddDrive(preselect) {
  if (!preselect || typeof preselect.path !== 'string') preselect = null;
  if (state.scanning) return toast('A scan is already running.', true);
  const vols = await shelf.volumes();
  // Catalogued drives and folders that are connected but aren't a volume (e.g. a folder on the startup disk).
  for (const d of state.drives) {
    if (d.online && !vols.some((v) => v.path === d.rootPath || v.knownId === d.id)) vols.push({ path: d.rootPath, name: d.name, knownId: d.id });
  }
  modal((m, close) => {
    const start = el('button', { class: 'btn primary', disabled: true }, 'Scan');
    const volList = el('div', { class: 'vol-list' });
    const mas = !!state.info.mas;
    const pick = async () => {
      const picked = await shelf.chooseFolder();
      if (!picked || !picked.length) return;
      const nv = m.querySelector('#no-vols');
      if (nv) nv.remove();
      for (const p of picked) addRow({ path: p.path, name: baseName(p.path), bookmark: p.bookmark }, true);
    };
    const pickButton = el('button', { class: mas ? 'btn primary' : 'btn', onclick: pick }, icon('folder'), mas ? 'Choose drives…' : 'Add a folder…');
    const allBox = el('input', { type: 'checkbox', title: 'Select all' });
    const rows = []; // { path, knownId, box, name, opts, row }

    const update = () => {
      const n = rows.filter((r) => r.box.checked).length;
      start.disabled = n === 0;
      start.textContent = n === 0 ? 'Scan' : n === 1 ? 'Scan 1 drive' : `Scan ${n} drives`;
      allBox.checked = n > 0 && n === rows.length;
      allBox.indeterminate = n > 0 && n < rows.length;
      rows.forEach((r) => r.row.classList.toggle('on', r.box.checked));
    };
    allBox.addEventListener('change', () => { rows.forEach((r) => { r.box.checked = allBox.checked; }); update(); });

    const addRow = (v, checked) => {
      const existing = rows.find((r) => r.path === v.path);
      if (existing) {
        if (v.bookmark) existing.bookmark = v.bookmark;
        existing.box.checked = true;
        update();
        return;
      }
      const known = v.knownId && driveById(v.knownId);
      const box = el('input', { type: 'checkbox', checked, onchange: update, 'aria-label': `Scan ${v.name}` });
      const name = el('input', { class: 'input vol-name', value: known ? known.name : v.name, title: 'Name in Drive Manifest', spellcheck: 'false' });
      // A drive catalogued before starts with its own saved settings.
      const saved = known ? driveOpts(known) : { ...OPTION_DEFAULTS };
      const opts = {};
      const optRow = el('div', { class: 'vol-opts' }, DRIVE_OPTIONS.map(([key, label, hint]) => {
        opts[key] = el('input', { type: 'checkbox', checked: saved[key] });
        const tip = key === 'previews' && !state.info.ffmpeg ? `${hint} Install ffmpeg for video previews.` : hint;
        return el('label', { class: 'vol-opt', title: tip }, opts[key], label);
      }));
      const row = el('div', {
        class: 'vol',
        // Clicking anywhere on the row that isn't a control ticks it.
        onclick: (e) => {
          if (e.target.closest('input, label, button')) return;
          box.checked = !box.checked;
          update();
        },
      },
      box,
      el('div', { class: 'grow' },
        name,
        el('div', { class: 'sub' }, v.path,
          v.startup ? el('span', { class: 'tag', style: { marginLeft: '8px' }, title: 'This Mac’s internal disk. System folders and other drives are skipped.' }, 'startup disk') : null,
          known ? el('span', { class: 'tag', style: { marginLeft: '8px' } }, 'catalogued · will update') : null),
        optRow),
      v.capacity ? el('span', { class: 'num muted vol-size' }, `${fmtBytes(v.capacity - v.free)} / ${fmtBytes(v.capacity)}`) : null);
      // Typing a name or changing an option means you want this drive.
      const want = () => { if (!box.checked) { box.checked = true; update(); } };
      name.addEventListener('input', want);
      optRow.addEventListener('change', want);
      rows.push({ path: v.path, knownId: known ? v.knownId : null, bookmark: v.bookmark, box, name, opts, row });
      volList.append(row);
      update();
    };
    // Drives already in the library come first and start ticked, as does a drive picked from the "new drive" prompt.
    const isKnown = (v) => !!(v.knownId && driveById(v.knownId));
    vols.sort((a, b) => isKnown(b) - isKnown(a));
    for (const v of vols) addRow(v, !!(v.knownId && driveById(v.knownId)) || !!(preselect && preselect.path === v.path));
    if (preselect && !vols.some((v) => v.path === preselect.path)) addRow(preselect, true);
    if (mas && !rows.length) setTimeout(pick, 150);

    start.onclick = () => {
      const jobs = rows.filter((r) => r.box.checked).map((r) => ({
        root: r.path,
        name: r.name.value.trim() || baseName(r.path),
        id: r.knownId || undefined,
        bookmark: r.bookmark,
        ...Object.fromEntries(Object.entries(r.opts).map(([k, input]) => [k, input.checked])),
      }));
      close();
      startScan(jobs);
    };
    m.append(
      el('header', null, el('h2', null, 'Catalog drives'), el('p', null, mas
        ? 'Choose the drives to scan, then tick the ones you want. They’re scanned one after another. Drive Manifest only reads them, apart from a tiny hidden ID file in each top folder so it can recognise the drive later.'
        : 'Tick the drives to scan. They’re scanned one after another. Drive Manifest only reads them, apart from a tiny hidden ID file in each top folder so it can recognise the drive later.')),
      el('div', { class: 'body' },
        rows.length ? el('label', { class: 'check select-all' }, allBox, el('span', null, 'Select all')) : null,
        volList,
        rows.length ? null : el('p', { class: 'muted', id: 'no-vols' }, mas
          ? 'Click Choose drives… and pick the drives to catalog. You can select several at once. macOS asks once per drive, then Drive Manifest remembers it.'
          : 'No external drives detected.'),
        pickButton),
      el('footer', null, el('button', { class: 'btn', onclick: close }, 'Cancel'), start));
  });
}

/** Scan one or more drives in a row, with a progress window. */
async function startScan(jobs) {
  if (!Array.isArray(jobs)) jobs = [jobs];
  if (state.scanning || !jobs.length) return;
  state.scanning = { started: Date.now() };
  const els = {};
  let stopAll = false, skipCurrent = false, started = false;
  const multi = jobs.length > 1;
  const closeModal = modal((m, close, overlay) => {
    overlay.dataset.locked = '1';
    els.title = el('h2');
    els.step = el('p');
    els.phase = el('div', { class: 'muted' });
    els.bar = el('div', { class: 'progress indet' }, el('span'));
    els.current = el('div', { class: 'scan-current' });
    els.files = el('b', { class: 'num' }, '0');
    els.bytes = el('b', { class: 'num' }, '0 B');
    els.media = el('b', { class: 'num' }, '—');
    const cancel = () => { if (started) shelf.cancelScan(); };
    m.append(el('header', null, els.title, multi ? els.step : null),
      el('div', { class: 'body' }, els.phase, els.bar, els.current,
        el('div', { class: 'scan-nums' },
          el('div', null, els.files, el('span', null, 'files')),
          el('div', null, els.bytes, el('span', null, 'found')),
          el('div', null, els.media, el('span', null, 'media processed')))),
      el('footer', null,
        multi ? el('button', { class: 'btn', onclick: () => { skipCurrent = true; els.phase.textContent = 'Skipping…'; cancel(); } }, 'Skip this drive') : null,
        el('button', { class: 'btn', onclick: () => { stopAll = true; els.phase.textContent = 'Cancelling…'; cancel(); } }, multi ? 'Stop all' : 'Cancel')));
  });
  // A scan may wait behind a background update; only cancel it once it is actually running.
  const offState = shelf.onScanState((st) => {
    if (st.background || !st.running) return;
    started = true;
    if (stopAll || skipCurrent) shelf.cancelScan();
    else els.phase.textContent = 'Reading folders…';
  });
  let job = null;
  const off = shelf.onScanProgress((p) => {
    if (p.background) return;
    els.files.textContent = fmtNum(p.files);
    els.bytes.textContent = fmtBytes(p.bytes);
    els.current.textContent = p.current || '';
    if (p.mediaDone) els.media.textContent = fmtNum(p.mediaDone);
    if (p.phase === 'finish') {
      // Building the catalog's indexes; on a drive with millions of files this takes a little while.
      els.phase.textContent = 'Saving the catalog…';
      els.current.textContent = '';
    } else if (p.mediaDone) {
      els.phase.textContent = job.previews === false ? 'Reading files and metadata…' : 'Reading files, metadata and previews…';
    }
  });

  const done = [], failed = [];
  let skipped = 0;
  try {
    for (let i = 0; i < jobs.length && !stopAll; i++) {
      job = jobs[i];
      started = false;
      skipCurrent = false;
      els.title.textContent = `Scanning ${job.name || baseName(job.root)}`;
      els.step.textContent = `Drive ${i + 1} of ${jobs.length}`;
      els.phase.textContent = state.bg ? `Waiting for the update of ${state.bg.name} to finish…` : 'Reading folders…';
      els.bar.className = 'progress indet';
      els.bar.firstChild.style.width = '';
      els.files.textContent = '0';
      els.bytes.textContent = '0 B';
      els.media.textContent = '—';
      els.current.textContent = '';
      try {
        done.push(await shelf.scan(job));
      } catch (e) {
        if (stopAll || skipCurrent) skipped++;
        else failed.push(`${job.name || baseName(job.root)}: ${errMsg(e)}`);
      }
    }
  } finally {
    off();
    offState();
    state.scanning = null;
    closeModal();
  }

  await refreshDrives();
  state.selected = null;
  renderInspector();
  const notDone = jobs.length - done.length - failed.length - skipped;
  if (failed.length) {
    toast(`${done.length ? `${done.length} catalogued. ` : ''}Couldn’t scan ${failed.join(' · ')}`, true);
  } else if (done.length === 1 && jobs.length === 1) {
    toast(`${done[0].name}: ${fmtNum(done[0].fileCount)} files catalogued`);
  } else if (done.length) {
    const files = done.reduce((n, d) => n + d.fileCount, 0);
    toast(`${done.length} drive${done.length === 1 ? '' : 's'} catalogued · ${fmtNum(files)} files${skipped + notDone ? ` · ${skipped + notDone} skipped` : ''}`);
  } else {
    toast('Scan cancelled');
  }
  if (done.length === 1) go('drive', { driveId: done[0].id });
  else if (done.length) go('search');
  else render();
}

// ---------- keyboard ----------

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (state.view !== 'search') go('search');
    else document.getElementById('q').focus();
  } else if (e.key === 'Escape' && state.selected && !document.querySelector('.overlay')) {
    state.selected = null;
    renderInspector();
    document.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel'));
  } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && state.selected && !document.querySelector('.overlay')) {
    const nodes = [...document.querySelectorAll('[data-key]')];
    const i = nodes.findIndex((n) => n.classList.contains('sel'));
    const next = nodes[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.click();
      next.scrollIntoView({ block: 'nearest' });
    }
  } else if (e.key === 'Enter' && state.selected && document.activeElement === document.body) {
    openFile(state.selected.d, state.selected.file);
  }
});

// Keep connected/offline status current. The main process polls for drives and tells us when it changes;
// focus is a cheap extra check.
async function syncStatus() {
  if (state.scanning) return;
  const key = () => state.drives.map((d) => `${d.id}:${d.online}:${d.rootPath}`).join();
  const before = key();
  await refreshDrives();
  if (before !== key()) {
    if (state.view === 'drive') renderDrive();
    renderInspector();
  }
}
window.addEventListener('focus', syncStatus);
shelf.onDrivesChanged(syncStatus);

shelf.onScanProgress((p) => {
  if (!p.background || !state.bg || state.bg.id !== p.id) return;
  Object.assign(state.bg, { files: p.files, mediaDone: p.mediaDone, phase: p.phase });
  // Only the progress text changes; redrawing the sidebar this often would swallow clicks.
  const label = document.querySelector('.drive-meta.updating .upd .num');
  if (label) label.textContent = bgText();
  else renderSidebar();
});

shelf.onScanState(async (st) => {
  if (!st.background) return;
  if (st.running) {
    state.bg = { id: st.id, name: st.name, files: 0 };
    renderSidebar();
    if (state.view === 'drive' && state.driveId === st.id) renderDrive();
    return;
  }
  state.bg = null;
  await refreshDrives();
  if (st.ok) {
    const df = st.drive.diff;
    const parts = df ? [df.added && `${fmtNum(df.added)} new`, df.removed && `${fmtNum(df.removed)} removed`, df.changed && `${fmtNum(df.changed)} changed`].filter(Boolean) : [];
    toast(`${st.name} updated${parts.length ? ` · ${parts.join(', ')}` : ' · no changes'}`);
    if (state.selected && state.selected.d === st.id) { state.selected = null; renderInspector(); }
  } else {
    toast(st.cancelled ? `Stopped updating ${st.name}` : `Couldn't update ${st.name}: ${st.error}`, !st.cancelled);
  }
  if (state.view === 'drive' && state.driveId === st.id) renderDrive();
  else if (state.view === 'search') runSearch();
  else if (state.view === 'compare') { state.compare.result = null; renderCompare(); }
  else if (state.view === 'copies') runCopies();
});

// A drive Drive Manifest hasn't seen before was plugged in.
shelf.onVolumeNew((v) => {
  if (state.scanning) return;
  notice(`New drive connected: ${v.name}`, 'Catalog it', () => openAddDrive(v));
});

function notice(msg, action, fn) {
  document.querySelectorAll('.notice').forEach((n) => n.remove());
  const n = el('div', { class: 'notice' },
    icon('drive'), el('span', null, msg),
    el('button', { class: 'btn primary', onclick: () => { n.remove(); fn(); } }, action),
    el('button', { class: 'icon-btn', title: 'Dismiss', onclick: () => n.remove() }, icon('x')));
  document.body.append(n);
  setTimeout(() => n.remove(), 30000);
}

document.getElementById('add-drive').addEventListener('click', () => openAddDrive());

(async function init() {
  state.info = await shelf.info();
  document.body.classList.add(state.info.platform === 'darwin' ? 'mac' : state.info.platform);
  await refreshDrives();
  render();
  try {
    const seen = Number(localStorage.getItem('shelf.logSeen') || 0);
    state.unseenErrors = (await shelf.logList({ limit: 200, level: 'error' })).filter((e) => e.t > seen).length;
    renderSidebar();
  } catch { /* the badge is a convenience */ }
}());
