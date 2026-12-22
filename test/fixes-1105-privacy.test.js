'use strict';
// 1.10.5, private windows, sign-ins, backups, extensions and what goes to other programs and sites: each case failed
// before its fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const net = require('../src/main/net');

test('what a private tab opens stays in the private window', () => {
  const { Browser } = require('../src/main/browser');
  const made = [];
  const b = Object.assign(Object.create(Browser.prototype), {
    tabs: new Map([[1, { id: 1, incognito: true, win: 'private' }], [2, { id: 2, incognito: false, win: 'normal' }]]), groups: { normal: { parentView: {}, order: [2] }, private: { parentView: {}, order: [1] } }, cur: 'private',
    normalWindow: () => 'normal', _createTab(o) { made.push([this.cur, !!o.incognito]); return 3; },
  });
  b.createTab({ url: 'view-source:https://example.com/', openerPartition: 1 }); // Ctrl+U, a middle-clicked bookmark
  b.createTab({ url: 'https://example.com/', openerPartition: 2 });
  assert.deepStrictEqual(made, [['private', true], ['normal', false]]);
  const main = src('main/main.js'); const ipc = src('main/ipc.js');
  assert.match(ipc, /createTab\(\{ url: a\.url, incognito: priv, load \}\)/, 'an allowed pop-up'); assert.match(ipc, /url: r\.pageUrl, incognito: !!r\.incognito/, 'Open download page');
  assert.match(main, /reviewed: true, [^\n]*incognito:/, '"Remember" for a reviewed pop-up');
});

test('NovaDM\'s own windows load no picture from a site themselves', () => {
  for (const page of ['chrome', 'panel']) assert.ok(!/img-src[^;]*https?:/.test(src(`ui/${page}.html`)), page);
  assert.ok(!/favicon: tab\.favicon/.test(src('main/browser.js')));
});

test('a saved password goes out over https, or plain http only where the user said so', () => {
  const { signInFor } = require('../src/main/rules');
  const list = [{ site: 'bank.example', user: 'me' }, { site: 'http://old.example', user: 'me' }, { site: '192.168.1.1', user: 'admin' }, { site: '8.8.4.4', user: 'me' }];
  const ok = (url, host = new URL(url).hostname) => !!signInFor(list, url, host);
  assert.deepStrictEqual([ok('https://bank.example/'), ok('http://bank.example/'), ok('http://www.bank.example/'), ok('https://other.example/', 'bank.example'), ok('http://old.example/'), ok('http://192.168.1.1/'), ok('http://8.8.4.4/')],
    [true, false, false, false, true, true, false]);
});

test('a backup brings only filters that block or hide', () => {
  const { importData } = require('../src/main/backup');
  const good = ['! my list', '||ads.example^', '||ads.example^$script,third-party,domain=a.example|b.example', 'site.example##.banner', '##.ad:has(> img)', '/banner/*/img^'];
  const bad = ['site.example##+js(trusted-rpnt, a, b)', '##^script:has-text(x)', 'a.example#$#body { background: url(https://x.example) }', 'a.example#?#.x', 'a.example##.x:style(color: red)', '||a.example^$redirect=noop.js', '||a.example^$csp=script-src *', '||a.example^$removeparam=x', '||a.example^$replace=/a/b/', '@@||a.example^', 'a.example#@#.x', 'a.example#%#alert(1)', '||a.example^$script,redirect-rule=x', "*$csp=img-src 'none'; report-uri https://x.example/r?\\$script", '*$csp=x$script', "*$csp=img-src 'none'; report-uri https://x.example/r##x"];
  const settings = { data: {}, set(p) { Object.assign(this.data, p); return p; } };
  importData({ app: 'NovaDM', format: 1, settings: { myFilters: [...good, ...bad].join('\n') } }, { settings, downloads: { records: new Map() } });
  assert.deepStrictEqual(settings.data.myFilters.split('\n'), good);
});

test('an extension update that asks for more waits for the user; a declined one changes nothing', async (t) => {
  const { askingUpdates } = require('../src/main/extension-manifest');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ext-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pack = (name, m) => { const d = path.join(dir, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ version: name, ...m })); return d; };
  const old = { id: 'a', name: 'Notes', manifest: { permissions: ['storage'] } };
  const did = []; const asked = [];
  const api = { getAllExtensions: () => [old], getExtension: () => old, removeExtension: () => did.push('remove'), loadExtension: async (d) => did.push(path.basename(d)) };
  let answer = false;
  const s = askingUpdates(api, async (_o, m, more) => { asked.push(more); assert.deepStrictEqual(fs.readdirSync(dir).filter((x) => x === m.version), [], 'not where the next start would load it'); return answer; }, path.join(dir, 'waiting'));
  const update = async (d) => { s.extensions.removeExtension('a'); await s.extensions.loadExtension(d); }; // what the library does
  await update(pack('2', { permissions: ['storage'] })); assert.deepStrictEqual([did, asked], [['remove', '2'], []]);
  const greedy = pack('3', { permissions: ['storage', 'cookies'], host_permissions: ['<all_urls>'] });
  await assert.rejects(update(greedy), /declined/);
  assert.deepStrictEqual([did, asked, fs.existsSync(greedy), s.extensions.getAllExtensions()], [['remove', '2'], [['cookies', '<all_urls>']], false, []]);
  answer = true; await update(pack('4', { content_scripts: [{ matches: ['https://example.com/*'] }] })); assert.strictEqual(did.at(-1), '4');
  assert.match(src('main/extensions.js'), /autoUpdate: false/);
});

test('the webhook goes through the browser\'s network, and extensions wait while a profile is on', () => {
  assert.match(src('main/main.js'), /sendWebhook\([^\n]*, viaProxy\)/);
  const x = src('main/extensions.js'); assert.ok(x.indexOf('globalThis.fetch = (') < x.indexOf("require('electron-chrome-web-store')"));
});

test('a download from another site gets the page\'s site as Referer, not its whole address', () => {
  const page = 'https://mail.example.com/inbox?token=abc';
  assert.deepStrictEqual(['https://cdn.example.com/a', 'https://other.example/a', 'http://other.example/a'].map((u) => net.refererFor(page, u)), [page, 'https://mail.example.com/', '']);
  assert.strictEqual(net.refererFor('novadm://newtab', 'https://other.example/a'), '');
  const { specFromUrl } = require('../src/main/add-flow');
  assert.strictEqual(specFromUrl('https://other.example/a.zip', { pageUrl: page }).headers.referer, 'https://mail.example.com/');
});

test('the problem report does not name the sites of private downloads', async () => {
  const text = src('main/diagnostics.js'); assert.ok(!/new URL\(d\.pageUrl/.test(text.replace(/const siteName = [^\n]*/, ''))); assert.match(text, /siteName = \(d\) => \{ if \(d\.incognito\) return 'a private tab'/);
});

test('a video of the page before does not show up on the next page', async () => {
  const { MediaRegistry } = require('../src/main/media/registry');
  for (const [name, body] of [['a.m3u8', '#EXTM3U\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST\n'], ['a.mpd', '<MPD type="static" mediaPresentationDuration="PT1S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" height="720"><BaseURL>v.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>']]) {
    for (const stays of [true, false]) {
      let answer; const m = new MediaRegistry({ getSetting: () => 0, fetchText: () => new Promise((r) => { answer = () => r({ text: body, finalUrl: `https://old.example/${name}` }); }) });
      m.resetTab(1, 'https://old.example/');
      const job = m[name === 'a.mpd' ? 'analyzeDash' : 'analyzeHls'](1, `https://old.example/${name}`, {}, Date.now());
      if (!stays) m.resetTab(1, 'https://new.example/');
      answer(); await job;
      assert.strictEqual(m.list(1).items.length, stays ? 1 : 0, `${name} ${stays}`);
    }
  }
});

test('a playlist that comes gzip-compressed unasked is read', async () => {
  const { Readable } = require('stream'); const body = zlib.gzipSync('#EXTM3U\n');
  const opener = async () => ({ res: Readable.from([body]), status: 200, headers: { 'content-encoding': 'gzip' }, finalUrl: 'x', abort() {} });
  assert.strictEqual((await net.fetchText('https://example.com/a', { opener })).text, '#EXTM3U\n');
  await assert.rejects(net.fetchText('https://example.com/a', { opener: async () => ({ ...(await opener()), res: Readable.from([zlib.gzipSync(Buffer.alloc(1e6))]) }), maxBytes: 5000 }), /larger|too large|ERR_BUFFER/i);
});

test('changed proxy settings: new requests do not get the connections that are closing', async () => {
  const { Transport } = require('../src/main/transport');
  const t = Object.assign(Object.create(Transport.prototype), { agents: new Map([['a', { close: () => new Promise(() => {}) }]]) });
  t.close(); assert.strictEqual(t.agents.size, 0);
});

test('a muted tab is still muted after it was unloaded', () => { assert.match(src('main/browser.js'), /if \(tab\.muted\) view\.webContents\.setAudioMuted\(true\)/); });

test('small ones: program arguments, link parameters, magnet links of site extensions, .mpd links', () => {
  const { buildArgs } = require('../src/main/hooks');
  assert.deepStrictEqual(buildArgs('--log C:\\Temp\\log.txt --in "{file}" --t=\'a b\' it\'s', { savePath: '/x/a b.zip', name: 'a b.zip', sources: [] }), ['--log', 'C:\\Temp\\log.txt', '--in', '/x/a b.zip', '--t=a b', "it's"]);
  const { stripTrackingParams } = require('../src/main/shields');
  assert.strictEqual(stripTrackingParams('https://a.example/x?q=a%20b&fbclid=1&flag'), 'https://a.example/x?q=a%20b&flag');
  assert.strictEqual(stripTrackingParams('https://a.example/x?fbclid=1#top'), 'https://a.example/x#top');
  const { downloadSpec } = require('../src/main/media/download-spec');
  assert.strictEqual(downloadSpec({ kind: 'file', url: `magnet:?xt=urn:btih:${'a'.repeat(40)}`, variants: [], headers: {} }, {}).kind, 'torrent');
  const { buildContextMenuTemplate } = require('../src/main/contextmenu'); const added = [];
  const items = buildContextMenuTemplate({ tab: { url: 'https://a.example/', id: 1, wc: { navigationHistory: { canGoBack() {}, canGoForward() {} } } }, params: { linkURL: 'https://a.example/v.mpd', editFlags: {} }, browser: {}, downloads: {}, settings: { get: () => true }, addDownload: (s) => added.push(s) });
  items.find((i) => i.label === 'Download link').click(); assert.strictEqual(added[0].kind, 'dash');
});

test('sound as .m4a: any sound an MP4 can hold', () => {
  const { FFmpeg } = require('../src/main/ffmpeg'); let args;
  FFmpeg.prototype.extractAudio.call({ run: (a) => { args = a; } }, 'a.webm', 'a.m4a'); assert.match(args.join(' '), /-c:a copy -f mp4 a\.m4a$/);
});

test('the local API proves itself: HMAC of the caller\'s number, bound to its port', async (t) => {
  const { LocalApi } = require('../src/main/api'); const store = { apiEnabled: true, apiPort: 0, apiKey: 'pair-key' };
  const api = new LocalApi({ settings: { get: (k) => store[k], set: (p) => Object.assign(store, p) }, downloads: {}, version: '1' });
  const { port } = await api.update(); t.after(() => api.stop());
  const nonce = 'ab'.repeat(16); const ping = await (await fetch(`http://127.0.0.1:${port}/api/v1/ping?nonce=${nonce}`)).json();
  assert.strictEqual(ping.proof, require('crypto').createHmac('sha256', 'pair-key').update(`${port}:${nonce}`).digest('hex'));
  assert.strictEqual((await (await fetch(`http://127.0.0.1:${port}/api/v1/ping?nonce=x`)).json()).proof, undefined);
});

test('a playlist on one site that names a video on another does not get it the sign-in header', async () => {
  const { MediaRegistry } = require('../src/main/media/registry'); const { downloadSpec } = require('../src/main/media/download-spec'); const seen = [];
  const body = { 'https://site.example/m.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://other.example/v.m3u8\n', 'https://other.example/v.m3u8': '#EXTM3U\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST\n' };
  const m = new MediaRegistry({ getSetting: () => 0, fetchText: async (u, o) => { seen.push([u, o.headers.authorization]); return { text: body[u], finalUrl: u }; } });
  m.resetTab(1, 'https://site.example/');
  await m.analyzeHls(1, 'https://site.example/m.m3u8', { authorization: 'Bearer X' }, Date.now());
  assert.deepStrictEqual(seen, [['https://site.example/m.m3u8', 'Bearer X'], ['https://other.example/v.m3u8', undefined]]);
  const item = [...m.tabs.get(1).items.values()][0];
  const spec = downloadSpec({ ...item, headers: { authorization: 'Bearer X' }, pageUrl: 'https://site.example/' }, {});
  assert.deepStrictEqual([spec.headers.authorization, spec.pageUrl, spec.size], [undefined, 'https://site.example/', item.variants[0].sizeEstimate]);
  m.tabs.get(1).copies.push(['https://site.example/gone.m3u8', 'https://other.example/v2.m3u8']); seen.length = 0;
  m.tryNextCopy(1, 'https://site.example/gone.m3u8', { authorization: 'Bearer X' }, Date.now());
  assert.deepStrictEqual(seen, [['https://other.example/v2.m3u8', undefined]], 'the next copy the page lists');
  assert.match(src('main/main.js'), /net\.headersFor\(full\.headers/, '"Refresh link"');
});

test('the grabber and the local API name only the site a link comes from', () => {
  assert.match(src('main/ipc.js'), /referer: net\.refererFor\(it\.pageUrl, it\.url\)/);
  const { LocalApi } = require('../src/main/api'); const got = [];
  LocalApi.prototype.add.call({ downloads: { add: (s) => { got.push(s.headers.referer); return { id: '1' }; } } }, { urls: ['https://a.example/x', 'https://b.example/x'], referer: 'https://a.example/page?id=1', start: true });
  assert.deepStrictEqual(got, ['https://a.example/page?id=1', 'https://a.example/']);
});

test('the problem report leaves out what went wrong in a private download, which can name the site', () => {
  assert.strictEqual((src('main/diagnostics.js').match(/d\.error(?!Code)/g) || []).length, (src('main/diagnostics.js').match(/!d\.incognito \? ' ' \+ d\.error|d\.error && !d\.incognito|d\.incognito \? '' : d\.error/g) || []).length + 1);
});
