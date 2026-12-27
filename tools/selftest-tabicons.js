'use strict';
// In-app self-test (1.10.9): a tab shows the site's icon the way a browser would, judged by its bytes, not by the type
// the server names. Some sites' icons stayed the globe: an .ico sent as application/octet-stream or with no type, or a
// large PNG icon. A web page sent in place of an icon stays the globe. Made-up local pages only.
const os = require('os');
const path = require('path');
const http = require('http');
const { finish } = require('./in-app');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-tabicons.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ICO = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0]), Buffer.alloc(8), PNG]);
const ICONS = {
  png: ['image/png', PNG],
  'ico-octet': ['application/octet-stream', ICO],
  'ico-untyped': [null, ICO],
  svg: ['image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>')],
  big: ['image/png', Buffer.concat([PNG, Buffer.alloc(200 * 1024)])],
  page: ['text/html', Buffer.from('<!doctype html><title>Just a moment</title>')],
};

module.exports = async ({ app, browser, ipc }) => {
  const result = { checks: {}, icons: {} };
  const c = result.checks;
  let server;
  try {
    server = http.createServer((req, res) => {
      const name = req.url.slice(3);
      if (req.url.startsWith('/p/')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<title>${name}</title><link rel="icon" href="/i/${name}">`); }
      const icon = ICONS[name];
      if (!icon) { res.writeHead(404); return res.end(); }
      res.writeHead(200, icon[0] ? { 'content-type': icon[0] } : {}); res.end(icon[1]);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const name of Object.keys(ICONS)) {
      const id = browser.createTab({ url: `${base}/p/${name}` });
      await until(() => { const t = browser.tabs.get(id); return t && t.favicon; });
      const icon = await until(() => browser.tabs.get(id).icon, name === 'page' ? 3000 : 10000);
      result.icons[name] = icon ? icon.type : null;
    }
    // A bookmark keeps its icon in the bookmarks file: at most 64 KB there (the tab may show up to 512 KB).
    const bookmarkIcon = async (name) => {
      const t = [...browser.tabs.values()].find((x) => x.url.endsWith(`/p/${name}`));
      browser.selectTab(t.id); ipc['bookmarks.toggleActive']();
      await sleep(1500);
      const b = JSON.stringify(ipc['bookmarks.state']()); const at = b.indexOf(`/p/${name}`);
      return at >= 0 && /data:image/.test(b.slice(at, at + 400 * 1024).split('/p/')[1] || '') ? 'icon' : 'none';
    };
    result.bookmark = { png: await bookmarkIcon('png'), big: await bookmarkIcon('big') };
    const i = result.icons;
    c.normal = i.png === 'image/png';
    c.icoWithOtherType = i['ico-octet'] === 'image/x-icon';
    c.icoWithoutType = i['ico-untyped'] === 'image/x-icon';
    c.svg = i.svg === 'image/svg+xml';
    c.large = i.big === 'image/png';
    c.pageIsNoIcon = i.page === null;
    c.bookmarkIconCapped = result.bookmark.png === 'icon' && result.bookmark.big === 'none';
  } catch (e) { result.fatal = String(e && e.stack || e); }
  finish(app, OUT, result, { checks: c, server });
};
