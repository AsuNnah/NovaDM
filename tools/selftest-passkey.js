'use strict';
// In-app self-test (1.9.2): a sign-in that asks for a passkey or security key must not wait forever. On Linux
// Electron shows no passkey dialog, so NovaDM says it has none and ends such a request at once; the site then
// offers the password (owner: Microsoft sign-in stuck).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-passkey.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGE = `<!doctype html><script>
window.probe = (async () => {
  const r = { api: typeof PublicKeyCredential };
  if (r.api !== 'function') return r;
  r.platform = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  r.conditional = PublicKeyCredential.isConditionalMediationAvailable ? await PublicKeyCredential.isConditionalMediationAvailable() : null;
  const t0 = Date.now();
  const ask = navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: location.hostname, timeout: 60000, userVerification: 'preferred' } })
    .then(() => 'resolved', (e) => e.name);
  r.get = await Promise.race([ask, new Promise((res) => setTimeout(() => res('still waiting'), 8000))]);
  r.getMs = Date.now() - t0;
  r.password = await navigator.credentials.get({ password: true, mediation: 'silent' }).then(() => 'ok', (e) => e.name);
  return r;
})();
</script>`;

module.exports = async ({ app, browser }) => {
  const result = { platform: process.platform };
  try {
    const server = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(PAGE); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tab = browser.tabs.get(browser.activeTab().id);
    const loaded = new Promise((r) => tab.wc.once('did-finish-load', r));
    browser.navigate(tab.id, `http://localhost:${server.address().port}/`);
    await loaded;
    Object.assign(result, await tab.wc.executeJavaScript('window.probe'));
    server.close();
    // Linux: no dialog, so the request must end quickly as "not allowed"; elsewhere the system dialog is left alone.
    result.ok = process.platform !== 'linux' || (result.platform === false && result.conditional !== true && result.get === 'NotAllowedError' && result.getMs < 3000);
  } catch (e) { result.error = String(e && e.stack || e); }
  fs.writeFileSync(OUT, JSON.stringify(result));
  app.exit(0);
};
