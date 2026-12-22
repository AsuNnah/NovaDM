'use strict';
// For the hostile in-app tests: notices crashes and errors in every process, and keeps system windows (file dialogs,
// menus, other programs) from opening and waiting for a person.
const os = require('os');
const path = require('path');
const electron = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Found by these tests, harmless to the user, and waiting for its fix: shown in the result, but not a failure every
// night, which would hide new ones. Take the line out with the fix.
const KNOWN = [
  /Object has been destroyed\s+at Browser\.loadInTab/, // a tab closed in the moment it is made (browser.js, revive)
  /Object has been destroyed\s+at Timeout\.run .*main\.js/, // a tab closed within 0.3 s of opening its developer tools (main.js, devTools)
  /nextArea is not defined/, // F6 while the downloads page is still loading (main.js)
  /Failed to execute 'remove' on 'Element'.*'blur' event/, // the toolbar removes a field that its blur already removed (chrome.js)
];

function watch(t) {
  // A random click may choose "shut down when all downloads finish": then NovaDM only writes it to this file.
  process.env.NOVADM_DRYRUN_POWER = path.join(os.tmpdir(), 'novadm-no-shutdown.txt');
  const { app, dialog, shell, Menu } = electron;
  const trouble = [];
  const known = [];
  const note = (s) => { if (KNOWN.some((re) => re.test(s))) { if (!known.length) known.push(s); return; } if (trouble.length < 30 && !trouble.includes(s)) trouble.push(s); };
  process.on('uncaughtException', (e) => note(`main process: ${String((e && e.stack) || e).slice(0, 400)}`));
  const closed = { asked: 0 }; // a page was closed while NovaDM was asking it something: harmless, only counted
  process.on('unhandledRejection', (e) => { if (/Render frame was disposed/.test(e && e.message)) { closed.asked++; return; } note(`main process, promise: ${String((e && e.stack) || e).slice(0, 400)}`); });
  app.on('render-process-gone', (_e, wc, d) => { if (!['clean-exit', 'killed'].includes(d.reason)) note(`page process ended: ${d.reason} (${kind(wc)})`); });
  app.on('child-process-gone', (_e, d) => { if (!['clean-exit', 'killed'].includes(d.reason)) note(`${d.type} process ended: ${d.reason}`); });
  const kind = (wc) => { try { return new URL(wc.getURL()).pathname.split('/').pop() || wc.getURL().slice(0, 40); } catch { return 'closed'; } };
  const own = (wc) => { try { return /^(app|novadm):/.test(wc.getURL()); } catch { return false; } };
  const listen = (wc) => wc.on('console-message', (e) => { if (own(wc) && e.level === 'error' && /Uncaught|TypeError|ReferenceError|RangeError/.test(e.message)) note(`${kind(wc)}: ${e.message.slice(0, 300)}`); });
  electron.webContents.getAllWebContents().forEach(listen);
  app.on('web-contents-created', (_e, wc) => listen(wc));

  for (const k of ['showOpenDialog', 'showSaveDialog']) dialog[k] = async () => ({ canceled: true, filePaths: [], filePath: '' });
  dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  dialog.showErrorBox = (a, b) => note(`error box: ${a} ${b}`.slice(0, 300));
  const opened = [];
  for (const k of ['openExternal', 'openPath']) shell[k] = async (x) => { opened.push(String(x)); return ''; };
  shell.showItemInFolder = () => {};
  Menu.prototype.popup = () => {};
  t.ipc['window.close'] = () => {}; // the test closes the app itself
  t.getWindow().on('close', (e) => { if (!done) e.preventDefault(); });
  app.on('before-quit', (e) => { if (!done) e.preventDefault(); });
  let done = false;

  /** How long NovaDM's own toolbar needs to answer now (ms). */
  const answers = async () => {
    const t0 = Date.now();
    await Promise.race([t.chromeView.webContents.executeJavaScript('new Promise((r) => setTimeout(r, 0, 1))', true), sleep(15000)]);
    return Date.now() - t0;
  };
  return { trouble, known, closed, opened, note, answers, sleep, finish: () => { done = true; } };
}

/** A random generator with a seed, so a run can be repeated. */
function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

module.exports = { watch, random };
