'use strict';
// Chrome extensions: install from the Chrome Web Store and run them in the browsing session.
// electron-chrome-extensions provides chrome.tabs / action / contextMenus etc. (GPL-3.0),
// electron-chrome-web-store makes "Add to Chrome" work on chromewebstore.google.com (MIT).
// Both must be required before the app is ready (they register the crx:// scheme).
const path = require('path');
const { app, dialog, session } = require('electron');
const { ElectronChromeExtensions } = require('electron-chrome-extensions');
const { usesDnr, optionsPageOf, askingUpdates } = require('./extension-manifest');
const { profileOn } = require('./country');

// The store library keeps the fetch it finds when it is loaded, Node's own, which knows no proxy: with a country profile
// on, installs and update checks wait, so nothing connects from the real address.
let profileActive = () => false;
const nodeFetch = globalThis.fetch;
globalThis.fetch = (...a) => (profileActive() ? Promise.reject(new Error('Extensions are not installed or updated while a country profile is on')) : nodeFetch(...a));
const { installChromeWebStore, uninstallExtension, updateExtensions } = require('electron-chrome-web-store');
globalThis.fetch = nodeFetch;
const UPDATE_EVERY = 5 * 3600e3;

const STORE_URL = 'https://chromewebstore.google.com/';

class Extensions {
  constructor() {
    this.ext = null;
    this.ses = null;
    this.ready = false;
  }

  /**
   * @param {object} o { browser, getWindow, settings }
   */
  async init({ browser, getWindow, settings }) {
    profileActive = () => !!profileOn(settings);
    this.browser = browser;
    this.ses = browser.normalSession;
    this.ext = new ElectronChromeExtensions({
      license: 'GPL-3.0',
      session: this.ses,
      createTab: async (details) => {
        const id = browser.createTab({ url: details.url || 'novadm://newtab', background: details.active === false });
        return [browser.tabs.get(id).wc, getWindow()];
      },
      // Ignored while a tab is being registered (see addTab): only real requests from extensions.
      selectTab: (wc) => { if (this._registering) return; const id = browser.tabIdForWc(wc.id); if (id != null) browser.selectTab(id); },
      removeTab: (wc) => { const id = browser.tabIdForWc(wc.id); if (id != null) browser.closeTab(id); },
      // NovaDM has one window: extension windows open as tabs.
      createWindow: async (details) => {
        const urls = [].concat(details.url || 'novadm://newtab');
        for (const u of urls) browser.createTab({ url: u });
        return getWindow();
      },
      removeWindow: () => getWindow(),
    });
    // Icons for the toolbar buttons are served over crx:// in the UI's (default) session.
    ElectronChromeExtensions.handleCRXProtocol(session.defaultSession);

    await installChromeWebStore({
      session: this.ses,
      extensionsPath: path.join(app.getPath('userData'), 'Extensions'),
      autoUpdate: false, // it would take new permissions without asking: see update()
      beforeInstall: (details) => this.confirmInstall(details, getWindow()),
    });
    this.ready = true;
    const updates = askingUpdates(this.ses.extensions || this.ses, (old, m, more) => this.confirmUpdate(old, m, more, getWindow()), path.join(app.getPath('userData'), 'Extensions waiting'));
    const check = () => { if (!profileActive()) updateExtensions(updates).catch((e) => console.error('extension updates', e.message)); };
    check();
    setInterval(check, UPDATE_EVERY).unref();
  }

  // An update that may do more than the version the user agreed to (Chrome turns the extension off until then).
  async confirmUpdate(old, manifest, more, win) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Update', 'Keep the old version'], defaultId: 1, cancelId: 1, title: 'Extension update',
      message: `The new version of "${old.name}" asks for more access.`,
      detail: `Version ${manifest.version} will also be able to use: ${more.slice(0, 12).join(', ')}${more.length > 12 ? ', …' : ''}`,
    });
    return response === 0;
  }

  // Ask before installing, listing what the extension may access.
  async confirmInstall(details, win) {
    if (!app.isPackaged && process.env.NOVADM_SELFTEST && process.env.NOVADM_TEST_AUTOINSTALL) return { action: 'allow' }; // tests only
    const m = details.manifest || {};
    const name = details.localizedName || m.name || details.id;
    const perms = [...(m.permissions || []), ...(m.host_permissions || [])].filter((p) => typeof p === 'string');
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      icon: details.icon && typeof details.icon.isEmpty === 'function' && !details.icon.isEmpty() ? details.icon : undefined,
      buttons: ['Add extension', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Add extension',
      message: `Add "${name}" to NovaDM?`,
      detail: (perms.length ? `It will be able to use: ${perms.slice(0, 12).join(', ')}${perms.length > 12 ? ', …' : ''}` : 'It asks for no special permissions.')
        + (usesDnr(m) ? '\n\nNote: this extension blocks with Chrome\'s declarativeNetRequest, which NovaDM cannot run, so its blocking will not work. NovaDM\'s own ad blocker (the Guard) does that job.' : ''),
    });
    return { action: response === 0 ? 'allow' : 'deny' };
  }

  // The library treats every tab it learns about as the active one and asks NovaDM to show it; a tab
  // opened in the background (Ctrl+click, middle-click) must stay behind. So that request is ignored
  // and the library is told which tab really is active.
  addTab(wc, win) {
    if (!this.ext || !wc) return; // an unloaded tab is added when its page is made ('tab-created')
    this._registering = true;
    try { this.ext.addTab(wc, win); } finally { this._registering = false; }
    const t = [...this.browser.tabs.values()].find((x) => x.wc === wc);
    const g = this.browser.groups[this.browser.kindOf(t)] || this.browser.groups.normal;
    const active = this.browser.tabs.get(g.activeId);
    if (active && active.wc && active.wc !== wc) this.ext.selectTab(active.wc);
  }

  selectTab(wc) { if (this.ext) this.ext.selectTab(wc); }

  contextMenuItems(wc, params) {
    try { return this.ext ? this.ext.getContextMenuItems(wc, params) : []; } catch { return []; }
  }

  list() {
    if (!this.ses) return [];
    const api = this.ses.extensions || this.ses;
    return api.getAllExtensions().map((e) => ({
      id: e.id, name: e.name, version: e.version,
      description: (e.manifest && e.manifest.description) || '',
      hasOptions: !!optionsPageOf(e.manifest),
      limited: usesDnr(e.manifest),
    }));
  }

  /** The extension's options page as a tab ('' when it has none). */
  optionsUrl(id) {
    const api = this.ses && (this.ses.extensions || this.ses);
    const e = api && api.getAllExtensions().find((x) => x.id === id);
    const page = e && optionsPageOf(e.manifest);
    return page ? `chrome-extension://${e.id}/${String(page).replace(/^\//, '')}` : '';
  }

  async remove(id) {
    await uninstallExtension(id, { session: this.ses, extensionsPath: path.join(app.getPath('userData'), 'Extensions') });
  }
}

module.exports = { Extensions, STORE_URL };
