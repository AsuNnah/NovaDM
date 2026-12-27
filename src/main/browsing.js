'use strict';
// Everyday-browser features around the tab manager: history, bookmarks (+ bar), find in page,
// restoring tabs, address-bar suggestions, reader view, unloading idle tabs, the size of NovaDM's
// own screens, Shields rules and "clear when NovaDM closes".
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, WebContentsView, Menu, dialog, nativeImage, safeStorage } = require('electron');
const diagnostics = require('./diagnostics');
const { underPressure, appMemoryBytes, cleanLeftovers } = require('./housekeeping');
const { History, Bookmarks, TabSession, collapseVisits } = require('./library');
const { SiteIcons, iconType } = require('./site-icons');
const bookmarkImport = require('./bookmarks-import');
const { menuText, siteOf } = require('./util');
const { guardFor, sessionLookup, openerFor } = require('./netguard');
const { Shields } = require('./shields');
const { COLORS, COLOR_HEX } = require('./tab-groups');
const exitMarker = require('./exit-marker');
const sessionCookies = require('./session-cookies');

const UI_DIR = path.join(__dirname, '..', 'ui');
const UI_PRELOAD = path.join(UI_DIR, 'preload-ui.js');
const BASE_CHROME = 86; // tab strip (40) + toolbar (46)
const BAR_HEIGHT = 30; // bookmarks bar
const FIND_W = 400;
const FIND_H = 52;

function setupBrowsing({ settings, browser, net, userDataDir, sendUI, setPanel, getWindow, relayout, restack, starRect }) {
  const history = new History(userDataDir);
  const bookmarks = new Bookmarks(userDataDir);
  const tabSession = new TabSession(userDataDir);
  const siteIcons = new SiteIcons(userDataDir);
  const shields = new Shields(settings);
  browser.shields = shields;
  browser.isBookmarked = (url) => !!url && bookmarks.has(url);
  browser.bookmarkFolder = (url) => {
    const b = url && bookmarks.find(url);
    if (!b) return '';
    return b.parent === 'bar' ? 'the bookmarks bar' : b.parent === 'other' ? 'Other bookmarks' : `the folder “${(bookmarks.node(b.parent) || {}).title || ''}”`;
  };

  // The current window's find bar; each window has its own (main.js switches with useFind).
  let find = { view: null, open: false };
  const readerPages = new Map(); // id -> { article, url }
  let readerSeq = 0;

  const scale = () => Math.max(0.75, Math.min(2, (Number(settings.get('uiScale')) || 100) / 100));
  const barVisible = () => settings.get('showBookmarksBar') !== false && bookmarks.items.length > 0;
  const chromeHeight = () => Math.round((BASE_CHROME + (barVisible() ? BAR_HEIGHT : 0)) * scale());
  // Where the panel view starts: under the tabs, right under the address box (over the bookmarks bar), or under the whole frame.
  const panelTop = (place) => (place === 'page' ? chromeHeight() : Math.round((place === 'tabs' ? 40 : BASE_CHROME - 2) * scale()));

  // ---- history ----
  browser.on('visit', (tab, url) => { history.add(url, tab.title); saveSession(); });
  browser.on('title', (tab, title) => { if (tab.wc && !tab.wc.isDestroyed()) history.setTitle(tab.wc.getURL(), title); });

  // ---- restore tabs ----
  // Every normal window (private windows are never kept), the main one first, with its place on screen.
  function saveSession() {
    if (browser.shuttingDown || settings.get('restoreTabs') === false) return;
    const keys = browser.normalWindows().sort((a, b) => (a === 'normal' ? -1 : b === 'normal' ? 1 : 0));
    if (keys.some((k) => browser.groups[k].closing)) return;
    const windows = keys.map((k) => {
      const { order, activeId, tabGroups } = browser.groups[k];
      const tabs = order.map((id) => browser.tabs.get(id)).filter((t) => t && !t.incognito && /^(https?|novadm):/i.test(t.url || ''));
      const groups = [...tabGroups.values()].filter((g) => tabs.some((t) => t.groupId === g.id));
      return { tabs, groups, active: Math.max(0, tabs.findIndex((t) => t.id === activeId)), bounds: browser.windowBounds ? browser.windowBounds(k) : null };
    }).filter((w) => w.tabs.length);
    if (windows.length) tabSession.save(windows);
  }
  browser.on('tabs', (_tabs, _active, kind) => { if (kind !== 'private') saveSession(); });
  let placeTimer = null; // moving or resizing a window: saved once it has stopped
  browser.on('windows-changed', () => { clearTimeout(placeTimer); placeTimer = setTimeout(saveSession, 500); });

  /** First tabs at start-up: the saved ones (only the active one loads right away), or a new tab. */
  function openStartTabs(openUrl) {
    if (openUrl) return browser.createTab({ url: openUrl });
    const s = settings.get('restoreTabs') !== false ? tabSession.load() : { windows: [] };
    if (!s.windows.length) return browser.createTab({ url: 'novadm://newtab' });
    // Every window from last time, each with its tabs, groups and place; the first is this one.
    let first = null;
    s.windows.forEach((w, i) => {
      const win = i === 0 ? 'normal' : browser.newWindow({ bounds: w.bounds, empty: true });
      if (i === 0 && browser.placeWindow) browser.placeWindow('normal', w.bounds);
      const gids = new Map(w.groups.map((g) => [g.id, browser.restoreGroup(g, win)])); // pinned tabs and groups come back too
      const ids = w.tabs.map((t) => browser.createTab({ win, url: t.url, title: t.title, background: true, lazy: true, pinned: !!t.pinned, groupId: gids.get(t.group) ?? null }));
      const active = ids[w.active] || ids[0];
      browser.selectTab(active);
      if (i === 0) first = active;
    });
    if (s.windows.length > 1 && browser.focusWindow) browser.focusWindow('normal');
    return first;
  }

  // ---- unload idle tabs ----
  setInterval(() => {
    const minutes = Number(settings.get('discardTabsAfter')) || 0;
    if (minutes > 0) browser.discardIdle(minutes);
  }, 60000).unref();

  // ---- memory overload protection: unload background tabs while memory is short ----
  const memoryCheck = () => {
    if (settings.get('memorySaver') === false) return [];
    const mem = { freeBytes: os.freemem(), totalBytes: os.totalmem(), appBytes: appMemoryBytes(app.getAppMetrics()) };
    if (!underPressure(mem)) return [];
    const ids = browser.discardForMemory(3); // a few at a time, so it never empties every window at once
    if (ids.length) diagnostics.add('note', [`memory low (${Math.round((mem.freeBytes / mem.totalBytes) * 100)}% of the PC free, NovaDM ${Math.round(mem.appBytes / 1048576)} MB): unloaded ${ids.length} background tab(s)`]);
    return ids;
  };
  setInterval(memoryCheck, 15000).unref();

  // ---- leftovers from a crash (temp folders, Chromium's half-written files) ----
  setTimeout(() => {
    const removed = cleanLeftovers({ userDataDir });
    if (removed.length) diagnostics.add('note', [`removed ${removed.length} leftover temp file(s) or folder(s)`]);
  }, 20000).unref();

  // ---- find in page ----
  /** A find bar for a window: { view, open }, made current with useFind. Its page process (about 25 MB)
   *  starts the first time Ctrl+F is used; onCreate(view) is called then. */
  function createFindView(parent, onCreate) {
    return { view: null, open: false, parent, onCreate };
  }
  function ensureFindView(f) {
    if (f.view) return;
    const view = new WebContentsView({ webPreferences: { preload: UI_PRELOAD, contextIsolation: true, sandbox: true, transparent: true } });
    view.setBackgroundColor('#00000000');
    view.webContents.loadURL(require('./app-scheme').uiUrl('find.html'));
    view.setVisible(false);
    f.parent.addChildView(view);
    view.webContents.on('did-finish-load', () => view.webContents.setZoomFactor(scale()));
    f.view = view;
    if (f.onCreate) f.onCreate(view);
  }
  function sendFind(name, data) { if (find.view && !find.view.webContents.isDestroyed()) find.view.webContents.send('novadm:event', name, data); }
  function findBounds(content) {
    const s = scale();
    const w = Math.min(Math.round(FIND_W * s), content.width);
    return { x: content.x + content.width - w - Math.round(12 * s), y: content.y + Math.round(6 * s), width: w, height: Math.round(FIND_H * s) };
  }
  function openFind(text) {
    const fresh = !find.view;
    ensureFindView(find);
    find.open = true;
    find.view.setVisible(true);
    relayout();
    restack();
    find.view.webContents.focus();
    const send = () => sendFind('find-open', { text: text || '' });
    if (fresh) find.view.webContents.once('did-finish-load', send); else send();
  }
  function closeFind() {
    if (!find.open) return;
    find.open = false;
    if (find.view) find.view.setVisible(false);
    browser.stopFind();
    const t = browser.activeTab();
    if (t && t.wc) t.wc.focus();
  }
  browser.on('found', (tab, r) => { if (tab.id === browser.activeId && r) sendFind('find-result', { active: r.activeMatchOrdinal || 0, matches: r.matches || 0 }); });
  browser.on('tab-selected', () => closeFind());

  // ---- bookmarks ----
  function bookmarkState() {
    return {
      nodes: bookmarks.nodes.map(({ id, type, url, title, parent, icon }) => ({ id, type, url: url || '', title, parent, icon: icon || '' })),
      showBar: barVisible(),
    };
  }
  function pushBookmarks() {
    sendUI('bookmarks', bookmarkState());
    for (const t of browser.internalTabs('bookmarks')) t.wc.send('novadm:internal-event', 'bookmarks', bookmarkState());
    browser.emitActive();
  }
  let lastBar = barVisible();
  bookmarks.on('changed', () => {
    pushBookmarks();
    if (barVisible() !== lastBar) { lastBar = barVisible(); relayout(); }
  });
  history.on('changed', () => {
    clearTimeout(history._push);
    history._push = setTimeout(() => { for (const t of browser.internalTabs('history')) t.wc.send('novadm:internal-event', 'history', {}); }, 800);
  });

  // A page's icon, fetched through the browsing session. A private tab's icon is asked for in the private session,
  // never with the normal session's cookies; a page on the internet cannot point its icon at this PC or the home
  // network. Resolves to { type, body }.
  async function fetchIcon(pageUrl, favicon, incognito) {
    const session = incognito ? browser.incognitoSession : browser.normalSession;
    const guard = guardFor(pageUrl, { lookup: sessionLookup(session) });
    await guard(favicon);
    // Up to 512 KB: some sites' icon is a large PNG.
    const r = await net.fetchBuffer(favicon, { session, maxBytes: 512 * 1024, timeoutMs: 8000, guard, opener: openerFor(session, pageUrl) });
    return { type: iconType(r.body) || '', body: r.body }; // by its bytes, as a browser shows it: not by the type the server names
  }
  // The site's icon, kept with the bookmark (fetched once).
  async function addIcon(b, favicon, incognito) {
    if (!b || !/^https?:\/\//i.test(favicon || '')) return;
    try {
      const { type, body } = await fetchIcon(b.url, favicon, incognito);
      if (!/^image\/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|gif|jpeg|webp|avif)$/.test(type) || !body.length || body.length > 64 * 1024) return; // kept in the bookmarks file: 64 KB
      b.icon = `data:${type};base64,${body.toString('base64')}`;
      bookmarks.changed();
    } catch {}
  }
  // The History panel's icon for the site (normal tabs only; SiteIcons checks).
  browser.on('favicon', (tab) => { loadIcon(tab).then(() => siteIcons.learn(tab, async () => tab.icon)).catch(() => {}); });

  // The tab strip's icon: loaded through the tab's own session, kept in memory and shown from there (novadm-thumb://icon/).
  // NovaDM's own windows never ask a site for it: they keep a cache on disk that private and normal tabs would share.
  let iconSeq = 0;
  async function loadIcon(tab) {
    const src = tab.favicon;
    if (tab.icon && tab.icon.src === src) return;
    let icon = null;
    try {
      const inline = /^data:(image\/[a-z.+-]+)(;base64)?,(.*)$/is.exec(src);
      const known = tab.incognito || inline ? null : /^data:([^;]+);base64,(.*)$/s.exec(siteIcons.known(tab.url, src));
      if (inline) icon = src.length > 90000 ? null : { type: inline[1], body: inline[2] ? Buffer.from(inline[3], 'base64') : Buffer.from(decodeURIComponent(inline[3])) };
      else if (known) icon = { type: known[1], body: Buffer.from(known[2], 'base64') };
      else if (/^https?:/i.test(src)) icon = await fetchIcon(tab.url, src, tab.incognito);
      if (icon && (!/^image\//.test(icon.type) || !icon.body.length)) { diagnostics.add('note', ['tab icon: not a picture']); icon = null; }
    } catch (err) { diagnostics.add('note', [`tab icon not loaded: ${String(err && err.message || err).replace(/[\w-]+(\.[\w-]+)+(:\d+)?/g, '…').slice(0, 80)}`]); icon = null; } // the reason, never the address
    if (tab.favicon !== src) return; // the page changed it meanwhile
    tab.icon = icon && { ...icon, src, n: ++iconSeq };
    browser.refreshTabState(tab);
  }

  // The star / Ctrl+D: bookmark the page in the folder used last (a page already bookmarked is left as it is),
  // and open the popup under the star: name, folder, Done, Remove.
  function toggleActiveBookmark() {
    const t = browser.activeTab();
    if (!t || !/^https?:/i.test(t.url || '')) return { ok: false };
    let b = bookmarks.find(t.url);
    const fresh = !b;
    if (!b) { b = bookmarks.add({ url: t.url, title: t.title }); addIcon(b, t.favicon, t.incognito); }
    openBookmarkPopup(b, fresh);
    return { ok: true, bookmarked: true };
  }
  async function openBookmarkPopup(b, fresh) {
    const anchor = starRect ? await starRect().catch(() => null) : null;
    setPanel(true);
    sendUI('bookmark-popup', {
      id: b.id, title: b.title, url: b.url, parent: b.parent, fresh, anchor,
      recent: bookmarks.recentFolders().map((f) => ({ id: f.id, title: f.title })),
    });
  }
  const parentOf = (v) => (/^\d+$/.test(String(v)) ? Number(v) : String(v));

  function openBookmark(b, how) {
    if (!b) return;
    if (how === 'tab') browser.createTab({ url: b.url, background: true, openerPartition: browser.activeId });
    else if (how === 'private') browser.createTab({ url: b.url, incognito: true });
    else browser.navigate(browser.activeId, b.url);
  }

  function popup(template, x, y) {
    const win = getWindow();
    if (!win) return;
    const s = scale();
    Menu.buildFromTemplate(template).popup({ window: win, x: Math.round((x || 0) * s), y: Math.round((y || 0) * s) });
  }
  // Tab-group menus: a colour square per group, and a name for groups without one.
  const swatches = new Map();
  function swatch(color) {
    if (!swatches.has(color)) {
      const hex = COLOR_HEX[color] || '#888888';
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const px = Buffer.alloc(12 * 12 * 4);
      for (let i = 0; i < px.length; i += 4) { px[i] = b; px[i + 1] = g; px[i + 2] = r; px[i + 3] = 255; } // BGRA
      swatches.set(color, nativeImage.createFromBitmap(px, { width: 12, height: 12 }));
    }
    return swatches.get(color);
  }
  const groupName = (g) => menuText(g.title || `${g.color[0].toUpperCase()}${g.color.slice(1)} group`); // used in menus only
  // A new window where a tab was dropped (screen point from the strip), as big as the window it came from.
  function boundsAt(a) {
    const from = browser.windowBounds ? browser.windowBounds(browser.cur) : null;
    const s = scale();
    const x = Number(a.x);
    const y = Number(a.y);
    if (!from || !Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return from ? { ...from, x: from.x + 40, y: from.y + 40 } : null;
    return { x: Math.round(x * s) - 120, y: Math.round(y * s) - 16, width: from.width, height: from.height };
  }
  // "Move tab to window ▸": each other normal window, named after its open tab.
  function otherWindows(kind) {
    return browser.normalWindows().filter((k) => k !== kind).map((k) => {
      const g = browser.groups[k];
      const t = browser.tabs.get(g.activeId);
      return { key: k, label: menuText(`${(t && t.title) || 'Window'} (${g.order.length} tab${g.order.length === 1 ? '' : 's'})`.slice(0, 70)) };
    });
  }
  // A folder's contents as a menu: bookmarks open here, folders open as submenus.
  function bookmarkItems(nodes) {
    return nodes.map((n) => (n.type === 'folder'
      ? { label: menuText((n.title || 'Folder').slice(0, 60)), submenu: bookmarkItems(bookmarks.children(n.id)).concat(bookmarks.children(n.id).length ? [] : [{ label: '(empty)', enabled: false }]) }
      : { label: menuText((n.title || n.url).slice(0, 60)), click: () => openBookmark(n, 'here') }));
  }
  const openAll = (parent) => { for (const b of bookmarks.urlsIn(parent)) openBookmark(b, 'tab'); };

  // ---- reader view ----
  async function openReader(tabId) {
    const tab = browser.tabs.get(tabId || browser.activeId);
    if (!tab || !tab.wc || !/^https?:/i.test(tab.url || '')) return { ok: false, error: 'Open an article first' };
    const src = fs.readFileSync(require.resolve('@mozilla/readability/Readability.js'), 'utf8');
    const code = `${src}\n;(function(){try{var a=new Readability(document.cloneNode(true),{charThreshold:300}).parse();` +
      'return a?{title:a.title||"",byline:a.byline||"",siteName:a.siteName||"",content:a.content||"",lang:a.lang||"",dir:a.dir||""}:null;}catch(e){return null;}})()';
    let article = null;
    // A page busy with a dialog or a long script never answers: give up after 10 s.
    try {
      article = await Promise.race([
        tab.wc.executeJavaScriptInIsolatedWorld(1999, [{ code }]),
        new Promise((r) => setTimeout(() => r(null), 10000)),
      ]);
    } catch {}
    if (!article || !article.content) return { ok: false, error: 'No article found on this page' };
    const id = String(++readerSeq);
    readerPages.set(id, { article, url: tab.url });
    if (readerPages.size > 20) readerPages.delete(readerPages.keys().next().value);
    browser.loadInTab(tab, `novadm://reader?id=${id}`);
    return { ok: true };
  }

  // ---- size of NovaDM's screens ----
  function applyScale(views) {
    const s = scale();
    for (const v of views) if (v && !v.webContents.isDestroyed()) v.webContents.setZoomFactor(s);
    for (const t of browser.tabs.values()) if (t.wc && !t.wc.isDestroyed() && /^novadm:/.test(t.url || '')) t.wc.setZoomFactor(s);
    relayout();
  }
  browser.on('page-loaded', (tab) => { if (/^novadm:/.test(tab.url || '') && tab.wc) tab.wc.setZoomFactor(scale()); });

  // ---- clear browsing data ----
  const RANGES = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, all: Infinity };
  async function clearData({ range = 'all', history: h = true, cookies = false, cache = false } = {}) {
    if (h) { if (range === 'all') browser.hsts.n.clear(); history.clear(RANGES[range] || Infinity); browser.forgetClosed(RANGES[range] || Infinity); siteIcons.keepOnly(history.visits.map((v) => v.url)); if (range === 'all') tabSession.clear(); }
    if (cookies) {
      await browser.normalSession.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage', 'filesystem', 'shadercache'] });
    }
    if (cache) await browser.normalSession.clearCache();
    return { ok: true };
  }

  // 1.8.0 (SEC-109): the sites marked "Forget this site when NovaDM closes" lose their cookies (sub-domains too) and
  // site data, when NovaDM closes and again at the next start (after a crash or a kill). Only site names are kept.
  const FORGET_DATA = ['backgroundFetch', 'cache', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers', 'webSQL'];
  async function forgetSites(list = settings.get('forgetSites')) {
    const sites = (Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x);
    if (!sites.length) return;
    const set = new Set(sites);
    const ses = browser.normalSession;
    const host = (c) => String(c.domain || '').replace(/^\./, '');
    const cookies = (await ses.cookies.get({}).catch(() => [])).filter((c) => set.has(siteOf('https://' + host(c))));
    await Promise.all(cookies.map((c) => ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${host(c)}${c.path || '/'}`, c.name).catch(() => {})));
    // Storage is kept per origin: the bare and www names, every host of its cookies, and every origin in the history.
    // shortcut: a sub-domain with no cookie and no history entry (an iframe only) keeps its storage; upgrade with a
    // list of the origins Electron stores, if it ever offers one.
    const origins = new Set();
    for (const c of cookies) for (const p of ['https://', 'http://']) origins.add(p + host(c));
    for (const s of sites) for (const p of ['https://', 'http://']) { origins.add(p + s); origins.add(p + 'www.' + s); }
    for (const v of history.visits) { try { if (set.has(siteOf(v.url))) origins.add(new URL(v.url).origin); } catch {} }
    await ses.clearData({ dataTypes: FORGET_DATA, origins: [...origins] }).catch(() => {});
    await ses.cookies.flushStore().catch(() => {});
  }

  /** Settings → "When NovaDM closes, clear…". */
  async function onQuit() {
    await forgetSites().catch(() => {}); // first: it reads the history for the sites' origins
    await clearOnExit();
    await Promise.race([keepSignIns().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]); // a locked Linux keyring must not hold the close
    await browser.normalSession.cookies.flushStore().catch(() => {}); // a sign-in made just before closing
    flushAll();
    if (settings.get('restoreTabs') === false) tabSession.clear();
    tabSession.flush();
    exitMarker.endSession(settings);
  }

  /** At start, before the tabs open: forgotten sites, and the clear-on-exit steps a Windows shutdown skipped (AU-11). */
  async function onStart() {
    const missed = exitMarker.startSession(settings);
    if (keepsSignIns()) await sessionCookies.restore(browser.normalSession, SIGNIN_FILE, crypt).catch(() => {});
    else fs.rmSync(SIGNIN_FILE, { force: true });
    await forgetSites().catch(() => {});
    if (missed) await clearOnExit();
  }

  // Session sign-ins are kept with the tabs (as Chrome's "Continue where you left off"), never when cookies are cleared.
  const SIGNIN_FILE = path.join(userDataDir, 'session-signins.bin');
  const crypt = {
    // Linux without a keyring falls back to a fixed key ('basic_text'): that is no protection, so nothing is kept.
    available: async () => (await safeStorage.isAsyncEncryptionAvailable()) && !(safeStorage.getSelectedStorageBackend && safeStorage.getSelectedStorageBackend() === 'basic_text'),
    encrypt: (s) => safeStorage.encryptStringAsync(s),
    decrypt: async (b) => (await safeStorage.decryptStringAsync(b)).result,
  };
  const keepsSignIns = () => settings.get('restoreTabs') !== false && !settings.get('clearCookiesOnExit');
  async function keepSignIns() {
    if (keepsSignIns()) await sessionCookies.save(browser.normalSession, SIGNIN_FILE, crypt);
    else fs.rmSync(SIGNIN_FILE, { force: true });
  }

  async function clearOnExit() {
    const jobs = [];
    if (settings.get('clearHistoryOnExit')) { history.clear(); siteIcons.keepOnly([]); if (browser.hsts) browser.hsts.n.clear(); }
    if (settings.get('clearCookiesOnExit') || settings.get('clearCacheOnExit')) {
      jobs.push(clearData({ history: false, cookies: !!settings.get('clearCookiesOnExit'), cache: !!settings.get('clearCacheOnExit') }).catch(() => {}));
    }
    await Promise.all(jobs);
  }

  /** Everything browsing keeps, written now (quit, and Windows shutdown, where there is no time for more). */
  function flushAll() {
    history.flush();
    siteIcons.flush();
    if (browser.hsts) browser.hsts.n.store.flush();
    bookmarks.flush();
    tabSession.flush();
  }

  // ---- IPC (toolbar, find bar, History and Bookmarks pages, reader page) ----
  const handlers = {
    'find.open': () => openFind(),
    'find.query': (a) => browser.find(a.text, { forward: a.forward !== false, followUp: !!a.findNext }),
    'find.close': () => closeFind(),

    'omni.suggest': (a) => {
      const q = String(a.q || '').trim();
      if (!q || /^[a-z]+:\/\//i.test(q) && q.length > 200) return { items: [] };
      const lower = q.toLowerCase();
      const marks = bookmarks.items.filter((b) => (b.title + ' ' + b.url).toLowerCase().includes(lower)).slice(0, 3).map((b) => ({ url: b.url, title: b.title, kind: 'bookmark' }));
      const seen = new Set(marks.map((m) => m.url));
      // A private window gets bookmarks only, never what was visited in normal windows.
      const hist = browser.cur === 'private' ? [] : history.suggest(q, 8).filter((h) => !seen.has(h.url)).map((h) => ({ ...h, kind: 'history' }));
      const items = [...marks, ...hist].slice(0, 7);
      if (items.length) { setPanel(true); sendUI('omni-suggest', { items, left: a.left, width: a.width }); }
      else sendUI('omni-hide', {});
      return { items };
    },
    'omni.highlight': (a) => sendUI('omni-highlight', { index: a.index }),
    'omni.hide': () => sendUI('omni-hide', {}),
    'omni.done': () => sendUI('omni-done', {}),

    'bookmarks.state': () => bookmarkState(),
    'bookmarks.toggleActive': () => toggleActiveBookmark(),
    'bookmarks.update': (a) => ({ ok: !!bookmarks.update(Number(a.id), a) }),
    'bookmarks.useFolder': (a) => { bookmarks.useFolder(parentOf(a.id)); return { ok: true }; },
    // Several at once, from the check boxes on the Bookmarks page.
    'bookmarks.bulk': (a) => {
      const ids = (Array.isArray(a.ids) ? a.ids : []).map(Number).filter(Number.isFinite);
      if (a.action === 'delete') { bookmarks.removeMany(ids); return { ok: true, count: ids.length }; }
      if (a.action === 'move') {
        const parent = parentOf(a.parent);
        if (!bookmarks.isContainer(parent)) return { ok: false };
        return { ok: true, count: bookmarks.moveMany(ids, parent) }; // not "the folder last used": only the star popup sets that
      }
      if (a.action === 'open' || a.action === 'private') {
        const list = bookmarks.urlsOf(ids).slice(0, 100);
        for (const b of list) openBookmark(b, a.action === 'open' ? 'tab' : 'private');
        return { ok: true, count: list.length };
      }
      return { ok: false };
    },
    'bookmarks.move': (a) => ({ ok: bookmarks.move(Number(a.id), parentOf(a.parent), Number(a.index)) }),
    'bookmarks.newFolder': (a) => ({ ok: true, id: bookmarks.addFolder(String(a.title || ''), /^\d+$/.test(String(a.parent)) ? Number(a.parent) : String(a.parent || 'bar')).id }),
    'bookmarks.remove': (a) => { bookmarks.remove(Number(a.id)); return { ok: true }; },
    'bookmarks.open': (a) => openBookmark(bookmarks.items.find((b) => b.id === Number(a.id)), a.how),
    'bookmarks.contextMenu': (a) => {
      const b = bookmarks.node(Number(a.id));
      if (!b) return;
      if (b.type === 'folder') {
        popup([
          { label: 'Open all in new tabs', click: () => openAll(b.id) },
          { type: 'separator' },
          { label: 'Rename…', click: () => browser.openInternal('bookmarks') },
          { label: 'Delete folder', click: () => bookmarks.remove(b.id) },
        ], a.x, a.y);
        return;
      }
      popup([
        { label: 'Open in new tab', click: () => openBookmark(b, 'tab') },
        { label: 'Open in private window', click: () => openBookmark(b, 'private') },
        { type: 'separator' },
        { label: 'Edit…', click: () => browser.openInternal('bookmarks') },
        { label: 'Delete', click: () => bookmarks.remove(b.id) },
      ], a.x, a.y);
    },
    // ---- the tab strip: right-click menus, groups, drag and drop ----
    'tabs.contextMenu': (a) => {
      const t = browser.tabs.get(Number(a.id));
      if (!t) return;
      const kind = browser.kindOf(t);
      const others = [...browser.groups[kind].tabGroups.values()].filter((g) => g.id !== t.groupId);
      const strip = browser.groups[kind].order.filter((x) => !browser.tabs.get(x).pinned || x === t.id); const right = strip.length - 1 - strip.indexOf(t.id); // pinned tabs are never closed by these
      const newGroup = () => browser.emit('group-edit', browser.addToGroup(t.id), kind); // then name it
      popup([
        { label: 'New tab to the right', click: () => browser.createTab({ incognito: t.incognito, openerPartition: t.id }) },
        { type: 'separator' },
        others.length
          ? { label: 'Add tab to group', submenu: [{ label: 'New group', click: newGroup }, { type: 'separator' }, ...others.map((g) => ({ label: groupName(g), icon: swatch(g.color), click: () => browser.addToGroup(t.id, g.id) }))] }
          : { label: 'Add tab to new group', accelerator: 'CmdOrCtrl+Shift+K', registerAccelerator: false, click: newGroup },
        ...(t.groupId != null ? [{ label: 'Remove from group', accelerator: 'CmdOrCtrl+Shift+U', registerAccelerator: false, click: () => browser.removeFromGroup(t.id) }] : []),
        { type: 'separator' },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', registerAccelerator: false, click: () => browser.reload(t.id) },
        { label: 'Duplicate', click: () => browser.duplicateTab(t.id) },
        { label: t.pinned ? 'Unpin' : 'Pin', click: () => browser.setPinned(t.id, !t.pinned) },
        { label: t.muted ? 'Unmute tab' : 'Mute tab', enabled: !!t.wc, click: () => browser.toggleMute(t.id) },
        ...(t.incognito ? [] : [
          { label: 'Move tab to new window', enabled: browser.groups[kind].order.length > 1, click: () => browser.moveTabToNewWindow(t.id, boundsAt({})) },
          ...(otherWindows(kind).length ? [{ label: 'Move tab to another window', submenu: otherWindows(kind).map((w) => ({ label: w.label, click: () => browser.moveTabToWindow(t.id, w.key) })) }] : []),
        ]),
        { type: 'separator' },
        { label: 'Close', accelerator: 'CmdOrCtrl+W', registerAccelerator: false, click: () => browser.closeTab(t.id) },
        { label: 'Reopen closed tab', accelerator: 'CmdOrCtrl+Shift+T', registerAccelerator: false, enabled: !t.incognito && browser.closed.length > 0, click: () => browser.reopenClosed(t.incognito) },
        { type: 'separator' },
        { label: strip.length === 2 ? 'Close 1 other tab' : `Close ${strip.length - 1 || ''} other tabs`.replace('  ', ' '), enabled: strip.length > 1, click: () => browser.closeOthers(t.id) },
        { label: right === 1 ? 'Close 1 tab to the right' : `Close ${right || ''} tabs to the right`.replace('  ', ' '), enabled: right > 0, click: () => browser.closeOthers(t.id, { toRight: true }) },
      ], a.x, a.y);
    },
    'tabs.groupMenu': (a) => {
      const kind = browser.groupKind(String(a.id));
      const g = browser.groups[kind].tabGroups.get(String(a.id));
      if (!g) return;
      const members = browser.groups[kind].order.filter((x) => browser.tabs.get(x).groupId === g.id); const last = members[members.length - 1]; const inIt = members.length;
      popup([
        { label: 'Rename…', click: () => browser.emit('group-edit', g.id, kind) },
        { label: 'Colour', submenu: COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: swatch(c), type: 'radio', checked: g.color === c, click: () => browser.updateGroup(g.id, { color: c }) })) },
        { label: g.collapsed ? 'Expand' : 'Collapse', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => browser.updateGroup(g.id, { collapsed: !g.collapsed }) },
        { type: 'separator' },
        { label: 'New tab in group', click: () => browser.createTab({ incognito: kind === 'private', openerPartition: last }) },
        ...(kind === 'private' ? [] : [{ label: 'Move group to new window', click: () => browser.moveGroupToNewWindow(g.id, boundsAt({})) }]),
        { label: 'Ungroup, keep tabs', click: () => browser.ungroup(g.id) },
        { type: 'separator' },
        { label: inIt === 1 ? 'Close group and its tab' : `Close group and its ${inIt} tabs`, click: () => browser.closeGroup(g.id) },
      ], a.x, a.y);
    },
    'tabs.groupUpdate': (a) => browser.updateGroup(String(a.id), { ...(a.title != null ? { title: String(a.title) } : {}), ...(a.collapsed != null ? { collapsed: !!a.collapsed } : {}) }),
    'tabs.move': (a) => browser.moveTab(Number(a.id), Number(a.index), a.groupId != null ? String(a.groupId) : null),
    'tabs.addToGroup': (a) => browser.addToGroup(Number(a.id), String(a.groupId)),
    // ---- several windows (1.6): new window, drag a tab or group out of the strip or into another window ----
    'window.new': () => browser.newWindow && browser.newWindow(),
    'tabs.detach': (a) => browser.moveTabToNewWindow(Number(a.id), boundsAt(a)),
    'tabs.detachGroup': (a) => browser.moveGroupToNewWindow(String(a.id), boundsAt(a)),
    // Dropped on this window's strip (the call comes from it, so browser.cur is this window).
    'tabs.moveHere': (a) => browser.moveTabToWindow(Number(a.id), browser.cur, Number(a.index), a.groupId != null ? String(a.groupId) : null),
    'tabs.moveGroupHere': (a) => browser.moveGroupToWindow(String(a.id), browser.cur, Number(a.index)),
    'tabs.moveGroup': (a) => browser.moveGroup(String(a.id), Number(a.index)),
    'bookmarks.listMenu': (a) => {
      // A folder (or 'other'), or the bookmarks that did not fit on the bar (the » menu).
      const parent = /^\d+$/.test(String(a.parent)) ? Number(a.parent) : a.parent;
      const list = a.ids ? a.ids.map((id) => bookmarks.node(Number(id))).filter(Boolean) : bookmarks.isContainer(parent) ? bookmarks.children(parent) : [];
      if (list.length) popup(bookmarkItems(list), a.x, a.y);
    },
    'bookmarks.addAllTabs': () => {
      const folder = 'Tabs ' + new Date().toLocaleDateString('sv'); // 2026-12-31, in this PC's time zone
      const f = bookmarks.children('bar').find((n) => n.type === 'folder' && n.title === folder) || bookmarks.addFolder(folder, 'bar');
      for (const id of browser.order) { const t = browser.tabs.get(id); if (t && !t.incognito && /^https?:/i.test(t.url || '') && !bookmarks.children(f.id).some((n) => n.url === t.url)) bookmarks.add({ url: t.url, title: t.title, parent: f.id }); }
      if (!bookmarks.children(f.id).length) bookmarks.remove(f.id);
      return { ok: true, folder };
    },
    'bookmarks.setBar': (a) => { settings.set({ showBookmarksBar: !!a.show }); relayout(); pushBookmarks(); return { ok: true }; },
    // The browsers found on this PC (name and profile only; the page asks by position, never by path).
    'bookmarks.browsers': () => ({ list: bookmarkImport.detectBrowsers().map((b) => ({ browser: b.browser, profile: b.profile })) }),
    'bookmarks.importFrom': (a) => {
      const entry = bookmarkImport.detectBrowsers()[Number(a.index)];
      if (!entry) return { ok: false, error: 'That browser is not there any more.' };
      try { return { ok: true, ...bookmarks.importTree(bookmarkImport.readBrowser(entry)) }; } catch (e) {
        return { ok: false, error: entry.kind === 'firefox' ? "Could not read Firefox's bookmarks. In Firefox, export them (Bookmarks → Manage bookmarks → Import and Backup → Export to HTML) and use \"From a file\"." : e.message };
      }
    },
    'bookmarks.import': async () => {
      const r = await dialog.showOpenDialog(getWindow(), { title: 'Import bookmarks', properties: ['openFile'], filters: [{ name: 'Bookmarks (HTML or Chrome file)', extensions: ['html', 'htm', '*'] }] });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      try { return { ok: true, ...bookmarks.importTree(bookmarkImport.fromFileText(fs.readFileSync(r.filePaths[0], 'utf8'))) }; } catch (e) { return { ok: false, error: e.message }; }
    },
    'bookmarks.export': async () => {
      const r = await dialog.showSaveDialog(getWindow(), { title: 'Export bookmarks', defaultPath: 'NovaDM bookmarks.html', filters: [{ name: 'Bookmarks (HTML)', extensions: ['html'] }] });
      if (r.canceled || !r.filePath) return { ok: false };
      fs.writeFileSync(r.filePath, bookmarks.exportHtml());
      return { ok: true };
    },

    // A private window keeps no history and must not see or change the normal one (SEC-110).
    'history.search': (a) => (browser.cur === 'private' ? { private: true, items: [] } : { items: history.search({ q: a.q || '', limit: Math.min(Number(a.limit) || 150, 500), before: Number(a.before) || Infinity }).map((v) => ({ ...v, icon: siteIcons.get(v.url) })) }),
    'history.icon': (a) => (browser.cur === 'private' ? '' : siteIcons.get(String(a.url || ''))),
    'history.remove': (a) => { if (browser.cur === 'private') return { ok: false }; history.remove((a.ids || []).map(Number)); siteIcons.keepOnly(history.visits.map((v) => v.url)); return { ok: true }; },
    'history.clear': (a) => (browser.cur === 'private' ? { ok: false } : clearData(a)),
    // The History panel (Ctrl+Shift+H): nothing from a private window, neither visits nor closed tabs.
    'history.panel': (a) => {
      if (browser.cur === 'private') return { private: true, items: [], closed: [] };
      const items = collapseVisits(history.search({ q: a.q || '', limit: 200 })).map((v) => ({ id: v.id, ids: v.ids, n: v.n, t: v.t, url: v.url, title: v.title, icon: siteIcons.get(v.url) }));
      return { private: false, items, closed: browser.closedList(false).map((c) => ({ ...c, icon: siteIcons.get(c.url) })) };
    },
    'history.reopenClosed': (a) => { if (browser.cur !== 'private') browser.reopenClosed(false, Number(a.id)); return { ok: true }; },
    'history.open': (a) => { if (browser.cur !== 'private' && /^https?:/i.test(a.url || '')) { if (a.newTab) browser.createTab({ url: a.url, background: true }); else browser.navigate(browser.activeId, a.url); } },

    'reader.open': () => openReader(),
    'reader.get': (a) => { const p = readerPages.get(String(a.id)); return p ? { ok: true, ...p } : { ok: false }; },
    'reader.original': (a) => { const p = readerPages.get(String(a.id)); if (p) browser.navigate(browser.activeId, p.url); },

  };

  return {
    history, bookmarks, tabSession, siteIcons, shields, handlers,
    chromeHeight, panelTop, findBounds, createFindView, openFind, closeFind, applyScale, openStartTabs, onQuit, onStart, flushAll, clearData, forgetSites,
    toggleActiveBookmark, openReader, bookmarkState, memoryCheck,
    get findView() { return find.view; },
    get findOpen() { return find.open; },
    useFind(f) { find = f; },
    scale,
  };
}

module.exports = { setupBrowsing };
