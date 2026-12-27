'use strict';
// Ad/tracker blocker built on the Ghostery engine, with a per-site whitelist and per-tab block
// counts. Network blocking + CSP + cosmetic (element-hiding) filters. Lists are cached to disk.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { app, ipcMain } = require('electron');
const { STANDIN } = require('./app-scheme');
// List downloads go through Chromium's network stack, so a proxy or country profile applies (SEC-111), not Node's fetch;
// through net.js, which signs in to a proxy that asks (net.fetch has no sign-in and gets 407).
const fetch = (url) => require('./net').fetchBuffer(url, { timeoutMs: 60000 }).then((r) => {
  if (!r.body.length || /^\s*</.test(r.body.subarray(0, 200).toString())) throw new Error(`no list came from ${new URL(url).host}`); // nothing, or an error page
  return new Response(r.body, { status: r.status });
});
/** New lists with far fewer rules than the ones in use are half an answer: keep the good ones, for a month at most. */
function refuseShrunk(next, now, since, own = 0) { // own: My filters, in the engine in use only
  if (!now || Date.now() - (since || Date.now()) > 30 * 24 * 3600 * 1000) return;
  const rules = (e) => { const f = e.getFilters(); return new Set([...f.networkFilters, ...f.cosmeticFilters].map((x) => x.getId())).size; }; // each once: lists overlap
  const [a, b] = [rules(next), rules(now) - own];
  if (a < b * 0.7) throw new Error(`the new lists have ${a} rules, the ones in use ${b}`);
}
/** A fetch that downloads each list once, however many engines are built from it. A failed one can be tried again. */
function fetchOnce() {
  const got = new Map();
  return (url) => {
    if (!got.has(url)) got.set(url, fetch(url).catch((e) => { got.delete(url); throw e; }));
    return got.get(url).then((r) => r.clone());
  };
}
const { ElectronBlocker, fromElectronDetails, adsAndTrackingLists, fullLists, fetchWithRetry, parseFilter } = require('@ghostery/adblocker-electron');
// "Hide cookie banners" (1.11.0): EasyList's cookie list, from the same place as the others. A hidden banner gives no consent.
const COOKIE_LISTS = fullLists.filter((u) => u.endsWith('/easylist-cookie.txt'));
// Scriptlet arguments go into backtick strings, and the engine (2.20.3) escapes regex characters but not the backtick:
// a list rule could end the string and run its own code in pages. Same as the engine's getScript, with the backtick,
// and the replacement given as a function: as a string, replace() reads $' in it as the rest of the script.
// shortcut: replaces a method of the engine, drop it when the engine escapes the backtick itself.
const { CosmeticFilter } = require('@ghostery/adblocker-electron');
CosmeticFilter.prototype.getScript = function getScript(getScriptlet) {
  const parsed = this.parseScript();
  if (parsed === undefined) return undefined;
  let script = getScriptlet(parsed.name);
  if (script === undefined) return undefined;
  parsed.args.forEach((arg, i) => { script = script.replace(`{{${i + 1}}}`, () => arg.replace(/[.*+?^${}()|[\]\\`]/g, '\\$&')); });
  return script;
};
const { siteOf } = require('./util');
const { parse: parseUrl } = require('tldts-experimental');
const privateSites = require('./private-sites');

const PRELOAD_PATH = require.resolve('@ghostery/adblocker-electron-preload');
const INJECT_CH = '@ghostery/adblocker/inject-cosmetic-filters';
const MUTATION_CH = '@ghostery/adblocker/is-mutation-observer-enabled';
const EARLY_CH = 'novadm:adblock-scripts';

// EasyList + EasyPrivacy + uBlock Origin lists (Ghostery preset), plus OISD Big: a domain list that
// covers pop-under / redirect ad networks.
const EXTRA_LISTS = ['https://big.oisd.nl/'];
// Deceptive sites: checked on page loads themselves (the ad lists skip those), whatever the Shields
// setting. Phishing URL Blocklist (OpenPhish, PhishTank; updated twice a day) and uBlock's Badware risks.
const PHISHING_LISTS = ['https://malware-filter.gitlab.io/malware-filter/phishing-filter.txt', 'https://ublockorigin.github.io/uAssets/filters/badware.txt'];
const PHISHING_REFRESH_MS = 24 * 3600 * 1000;
const LIST_VERSION = 2; // bump when the list set changes, so old caches are rebuilt
const REFRESH_MS = 4 * 24 * 3600 * 1000;

// My filters (REQ-311): the user's own rules, kept only in settings, never in the engine cache file.
const MY_MAX_BYTES = 64 * 1024;
const MY_MAX_LINES = 2000;
/** Too big for My filters: a message, or '' when it fits. */
function myFiltersTooBig(text) {
  if (typeof text !== 'string') return 'My filters must be text.';
  if (Buffer.byteLength(text) > MY_MAX_BYTES) return 'My filters can hold at most 64 KB.';
  if (text.split('\n').length > MY_MAX_LINES) return 'My filters can hold at most 2,000 lines.';
  return '';
}
/** The rules in My filters, and the lines that are not rules (line number and text). Comments start with "!". */
function readMyFilters(text) {
  const rules = [];
  const bad = [];
  String(text || '').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('!') || /^\[adblock/i.test(line)) return;
    if (parseFilter(line)) rules.push(line); else bad.push({ line: i + 1, text: line.slice(0, 200) });
  });
  return { rules: [...new Set(rules)], bad };
}

/** A cached engine file and its age, read through one handle (no change between the two). */
async function readCache(file) {
  const fh = await fs.promises.open(file, 'r');
  try { return { data: await fh.readFile(), mtimeMs: (await fh.stat()).mtimeMs }; } finally { await fh.close(); }
}

class AdBlocker extends EventEmitter {
  constructor(settings) {
    super();
    this.settings = settings;
    this.engine = null;
    // The switch builds the engine again, as a list update does; the next page load uses it.
    if (settings.on) settings.on('change', (c) => { if ('hideCookieBanners' in c && this.ready) this.refresh(); });
    this.ready = false;
    this.counts = new Map(); // webContentsId -> blocked count
    const dir = app.getPath('userData');
    this.cachePath = path.join(dir, `adblock-engine-v${LIST_VERSION}.bin`);
    try { fs.rmSync(path.join(dir, 'adblock-engine.bin'), { force: true }); } catch {} // pre-v2 cache
    this.phish = null; // engine for PHISHING_LISTS
    this.phishPath = path.join(dir, 'phishing-v1.bin');
    this.phishBlocked = new Set(); // page loads just stopped (browser.js shows the warning)
    this.phishAllowed = new Set(); // sites the user chose to open anyway, until NovaDM closes
    this.myApplied = []; // My filters now in the engine
    this.myStatus = { rules: 0, bad: [] };
    this.standins = new Map(); // one-time name -> data: address, of the replacements not fetched yet
    this.earlyTabs = new WeakSet(); // tab pages whose preload runs the scriptlets at document start (EARLY_CH)
  }

  /** Put My filters into the engine (on Save, and on every new engine: a list update keeps them). */
  // shortcut: a rule also on a built-in list is dropped from the engine when the user removes it from My filters,
  // until the lists next load; upgrade if that ever matters.
  applyMyFilters(fresh = false) {
    if (fresh) this.myApplied = [];
    const { rules, bad } = readMyFilters(this.settings.get('myFilters'));
    this.myStatus = { rules: rules.length, bad: bad.slice(0, 20), more: Math.max(0, bad.length - 20) };
    if (!this.engine) return this.myStatus;
    const now = new Set(rules); const was = new Set(this.myApplied);
    const added = rules.filter((r) => !was.has(r)); const removed = this.myApplied.filter((r) => !now.has(r));
    if (added.length || removed.length) {
      this.engine.updateFromDiff({ added, removed });
      // The engine keeps the hiding style of all sites from the first page on, and a later change doesn't clear it: an
      // exception saved now waited for a restart. test/my-filters.test.js fails if a library update renames these.
      this.engine.cosmetics.baseStylesheet = null;
      this.engine.cosmetics.extraGenericRules = null;
    }
    this.myApplied = rules;
    return this.myStatus;
  }

  /** The internal address of a replacement: Chromium refuses to send a request on to a data: address, the page got an error. */
  // A page can read it, so every one is used once: a name that stays would tell two sites that it is the same person.
  standinUrl({ dataUrl }) {
    const once = crypto.randomUUID();
    this.standins.set(once, dataUrl);
    if (this.standins.size > 1000) this.standins.delete(this.standins.keys().next().value); // asked for and never fetched
    return `${STANDIN}://${once}/`;
  }

  /** Answers standinUrl(); set up before the first page opens (a page keeps the schemes that were there when it opened). */
  async serveStandin(req) {
    const once = new URL(req.url).host;
    const dataUrl = this.standins.get(once); this.standins.delete(once);
    if (!dataUrl) return new Response('', { status: 404 });
    const r = await globalThis.fetch(dataUrl); // only decodes it
    return new Response(r.body, { headers: { 'content-type': r.headers.get('content-type'), 'access-control-allow-origin': '*' } });
  }

  /** Load the phishing lists (cached for a day). Failure leaves the check off until the next try. */
  async initPhishing() {
    let since = 0;
    try {
      const c = await readCache(this.phishPath);
      this.phish = ElectronBlocker.deserialize(c.data);
      since = c.mtimeMs;
      if (Date.now() - since < PHISHING_REFRESH_MS) return;
    } catch {}
    try {
      const lists = await Promise.all(PHISHING_LISTS.map((u) => fetchWithRetry(fetch, u).then((r) => r.text()).catch(() => null)));
      const up = lists.filter((t) => t !== null); const all = up.length === lists.length;
      if (!up.length || (!all && this.phish)) throw new Error('a list server did not answer'); // what is loaded is better
      const next = ElectronBlocker.parse(up.join('\n'), { loadCosmeticFilters: false });
      refuseShrunk(next, this.phish, since);
      this.phish = next;
      if (all) await fs.promises.writeFile(this.phishPath, this.phish.serialize());
    } catch (err) {
      console.error('phishing lists: could not load', err.message);
    }
  }

  /** A page load (main frame) to a listed site the user hasn't allowed. */
  isPhishing(details) {
    if (!this.phish || this.settings.get('phishingCheck') === false || this.phishAllowed.has(siteOf(details.url))) return false;
    return !!this.phish.match(fromElectronDetails(details)).match;
  }

  allowPhishing(url) { this.phishAllowed.add(siteOf(url)); }

  presetLists() { return this.settings.get('hideCookieBanners') ? [...adsAndTrackingLists, ...COOKIE_LISTS] : adsAndTrackingLists; }

  // Download all lists and build a fresh engine. Falls back to the preset if an extra list fails.
  async build(get = fetchOnce()) {
    let engine;
    try {
      engine = await ElectronBlocker.fromLists(get, [...this.presetLists(), ...EXTRA_LISTS]);
    } catch (err) {
      console.error('adblock: extra lists failed, using preset only', err.message);
      engine = await ElectronBlocker.fromLists(get, this.presetLists());
    }
    refuseShrunk(engine, this.engine, this.settings.data.adblockUpdatedAt, this.myApplied.length);
    return engine;
  }

  async init() {
    let cachedAt = 0;
    try {
      const c = await readCache(this.cachePath);
      this.engine = ElectronBlocker.deserialize(c.data);
      cachedAt = c.mtimeMs;
    } catch {
      this.engine = null;
    }
    let get = null;
    if (!this.engine) {
      try {
        // First run: block with the preset as soon as it's here. An extra list whose server is down can take minutes to
        // fail, so it joins through refresh() below; the cache is written there, with everything in it.
        get = fetchOnce();
        this.engine = await ElectronBlocker.fromLists(get, adsAndTrackingLists);
        cachedAt = Date.now();
      } catch (err) {
        // Offline first run: start with an empty engine so the browser still works.
        console.error('adblock: list fetch failed, starting empty', err.message);
        get = null;
        this.engine = await ElectronBlocker.fromLists(fetch, []).catch(() => ElectronBlocker.parse(''));
      }
    }
    this.applyMyFilters(true);
    this.ready = true;
    this.settings.data.adblockUpdatedAt = cachedAt;
    this.settings.store.save();
    // Lists older than a few days: rebuild in the background and swap the engine in.
    if (get || (cachedAt && Date.now() - cachedAt > REFRESH_MS)) this.refresh(get || undefined);
  }

  /** Lists older than REFRESH_MS: rebuilt in the background, also in a session that runs for days (AU-25). */
  refreshIfStale() {
    if (this.ready && Date.now() - (this.settings.data.adblockUpdatedAt || 0) > REFRESH_MS) this.refresh();
  }

  async refresh(get) {
    const mine = this.builds = (this.builds || 0) + 1;
    try {
      const engine = await this.build(get);
      if (mine !== this.builds) return; // a newer build (the cookie switch changed again) decides; nor is this one saved
      // A full disk must not cost the blocking itself: the lists are then loaded again at the next start.
      await fs.promises.writeFile(this.cachePath, engine.serialize()).catch((err) => console.error('adblock: cache not saved', err.message));
      if (mine !== this.builds) return;
      this.engine = engine;
      this.applyMyFilters(true);
      this.settings.data.adblockUpdatedAt = Date.now();
      this.settings.store.save();
      this.emit('updated');
    } catch (err) {
      console.error('adblock: refresh failed', err.message);
    }
  }

  siteWhitelisted(url, incognito = false) {
    if (!this.settings.get('adblock')) return true;
    const site = siteOf(url || '');
    if (!site) return false;
    return privateSites.listHas(this.settings, 'adblockWhitelist', site, incognito);
  }

  /** The page in the tab: a site exception is decided by it for its frames too, as for requests (pageUrlFor). */
  topUrl(event, url) {
    try { const f = event.senderFrame; return (f && f.parent && f.top.url) || url; } catch { return url; } // the frame may be gone
  }

  pageUrlFor(details) {
    const wc = details.webContents;
    if (wc && !wc.isDestroyed()) {
      try { const u = wc.getURL(); if (u) return u; } catch {}
    }
    return details.referrer || '';
  }

  registerIpcOnce() {
    if (this._ipcDone) return;
    this._ipcDone = true;
    // Cosmetic filters: preload reports DOM info; we inject CSS/scriptlets unless whitelisted.
    ipcMain.handle(INJECT_CH, (event, url, msg) => {
      const priv = !!(event.sender && event.sender.session && !event.sender.session.isPersistent());
      if (!this.engine || this.cosmetic === false || this.siteWhitelisted(url, priv)) return; // cosmetic=false: benchmark only
      // A tab's scriptlets already ran at document start (EARLY_CH): only the CSS here, so none runs twice.
      if (this.earlyTabs.has(event.sender)) {
        const wc = event.sender;
        event = { frameId: event.frameId, processId: event.processId, sender: { insertCSS: (css, o) => wc.insertCSS(css, o), executeJavaScript: () => {} } };
      }
      return this.engine.onInjectCosmeticFilters(event, url, msg);
    });
    // Scriptlets must run before the page's own code, as in uBlock Origin: injected later (after an async round trip),
    // YouTube's player has already taken fetch, XHR and its timers, and holds a clicked video for up to 17 s (1.9.1 R04).
    // detect-preload.js asks synchronously at document start; the lookup takes about a millisecond.
    ipcMain.on(EARLY_CH, (event, url) => {
      let scripts = [];
      try {
        const priv = !!(event.sender && event.sender.session && !event.sender.session.isPersistent());
        if (this.engine && this.cosmetic !== false && this.earlyTabs.has(event.sender) && !this.siteWhitelisted(this.topUrl(event, url), priv)) {
          const { hostname, domain } = parseUrl(url);
          scripts = this.engine.getCosmeticsFilters({ url, hostname: hostname || '', domain: domain || '', getBaseRules: false, getInjectionRules: true,
            getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false, callerContext: { frameId: event.frameId, processId: event.processId } }).scripts || [];
        }
      } catch {}
      event.returnValue = scripts; // the first assignment is the reply: set it once
    });
    ipcMain.handle(MUTATION_CH, (event) => (this.engine ? this.engine.onIsMutationObserverEnabled(event) : false));
  }

  /**
   * Install the request hooks on a session (once). They run from the first request; ad blocking
   * starts when the lists are loaded. `this.shields` (main) rewrites page addresses (Shields).
   */
  attach(session) {
    if (!this._attached) this._attached = new WeakSet();
    if (this._attached.has(session)) return;
    this._attached.add(session);
    this.registerIpcOnce();
    const priv = typeof session.isPersistent === 'function' && !session.isPersistent(); // a private window's session: its own Guard switches (AU-12)
    session.registerPreloadScript({ type: 'frame', filePath: PRELOAD_PATH });

    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const isMain = details.resourceType === 'mainFrame';
      if (isMain && this.isPhishing(details)) { this.phishBlocked.add(details.url); return callback({ cancel: true }); }
      // Guard off for a site turns its Shields off too, as in Brave: a page by its own address, a frame by its page's.
      if (this.shields && (isMain || details.resourceType === 'subFrame') && details.method === 'GET' && details.webContents && !this.isWhitelisted(isMain ? details.url : this.pageUrlFor(details), priv)) {
        const to = this.shields.rewrite(details.url, { isMain });
        if (to && to !== details.url) return callback({ redirectURL: to });
      }
      // Security level Safer / Safest (hardening.js): no web fonts.
      if (details.resourceType === 'font' && this.protection) {
        const p = this.protection(this.pageUrlFor(details), priv);
        if (p && p.blockFonts) return callback({ cancel: true });
      }
      if (!this.ready || !this.engine) return callback({});
      const pageUrl = this.pageUrlFor(details);
      if (this.siteWhitelisted(pageUrl, priv)) return callback({});
      const request = fromElectronDetails(details);
      if (request.type === 'other') request.guessTypeOfRequest();
      if (request.isMainFrame()) return callback({});
      const { redirect, match } = this.engine.match(request);
      if (redirect) return callback({ redirectURL: this.standinUrl(redirect) });
      if (match) { this.bump(details.webContents); return callback({ cancel: true }); }
      callback({});
    });

    session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
      // Security level Safest (and Safer on http:// pages): no scripts, through the page's CSP.
      let headers = null;
      if (this.protection && (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame')) {
        const p = this.protection(details.resourceType === 'mainFrame' ? details.url : this.pageUrlFor(details), priv);
        if (p && p.noScript) {
          // An extra policy on top of the site's own: browsers enforce every CSP header given.
          headers = { ...details.responseHeaders };
          const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy') || 'Content-Security-Policy';
          headers[key] = [...[].concat(headers[key] || []), "script-src 'none'"];
          details.responseHeaders = headers;
        }
      }
      const done = (r = {}) => callback(r.responseHeaders || !headers ? r : { responseHeaders: headers });
      if (!this.ready || !this.engine || this.siteWhitelisted(this.pageUrlFor(details), priv)) return done();
      this.engine.onHeadersReceived(details, done);
    });
  }

  /** True when `url` belongs to a known ad/tracker domain (used to block ad pop-ups outright). */
  isAdUrl(url, pageUrl, incognito = false) {
    if (!this.ready || this.siteWhitelisted(pageUrl, incognito)) return false;
    try {
      const { Request } = require('@ghostery/adblocker-electron');
      for (const type of ['sub_frame', 'script']) {
        const req = Request.fromRawDetails({ url, sourceUrl: pageUrl || url, type });
        if (this.engine.match(req).match) return true;
      }
    } catch {}
    return false;
  }

  bump(wc) {
    if (!wc || wc.isDestroyed()) return;
    const n = (this.counts.get(wc.id) || 0) + 1;
    this.counts.set(wc.id, n);
    this.emit('blocked', wc.id, n);
  }

  resetTab(wcId) {
    if (this.counts.get(wcId)) { this.counts.set(wcId, 0); this.emit('blocked', wcId, 0); }
  }

  removeTab(wcId) { this.counts.delete(wcId); }

  count(wcId) { return this.counts.get(wcId) || 0; }

  isWhitelisted(url, incognito = false) {
    const site = siteOf(url || '');
    return site ? privateSites.listHas(this.settings, 'adblockWhitelist', site, incognito) : false;
  }

  setSiteEnabled(url, enabled, incognito = false) {
    const site = siteOf(url || '');
    if (!site) return;
    if (incognito) { privateSites.setPrivate('adblockWhitelist', site, !enabled); this.emit('whitelistChanged'); return; }
    const list = new Set(this.settings.get('adblockWhitelist') || []);
    if (enabled) list.delete(site); else list.add(site);
    this.settings.set({ adblockWhitelist: [...list] });
    this.emit('whitelistChanged');
  }
}

module.exports = { AdBlocker, readMyFilters, myFiltersTooBig };
