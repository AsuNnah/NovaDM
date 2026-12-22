'use strict';
// Unused code that ESLint and Knip can't see in an Electron app: IPC methods and events, CSS classes and ids,
// settings, images, and top-level names in the UI page scripts. Report only.
//   node tools/check-unused.js [--json]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// A name built at run time (`'is-' + state`) can't be found by search: each exception has its reason.
const EXCEPTIONS = {
  'ipc-method:settings.get': 'the page-permission tests and phase7 read the settings through it',
  'ipc-method:update.check': 'the update self-tests start a check with it',
};

const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (name) => new RegExp(`(^|[^\\w-])${esc(name)}($|[^\\w-])`);

function tracked(root, ...globs) {
  return execFileSync('git', ['ls-files', '--', ...globs], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
}

function find(root = path.join(__dirname, '..')) {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const src = tracked(root, 'src/**/*.js', 'src/**/*.html', 'src/**/*.css').filter((f) => !f.endsWith('.gen.js'));
  const text = Object.fromEntries(src.map((f) => [f, read(f)]));
  const out = [];
  const add = (rule, file, line, name, message) => { if (!EXCEPTIONS[`${rule}:${name}`]) out.push({ rule, file, line, name, message }); };
  // How many times a name appears in the given files, the definition included.
  const count = (name, files, re = word(name)) => files.reduce((n, f) => n + text[f].split('\n').filter((l) => re.test(l)).length, 0);
  const ui = src.filter((f) => f.startsWith('src/ui/'));
  const code = src.filter((f) => f.endsWith('.js') || f.endsWith('.html'));

  // 1. IPC methods (handler tables in src/main: `'tabs.new': (a) => …` or `handlers['x'] = …`) that nothing calls,
  // and calls from a page to methods that don't exist. Method names have a dot.
  const methods = new Map();
  for (const f of code.filter((x) => x.startsWith('src/main/'))) {
    for (const m of text[f].matchAll(/^\s+'([a-zA-Z]\w*\.[\w.-]+)': ?(?:async ?)?(?:\(|[a-z]\w* ?=>|function)|handlers\['([\w.-]+)'\] =/gm)) {
      const name = m[1] || m[2];
      if (!methods.has(name)) methods.set(name, [f, lineOf(text[f], m.index)]);
    }
  }
  for (const [name, [f, line]] of methods) {
    // The downloads pages call `on('stopSeeding')`, which becomes 'downloads.stopSeeding'.
    const short = name.slice(name.lastIndexOf('.') + 1);
    const used = count(name, code, new RegExp(`['"\`]${esc(name)}['"\`]`)) > 1 || (name.startsWith('downloads.') && count(short, ['src/ui/dl-actions.js', 'src/ui/queues.js'], new RegExp(`['"]${esc(short)}['"]`)) > 0);
    if (!used) add('ipc-method', f, line, name, `IPC method \`${name}\` is handled but nothing in the app calls it (tests may).`);
  }
  for (const f of ui) {
    for (const m of text[f].matchAll(/\bapi\.call\(\s*['"]([\w.-]+)['"]/g)) {
      if (!methods.has(m[1])) add('ipc-missing', f, lineOf(text[f], m.index), m[1], `Page calls IPC method \`${m[1]}\`, which main doesn't handle.`);
    }
  }

  // 2. Events main sends to the pages that no page listens to, and listeners for events never sent.
  const sent = new Map();
  for (const f of code.filter((x) => x.startsWith('src/main/'))) {
    for (const m of text[f].matchAll(/(?:\bsend[A-Z]\w*\(|'novadm:event',\s*)'([\w-]+)'/g)) if (!sent.has(m[1])) sent.set(m[1], [f, lineOf(text[f], m.index)]);
  }
  const heard = new Map();
  for (const f of ui) {
    for (const m of text[f].matchAll(/\bapi\.on\(\s*'([\w-]+)'|\bcase '([\w-]+)':/g)) {
      const name = m[1] || m[2];
      if (!heard.has(name)) heard.set(name, [f, lineOf(text[f], m.index), Boolean(m[1])]);
    }
  }
  for (const [name, [f, line]] of sent) {
    if (!heard.has(name)) add('event-unheard', f, line, name, `Event \`${name}\` is sent to the pages but no page listens to it.`);
  }
  for (const [name, [f, line, isOn]] of heard) {
    if (isOn && !sent.has(name)) add('event-unsent', f, line, name, `Page listens to event \`${name}\`, which main never sends.`);
  }

  // 3. CSS classes and ids that no page, script or main code uses.
  for (const f of src.filter((x) => x.endsWith('.css'))) {
    const css = text[f].replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    const seen = new Set();
    for (const rule of css.matchAll(/([^{}]+)\{/g)) {
      const sel = rule[1];
      if (/^\s*@/.test(sel) || /^\s*(from|to|\d+%)\s*$/.test(sel)) continue;
      for (const m of sel.matchAll(/([.#])(-?[a-zA-Z_][\w-]*)/g)) {
        const key = m[1] + m[2];
        if (seen.has(key)) continue;
        seen.add(key);
        if (count(m[2], code) === 0) {
          add(m[1] === '.' ? 'css-class' : 'css-id', f, lineOf(css, rule.index + m.index), m[2],
            `CSS ${m[1] === '.' ? 'class' : 'id'} \`${key}\` is styled but no page or script uses it.`);
        }
      }
    }
  }

  // 4. Settings (src/main/settings.js defaults) that nothing reads.
  const st = 'src/main/settings.js';
  const dStart = text[st] ? text[st].indexOf('function defaults()') : -1;
  const dEnd = dStart < 0 ? -1 : text[st].indexOf('\n}', dStart);
  for (const m of dStart < 0 ? [] : text[st].slice(dStart, dEnd).matchAll(/^ {4}([a-zA-Z]\w*):/gm)) {
    if (count(m[1], code) <= 1) add('setting', st, lineOf(text[st], dStart + m.index), m[1], `Setting \`${m[1]}\` has a default but nothing reads it.`);
  }

  // 5. Images in src/ui/img and assets that nothing refers to (build config included).
  const refs = [...src, ...tracked(root, 'package.json', 'build/*', 'tools/*.js')].map((f) => text[f] ?? read(f)).join('\n');
  for (const f of tracked(root, 'src/ui/img/*', 'assets/*')) {
    if (!refs.includes(path.basename(f))) add('file', f, 1, path.basename(f), `File \`${f}\` is never referred to.`);
  }

  // 6. Top-level functions in the UI page scripts that no page or script uses (ESLint can't see across pages).
  for (const f of ui.filter((x) => x.endsWith('.js') && !path.basename(x).startsWith('preload-'))) {
    for (const m of text[f].matchAll(/^(?:async\s+)?function\*?\s+([\w$]+)/gm)) {
      if (count(m[1], ui) <= 1) add('ui-function', f, lineOf(text[f], m.index), m[1], `Function \`${m[1]}\` is never called.`);
    }
  }
  return out;
}

if (require.main === module) {
  const found = find();
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(found, null, 1));
  else for (const x of found) console.log(`${x.file}:${x.line} ${x.rule} ${x.message}`);
  console.error(`${found.length} unused`);
}

module.exports = { find };
