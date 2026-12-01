'use strict';
// Builds a folder of shortcuts to files spread across many drives, so they can be looked at
// together in Finder (or Explorer). Deleting a shortcut never touches the real file.
const fs = require('fs');
const path = require('path');

/** Make a string safe as a single file or folder name on macOS, Windows and Linux. */
function safeName(s, max = 120) {
  const clean = String(s).replace(/[/\\:*?"<>|\u0000-\u001f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').trim();
  return (clean || 'file').slice(0, max);
}

function fmtSize(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${i ? n.toFixed(n >= 100 ? 0 : 1) : n} ${u[i]}`;
}

/** Pick a name that isn't taken yet in `used`, adding " (2)", " (3)"… before the extension. */
function uniqueName(name, used) {
  if (!used.has(name)) { used.add(name); return name; }
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const n = `${base} (${i})${ext}`;
    if (!used.has(n)) { used.add(n); return n; }
  }
}

/**
 * Create `dir` (replacing an earlier one) and fill it with shortcuts.
 *
 * groups:      [{ name, size, locations: [{ d, p }] }] as returned by copies()
 * resolve:     (driveId, relPath) => absolute path, or null when that drive isn't connected
 * driveName:   (driveId) => display name
 * mode:        'duplicates' puts each group in its own subfolder; 'unique' lists files directly
 * makeLink:    (target, linkPath) => void; defaults to a symlink
 *
 * Returns { linked, offline, missing, groups } counts.
 */
function buildShortcutFolder(dir, groups, { resolve, driveName, mode = 'duplicates', makeLink = (t, l) => fs.symlinkSync(t, l) }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let linked = 0, offline = 0, missing = 0;

  // First work out which copies can be reached, so folders are numbered 1, 2, 3… among those shown.
  const shown = [];
  for (const g of groups) {
    const here = [];
    for (const loc of g.locations) {
      const abs = resolve(loc.d, loc.p);
      if (!abs) offline++;
      else if (!fs.existsSync(abs)) missing++;
      else here.push({ abs, d: loc.d, p: loc.p });
    }
    if (here.length) shown.push({ g, here });
  }

  const width = String(shown.length).length;
  const usedTop = new Set();
  let shownGroups = 0;
  shown.forEach(({ g, here }, i) => {
    let target = dir;
    const used = new Set();
    if (mode === 'duplicates') {
      // Numbered so Finder lists them largest first.
      const copies = g.locations.length;
      const label = `${String(i + 1).padStart(width, '0')} ${safeName(g.name, 90)} — ${copies} ${copies === 1 ? 'copy' : 'copies'}, ${fmtSize(g.size)}`;
      target = path.join(dir, uniqueName(safeName(label, 200), usedTop));
      fs.mkdirSync(target);
    }
    let made = 0;
    for (const loc of here) {
      const linkName = uniqueName(safeName(`${driveName(loc.d)} – ${path.basename(loc.p)}`, 200), mode === 'duplicates' ? used : usedTop);
      try {
        makeLink(loc.abs, path.join(target, linkName));
        linked++;
        made++;
      } catch {
        missing++;
      }
    }
    if (made) shownGroups++;
    else if (mode === 'duplicates') fs.rmSync(target, { recursive: true, force: true });
  });
  return { linked, offline, missing, groups: shownGroups };
}

module.exports = { buildShortcutFolder, safeName };
