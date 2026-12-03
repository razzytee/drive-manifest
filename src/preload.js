'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, fn) {
  const h = (_e, p) => fn(p);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('shelf', {
  info: call('app:info'),
  library: call('app:library'),
  showLibrary: call('app:show-library'),
  drives: call('drives:list'),
  volumes: call('drives:volumes'),
  chooseFolder: call('drives:choose'),
  scan: call('drives:scan'),
  cancelScan: call('drives:cancel'),
  updateDrive: call('drives:update'),
  removeDrive: call('drives:remove'),
  browse: call('catalog:browse'),
  search: call('catalog:search'),
  compare: call('catalog:compare'),
  copies: call('catalog:copies'),
  revealCopies: call('copies:reveal'),
  stats: call('catalog:stats'),
  open: call('file:open'),
  reveal: call('file:reveal'),
  openFolder: call('folder:open'),
  exportCsv: call('file:export'),
  onScanProgress: (fn) => listen('scan-progress', fn),
  onScanState: (fn) => listen('scan-state', fn),
  onDrivesChanged: (fn) => listen('drives-changed', fn),
  onVolumeNew: (fn) => listen('volume-new', fn),
  onLogEntry: (fn) => listen('log-entry', fn),
  onMigration: (fn) => listen('migration', fn),
  logList: call('log:list'),
  logReport: call('log:report'),
  logReveal: call('log:reveal'),
  logClear: call('log:clear'),
  logAdd: call('log:add'),
});
