'use strict';
// grabber.js: "Grab content" on a page. The scan script runs here against a small made-up document.
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { scanTab, normalize, kindForUrl } = require('../src/main/grabber');

const PAGE = 'https://a.example/album/';
function element(tag, attrs = {}, extra = {}) {
  return { tagName: tag.toUpperCase(), alt: '', title: '', ...attrs, getAttribute: (k) => (k in attrs ? attrs[k] : null), closest: () => null, querySelectorAll: () => [], ...extra };
}
/** Scan a page made of { selector: [elements] }. */
async function scan(parts, og) {
  const document = { title: 'Album', documentElement: { scrollHeight: 100 }, querySelectorAll: (s) => parts[s] || [], querySelector: () => og || null };
  const window = { scrollY: 0, scrollTo() {} };
  const context = vm.createContext({ document, window, location: { href: PAGE }, URL, setTimeout, getComputedStyle: (el) => ({ backgroundImage: el.bg || 'none' }) });
  const wc = { isDestroyed: () => false, getURL: () => PAGE, executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => JSON.parse(JSON.stringify(await vm.runInContext(code, context))) };
  return scanTab({ id: 7, wc, title: 'tab' });
}
const names = (r) => r.items.map((i) => i.name);

test('the largest picture of a srcset is taken, with or without a space after the comma', async () => {
  for (const srcset of ['s.jpg 480w, l.jpg 1600w, m.jpg 800w', 's.jpg 1x,l.jpg 2x', 's.jpg 1.5x,\n  l.jpg 3x', 's.jpg 1x ,l.jpg 2x', 's.jpg 400w 300h,l.jpg 800w 600h', 's.jpg, l.jpg 2x', 'l.jpg']) {
    assert.deepStrictEqual(names(await scan({ img: [element('img', { srcset })] })), ['l.jpg'], srcset);
  }
  assert.deepStrictEqual(names(await scan({ img: [element('img', { srcset: '/w_1,h_1/s.jpg 1x,/w_9,h_9/l.jpg 2x' })] })), ['l.jpg'], 'commas inside an address');
});

test('pictures that load later, full-size links, players, backgrounds and the preview picture are found; data and blob addresses are not', async () => {
  const link = { href: PAGE + 'full.png' };
  const r = await scan({
    img: [element('img', { 'data-src': 'lazy.webp', src: 'data:image/gif;base64,x', alt: 'A cat' }), element('img', { src: PAGE + 'thumb.png' }, { closest: () => link, naturalWidth: 90, naturalHeight: 60 })],
    'video, audio': [element('video', { src: 'blob:https://a.example/1', poster: 'poster.jpg' }, { querySelectorAll: () => [{ src: PAGE + 'v.mp4' }] }), element('audio', { src: PAGE + 'stream' })],
    'a[href]': [{ href: PAGE + 'report.pdf', textContent: '  The \n report ' }, { href: PAGE + 'next', textContent: 'Next page' }, { href: 'mailto:x@example.com' }],
    'body *': [{ bg: 'url("bg.jpg"), url(data:x)', getBoundingClientRect: () => ({ width: 300, height: 200 }) }, { bg: 'url(icon.png)', getBoundingClientRect: () => ({ width: 16, height: 16 }) }],
  }, { content: '/og.jpg' });
  assert.deepStrictEqual(r.items.map((i) => [i.name, i.kind, i.from]), [
    ['lazy.webp', 'image', 'lazy'], ['thumb.png', 'image', 'img'], ['full.png', 'image', 'link'], ['v.mp4', 'video', 'media'], ['poster.jpg', 'image', 'poster'],
    ['stream', 'audio', 'media'], ['report.pdf', 'document', 'link'], ['bg.jpg', 'image', 'css'], ['og.jpg', 'image', 'meta']]);
  assert.equal(r.items[0].alt, 'A cat');
  assert.deepStrictEqual([r.items[1].w, r.items[1].h, r.items[1].tabId, r.items[1].pageUrl, r.title], [90, 60, 7, PAGE, 'Album']);
  assert.equal(r.items[6].alt, 'The report');
});

test('one file once, whatever comes after #; ordinary page links are not content', () => {
  const raw = [{ url: PAGE + 'a.zip#1', kind: 'link' }, { url: PAGE + 'a.zip#2', kind: 'link' }, { url: PAGE + 'read', kind: 'link' }, { url: PAGE + 'My%20song.mp3', kind: 'link' }];
  assert.deepStrictEqual(normalize(raw, PAGE, 'T', 1).map((i) => [i.url, i.kind, i.name]), [[PAGE + 'a.zip', 'archive', 'a.zip'], [PAGE + 'My%20song.mp3', 'audio', 'My song.mp3']]);
  assert.deepStrictEqual(normalize(null), []);
  assert.equal(kindForUrl('https://a.example/image?id=1', 'image'), 'image');
  assert.equal(kindForUrl('https://a.example/%zz', 'link'), null);
});

test('NovaDM\'s own pages and closed tabs are not scanned', async () => {
  const wc = (url, gone) => ({ isDestroyed: () => gone, getURL: () => url, executeJavaScriptInIsolatedWorld: () => { throw new Error('scanned'); } });
  assert.deepStrictEqual((await scanTab({ wc: wc('app://ui/newtab.html') })).items, []);
  assert.deepStrictEqual((await scanTab({ wc: wc(PAGE, true) })).items, []);
  assert.deepStrictEqual((await scanTab({ wc: null })).items, []);
});
