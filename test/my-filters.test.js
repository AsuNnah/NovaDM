'use strict';
// REQ-311 (1.8.0): My filters. Rules apply on Save, survive a list update, never go into the engine cache, and a
// too-big text is refused. Lines that are not rules are reported.
const test = require('node:test');
const assert = require('node:assert');
const { ElectronBlocker, fromElectronDetails } = require('@ghostery/adblocker-electron');
const { AdBlocker, readMyFilters, myFiltersTooBig } = require('../src/main/adblock');

test('REQ-311: rules counted, comments skipped, bad lines reported by number', () => {
  const r = readMyFilters('! my rules\n||ads.test^\n\n##.banner\n||ads.test^\n##\n');
  assert.deepStrictEqual(r.rules, ['||ads.test^', '##.banner']);
  assert.deepStrictEqual(r.bad, [{ line: 6, text: '##' }]);
  assert.strictEqual(myFiltersTooBig('x\n'.repeat(1999)), '', '2,000 lines fit');
  assert.match(myFiltersTooBig('x\n'.repeat(2000)), /2,000 lines/);
  assert.match(myFiltersTooBig('x'.repeat(64 * 1024 + 1)), /64 KB/);
  assert.match(myFiltersTooBig(5), /text/);
});

test('REQ-311: applied at once, removed on change, kept through a new engine, not in the cache', () => {
  const data = { myFilters: '||ads.test^' };
  const b = Object.create(AdBlocker.prototype);
  Object.assign(b, { settings: { get: (k) => data[k] }, myApplied: [], myStatus: null, engine: ElectronBlocker.parse('') });
  const blocked = (url) => !!b.engine.match(fromElectronDetails({ id: 1, url, resourceType: 'script', referrer: 'https://page.test/' })).match;
  assert.deepStrictEqual(b.applyMyFilters(), { rules: 1, bad: [], more: 0 });
  assert.ok(blocked('https://ads.test/x.js'), 'blocked at once');
  data.myFilters = '||other.test^';
  b.applyMyFilters();
  assert.ok(!blocked('https://ads.test/x.js') && blocked('https://other.test/y.js'), 'the old rule went, the new one is on');
});

test('REQ-311: a list update writes the cache before My filters go in, and keeps them in the engine', async () => {
  const data = { myFilters: '||other.test^' };
  let cache = null;
  const b = Object.create(AdBlocker.prototype);
  Object.assign(b, { settings: { get: (k) => data[k], data: {}, store: { save() {} } }, myApplied: ['||other.test^'], myStatus: null, engine: null });
  b.build = async () => { const e = ElectronBlocker.parse(''); cache = e.serialize(); return e; }; // what build() writes to disk
  await b.refresh();
  const req = (e) => !!e.match(fromElectronDetails({ id: 1, url: 'https://other.test/y.js', resourceType: 'script', referrer: 'https://page.test/' })).match;
  assert.ok(req(b.engine), 'still applied after a list update');
  assert.ok(!req(ElectronBlocker.deserialize(cache)), 'the cache file has no user rules');
});

test('a list server that never answers does not keep blocking off on a first run', async (t) => {
  const net = require('../src/main/net');
  const real = net.fetchBuffer; t.after(() => { net.fetchBuffer = real; });
  const asked = []; let fail;
  net.fetchBuffer = (url) => {
    asked.push(url);
    if (/oisd/.test(url)) return new Promise((_, no) => { fail = () => no(new Error('timed out')); });
    return Promise.resolve({ status: 200, body: Buffer.from(/resources\.json/.test(url) ? '{"redirects":[],"scriptlets":[]}' : '||ads.test^\n') });
  };
  const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'nd-adb-')); t.after(() => require('fs').rmSync(dir, { recursive: true, force: true }));
  const b = Object.create(AdBlocker.prototype);
  Object.assign(b, { settings: { get: () => undefined, data: {}, store: { save() {} } }, cachePath: `${dir}/e.bin`, myApplied: [], engine: null, ready: false });
  const blocks = () => !!b.engine.match(fromElectronDetails({ id: 1, url: 'https://ads.test/x.js', resourceType: 'script', referrer: 'https://page.test/' })).match;
  await b.init();
  assert.ok(b.ready && blocks(), 'on while the extra list is still waited for');
  const lists = asked.filter((u) => !/oisd/.test(u));
  const updated = new Promise((r) => { b.emit = r; });
  // Every retry of the dead server fails too; then the preset is used, without downloading it again.
  const timer = setInterval(() => fail && fail(), 20); t.after(() => clearInterval(timer));
  await updated;
  assert.ok(blocks());
  assert.equal(new Set(lists).size, lists.length, 'each list was downloaded once');
  assert.equal(asked.filter((u) => !/oisd/.test(u)).length, lists.length, 'and not again for the second engine');
});

test('deceptive sites: a short network fault is tried again, one dead server or a full disk does not turn the check off', async (t) => {
  const net = require('../src/main/net');
  const real = net.fetchBuffer; t.after(() => { net.fetchBuffer = real; });
  const make = () => Object.assign(Object.create(AdBlocker.prototype), { settings: { get: () => undefined }, phishPath: '/no/such/folder/p.bin', phish: null, phishAllowed: new Set() });
  const bad = (b) => b.isPhishing({ id: 1, url: 'https://scam.test/login', resourceType: 'mainFrame', referrer: '' });
  let n = 0;
  net.fetchBuffer = async (url) => { if (/badware/.test(url)) throw new Error('down'); if (!n++) throw new Error('reset'); return { status: 200, body: Buffer.from('||scam.test^$all\n') }; };
  const b = make(); await b.initPhishing();
  assert.ok(bad(b), 'on, from the server that answers, at its second try');
  net.fetchBuffer = async () => ({ status: 200, body: Buffer.from('||scam.test^$all\n') });
  const c = make(); await c.initPhishing();
  assert.ok(bad(c), 'on, though the cache could not be written');
});

test('an exception saved in My filters shows the part again at the next load, without a restart (1.10.7)', () => {
  const data = { myFilters: '' };
  const b = Object.create(AdBlocker.prototype);
  Object.assign(b, { settings: { get: (k) => data[k] }, myApplied: [], myStatus: null, engine: ElectronBlocker.parse('##[data-asg-ins]', { loadCosmeticFilters: true }) });
  const hidden = () => b.engine.getCosmeticsFilters({ url: 'https://site.test/w', hostname: 'site.test', domain: 'site.test', getBaseRules: true }).styles.includes('data-asg-ins');
  assert.ok(hidden(), 'hidden by the list, and the page style is kept for the next pages');
  data.myFilters = 'site.test#@#[data-asg-ins]'; b.applyMyFilters();
  assert.ok(!hidden(), 'the exception works at once');
  data.myFilters = ''; b.applyMyFilters();
  assert.ok(hidden(), 'and removing it hides the part again');
});
