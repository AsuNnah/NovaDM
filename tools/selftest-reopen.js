'use strict';
// In-app self-test (owner's request, 2026-11-29): a closed tab reopened with Ctrl+Shift+T comes back where it was:
// the 2nd tab back as the 2nd tab, a pinned tab pinned, a grouped tab in its group (made again if it was the last).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-reopen.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, browser }) => {
  const result = {};
  try {
    const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>${req.url.slice(1)}</title>x`); });
    const base = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}/`)));
    const open = (n) => browser.createTab({ url: base + n, title: n, background: true, lazy: true });
    const [, b] = ['a', 'b', 'c', 'd'].map(open);
    await sleep(300);
    const nameOf = (t) => (t && t.url && t.url.startsWith(base) ? t.url.slice(base.length) : null);
    const titles = () => browser.order.map((id) => nameOf(browser.tabs.get(id))).filter(Boolean);
    const idOf = (n) => browser.order.find((x) => nameOf(browser.tabs.get(x)) === n);
    result.start = titles();

    browser.closeTab(b); // the 2nd of a, b, c, d
    browser.reopenClosed(false);
    result.plain = titles();

    const gid = browser.addToGroup(idOf('c'), null);
    browser.addToGroup(idOf('d'), gid);
    const cId = idOf('c');
    browser.closeTab(cId);
    const back = browser.tabs.get(browser.reopenClosed(false));
    result.grouped = { order: titles(), inGroup: back.groupId === gid };

    const dId = idOf('d');
    const cNow = idOf('c');
    browser.closeTab(dId); browser.closeTab(cNow); // the group's last tab goes: the group goes too
    const backC = browser.tabs.get(browser.reopenClosed(false)); // c
    const back2 = browser.tabs.get(browser.reopenClosed(false)); // d
    result.lastOfGroup = { order: titles(), inAGroup: back2.groupId != null, sameGroup: back2.groupId === backC.groupId, groupName: back2.groupId != null && browser.tabGroups.get(back2.groupId) ? browser.tabGroups.get(back2.groupId).color : null };

    const aId = idOf('a');
    browser.setPinned(aId, true);
    browser.closeTab(aId);
    const back3 = browser.tabs.get(browser.reopenClosed(false));
    result.pinned = { order: titles(), pinned: back3.pinned };

    server.close();
    result.ok = JSON.stringify(result.plain) === JSON.stringify(result.start)
      && JSON.stringify(result.grouped.order) === JSON.stringify(result.start) && result.grouped.inGroup
      && result.lastOfGroup.inAGroup && result.lastOfGroup.sameGroup && result.pinned.pinned && result.pinned.order[0] === 'a';
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
