'use strict';
// Main-process side of query-worker.js.
const path = require('path');
const { Worker } = require('worker_threads');

class QueryClient {
  /** onCrash(error) is called when the query thread fails, e.g. to log why. */
  constructor(dataDir, { onCrash = () => {} } = {}) {
    this.dataDir = dataDir;
    this.pending = new Map();
    this.seq = 0;
    this.onCrash = onCrash;
    this.failures = 0; // crashes in a row, for backing off
    this.lastError = null;
    this._start();
  }

  _start() {
    // In the packaged app the worker files are unpacked from the asar archive (see "asarUnpack" in package.json).
    const file = path.join(__dirname, 'query-worker.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    this.worker = new Worker(file, { workerData: { dataDir: this.dataDir } });
    this.worker.on('message', ({ id, ok, result, error }) => {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok) {
        p.resolve(result);
      } else {
        const e = new Error(error.message);
        e.stack = error.stack || e.stack; // keep where it failed inside the worker
        if (error.code) e.code = error.code;
        p.reject(e);
      }
    });
    const started = Date.now();
    this.worker.on('error', (e) => { this.lastError = e; });
    this.worker.on('online', () => { this.ready = true; });
    // If the worker dies (e.g. out of memory), fail what's in flight and start a fresh one, waiting
    // longer each time it keeps failing so a thread that can't start doesn't spin the CPU.
    this.worker.on('exit', (code) => {
      this.worker = null;
      const reason = this.lastError ? this.lastError.message : `exit code ${code}`;
      for (const p of this.pending.values()) p.reject(new Error(`The search engine stopped (${reason}). Please try again.`));
      this.pending.clear();
      if (this.stopped) return;
      this.failures = Date.now() - started < 10000 ? this.failures + 1 : 1;
      this.onCrash(this.lastError || new Error(`Search engine stopped (${reason})`), this.failures);
      this.lastError = null;
      const delay = Math.min(30000, 250 * 2 ** (this.failures - 1));
      this.restartTimer = setTimeout(() => this._start(), delay);
    });
  }

  call(fn, ...args) {
    if (!this.worker) {
      // Waiting to restart after a crash: start now rather than leave the request hanging.
      clearTimeout(this.restartTimer);
      this._start();
    }
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, fn, args });
    });
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.restartTimer);
    return this.worker ? this.worker.terminate() : Promise.resolve();
  }
}

module.exports = { QueryClient };
