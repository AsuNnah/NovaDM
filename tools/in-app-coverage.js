'use strict';
// Which lines of src/main the in-app self-tests run. Loaded before the app (electron -r) by run-selftests.js --coverage, because
// Electron ignores NODE_V8_COVERAGE. Each app start writes { file: [lines that ran] } to a file of its own in NOVADM_COVERAGE.
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

const root = path.join(__dirname, '..');

/** Lines of `text` that ran, from V8's ranges: an inner range says more than the one around it. */
function linesRun(text, functions) {
  const ran = new Uint8Array(text.length).fill(1);
  const all = functions.flatMap((f) => f.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const r of all) ran.fill(r.count ? 1 : 0, r.startOffset, r.endOffset);
  const out = []; let at = 0;
  text.split('\n').forEach((line, i) => {
    for (let k = 0; k < line.length; k++) if (ran[at + k] && /[^\s{}();,\]]/.test(line[k])) { out.push(i + 1); break; }
    at += line.length + 1;
  });
  return out;
}

function record(dir) {
  const { Session } = require('inspector');
  const s = new Session(); s.connect();
  s.post('Profiler.enable'); s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const { app } = require('electron');
  let written = false;
  const write = () => {
    if (written) return; written = true;
    s.post('Profiler.takePreciseCoverage', (e, r) => {
      if (e) return;
      const files = {};
      for (const { url, functions } of r.result) {
        const file = url.startsWith('file:') ? fileURLToPath(url) : url;
        const name = path.relative(root, file).split(path.sep).join('/');
        if (/^src\/main\/.*\.js$/.test(name)) files[name] = linesRun(fs.readFileSync(file, 'utf8'), functions);
      }
      fs.writeFileSync(path.join(dir, `${process.pid}-${Date.now()}.json`), JSON.stringify(files));
    });
  };
  const exit = app.exit.bind(app); app.exit = (code) => { write(); exit(code); };
  app.on('quit', write);
}

if (process.env.NOVADM_COVERAGE && process.versions.electron) record(process.env.NOVADM_COVERAGE);

/** Every file of `dir` together: { file: [lines any start ran] }. */
function merge(dir) {
  const all = {};
  for (const f of fs.readdirSync(dir)) for (const [file, lines] of Object.entries(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))) (all[file] ||= new Set()), lines.forEach((n) => all[file].add(n));
  return Object.fromEntries(Object.entries(all).map(([file, lines]) => [file, [...lines].sort((a, b) => a - b)]));
}

module.exports = { linesRun, merge };
