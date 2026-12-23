'use strict';
// Shared by the in-app self-tests (selftest-*.js).
const fs = require('fs');
const http = require('http');

/** The end of a self-test: passed when every check in `checks` is true; writes the result and closes the app. */
function finish(app, out, result, { checks, server } = {}) {
  if (checks && !result.fatal) result.ok = Object.values(checks).every(Boolean);
  if (server) server.close();
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  app.exit(0);
}

/** Opens one tab per name, each on a small local page with that name as its title, in place of the first tab. */
async function namedTabs(browser, names, until) {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>${req.url.slice(1) || 'home'}</title><body>${req.url}</body>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const first = browser.activeId;
  const ids = names.map((n) => browser.createTab({ url: base + n }));
  browser.closeTab(first);
  await until(() => ids.every((id, i) => browser.tabs.get(id).title === names[i]));
  return { server, base, ids };
}

module.exports = { finish, namedTabs };
