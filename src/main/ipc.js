'use strict';
const fs = require('fs');
const path = require('path');
const { app, ipcMain, shell, dialog } = require('electron');
const { isUiUrl } = require('./app-scheme');
const { siteOf, extractLinks, expandPattern } = require('./util');
const grabber = require('./grabber');
const { copyText } = require('./clipboard-watch');
const { specFromUrl } = require('./add-flow');
const { toggleSite } = require('./hardening');
const { parseCurl } = require('./curl');
const { exportData, importData } = require('./backup');
const { nextStart, normalizeQueues } = require('./scheduler');
const { STORE_URL } = require('./extensions');
const diagnostics = require('./diagnostics');
const { siteFor } = require('./site-search');
const updates = require('./updates');
const addonUpdates = require('./addon-updates');
const addonVulns = require('./addon-vulns');
const { canAutoUpdate, createUpdater } = require('./updater');
const net = require('./net');
const privateSites = require('./private-sites');
const { addonHandlers } = require('./addons-ipc');
const { togglePictureInPicture } = require('./pip');

const GRAB_CATEGORY = { image: 'images', video: 'video', audio: 'music', document: 'documents', archive: 'archives', program: 'programs' };

let ytdlpChoices = null;
let update = null; // { version, url } when GitHub has a newer NovaDM; + { auto, phase, percent } when it updates itself

// Add-ons shown with a warning on the menu button while missing (until installed or "Don't remind me").
const ADDONS = [
  { id: 'ytdlp', name: 'yt-dlp', why: 'Finds videos on more sites' },
  { id: 'ffmpeg', name: 'FFmpeg', why: 'Joins and repairs videos' },
  { id: 'aria2', name: 'aria2', why: 'Downloads torrents' },
];

// yt-dlp results per page (and private or not, since the cookies differ): a pending promise, then
// { ok, title, duration, choices } or { ok: false, error }. The last 20 pages are kept.
const ytdlpFound = new Map();
const YOUTUBE_VIDEO = /^https:\/\/((www|m)\.)?youtube\.com\/(watch\?|shorts\/)|^https:\/\/youtu\.be\//i;
const ytdlpKey = (tab) => `${tab.incognito ? 'p' : 'n'} ${tab.url}`;
// Only NovaDM's own toolbar, panels and internal pages, never a web page (even if one of those views navigated).
// NovaDM's own pages (app://ui/…, SEC-108), and only their top frame: a page can't be framed, but don't rely on it.
const fromUi = (e) => !!(e && e.senderFrame && !e.senderFrame.parent && isUiUrl(e.senderFrame.url));
// What an internal page (novadm://downloads, settings …) may call.
const INTERNAL = /^(downloads|extensions|ffmpeg|torrents|integration|ytdlp|siteext|history|bookmarks|reader|phishing|cert|about|update|profile)\.[A-Za-z]+$/;

// The private window closed: what yt-dlp found for its pages goes with it.
function forgetPrivate() {
  for (const k of [...ytdlpFound.keys()]) if (k.startsWith('p ')) ytdlpFound.delete(k);
  if (ytdlpChoices && ytdlpChoices.incognito) ytdlpChoices = null;
}

function registerIpc(ctx) {
  const { getManagers, setPanel, sendUI, sendMediaState, downloadItem, reviewBlockedPopup, getPendingPermission, clearPendingPermission, noticeSize, noticeAct, showShortcutList, inSenderCtx = (_s, fn) => fn(), prepareQuit } = ctx;

  function ytdlpLookup(tab) {
    const key = ytdlpKey(tab);
    const hit = ytdlpFound.get(key);
    if (hit && (hit.then || hit.ok)) return Promise.resolve(hit); // a failed lookup is tried again
    const { browser, ytdlp } = getManagers();
    const p = (async () => {
      try {
        const ses = tab.incognito ? browser.incognitoSession : browser.normalSession;
        const cookies = await ses.cookies.get({ url: tab.url });
        return { ok: true, ...(await ytdlp.find(tab.url, { cookies, referer: tab.url })) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    })().then((r) => { ytdlpFound.set(key, r); return r; });
    ytdlpFound.delete(key);
    ytdlpFound.set(key, p);
    while (ytdlpFound.size > 20) ytdlpFound.delete(ytdlpFound.keys().next().value);
    return p;
  }
  // What the panel gets: labels only; the choices stay here and the panel answers with a number.
  function ytdlpAnswer(tab, r) {
    if (!r.ok) return { ok: false, error: r.error };
    ytdlpChoices = { tabId: tab.id, incognito: tab.incognito, list: r.choices };
    return { ok: true, title: r.title, duration: r.duration, choices: r.choices.map((c) => c.label) };
  }

  const handlers = {
    ...addonHandlers(getManagers, dialog), // Settings → Add-ons: yt-dlp, FFmpeg, aria2
    // ---- window ----
    'window.minimize': () => getManagers().win.minimize(),
    'window.maximizeToggle': () => { const w = getManagers().win; w.isMaximized() ? w.unmaximize() : w.maximize(); return w.isMaximized(); },
    'window.close': () => getManagers().win.close(),

    // ---- tabs / navigation ----
    'tabs.list': () => { const b = getManagers().browser; return { tabs: b.order.map((id) => b.serializeTab(b.tabs.get(id))).filter(Boolean), activeId: b.activeId }; },
    // From a private window's toolbar (the + button, Alt+Enter) the call runs in that window's context: a private tab.
    'tabs.new': (a = {}) => { const b = getManagers().browser; return a.incognito || b.cur === 'private' ? b.createTab({ url: a.url, incognito: true }) : b.openPage(a.url); },
    'tabs.select': (a) => getManagers().browser.selectTab(a.id),
    'tabs.close': (a) => getManagers().browser.closeTab(a.id),
    'nav.go': (a) => getManagers().browser.navigate(a.tabId, a.input),
    'nav.back': (a) => getManagers().browser.back(a && a.tabId),
    'nav.forward': (a) => getManagers().browser.forward(a && a.tabId),
    'nav.reload': (a) => getManagers().browser.reload(a && a.tabId),

    // ---- panels ----
    'shortcuts.show': () => showShortcutList(),
    // The page's size: in, out or reset, then what it is now (percent).
    'page.zoom': (a) => {
      const b = getManagers().browser; const tab = b.activeTab();
      if (tab && tab.wc && /^(in|out|reset)$/.test(a.to || '')) b.zoom(tab, `zoom-${a.to}`);
      return tab ? b.serializeTab(tab).zoom : 100;
    },
    'notice.size': (a) => noticeSize(a.height),
    'notice.act': (a) => noticeAct(a.id, a.action),
    'panel.open': (a) => { getManagers().addFlow.dismiss(); setPanel(true); sendUI('open-panel', { name: a.name, anchor: a.anchor }); if (a.name === 'media') sendMediaState(); if (a.name === 'downloads') pushDownloads(); if (a.name === 'shields') pushShields(); },
    'panel.close': () => {
      // Closing a permission prompt without answering counts as "Block" (in its own window only).
      const p = getPendingPermission();
      if (p && p.info.win === getManagers().browser.cur) { try { p.cb(false); } catch {} clearPendingPermission(); }
      getManagers().addFlow.dismiss();
      // Closing the "when all downloads finish" countdown cancels it.
      if (getManagers().background) getManagers().background.cancelCountdown();
      setPanel(false);
      sendUI('close-panel', {});
    },

    // ---- media ----
    'media.download': (a) => { const b = getManagers().browser; return downloadItem(b.activeId, a.id, a.variantUrl); },
    'media.downloadAll': () => {
      const b = getManagers().browser; const m = getManagers().media; const out = [];
      for (const it of m.list(b.activeId).items) if (it.kind !== 'subtitle' && it.encryption !== 'drm') out.push(downloadItem(b.activeId, it.id));
      return { ok: true, count: out.filter((o) => o.ok).length };
    },
    // yt-dlp add-on: what it finds on the page in the active tab; the choices stay here, the panel
    // only gets their labels and answers with a number.
    'media.ytdlpFind': async () => {
      const tab = getManagers().browser.activeTab();
      if (!tab || !/^https?:/i.test(tab.url || '')) return { ok: false, error: 'Open a web page first' };
      return ytdlpAnswer(tab, await ytdlpLookup(tab));
    },
    // Called with every media state: on a YouTube video page, yt-dlp is asked in the background
    // (once per video) so its choices are ready in Detected media without "Find with yt-dlp".
    'media.ytdlpAuto': () => {
      const { browser, ytdlp, settings } = getManagers();
      const tab = browser.activeTab();
      if (!tab || !YOUTUBE_VIDEO.test(tab.url || '') || settings.get('ytdlpAuto') === false || !ytdlp.available()) return null;
      const hit = ytdlpFound.get(ytdlpKey(tab));
      if (!hit) { ytdlpLookup(tab).then(() => sendMediaState()); return null; }
      return hit.then ? null : ytdlpAnswer(tab, hit); // still looking: nothing to show yet
    },
    'media.ytdlpDownload': (a) => {
      const c = ytdlpChoices && ytdlpChoices.list[a.index];
      if (!c) return { ok: false };
      return getManagers().addFlow.request({ ...c.spec, tabId: ytdlpChoices.tabId, incognito: ytdlpChoices.incognito }, { origin: 'media' });
    },
    'media.pip': () => { const tab = getManagers().browser.activeTab(); return tab ? togglePictureInPicture(tab.wc) : 'none'; },
    'media.report': async () => {
      const { browser, media, win } = getManagers();
      const text = media.report(browser.activeId, { version: app.getVersion() });
      const r = await dialog.showSaveDialog(win, { title: 'Save a report', defaultPath: path.join(app.getPath('downloads'), 'NovaDM-video-report.txt'), filters: [{ name: 'Text', extensions: ['txt'] }] });
      if (r.canceled || !r.filePath) return { ok: false };
      try { fs.writeFileSync(r.filePath, text, 'utf8'); } catch (e) { return { ok: false, error: e.message }; }
      if (/\.txt$/i.test(r.filePath)) shell.openPath(r.filePath); else shell.showItemInFolder(r.filePath); // opened to read before sending; never run as another kind of file
      return { ok: true };
    },
    'media.clear': () => { const b = getManagers().browser; getManagers().media.clear(b.activeId); sendMediaState(); },
    'media.remove': (a) => { const b = getManagers().browser; getManagers().media.remove(b.activeId, a.id); sendMediaState(); },

    // ---- downloads ----
    'downloads.list': () => ({ list: getManagers().downloads.list(), summary: getManagers().downloads.activeSummary() }),
    'downloads.pause': (a) => getManagers().downloads.pause(a.id),
    'downloads.resume': (a) => getManagers().downloads.resume(a.id),
    'downloads.stopRecording': (a) => getManagers().downloads.stopRecording(a.id),
    'downloads.convert': (a) => {
      try { const r = getManagers().downloads.convert(a.id, a.action); return { ok: true, id: r.id }; } catch (e) { return { ok: false, error: e.message, code: e.code }; }
    },

    // ---- site extensions ----
    'siteext.list': () => getManagers().siteExt.list(),
    'siteext.setEnabled': (a) => { getManagers().siteExt.setEnabled(a.id, !!a.enabled); return getManagers().siteExt.list(); },
    'siteext.remove': (a) => { getManagers().siteExt.remove(a.id); return getManagers().siteExt.list(); },
    'siteext.installFolder': async () => {
      const { win, siteExt } = getManagers();
      const r = await dialog.showOpenDialog(win, { title: 'Choose the extension folder', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      try { return await siteExt.installFromFolder(r.filePaths[0]); } catch (e) { return { ok: false, error: e.message }; }
    },
    'siteext.installGitHub': async (a) => {
      const { siteExt, toolDownloadFn } = getManagers();
      try { return await siteExt.installFromGitHub(a.url, toolDownloadFn()); } catch (e) { return { ok: false, error: e.message }; }
    },

    // ---- integration (local API, browser extension) ----
    'integration.status': () => {
      const { settings, getApiStatus } = getManagers();
      const st = getApiStatus();
      const extDir = app.isPackaged ? path.join(process.resourcesPath, 'browser-extension') : path.join(app.getAppPath(), 'browser-extension');
      return { enabled: !!settings.get('apiEnabled'), running: !!st.running, port: st.port || settings.get('apiPort'), error: st.error || '', key: settings.get('apiEnabled') ? getManagers().api.key() : '', extensionFolder: extDir };
    },
    'integration.newKey': async () => { await getManagers().api.newKey(); return { ok: true }; },
    'integration.copyKey': () => { copyText(getManagers().api.key()); return { ok: true }; },
    'integration.openExtensionFolder': () => {
      shell.openPath(app.isPackaged ? path.join(process.resourcesPath, 'browser-extension') : path.join(app.getAppPath(), 'browser-extension'));
    },

    // ---- torrents ----
    'downloads.openTorrent': async () => {
      const { win, addFlow } = getManagers();
      const r = await dialog.showOpenDialog(win, { title: 'Open a torrent file', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Torrent files', extensions: ['torrent'] }] });
      if (r.canceled) return { ok: false };
      try { for (const f of r.filePaths) addFlow.requestTorrentFile(fs.readFileSync(f), { origin: 'manual' }); } catch (e) { return { ok: false, error: `Could not open the torrent file: ${e.message}` }; }
      return { ok: true };
    },
    'downloads.stopSeeding': async (a) => { await getManagers().downloads.stopSeeding(a.id); return { ok: true }; },

    'downloads.cancel': (a) => getManagers().downloads.cancel(a.id, a.deleteFile !== false),
    'downloads.remove': (a) => getManagers().downloads.remove(a.id),
    'downloads.clearCompleted': () => getManagers().downloads.clearCompleted(),
    'downloads.pauseAll': () => getManagers().downloads.pauseAll(),
    'downloads.resumeAll': () => getManagers().downloads.resumeAll(),
    'downloads.redownload': (a) => { const r = getManagers().downloads.redownload(a.id); return { ok: !!r }; },
    'downloads.properties': (a) => getManagers().downloads.properties(a.id),
    'downloads.checksum': async (a) => ({ algo: a.algo, hash: await getManagers().downloads.checksum(a.id, a.algo) }),
    'downloads.openPage': (a) => { const r = getManagers().downloads.get(a.id); if (r && /^https?:/i.test(r.pageUrl || '')) getManagers().browser.createTab({ url: r.pageUrl, incognito: !!r.incognito }); },
    'downloads.copyLink': (a) => {
      const r = getManagers().downloads.get(a.id);
      if (r) copyText(a.which === 'page' ? (r.pageUrl || '') : (r.kind === 'hls' || r.kind === 'dash' ? r.playlistUrl : (r.sources[0] || '')));
    },
    'downloads.openFolder': () => shell.openPath(getManagers().settings.get('downloadDir')),
    // `open`: show this download's properties, or its refresh or delete question (asked for in the toolbar panel).
    'downloads.openPageTab': (a) => getManagers().browser.openInternal('downloads' + (a && a.id && /^(properties|refresh|delete)$/.test(a.open) ? `?${a.open}=${encodeURIComponent(a.id)}` : '')),
    'downloads.openAddons': () => getManagers().browser.openInternal('settings?section=addons'),
    'downloads.openFile': (a) => {
      const r = getManagers().downloads.get(a.id);
      if (!r) return;
      // A threat or a checksum mismatch, or a scan or check still running, is shown in its folder, never opened.
      const unsafe = ['threat', 'scanning'].includes(r.scan) || ['mismatch', 'checking'].includes(r.verify);
      if (unsafe) shell.showItemInFolder(r.savePath); else shell.openPath(r.savePath);
    },
    'downloads.showInFolder': (a) => { const r = getManagers().downloads.get(a.id); if (r) shell.showItemInFolder(r.state === 'done' ? r.savePath : r.savePath + '.part'); },
    // One link, several (pasted list), a batch pattern like img[001-100].jpg, or a cURL command
    // ("Copy as cURL" in a browser's developer tools: the same request, headers and cookies).
    'downloads.addUrl': async (a) => {
      const text = String(a.url || '').trim();
      if (/^curl(\.exe)?\s/i.test(text)) {
        try {
          const c = parseCurl(text);
          const spec = specFromUrl(c.url, { pageUrl: c.headers.referer || '' });
          spec.headers = { ...c.headers };
          return getManagers().addFlow.request(spec, { origin: 'manual' });
        } catch (e) { return { ok: false, error: e.message }; }
      }
      const links = extractLinks(text, 1000).flatMap((u) => expandPattern(u, 5000));
      if (!links.length) return { ok: false, error: 'Enter a http(s) link' };
      return getManagers().addFlow.requestLinks(links, { origin: 'manual' });
    },
    'downloads.extract': async (a) => getManagers().downloads.extract(a.id),
    'downloads.export': async () => {
      const { win, settings, downloads } = getManagers();
      const r = await dialog.showSaveDialog(win, { title: 'Export downloads and settings', defaultPath: `NovaDM backup ${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'NovaDM backup', extensions: ['json'] }] });
      if (r.canceled || !r.filePath) return { ok: false };
      const data = exportData({ settings, downloads, version: app.getVersion() });
      try { fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2)); } catch (e) { return { ok: false, error: `The backup was not saved: ${e.message}` }; }
      return { ok: true, downloads: data.downloads.length };
    },
    'downloads.import': async () => {
      const { win, settings, downloads } = getManagers();
      const r = await dialog.showOpenDialog(win, { title: 'Import downloads and settings', properties: ['openFile'], filters: [{ name: 'NovaDM backup', extensions: ['json'] }] });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      try {
        const data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
        return { ok: true, ...importData(data, { settings, downloads }) };
      } catch (e) { return { ok: false, error: e.message }; }
    },
    'downloads.setSpeedLimit': (a) => { getManagers().downloads.setSpeedLimit(a.id, a.kbps); return { ok: true }; },
    'downloads.refreshFromPage': (a) => getManagers().addFlow.refreshFromPage(a.id),
    'downloads.refreshLink': async (a) => {
      try { await getManagers().downloads.refreshLink(a.id, String(a.url || '').trim()); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    },

    // Free space where files go (or in `dir`): shown before a download starts and at the foot of the Downloads page.
    'downloads.freeSpace': async (a) => {
      const dir = String(a.dir || getManagers().settings.get('downloadDir'));
      let d = dir;
      while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d); // a folder that isn't made yet: its drive
      try { const st = await fs.promises.statfs(d); return { dir, free: Number(st.bavail) * Number(st.bsize) }; } catch { return { dir, free: 0 }; }
    },
    // "Not enough disk space": the same download again, in a folder on another drive. Only before anything was saved.
    'downloads.changeFolder': async (a) => {
      const { addFlow, downloads } = getManagers();
      const r = downloads.get(a.id);
      if (!r || r.received > 0) return { ok: false };
      const dir = await addFlow.chooseFolder(path.dirname(r.savePath));
      if (!dir) return { ok: false };
      downloads.redownload(a.id, dir); downloads.cancel(a.id, true);
      return { ok: true };
    },

    // ---- queues and scheduling ----
    'downloads.queues': () => {
      const { downloads, settings } = getManagers();
      return {
        queues: downloads.queues().map((q) => {
          const next = q.schedule && q.schedule.enabled ? nextStart(q.schedule) : null;
          return { ...q, next: next ? next.getTime() : 0, active: downloads.queueActive(q.id) };
        }),
        afterAllDone: settings.get('afterAllDone') || 'nothing', maxActive: settings.get('maxActive'),
      };
    },
    'downloads.saveQueues': (a) => {
      const queues = normalizeQueues(a.queues);
      const { downloads, settings, scheduler } = getManagers();
      // Downloads in a deleted queue move to Main.
      const ids = new Set(queues.map((q) => q.id));
      for (const r of downloads.records.values()) if (!ids.has(r.queue || 'main')) downloads.setQueue(r.id, 'main');
      settings.set({ queues });
      if (scheduler) scheduler.tick();
      return { ok: true, queues };
    },
    'downloads.setQueue': (a) => { getManagers().downloads.setQueue(a.id, a.queue); return { ok: true }; },
    'downloads.startQueue': (a) => { getManagers().downloads.startQueue(a.queue); return { ok: true }; },
    'downloads.stopQueue': (a) => { getManagers().downloads.stopQueue(a.queue); return { ok: true }; },
    'downloads.setAfterAllDone': (a) => { getManagers().settings.set({ afterAllDone: ['nothing', 'exit', 'sleep', 'shutdown'].includes(a.action) ? a.action : 'nothing' }); return { ok: true }; },
    'afterdone.cancel': () => { const b = getManagers().background; if (b) b.cancelCountdown(); getManagers().settings.set({ afterAllDone: 'nothing' }); setPanel(false); sendUI('close-panel', {}); },
    'afterdone.now': () => { const b = getManagers().background; if (b) b.runAction(true); },

    // ---- new download dialog ----
    'add.respond': (a) => getManagers().addFlow.respond(a),
    'add.chooseFolder': async (a) => ({ folder: await getManagers().addFlow.chooseFolder(a.current) }),

    // ---- content grabber ----
    'grab.scan': async (a) => {
      const { browser, media } = getManagers();
      const tabs = a.allTabs ? browser.order.map((id) => browser.tabs.get(id)) : [browser.activeTab()];
      const items = [];
      const seen = new Set();
      let title = '';
      for (const tab of tabs.filter(Boolean)) {
        if (tab.incognito && a.allTabs && tab.id !== browser.activeId) continue;
        let res;
        try { res = await grabber.scanTab(tab, { autoScroll: !!a.autoScroll }); } catch { continue; }
        if (tab.id === browser.activeId) title = res.title;
        const priv = !!tab.incognito; // downloads and previews then use the private session
        for (const it of res.items) if (!seen.has(it.url)) { seen.add(it.url); items.push({ ...it, private: priv }); }
        // Direct video/audio files the sniffer saw on this tab (streams stay in the media panel).
        for (const m of media.list(tab.id).items) {
          if ((m.kind === 'video' || m.kind === 'audio') && !seen.has(m.url)) {
            seen.add(m.url);
            items.push({ url: m.url, kind: m.kind, name: m.name, alt: '', w: 0, h: 0, size: m.size, from: 'network', pageUrl: res.url, pageTitle: res.title, tabId: tab.id, private: priv });
          }
        }
      }
      return { title, items };
    },
    'grab.download': (a) => {
      const { downloads, browser } = getManagers();
      let n = 0;
      for (const it of a.items || []) {
        if (!/^https?:\/\//i.test(it.url || '')) continue;
        downloads.add({
          kind: 'http', url: it.url, sources: [it.url], name: '',
          headers: { referer: net.refererFor(it.pageUrl, it.url) }, pageUrl: it.pageUrl || '',
          category: GRAB_CATEGORY[it.kind] || 'other',
          subdir: a.subfolder ? (it.pageTitle || siteOf(it.pageUrl) || 'Page') : undefined,
          incognito: !!it.private || !!(browser.tabs.get(it.tabId) || {}).incognito,
        });
        n++;
      }
      return { ok: true, count: n };
    },

    // ---- Chrome extensions ----
    'extensions.list': () => ({ ready: getManagers().extensions.ready, list: getManagers().extensions.list() }),
    'extensions.remove': async (a) => { await getManagers().extensions.remove(a.id); return { ok: true }; },
    'extensions.options': (a) => {
      const url = getManagers().extensions.optionsUrl(String(a.id || ''));
      if (!url) return { ok: false };
      getManagers().browser.createTab({ url });
      return { ok: true };
    },
    'extensions.openStore': () => getManagers().browser.createTab({ url: STORE_URL }),

    // ---- shields (adblock) ----
    'shields.state': () => shieldsState(),
    'shields.toggleSite': () => { const b = getManagers().browser; const t = b.activeTab(); if (t) { const on = getManagers().adblock.isWhitelisted(t.url, t.incognito); getManagers().adblock.setSiteEnabled(t.url, on, t.incognito); b.reload(t.id); } setTimeout(pushShields, 200); },
    'shields.toggleHardening': () => { const b = getManagers().browser; const t = b.activeTab(); if (t) { toggleSite(getManagers().settings, t.url, t.incognito); b.reload(t.id); } setTimeout(pushShields, 200); },
    // The Guard panel's "always block pop-ups on this site" (and back to asking / the general setting).
    'shields.toggleForget': () => { const t = getManagers().browser.activeTab(); const st = getManagers().settings; const site = t && !t.incognito && /^https?:/i.test(t.url || '') ? siteOf(t.url) : ''; /* a private window's site is never written to disk */ if (site) { const l = new Set(st.get('forgetSites') || []); if (l.has(site)) l.delete(site); else l.add(site); st.set({ forgetSites: [...l] }); } pushShields(); },
    'shields.togglePopupBlock': () => { const t = getManagers().browser.activeTab(); const p = getManagers().popup; if (t) p.blockSite(t.url, !p.siteBlocked(t.url, t.incognito), t.incognito); /* private: in memory only (AU-12) */ setTimeout(pushShields, 100); },
    'shields.setProfile': (a) => { const { settings } = getManagers(); const id = String(a.id || ''); if (!id || (settings.get('proxyProfiles') || []).some((p) => p.id === id)) settings.set({ proxyProfile: id }); setTimeout(pushShields, 100); return { ok: true }; },
    // REQ-314: only when the user presses Check; through the normal browsing session, so the active route.
    'shields.checkRoute': () => {
      const { browser, settings } = getManagers();
      return require('./country').checkRoute({
        fetchFn: (u) => require('./net').fetchText(u, { session: browser.normalSession, cookies: false, timeoutMs: 15000 }).then((r) => ({ text: async () => r.text })), // signs in to the proxy
        profile: require('./country').activeProfile(settings),
        webrtcPolicy: browser.webrtcPolicy,
        realTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        realLang: require('electron').app.getLocale(),
      });
    },

    // ---- pop-up guard responses ----
    'popup.respond': (a) => {
      const b = getManagers().browser;
      // "Remember my choice": always allow this site's pop-ups, or always block them (without asking again).
      const priv = !!a.incognito; // the asking tab's window: a private one keeps the answer in memory (AU-12)
      if (a.always && a.pageUrl) { if (a.allow) getManagers().popup.allowSite(a.pageUrl, true, priv); else getManagers().popup.blockSite(a.pageUrl, true, priv); }
      const load = b.takePost(a.url);
      if (a.allow && /^https?:/.test(a.url || '')) b.createTab({ url: a.url, incognito: priv, load });
    },
    'popup.review': () => reviewBlockedPopup(),

    // ---- permissions ----
    'permission.respond': (a) => {
      const p = getPendingPermission();
      if (!p || a.ask !== p.info.ask) return; // an answer to an older question never counts for a newer one
      const grant = !!a.allow;
      if (a.remember) getManagers().browser.setPermission(p.info.origin, p.info.permission, grant ? 'granted' : 'denied', !!p.info.incognito);
      try { p.cb(grant); } catch {}
      clearPendingPermission();
    },

    // ---- settings ----
    'settings.get': () => getManagers().settings.all(),

    // ---- add-on reminders, "Report a problem", address bar site search ----
    'addons.state': () => addonState(),
    'addons.dismiss': (a) => {
      const { settings } = getManagers();
      if (ADDONS.some((x) => x.id === a.id)) settings.set({ addonRemindOff: [...new Set([...(settings.get('addonRemindOff') || []), a.id])] });
      pushAddons();
    },
    'diagnostics.report': () => diagnostics.report({ app, ...getManagers(), update }),
    'diagnostics.save': async () => {
      const m = getManagers();
      const text = await handlers['diagnostics.report']();
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const r = await dialog.showSaveDialog(m.win, { title: 'Save problem report', defaultPath: path.join(app.getPath('downloads'), `NovaDM-report-${stamp}.txt`), filters: [{ name: 'Text', extensions: ['txt'] }] });
      if (r.canceled || !r.filePath) return { ok: false };
      try { fs.writeFileSync(r.filePath, text, 'utf8'); } catch (e) {
        // Called from the menu, which closes: say it here.
        dialog.showMessageBox(m.win, { type: 'error', title: 'Report a problem', message: 'The report was not saved', detail: e.message });
        return { ok: false, error: e.message };
      }
      shell.openPath(r.filePath); // opened so it can be read before it is shared
      return { ok: true, path: r.filePath };
    },
    'omni.site': (a) => siteFor(a.q),
    'update.open': () => { if (update) getManagers().browser.createTab({ url: update.url }); },
    'update.install': () => auto && auto.install(), // resolves once NovaDM has closed down and the installer started
    'update.later': () => { if (update) getManagers().settings.set({ updateDismissed: update.version }); pushAddons(); },
    // "Go back" on the deceptive-site warning: the last page before it (the blocked load left its own entries).
    'phishing.back': (a) => {
      const t = getManagers().browser.activeTab();
      if (!t || !t.wc) return;
      const nh = t.wc.navigationHistory;
      for (let i = nh.getActiveIndex() - 1; i >= 0; i--) {
        const u = nh.getEntryAtIndex(i).url;
        if (u !== a.url && !/^(?:chrome-error:|.*\/ui\/error\.html)/i.test(u)) return nh.goToIndex(i);
      }
      getManagers().browser.navigate(t.id, 'novadm://newtab');
    },
    // "Proceed to <site> (unsafe)" on the certificate warning (error.html): that certificate, until NovaDM closes.
    'cert.proceed': (a) => {
      const { browser } = getManagers();
      const t = browser.activeTab();
      if (!t || !/^https:\/\//i.test(String(a.url || '')) || !browser.allowCert(t, a.url)) return { ok: false };
      browser.navigate(t.id, a.url);
      return { ok: true };
    },
    // "Continue anyway" on the deceptive-site warning (error.html): this site, until NovaDM closes.
    'phishing.allow': (a) => {
      const { adblock, browser } = getManagers();
      if (!/^https?:\/\//i.test(String(a.url || ''))) return { ok: false };
      adblock.allowPhishing(a.url);
      const t = browser.activeTab();
      if (t) browser.navigate(t.id, a.url);
      return { ok: true };
    },

    // "Browse from your connection" on the proxy-down page (SEC-111): the profile goes off, the page loads again.
    'profile.off': (a) => {
      const { settings, browser } = getManagers();
      settings.set({ proxyProfile: '' });
      const t = browser.activeTab();
      if (t && /^https?:\/\//i.test(String(a.url || ''))) setTimeout(() => browser.navigate(t.id, a.url), 300); // after the proxy change
      return { ok: true };
    },

    // ---- misc ----
  };

  function addonState() {
    const m = getManagers();
    const off = m.settings.get('addonRemindOff') || [];
    const has = { ytdlp: () => m.ytdlp.exe(), ffmpeg: () => m.ffmpeg.exe(), aria2: () => m.aria2.exe() || m.aria2.external };
    const showUpdate = update && m.settings.get('updateDismissed') !== update.version;
    return { missing: ADDONS.filter((a) => !off.includes(a.id) && !has[a.id]()), update: showUpdate ? update : null, current: app.getVersion() };
  }
  function pushAddons() { sendUI('addons', addonState()); }

  // The installed NovaDM updates itself (updater.js); the portable version and runs from source get a
  // notice. NOVADM_TEST_AUTOUPDATE: self-tests from source use the self-updater too.
  // GitHub (release names, notes, checksum lists). updates.fetchOverride: set by self-tests only.
  const fetchText = async (url) => {
    if (updates.fetchOverride) return updates.fetchOverride(url);
    const headers = /^https:\/\/api\.github\.com\//.test(url) ? { accept: 'application/vnd.github+json' } : {};
    return (await net.fetchText(url, { session: require('electron').session.defaultSession, headers, timeoutMs: 15000 })).text;
  };
  // Security databases (OSV.dev, NVD) for the add-on check: JSON, GET or POST, through Chromium (proxy).
  const fetchJson = async (url, opts = {}) => {
    if (updates.fetchOverride) return JSON.parse(await updates.fetchOverride(url, opts));
    const r = await require('electron').session.defaultSession.fetch(url, {
      method: opts.method || 'GET', body: opts.body, headers: { 'content-type': 'application/json', accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
    return r.json();
  };
  // Update preview: the notes of every release since the installed one, fetched once per new version.
  let notes = null; // { version, list }
  const loadNotes = () => {
    if (!update || !update.version || (notes && notes.version === update.version)) return;
    const n = { version: update.version, list: null };
    notes = n;
    n.ready = updates.whatsNew(app.getVersion(), fetchText).then((list) => { n.list = list; pushAddons(); }).catch(() => { if (notes === n) notes = null; });
  };
  const setUpdate = (u) => { update = u; loadNotes(); pushAddons(); };
  const auto = canAutoUpdate() || (!app.isPackaged && process.env.NOVADM_TEST_AUTOUPDATE)
    ? createUpdater({ onState: (s) => setUpdate({ ...s, auto: true, url: 'https://github.com/AsuNnah/NovaDM/releases/latest' }), beforeInstall: prepareQuit })
    : null;
  // Once a day (first time 30 s after start): is there a newer NovaDM on GitHub? Off in Settings.
  // Resolves true when GitHub answered.
  const runCheck = () => {
    if (auto) return auto.check().then((r) => !!r);
    return updates.check(app.getVersion(), fetchText).then((u) => { setUpdate(u); return true; }).catch(() => false);
  };
  const checkUpdates = () => (getManagers().settings.get('updateCheck') === false ? undefined : runCheck());
  handlers['update.check'] = checkUpdates;
  // Settings → About: the installed version and where updates stand. "Check now" works even with
  // the daily check off, because the user asked for it.
  handlers['about.info'] = () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    install: !app.isPackaged ? 'from source' : process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'installed',
    auto: !!auto,
    update,
    notes: notes && notes.version === (update && update.version) ? notes.list : null,
  });
  handlers['about.keys'] = () => showShortcutList();
  handlers['about.report'] = () => handlers['diagnostics.save']();
  // Also the add-ons and Electron (addon-updates.js), checked side by side with NovaDM.
  handlers['about.check'] = async () => {
    const { ytdlp, ffmpeg, aria2 } = getManagers();
    const [checked, addons] = await Promise.all([
      runCheck(),
      addonUpdates.check({ ytdlp, ffmpeg, aria2, electron: process.versions.electron, fetchText })
        .then((items) => addonVulns.addSecurity(items, fetchJson)) // known security problems, installed and newest
        .catch(() => []),
    ]);
    if (notes && notes.ready) await notes.ready; // the update preview, when a new version was just found
    return { ...handlers['about.info'](), checked, addons };
  };
  setTimeout(checkUpdates, 30000).unref();
  setInterval(checkUpdates, 24 * 3600 * 1000).unref();
  // The warning on the menu button follows add-on changes made from Settings too.
  for (const k of Object.keys(handlers).filter((m) => /^(ffmpeg|ytdlp|torrents)\.(install|uninstall|choose)$/.test(m))) {
    const f = handlers[k];
    handlers[k] = async (a) => { try { return await f(a); } finally { pushAddons(); } };
  }

  function shieldsState() {
    const { browser, adblock, settings } = getManagers();
    const t = browser.activeTab();
    return {
      global: !!settings.get('adblock'),
      siteEnabled: t ? !adblock.isWhitelisted(t.url, t.incognito) : true,
      site: t ? siteOf(t.url) : '',
      count: t ? adblock.count(t.wcId) : 0,
      protection: t && /^https?:/i.test(t.url || '') ? { siteOn: !privateSites.listHas(settings, 'hardeningOff', siteOf(t.url), t.incognito), level: settings.get('securityLevel'), fingerprinting: settings.get('fingerprinting') } : null,
      popups: t && /^https?:/i.test(t.url || '') ? (getManagers().popup.siteBlocked(t.url, t.incognito) ? 'blocked' : getManagers().popup.siteAllowed(t.url, t.incognito) ? 'allowed' : 'default') : null,
      ready: adblock.ready,
      forget: t && !t.incognito && /^https?:/i.test(t.url || '') ? (settings.get('forgetSites') || []).includes(siteOf(t.url)) : null, // REQ-309
      dnsFallback: !!getManagers().getDnsStatus && getManagers().getDnsStatus().mode === 'automatic', // REQ-307
      // REQ-312: "Browse from" (no passwords or servers: names, countries, time zones and languages only)
      profiles: (settings.get('proxyProfiles') || []).map((p) => ({ id: p.id, name: p.name, country: p.country, timeZone: p.timeZone, lang: p.lang })),
      profile: (require('./country').activeProfile(settings) || {}).id || '',
    };
  }
  function pushShields() { sendUI('shields', shieldsState()); }
  function pushDownloads() { sendUI('downloads', { list: getManagers().downloads.list(), summary: getManagers().downloads.activeSummary() }); }

  ipcMain.handle('novadm:call', async (e, method, args) => {
    if (!fromUi(e)) throw new Error('not allowed');
    const fn = handlers[method];
    if (!fn) throw new Error('Unknown method ' + method);
    return inSenderCtx(e.sender, () => fn(args || {}));
  });
  return handlers;
}

module.exports = { registerIpc, forgetPrivate, fromUi, INTERNAL };
