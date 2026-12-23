'use strict';
// Every window and view NovaDM opens keeps Electron's protections on. Takes the place of the Electronegativity scan, which
// is archived and knows no Electron after 45.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'src', 'main');
const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/ .*$/gm, '')]);

/** What is wrong with the windows a script opens. */
function weak(text) {
  const out = [];
  for (const m of text.matchAll(/new (WebContentsView|BrowserWindow)\(/g)) {
    // The call, up to its closing bracket.
    let end = m.index + m[0].length; for (let open = 1; open && end < text.length; end++) open += { '(': 1, ')': -1 }[text[end]] || 0;
    const call = text.slice(m.index, end);
    for (const want of ['sandbox: true', 'contextIsolation: true']) if (!call.includes(want)) out.push(`${m[1]} without ${want}`);
  }
  for (const m of text.matchAll(/\b(sandbox|contextIsolation|webSecurity)\b['"]?\s*[:=]\s*(false|0|!1)|\b(nodeIntegration|nodeIntegrationInWorker|webviewTag|allowRunningInsecureContent|experimentalFeatures)\b['"]?\s*[:=]\s*(true|1|!0)|\b(enableRemoteModule|enableBlinkFeatures)\b/g)) out.push(m[0]);
  return out;
}

test('no window without sandbox and context isolation, none with Node or without web security', () => {
  assert.deepStrictEqual(files.flatMap(([f, text]) => weak(text).map((w) => `${f}: ${w}`)), []);
  assert.ok(files.reduce((n, [, t]) => n + (t.match(/new WebContentsView\(/g) || []).length, 0) >= 5, 'it still finds the windows');
  const good = "new WebContentsView({ webPreferences: { preload: f(x), contextIsolation: true, sandbox: true } })"; assert.deepStrictEqual(weak(good), []);
  for (const bad of [good.replace('contextIsolation: true', 'contextIsolation: false'), good.replace(', sandbox: true', ''), good.replace('sandbox', 'nodeIntegration: true, sandbox'), good.replace('sandbox', 'webSecurity: false, sandbox'), 'new BrowserWindow()']) assert.ok(weak(bad).length, bad);
});

test('every page of the interface has its own strict content policy', () => {
  const ui = path.join(__dirname, '..', 'src', 'ui');
  for (const f of fs.readdirSync(ui).filter((x) => x.endsWith('.html'))) assert.match(fs.readFileSync(path.join(ui, f), 'utf8'), /http-equiv="Content-Security-Policy" content="default-src 'none'/, f);
});
