'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BaseWindow, WebContentsView, shell, ipcMain, protocol, dialog, session: electronSession, nativeTheme, systemPreferences, screen, webContents } = require('electron');
const { Settings } = require('./settings');
const { AdBlocker } = require('./adblock');
const { PopupGuard } = require('./popup');
const { MediaRegistry } = require('./media/registry');
const { downloadSpec } = require('./media/download-spec');
const { DownloadManager } = require('./download/manager');
const { Transport } = require('./transport');
const { guardFor, sessionLookup, openerFor } = require('./netguard');
const { AddFlow, specFromUrl } = require('./add-flow');
const { ClipboardWatcher } = require('./clipboard-watch');
const { notify } = require('./notify');
const { fmtSize, dlFail } = require('../ui/format');
const country = require('./country');
const { applyProxy, proxyCredentials, encryptPassword, primeCredentials, decryptedPassword } = require('./proxy');
const { Scheduler } = require('./scheduler');
const { Background } = require('./background');
const { FFmpeg } = require('./ffmpeg');
const { Aria2 } = require('./torrent/aria2');
const { LocalApi, parseLaunchArgs } = require('./api');
const { YtDlp } = require('./ytdlp');
const { SiteExtensions } = require('./site-ext');
const { signInFor } = require('./rules');
const hooks = require('./hooks');
const { HttpDownload } = require('./download/http');
const util = require('./util');
const { Browser } = require('./browser');
const net = require('./net');
const { registerIpc, forgetPrivate, fromUi, INTERNAL } = require('./ipc');
const { applySecureDns, PROVIDERS } = require('./dns');
const { showContextMenu } = require('./contextmenu');
const { setupBrowsing } = require('./browsing');
const { shortcutFor, LIST: SHORTCUT_LIST } = require('./shortcuts');
const hardening = require('./hardening');
const breach = require('./breach');
const diagnostics = require('./diagnostics');
diagnostics.install(app); // keeps the last errors for "Report a problem"
const { isLocalHost } = require('./shields');
// Must load before the app is ready (registers the crx:// scheme for extension icons).
const { Extensions } = require('./extensions');
const appScheme = require('./app-scheme');
const privateSites = require('./private-sites');
appScheme.registerPrivileged(protocol); // before ready, like crx://

let dnsStatus = { mode: 'starting', servers: [] };

// Test runs use their own profile so they never touch the user's settings or downloads.
if (process.env.NOVADM_USERDATA) app.setPath('userData', process.env.NOVADM_USERDATA);
else migrateOldProfile();

// One NovaDM at a time (per profile): starting it again brings the running one forward.
// Third-party cookies (Settings → Privacy) use Chromium's own switch, which must be set before
// Chromium starts: read straight from the settings file. Blocked unless turned off.
try {
  const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  if (saved.blockThirdPartyCookies !== false) app.commandLine.appendSwitch('test-third-party-cookie-phaseout');
  // Security level Safer / Safest: no JIT compiler (like Tor Browser). Applies to every page.
  if (['safer', 'safest'].includes(saved.securityLevel)) app.commandLine.appendSwitch('js-flags', '--jitless');
} catch { app.commandLine.appendSwitch('test-third-party-cookie-phaseout'); }

const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) app.quit();
// A second start (command line, novadm:// link, magnet link, .torrent file) hands its arguments over.
app.on('second-instance', (_e, argv) => {
  // A second start in the first moments, before the window exists: handled right after NovaDM's own start (this
  // whenReady callback runs after the one below, which creates the window).
  if (!addFlow) return void app.whenReady().then(() => { showWindow(); handleLaunch(argv); });
  showWindow();
  handleLaunch(argv);
});
// Started by Windows at sign-in: stay in the tray.
const startHidden = process.argv.includes('--hidden');

// The app was called "Swoop" before 0.2.0: move that profile (settings, downloads list,
// extensions, cookies) to NovaDM's folder once, if NovaDM has none yet.
function migrateOldProfile() {
  try {
    const oldDir = path.join(app.getPath('appData'), 'Swoop');
    const newDir = app.getPath('userData');
    if (oldDir.toLowerCase() === newDir.toLowerCase() || !fs.existsSync(oldDir) || fs.existsSync(newDir)) return;
    try { fs.renameSync(oldDir, newDir); } catch { fs.cpSync(oldDir, newDir, { recursive: true }); }
  } catch (e) {
    console.error('profile migration failed', e);
  }
}

const UI_DIR = path.join(__dirname, '..', 'ui');
const UI_PRELOAD = path.join(UI_DIR, 'preload-ui.js');
// The toolbar's preload with the extension-button module joined in, so the toolbar can run sandboxed
// (made by tools/build-ui-preload.js after npm install).
const TOOLBAR_PRELOAD = path.join(UI_DIR, 'preload-toolbar.gen.js');

let win, chromeView, overlayView;
let settings, adblock, popup, media, downloads, browser, addFlow, clipboardWatcher, transport, scheduler, background, ffmpeg, aria2, api, ytdlp, siteExt, browsing;
const extensions = new Extensions();
if (process.env.NOVADM_SELFTEST && !app.isPackaged) global.__novadmExtensions = extensions; // test access only
let panelOpen = false;
let uaHintsAsked = false; // the toolbar is asked once for Chromium's client hints (country.setUaHints)
const privateStats = { ads: 0, popups: 0 }; // the private window's new-tab counters, since it opened

// Windows, by id: 'normal' (the first normal window), 'n2', 'n3' … (more normal windows, 1.6) and, while
// one is open, 'private' (like Chrome's incognito window). win / chromeView / overlayView / panelOpen
// above always point at the current window: the one being used, or the one an event belongs to (inCtx).
const wins = {};
let curKind = 'normal';
let winSeq = 1;
const viewKind = new Map(); // webContents id of a window's toolbar / panel view -> 'normal' | 'private'
function useCtx(kind) {
  const c = wins[kind];
  if (!c) return;
  curKind = kind;
  ({ win, chromeView, overlayView, panelOpen } = c);
  if (browser) { browser.cur = kind; if (kind !== 'private') browser.lastNormal = kind; }
  if (browsing && c.find) browsing.useFind(c.find);
}
function inCtx(kind, fn) {
  if (!wins[kind] || kind === curKind) return fn();
  const prev = curKind;
  const was = browser && browser.cur; // set by Browser.inGroup when we are inside one of its methods
  useCtx(kind);
  // Back to the previous window, unless it is a private window whose last tab just closed.
  try { return fn(); } finally {
    const back = wins[prev] && (prev !== 'private' || browser.groups.private.order.length) ? prev : browser.normalWindow();
    useCtx(back);
    // A listener of an event raised inside Browser.closeTab (and the like) must not move that method to another
    // window half way: it was closing a tab of the window it started in.
    if (was && back === prev && browser.groups[was]) browser.cur = was;
  }
}
// The window an event's tab (or tab id, or { tabId }, or { incognito }) belongs to.
function kindOfArgs(args) {
  for (const a of args) {
    if (typeof a === 'string' && (wins[a] || a === 'normal' || a === 'private')) return a;
    if (typeof a === 'number' && browser.tabs.has(a)) return browser.kindOf(browser.tabs.get(a));
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      if (typeof a.win === 'string' && browser.groups[a.win]) return a.win; // a tab
      if (typeof a.id === 'number' && browser.tabs.has(a.id)) return browser.kindOf(browser.tabs.get(a.id)); // a tab as the UI sees it
      if (typeof a.incognito === 'boolean') return a.incognito ? 'private' : 'normal';
      if (a.tabId != null && browser.tabs.has(a.tabId)) return browser.kindOf(browser.tabs.get(a.tabId));
    }
  }
  return curKind;
}

function contentBounds() {
  const [w, h] = win.getContentSize();
  const top = pageFs[curKind] ? 0 : browsing.chromeHeight();
  return { x: 0, y: top, width: w, height: Math.max(0, h - top) };
}

// A page that asks for fullscreen (a video's fullscreen button) gets the whole window: the toolbar and
// panels are hidden until it leaves. Per window: kind -> { tabId, was: window already fullscreen }.
const pageFs = {};

function setPageFs(tab, on) {
  const s = pageFs[curKind];
  if (on) {
    if (!s) pageFs[curKind] = { tabId: tab.id, was: win.isFullScreen() };
    else s.tabId = tab.id;
    win.setFullScreen(true);
  } else {
    if (!s || s.tabId !== tab.id) return;
    delete pageFs[curKind];
    if (!s.was) win.setFullScreen(false);
  }
  chromeView.setVisible(!on);
  // Afterwards the panel view shows only with something in it: an empty one covers the page and takes every click.
  if (on) { overlayView.setVisible(false); layout(); } else setPanel(panelOpen);
}

// F11 or Ctrl+L while a page is fullscreen: end the page's fullscreen first (the toolbar is hidden). True if one was.
function leavePageFs() {
  const s = pageFs[curKind];
  const t = s && browser.tabs.get(s.tabId);
  if (t) endPageFs(t);
  return !!s;
}

// The tab left fullscreen's tab (switched away or closed): end the page's fullscreen too.
function endPageFs(tab, closed) {
  const s = pageFs[curKind];
  if (!s || s.tabId !== tab.id) return;
  if (!closed && tab.wc && !tab.wc.isDestroyed()) tab.wc.executeJavaScript('document.fullscreenElement && document.exitFullscreen()', true).catch(() => {});
  setPageFs(tab, false);
}

// The panel view covers the page from where its panel starts. With no panel open it's only as big as the notices
// in the corner, so the page around them stays usable.
const PLACES = { tabsearch: 'tabs', shortcuts: 'page', 'download-ask': 'page', 'links-ask': 'page', 'torrent-files': 'page' };
const NOTICE_W = 392;
function overlayBounds(cb) {
  const c = wins[curKind];
  if (!panelOpen && c.noticeH) {
    const w = Math.min(cb.width, Math.round(NOTICE_W * browsing.scale())); const h = Math.min(cb.height, Math.round(c.noticeH * browsing.scale()));
    return { x: cb.x + cb.width - w, y: cb.y + cb.height - h, width: w, height: h };
  }
  const y = browsing.panelTop(c.place || 'bar');
  return { x: 0, y, width: cb.width, height: Math.max(0, cb.y + cb.height - y) };
}

function layout() {
  if (!win || win.isDestroyed() || !chromeView) return;
  const [w] = win.getContentSize();
  chromeView.setBounds({ x: 0, y: 0, width: w, height: pageFs[curKind] ? 0 : browsing.chromeHeight() });
  const cb = contentBounds();
  overlayView.setBounds(overlayBounds(cb));
  browser.setBounds(cb);
  if (browsing.findView) browsing.findView.setBounds(browsing.findBounds(cb));
}

// Shortcuts are caught by the view that has the keyboard: the toolbar, the open panel, the find bar or the
// page. Hiding or closing the page that had it (a tab switch, Ctrl+W, a new tab) leaves no view with it, or a
// hidden one, and the keys then went nowhere until a click. So the keyboard goes back to the open panel,
// find bar or current page right after such changes, on the window's focus, and on a short timer.
function ensureKeyboard() {
  if (!win || win.isDestroyed() || !win.isFocused() || !chromeView || chromeView.webContents.isDestroyed()) return;
  const live = (wc) => (wc && !wc.isDestroyed() ? wc : null);
  const tab = browser.activeTab();
  const page = live(tab && tab.wc);
  const find = browsing.findOpen ? live(browsing.findView && browsing.findView.webContents) : null;
  const panel = panelOpen ? live(overlayView.webContents) : null;
  if (page && page.isDevToolsFocused()) return;
  if ([chromeView.webContents, panel, find, page].some((wc) => wc && wc.isFocused())) return;
  (panel || find || page || chromeView.webContents).focus();
}
const keyboardSoon = () => { const kind = curKind; setTimeout(() => inCtx(kind, ensureKeyboard), 30); };

function restack() {
  // Keep z-order: page tab (bottom) < find bar < chrome < overlay (top). Nothing to do once the
  // window is gone (tabs are still being closed while NovaDM quits).
  if (!win || win.isDestroyed()) return;
  const root = win.contentView;
  if (browsing && browsing.findView) { try { root.addChildView(browsing.findView); } catch {} }
  try { root.addChildView(chromeView); } catch {}
  try { root.addChildView(overlayView); } catch {} // on top: panels reach over the bookmarks bar
}

// Downloads, add-ons and bookmarks show in every window; everything else in the current one.
const TO_ALL = new Set(['dns-warning', 'downloads', 'addons', 'bookmarks']);
// Toolbar panels open under their button however they were opened: a click, a shortcut, the ☰ menu, "download the
// video". The button's place is read from the toolbar here, the one way every opening goes (1.8.5 had it on clicks only).
const PANEL_BUTTONS = { grabber: ['grab-btn'], history: ['history-btn'], media: ['media-btn'], downloads: ['dl-btn'], shields: ['shield-pill', 'route-pill'], menu: ['menu-btn'], zoom: ['zoom-pill'] };
// What the user opened gets the keyboard. Anything that comes by itself doesn't: it would swallow what's being typed.
const TAKES_KEYS = /^(open-panel|bookmark-popup|download-ask|links-ask)$/;
const OPENS = /^(open-panel|omni-suggest|bookmark-popup|[a-z-]+-ask|torrent-files|password-warning)$/;
function sendUI(name, data) {
  if (OPENS.test(name) && wins[curKind]) { wins[curKind].place = PLACES[name === 'open-panel' ? data.name : name] || 'bar'; layout(); }
  if (TAKES_KEYS.test(name) && !/^(clipboard|page)$/.test(data.origin) && !overlayView.webContents.isDestroyed()) overlayView.webContents.focus();
  if (name === 'open-panel' && data && PANEL_BUTTONS[data.name] && !data.anchor && chromeView && !chromeView.webContents.isDestroyed()) {
    // A fixed script: where every visible toolbar button is. The choice of button is made here.
    const places = `Object.fromEntries([...document.querySelectorAll('[id$="-btn"], [id$="-pill"]')].filter((b) => b.offsetParent).map((b) => [b.id, Math.round(window.innerWidth - b.getBoundingClientRect().right)]))`;
    chromeView.webContents.executeJavaScript(places).catch(() => ({})).then((at) => {
      const id = PANEL_BUTTONS[data.name].find((b) => b in at);
      sendNow(name, id ? { ...data, anchor: { fromRight: at[id] } } : data);
    });
    return;
  }
  sendNow(name, data);
}
function sendNow(name, data) {
  for (const c of TO_ALL.has(name) ? Object.values(wins) : [wins[curKind]]) {
    for (const v of c ? [c.chromeView, c.overlayView] : []) {
      if (v && !v.webContents.isDestroyed()) v.webContents.send('novadm:event', name, data);
    }
  }
}

function setPanel(open) {
  panelOpen = open;
  if (wins[curKind]) wins[curKind].panelOpen = open;
  overlayView.setVisible(open || !!(wins[curKind] && wins[curKind].noticeH));
  layout();
  if (open) restack();
}

// Notices: in NovaDM's corner while one of its windows is in front, otherwise the system's own. `state` picks the mark,
// `actions` are [label, what it does]. Good news leaves by itself; a failure stays until it's closed.
const notices = new Map(); // id -> actions
let noticeSeq = 0;
function notice(n) {
  const kind = Object.keys(wins).find((k) => wins[k].win.isFocused());
  if (!kind) return notify(n);
  const id = ++noticeSeq;
  notices.set(id, (n.actions || []).map(([, fn]) => fn));
  inCtx(kind, () => sendUI('notice', { id, state: n.state || 'done', title: n.title, body: String(n.body || '').slice(0, 250), actions: (n.actions || []).map(([label]) => label) }));
  return null;
}
function noticeSize(height) {
  wins[curKind].noticeH = Math.max(0, Math.min(2000, Math.round(Number(height) || 0)));
  setPanel(panelOpen);
  if (wins[curKind].noticeH) restack();
}

function showWindow() {
  if (app.isReady() && !browser.normalWindows().length && wins.private) createWindow('normal'); // only a private window was open
  const n = wins[browser.normalWindow()];
  const w = n && n.win;
  if (!app.isReady() || !w) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function createWindow(kind = 'normal', { restore = true, bounds = null } = {}) {
  const priv = kind === 'private';
  const icon = path.join(__dirname, '..', '..', 'assets', priv ? 'icon-private.ico' : 'icon.ico');
  if (!browser.groups[kind]) browser.groups[kind] = browser.newGroup();
  const place = onScreen(bounds) ? bounds : {};
  const w = new BaseWindow({
    width: 1280, height: 820, ...place, minWidth: 680, minHeight: 480, frame: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2B2B2B' : '#FBFBFB', title: priv ? 'NovaDM – Private' : 'NovaDM', show: priv || !startHidden, icon,
  });
  // Its own taskbar button with the private icon, so a private window is easy to tell apart.
  if (priv && w.setAppDetails) w.setAppDetails({ appId: 'app.novadm.browser.private', appIconPath: icon, appIconIndex: 0 });
  const query = priv ? { private: '1' } : {};

  // Sandboxed: the extension-buttons code is joined into this one preload by tools/build-ui-preload.js.
  const cv = new WebContentsView({ webPreferences: { preload: TOOLBAR_PRELOAD, contextIsolation: true, sandbox: true } });
  cv.setBackgroundColor('#00000000');
  cv.webContents.loadURL(appScheme.uiUrl('chrome.html', query));
  // shortcut: tabs emulated before the first toolbar loads get the client hints a moment later (re-sent below).
  if (!uaHintsAsked) {
    uaHintsAsked = true;
    cv.webContents.once('did-finish-load', () => cv.webContents.executeJavaScript("navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'model', 'platformVersion', 'fullVersionList', 'wow64'])")
      .then((h) => { country.setUaHints(h); const p = country.activeProfile(settings); if (p) for (const t of browser.tabs.values()) if (t.wc) country.emulate(t.wc, p); }).catch(() => {}));
  }
  diagnostics.watchConsole(cv.webContents, 'toolbar');

  const ov = new WebContentsView({ webPreferences: { preload: UI_PRELOAD, contextIsolation: true, sandbox: true, transparent: true } });
  ov.setBackgroundColor('#00000000');
  ov.webContents.loadURL(appScheme.uiUrl('panel.html', query));
  diagnostics.watchConsole(ov.webContents, 'panel');
  ov.setVisible(false);

  w.contentView.addChildView(cv);
  w.contentView.addChildView(ov);
  wins[kind] = { win: w, chromeView: cv, overlayView: ov, panelOpen: false };
  for (const v of [cv, ov]) {
    viewKind.set(v.webContents.id, kind);
    // Size of NovaDM's own screens (Settings → Appearance) and the accent colour.
    v.webContents.on('did-finish-load', () => { v.webContents.setZoomFactor(browsing.scale()); styleUi(v.webContents); });
    v.webContents.on('before-input-event', (e, input) => {
      const action = shortcutFor(input);
      if (!action || action === 'stop' || action.startsWith('zoom') && v !== cv) return;
      e.preventDefault();
      inCtx(kind, () => handleShortcut(browser.activeTab(), action));
    });
  }
  // Its own find bar (Ctrl+F).
  wins[kind].find = browsing.createFindView(w.contentView, (view) => {
    view.webContents.on('before-input-event', (e, input) => {
      const action = shortcutFor(input);
      if (!action || action === 'stop' || action.startsWith('zoom')) return;
      e.preventDefault();
      inCtx(kind, () => handleShortcut(browser.activeTab(), action));
    });
  });
  useCtx(kind);

  browser.setParentView(w.contentView);
  browser.onRestack = () => inCtx(kind, restack);

  layout();
  w.on('resize', () => inCtx(kind, layout));
  w.on('focus', () => { useCtx(kind); keyboardSoon(); });
  // Open links that must leave the app (none by default) in the OS browser.
  // Only web and mail links go to the default program: other schemes (file:, ms-*: …) can start programs.
  cv.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });

  // Windows shutdown or sign-out ends NovaDM without a normal quit: save everything now; the clear-on-exit steps
  // run at the next start (AU-11).
  w.on('session-end', saveOnSessionEnd);
  if (priv) { w.on('closed', closePrivateWindow); return; }
  // Moving or resizing a window: its place is saved with the tabs.
  for (const ev of ['move', 'resize']) w.on(ev, () => browser.emit('windows-changed'));
  const others = () => Object.keys(wins).filter((k) => k !== kind);
  w.on('close', (e) => {
    // Another window stays open: only this one's tabs go (Ctrl+Shift+T brings the window back).
    if (others().length) { browser.rememberWindow(kind, w.getBounds()); return; }
    // The last window, with downloads running: keep going in the tray instead of quitting (Settings → Background).
    if (background && background.keepRunningOnClose()) { e.preventDefault(); background.hideToTray(); return; }
    browser.shuttingDown = true;
  });
  w.on('closed', () => {
    if (others().length) {
      closeWindowTabs(kind, wins[kind]);
      if (kind !== 'normal') delete browser.groups[kind];
      const next = browser.normalWindow();
      useCtx(wins[next] ? next : others()[0]);
      browser.emit('windows-changed');
      return;
    }
    browser.shuttingDown = true; delete wins[kind]; win = null;
  });

  // The tabs from last time (Settings → Restore tabs), or a new tab. NOVADM_OPEN (debug) opens a
  // given address instead.
  // Sites to forget are cleared first, in case NovaDM was killed before it could (SEC-109).
  if (restore) browsing.onStart().catch(() => {}).finally(() => browsing.openStartTabs(process.env.NOVADM_OPEN || ''));
}

/** A new normal window (Ctrl+N, a tab dragged out, a closed window reopened); returns its id. */
function newWindow({ bounds = null, empty = false } = {}) {
  const key = 'n' + (++winSeq);
  createWindow(key, { restore: false, bounds });
  if (!empty) browser.createTab({ win: key });
  return key;
}

/** A saved or requested window position that is still on a screen (monitors change). */
function onScreen(b) {
  if (!b || !(b.width > 200 && b.height > 150)) return false;
  return screen.getAllDisplays().some(({ workArea: d }) => b.x < d.x + d.width - 50 && b.x + b.width > d.x + 50 && b.y >= d.y - 10 && b.y < d.y + d.height - 50);
}

// A window closed while another stays open: its tabs, toolbar, panels and find bar go.
function closeWindowTabs(kind, c) {
  const g = browser.groups[kind];
  g.closing = true;
  browser.inGroup(kind, () => { for (const id of [...g.order]) browser.closeTab(id); });
  Object.assign(g, { closing: false, parentView: null, onRestack: null, activeId: null });
  for (const v of [c.chromeView, c.overlayView, c.find.view]) { if (!v) continue; viewKind.delete(v.webContents.id); try { v.webContents.close(); } catch {} }
  delete wins[kind];
}

// The private window closed (or its last tab did): its tabs close and everything the private
// session kept (cookies, site data, cache, sign-ins) is deleted, as in Chrome / Edge / Brave.
function closePrivateWindow() {
  const c = wins.private;
  if (!c) return;
  closeWindowTabs('private', c);
  useCtx(browser.normalWindow());
  privateStats.ads = privateStats.popups = 0;
  browser.privatePermissions = {}; // its "remember" answers go with it
  privateSites.clear(); // and its Guard switches (AU-12)
  browser.forgetPrivateCerts(); // and its certificate exceptions
  forgetPrivate(); // and what yt-dlp found on its pages
  const ses = browser.incognitoSession;
  // Open connections go too, so a site proceeded past isn't reached again over a kept-alive connection.
  Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.closeAllConnections()]).catch(() => {});
}

function wireEvents() {
  // Events from tabs act in the tab's own window: `on` wraps each listener below in inCtx.
  const on = (ev, fn) => browser.on(ev, (...a) => inCtx(kindOfArgs(a), () => fn(...a)));
  on('tabs', (tabs, activeId) => sendUI('tabs', { tabs, activeId }));
  on('active', (tab) => { sendUI('active-tab', tab); refreshChromeIndicators(tab); });
  on('tab-updated', (tab) => { if (tab.active) refreshChromeIndicators(tab); sendUI('tab-updated', tab); });
  on('popup-ask', (info) => {
    // Only ask about the tab you're looking at; background tabs' pop-ups are blocked.
    if (info.tabId !== browser.activeId) { browser.emit('popup-blocked', info.tabId, info.url, 'background'); return; }
    setPanel(true);
    sendUI('popup-ask', info);
  });
  on('popup-blocked', (tabId, url, reason) => {
    const list = blockedPopups.get(tabId) || [];
    const tab = browser.tabs.get(tabId);
    list.push({ url, reason, pageUrl: tab ? tab.url : '' });
    blockedPopups.set(tabId, list.slice(-20));
    sendPopupState();
  });
  on('page-changed', (tabId) => { blockedPopups.delete(tabId); sendPopupState(); });
  on('context-menu', (tab, params) => showContextMenu({ tab, params, browser, downloads, settings, extensions, win, addDownload: (spec, o) => addFlow.request(spec, o) }));
  on('download', onPageDownload);
  on('page-loaded', (tab) => { runSiteExtensions(tab); if (/^novadm:\/\//.test(tab.url || '')) styleUi(tab.wc); });
  on('shortcut', (tab, action) => handleShortcut(tab, action));
  on('fullscreen', (tab, isOn) => setPageFs(tab, isOn));
  on('tab-closed', (tab) => endPageFs(tab, true));
  on('download-link', (tab, url) => addFlow.request(specFromUrl(url, { pageUrl: tab.url, incognito: tab.incognito }), { origin: 'page' }));
  on('magnet', (tab, url) => addFlow.requestLinks([url], { origin: 'page', pageUrl: tab.url, incognito: tab.incognito }));
  // Chrome extensions see normal (not private) tabs.
  // A new tab's page takes the keyboard when it has loaded, so the address bar is focused again then.
  // A new or renamed tab group: its name is typed in the tab strip.
  on('group-edit', (gid) => { chromeView.webContents.focus(); sendUI('group-edit', { id: gid }); });
  on('blank-tab', (tab) => {
    const focus = () => { if (browser.activeTab() === tab) { chromeView.webContents.focus(); sendUI('focus-address', { keep: true }); } };
    focus();
    if (tab.wc) tab.wc.once('did-finish-load', focus);
  });
  on('tab-closed', keyboardSoon);
  on('tab-created', (tab) => { if (extensions.ready && !tab.incognito) extensions.addTab(tab.wc, win); });
  on('tab-selected', (tab) => {
    keyboardSoon();
    if (panelOpen) sendUI('tab-switched'); // the open panel closes (owner, 1.8.6 and 1.9.1)
    const full = pageFs[curKind];
    if (full && full.tabId !== tab.id && browser.tabs.has(full.tabId)) endPageFs(browser.tabs.get(full.tabId));
    if (extensions.ready && !tab.incognito) extensions.selectTab(tab.wc);
    // A tab opened for the other window (a private link, the Downloads page): bring that window forward.
    const w = wins[browser.kindOf(tab)];
    if (w && w.win.isVisible() && !w.win.isFocused() && BaseWindow.getFocusedWindow()) w.win.focus();
  });
  on('permission-ask', (info, cb) => {
    const old = pendingPermission;
    if (old) {
      try { old.cb(false); } catch {}
      // Its question may be in another window: it closes there, so nothing is answered that is no longer asked.
      if (old.info.win !== info.win && wins[old.info.win]) inCtx(old.info.win, () => { setPanel(false); sendUI('close-panel', {}); });
    }
    pendingPermission = { info, cb };
    setPanel(true);
    sendUI('permission-ask', info);
  });
  // After closeTab has finished: closing the window inside it would leave its window marker on the closed window.
  on('group-empty', (kind) => setImmediate(() => {
    const c = wins[kind];
    if (!c) return;
    // Another window is current again right away, not only once this one has closed.
    const next = kind === 'private' ? browser.normalWindow() : Object.keys(wins).find((k) => k !== kind && k !== 'private') || 'private';
    if (wins[next]) useCtx(next);
    c.win.close();
  }));

  media.on('changed', (tabId) => inCtx(kindOfArgs([tabId]), () => {
    if (browser.activeId === tabId) sendMediaState();
    refreshFromMedia(tabId);
  }));
  adblock.on('blocked', (wcId, n) => inCtx(kindOfArgs([browser.tabIdForWc(wcId)]), () => {
    const tab = browser.activeTab();
    if (tab && tab.wcId === wcId) sendUI('adblock-count', { count: n });
  }));
  downloads.on('changed', () => sendUI('downloads', { list: downloads.list(), summary: downloads.activeSummary() }));
  downloads.on('completed', (rec) => {
    afterDownloadHooks('finished', rec);
    if (rec.scan === 'threat') {
      // Always shown, whatever the notification setting.
      notice({ state: 'fail', title: `${process.platform === 'linux' ? 'ClamAV' : 'Microsoft Defender'} found a threat`, body: `${rec.name}: ${rec.scanDetail || 'threat'}`, onClick: () => { showWindow(); browser.openInternal('downloads'); } });
      return;
    }
    if (!settings.get('notifyOnComplete')) return;
    const bad = rec.verify === 'mismatch';
    const folder = () => shell.showItemInFolder(rec.savePath);
    const open = () => ipcHandlers['downloads.openFile']({ id: rec.id });
    notice({
      state: bad ? 'fail' : 'done',
      title: bad ? `${rec.name}: the checksum doesn’t match` : `${rec.name} is ready`,
      body: bad ? 'The file may be damaged or changed. It stays in your folder.' : [rec.size > 0 ? `${fmtSize(rec.size)}.` : '', rec.scan === 'clean' ? 'No threats found.' : ''].filter(Boolean).join(' '),
      // Programs and archives open their folder; other files open directly.
      onClick: () => (['programs', 'archives'].includes(rec.category) || bad ? folder() : open()),
      actions: bad ? [['Show in folder', folder]] : [['Open', open], ['Show in folder', folder]],
    });
  });
  downloads.on('failed', (rec) => {
    afterDownloadHooks('failed', rec);
    const needs = { NEEDS_FFMPEG: 'FFmpeg', NEEDS_ARIA2: 'aria2' }[rec.errorCode];
    if (!needs && !settings.get('notifyOnComplete')) return;
    const list = () => { showWindow(); browser.openInternal('downloads'); };
    const addons = () => { showWindow(); browser.openInternal('settings?section=addons'); };
    const [what, code] = dlFail(rec);
    notice({
      state: 'fail', title: `${rec.name} failed`, body: `${[what, code].filter(Boolean).join(', ')}.`, onClick: needs ? addons : list,
      actions: needs ? [['Install…', addons]] : rec.errorCode === 'LINK_EXPIRED' ? [['Refresh link…', list]] : [['Retry', () => downloads.resume(rec.id)], ['Show downloads', list]],
    });
  });
}

// A page started a download (link to a file, Content-Disposition: attachment...). Web links go to
// NovaDM's own engine; anything it can't fetch again (blob:/data: links, form POST answers) stays
// with the browser, saved straight into the download folder and shown in the list.
function onPageDownload(event, item, info) {
  const http = /^https?:\/\//i.test(info.url);
  // A .torrent file: open the torrent in NovaDM (asking which files) instead of saving the .torrent.
  if (http && settings.get('openTorrentFiles') !== false && (info.mime === 'application/x-bittorrent' || /\.torrent$/i.test(info.name || ''))) {
    event.preventDefault();
    const ses = info.incognito ? browser.incognitoSession : browser.normalSession;
    net.fetchBuffer(info.url, { session: ses, headers: { referer: net.refererFor(info.pageUrl, info.url) }, maxBytes: 20 * 1024 * 1024, timeoutMs: 20000 })
      .then((r) => {
        const res = addFlow.requestTorrentFile(r.body, { origin: 'page', pageUrl: info.pageUrl, tabId: info.tabId, incognito: info.incognito });
        if (res && res.ok === false) notice({ state: 'fail', title: 'Not a torrent file', body: res.error });
      })
      .catch((e) => notice({ state: 'fail', title: 'Could not open the torrent', body: e.message }));
    return;
  }
  if (http && !info.viaPost) {
    event.preventDefault();
    addFlow.request({
      kind: 'http', url: info.url, sources: [info.url], name: info.name || '', size: info.size, mime: info.mime,
      headers: { referer: net.refererFor(info.pageUrl, info.url) }, pageUrl: info.pageUrl,
      tabId: info.tabId, incognito: info.incognito, allowRename: !info.name,
    }, { origin: 'page' });
    return;
  }
  const name = util.sanitizeFilename(info.name || 'download');
  const dir = downloads.categoryDir(util.categoryOf(name, info.mime));
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  item.setSavePath(util.uniquePath(path.join(dir, name), downloads.reservedPaths()));
  downloads.addNative(item, info);
}

// Sign-in for a site from the per-site settings (the password from proxy.js's decrypted cache).
function siteCredentials(url, host) {
  const s = signInFor(settings.get('siteSettings'), url, host);
  if (!s) return null;
  return { user: s.user, pass: decryptedPassword(s.passEnc) };
}

// Theme (system / dark / light) for NovaDM and the pages it shows, and the accent colour of its own UI.
const uiCssKeys = new Map();
function accentCss() {
  let system = '';
  try { system = systemPreferences.getAccentColor(); } catch {} // not on every Linux desktop
  return require('./accent').accentCss(settings.get('accent'), system);
}
async function styleUi(wc) {
  if (!wc || wc.isDestroyed()) return;
  const old = uiCssKeys.get(wc.id);
  if (old) { try { await wc.removeInsertedCSS(old); } catch {} }
  try {
    if (!uiCssKeys.has(wc.id)) { const id = wc.id; wc.once('destroyed', () => uiCssKeys.delete(id)); }
    uiCssKeys.set(wc.id, await wc.insertCSS(accentCss()));
  } catch {}
}
function applyAppearance() {
  nativeTheme.themeSource = ['dark', 'light'].includes(settings.get('theme')) ? settings.get('theme') : 'system';
  for (const c of Object.values(wins)) for (const v of [c.chromeView, c.overlayView]) styleUi(v.webContents);
  for (const t of browser.tabs.values()) if (/^novadm:\/\//.test(t.url || '')) styleUi(t.wc);
}

// After a download: the user's program and webhook (Settings → After a download).
function afterDownloadHooks(event, rec) {
  if (rec.kind === 'convert') return;
  if (event === 'finished' && settings.get('afterProgram')) {
    hooks.runProgram(settings.get('afterProgram'), settings.get('afterArgs'), rec).then((r) => { if (!r.ok) notice({ state: 'fail', title: 'Could not start your program', body: r.error }); });
  }
  // Through the browser's own network, so it takes the proxy or country profile in use.
  const viaProxy = (url, o) => browser.normalSession.fetch(url, { ...o, credentials: 'omit' });
  if (settings.get('webhookUrl')) hooks.sendWebhook(settings.get('webhookUrl'), event, rec, viaProxy).then((r) => { if (!r.ok) console.error('webhook', r.error || r.status); });
}

// Site extensions made for this page: their findings go to the media panel.
function runSiteExtensions(tab) {
  if (!siteExt || !/^https?:/i.test(tab.url || '')) return;
  // One run per tab: a page that reloads itself all the time can't pile up hidden pages. The newest load runs after it.
  if (tab.extRunning) { tab.extAgain = true; return; }
  tab.extRunning = true; tab.extAgain = false;
  const url = tab.url;
  const session = tab.incognito ? browser.incognitoSession : browser.normalSession;
  siteExt.resolvePage({ url, title: tab.title, session }).then((results) => {
    if (!browser.tabs.has(tab.id) || tab.url !== url) return;
    for (const r of results) {
      if (r.error) console.error(`site extension ${r.ext}: ${r.error}`);
      for (const it of r.items) media.addExternal(tab.id, it, r.ext);
    }
  }).catch(() => {}).finally(() => { tab.extRunning = false; if (tab.extAgain && browser.tabs.has(tab.id)) runSiteExtensions(tab); });
}

// One sandboxed page per run: no Node, an empty in-memory cookie jar, no network (CSP), no
// navigation or pop-ups; it can only talk to the site-extension bridge.
const siteExtSandboxes = new Map();
function createSiteExtSandbox() {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'novadm-siteext',
      preload: path.join(__dirname, 'siteext-preload.js'), images: false, webgl: false, spellcheck: false, backgroundThrottling: false,
    },
  });
  const wc = view.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('will-redirect', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.session.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  // WebRTC does not follow the page's network rules: it may only use a proxy, and the proxy here leads nowhere.
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  const closed = wc.session.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:1', proxyBypassRules: '<-loopback>' });
  const box = {
    webContents: wc, onResult: null,
    view, // held here: a view nothing refers to is cleaned up with its page, in the middle of a run
    run(job) { closed.then(() => wc.loadURL(appScheme.uiUrl('siteext-host.html'))).then(() => wc.send('siteext:run', job)).catch((e) => box.onResult && box.onResult({ error: e.message })); },
    destroy() { siteExtSandboxes.delete(wc.id); try { wc.close(); } catch {} },
  };
  siteExtSandboxes.set(wc.id, box);
  return box;
}
ipcMain.on('siteext:done', (e, r) => { const box = siteExtSandboxes.get(e.sender.id); if (box && box.onResult) box.onResult(r); });
ipcMain.handle('siteext:fetch', (e, url, opts) => siteExt.fetchFor(e.sender.id, url, opts));

// Links and files NovaDM was started with. novadm:// links always show the New download dialog.
function handleLaunch(argv) {
  for (const item of parseLaunchArgs(argv.slice(1))) {
    if (item.page) { browser.createTab({ url: item.page }); continue; }
    if (item.torrentFile) {
      try { addFlow.requestTorrentFile(fs.readFileSync(item.torrentFile), { origin: 'link' }); } catch (e) { notice({ state: 'fail', title: 'Could not open the torrent', body: e.message }); }
      continue;
    }
    const spec = specFromUrl(item.url, { pageUrl: item.referer || '' });
    if (item.name) spec.name = item.name;
    if (item.start) downloads.add(spec);
    else addFlow.request(spec, { origin: 'link' });
  }
}

let apiStatus = { running: false };
let toolDownloadRef = null;

// novadm:// links (and, if the user wants, magnet: links) from other apps open NovaDM. Never from
// test runs; in development the app folder is passed along.
function registerLinkHandlers() {
  if (process.env.NOVADM_USERDATA) return;
  // Linux: only the installed .deb, whose menu entry (desktopName) xdg-settings names as the handler.
  if (process.platform !== 'win32' && !(process.platform === 'linux' && app.isPackaged)) return;
  const args = app.isPackaged ? [] : [app.getAppPath()];
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  try {
    app.setAsDefaultProtocolClient('novadm', exe, args);
    if (settings.get('magnetHandler')) app.setAsDefaultProtocolClient('magnet', exe, args);
    else if (process.platform === 'linux') require('./util').dropMimeDefault(path.join(app.getPath('appData'), 'mimeapps.list'), 'x-scheme-handler/magnet', 'novadm.desktop');
    else if (app.isDefaultProtocolClient('magnet', exe, args)) app.removeAsDefaultProtocolClient('magnet', exe, args);
  } catch (e) { console.error('link handlers', e.message); }
}

// Refresh link for a stream: when the page opened for it plays the video again, take the new playlist.
function refreshFromMedia(tabId) {
  const id = addFlow.armedFor(tabId);
  if (id == null) return;
  const rec = downloads.get(id);
  if (!rec || rec.kind !== 'hls') return;
  const item = media.list(tabId).items.find((i) => i.kind === 'hls' && i.encryption !== 'drm');
  if (!item) return;
  const full = media.get(tabId, item.id);
  const want = rec.meta && rec.meta.height;
  const variant = (full.variants || []).find((v) => v.resolution && v.resolution.height === want) || (full.variants || [])[0];
  addFlow.request({ kind: 'hls', playlistUrl: variant ? variant.url : full.url, copies: media.copiesOf(tabId, full), headers: variant ? net.headersFor(full.headers || {}, full.url, variant.url) : full.headers, tabId }, { origin: 'media' });
}

let pendingPermission = null;
let ipcHandlers = {};
const blockedPopups = new Map(); // tabId -> [{ url, reason, pageUrl }]

function sendPopupState() {
  const list = blockedPopups.get(browser.activeId) || [];
  sendUI('popups-blocked', { count: list.length, last: list[list.length - 1] || null });
}

function reviewBlockedPopup() {
  const list = blockedPopups.get(browser.activeId) || [];
  const last = list.pop();
  if (!last) return;
  sendPopupState();
  setPanel(true);
  sendUI('popup-ask', { tabId: browser.activeId, pageUrl: last.pageUrl, url: last.url, reviewed: true, reason: last.reason, incognito: !!(browser.activeTab() && browser.activeTab().incognito) });
}

// Keyboard shortcuts (shortcuts.js), from a page or from NovaDM's own views: action -> what it does with the tab and its page.
const pickTab = (i) => { if (browser.order[i] != null) browser.selectTab(browser.order[i]); };
const openPanelWithKeys = (data) => { setPanel(true); overlayView.webContents.focus(); sendUI('open-panel', data); };
// Tabs in folded groups are skipped (as in Chrome), unless every other tab is folded.
function stepToTab(tab, forward) {
  const n = browser.order.length;
  const at = browser.order.indexOf(tab.id);
  for (let s = 1; s < n; s++) {
    const i = (at + (forward ? s : n - s)) % n;
    if (!browser.isFolded(browser.tabs.get(browser.order[i]))) return pickTab(i);
  }
  pickTab((at + (forward ? 1 : n - 1)) % n);
}
const focusAddress = () => { leavePageFs(); chromeView.webContents.focus(); sendUI('focus-address', {}); };
// F6: the newest notice if one is on the screen, otherwise the address box.
function nextArea(tab, wc) {
  if (wins[curKind].noticeH && !panelOpen) { overlayView.webContents.focus(); return sendUI('notice-focus', {}); }
  if (!wc || !/^novadm:\/\/downloads/.test(tab.url)) return focusAddress();
  // On the Downloads page with the details open: between them and the list.
  wc.executeJavaScript('window.nextArea ? nextArea() : false').then((done) => { if (!done) focusAddress(); }).catch(() => {});
}
const findStep = (forward) => (browsing.findOpen ? sendFindStep(forward) : browsing.openFind());
const SHORTCUT_ACTIONS = {
  // In Settings, Ctrl+F finds a setting.
  find: (tab, wc) => {
    if (!wc || !/^novadm:\/\/settings/.test(tab.url)) return browsing.openFind();
    wc.focus(); wc.executeJavaScript("document.getElementById('settingsSearch').focus()").catch(() => {});
  },
  'find-next': () => findStep(true),
  'find-prev': () => findStep(false),
  bookmark: () => browsing.toggleActiveBookmark(),
  'bookmark-all': () => ipcHandlers['bookmarks.addAllTabs'](),
  'bookmarks-bar': () => ipcHandlers['bookmarks.setBar']({ show: settings.get('showBookmarksBar') === false }),
  bookmarks: () => browser.openInternal('bookmarks'),
  history: () => browser.openInternal('history'),
  downloads: () => browser.openInternal('downloads'),
  'clear-data': () => browser.openPage('novadm://history?clear=1'),
  'new-tab': (tab) => browser.createTab({ incognito: tab.incognito }),
  'new-window': () => newWindow(),
  'new-private': () => browser.createTab({ incognito: true }),
  'close-tab': (tab) => browser.closeTab(tab.id),
  'close-window': () => win && win.close(),
  'reopen-tab': (tab) => browser.reopenClosed(!!tab.incognito),
  'next-area': nextArea,
  'focus-address': focusAddress,
  reload: (tab) => browser.reload(tab.id),
  'hard-reload': (_tab, wc) => wc && wc.reloadIgnoringCache(),
  stop: (tab) => browser.stop(tab.id),
  back: (tab) => browser.back(tab.id),
  forward: (tab) => browser.forward(tab.id),
  home: (tab) => browser.navigate(tab.id, settings.get('homepage') || 'novadm://newtab'),
  'next-tab': (tab) => stepToTab(tab, true),
  'prev-tab': (tab) => stepToTab(tab, false),
  'move-tab-left': (tab) => browser.stepTab(tab.id, -1),
  'move-tab-right': (tab) => browser.stepTab(tab.id, 1),
  'group-new': (tab) => browser.emit('group-edit', browser.addToGroup(tab.id), browser.kindOf(tab)),
  'group-remove': (tab) => browser.removeFromGroup(tab.id),
  'group-fold': (tab) => { const g = tab.groupId != null && browser.groups[browser.kindOf(tab)].tabGroups.get(tab.groupId); if (g) browser.updateGroup(g.id, { collapsed: !g.collapsed }); },
  'tab-last': () => pickTab(browser.order.length - 1),
  fullscreen: () => { if (!leavePageFs() && win) win.setFullScreen(!win.isFullScreen()); }, // F11 in a page's own fullscreen ends that first
  print: (_tab, wc) => wc && wc.print(),
  'save-page': (_tab, wc) => wc && /^https?:/i.test(wc.getURL()) && wc.downloadURL(wc.getURL()), // to NovaDM's downloader
  'open-file': () => openFileInTab(),
  'view-source': (tab) => /^https?:/i.test(tab.url || '') && browser.createTab({ url: 'view-source:' + tab.url, openerPartition: tab.id }),
  devtools: (_tab, wc) => wc && wc.toggleDevTools(),
  'devtools-console': (_tab, wc) => wc && devTools(wc, 'DevToolsAPI.showPanel("console")'),
  'devtools-inspect': (_tab, wc) => wc && devTools(wc, 'DevToolsAPI.enterInspectElementMode()'),
  menu: () => { setPanel(true); sendUI('open-panel', { name: 'menu' }); },
  'history-panel': () => openPanelWithKeys({ name: 'history', toggle: true }),
  'tab-search': () => openPanelWithKeys({ name: 'tabsearch' }),
  'task-manager': () => showTaskManager(),
  'shortcut-list': () => showShortcutList(),
};
function handleShortcut(tab, action) {
  if (!tab) return;
  if (Object.hasOwn(SHORTCUT_ACTIONS, action)) return SHORTCUT_ACTIONS[action](tab, tab.wc);
  if (/^tab-[1-8]$/.test(action)) return pickTab(Number(action.slice(4)) - 1);
  if (action.startsWith('zoom') && tab.wc) return browser.zoom(tab, action);
}

// Ctrl+Shift+J / C: open DevTools (if closed), then the Console or the element picker, as in Chrome.
function devTools(wc, command) {
  const run = () => { if (!wc.isDestroyed() && wc.devToolsWebContents) wc.devToolsWebContents.executeJavaScript(command).catch(() => {}); };
  if (wc.isDevToolsOpened()) return run();
  wc.once('devtools-opened', () => setTimeout(run, 300)); // the DevTools page needs a moment to start
  wc.openDevTools();
}

async function openFileInTab() {
  const r = await dialog.showOpenDialog(win, { title: 'Open a file', properties: ['openFile'], filters: [{ name: 'Web pages and files', extensions: ['html', 'htm', 'pdf', 'txt', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'mp4', 'webm', 'mp3'] }] });
  if (!r.canceled && r.filePaths[0]) browser.createTab({ url: pathToFileURL(r.filePaths[0]).href });
}

// Shift+Esc: memory of each tab, and unloading the background ones.
async function showTaskManager() {
  const mem = new Map(app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize]));
  const lines = browser.order.map((id) => browser.tabs.get(id)).map((t) => {
    const kb = t.wc && !t.wc.isDestroyed() ? mem.get(t.wc.getOSProcessId()) || 0 : 0;
    return `${t.discarded ? 'Unloaded' : `${Math.round(kb / 1024)} MB`}  ·  ${(t.title || t.url || 'New tab').slice(0, 70)}`;
  });
  const total = Math.round([...mem.values()].reduce((a, b) => a + b, 0) / 1024);
  const r = await dialog.showMessageBox(win, { type: 'info', title: 'Task manager', message: `NovaDM uses ${total} MB`, detail: lines.join('\n'), buttons: ['Unload background tabs', 'Close'], defaultId: 1, cancelId: 1 });
  if (r.response === 0) for (const id of browser.order) if (id !== browser.activeId) browser.discard(id);
}

function showShortcutList() {
  setPanel(true);
  sendUI('open-panel', { name: 'shortcuts', list: SHORTCUT_LIST });
}

// F3 / Ctrl+G while the find bar is open: next or previous match of what it holds.
function sendFindStep(forward) {
  if (browsing.findView) browsing.findView.webContents.executeJavaScript(`document.getElementById('${forward ? 'next' : 'prev'}').click()`).catch(() => {});
}

function refreshChromeIndicators(tab) {
  const count = adblock.count(tab.wcId);
  sendUI('adblock-count', { count });
  sendMediaState();
  sendPopupState();
}

function sendMediaState() {
  const tabId = browser.activeId;
  if (tabId == null) return;
  const data = media.list(tabId);
  const auto = ipcHandlers['media.ytdlpAuto'] ? ipcHandlers['media.ytdlpAuto']() : null;
  const tab = browser.activeTab();
  for (const it of data.items) it.private = !!(tab && tab.incognito); // its picture then comes through the private session
  sendUI('media', { count: media.count(tabId) + (auto && auto.ok ? 1 : 0), ...data, ytdlp: !!(ytdlp && ytdlp.available()), ytdlpAuto: auto });
}

// Turn a detected media item into a download.
function downloadItem(tabId, itemId, variantUrl) {
  const item = media.get(tabId, itemId);
  if (!item) return { ok: false, error: 'not found' };
  if (item.encryption === 'drm') return { ok: false, error: 'This video is DRM-protected and cannot be downloaded.' };
  const tab = browser.tabs.get(tabId);
  const view = media.list(tabId).items.find((i) => i.id === itemId);
  const spec = downloadSpec(item, view, variantUrl, { convertTs: settings.get('convertTsToMp4') !== false });
  addFlow.request({ ...spec, copies: media.copiesOf(tabId, item), tabId, incognito: !!(tab && tab.incognito) }, { origin: 'media' });
  return { ok: true };
}

// A copy run from source (npm start, the in-app tests) gets its own id: sharing the installed app's id made Windows
// pick the development Electron's shortcut and show the Electron atom as NovaDM's taskbar icon.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'app.novadm.browser' : 'app.novadm.browser.dev');

app.whenReady().then(async () => {
  if (!isFirstInstance) return;
  settings = new Settings();
  // Secure DNS first, before any page loads (strict mode is set synchronously inside).
  // The Guard button shows when lookups fell back to the network's DNS (REQ-307); checked again every 5 minutes
  // while the servers don't answer, so the warning goes when they do.
  const dns = (opts) => applySecureDns(settings, opts).then((s) => { dnsStatus = s; sendUI('dns-warning', { on: s.mode === 'automatic' }); }).catch(() => {});
  settings.on('change', (c) => { if ('secureDns' in c || 'secureDnsCustom' in c || 'secureDnsStrict' in c) dns(); });
  setInterval(() => { if (dnsStatus.mode === 'automatic' || dnsStatus.unreachable) dns({ recheck: true }); }, 5 * 60 * 1000).unref();
  popup = new PopupGuard(settings);
  media = new MediaRegistry({
    getSetting: (k) => settings.get(k),
    fetchText: async (url, opts) => {
      // The playlist and its variants are named by the page: a page on the internet must not make NovaDM ask for an
      // address on this PC or a private network (also not through a redirect).
      const tab = browser.tabs.get(opts.tabId);
      const session = tab && tab.incognito ? browser.incognitoSession : browser.normalSession;
      const page = (tab && tab.url) || '';
      const guard = guardFor(page, { lookup: sessionLookup(session) });
      await guard(url);
      const r = await net.fetchText(url, { session, headers: opts.headers, timeoutMs: 20000, guard, opener: openerFor(session, page) });
      return { text: r.text, finalUrl: r.finalUrl };
    },
  });
  adblock = new AdBlocker(settings);
  browser = new Browser({ settings, media, adblock, popup });
  browsing = setupBrowsing({
    // Where the star button is in the toolbar (the bookmark popup opens under it). A fixed script: nothing is put into it.
    starRect: () => chromeView.webContents.executeJavaScript("(() => { const r = document.getElementById('star-btn').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; })()"),
    settings, browser, net, userDataDir: app.getPath('userData'), sendUI, setPanel,
    getWindow: () => win, relayout: () => layout(), restack: () => restack(),
  });
  adblock.shields = browsing.shields;
  hardening.install(settings);
  // A page sent a password: warn when it went over plain http, or when it is in a known breach.
  ipcMain.on('novadm:password-sent', (e, d) => {
    if (browser.tabIdForWc(e.sender.id) == null || !d || typeof d.password !== 'string') return;
    let host = '';
    try { host = new URL((e.senderFrame && e.senderFrame.url) || e.sender.getURL()).hostname; } catch {} // the frame's site (sign-in boxes can be embedded)
    const warn = (w) => { if (browser.activeTab() && browser.activeTab().wcId === e.sender.id) { setPanel(true); sendUI('password-warning', { site: host, ...w }); } };
    if (!d.secure && host && !isLocalHost(host)) warn({ insecure: true });
    if (settings.get('breachCheck') === false) return;
    breach.breachCount(d.password, async (url) => (await net.fetchText(url, { session: electronSession.defaultSession, headers: { 'add-padding': 'true' }, timeoutMs: 15000 })).text)
      .then((n) => { if (n > 0) warn({ count: n }); })
      .catch(() => {}); // offline or service down: no warning
  });
  adblock.protection = (url, incognito) => hardening.protectionFor(settings, url, incognito);
  transport = new Transport({ session: browser.normalSession, settings, certFor: (host) => browser.acceptedCerts(host) });
  downloads = new DownloadManager(settings, browser.normalSession, { transport, privateSession: browser.incognitoSession });
  addFlow = new AddFlow({ downloads, settings, browser, sendUI, setPanel, getWindow: () => win, notify: notice });
  // Helper tools on demand (FFmpeg, aria2): downloaded with NovaDM's own engine (speed limit and
  // proxy apply) and checked before use.
  const toolText = async (url) => (await net.fetchText(url, { session: browser.normalSession, timeoutMs: 20000 })).text;
  const toolDownload = (url, savePath, onProgress = () => {}) => new Promise((resolve, reject) => {
    const dl = new HttpDownload({ id: 'tool', savePath, sources: [url], session: browser.normalSession, transport, limiter: downloads.limiter, connections: 8, retries: 5 });
    dl.on('progress', (p) => onProgress({ received: p.received, size: p.size }));
    dl.on('done', resolve);
    dl.on('error', reject);
    dl.start();
  });
  toolDownloadRef = toolDownload;
  ffmpeg = new FFmpeg({ settings, userDataDir: app.getPath('userData'), fetchText: toolText, download: toolDownload });
  downloads.ffmpeg = ffmpeg;
  aria2 = new Aria2({ settings, userDataDir: app.getPath('userData'), fetchText: toolText, download: toolDownload });
  downloads.aria2 = aria2;
  downloads.askTorrentFiles = (rec, files) => addFlow.askTorrentFiles(rec, files);
  ytdlp = new YtDlp({ settings, userDataDir: app.getPath('userData'), fetchText: toolText, download: toolDownload });
  downloads.ytdlp = ytdlp;
  siteExt = new SiteExtensions({
    settings, userDataDir: app.getPath('userData'), createSandbox: createSiteExtSandbox,
    fetchText: async (url, { headers, session, guard }) => {
      const r = await net.fetchText(url, { session: session || browser.normalSession, headers, guard, timeoutMs: 20000, maxBytes: 8 * 1024 * 1024 });
      return { status: r.status, url: r.finalUrl, text: r.text };
    },
    confirm: async (man) => {
          const r = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Install', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Install site extension',
        message: `Install "${man.name}" ${man.version}?`,
        detail: `${man.description ? man.description + '\n\n' : ''}It can read pages on:\n${man.matches.join('\n')}\n\nOnly install extensions from people you trust.`,
      });
      return r.response === 0;
    },
  });
  settings.on('change', (c) => { if (Object.keys(c).some((k) => k.startsWith('torrent'))) aria2.applySettings(); });

  // Local API (browser extension, scripts) and links from other apps.
  api = new LocalApi({ settings, downloads, addFlow, version: app.getVersion(), onAdd: () => showWindow() });
  api.update().then((st) => { apiStatus = st; });
  settings.on('change', (c) => {
    if ('apiEnabled' in c || 'apiPort' in c) api.update().then((st) => { apiStatus = st; });
    if ('magnetHandler' in c) registerLinkHandlers();
    if ('myFilters' in c) adblock.applyMyFilters();
  });
  registerLinkHandlers();

  // Proxy for pages and downloads (system settings unless the user chose otherwise).
  const proxySessions = () => [browser.normalSession, browser.incognitoSession, electronSession.defaultSession, electronSession.fromPartition('electron-updater', { cache: false })];
  // With any proxy (NovaDM's or Windows'), WebRTC may only use it: no direct connections that show the real address.
  const proxyWebRTC = async () => {
    const via = await browser.normalSession.resolveProxy('https://www.example.com/').catch(() => 'DIRECT');
    browser.setWebRTCPolicy(via.trim().toUpperCase() === 'DIRECT' ? 'default_public_interface_only' : 'disable_non_proxied_udp');
  };
  // Awaited before the Secure DNS probe and the first window: with a profile on, nothing may go out before its proxy.
  const proxyReady = applyProxy(settings, proxySessions()).then(proxyWebRTC);
  primeCredentials(settings).catch(() => {});
  settings.on('change', (c) => {
    // A new profile drops running direct downloads' connections at once, so they reconnect through the new route.
    const routed = Object.keys(c).some((k) => k.startsWith('proxy')) ? applyProxy(settings, proxySessions()).then(() => { transport.close({ now: 'proxyProfile' in c }); return proxyWebRTC(); }) : Promise.resolve();
    if ('proxyPassEnc' in c || 'proxyProfiles' in c || 'siteSettings' in c) primeCredentials(settings).catch(() => {});
    if ('proxyProfile' in c || 'proxyProfiles' in c) {
      sendUI('route', { profiles: (settings.get('proxyProfiles') || []).map((p) => ({ id: p.id, name: p.name, country: p.country })), profile: (country.activeProfile(settings) || {}).id || '' });
      // REQ-313: every tab takes the profile's time zone and language (or drops them); only when it really changed.
      const p = country.activeProfile(settings);
      const key = p ? JSON.stringify([p.id, p.timeZone, p.lang]) : '';
      if (key !== lastProfileKey) { lastProfileKey = key; routed.then(() => browser.applyProfile(p)); } // reload once the new route is set
      // SEC-111: torrent peers can't go through a proxy, so running and seeding torrents stop until it's off again.
      if (p) {
        for (const rec of downloads.records.values()) {
          if (rec.kind !== 'torrent') continue;
          if (['downloading', 'connecting', 'queued'].includes(rec.state)) downloads.pause(rec.id);
          if (rec.seeding) downloads.stopSeeding(rec.id).catch(() => {});
        }
        aria2.stop();
      }
    }
  });
  let lastProfileKey = (() => { const p = country.activeProfile(settings); return p ? JSON.stringify([p.id, p.timeZone, p.lang]) : ''; })();
  if (lastProfileKey) browser.applyProfile(country.activeProfile(settings)); // started with a profile on
  net.setProxyCredentials(() => proxyCredentials(settings));
  net.setSiteCredentials(siteCredentials);
  transport.proxyCredentials = () => proxyCredentials(settings);
  // Pages through a proxy that wants a sign-in. Answered once per address and minute, so a wrong
  // password ends in an error page instead of an endless loop.
  const proxyLogins = new Map();
  app.on('login', (event, _wc, details, authInfo, callback) => {
    if (!authInfo.isProxy) {
      // A site that asks for a sign-in and has one in the per-site settings (once per address and minute).
      const creds = siteCredentials(details.url, authInfo.host);
      const key = 'site:' + details.url;
      const last = proxyLogins.get(key);
      if (!creds || (last && Date.now() - last < 60000)) return;
      proxyLogins.set(key, Date.now());
      event.preventDefault();
      callback(creds.user, creds.pass);
      return;
    }
    const key = details.url;
    const last = proxyLogins.get(key);
    if (last && Date.now() - last < 60000) return;
    const creds = proxyCredentials(settings);
    if (!creds) return;
    proxyLogins.set(key, Date.now());
    if (proxyLogins.size > 200) proxyLogins.delete(proxyLogins.keys().next().value);
    event.preventDefault();
    callback(creds.user, creds.pass);
  });

  // Copied download links (another app, a chat...) are offered as downloads.
  clipboardWatcher = new ClipboardWatcher(settings);
  clipboardWatcher.on('links', (links) => {
    addFlow.requestLinks(links, { origin: 'clipboard' });
    if (win && !win.isFocused()) {
      notify({
        title: links.length === 1 ? 'Download link copied' : `${links.length} download links copied`,
        body: links.length === 1 ? util.filenameFromUrl(links[0]) || links[0] : 'Click to choose which to download',
        onClick: () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } },
      });
    }
  });

  // NovaDM's own pages (SEC-108): the UI views use the default session, internal pages in tabs the tab sessions.
  for (const p of [protocol, browser.normalSession.protocol, browser.incognitoSession.protocol, electronSession.fromPartition('novadm-siteext').protocol]) p.handle(appScheme.SCHEME, (req) => appScheme.serve(req)); // every session that shows NovaDM's own pages

  for (const ses of [browser.normalSession, browser.incognitoSession]) ses.protocol.handle(appScheme.STANDIN, (req) => adblock.serveStandin(req)); // replaced ad scripts

  // Grabber thumbnails: novadm-thumb://img/?u=<image url>&r=<page url>[&p=1]. Fetched through the browsing
  // session (the private one with p=1) with the page as Referer, so hotlink-protected images still preview.
  // Only NovaDM's own UI views (default session) can load this scheme.
  protocol.handle('novadm-thumb', async (req) => {
    let target = '';
    let ref = '';
    let priv = false;
    // novadm-thumb://icon/<tab>: a tab's icon, from memory (browsing.js loadIcon).
    const own = /^novadm-thumb:\/\/icon\/(\d+)/.exec(req.url);
    if (own) { const t = browser.tabs.get(Number(own[1])); return t && t.icon ? new Response(t.icon.body, { headers: { 'content-type': t.icon.type } }) : new Response('', { status: 404 }); }
    try { const u = new URL(req.url); target = u.searchParams.get('u') || ''; ref = u.searchParams.get('r') || ''; priv = u.searchParams.get('p') === '1'; } catch {}
    if (!/^https?:\/\//i.test(target)) return new Response('', { status: 400 });
    try {
      const ses = priv ? browser.incognitoSession : browser.normalSession;
      await guardFor(ref, { lookup: sessionLookup(ses) })(target); // not an address on this PC or the home network, unless the page is there
      const from = net.refererFor(ref, target);
      return await ses.fetch(target, { headers: from ? { 'x-novadm-referer': from } : {} });
    } catch {
      return new Response('', { status: 502 });
    }
  });

  // A private tab (Ctrl+Shift+N, a link from a private tab) opens the private window.
  // A normal tab with only a private window open (the Downloads page, a link) opens a normal window again.
  browser.ensureWindow = (kind) => { if (!wins[kind] && Object.keys(wins).length) createWindow(kind, { restore: false }); };
  browser.newWindow = newWindow;
  browser.windowBounds = (key) => (wins[key] && !wins[key].win.isDestroyed() ? wins[key].win.getNormalBounds() : null);
  browser.placeWindow = (key, b) => { if (wins[key] && onScreen(b)) wins[key].win.setBounds(b); };
  browser.focusWindow = (key) => { if (wins[key]) { wins[key].win.focus(); useCtx(key); } };
  await proxyReady;
  electronSession.defaultSession.clearCache().catch(() => {}); // up to 1.10.4 it kept icons of private tabs
  dns();
  createWindow();
  wireEvents();
  // The same check on a timer, for whatever else takes the keyboard away (a menu or dialog closing, a panel...).
  setInterval(() => { const k = Object.keys(wins).find((x) => wins[x].win.isFocused()); if (k) inCtx(k, ensureKeyboard); }, 500).unref();
  settings.on('change', (c) => {
    if ('uiScale' in c) browsing.applyScale(Object.values(wins).flatMap((w) => [w.chromeView, w.overlayView, w.find.view]));
    if ('showBookmarksBar' in c) { layout(); sendUI('bookmarks', browsing.bookmarkState()); }
  });
  // Appearance: theme now, accent once NovaDM's own views have loaded, and on every change.
  applyAppearance();
  settings.on('change', (c) => { if ('theme' in c || 'accent' in c) applyAppearance(); });
  if (systemPreferences.on) systemPreferences.on('accent-color-changed', applyAppearance); // "Auto" follows Windows
  // Started with a link or file (command line, novadm://, magnet:, .torrent).
  setTimeout(() => handleLaunch(process.argv), 800);
  // "Resume unfinished downloads when NovaDM starts".
  if (settings.get('autoResume')) setTimeout(() => downloads.resumeInterrupted(), 1500);
  // Queues with schedules, tray / background, keep-awake and "when all downloads finish".
  scheduler = new Scheduler({ settings, downloads });
  downloads.scheduler = scheduler;
  scheduler.start();
  background = new Background({ settings, downloads, getWindow: () => (wins[browser.normalWindow()] ? wins[browser.normalWindow()].win : null), showWindow, notify: notice, sendUI, setPanel }); // the tray hides the main window
  background.start();
  // Extensions start after the window exists; tabs opened before that are registered now.
  extensions.init({ browser, getWindow: () => win, settings })
    .then(() => {
      for (const t of browser.tabs.values()) {
        const w = wins[browser.kindOf(t)];
        if (t && !t.incognito && w) extensions.addTab(t.wc, w.win);
      }
      const active = browser.activeTab();
      if (active && !active.incognito) extensions.selectTab(active.wc);
    })
    .catch((e) => console.error('extensions init failed', e));

  ipcHandlers = registerIpc({
    getManagers: () => ({ settings, adblock, popup, media, downloads, browser, win, extensions, addFlow, scheduler, background, ffmpeg, aria2, api, ytdlp, siteExt, toolDownloadFn: () => toolDownloadRef, getApiStatus: () => apiStatus, getDnsStatus: () => dnsStatus }),
    setPanel, sendUI, sendMediaState, noticeSize,
    showShortcutList,
    noticeAct: (id, i) => { const fn = (notices.get(id) || [])[i]; notices.delete(id); if (fn) fn(); },
    inSenderCtx: (sender, fn) => inCtx(viewKind.get(sender.id) || curKind, fn), // a call from a window's toolbar acts in that window
    downloadItem,
    reviewBlockedPopup,
    getPendingPermission: () => pendingPermission,
    clearPendingPermission: () => { pendingPermission = null; },
    prepareQuit,
  });
  Object.assign(ipcHandlers, browsing.handlers);

  // Ad-block lists load in the background; attach to sessions once ready.
  adblock.initPhishing();
  setInterval(() => { adblock.initPhishing(); adblock.refreshIfStale(); }, 6 * 3600 * 1000).unref(); // the lists change daily
  adblock.init().then(() => {
    adblock.attach(browser.normalSession);
    adblock.attach(browser.incognitoSession);
  }).catch((e) => console.error('adblock init failed', e));

  // Stats for the new-tab page; a private window's page counts its own tabs only.
  let adsBlockedTotal = 0;
  let popupsBlockedTotal = 0;
  adblock.on('blocked', (wcId, n) => {
    if (!n) return; // a tab's count going back to 0, not a block
    adsBlockedTotal++;
    const wc = webContents.fromId(wcId);
    if (wc && wc.session === browser.incognitoSession) privateStats.ads++;
  });
  browser.on('popup-blocked', (tabId) => {
    popupsBlockedTotal++;
    const t = browser.tabs.get(tabId);
    if (t && t.incognito) privateStats.popups++;
  });
  ipcMain.handle('novadm:internal-stats', (e) => {
    const priv = e.sender.session === browser.incognitoSession;
    return {
      ads: priv ? privateStats.ads : adsBlockedTotal,
      popups: priv ? privateStats.popups : popupsBlockedTotal,
      downloads: downloads.list().filter((d) => d.state === 'done' && (!priv || d.incognito)).length,
    };
  });
  // Settings for the novadm://settings page. Only NovaDM's own UI files may call this.
  ipcMain.handle('novadm:internal-settings', async (event, op, arg) => {
    if (!fromUi(event)) throw new Error('not allowed');
    if (op === 'set') settings.set(arg || {});
    if (op === 'sitePassword') {
      // { site, password }: stored encrypted on that site's entry.
      try {
        const enc = arg && arg.password ? await encryptPassword(String(arg.password)) : '';
        settings.set({ siteSettings: (settings.get('siteSettings') || []).map((s) => (String(s.site).toLowerCase() === String(arg.site).toLowerCase() ? { ...s, passEnc: enc } : s)) });
        await primeCredentials(settings); // usable before the page's next request, not a moment later
      } catch (e) { return { ok: false, error: e.message }; }
    }
    if (op === 'chooseProgram') {
          const r = await dialog.showOpenDialog(win, { title: 'Choose a program', properties: ['openFile'], filters: [{ name: 'Programs', extensions: ['exe'] }] });
      if (!r.canceled && r.filePaths[0]) settings.set({ afterProgram: r.filePaths[0] });
    }
    if (op === 'chooseFolder') {
          const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
      return { folder: r.canceled ? '' : r.filePaths[0] || '' };
    }
    if (op === 'profilePassword') {
      // { id, password }: stored encrypted on that country profile.
      try {
        const enc = arg && arg.password ? await encryptPassword(String(arg.password)) : '';
        settings.set({ proxyProfiles: (settings.get('proxyProfiles') || []).map((p) => (p.id === String(arg && arg.id) ? { ...p, passEnc: enc } : p)) });
        await primeCredentials(settings);
      } catch (e) { return { ok: false, error: e.message }; }
    }
    if (op === 'proxyPassword') {
      try { settings.set({ proxyPassEnc: await encryptPassword(String(arg || '')) }); await primeCredentials(settings); } catch (e) { return { ok: false, error: e.message }; }
    }
    if (op === 'chooseDir') {
          const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.get('downloadDir') });
      if (!r.canceled && r.filePaths[0]) settings.set({ downloadDir: r.filePaths[0] });
    }
    return { ...settings.all(), dnsStatus, dnsProviders: PROVIDERS, myFiltersStatus: adblock.myStatus, countries: country.COUNTRIES };
  });
  // Actions for internal pages (Downloads page). Same sender check plus an allow list.
  ipcMain.handle('novadm:internal-call', async (event, method, args) => {
    if (!fromUi(event)) throw new Error('not allowed');
    if (!INTERNAL.test(method) || !ipcHandlers[method]) throw new Error('Unknown method ' + method);
    return inCtx(kindOfArgs([browser.tabIdForWc(event.sender.id)]), () => ipcHandlers[method](args || {}));
  });
  // Live updates for open Downloads pages, and new tab pages (not in a private window).
  downloads.on('changed', () => {
    const tabs = [...browser.internalTabs('downloads'), ...browser.newTabPages()];
    if (!tabs.length) return; // no such page open: don't build the list a second time
    const data = { list: downloads.list(), summary: downloads.activeSummary() };
    for (const t of tabs) t.wc.send('novadm:internal-event', 'downloads', data);
  });

  app.on('activate', () => { if (!win) createWindow(); });

  // ---- debug / test hooks (env-gated) ----
  // NOVADM_PANEL=<name>: open a panel shortly after start.
  if (process.env.NOVADM_PANEL) {
    setTimeout(() => ipcHandlers['panel.open']({ name: process.env.NOVADM_PANEL }), Number(process.env.NOVADM_PANEL_DELAY) || 2500);
  }
  // Screenshots and scripted tests only when running from source: in the installed app an
  // environment variable must never be able to run code or capture pages.
  const devRun = !app.isPackaged;
  // NOVADM_SHOT=<ms>: capture the UI (PNGs in the profile folder) to check it without a visible desktop.
  if (devRun && process.env.NOVADM_SHOT) {
    setTimeout(async () => {
      try {
        const dir = app.getPath('userData'); // the run's own profile, not the shared temp folder
        const c = await chromeView.webContents.capturePage();
        fs.writeFileSync(path.join(dir, 'novadm-chrome.png'), c.toPNG());
        const t = browser.activeTab();
        if (t) { const p = await t.wc.capturePage(); fs.writeFileSync(path.join(dir, 'novadm-tab.png'), p.toPNG()); }
        if (process.env.NOVADM_PANEL) { const o = await overlayView.webContents.capturePage(); fs.writeFileSync(path.join(dir, 'novadm-overlay.png'), o.toPNG()); }
        fs.writeFileSync(path.join(dir, 'novadm-shot-done'), 'ok');
      } catch (e) { console.error('shot failed', e); }
    }, Number(process.env.NOVADM_SHOT) || 4000);
  }
  // NOVADM_SELFTEST=<module path>: run a scripted test inside the real app.
  if (devRun && process.env.NOVADM_SELFTEST) {
    const t = require(path.resolve(process.env.NOVADM_SELFTEST));
    setTimeout(() => {
      Promise.resolve(t({ app, browser, media, downloads, settings, adblock, ipc: ipcHandlers, setPanel, overlayView, chromeView, addFlow, clipboardWatcher, scheduler, background, api, ytdlp, ffmpeg, aria2, siteExt, handleLaunch, browsing, getWindow: () => win }))
        .catch((e) => console.error('selftest failed', e));
    }, Number(process.env.NOVADM_SELFTEST_DELAY) || 3000);
  }
});

function saveOnSessionEnd() {
  for (const f of [() => settings.flush(), () => downloads.persist(), () => downloads.store.flush(), () => browsing.flushAll()]) { try { f(); } catch {} }
}

app.on('window-all-closed', () => { settings && settings.flush(); app.quit(); });
// Running downloads are paused properly on quit (caches written, data synced, progress saved), so they
// resume from where they stopped. Quitting waits for that, at most a few seconds.
let quitReady = false;
// Downloads pause cleanly while "clear when NovaDM closes" runs (Settings → Privacy). Also before an update installs.
function prepareQuit() {
  quitReady = true;
  return Promise.allSettled([downloads.shutdown(4000), browsing ? browsing.onQuit() : null])
    .finally(() => { if (aria2) aria2.stop(); if (api) api.stop(); });
}
app.on('before-quit', (e) => {
  settings && settings.flush();
  if (quitReady || !downloads) { downloads && downloads.persist(); return; }
  e.preventDefault();
  prepareQuit().finally(() => app.quit());
});

module.exports = { get win() { return win; } };
