'use strict';
// Automatic updates for the installed NovaDM, like Chrome: a new version downloads in the background
// from the GitHub release, its SHA-512 is checked against the release's latest.yml (Linux: the .deb and latest-linux.yml), and it installs
// when the user clicks "Restart to update" or the next time NovaDM closes. The portable version and
// runs from source keep the "update available" notice (updates.js).
const { app } = require('electron');

const canAutoUpdate = () => app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE;

/** onState({ version, phase: 'downloading' | 'ready' | 'error', percent?, error? }) */
/** beforeInstall: NovaDM's own closing steps, done before the installer starts (it closes a NovaDM still running). */
function createUpdater({ onState, beforeInstall = async () => {} }) {
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  // Linux installs the .deb through pkexec, which asks for a password: only when the user clicks "Restart to update".
  autoUpdater.autoInstallOnAppQuit = process.platform === 'win32';
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = null;
  // electron-updater sends a random id of this installation with every check (for staged releases, which NovaDM has not).
  const headers = autoUpdater.computeFinalHeaders;
  autoUpdater.computeFinalHeaders = function (h) { const { 'x-user-staging-id': _id, ...rest } = headers.call(this, h); return rest; };
  let state = null; let installing = false;
  const set = (s) => { state = s; onState(s); };
  autoUpdater.on('update-available', (i) => set({ version: i.version, phase: 'downloading', percent: 0 }));
  autoUpdater.on('download-progress', (p) => { if (state) set({ ...state, percent: Math.round(p.percent) }); });
  autoUpdater.on('update-downloaded', (i) => set({ version: i.version, phase: 'ready' }));
  // A failed download (or a file that doesn't match its checksum) is never installed.
  autoUpdater.on('error', (e) => {
    const error = String(e && e.message || e).slice(0, 200);
    if (state && state.phase !== 'ready') set({ ...state, phase: 'error', error });
    // Linux: installing (pkexec dpkg) failed or the password prompt was cancelled; the download stays ready to retry.
    else if (state) set({ ...state, error });
  });
  return {
    autoUpdater,
    check: () => autoUpdater.checkForUpdates().catch(() => null),
    // Silent install, then NovaDM starts again (the tabs come back if "Open the tabs from last time" is on).
    install: async () => {
      if (!state || state.phase !== 'ready' || installing) return;
      installing = true;
      // Sign-ins that last until the browser closes are saved only then: an installer started first cut that short.
      await beforeInstall().catch(() => {});
      autoUpdater.quitAndInstall(true, true); // it quits NovaDM; an installer that can't start shows as an error
    },
    get state() { return state; },
  };
}

module.exports = { canAutoUpdate, createUpdater };
