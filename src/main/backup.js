'use strict';
// Export and import: the downloads list and the settings, as one JSON file the user keeps
// (for another PC, or a fresh install). Secrets are left out: the proxy password and the API key
// are not exported. Importing adds downloads that aren't in the list yet (finished ones stay
// finished, unfinished ones come back paused) and applies the preferences (see importable()).

const SECRET_SETTINGS = new Set(['proxyPassEnc', 'apiKey', 'apiKeyEnc']);
const { withoutSignIn } = require('./download/manager');
const { parseFilter } = require('@ghostery/adblocker-electron');
// Paths of this PC, and what runs or is sent after each download: a backup someone else made must not set them.
// The download folder too: imported downloads are kept inside it (manager.importRecord), so the file can't move it.
const MACHINE_SETTINGS = new Set(['downloadDir', 'ffmpegPath', 'aria2Path', 'ytdlpPath', 'afterProgram', 'afterArgs', 'webhookUrl', 'proxyProfile', 'exitClean']);

// Import (AU-08): a backup may come from someone else, so it brings only preferences, plus a protection setting when the
// file's value is the stricter one. Proxy, DNS, folders, site permissions and exceptions, sign-ins, what runs after
// downloads and what NovaDM opens to other programs never come in.
const PREFERENCES = new Set(['theme', 'searchEngine', 'homepage', 'restoreTabs', 'connections', 'maxActive', 'speedLimitKBps',
  'retries', 'retryDelaySec', 'timeoutSec', 'minSplitKB', 'downloadTransport', 'autoResume', 'notifyOnComplete', 'queues',
  'closeToTray', 'preventSleep', 'extractArchives', 'deleteAfterExtract', 'categoryRules', 'accent', 'uiScale',
  'showBookmarksBar', 'discardTabsAfter', 'memorySaver', 'addonRemindOff', 'torrentAskFiles', 'torrentSeedRatio',
  'torrentSeedMinutes', 'torrentUploadKBps', 'clipboardWatch', 'clipboardExtensions', 'pageTitleNames', 'convertTsToMp4',
  'ytdlpAuto', 'minMediaKB', 'myFilters']);
// Protections, each as its values from loosest to strictest.
const ONOFF = [false, true];
const PROTECTIONS = {
  markOfTheWeb: ONOFF, phishingCheck: ONOFF, breachCheck: ONOFF, updateCheck: ONOFF, adblock: ONOFF, httpsUpgrade: ONOFF,
  debounceLinks: ONOFF, stripTrackingParams: ONOFF, deAmp: ONOFF, blockThirdPartyCookies: ONOFF, secureDnsStrict: ONOFF,
  clearCookiesOnExit: ONOFF, clearCacheOnExit: ONOFF, clearHistoryOnExit: ONOFF, skipEditor: [true, false],
  scanDownloads: ['off', 'programs', 'all'], fingerprinting: ['off', 'standard', 'strict'],
  securityLevel: ['standard', 'safer', 'safest'], popupMode: ['allow', 'ask', 'block'],
};

const PLAIN_OPTIONS = /^~?(third-party|3p|first-party|1p|script|image|stylesheet|css|xmlhttprequest|xhr|subdocument|frame|media|font|object|websocket|ping|other|popup|document|doc|all|important|match-case|(domain|from)=[\w.~|*-]+)$/i;
function plainFilter(line) {
  const l = line.trim();
  if (!l || l.startsWith('!')) return true;
  if (l.startsWith('@@')) return false;
  const hash = /#[@?$%^+]*#/.exec(l);
  // The ad blocker itself says which kind it is: "##" can also stand in an address or an option.
  const filter = parseFilter(l);
  if (!filter) return false;
  if (filter.isCosmeticFilter()) return !!hash && hash[0] === '##' && !/^(\+js|\^)/.test(l.slice(hash.index + 2)) && !/[{}\\]|:(style|remove)/i.test(l.slice(hash.index + 2));
  if (/#[@?$%]/.test(l)) return false;
  const at = l.indexOf('$'); // a second one, or an escaped one, could hide options from this check
  return at < 0 || l.slice(at + 1).split(',').every((o) => PLAIN_OPTIONS.test(o.trim()));
}

function importable(k, v, current) {
  if (k === 'categoryRules') return { ok: Array.isArray(v), v: Array.isArray(v) ? v.filter((r) => r && typeof r === 'object').map(({ folder, ...r }) => r) : v };
  // Filters can also run code in pages, change what a server sends or turn Guard off for a site: only plain rules that
  // block an address or hide a part of a page come in.
  if (k === 'myFilters') return { ok: typeof v === 'string', v: String(v).split('\n').filter(plainFilter).join('\n') };
  if (PREFERENCES.has(k)) return { ok: true, v };
  const order = PROTECTIONS[k];
  return { ok: !!order && order.indexOf(v) > order.indexOf(current) && order.indexOf(current) >= 0, v };
}

function exportData({ settings, downloads, version, includeSettings = true, includeDownloads = true }) {
  const out = { app: 'NovaDM', format: 1, version, exportedAt: new Date().toISOString() };
  if (includeSettings) {
    out.settings = {};
    for (const [k, v] of Object.entries(settings.data)) if (!SECRET_SETTINGS.has(k) && !MACHINE_SETTINGS.has(k)) out.settings[k] = v;
    // Site sign-in passwords are encrypted for this PC only: not exported.
    if (Array.isArray(out.settings.siteSettings)) out.settings.siteSettings = out.settings.siteSettings.map(({ passEnc, ...s }) => s);
    if (Array.isArray(out.settings.proxyProfiles)) out.settings.proxyProfiles = out.settings.proxyProfiles.map(({ passEnc, ...p }) => p);
  }
  if (includeDownloads) {
    out.downloads = [...downloads.records.values()].filter((r) => !r.incognito && r.kind !== 'convert').map((r) => ({
      kind: r.kind, name: r.name, savePath: r.savePath, sources: r.sources, playlistUrl: r.playlistUrl, mirrors: r.mirrors,
      headers: stripCookies(r.headers), pageUrl: r.pageUrl, category: r.category, state: r.state === 'done' ? 'done' : 'paused',
      size: r.size, addedAt: r.addedAt, completedAt: r.completedAt, meta: r.meta, queue: r.queue, separateAudio: r.separateAudio,
      magnet: r.magnet, torrentData: r.torrentData, selectFiles: r.selectFiles, expectedHash: r.expectedHash,
      mergeSource: r.mergeSource ? { ...r.mergeSource, tracks: (r.mergeSource.tracks || []).map((t) => ({ ...t, headers: stripCookies(t.headers) })) } : null,
    }));
  }
  return out;
}

// Sign-ins (cookies, authorization, proxy-authorization) belong to this PC: not carried in a backup file.
const stripCookies = (h) => withoutSignIn(h) || {};

/** Apply a backup. Returns { settings: n, added: n, skipped: n }. */
function importData(data, { settings, downloads, applySettings = true, addDownloads = true }) {
  if (!data || data.app !== 'NovaDM' || data.format !== 1) throw new Error('This is not a NovaDM export file');
  const res = { settings: 0, added: 0, skipped: 0 };
  if (applySettings && data.settings && typeof data.settings === 'object') {
    const patch = {};
    const current = (k) => (typeof settings.get === 'function' ? settings.get(k) : (settings.data || {})[k]);
    for (const [k, v] of Object.entries(data.settings)) {
      const r = importable(k, v, current(k));
      if (r.ok) patch[k] = r.v;
    }
    res.settings = Object.keys(settings.set(patch)).length;
  }
  if (addDownloads && Array.isArray(data.downloads)) {
    const known = new Set([...downloads.records.values()].map((r) => keyOf(r)));
    for (const d of data.downloads) {
      if (!d || !['http', 'hls', 'dash', 'merge', 'torrent'].includes(d.kind) || keyOf(d) === '|' || known.has(keyOf(d))) { res.skipped++; continue; }
      downloads.importRecord(d);
      known.add(keyOf(d));
      res.added++;
    }
  }
  return res;
}

function keyOf(r) {
  const src = r.kind === 'torrent' ? (r.magnet || '') : r.kind === 'hls' || r.kind === 'dash' ? (r.playlistUrl || '') : ((r.sources || [])[0] || '');
  return `${src}|${r.savePath || ''}`;
}

module.exports = { exportData, importData };
