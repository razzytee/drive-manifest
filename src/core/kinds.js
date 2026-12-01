'use strict';
const path = require('path');

const GROUPS = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif', 'psd', 'svg'],
  raw: ['cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'erf', 'mrw', 'gpr'],
  video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'mts', 'm2ts', 'mxf', 'webm', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'r3d', 'braw', 'insv', 'lrv', 'crm'],
  audio: ['wav', 'mp3', 'aac', 'm4a', 'flac', 'aif', 'aiff', 'ogg', 'opus', 'wma', 'bwf'],
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'rtf', 'pages', 'numbers', 'key', 'csv', 'odt', 'ods', 'epub'],
  project: ['prproj', 'aep', 'drp', 'fcpxml', 'fcpbundle', 'veg', 'lrcat', 'cocatalog', 'blend', 'c4d', 'ai', 'indd', 'xmp', 'sesx', 'als', 'logicx', 'ptx'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'dmg', 'iso'],
  code: ['js', 'ts', 'py', 'json', 'html', 'css', 'java', 'c', 'cpp', 'h', 'go', 'rs', 'rb', 'php', 'sh', 'swift', 'kt'],
};

const BY_EXT = new Map();
for (const [kind, exts] of Object.entries(GROUPS)) for (const e of exts) BY_EXT.set(e, kind);

const KINDS = [...Object.keys(GROUPS), 'other'];

function extOf(p) {
  const e = path.extname(p).slice(1).toLowerCase();
  return e;
}

function kindOf(p) {
  return BY_EXT.get(extOf(p)) || 'other';
}

module.exports = { KINDS, kindOf, extOf };
