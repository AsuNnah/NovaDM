'use strict';
// The scripts NovaDM runs inside pages (detect-preload.js, shield-preload.js, siteext-preload.js with siteext-host.js),
// loaded here into a small made-up page. The in-app tests (framescripts, siteext, earlyjs) try them in a real one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { EventEmitter } = require('events');

/** A browser script as a function of the globals it uses; named as its file, so test coverage counts it. */
function script(names, p, parsingContext) {
  const f = path.join(__dirname, '..', 'src', p);
  return vm.compileFunction(fs.readFileSync(f, 'utf8'), names, { filename: pathToFileURL(f).href, parsingContext });
}

// Electron hands a function to the page by its text, which test coverage can't count. So the page's functions are tried both ways:
// by their text (do they work without the rest of the file?) and, with `direct`, as the functions of the file itself.
let direct = false;
// eslint-disable-next-line slop/test-without-assert -- the asserts are in fn
const bothWays = (name, fn) => { for (const d of [false, true]) test(`${name}${d ? ' (counted)' : ''}`, async () => { direct = d; try { await fn(); } finally { direct = false; } }); };

/** A page: run `file` in it as a preload. opts: { url, frame, ipc: { channel: answer }, page: globals of the page, system, find: { selector: [elements] } } */
function load(name, { url = 'https://site.example/a', frame = false, ipc = {}, page = {}, system = 'win32', find = {} } = {}) {
  const u = new URL(url);
  const sent = []; const asked = []; const listeners = {}; const exposed = {};
  const world = vm.createContext({ ...page }); // the page's own JavaScript world
  const ipcRenderer = Object.assign(new EventEmitter(), {
    sendSync: (ch, arg) => { asked.push([ch, arg]); if (ipc[ch] instanceof Error) throw ipc[ch]; return ipc[ch]; },
    send: (ch, m) => sent.push(m && m.ch ? [m.ch, m.payload] : [ch, m]),
    invoke: async (ch, ...a) => { asked.push([ch, ...a]); if (ipc[ch] instanceof Error) throw ipc[ch]; return ipc[ch]; },
  });
  const electron = { ipcRenderer, contextBridge: {
    executeInMainWorld: ({ func, args = [] }) => (direct ? func : vm.runInContext(`(${func})`, world))(...args),
    exposeInMainWorld: (k, v) => { exposed[k] = v; },
  } };
  const document = { readyState: 'loading', title: 'T', scripts: page.scripts || [], body: null, documentElement: { hasAttribute: (a) => a === find.html }, head: { appendChild() {} }, createElement: () => ({ remove() {} }), querySelector: (q) => (find[q] || [])[0] || null, querySelectorAll: (q) => find[q] || [], addEventListener: (n, f) => { listeners[n] = f; } };
  const window = { addEventListener: (n, f) => { listeners[n] = f; } }; window.top = frame ? {} : window;
  const location = { href: u.href, protocol: u.protocol, host: u.host, hostname: u.hostname, pathname: u.pathname, search: u.search };
  const globals = { window, document, location, MutationObserver: class { observe() {} }, setInterval: () => 0, setTimeout: (f) => f(), process: { platform: system } };
  if (direct) { // one world for both, the page's things first
    Object.assign(world, globals, page, { window: Object.assign(window, page.window), document: { ...document, ...page.document } });
    script(['require'], `main/${name}`, world)(() => electron);
  } else script(['require', ...Object.keys(globals)], `main/${name}`)(() => electron, ...Object.values(globals));
  return { sent, asked, listeners, exposed, world, window, ipcRenderer };
}

test('REQ-316: the page and every embedded frame ask for their ad-block scripts and run them in the page\'s world', () => {
  const ipc = { 'novadm:adblock-scripts': ['var first = 1; globalThis.ran = 1;', 'throw new Error("one bad rule")', 'globalThis.ran += 1;'] };
  for (const frame of [false, true]) {
    const p = load('detect-preload.js', { url: 'https://player.example/e/1', frame, ipc });
    assert.deepStrictEqual(p.asked, [['novadm:adblock-scripts', 'https://player.example/e/1']]);
    assert.equal(p.world.ran, 2, 'a rule that fails doesn\'t stop the next');
    assert.equal(p.world.first, undefined, 'nothing extra is left for the page to see');
  }
  assert.deepStrictEqual(load('detect-preload.js', { url: 'app://ui/newtab.html', ipc }).asked, [], 'not on NovaDM\'s own pages');
  assert.doesNotThrow(() => load('detect-preload.js', { ipc: { 'novadm:adblock-scripts': new Error('no answer') } }));
});

test('only NovaDM\'s own top page gets the bridge to the settings', () => {
  assert.ok(load('detect-preload.js', { url: 'app://ui/settings.html' }).exposed.novadmInternal);
  for (const o of [{ url: 'https://ui/settings.html' }, { url: 'app://ui/settings.html', frame: true }, { url: 'app://other/settings.html' }, { url: 'app://ui/x/settings.html' }]) {
    assert.deepStrictEqual(Object.keys(load('detect-preload.js', o).exposed), [], JSON.stringify(o));
  }
});

test('only real clicks on web links count for the pop-up guard; Alt+click downloads', () => {
  const p = load('detect-preload.js');
  const click = (o, href = 'https://b.example/x') => { let stopped = false; p.sent.length = 0; p.listeners.click({ type: 'click', isTrusted: true, button: 0, target: { closest: () => (href ? { href } : null) }, preventDefault() { stopped = true; }, stopPropagation() {}, ...o }); return [...p.sent.map(([ch, m]) => [ch, m.href, m.mods]), stopped]; };
  assert.deepStrictEqual(click({}), [['novadm:link-click', 'https://b.example/x', false], false]);
  assert.deepStrictEqual(click({ ctrlKey: true }), [['novadm:link-click', 'https://b.example/x', true], false]);
  assert.deepStrictEqual(click({ altKey: true }), [['novadm:download-link', 'https://b.example/x', undefined], true]);
  for (const none of [click({ isTrusted: false }), click({}, null), click({}, 'javascript:void 0')]) assert.deepStrictEqual(none, [false]);
  assert.equal(load('detect-preload.js', { frame: true }).listeners.click, undefined);
});

test('a player\'s own script is read in frames too, up to 1 MB', () => {
  const s = (t) => ({ src: '', textContent: t });
  const big = 'x.m3u8'.padEnd(499 * 1024, ' ');
  const p = load('detect-preload.js', { frame: true, page: { scripts: [s('file:"a.m3u8"'), s('unrelated'), { src: 'x.js', textContent: '' }, s('.m3u8'.padEnd(600 * 1024)), s(big), s(big), s(big)] } });
  p.listeners.DOMContentLoaded();
  assert.deepStrictEqual(p.sent.map(([ch, m]) => [ch, m.base, m.texts.length]), [['novadm:player-scripts', 'https://site.example/a', 3]]);
});

test('Linux: a passkey request ends at once, so the site offers the password; other sign-ins work', async () => {
  const page = () => ({ window: { PublicKeyCredential: { isConditionalMediationAvailable: async () => true } }, navigator: { credentials: { get: async () => 'password', create: async () => 'made' } }, DOMException });
  const linux = page(); load('detect-preload.js', { system: 'linux', page: linux });
  await assert.rejects(linux.navigator.credentials.get({ publicKey: {} }), { name: 'NotAllowedError' }); await assert.rejects(linux.navigator.credentials.create({ publicKey: {} }), { name: 'NotAllowedError' });
  assert.deepStrictEqual([await linux.navigator.credentials.get({ password: true }), await linux.navigator.credentials.create(), await linux.window.PublicKeyCredential.isConditionalMediationAvailable()], ['password', 'made', false]);
  const windows = page(); load('detect-preload.js', { page: windows }); assert.equal(await windows.navigator.credentials.get({ publicKey: {} }), 'password', 'Windows has its own dialog');
});

test('a loaded page reports its title and picture, its media and files, its real address (AMP) and whether it is an article', () => {
  const attr = (o) => ({ ...o, getAttribute: (k) => o[k], textContent: o.text || '' });
  const para = (n, more) => ({ className: '', id: '', offsetHeight: 10, textContent: 'x'.repeat(n), ...more });
  const find = {
    html: 'amp', 'link[rel="canonical"][href]': [attr({ href: '/real#top' })], 'meta[name="twitter:image"]': [attr({ content: '/pic.jpg' })],
    'video, audio': [{ tagName: 'VIDEO', src: 'blob:https://site.example/1', querySelectorAll: () => [{ src: 'https://cdn.example/v.mp4', type: 'video/mp4' }, { src: 'https://cdn.example/a.m4a', type: 'audio/mp4' }] }, { tagName: 'AUDIO', src: 'https://cdn.example/s', querySelectorAll: () => [] }],
    'a[href]': [attr({ href: 'https://site.example/x.m3u8?a', text: ' Live ' }), attr({ href: 'https://site.example/doc.PDF' }), attr({ href: 'https://site.example/page' }), attr({ href: 'file:///c.mp4' })],
    'p, pre, article': [para(540), para(100), para(9000, { className: 'comment' }), para(9000, { offsetHeight: 0 })],
  };
  const run = (f) => { const p = load('detect-preload.js', { find: f }); p.listeners.DOMContentLoaded(); p.listeners.load(); return Object.fromEntries(p.sent); };
  const got = run(find);
  assert.deepStrictEqual(got['novadm:page-meta'], { url: 'https://site.example/a', title: 'T', thumbnail: 'https://site.example/pic.jpg' });
  assert.deepStrictEqual(got['novadm:dom-media'].map((m) => [m.url.split('/').pop(), m.kind, m.name]), [['v.mp4', 'video', ''], ['a.m4a', 'audio', ''], ['s', 'audio', ''], ['x.m3u8?a', 'media', 'Live'], ['doc.PDF', 'file', '']]);
  assert.deepStrictEqual(got['novadm:amp'], { canonical: 'https://site.example/real#top', from: 'https://site.example/a' });
  assert.equal(got['novadm:readable'].ok, false, 'one paragraph, hidden text and comments are no article');
  const plain = run({ 'p, pre, article': [para(540), para(140 + 21)], 'link[rel="canonical"][href]': [attr({ href: '/real' })] });
  assert.deepStrictEqual([plain['novadm:readable'].ok, plain['novadm:amp'], plain['novadm:dom-media']], [true, undefined, undefined]);
});

test('only the page itself can report protected video, not a frame in it', () => {
  const p = load('detect-preload.js'); p.listeners.message({ source: {}, data: { __novadmEme: 1, keySystem: 'x' } }); assert.deepStrictEqual(p.sent, []);
  p.listeners.message({ source: p.window, data: { __novadmEme: 1, keySystem: 'com.widevine.alpha' } }); assert.deepStrictEqual(p.sent, [['novadm:eme', { keySystem: 'com.widevine.alpha' }]]);
});

// ---- shield-preload.js ----
function shield(cfg, url) {
  class Navigator { get hardwareConcurrency() { return 40; } getBattery() {} get usb() { return {}; } }
  class Screen { get width() { return 1234; } }
  class CanvasRenderingContext2D { getImageData(_x, _y, w, h) { return { data: new Uint8ClampedArray(w * h * 4).fill(9) }; } putImageData(d) { this.put = d.data; } }
  class HTMLCanvasElement { constructor() { this.width = 64; this.height = 4; this.ctx = new CanvasRenderingContext2D(); } getContext(t) { return t === '2d' ? this.ctx : { type: t }; } toDataURL() { return this.ctx.put ? 'changed' : 'exact'; } toBlob() {} }
  class AudioBuffer { getChannelData() { return new Float32Array(300).fill(0.5); } }
  class HTMLMediaElement { play() { return 'playing'; } }
  const events = {}; const seen = [];
  const page = { Navigator, Screen, CanvasRenderingContext2D, HTMLCanvasElement, AudioBuffer, HTMLMediaElement, Uint8ClampedArray, Float32Array, DOMException, setTimeout: () => 0,
    ImageData: class { constructor(w, h) { this.data = new Uint8ClampedArray(w * h * 4); } }, document: { createElement: () => new HTMLCanvasElement() }, addEventListener: (n, f) => { events[n] = f; }, MutationObserver: class { constructor(f) { seen.push(f); } observe() {} } };
  load('shield-preload.js', { url, ipc: { 'novadm:shield-config': cfg }, page });
  return { nav: new Navigator(), screen: new Screen(), canvas: new HTMLCanvasElement(), ctx: new CanvasRenderingContext2D(), audio: new AudioBuffer(), media: new HTMLMediaElement(), events, seen };
}
const pixels = (s) => [...s.ctx.getImageData(0, 0, 64, 4).data];

bothWays('Guard, fingerprinting on: read-outs differ a little per site and stay the same within one', () => {
  const a = shield({ fingerprinting: 'standard', seed: 12345 }); const same = shield({ fingerprinting: 'standard', seed: 12345 }); const other = shield({ fingerprinting: 'standard', seed: 777 });
  const changed = pixels(a).filter((v) => v !== 9).length;
  assert.ok(changed > 0 && changed < 20, `${changed} of 1024 values`);
  assert.deepStrictEqual(pixels(a), pixels(same)); assert.notDeepStrictEqual(pixels(a), pixels(other));
  assert.equal(a.canvas.toDataURL(), 'changed'); assert.ok(a.canvas.ctx.put.some((v) => v !== 9));
  assert.ok(a.audio.getChannelData(0).some((v) => v !== 0.5));
  assert.equal(a.nav.hardwareConcurrency, 40, 'the rest is left alone: sites would notice');
});

bothWays('Guard, Strict: the same blank answers for everyone', () => {
  const s = shield({ fingerprinting: 'strict', seed: 1 });
  assert.deepStrictEqual([s.nav.hardwareConcurrency, s.screen.width, s.nav.usb, s.nav.getBattery], [4, 1920, undefined, undefined]);
  assert.ok(pixels(s).every((v) => v === 0) && s.audio.getChannelData(0).every((v) => v === 0));
  assert.equal(s.canvas.getContext('webgl2'), null); assert.ok(s.canvas.getContext('2d'));
});

bothWays('Guard, off or on a captcha: nothing is changed', () => {
  for (const s of [shield({ fingerprinting: 'off', seed: 1 }), shield(null), shield({ fingerprinting: 'strict', seed: 1 }, 'https://challenges.cloudflare.com/x'), shield({ fingerprinting: 'strict', seed: 1 }, 'https://www.google.com/recaptcha/api2')]) {
    assert.deepStrictEqual([s.nav.hardwareConcurrency, pixels(s).every((v) => v === 9)], [40, true]);
  }
  assert.equal(shield({ fingerprinting: 'strict', seed: 1 }, 'https://www.google.com/search').nav.hardwareConcurrency, 4, 'the rest of that site is not a captcha');
});

bothWays('click to play: sound and video start after a real click only', async () => {
  const s = shield({ fingerprinting: 'off', clickToPlay: true });
  await assert.rejects(s.media.play(), { name: 'NotAllowedError' });
  s.events.pointerdown({ isTrusted: false }); await assert.rejects(s.media.play());
  const added = Object.assign(Object.create(Object.getPrototypeOf(s.media)), { autoplay: true }); s.seen[0]([{ addedNodes: [added, { nodeType: 3 }] }]); assert.deepStrictEqual([added.autoplay, added.preload], [false, 'none']);
  s.events.pointerdown({ isTrusted: true }); assert.equal(s.media.play(), 'playing');
});

bothWays('pages find the window.chrome of a real Chrome; what a page already has stays', () => {
  const page = { window: {}, performance: { timeOrigin: 5000, now: () => 7 } };
  const c = load('shield-preload.js', { page }).world.window.chrome;
  assert.deepStrictEqual([c.app.getIsInstalled(), c.app.getDetails(), c.csi().pageT, c.csi().startE, c.loadTimes().requestTime, 'runtime' in c], [false, null, 7, 5000, 5, false]);
  const own = { app: 1, csi: 2, loadTimes: 3 }; load('shield-preload.js', { page: { window: { chrome: own }, performance: page.performance } }); assert.deepStrictEqual(own, { app: 1, csi: 2, loadTimes: 3 });
  const internal = { window: {}, performance: page.performance }; assert.equal(load('shield-preload.js', { url: 'app://ui/newtab.html', page: internal }).world.window.chrome, undefined);
});

test('a password is reported once, when the user sends it: with the form, a button in it, or Enter', () => {
  const box = (value) => ({ value, type: 'password' }); const form = (...boxes) => ({ querySelectorAll: () => boxes });
  const p = load('shield-preload.js', { url: 'http://site.example/login' }); const l = p.listeners;
  l.submit({ isTrusted: false, target: form(box('secret-0')) }); l.submit({ isTrusted: true, target: form(box('abc'), box('')) }); l.submit({ isTrusted: true, target: null });
  assert.deepStrictEqual(p.sent, [], 'not when a script does it, not when nothing worth checking is typed');
  l.submit({ isTrusted: true, target: form(box('secret-1')) }); l.submit({ isTrusted: true, target: form(box('secret-1')) });
  l.click({ isTrusted: true, target: { closest: (q) => (q === 'form' ? form(box('secret-2')) : { form: null, closest: () => form(box('secret-2')) }) } }); l.click({ isTrusted: true, target: { closest: () => null } });
  l.keydown({ isTrusted: true, key: 'a', target: { type: 'password', form: form(box('secret-3')) } }); l.keydown({ isTrusted: true, key: 'Enter', target: { type: 'text', form: form(box('secret-3')) } });
  l.keydown({ isTrusted: true, key: 'Enter', target: { type: 'password', form: form(box('secret-4')) } });
  assert.deepStrictEqual(p.sent, ['secret-1', 'secret-2', 'secret-4'].map((password) => ['novadm:password-sent', { password, secure: false }]));
});

bothWays('the extension store: "Switch to Chrome" is hidden, the page around it is not', () => {
  const box = (text, parent, dialog) => ({ innerText: text, parentElement: parent, hidden: false, closest() { return dialog || null; }, style: { setProperty(k, v) { if (k === 'display' && v === 'none') this.of.hidden = true; } } });
  const own = (e) => { e.style.of = e; return e; };
  const body = own(box('x'.repeat(5000), null)); const main = own(box('x'.repeat(400), body)); const banner = own(box('Switch to Chrome to install', main)); const line = own(box('Switch to Chrome', banner));
  const popup = own(box('', body)); const inPopup = own(box('Switch to Chrome?', popup, popup)); const other = own(box('Reviews', main));
  const nodes = [{ nodeValue: 'Switch to Chrome', parentElement: line }, { nodeValue: 'Switch to Chrome?', parentElement: inPopup }, { nodeValue: 'Reviews', parentElement: other }, { nodeValue: 'Switch to Chrome', parentElement: null }];
  let changed; let frames = 0; const queue = [];
  const page = { NodeFilter: { SHOW_TEXT: 4 }, performance: { timeOrigin: 0, now: () => 0 }, window: {}, requestAnimationFrame: (f) => { frames++; queue.push(f); }, MutationObserver: class { constructor(f) { changed = f; } observe() {} },
    document: { body, createTreeWalker: () => { const left = [...nodes]; return { nextNode: () => left.shift() }; } } };
  load('shield-preload.js', { url: 'https://chromewebstore.google.com/detail/x', page });
  changed(); changed(); assert.equal(frames, 1, 'many changes at once are looked at once'); queue.shift()();
  assert.deepStrictEqual([banner, popup, main, body, other].map((e) => e.hidden), [true, true, false, false, false]);
  changed(); assert.equal(frames, 2);
});

// ---- siteext-preload.js with siteext-host.js ----
/** Run an extension's code for a page; resolves with what it reported. */
async function extension(code, answer) {
  const p = load('siteext-preload.js', { ipc: { 'siteext:fetch': answer } });
  script(['window'], 'ui/siteext-host.js')({ __novadmHost: p.exposed.__novadmHost });
  assert.deepStrictEqual(p.sent, [], 'nothing before it is asked');
  p.ipcRenderer.emit('siteext:run', {}, { code, page: { url: 'https://a.example/7' } });
  while (!p.sent.length) await new Promise((r) => setImmediate(r));
  return { asked: p.asked, sent: p.sent };
}

test('a site extension: what it finds is reported, and it reads only through NovaDM', async () => {
  const r = await extension("novadm.onResolve(async (page) => { const j = await novadm.fetchJson('https://a.example/api', { headers: { accept: 'x' } }); return [{ url: page.url + j.file, f: () => 1 }]; });", { status: 200, text: '{"file":"/v.mp4"}' });
  assert.deepStrictEqual(r.sent, [['siteext:done', { items: [{ url: 'https://a.example/7/v.mp4' }] }]]);
  assert.deepStrictEqual(r.asked, [['siteext:fetch', 'https://a.example/api', { headers: { accept: 'x' } }]]);
});

test('a site extension that fails says why', async () => {
  for (const [code, answer, why] of [['let x =', '', /./], ['1', '', /did not call novadm.onResolve/], ["novadm.onResolve(() => novadm.fetchText('https://b.example/'))", new Error('may not read b.example'), /may not read/]]) {
    const { sent } = await extension(code, answer);
    assert.match(sent[0][1].error, why, code);
  }
  assert.deepStrictEqual((await extension('novadm.onResolve(() => null)')).sent[0][1], { items: [] }, 'nothing found is not an error');
});
