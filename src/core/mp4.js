'use strict';
// Reads video metadata straight from MP4 / MOV files (Sony, Canon, DJI, GoPro, iPhone, ProRes…),
// without ffmpeg. Only the small index boxes are read, never the media data, so it's fast even for
// very large clips.
//
// Also reads Sony's "NonRealTimeMeta" XML, embedded in the file or in the CxxxxM01.XML sidecar that
// Sony cameras write next to each clip: that's where the FX6, FX3, a7S III etc. record the camera
// model, lens and recording date.
const fs = require('fs');
const path = require('path');

const MAX_INDEX = 64 * 1024 * 1024; // moov larger than this is not worth reading
const MAX_SIDE_BOX = 8 * 1024 * 1024; // other top-level boxes we scan for Sony XML
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts', 'dinf', 'meta', 'ilst']);
const MAC_EPOCH_OFFSET = 2082844800; // seconds between 1904-01-01 and 1970-01-01

const CODECS = {
  avc1: 'h264', avc3: 'h264', hvc1: 'hevc', hev1: 'hevc', dvh1: 'hevc', dvhe: 'hevc',
  apch: 'prores 422 hq', apcn: 'prores 422', apcs: 'prores 422 lt', apco: 'prores 422 proxy',
  ap4h: 'prores 4444', ap4x: 'prores 4444 xq', aprn: 'prores raw', aprh: 'prores raw hq',
  av01: 'av1', vp09: 'vp9', mp4v: 'mpeg4', jpeg: 'mjpeg', mjpa: 'mjpeg', craw: 'canon raw', xavc: 'xavc',
};

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return bytesRead === len ? buf : buf.subarray(0, bytesRead);
}

/** Top-level boxes as { type, start, size, header } without reading their contents. */
async function topLevelBoxes(fh, fileSize) {
  const boxes = [];
  let pos = 0;
  while (pos + 8 <= fileSize && boxes.length < 1000) {
    const h = await readAt(fh, pos, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) {
      if (h.length < 16) break;
      size = Number(h.readBigUInt64BE(8));
      header = 16;
    } else if (size === 0) {
      size = fileSize - pos;
    }
    if (size < header || !/^[\x20-\x7e\xa9]{4}$/.test(type)) break; // not an MP4 box: stop
    boxes.push({ type, start: pos, size, header });
    pos += size;
  }
  return boxes;
}

/** Walk boxes inside a buffer, calling visit(type, payload, path) for each; descends into containers. */
function walk(buf, visit, trail = []) {
  let pos = 0;
  while (pos + 8 <= buf.length) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let header = 8;
    if (size === 1 && pos + 16 <= buf.length) {
      size = Number(buf.readBigUInt64BE(pos + 8));
      header = 16;
    } else if (size === 0) {
      size = buf.length - pos;
    }
    if (size < header || pos + size > buf.length) break;
    const payload = buf.subarray(pos + header, pos + size);
    const here = [...trail, type];
    visit(type, payload, here);
    if (CONTAINERS.has(type)) {
      let inner = payload;
      // ISO 'meta' is a full box (4 bytes of version/flags first); QuickTime's isn't.
      if (type === 'meta' && payload.length >= 8 && payload.readUInt32BE(0) === 0) inner = payload.subarray(4);
      walk(inner, visit, here);
    }
    pos += size;
  }
}

/** QuickTime user-data text (©mak, ©mod, ©day…): either a 'data' sub-box or length + language + text. */
function udtaText(payload) {
  if (payload.length >= 16 && payload.toString('latin1', 4, 8) === 'data') {
    const len = payload.readUInt32BE(0);
    return payload.toString('utf8', 16, Math.min(len, payload.length)).replace(/\0+$/, '').trim();
  }
  if (payload.length >= 4) {
    const len = payload.readUInt16BE(0);
    return payload.toString('utf8', 4, Math.min(4 + len, payload.length)).replace(/\0+$/, '').trim();
  }
  return '';
}

/** Parse the moov box: duration, video track size/codec/frame rate, and camera tags. */
function parseMoov(moov) {
  const out = {};
  const tracks = [];
  let track = null;
  let mdhdScale = 0;
  const keys = []; // Apple 'mdta' keys, 1-based
  const ilst = {};
  walk(moov, (type, p, trail) => {
    switch (type) {
      case 'mvhd': {
        const v = p[0];
        const timescale = v === 1 ? p.readUInt32BE(20) : p.readUInt32BE(12);
        const duration = v === 1 ? Number(p.readBigUInt64BE(24)) : p.readUInt32BE(16);
        const created = v === 1 ? Number(p.readBigUInt64BE(4)) : p.readUInt32BE(4);
        if (timescale) out.dur = Math.round((duration / timescale) * 100) / 100;
        if (created > MAC_EPOCH_OFFSET + 978307200) out.created = (created - MAC_EPOCH_OFFSET) * 1000; // after 2001
        break;
      }
      case 'trak':
        track = { handler: null };
        tracks.push(track);
        break;
      case 'tkhd':
        if (track && p.length >= 84) {
          track.w = Math.round(p.readUInt32BE(p.length - 8) / 65536);
          track.h = Math.round(p.readUInt32BE(p.length - 4) / 65536);
        }
        break;
      case 'mdhd':
        mdhdScale = p[0] === 1 ? p.readUInt32BE(20) : p.readUInt32BE(12);
        if (track) track.timescale = mdhdScale;
        break;
      case 'hdlr':
        if (track && trail.includes('mdia') && p.length >= 12) track.handler = p.toString('latin1', 8, 12);
        break;
      case 'stsd':
        if (track && p.length >= 16) track.fourcc = p.toString('latin1', 12, 16);
        break;
      case 'stts':
        if (track && p.length >= 8) {
          const n = p.readUInt32BE(4);
          let samples = 0, total = 0;
          for (let i = 0; i < n && 8 + i * 8 + 8 <= p.length; i++) {
            const count = p.readUInt32BE(8 + i * 8), delta = p.readUInt32BE(12 + i * 8);
            samples += count;
            total += count * delta;
          }
          if (samples && total) track.fps = (samples * (track.timescale || mdhdScale)) / total;
        }
        break;
      case '\xa9mak': out.make = udtaText(p) || out.make; break;
      case '\xa9mod': out.model = udtaText(p) || out.model; break;
      case '\xa9day': out.day = udtaText(p) || out.day; break;
      case 'keys':
        if (p.length >= 8) {
          let pos = 8;
          for (let i = 0, n = p.readUInt32BE(4); i < n && pos + 8 <= p.length; i++) {
            const size = p.readUInt32BE(pos);
            if (size < 8) break;
            keys.push(p.toString('utf8', pos + 8, pos + size));
            pos += size;
          }
        }
        break;
      default:
        // Items inside an Apple 'ilst' are numbered after the 'keys' list.
        if (trail[trail.length - 2] === 'ilst' && type !== 'data') {
          const idx = Buffer.from(type, 'latin1').readUInt32BE(0);
          const text = udtaText(p);
          if (text) ilst[idx] = text;
        }
    }
  });
  keys.forEach((k, i) => {
    const v = ilst[i + 1];
    if (!v) return;
    if (k === 'com.apple.quicktime.make') out.make = out.make || v;
    else if (k === 'com.apple.quicktime.model') out.model = out.model || v;
    else if (k === 'com.apple.quicktime.creationdate') out.day = out.day || v;
  });
  const video = tracks.find((t) => t.handler === 'vide') || tracks.find((t) => t.w && t.h);
  if (video) {
    if (video.w && video.h) { out.w = video.w; out.h = video.h; }
    if (video.fourcc) out.codec = CODECS[video.fourcc.toLowerCase()] || video.fourcc.trim().toLowerCase();
    if (video.fps && isFinite(video.fps)) out.fps = Math.round(video.fps * 100) / 100;
  }
  return out;
}

const attr = (xml, tag, name) => {
  const m = new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`, 'i').exec(xml);
  return m ? m[1].trim() : null;
};

/** Pull camera, lens and date out of Sony NonRealTimeMeta XML. */
function parseSonyXml(xml) {
  const out = {};
  const make = attr(xml, 'Device', 'manufacturer');
  const model = attr(xml, 'Device', 'modelName');
  const lens = attr(xml, 'Lens', 'modelName');
  const created = attr(xml, 'CreationDate', 'value');
  if (make) out.make = make;
  if (model) out.model = model;
  if (lens) out.lens = lens;
  if (created && !isNaN(Date.parse(created))) out.date = Date.parse(created);
  const fps = attr(xml, 'VideoFrame', 'formatFps');
  if (fps && parseFloat(fps)) out.fps = parseFloat(fps);
  return out;
}

function findSonyXml(buf) {
  const text = buf.toString('latin1');
  const a = text.indexOf('<NonRealTimeMeta');
  if (a < 0) return null;
  const b = text.indexOf('</NonRealTimeMeta>', a);
  return text.slice(a, b < 0 ? Math.min(text.length, a + 200000) : b + 18);
}

/** The sidecar Sony cameras write next to a clip: C0001.MP4 -> C0001M01.XML. */
async function readSonySidecar(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  for (const name of [`${base}M01.XML`, `${base}M01.xml`]) {
    try {
      const xml = await fs.promises.readFile(path.join(dir, name), 'utf8');
      if (xml.includes('NonRealTimeMeta')) return xml;
    } catch { /* no sidecar */ }
  }
  return null;
}

/**
 * Read metadata from an MP4/MOV file. Returns { dur, w, h, codec, fps, date, make, model, lens }
 * (only the fields found), or null if this isn't an MP4/MOV file.
 */
async function readMp4(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const boxes = await topLevelBoxes(fh, size);
    if (!boxes.length || !boxes.some((b) => b.type === 'moov' || b.type === 'ftyp')) return null;
    let out = {};
    let sony = null;
    for (const b of boxes) {
      if (b.type === 'mdat' || b.type === 'free' || b.type === 'skip' || b.type === 'wide') continue;
      const len = b.size - b.header;
      if (b.type === 'moov') {
        if (len > MAX_INDEX) continue;
        const moov = await readAt(fh, b.start + b.header, len);
        out = { ...out, ...parseMoov(moov) };
        sony = sony || findSonyXml(moov);
      } else if (len <= MAX_SIDE_BOX && b.type !== 'ftyp') {
        sony = sony || findSonyXml(await readAt(fh, b.start + b.header, len));
      }
    }
    if (!sony) sony = await readSonySidecar(file);
    const x = {};
    for (const k of ['dur', 'w', 'h', 'codec', 'fps', 'make', 'model']) if (out[k] != null && out[k] !== '') x[k] = out[k];
    const day = out.day && !isNaN(Date.parse(out.day)) ? Date.parse(out.day) : null;
    if (day) x.date = day;
    else if (out.created) x.date = out.created;
    if (sony) Object.assign(x, parseSonyXml(sony)); // Sony's own record wins for camera, lens and date
    return Object.keys(x).length ? x : null;
  } finally {
    await fh.close();
  }
}

module.exports = { readMp4, parseSonyXml };
