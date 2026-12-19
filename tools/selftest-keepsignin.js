'use strict';
// In-app self-test for 1.9.7: a session sign-in cookie (no expiry, set by a page) survives closing NovaDM.
// Run twice with the same NOVADM_USERDATA: KEEP_PHASE=1 signs in and quits through the real quit path,
// KEEP_PHASE=2 checks the cookie came back and the saved file is gone. KEEP_CLEAR=1 (both phases): with "clear cookies
// when NovaDM closes" on, nothing is kept and the sign-in is gone. A made-up local site only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const CLEAR = !!process.env.KEEP_CLEAR;
const OUT = path.join(os.tmpdir(), `novadm-selftest-keepsignin-${process.env.KEEP_PHASE}${CLEAR ? '-clear' : ''}.json`);

module.exports = async ({ app, browser, settings }) => {
  const result = { phase: process.env.KEEP_PHASE, checks: {} };
  const ses = browser.normalSession;
  const file = path.join(app.getPath('userData'), 'session-signins.bin');
  try {
    if (process.env.KEEP_PHASE === '1') {
      settings.set({ restoreTabs: true, clearCookiesOnExit: CLEAR });
      const srv = http.createServer((_q, r) => { r.setHeader('Set-Cookie', ['sid=signed-in; Path=/; HttpOnly; SameSite=Lax', 'keep=1; Path=/; Max-Age=3600', 'plain=1; Path=/']); r.end('<title>signed in</title>ok'); });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const id = browser.createTab({ url: `http://127.0.0.1:${srv.address().port}/` });
      for (let i = 0; i < 50 && browser.tabs.get(id).wc.getTitle() !== 'signed in'; i++) await new Promise((r) => setTimeout(r, 100));
      const got = await ses.cookies.get({ name: 'sid' });
      result.checks.sessionCookieSet = got.length === 1 && got[0].session === true;
      srv.close();
      fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
      app.once('will-quit', () => { result.checks.fileWritten = fs.existsSync(file) !== CLEAR; fs.writeFileSync(OUT, JSON.stringify(result, null, 1)); });
      app.quit();
      return;
    }
    for (let i = 0; i < 30 && !(await ses.cookies.get({ name: 'sid' })).length; i++) await new Promise((r) => setTimeout(r, 100));
    if (CLEAR) {
      result.checks.signInCleared = !(await ses.cookies.get({ name: 'sid' })).length && !(await ses.cookies.get({ name: 'keep' })).length;
      result.checks.fileGone = !fs.existsSync(file);
      result.pass = Object.values(result.checks).every(Boolean);
      fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
      return app.exit(result.pass ? 0 : 1);
    }
    const sid = await ses.cookies.get({ name: 'sid' });
    result.checks.signedInAfterRestart = sid.length === 1 && sid[0].value === 'signed-in' && sid[0].httpOnly === true;
    const plain = await ses.cookies.get({ name: 'plain' });
    result.checks.sameSiteUnchanged = plain.length === 1 && plain[0].sameSite === 'unspecified';
    result.checks.persistentKept = (await ses.cookies.get({ name: 'keep' })).length === 1;
    result.checks.fileGone = !fs.existsSync(file);
  } catch (e) { result.error = String(e && e.stack || e); }
  result.pass = !result.error && Object.values(result.checks).every(Boolean);
  fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
  app.exit(result.pass ? 0 : 1);
};
