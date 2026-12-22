'use strict';
// 1.10.5, the browser itself: ad lists, the add-on check, forms, typed addresses and the page size in the address bar.
// Each case failed before its fix.
const test = require('node:test');
const assert = require('node:assert');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

test('a bad answer from the list servers never replaces good ad-block or phishing lists', async (t) => {
  const net = require('../src/main/net'); const { AdBlocker } = require('../src/main/adblock');
  const fs = require('fs'); const path = require('path'); const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'novadm-lists-'));
  const real = net.fetchBuffer; const err = console.error; console.error = () => {}; t.after(() => { net.fetchBuffer = real; console.error = err; fs.rmSync(dir, { recursive: true, force: true }); });
  const rules = (n) => Array.from({ length: n }, (_, i) => `||ads${i}.example^`).join('\n');
  let body; net.fetchBuffer = async (u) => ({ status: 200, body: Buffer.from(/resources\.json/.test(u) ? '{"redirects":[],"scriptlets":[]}' : body) });
  const make = (updatedAt) => Object.assign(Object.create(AdBlocker.prototype), { settings: { get: () => undefined, data: { adblockUpdatedAt: updatedAt }, store: { save() {} } }, cachePath: path.join(dir, 'e.bin'), phishPath: path.join(dir, 'p.bin'), myApplied: [], engine: ElectronBlocker.parse(rules(400)), ready: true, emit() {} });
  for (const [answer, stays] of [['<!DOCTYPE html><title>502</title>', true], ['', true], [rules(200), true], [rules(390), false]]) {
    body = answer; const b = make(Date.now()); const good = b.engine;
    await b.refresh(); assert.strictEqual(b.engine === good, stays, `ads: ${answer.slice(0, 20)}`);
    fs.writeFileSync(b.phishPath, good.serialize()); fs.utimesSync(b.phishPath, new Date(), new Date(Date.now() - 2 * 864e5));
    await b.initPhishing(); assert.strictEqual(b.phish.getFilters().networkFilters.length === 400, stays, `phishing: ${answer.slice(0, 20)}`);
  }
  body = rules(200); const old = make(Date.now() - 40 * 864e5); const was = old.engine; await old.refresh(); assert.notStrictEqual(old.engine, was, 'after a month the shorter lists are the real ones');
});

test('the add-on check counts recent reports that have no versions yet', async () => {
  const { addSecurity } = require('../src/main/addon-vulns');
  const cve = (id, more = {}) => ({ cve: { id, descriptions: [{ value: 'A bug in aria2 lets a server write files' }], ...more } });
  const answer = async (url) => ({ vulnerabilities: /keywordSearch=aria2/.test(url) ? [cve('CVE-1'), cve('CVE-2', { configurations: [] }), cve('CVE-3', { vulnStatus: 'Rejected' })] : [] });
  const [it] = await addSecurity([{ id: 'aria2', installed: '1.37.0', latest: '1.37.0' }], answer);
  assert.deepStrictEqual([it.security.installed, it.security.unmatched], [[], 1]);
});

function browserWith(decision) {
  const { Browser } = require('../src/main/browser'); const made = [];
  const b = Object.assign(Object.create(Browser.prototype), { tabs: new Map([[1, { id: 1 }]]), popup: { decideRequest: () => decision }, createTab: (o) => made.push(o), emit() {} });
  return { b, made };
}
test('a form that opens a new tab sends what was filled in, also after "Open"', () => {
  const post = { url: 'https://a.example/pay', disposition: 'foreground-tab', referrer: { url: 'https://a.example/', policy: 'strict-origin-when-cross-origin' }, postBody: { data: [{ type: 'rawData', bytes: Buffer.from('a=1') }], contentType: 'multipart/form-data', boundary: 'xx' } };
  const load = { postData: post.postBody.data, extraHeaders: 'Content-Type: multipart/form-data; boundary=xx', httpReferrer: post.referrer };
  const direct = browserWith('open'); direct.b.decideWindowOpen({ id: 1, url: 'https://a.example/' }, post);
  assert.deepStrictEqual(direct.made[0].load, load);
  const asked = browserWith('ask'); asked.b.decideWindowOpen({ id: 1, url: 'https://a.example/' }, post);
  assert.strictEqual(asked.b.takePost('https://other.example/'), undefined);
  asked.b.decideWindowOpen({ id: 1, url: 'https://a.example/' }, post);
  assert.deepStrictEqual([asked.b.takePost(post.url), asked.b.takePost(post.url)], [load, undefined], 'once');
  for (const referrer of [{ url: 'https://evil.example/' }, { url: '' }]) {
    const other = browserWith('open'); other.b.decideWindowOpen({ id: 1, url: 'https://a.example/' }, { ...post, referrer }); // a frame of another site
    assert.strictEqual(other.made[0].load, undefined, 'the new tab would send the cookies another site must not use');
  }
});

test('a site without https opens when its address is typed without http://; a bad certificate still shows', () => {
  const { Browser } = require('../src/main/browser'); const { Shields } = require('../src/main/shields');
  const shields = new Shields({ get: () => true }); const loaded = [];
  const b = Object.assign(Object.create(Browser.prototype), { shields, settings: { searchUrl: (s) => s } }); const tab = { wc: { loadURL: async (u) => loaded.push(u) } };
  for (const u of ['plain.example', 'bad.example/x', 'https://typed.example']) b.loadInTab(tab, u);
  assert.deepStrictEqual(loaded, ['https://plain.example', 'https://bad.example/x', 'https://typed.example']);
  const back = (typed, url, code) => { b.loadInTab(tab, typed); return shields.fallback(url, code, tab.typed === url); };
  assert.strictEqual(back('bad.example/x', 'https://bad.example/x', -202), null);
  assert.strictEqual(back('https://typed.example', 'https://typed.example/', -102), null);
  assert.strictEqual(back('plain.example', 'https://plain.example/', -102), 'http://plain.example/');
  assert.strictEqual(shields.rewrite('http://plain.example/'), null, 'and it is not sent back to https');
});

test('the toolbar is told the page size', () => {
  const { Browser } = require('../src/main/browser'); let level = 0; const sent = [];
  const b = Object.assign(Object.create(Browser.prototype), { groups: { normal: { order: [1], activeId: 1, tabGroups: new Map() } }, cur: 'normal', tabs: new Map(), emit: (n, t) => sent.push([n, t.zoom]), certBypassed: () => false });
  const tab = { id: 1, win: 'normal', url: 'https://a.example/', wc: { isDestroyed: () => false, getZoomLevel: () => level, setZoomLevel: (l) => { level = l; }, getURL: () => 'https://a.example/', getTitle: () => 'A', isLoading: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } } };
  b.tabs.set(1, tab);
  b.zoom(tab, 'zoom-in'); b.zoom(tab, 'zoom-in'); b.zoom(tab, 'zoom-reset');
  assert.deepStrictEqual(sent.filter(([n]) => n === 'tab-updated').map(([, z]) => z), [110, 120, 100]);
});
