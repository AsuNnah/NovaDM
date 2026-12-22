'use strict';
// Compares the real app with the approved design pictures: fills a throwaway profile with the design's made-up content,
// opens every screen at the design's size, and writes reference | app | difference to NOVADM_COMPARE_OUT.
//   NOVADM_COMPARE_REF=<folder with light-main.png …> NOVADM_COMPARE_OUT=<folder> NOVADM_USERDATA=<empty folder>
//   NOVADM_SELFTEST=tools/compare-ui.js xvfb-run -a -s "-screen 0 1400x1300x24" npx electron . --no-sandbox
// NOVADM_COMPARE_ONLY=main,menu limits it to those screens.
// tools/qc.js ui uses it without design pictures: NOVADM_COMPARE_REF is then an earlier run of this script (or nothing),
// and NOVADM_COMPARE_AUDIT=1 also checks accessibility on every screen (ui-audit.js).
const fs = require('fs');
const path = require('path');
const { nativeImage, nativeTheme } = require('electron');
const { shootWindow } = require('./shoot-window');

// The design shows Friday 18 December 2026, 13:26: start every clock there.
const RealDate = Date;
const SHIFT = new RealDate(2026, 11, 18, 13, 26, 5).getTime() - RealDate.now();
const shim = `(() => { const R = Date; const s = ${SHIFT}; if (R.shifted) return; globalThis.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + s); } static now() { return R.now() + s; } }; Date.shifted = true; })();`;

const REF = process.env.NOVADM_COMPARE_REF;
const OUT = process.env.NOVADM_COMPARE_OUT;
const AUDIT = process.env.NOVADM_COMPARE_AUDIT;
const ONLY = (process.env.NOVADM_COMPARE_ONLY || '').split(',').filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); while (RealDate.now() - t0 < ms) { if (await fn()) return true; await sleep(50); } return false; };
const at = (h, m, day = 18) => new RealDate(2026, 11, day, h, m).getTime();
const MB = 1024 ** 2; const GB = 1024 ** 3;

const ICON = (bg, d) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="32" height="32"><rect width="16" height="16" rx="3" fill="${bg}"/><path fill="#fff" d="${d}"/></svg>`)}`;
const BOAT = ICON('#2F6672', 'M8.5 2.5V10H13zM7.5 4.5V10H4zM3 11h10l-1.5 2.5h-7z');
const FERRY = ICON('#B5472F', 'M5 4h6v3h2l-1.5 4h-7L3 7h2zM3 12h10v1.5H3z');
const HARBOUR = '<svg viewBox="0 0 760 400" preserveAspectRatio="xMidYMid slice"><path fill="#C9D6D8" d="M0 0h760v400H0z"/><path fill="#EBD9B4" d="M0 150h760v70H0z"/><path fill="#8FA3A0" d="M0 205l120-38 90 20 130-42 150 46 120-28 150 40v30H0z"/><path fill="#47686E" d="M0 220h760v180H0z"/><path fill="#5B7D82" d="M60 260h190v5H60zM330 290h250v5H330zM130 330h150v5H130zM480 350h210v5H480z"/><path fill="#2F3B3C" d="M560 205h200v25H560zM585 230h10v60h-10zM665 230h10v60h-10zM735 230h10v60h-10z"/><path fill="#F4EFE4" d="M280 240h130l-18 28H300z"/><path fill="#A8452F" d="M300 268h92l-5 9h-80z"/><path fill="#F4EFE4" d="M336 150h5v90h-5zM345 165l44 68h-44z"/></svg>';
const TITLES = { '/morning': 'Harbour Notes', '/tides': 'Tide tables', '/charts': 'Chart archive', '/weather': 'Coastal weather', '/video': 'Harbour tour' };
const page = (p) => `<!doctype html><meta charset="utf-8"><title>${TITLES[p] || 'Harbour Notes'}</title><link rel="icon" href="${BOAT}"><style>:root{color-scheme:light dark;background:#fff;color:#1c1c1c}@media(prefers-color-scheme:dark){:root{background:#17191a;color:#dcdcdc}}body{margin:0;overflow:hidden}div.col{width:720px;margin-left:130px;padding:32px 0;font:17px/1.55 Georgia,'Times New Roman',serif}h5{font:700 34px/1.2 Georgia,'Times New Roman',serif;margin:0 0 12px}p{margin:0}.pic{height:330px;margin:16px 0}.pic svg{width:100%;height:100%;display:block}p+p{margin-top:12px}</style><div class="col"><h5>${p === '/video' ? 'Harbour tour, full film' : 'A slow morning at the harbour'}</h5><p>By the Harbour Notes desk</p><div class="pic">${HARBOUR}</div><p>The ferry leaves the old harbour twice a day, and the timetable has not changed in thirty years. Fishermen still mend their nets along the eastern wall, where the morning light arrives first.</p><p><u>Download the harbour survey (zip)</u></p></div>`;

const PAGE = 'https://harbournotes.example';
const FILES = [
  { name: 'coast-lidar-tiles.zip', state: 'downloading', received: 2.42 * GB, size: 3.9 * GB, percent: 62, speed: 18.6 * MB, connections: 32, addedAt: at(13, 22), dir: 'Archives', url: 'https://files.harbournotes.example/open/2026/survey/tiles/coast-lidar-tiles.zip', pageUrl: `${PAGE}/charts` },
  { name: 'Harbour tour, full film.mp4', state: 'downloading', received: 312 * MB, size: 1.3 * GB, percent: 24, speed: 6.2 * MB, connections: 8, addedAt: at(13, 21), category: 'video' },
  { name: 'field-recordings.flac', state: 'paused', received: 37.7 * MB, size: 92 * MB, percent: 41, addedAt: at(13, 20), category: 'music' },
  { name: 'port-archive-2024.tar.gz', state: 'scheduled', received: 0, size: 500 * MB, addedAt: at(13, 19), queue: 'overnight' },
  { name: 'missing-tiles.zip', state: 'error', error: 'HTTP 404', received: 0, size: -1, addedAt: at(13, 18) },
  { name: 'harbour-guide.pdf', state: 'done', received: 2.8 * MB, size: 2.8 * MB, completedAt: at(13, 25), scan: 'clean', addedAt: at(13, 17) },
  { name: 'tide-model.7z', state: 'done', received: 180 * MB, size: 180 * MB, completedAt: at(13, 24), scan: 'clean', addedAt: at(13, 16) },
];
const parts = (n, pct) => { const spread = Math.min(pct, 100 - pct) * 0.9; return Array.from({ length: n }, (_, i) => { const a = Math.sin(((i % Math.ceil(n / 2)) + 1) ** 2 * 2.4) * spread; return Math.round((pct + (i < n / 2 ? a : -a)) * 10) / 10; }); };
const VIDEOS = [
  { id: 'v1', kind: 'hls', name: 'Harbour tour, full film', playing: true, duration: 2530, variants: [{ url: 'a', label: '1920 × 1080', size: 1.3 * GB }, { url: 'b', label: '1280 × 720', size: 0.7 * GB }] },
  { id: 'v2', kind: 'file', name: 'Harbour tour, trailer', duration: 65, size: 38.2 * MB, width: 1280, height: 720, variants: [] },
  { id: 'v3', kind: 'hls', name: 'Harbour webcam', live: true, variants: [] },
  { id: 'v4', kind: 'hls', name: 'Archive interview', encryption: 'drm', variants: [] },
].map((v) => ({ ...v, thumbnail: `data:image/svg+xml,${encodeURIComponent(HARBOUR.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="760" height="400" '))}` }));
const GRAB = [['harbour-morning.jpg', 1520, 800], ['eastern-wall.jpg', 1520, 800], ['nets-detail.jpg', 1200, 1200], ['ferry-1994.jpg', 900, 620], ['chart-small.png', 640, 480]].map(([name, w, h]) => ({ kind: 'image', name, w, h, alt: '', url: `${PAGE}/${name}`, pageUrl: `${PAGE}/morning` }));

module.exports = async (t) => {
  const { app, browser, browsing, downloads, media, settings, adblock, ipc, getWindow, chromeView, overlayView, setPanel } = t;
  const result = [];
  try {
    globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + SHIFT); } static now() { return RealDate.now() + SHIFT; } };
    fs.mkdirSync(OUT, { recursive: true });
    const win = getWindow();
    const run = (v, code) => v.webContents.executeJavaScript(code, true);
    const ui = (code) => run(chromeView, code);
    const panel = (code) => run(overlayView, code);
    for (const v of [chromeView, overlayView]) await run(v, shim);
    const first = browser.tabs.get(browser.order[0]);
    first.wc.session.protocol.handle('https', (req) => { const u = new URL(req.url); return u.hostname === 'harbournotes.example' ? new Response(page(u.pathname), { headers: { 'content-type': 'text/html; charset=utf-8' } }) : new Response('', { status: 404 }); });

    // Content: downloads, queues, bookmarks, history
    settings.set({ accent: 'auto', maxActive: 3, connections: 16, notifyOnComplete: false, autoResume: false, skipEditor: false, categoryFolders: true, downloadDir: 'C:\\Users\\you\\Downloads', adblock: true, secureDns: 'cloudflare', secureDnsStrict: false, ytdlpAuto: true, blockThirdPartyCookies: true, queues: [{ id: 'main', name: 'Main', maxActive: 0, schedule: null }, { id: 'overnight', name: 'Overnight', maxActive: 2, schedule: { enabled: true, start: '01:00', stop: '07:00', days: [1, 2, 3, 4, 5] } }] });
    const home = 'C:\\Users\\you\\Downloads';
    FILES.forEach((f, i) => downloads.records.set(`d${i}`, { id: `d${i}`, kind: 'http', category: 'other', sources: [f.url || `https://files.harbournotes.example/${f.name}`], savePath: `${home}\\${f.dir ? f.dir + '\\' : ''}${f.name}`, queue: 'main', pageUrl: `${PAGE}/morning`, resumable: true, ...f }));
    downloads.persist = () => {};
    const bm = browsing.bookmarks; const addMark = bm.add.bind(bm); bm.add = (b) => { const n = addMark(b); n.icon = BOAT; return n; };
    const MARKS = [['Harbour Notes', '/morning'], ['Tide tables', '/tides'], ['Chart archive', '/charts'], ['Coastal weather', '/weather'], ['Harbour tour, full film', '/video']];
    for (const [title, p] of MARKS) bm.add({ url: PAGE + p, title, parent: 'bar' });
    adblock.count = () => (shown ? 12 : 0);
    let shown = 'harbour';

    const open = async (url) => {
      const id = browser.createTab({ url, win: 'normal', background: true });
      await until(() => { const x = browser.tabs.get(id); return x && x.wc && !x.loading && x.wc.getURL().length > 12; });
      return id;
    };
    const ids = {};
    const closeAll = (keep) => { for (const id of browser.order.slice()) if (!keep.includes(id)) browser.closeTab(id); };
    const internal = async (p) => { // NovaDM's own page, with its clock moved too
      const id = await open('novadm://' + p);
      const wc = browser.tabs.get(id).wc;
      wc.debugger.attach(); await wc.debugger.sendCommand('Page.enable'); await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: shim });
      wc.reload(); await sleep(200); await until(() => !wc.isLoading()); await sleep(250);
      return id;
    };
    ids.home = await open(`${PAGE}/morning`); ids.tides = await open(`${PAGE}/tides`); ids.charts = await open(`${PAGE}/charts`);
    const homeTab = browser.tabs.get(ids.home); homeTab.wc.loadURL(`${PAGE}/tides`); await sleep(300); homeTab.wc.loadURL(`${PAGE}/morning`); await sleep(300); homeTab.readable = true; browser.refreshTabState(homeTab);
    closeAll(Object.values(ids));
    const g = browser.addToGroup(ids.tides); browser.updateGroup(g, { title: 'Research' }); browser.addToGroup(ids.charts, g);
    const hist = browsing.history; hist.visits.length = 0;
    let seq = 1000;
    for (const [h, m, d, title, url] of [[17, 52, 17, 'Net mending, part one', 'https://ropework.example/nets-1'], [18, 1, 17, 'Net mending, part two', 'https://ropework.example/nets-2'], [18, 5, 17, 'Knots every sailor uses', 'https://ropework.example/knots'], [21, 38, 17, 'Old harbour, then and now', `${PAGE}/then-and-now`], [21, 40, 17, 'Ferry timetable', 'https://ferries.example/timetable'], [13, 15, 18, 'Harbour Notes', `${PAGE}/morning`], [13, 17, 18, 'Tide tables', `${PAGE}/tides`], [13, 20, 18, 'Chart archive', `${PAGE}/charts`], [13, 22, 18, 'Coastal weather', `${PAGE}/weather`], [13, 24, 18, 'Harbour tour, full film', `${PAGE}/video`]]) hist.visits.push({ id: ++seq, url, title, t: at(h, m, d) });
    hist.add = () => null;
for (const [host, icon] of [['harbournotes.example', BOAT], ['ferries.example', FERRY]]) browsing.siteIcons.sites[host] = { icon, src: icon, seen: Date.now() }; browsing.siteIcons.keepOnly = () => {}; bm.emit('changed');

    // Answers that need a real network, a real disk or a real page
    ipc['media.ytdlpAuto'] = () => null;
    const realList = media.list.bind(media);
    media.list = (id) => (shown === 'video' ? { ...realList(id), items: VIDEOS } : { ...realList(id), items: [] }); media.count = () => (shown === 'video' ? 4 : 0);
    t.ytdlp.available = () => true;
    ipc['grab.scan'] = async () => ({ items: GRAB, title: 'Harbour Notes' });
    const realProps = downloads.properties.bind(downloads);
    downloads.properties = (id) => ({ ...realProps(id), parts: parts(32, 62), avgSpeed: 17.9 * MB, activeMs: 135e3, modifiedAt: at(13, 24) });
    ipc['downloads.freeSpace'] = () => ({ free: 412 * GB, dir: home });

    const select = async (id) => { browser.selectTab(id); await sleep(150); downloads.emit('changed'); await sleep(350); };
    const panelOf = (btn, s = 'harbour') => async () => { shown = s; await select(s === 'video' ? await open(`${PAGE}/video`) : ids.home); await ui(`document.getElementById('${btn}').click()`); await sleep(500); };
    const pageOf = (p, act) => async () => { shown = 'harbour'; const id = await internal(p); closeAll([ids.home, ids.tides, ids.charts, id]); await select(id); browser.tabs.get(id).wc.focus(); if (act) { await browser.tabs.get(id).wc.executeJavaScript(act, true); await sleep(300); } };
    const SCREENS = require('./compare-screens.js')({ ...t, openPanel: async (name) => { await ipc['panel.open']({ name }); await sleep(400); }, ids, ui, panel, sleep, select, open, internal, closeAll, panelOf, pageOf, PAGE, GB, MB, win, getWindow, setShown: (s) => { shown = s; }, emitAll: () => downloads.emit('changed') });
    for (const mode of ['light', 'dark']) {
      settings.set({ theme: mode }); nativeTheme.themeSource = mode;
      await sleep(1500); // the colours fade over
      for (const [name, prepare, opts = {}] of SCREENS) {
        if (ONLY.length && !ONLY.includes(name)) continue;
        const ref = REF ? nativeImage.createFromPath(path.join(REF, `${mode}-${name}.png`)) : null;
        const edge = ref && !fs.existsSync(path.join(REF, 'result.json')) ? 1 : 0; // the design's pictures have a 1 px edge
        if (edge && ref.isEmpty()) { result.push({ screen: `${mode}-${name}`, error: 'no design picture' }); continue; }
        const { width, height } = ref && !ref.isEmpty() ? ref.getSize() : { width: 1188, height: 760 };
        win.setContentSize(width - 2 * edge, height - 2 * edge);
        setPanel(false); closeAll([ids.home, ids.tides, ids.charts]); shown = 'harbour'; await select(ids.home);
        try {
          const target = (await prepare()) || win;
          await sleep(opts.wait || 200);
          const file = path.join(OUT, `${mode}-${name}.png`);
          await shootWindow(target, file);
          const row = { screen: `${mode}-${name}` };
          if (ref && !ref.isEmpty()) Object.assign(row, compare(ref, nativeImage.createFromPath(file), path.join(OUT, `${mode}-${name}-diff.png`), edge));
          if (AUDIT) {
            const views = target.contentView.children.filter((v) => v.webContents && v.getVisible && v.getVisible() && v.getBounds().width > 1);
            row.problems = [];
            for (const v of views) {
              const own = !/\/(chrome|panel)\.html/.test(v.webContents.getURL()); // a page, not a toolbar or its panels
              row.problems.push(...await require('./ui-audit').audit(v.webContents, { keyboard: mode === 'light', zoom: own && mode === 'light' }));
            }
          }
          result.push(row);
          if (opts.after) await sleep(opts.after);
        } catch (e) { result.push({ screen: `${mode}-${name}`, error: String((e && e.stack) || e).slice(0, 400) }); }
      }
    }
  } catch (e) { result.push({ error: String((e && e.stack) || e) }); }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 1));
  app.exit(0);
};

/** Writes reference | app | difference, and says how many of the design's pixels differ clearly. */
function compare(ref, shot, file, edge) {
  const LIMIT = edge ? 48 : 8; // drawn by another program: only clear differences; by the same one: any real one
  const { width: rw, height: rh } = ref.getSize(); const w = rw - 2 * edge; const h = rh - 2 * edge;
  const s = shot.getSize(); const a = ref.toBitmap(); const b = shot.toBitmap();
  const out = Buffer.alloc((w * 3 + 20) * h * 4, 128); const W = w * 3 + 20; let diff = 0; const rows = new Array(h).fill(0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((y + edge) * rw + x + edge) * 4; const j = (Math.min(y, s.height - 1) * s.width + Math.min(x, s.width - 1)) * 4;
    const d = y < s.height && x < s.width ? Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]), Math.abs(a[i + 2] - b[j + 2])) : 255;
    if (d > LIMIT) { diff++; rows[y]++; }
    for (const [at0, src, k] of [[0, a, i], [w + 10, b, j]]) { const o = (y * W + at0 + x) * 4; out[o] = src[k]; out[o + 1] = src[k + 1]; out[o + 2] = src[k + 2]; out[o + 3] = 255; }
    const o = (y * W + w * 2 + 20 + x) * 4; const v = d > LIMIT ? 0 : 255 - Math.round((255 - a[i + 1]) / 6); out[o] = v; out[o + 1] = v; out[o + 2] = d > LIMIT ? 230 : v; out[o + 3] = 255;
  }
  fs.writeFileSync(file, nativeImage.createFromBitmap(out, { width: W, height: h }).toPNG());
  const bad = rows.map((n, y) => [y, n]).filter(([, n]) => n > 3).map(([y]) => y);
  return { diff, percent: Math.round((diff / (w * h)) * 10000) / 100, firstRow: bad[0] ?? null, lastRow: bad[bad.length - 1] ?? null };
}
