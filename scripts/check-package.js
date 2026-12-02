#!/usr/bin/env node
'use strict';
// Checks a packaged app: every module the background threads load must be in app.asar.unpacked,
// because worker threads can't read from inside app.asar. Run after a build:
//   node scripts/check-package.js dist/linux-unpacked/resources
// Exits with an error listing anything missing.
const fs = require('fs');
const path = require('path');
const { builtinModules } = require('module');

const resources = path.resolve(process.argv[2] || 'dist/linux-unpacked/resources');
const unpacked = path.join(resources, 'app.asar.unpacked');
const core = path.join(unpacked, 'src', 'core');
if (!fs.existsSync(core)) {
  console.error(`No unpacked code at ${core}`);
  process.exit(1);
}

const builtin = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`), 'electron']);
const missing = [];
const seen = new Set();

function check(file, from) {
  if (seen.has(file)) return;
  seen.add(file);
  if (!fs.existsSync(file)) {
    missing.push(`${path.relative(unpacked, file)} (needed by ${path.relative(unpacked, from)})`);
    return;
  }
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1];
    if (builtin.has(spec) || spec.startsWith('node:')) continue;
    if (spec.startsWith('.')) {
      let target = path.resolve(path.dirname(file), spec);
      if (!path.extname(target)) target += '.js';
      check(target, file);
    } else {
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      const pkg = path.join(unpacked, 'node_modules', name, 'package.json');
      if (!fs.existsSync(pkg)) missing.push(`node_modules/${name} (needed by ${path.relative(unpacked, file)})`);
    }
  }
}

const workers = fs.readdirSync(core).filter((f) => f.endsWith('-worker.js'));
for (const w of workers) check(path.join(core, w), path.join(core, w));
if (!workers.length) missing.push('no *-worker.js files found');

if (missing.length) {
  console.error('Packaged app is missing code its background threads need:\n  ' + missing.join('\n  '));
  process.exit(1);
}
console.log(`Package OK: ${workers.join(', ')} and ${seen.size - workers.length} modules they use are unpacked.`);
