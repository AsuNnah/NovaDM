'use strict';
const fs = require('fs');
const { previousVersion, restorePrevious, exeName } = require('./util');
// Settings → Add-ons: status, install, remove and "choose the .exe" for yt-dlp, FFmpeg and aria2, the same for each
// (they were three copies in ipc.js that had drifted apart; TD-010, AU-20).
const ADDONS = [
  { prefix: 'ytdlp', mgr: 'ytdlp', pathKey: 'ytdlpPath', exe: 'yt-dlp', filter: 'yt-dlp' },
  { prefix: 'ffmpeg', mgr: 'ffmpeg', pathKey: 'ffmpegPath', exe: 'ffmpeg', filter: 'FFmpeg' },
  { prefix: 'torrents', mgr: 'aria2', pathKey: 'aria2Path', exe: 'aria2c', filter: 'aria2' },
];

function addonHandlers(getManagers, dialog) {
  const h = {};
  for (const a of ADDONS) {
    const tool = () => getManagers()[a.mgr];
    // previous: the version an update replaced and kept (yt-dlp, FFmpeg), shown as "Go back to …"; null when none.
    const withPrevious = async () => ({ ...(await tool().status()), previous: previousVersion(tool().dir) });
    h[`${a.prefix}.status`] = withPrevious;
    h[`${a.prefix}.restore`] = () => { restorePrevious(tool().dir); tool().versionCache = null; return withPrevious(); };
    h[`${a.prefix}.install`] = async (args) => {
      const push = (p) => { for (const t of getManagers().browser.internalTabs('settings')) t.wc.send('novadm:internal-event', a.mgr, p); };
      try { await tool().install(push, { newest: !!(args && args.newest) }); return { ok: true, status: await withPrevious() }; } catch (e) { push({ phase: 'error', error: e.message }); return { ok: false, error: e.message }; }
    };
    h[`${a.prefix}.uninstall`] = () => { tool().uninstall(); fs.rmSync(tool().dir + '.previous', { recursive: true, force: true }); getManagers().settings.set({ [a.pathKey]: '' }); return withPrevious(); };
    h[`${a.prefix}.choose`] = async () => {
      const { win, settings } = getManagers();
      // Linux programs have no extension: no filter there.
      const filters = process.platform === 'win32' ? [{ name: a.filter, extensions: ['exe'] }] : [];
      const r = await dialog.showOpenDialog(win, { title: `Choose ${exeName(a.exe)}`, properties: ['openFile'], filters });
      if (!r.canceled && r.filePaths[0]) settings.set({ [a.pathKey]: r.filePaths[0] });
      return tool().status();
    };
  }
  return h;
}

module.exports = { addonHandlers };
