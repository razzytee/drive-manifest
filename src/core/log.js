'use strict';
// A persistent activity and error log: <dataDir>/logs/drive-manifest.log, one JSON entry per line.
// Kept to about 10 MB (the current file plus one rotated file).
const fs = require('fs');
const path = require('path');
const os = require('os');

const MAX_BYTES = 5 * 1024 * 1024;

class Log {
  constructor(dataDir, { version = '', onEntry = () => {} } = {}) {
    this.dir = path.join(dataDir, 'logs');
    this.file = path.join(this.dir, 'drive-manifest.log');
    this.old = path.join(this.dir, 'drive-manifest.1.log');
    this.version = version;
    this.onEntry = onEntry;
    fs.mkdirSync(this.dir, { recursive: true });
    // Logs written before the app was renamed.
    for (const [from, to] of [['shelf.log', this.file], ['shelf.1.log', this.old]]) {
      const f = path.join(this.dir, from);
      if (fs.existsSync(f) && !fs.existsSync(to)) fs.renameSync(f, to);
    }
  }

  _write(entry) {
    try {
      try {
        if (fs.statSync(this.file).size > MAX_BYTES) fs.renameSync(this.file, this.old);
      } catch { /* no file yet */ }
      fs.appendFileSync(this.file, JSON.stringify(entry) + '\n');
    } catch (e) {
      console.error('Could not write log', e);
    }
    try {
      this.onEntry(entry);
    } catch { /* listener problems must never break logging */ }
    return entry;
  }

  /** level: 'error' | 'warn' | 'info'. `area` is where it happened (scan, search, startup…). */
  add(level, area, message, details = {}) {
    const entry = { t: Date.now(), level, area, message: String(message) };
    for (const [k, v] of Object.entries(details)) if (v !== undefined && v !== null && v !== '') entry[k] = v;
    return this._write(entry);
  }

  info(area, message, details) {
    return this.add('info', area, message, details);
  }

  warn(area, message, details) {
    return this.add('warn', area, message, details);
  }

  /** Log an exception with its code and stack. */
  error(area, err, details = {}) {
    const e = err instanceof Error ? err : new Error(String(err));
    return this.add('error', area, e.message, {
      ...details,
      code: e.code,
      stack: e.stack ? e.stack.split('\n').slice(0, 12).join('\n') : undefined,
    });
  }

  /** Most recent entries first. */
  list({ limit = 500, level = null } = {}) {
    const out = [];
    for (const f of [this.file, this.old]) {
      let text;
      try {
        text = fs.readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        if (!lines[i]) continue;
        try {
          const e = JSON.parse(lines[i]);
          if (!level || e.level === level || (level === 'problems' && e.level !== 'info')) out.push(e);
        } catch { /* skip a damaged line */ }
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  clear() {
    for (const f of [this.file, this.old]) fs.rmSync(f, { force: true });
    this.info('app', 'Log cleared');
  }

  /** Plain-text report for sharing (newest last), with system details at the top. */
  report(limit = 300) {
    const head = [
      `Drive Manifest ${this.version} · ${process.platform} ${os.release()} (${process.arch}) · Electron ${process.versions.electron || '-'} · Node ${process.versions.node}`,
      `Generated ${new Date().toISOString()}`,
      '',
    ];
    const body = this.list({ limit }).reverse().map((e) => {
      const extra = Object.entries(e).filter(([k]) => !['t', 'level', 'area', 'message', 'stack'].includes(k))
        .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');
      return `${new Date(e.t).toISOString()} ${e.level.toUpperCase().padEnd(5)} [${e.area}] ${e.message}${extra ? `  (${extra})` : ''}${e.stack ? `\n    ${e.stack.split('\n').join('\n    ')}` : ''}`;
    });
    return head.concat(body).join('\n');
  }
}

module.exports = { Log };
