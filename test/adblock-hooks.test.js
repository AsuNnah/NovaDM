'use strict';
// adblock.js: what happens to each request, page and list, with the real engine, small made-up lists and a stand-in Electron.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-adb-')); test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let dir = root; const ipc = {}; const load = Module._load;
Module._load = function (id, ...rest) { return id === 'electron' ? { app: { getPath: () => dir }, ipcMain: { handle: (ch, f) => { ipc[ch] = f; }, on: (ch, f) => { ipc[ch] = f; } } } : load.call(this, id, ...rest); };
const { ElectronBlocker, adsAndTrackingLists } = require('@ghostery/adblocker-electron');
const net = require('../src/main/net');
const { AdBlocker } = require('../src/main/adblock');
Module._load = load;
const DAY = 24 * 3600 * 1000;
const said = []; test.beforeEach((t) => { said.length = 0; dir = fs.mkdtempSync(path.join(root, 'u-')); t.mock.method(console, 'error', (...a) => said.push(a.join(' '))); });

function make(values = {}, rules = '') {
  const s = { adblock: true, adblockWhitelist: [], ...values }; let saved = 0;
  const b = new AdBlocker({ get: (k) => s[k], set: (c) => Object.assign(s, c), data: {}, store: { save: () => { saved++; } } });
  if (rules) { b.engine = ElectronBlocker.parse(rules); b.ready = true; }
  return Object.assign(b, { values: s, saves: () => saved });
}
const page = (url, id = 1, dead = false) => ({ id, getURL: () => url, isDestroyed: () => dead });
function session(b, persistent = true) {
  const hooks = {}; const s = { isPersistent: () => persistent, preloads: [], registerPreloadScript(p) { this.preloads.push(p); }, webRequest: { onBeforeRequest: (f, cb) => { assert.deepStrictEqual(f, { urls: ['<all_urls>'] }); hooks.request = cb; }, onHeadersReceived: (f, cb) => { assert.deepStrictEqual(f, { urls: ['<all_urls>'] }); hooks.headers = cb; } } };
  b.attach(s); const run = (name) => (d) => { const got = []; hooks[name]({ id: 1, method: 'GET', referrer: '', webContents: page('https://site.example/'), ...d }, (r) => got.push(r)); assert.equal(got.length, 1, 'answered once'); return got[0]; };
  return { s, ask: run('request'), headers: run('headers') };
}
const AD = { url: 'https://ads.example/a.js', resourceType: 'script' }; const RULES = '||ads.example^\n||swap.example^$redirect=noop.js\n||frame.example^$subdocument\nsite.example##.ad\nsite.example,frame.example##+js(hello, a)\n||csp.example^$csp=worker-src \'none\'';

test('an ad is cancelled and counted for its tab; the page itself, other files and sites with Guard off are not', () => {
  const b = make({}, RULES); const { s, ask } = session(b); const told = []; b.on('blocked', (...a) => told.push(a));
  assert.deepStrictEqual(ask(AD), { cancel: true }); assert.deepStrictEqual(ask({ ...AD, resourceType: 'other' }), { cancel: true }, 'the type is guessed from the address'); assert.deepStrictEqual([told, b.count(1), b.count(2)], [[[1, 1], [1, 2]], 2, 0]);
  assert.deepStrictEqual(ask({ ...AD, resourceType: 'mainFrame' }), {}); assert.deepStrictEqual(ask({ url: 'https://site.example/a.js', resourceType: 'script' }), {});
  assert.deepStrictEqual(ask({ ...AD, webContents: undefined }), { cancel: true }); assert.deepStrictEqual(ask({ ...AD, webContents: page('', 3, true) }), { cancel: true }); assert.equal(told.length, 2, 'no tab, nothing to count');
  b.setSiteEnabled('https://www.site.example/x', false); assert.deepStrictEqual(b.values.adblockWhitelist, ['site.example']); assert.deepStrictEqual(ask(AD), {}); assert.deepStrictEqual(ask({ ...AD, webContents: undefined, referrer: 'https://site.example/' }), {}, 'the page comes from the referrer when there is no tab');
  assert.deepStrictEqual(ask({ ...AD, webContents: page('https://other.example/') }), { cancel: true }); b.setSiteEnabled('https://site.example/', true); assert.deepStrictEqual(b.values.adblockWhitelist, []); assert.deepStrictEqual(ask(AD), { cancel: true });
  b.values.adblock = false; assert.deepStrictEqual(ask(AD), {}); b.values.adblock = true; b.ready = false; assert.deepStrictEqual(ask(AD), {}, 'lists not loaded yet'); b.ready = true;
  b.attach(s); assert.equal(s.preloads.length, 1, 'once per session'); assert.equal(s.preloads[0].type, 'frame'); assert.ok(fs.existsSync(s.preloads[0].filePath));
  told.length = 0; b.resetTab(1); b.resetTab(1); b.resetTab(9); assert.deepStrictEqual([told, b.count(1)], [[[1, 0]], 0]); b.counts.set(1, 4); b.removeTab(1); assert.equal(b.count(1), 0);
});

test('a script a page can\'t do without is replaced by an empty one', async () => {
  const b = make({}, RULES); b.engine.updateResources(JSON.stringify({ redirects: [{ name: 'noop.js', aliases: [], body: '(()=>{})()', contentType: 'application/javascript' }], scriptlets: [] }), 'v'); const { ask } = session(b);
  const get = () => ask({ url: 'https://swap.example/x.js', resourceType: 'script' }).redirectURL; const to = get(); assert.match(to, /^standin:\/\/[0-9a-f-]{36}\/$/, 'Chromium refuses a data: address here'); assert.equal(b.count(1), 0);
  const r = await b.serveStandin({ url: to }); assert.deepStrictEqual([r.status, await r.text(), r.headers.get('content-type'), r.headers.get('access-control-allow-origin')], [200, '(()=>{})()', 'application/javascript', '*']);
  for (const url of ['standin://noop/', to]) assert.equal((await b.serveStandin({ url })).status, 404, 'an address works once: a page that reads it can\'t use it past its own policy');
  assert.notEqual(new URL(get()).host, new URL(to).host, 'never the same twice: two sites, or a private window, can\'t tell by it that it is the same person');
  const first = get(); for (let i = 0; i < 1000; i++) get(); assert.equal((await b.serveStandin({ url: first })).status, 404); assert.equal(b.standins.size, 1000, 'those never fetched don\'t pile up');
});

test('Guard off in a private window stays there', (t) => {
  t.after(() => require('../src/main/private-sites').clear()); const b = make({}, RULES); const normal = session(b); const priv = session(b, false); const changed = []; b.on('whitelistChanged', () => changed.push(1));
  b.setSiteEnabled('https://site.example/', false, true); assert.deepStrictEqual([normal.ask(AD), priv.ask(AD), b.values.adblockWhitelist], [{ cancel: true }, {}, []]); b.setSiteEnabled('https://site.example/', true, true); assert.deepStrictEqual(priv.ask(AD), { cancel: true });
  b.setSiteEnabled('', false); assert.equal(changed.length, 2); assert.deepStrictEqual([b.isWhitelisted(''), b.isWhitelisted(null), b.siteWhitelisted(''), b.siteWhitelisted(null)], [false, false, false, false]);
});

test('Shields change the address of pages and frames, unless Guard is off for that page', () => {
  const b = make({ adblockWhitelist: ['off.example'] }, RULES); const { ask } = session(b); const seen = []; b.shields = { rewrite: (u, o) => { seen.push([u, o.isMain]); return u.includes('?') ? u.split('?')[0] : u.includes('same') ? u : null; } };
  const main = (url, more) => ask({ url, resourceType: 'mainFrame', ...more }); const frame = (url, top) => ask({ url, resourceType: 'subFrame', webContents: page(top) });
  assert.deepStrictEqual(main('https://a.example/?x'), { redirectURL: 'https://a.example/' }); assert.deepStrictEqual(main('https://a.example/same'), {}); assert.deepStrictEqual(main('https://a.example/'), {}); assert.deepStrictEqual(frame('https://off.example/?x', 'https://a.example/'), { redirectURL: 'https://off.example/' });
  assert.deepStrictEqual(seen, [['https://a.example/?x', true], ['https://a.example/same', true], ['https://a.example/', true], ['https://off.example/?x', false]]); seen.length = 0;
  for (const r of [main('https://off.example/?x'), frame('https://a.example/?x', 'https://off.example/'), main('https://a.example/?x', { method: 'POST' }), main('https://a.example/?x', { webContents: undefined }), ask({ url: 'https://a.example/i?x', resourceType: 'image' })]) assert.deepStrictEqual(r, {}); assert.deepStrictEqual(seen, []);
});

test('security level: no web fonts, and no scripts on top of the site\'s own policy', () => {
  const b = make({}, RULES); const { ask, headers } = session(b, false); const asked = []; let level = { blockFonts: true, noScript: true }; b.protection = (u, priv) => { asked.push([u, priv]); return level; };
  assert.deepStrictEqual(ask({ url: 'https://f.example/a.woff', resourceType: 'font' }), { cancel: true }); assert.deepStrictEqual(ask({ url: 'https://f.example/a.png', resourceType: 'image' }), {}); assert.deepStrictEqual(asked, [['https://site.example/', true]]); asked.length = 0;
  const doc = (more) => headers({ url: 'https://p.example/', resourceType: 'mainFrame', responseHeaders: { a: ['1'], 'content-security-policy': ['img-src *'] }, ...more }); const want = { responseHeaders: { a: ['1'], 'content-security-policy': ['img-src *', "script-src 'none'"] } };
  assert.deepStrictEqual(doc(), want); assert.deepStrictEqual(doc({ resourceType: 'subFrame' }), want); assert.deepStrictEqual(asked, [['https://p.example/', true], ['https://site.example/', true]]); assert.deepStrictEqual(doc({ responseHeaders: {} }), { responseHeaders: { 'Content-Security-Policy': ["script-src 'none'"] } }); assert.deepStrictEqual(doc({ resourceType: 'script' }), {});
  b.ready = false; assert.deepStrictEqual(doc(), want, 'also before the lists are loaded'); b.ready = true; level = { blockFonts: false, noScript: false }; assert.deepStrictEqual(doc(), {}); assert.deepStrictEqual(ask({ url: 'https://f.example/a.woff', resourceType: 'font' }), {}); level = null; assert.deepStrictEqual(doc(), {});
  const csp = () => doc({ url: 'https://csp.example/', responseHeaders: {}, webContents: page('https://csp.example/') }); assert.deepStrictEqual(Object.values(csp().responseHeaders), [["worker-src 'none'"]], 'a policy from the lists'); b.values.adblockWhitelist = ['csp.example']; assert.deepStrictEqual(csp(), {});
});

test('a listed deceptive page is stopped, until the user opens it anyway or turns the check off', () => {
  const b = make({}, RULES); const { ask } = session(b); const bad = { url: 'https://www.scam.example/login', resourceType: 'mainFrame' }; assert.deepStrictEqual(ask(bad), {}, 'no list yet'); b.phish = ElectronBlocker.parse('||scam.example^$all');
  assert.deepStrictEqual(ask(bad), { cancel: true }); assert.deepStrictEqual([...b.phishBlocked], [bad.url]); assert.deepStrictEqual(ask({ url: 'https://ok.example/', resourceType: 'mainFrame' }), {}); assert.deepStrictEqual(ask({ ...bad, resourceType: 'image' }), {});
  b.values.phishingCheck = false; assert.deepStrictEqual(ask(bad), {}); b.values.phishingCheck = true; b.allowPhishing('https://scam.example/'); assert.deepStrictEqual(ask(bad), {});
});

test('a pop-up to an ad address is recognised', () => {
  const b = make({ adblockWhitelist: ['off.example'] }, RULES); const is = (u, p, priv) => b.isAdUrl(u, p, priv);
  assert.deepStrictEqual([is('https://ads.example/x', 'https://a.example/'), is('https://frame.example/x', 'https://a.example/'), is('https://ads.example/x', ''), is('https://ok.example/', 'https://a.example/'), is('https://ads.example/x', 'https://off.example/')], [true, true, true, false, false]); b.ready = false; assert.equal(is('https://ads.example/x', 'https://a.example/'), false); b.ready = true; b.engine = null; assert.equal(is('https://ads.example/x', 'https://a.example/'), false);
});

test('page scripts and hidden elements: once per tab, and none where Guard is off', async () => {
  const b = make({}, RULES); session(b); b.engine.updateResources(JSON.stringify({ redirects: [], scriptlets: [{ name: 'hello.js', aliases: ['hello'], body: 'function hello(a){}', dependencies: [], executionWorld: 'MAIN' }] }), 'v2');
  const early = ipc['novadm:adblock-scripts']; const css = ipc['@ghostery/adblocker/inject-cosmetic-filters']; const tab = { session: { isPersistent: () => true }, insertCSS: (c) => done.push(['css', c]), executeJavaScript: (c) => done.push(['js', c]) }; const done = [];
  const scripts = (url, senderFrame, sender = tab) => { const e = { sender, senderFrame, frameId: 1, processId: 1 }; early(e, url); return e.returnValue; }; const URL1 = 'https://site.example/';
  assert.deepStrictEqual(scripts(URL1), [], 'not a tab'); b.earlyTabs.add(tab); const got = scripts(URL1); assert.equal(got.length, 1); assert.match(got[0], /hello/); assert.deepStrictEqual(scripts('https://none.example/'), []); assert.deepStrictEqual(scripts('nonsense'), []);
  const frame = (top) => ({ parent: {}, top: { url: top } }); b.values.adblockWhitelist = ['off.example']; assert.equal(scripts('https://frame.example/', frame(URL1)).length, 1); assert.deepStrictEqual(scripts('https://frame.example/', frame('https://off.example/')), [], 'a frame follows its page'); assert.equal(scripts('https://frame.example/', { parent: null, top: { url: 'https://off.example/' } }).length, 1); assert.equal(scripts('https://frame.example/', { get parent() { throw new Error('gone'); } }).length, 1);
  b.cosmetic = false; assert.deepStrictEqual(scripts(URL1), []); b.cosmetic = undefined; const e = b.engine; b.engine = null; assert.deepStrictEqual(scripts(URL1), []); assert.equal(ipc['@ghostery/adblocker/is-mutation-observer-enabled']({}), false); b.engine = e; assert.equal(await ipc['@ghostery/adblocker/is-mutation-observer-enabled']({}), true);
  const hide = async (sender, url = URL1) => { done.length = 0; await css({ sender, frameId: 1, processId: 1 }, url, undefined); return done.map((d) => d[0]).sort(); }; const other = { ...tab };
  assert.deepStrictEqual(await hide(tab), ['css'], 'its scripts already ran'); assert.match(done[0][1], /\.ad/); assert.deepStrictEqual(await hide(other), ['css', 'js']); b.values.adblockWhitelist = ['site.example']; assert.deepStrictEqual(await hide(other), []); b.values.adblockWhitelist = []; b.cosmetic = false; assert.deepStrictEqual(await hide(other), []);
});

const lists = (t, answer) => { const asked = []; t.mock.method(net, 'fetchBuffer', async (u, o) => { asked.push(u); assert.deepStrictEqual(o, { timeoutMs: 60000 }); const r = answer(u); if (r instanceof Error) throw r; return { status: 200, body: Buffer.from(/resources\.json/.test(u) ? '{"redirects":[],"scriptlets":[]}' : r) }; }); return asked; };
const blocks = (b, host) => { b.ready = true; return b.isAdUrl(`https://${host}/`, 'https://a.example/'); }; const cached = (rules, age) => { const f = path.join(dir, 'adblock-engine-v2.bin'); fs.writeFileSync(f, ElectronBlocker.parse(rules).serialize()); const at = (Date.now() - age) / 1000; fs.utimesSync(f, at, at); };

test('start: the saved lists are used at once and only fetched again after four days', async (t) => {
  const asked = lists(t, () => '||new.example^\n'); cached('||old.example^', 3.9 * DAY); fs.writeFileSync(path.join(dir, 'adblock-engine.bin'), 'x');
  const b = make({ myFilters: '||mine.example^\nnot a rule ###' }); assert.equal(fs.existsSync(path.join(dir, 'adblock-engine.bin')), false, 'the oldest cache is removed'); await b.init();
  assert.deepStrictEqual([asked.length, b.ready, blocks(b, 'old.example'), blocks(b, 'mine.example'), b.saves()], [0, true, true, true, 1]); assert.ok(Math.abs(b.settings.data.adblockUpdatedAt - (Date.now() - 3.9 * DAY)) < 5000);
  cached('||old.example^', 4.1 * DAY); const c = make({ myFilters: '||mine.example^' }); const updated = new Promise((r) => { c.once('updated', r); }); await c.init(); assert.equal(blocks(c, 'old.example'), true, 'not held up by the update'); await updated;
  assert.deepStrictEqual([blocks(c, 'new.example'), blocks(c, 'old.example'), blocks(c, 'mine.example'), c.saves()], [true, false, true, 2]); assert.ok(Date.now() - c.settings.data.adblockUpdatedAt < 5000); assert.ok(asked.includes('https://big.oisd.nl/')); assert.ok(Date.now() - fs.statSync(c.cachePath).mtimeMs < 5000);
});

test('first start: blocks as soon as the main lists are there, the extra one joins; each is fetched once', async (t) => {
  const asked = lists(t, (u) => (u.includes('oisd') ? '||extra.example^' : '||main.example^')); const b = make(); const updated = new Promise((r) => { b.once('updated', r); }); await b.init(); assert.deepStrictEqual([blocks(b, 'main.example'), blocks(b, 'extra.example')], [true, false]); await updated;
  assert.equal(blocks(b, 'extra.example'), true); assert.equal(asked.length, new Set(asked).size); assert.equal(asked.length, adsAndTrackingLists.length + 2);
});

test('lists that don\'t answer: without the network it starts empty, without the extra list it still blocks', async (t) => {
  let up = () => new Error('offline'); lists(t, (u) => up(u)); const real = global.setTimeout; t.mock.method(global, 'setTimeout', (f, ms, ...a) => real(f, Math.min(ms, 1), ...a)); // the engine's own waits between tries
  const b = make(); await b.init(); assert.deepStrictEqual([b.ready, blocks(b, 'main.example'), b.settings.data.adblockUpdatedAt], [true, false, 0]); assert.match(said.join('\n'), /adblock: list fetch failed, starting empty offline/);
  up = (u) => (u.includes('oisd') ? '<html>down</html>' : '||main.example^'); await b.refresh(); assert.equal(blocks(b, 'main.example'), true); assert.match(said.join('\n'), /extra lists failed, using preset only no list came from big\.oisd\.nl/); up = () => ''; const was = b.engine; await b.refresh(); assert.equal(b.engine, was, 'an empty answer changes nothing'); assert.match(said.join('\n'), /refresh failed no list came from/);
  up = () => '||main.example^'; b.cachePath = path.join(dir, 'no', 'such'); await b.refresh(); assert.match(said.join('\n'), /cache not saved/); assert.notEqual(b.engine, was);
});

test('the deceptive-site lists: a day old at most, both or what was there, and saved only when complete', async (t) => {
  let up = (u) => (u.includes('phishing') ? '||one.example^$all' : '||two.example^$all'); const every = lists(t, (u) => up(u)); const asked = () => every.filter((u) => u.includes('phishing-filter')).length; const real = global.setTimeout; t.mock.method(global, 'setTimeout', (f, ms, ...a) => real(f, Math.min(ms, 1), ...a)); const hit = (b, h) => b.isPhishing({ id: 1, url: `https://${h}/`, resourceType: 'mainFrame', method: 'GET' });
  const b = make(); await b.initPhishing(); assert.deepStrictEqual([hit(b, 'one.example'), hit(b, 'two.example'), hit(b, 'ok.example'), asked()], [true, true, false, 1]); const c = make(); await c.initPhishing(); assert.deepStrictEqual([asked(), hit(c, 'one.example')], [1, true], 'from the saved file');
  const old = (Date.now() - 1.1 * DAY) / 1000; fs.utimesSync(b.phishPath, old, old); up = (u) => (u.includes('phishing') ? '||three.example^$all' : new Error('down')); const d = make(); await d.initPhishing(); assert.deepStrictEqual([hit(d, 'one.example'), hit(d, 'three.example')], [true, false], 'the full old one is better than half a new one'); assert.match(said.join('\n'), /a list server did not answer/);
  fs.rmSync(b.phishPath); const e = make(); await e.initPhishing(); assert.equal(hit(e, 'three.example'), true, 'half is better than none'); assert.equal(fs.existsSync(e.phishPath), false);
});

test('My filters: what isn\'t a rule is reported, twenty at most', () => {
  const b = make({ myFilters: Array.from({ length: 23 }, (_, i) => `bad${i}##`).join('\n') + '\n||a.example^' }); const s = b.applyMyFilters(); assert.deepStrictEqual([s.rules, s.bad.length, s.more], [1, 20, 3]); assert.deepStrictEqual(s.bad[0], { line: 1, text: 'bad0##' });
  b.engine = ElectronBlocker.parse('||list.example^'); b.applyMyFilters(); assert.equal(blocks(b, 'a.example'), true); b.values.myFilters = '||b.example^'; assert.deepStrictEqual(b.applyMyFilters(), { rules: 1, bad: [], more: 0 }); assert.deepStrictEqual(['a.example', 'b.example', 'list.example'].map((h) => blocks(b, h)), [false, true, true]);
});

test('"Hide cookie banners" adds EasyList\'s cookie list to the engine; the switch builds it again, off takes it out (1.11.0)', async (t) => {
  const asked = lists(t, (u) => (u.endsWith('/easylist-cookie.txt') ? '##.cookie-banner\n' : '||ads.example^\n||ad2.example^\n||ad3.example^\n||ad4.example^\n'));
  // (real lists: off is ~15 % fewer rules, under the 30 % that refuseShrunk stops; four rules to one keeps that here)
  const values = { adblock: true, adblockWhitelist: [] }; const listeners = [];
  const b = new AdBlocker({ get: (k) => values[k], on: (ev, f) => listeners.push(f), data: {}, store: { save: () => {} } });
  const flip = async (on) => { values.hideCookieBanners = on; listeners.forEach((f) => f({ hideCookieBanners: on })); await new Promise((r) => b.once('updated', r)); };
  const hides = () => b.engine.getCosmeticsFilters({ url: 'https://news.example/', hostname: 'news.example', domain: 'news.example', classes: ['cookie-banner'] }).styles.includes('.cookie-banner');
  b.engine = await b.build(); b.ready = true;
  assert.ok(!asked.some((u) => u.endsWith('/easylist-cookie.txt')), 'off by default: not even downloaded');
  assert.ok(!hides());
  await flip(true);
  assert.ok(asked.some((u) => u.endsWith('/easylist-cookie.txt')));
  assert.ok(hides(), 'the banner is hidden');
  await flip(false);
  assert.ok(!hides(), 'switched off, the banner shows again');
});

test('"Hide cookie banners" switched on and off quickly: the last choice wins, even if its build finishes first (1.11.0 review)', async (t) => {
  let slow = null; // the cookie list's download, held until the off build is done
  t.mock.method(net, 'fetchBuffer', async (u) => {
    if (u.endsWith('/easylist-cookie.txt')) await new Promise((r) => { slow = r; });
    return { status: 200, body: Buffer.from(/resources\.json/.test(u) ? '{"redirects":[],"scriptlets":[]}' : u.endsWith('/easylist-cookie.txt') ? '##.cookie-banner\n' : '||ads.example^\n||ad2.example^\n||ad3.example^\n||ad4.example^\n') };
  });
  const values = { adblock: true, adblockWhitelist: [] }; const listeners = [];
  const b = new AdBlocker({ get: (k) => values[k], on: (ev, f) => listeners.push(f), data: {}, store: { save: () => {} } });
  const hides = () => b.engine.getCosmeticsFilters({ url: 'https://news.example/', hostname: 'news.example', domain: 'news.example', classes: ['cookie-banner'] }).styles.includes('.cookie-banner');
  b.engine = await b.build(); b.ready = true;
  const flip = (on) => { values.hideCookieBanners = on; listeners.forEach((f) => f({ hideCookieBanners: on })); };
  flip(true);
  await new Promise((r) => setTimeout(r, 50));
  flip(false);
  await new Promise((r) => b.once('updated', r)); // the off build
  slow(); await new Promise((r) => setTimeout(r, 300)); // the on build finishes last
  assert.ok(!hides(), 'switched off last: no banner hiding');
  const saved = ElectronBlocker.deserialize(fs.readFileSync(b.cachePath));
  assert.ok(!saved.getCosmeticsFilters({ url: 'https://news.example/', hostname: 'news.example', domain: 'news.example', classes: ['cookie-banner'] }).styles.includes('.cookie-banner'), 'nor is the older build saved for the next start');
});
