'use strict';
// Main-process side of query-worker.js.
const path = require('path');
const { Worker } = require('worker_threads');

class QueryClient {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.pending = new Map();
    this.seq = 0;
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
    // If the worker dies (e.g. out of memory), fail what's in flight and start a fresh one.
    this.worker.on('exit', (code) => {
      for (const p of this.pending.values()) p.reject(new Error(`The query engine stopped (code ${code}). Please try again.`));
      this.pending.clear();
      if (!this.stopped) this._start();
    });
  }

  call(fn, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, fn, args });
    });
  }

  stop() {
    this.stopped = true;
    return this.worker.terminate();
  }
}

module.exports = { QueryClient };
