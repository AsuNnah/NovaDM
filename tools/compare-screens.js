'use strict';
// How to bring up each screen of the design in the real app, for compare-ui.js: [name, prepare, options].
// The accessibility checks need the private window open a little longer.
const fs = require('fs');
const path = require('path');

// Every section of the settings page, also one added tomorrow; the ones named below have made-up content of their own.
const SECTIONS = [...fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'settings.html'), 'utf8').matchAll(/<section id="([\w-]+)"/g)].map((m) => m[1])
  .filter((s) => !['appearance', 'privacy', 'downloads', 'add-ons', 'about'].includes(s));
const LINGER = process.env.NOVADM_COMPARE_AUDIT ? 12000 : 1500;

module.exports = ({ browser, closeAll, getWindow, downloads, pageOf, browsing, chromeView, overlayView, ids, openPanel, panelOf, open, internal, select, PAGE, MB, addFlow, panel, sleep }) => [
  ['main', async () => {}],
  ['menu', panelOf('menu-btn')],
  ['zoom', async () => { const t = browser.activeTab(); for (let i = 0; i < 4; i++) browser.zoom(t, 'zoom-in'); await sleep(300); await panelOf('zoom-pill')(); setTimeout(() => browser.zoom(t, 'zoom-reset'), LINGER); }, { after: LINGER + 2500 }],
  ['media', panelOf('media-btn', 'video')],
  ['grab', async () => { await panelOf('grab-btn')(); await panel(`for (const i of [0, 1, 2]) document.querySelectorAll('#glist input')[i].click()`); }],
  ['guard', async () => {
    for (const v of [chromeView, overlayView]) v.webContents.send('novadm:event', 'dns-warning', { on: true });
    await panelOf('shield-pill')();
    await panel(`shieldsData.dnsFallback = true; render()`); chromeView.webContents.send('novadm:event', 'dns-warning', { on: true });
  }],
  ['downloads-panel', panelOf('dl-btn')],
  ['history-panel', async () => { const h = browsing.history; const all = h.visits.slice(); h.visits.splice(0, h.visits.length - 5); await panelOf('history-btn')(); h.visits.splice(0, Infinity, ...all); }],
  ['dialog', async () => {
    addFlow.enqueue({ kind: 'one', origin: 'manual', spec: { kind: 'http', name: 'harbour-survey-2025.zip', size: 700 * MB, url: 'https://files.harbournotes.example/harbour-survey-2025.zip', dir: 'C:\\Users\\you\\Downloads\\Archives' } });
    await sleep(500); await panel(`document.querySelector('.fold').click()`);
  }],
  ['tabs', async () => {
    await open(`${PAGE}/weather`); await open(`${PAGE}/video`); await internal('settings');
    await select(ids.home); await openPanel('tabsearch');
  }],
  ['downloads', pageOf('downloads', `focusRow('d0')`)],
  ['download-menu', pageOf('downloads', `tick('d1', true); tick('d2', true); popMenu(rows.get('d1').querySelector('.icb'), dlMenu(find('d1'), ctx), 290)`)],
  ['details', pageOf('downloads', `focusRow('d0'); openDetails('d0')`)],
  ['queues', pageOf('downloads/queues', `document.querySelector('.qi.on').focus()`)],
  ['empty', async () => {
    const all = new Map(downloads.records); downloads.records.clear();
    try { const shot = await pageOf('downloads', `document.getElementById('more').click(); document.activeElement.blur()`)(); await sleep(300); return shot; } finally { setTimeout(() => { for (const [k, v] of all) downloads.records.set(k, v); }, 1500); }
  }, { after: 1600 }],
  ['settings', pageOf('settings')],
  ['privacy', pageOf('settings/privacy', `current.dnsStatus = { mode: 'secure', unreachable: true, note: 'Not reachable on this network. Using normal DNS for now.' }; renderDns()`)],
  ['download-settings', pageOf('settings/downloads')],
  ['addons', pageOf('settings/add-ons', `for (const [k, st] of [['a2', 'done'], ['ff', 'wait'], ['yt', 'wait']]) { say($(k + 'Status'), st, st === 'done' ? 'Ready, 1.37.0' : 'Not installed'); $(k + 'Install').hidden = st === 'done'; $(k + 'Remove').hidden = st !== 'done'; }`)],
  ['about', pageOf('settings/about', `$('aboutVersion').textContent = '1.9.7'; $('aboutBuild').textContent = 'Installed. Electron 45.7.0, Chromium 156.0.8078.129'; $('aboutUpdate').textContent = 'Updates install by themselves. When one is ready, Restart to update appears here.'`)],
  ...SECTIONS.map((s) => [`settings-${s}`, pageOf(`settings/${s}`)]),
  ['history', pageOf('history')],
  ['find', async () => { browsing.openFind('harbour'); await sleep(900); }],
  ['reader', async () => { const id = await open(`${PAGE}/morning`); await select(id); const r = await browsing.openReader(id); if (!r.ok) throw new Error(r.error); await sleep(1200); }],
  ['bookmarks', pageOf('bookmarks', `tick(kids('bar')[1], true); document.querySelector('#list input').focus()`)],
  ['newtab', pageOf('newtab')],
  ['private', async () => {
    const id = browser.createTab({ url: 'novadm://newtab', incognito: true }); await sleep(1200);
    const w = browser.tabs.get(id); const pw = getWindow('private'); pw.setContentSize(1188, 760); await sleep(300); setTimeout(() => browser.closeTab(id), LINGER); return w && pw;
  }, { after: LINGER + 100 }],
  ['error', async () => { const id = await open('https://harbournotes.example/pier'); const wc = browser.tabs.get(id).wc; await wc.loadURL('app://ui/error.html?u=https%3A%2F%2Fharbournotes.example%2Fpier&c=-102&d=ERR_CONNECTION_REFUSED'); closeAll([ids.home, ids.tides, ids.charts, id]); await select(id); wc.focus(); }],
];
