'use strict';
// Optional video support via ffprobe/ffmpeg if they're installed. Everything degrades gracefully without them.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { readMp4 } = require('./mp4');

const EXTRA_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', 'C:\\ffmpeg\\bin'];

function findBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const dirs = (process.env.PATH || '').split(path.delimiter).concat(EXTRA_DIRS);
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, exe);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch { /* keep looking */ }
  }
  return null;
}

// The App Store build is sandboxed and can't run programs installed elsewhere (e.g. Homebrew).
const FFPROBE = process.mas ? null : findBinary('ffprobe');
const FFMPEG = process.mas ? null : findBinary('ffmpeg');

function run(bin, args, { timeout = 15000, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, encoding, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

/** Duration, resolution, codec, frame rate and creation time for a video file, via ffprobe. */
async function ffprobeVideo(file) {
  if (!FFPROBE) return null;
  const out = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  const fmt = j.format || {};
  const x = {};
  const dur = parseFloat(fmt.duration || (v && v.duration));
  if (!isNaN(dur)) x.dur = Math.round(dur * 100) / 100;
  if (v) {
    if (v.width) x.w = v.width;
    if (v.height) x.h = v.height;
    if (v.codec_name) x.codec = v.codec_name;
    const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || '').split('/').map(Number);
    if (n && d) x.fps = Math.round((n / d) * 100) / 100;
  }
  const tags = { ...(fmt.tags || {}), ...((v && v.tags) || {}) };
  const ct = tags.creation_time || tags['com.apple.quicktime.creationdate'];
  if (ct && !isNaN(Date.parse(ct))) x.date = Date.parse(ct);
  const make = tags['com.apple.quicktime.make'] || tags.make;
  const model = tags['com.apple.quicktime.model'] || tags.model;
  if (make) x.make = make;
  if (model) x.model = model;
  return Object.keys(x).length ? x : null;
}

// Container formats the built-in reader understands (ISO base media / QuickTime).
const MP4_LIKE = /\.(mp4|mov|m4v|3gp|insv|lrv|crm)$/i;

/**
 * Metadata for a video: read straight from MP4/MOV files (no ffmpeg needed, includes Sony camera
 * details); ffprobe, when installed, fills in anything missing and covers other formats such as MXF.
 */
async function probeVideo(file) {
  const own = MP4_LIKE.test(file) ? await readMp4(file).catch(() => null) : null;
  const complete = own && own.dur != null && own.w && own.codec;
  const ff = FFPROBE && !complete ? await ffprobeVideo(file).catch(() => null) : null;
  const x = { ...(ff || {}), ...(own || {}) };
  return Object.keys(x).length ? x : null;
}

/** A JPEG frame from ~10% into the clip (or at `at` seconds), scaled to `width` px. Also decodes still images. */
async function videoFrame(file, width = 320, at = null) {
  if (!FFMPEG) return null;
  if (at === null) {
    at = 1;
    try {
      const x = await probeVideo(file);
      if (x && x.dur) at = Math.min(x.dur * 0.1, 30);
    } catch { /* fall back to 1s */ }
  }
  const args = ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '5', '-'];
  const buf = await run(FFMPEG, args, { encoding: 'buffer', timeout: 20000 });
  return buf && buf.length ? buf : null;
}

module.exports = { probeVideo, videoFrame, hasFfmpeg: !!FFMPEG, hasFfprobe: !!FFPROBE };
