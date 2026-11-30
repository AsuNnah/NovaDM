'use strict';
// Settings → Add-ons: status, install, remove and "choose the .exe" for yt-dlp, FFmpeg and aria2, the same for each
// (they were three copies in ipc.js that had drifted apart; TD-010, AU-20).
const ADDONS = [
  { prefix: 'ytdlp', mgr: 'ytdlp', pathKey: 'ytdlpPath', exe: 'yt-dlp.exe', filter: 'yt-dlp' },
  { prefix: 'ffmpeg', mgr: 'ffmpeg', pathKey: 'ffmpegPath', exe: 'ffmpeg.exe', filter: 'FFmpeg' },
  { prefix: 'torrents', mgr: 'aria2', pathKey: 'aria2Path', exe: 'aria2c.exe', filter: 'aria2' },
];

function addonHandlers(getManagers, dialog) {
  const h = {};
  for (const a of ADDONS) {
    const tool = () => getManagers()[a.mgr];
    h[`${a.prefix}.status`] = () => tool().status();
    h[`${a.prefix}.install`] = async (args) => {
      const push = (p) => { for (const t of getManagers().browser.internalTabs('settings')) t.wc.send('novadm:internal-event', a.mgr, p); };
      try { return { ok: true, status: await tool().install(push, { newest: !!(args && args.newest) }) }; } catch (e) { push({ phase: 'error', error: e.message }); return { ok: false, error: e.message }; }
    };
    h[`${a.prefix}.uninstall`] = () => { tool().uninstall(); getManagers().settings.set({ [a.pathKey]: '' }); return tool().status(); };
    h[`${a.prefix}.choose`] = async () => {
      const { win, settings } = getManagers();
      const r = await dialog.showOpenDialog(win, { title: `Choose ${a.exe}`, properties: ['openFile'], filters: [{ name: a.filter, extensions: ['exe'] }] });
      if (!r.canceled && r.filePaths[0]) settings.set({ [a.pathKey]: r.filePaths[0] });
      return tool().status();
    };
  }
  return h;
}

module.exports = { addonHandlers };
