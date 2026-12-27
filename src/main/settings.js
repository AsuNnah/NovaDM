'use strict';
const path = require('path');
const { EventEmitter } = require('events');
const { app } = require('electron');
const { JsonStore } = require('./store');
const { isLocalHost } = require('./shields');

const SEARCH_ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  yandex: { name: 'Yandex', url: 'https://yandex.com/search/?text=%s' },
};

function defaults() {
  return {
    // General
    theme: 'system', // system | dark | light
    searchEngine: 'google',
    homepage: 'novadm://newtab',
    restoreTabs: true,
    secureDns: 'cloudflare', // off | cloudflare | google | quad9 | adguard | custom
    secureDnsCustom: '',
    secureDnsStrict: false, // 1.8.0 (SEC-105): never fall back to the network's DNS

    // Downloads
    downloadDir: path.join(app.getPath('downloads'), 'NovaDM'),
    categoryFolders: true,
    connections: 8, // parts per download (1-32)
    maxActive: 3,
    speedLimitKBps: 0, // 0 = unlimited
    retries: 10,
    retryDelaySec: 3,
    timeoutSec: 30,
    minSplitKB: 512,
    downloadTransport: 'auto', // auto | browser | direct (see transport.js)
    skipEditor: false, // start downloads without the "new download" dialog
    autoResume: false, // resume unfinished downloads when NovaDM starts
    notifyOnComplete: true,
    queues: [{ id: 'main', name: 'Main', maxActive: 0, schedule: null }], // see scheduler.js
    afterAllDone: 'nothing', // nothing | exit | sleep | shutdown (once, then back to nothing)

    // Background and safety
    closeToTray: 'downloading', // downloading | always | never
    startWithWindows: false,
    preventSleep: true, // keep the PC awake while downloading
    scanDownloads: 'programs', // programs (programs + archives) | all | off
    markOfTheWeb: true,

    // After a download
    extractArchives: false, // unpack archives into a folder next to them
    deleteAfterExtract: false,
    afterProgram: '', // a program to start for each finished download
    afterArgs: '"{file}"', // its arguments: {file} {folder} {name} {url} {page}
    webhookUrl: '', // POST a JSON note when a download finishes or fails

    // Rules
    categoryRules: [], // [{ by: 'type' | 'site' | 'text', value, category, folder }]
    siteSettings: [], // [{ site, connections, userAgent, speedLimitKBps, user, passEnc }]

    // Appearance
    accent: 'auto', // auto (the system's accent) or #rrggbb
    uiScale: '100', // size of NovaDM's own screens, in percent
    showBookmarksBar: true, // shown when there are bookmarks

    // Tabs and pages
    discardTabsAfter: '30', // unload background tabs after this many idle minutes ('0' = never)
    memorySaver: true, // also unload background tabs at once while memory is short (housekeeping.js)

    // Privacy and speed
    blockThirdPartyCookies: true, // Chromium's own switch, applied when NovaDM starts
    clearCookiesOnExit: false,
    clearCacheOnExit: false,
    addonRemindOff: [], // add-ons whose missing-warning on the menu button was dismissed
    breachCheck: true,
    updateCheck: true, // ask GitHub once a day whether a newer NovaDM is out (updates.js)
    updateDismissed: '', // the version whose notice was put off with "Later"
    hideCookieBanners: false, // EasyList's cookie list in the ad blocker (adblock.js); off: a page can break without its banner
    phishingCheck: true, // block pages on the phishing / badware lists (adblock.js), with "Continue anyway" // warn when a password a page sends is in a known data breach (breach.js)
    clearHistoryOnExit: false,
    httpsUpgrade: true, // open http:// links over HTTPS when the site supports it
    debounceLinks: true, // skip known tracking redirects (google.com/url?q=…)
    stripTrackingParams: true, // remove fbclid, gclid… from addresses
    deAmp: true, // open the publisher's page instead of its Google AMP copy
    fingerprinting: 'standard', // off | standard (noise, like Brave) | strict (blocked, like Tor)
    securityLevel: 'standard', // standard | safer | safest (Tor Browser's levels; JIT part after a restart)
    hardeningOff: [], // sites where Guard Extended is off (Guard panel)
    forgetSites: [], // 1.8.0 (REQ-309): sites whose cookies and site data are deleted when NovaDM closes
    ffmpegPath: '', // the user's own ffmpeg.exe (empty: NovaDM's copy, if installed)
    ytdlpPath: '', // the user's own yt-dlp.exe

    // Torrents (aria2)
    aria2Path: '', // the user's own aria2c.exe
    torrentAskFiles: true, // choose the files of a torrent before it downloads
    torrentSeedRatio: 1, // stop seeding at this upload/download ratio (0 = no ratio limit)
    torrentSeedMinutes: 60, // ...or after this many minutes (0 = no time limit)
    torrentUploadKBps: 0, // upload limit (0 = none)
    torrentPort: 0, // listening port (0 = aria2's default range)
    torrentTrackerList: true, // add an up-to-date list of public trackers
    openTorrentFiles: true, // .torrent links open in NovaDM

    // Integration
    apiEnabled: false, // local API for the browser extension and scripts (127.0.0.1 only, with a key)
    apiPort: 9614,
    apiKey: '', // before 1.7.13 the key was kept here in plain text; now only where Windows can't protect it
    apiKeyEnc: '',
    magnetHandler: false, // open magnet: links from other apps in NovaDM
    siteExtensionsOff: [], // installed site extensions that are switched off

    // Proxy (browsing and downloads): system | none | manual | pac
    proxyMode: 'system',
    proxyType: 'http', // http | https | socks4 | socks5
    proxyServer: '', // host:port
    proxyBypass: '<local>',
    proxyPac: '',
    proxyUser: '',
    proxyPassEnc: '', // encrypted with Windows DPAPI (safeStorage)
    proxyProfiles: [], // 1.8.1 country profiles (country.js): proxy, time zone, language; passwords encrypted
    proxyProfile: '', // the profile in use; '' = your connection (the settings above)

    // Auto downloader
    clipboardWatch: true,
    clipboardExtensions: 'zip rar 7z exe msi apk iso mp4 mkv avi webm mov mp3 m4a flac pdf epub torrent m3u8',
    pageTitleNames: true,
    convertTsToMp4: true,
    ytdlpAuto: true, // on YouTube video pages, ask yt-dlp in the background when it is installed
    minMediaKB: 300, // ignore smaller video/audio responses picked up by the sniffer

    // Ad blocker
    adblock: true,
    adblockWhitelist: [], // sites where ad blocking is off
    adblockUpdatedAt: 0,
    exitClean: true, // false while NovaDM runs; still false at start: the last session didn't finish closing (AU-11)
    myFilters: '', // 1.8.0 (REQ-311): the user's own rules, one per line; only here, never in the engine cache

    // Pop-ups
    popupMode: 'ask', // ask | block | allow
    popupAllow: [], // sites allowed to open pop-ups
    popupBlock: [], // sites whose pop-ups are always blocked, without asking

    // Site permissions: { [origin]: { media, geolocation, notifications, ... : true|false } }
    sitePermissions: {},
  };
}

// Values that would break downloads, torrents or the Home button are refused (they also come from an imported backup).
/** What was typed as the home page, as an address: nothing is the new tab page; like in the address bar, http for this network. */
function homeUrl(v) {
  if (typeof v !== 'string' || v.includes('://')) return v;
  if (!v.trim()) return 'novadm://newtab';
  const u = `http://${v.trim()}`;
  return URL.canParse(u) && isLocalHost(new URL(u).hostname) ? u : `https://${v.trim()}`;
}
const RANGES = { retries: [0, 100], retryDelaySec: [1, 300], timeoutSec: [5, 600], minSplitKB: [64, 102400], torrentPort: [0, 65535] };
function allowed(k, v) {
  if (k === 'homepage') return v === 'novadm://newtab' || (typeof v === 'string' && /^https?:\/\//i.test(v) && URL.canParse(v));
  const r = RANGES[k];
  return !r || (Number.isInteger(v) && v >= r[0] && v <= r[1] && !(k === 'torrentPort' && v > 0 && v < 1024));
}

class Settings extends EventEmitter {
  constructor() {
    super();
    this.store = new JsonStore(path.join(app.getPath('userData'), 'settings.json'), {});
    this.data = { ...defaults(), ...this.store.data };
    for (const k of ['homepage', ...Object.keys(RANGES)]) if (!allowed(k, this.data[k])) this.data[k] = defaults()[k]; // saved before 1.11.1, without limits
    // Profiles from "Swoop" (before 0.2.0) kept the old default folder name: follow the rename.
    if (this.data.downloadDir === path.join(app.getPath('downloads'), 'Swoop')) this.data.downloadDir = defaults().downloadDir;
    if (this.data.accent === '#5b7cfa') this.data.accent = 'auto'; // the default colour before 1.10.0
    this.store.data = this.data;
  }

  get(key) { return this.data[key]; }

  all() {
    const { proxyPassEnc, apiKey, apiKeyEnc, ...rest } = this.data; // the API key reaches the page only through integration.status
    // Site sign-in passwords stay here (encrypted); the settings page only learns that one is set.
    rest.siteSettings = (rest.siteSettings || []).map(({ passEnc, ...s }) => ({ ...s, hasPassword: !!passEnc }));
    rest.proxyProfiles = (rest.proxyProfiles || []).map(({ passEnc, ...p }) => ({ ...p, hasPassword: !!passEnc }));
    return { ...rest, proxyHasPassword: !!proxyPassEnc, searchEngines: SEARCH_ENGINES };
  }

  set(patch) {
    const changed = {};
    if (patch && Array.isArray(patch.siteSettings)) {
      // A site list saved from the settings page keeps the stored passwords of its sites.
      const old = new Map((this.data.siteSettings || []).map((s) => [String(s.site).toLowerCase(), s.passEnc]));
      patch = { ...patch, siteSettings: patch.siteSettings.map(({ hasPassword, passEnc, ...s }) => ({ ...s, passEnc: passEnc !== undefined ? passEnc : old.get(String(s.site).toLowerCase()) || '' })) };
    }
    if (patch && 'proxyProfiles' in patch) {
      // Profiles saved from the settings page keep their stored passwords (by id).
      const old = new Map((this.data.proxyProfiles || []).map((p) => [p.id, p.passEnc]));
      const sent = (Array.isArray(patch.proxyProfiles) ? patch.proxyProfiles : []).map((p) => (p && typeof p === 'object' ? { ...p, passEnc: p.passEnc !== undefined ? p.passEnc : old.get(p.id) || '' } : p));
      const clean = require('./country').cleanProfiles(sent);
      // One bad entry refuses the whole list: a failed edit must never delete the profile in use (SEC-111).
      if (clean.length < sent.length) { const { proxyProfiles, ...rest } = patch; patch = rest; } else patch = { ...patch, proxyProfiles: clean };
    }
    if (patch && 'proxyProfile' in patch && patch.proxyProfile !== '') {
      const list = 'proxyProfiles' in patch ? patch.proxyProfiles : this.data.proxyProfiles || [];
      if (!list.some((p) => p.id === patch.proxyProfile)) { const { proxyProfile, ...rest } = patch; patch = rest; }
    }
    if (patch && 'homepage' in patch) patch = { ...patch, homepage: homeUrl(patch.homepage) };
    for (const [k, v] of Object.entries(patch || {})) {
      if (!(k in defaults()) || !allowed(k, v)) continue;
      if (k === 'myFilters' && require('./adblock').myFiltersTooBig(v)) continue; // too big: the saved rules stay
      if (JSON.stringify(this.data[k]) === JSON.stringify(v)) continue;
      this.data[k] = v;
      changed[k] = v;
    }
    // The profile in use was deleted: back to your connection (a profile that is merely unreadable still fails closed).
    if ('proxyProfiles' in changed && this.data.proxyProfile && !this.data.proxyProfiles.some((p) => p.id === this.data.proxyProfile)) { this.data.proxyProfile = ''; changed.proxyProfile = ''; }
    if (this.data.connections < 1) this.data.connections = 1;
    if (this.data.connections > 32) this.data.connections = 32;
    if (this.data.maxActive < 1) this.data.maxActive = 1;
    if (Object.keys(changed).length) {
      this.store.save();
      this.emit('change', changed);
    }
    return changed;
  }

  searchUrl(q) {
    const eng = SEARCH_ENGINES[this.data.searchEngine] || SEARCH_ENGINES.google;
    return eng.url.replace('%s', encodeURIComponent(q));
  }

  flush() { this.store.flush(); }
}

module.exports = { Settings };
