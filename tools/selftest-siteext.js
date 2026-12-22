'use strict';
// In-app self-test (1.10.7, #282): a site extension's sandbox page always opens, also when several pages finish loading at once.
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = async ({ app, siteExt }) => {
  const result = { errors: {} };
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ext-'));
    fs.writeFileSync(path.join(dir, 'novadm-extension.json'), JSON.stringify({ name: 'Made up', version: '1.0', matches: ['http://127.0.0.1/*'], script: 'index.js' }));
    fs.writeFileSync(path.join(dir, 'index.js'), "novadm.onResolve((page) => [{ url: page.url + '/a.bin', name: 'a.bin', kind: 'file' }]);");
    siteExt.confirm = async () => true; // the real dialog is skipped in the test
    await siteExt.installFromFolder(dir);
    let found = 0;
    const one = async (i) => { for (const r of await siteExt.resolvePage({ url: `http://127.0.0.1/${i}`, title: '' })) { found += r.items.length; if (r.error) result.errors[r.error] = (result.errors[r.error] || 0) + 1; } };
    const alone = 10; const together = 20;
    for (let i = 0; i < alone; i++) await one(i);
    result.alone = found;
    for (let i = 0; i < together; i += 4) await Promise.all([0, 1, 2, 3].map(async (k) => { await new Promise((r) => setTimeout(r, k * 15)); await one(i + k); }));
    result.together = found - result.alone;
    result.ok = result.alone === alone && result.together === together;
  } catch (e) { result.error = String(e && e.stack || e); }
  fs.writeFileSync(path.join(os.tmpdir(), 'novadm-selftest-siteext.json'), JSON.stringify(result, null, 2));
  app.exit(0);
};
