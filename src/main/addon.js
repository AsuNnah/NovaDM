'use strict';
// What the add-ons NovaDM downloads itself (FFmpeg, yt-dlp) have in common: where the program is, and one install at a time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exeName } = require('./util');

class Addon {
  /**
   * ctx: { settings, userDataDir, download(url, dest, onProgress) => Promise, fetchText(url) => Promise<string>, run (tests) }
   * at: { folder under tools/, program, setting: the user's own copy, bin: the program's folder in ours }
   */
  constructor(ctx, { folder, program, setting, bin = '' }) {
    this.settings = ctx.settings;
    this.dir = path.join(ctx.userDataDir, 'tools', folder);
    this.program = path.join(this.dir, bin, exeName(program));
    this.setting = setting;
    this.download = ctx.download;
    this.fetchText = ctx.fetchText;
    this.runner = ctx.run || null;
    this.installing = null;
  }

  exe() {
    const custom = this.settings.get(this.setting);
    if (custom && fs.existsSync(custom)) return custom;
    return fs.existsSync(this.program) ? this.program : '';
  }

  /** The version of NovaDM's own copy ('' when the user's own copy is in use: its version says nothing about ours). */
  async ownVersion() { const st = await this.status(); return st.custom ? '' : st.version || ''; }

  available() { return !!(this.runner || this.exe()); }

  /** Runs work(temporary folder) and answers with the new status; a second call joins the one that is running. */
  installOnce(work) {
    if (this.installing) return this.installing;
    this.installing = (async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `novadm-${path.basename(this.dir).replace('-', '')}-`));
      try { await work(tmp); return await this.status(); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    })().finally(() => { this.installing = null; });
    return this.installing;
  }
}

module.exports = { Addon };
