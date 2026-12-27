'use strict';
// 1.7.14: one icon per site for the History panel: capped, size-limited, never from private tabs, cleared with history.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SiteIcons, MAX_SITES, MAX_BYTES } = require('../src/main/site-icons');

const png = (n = 10) => ({ type: 'image/png', body: Buffer.alloc(n, 1) });

test('site icons: one per site, 500 at most, 64 KB each, never private, cleared with history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-icons-'));
  let t = 0;
  const icons = new SiteIcons(dir, () => ++t);
  let fetched = 0;
  const fetchIcon = async () => { fetched++; return png(); };

  assert.strictEqual(await icons.learn({ url: 'https://a.test/x', favicon: 'https://a.test/f.ico', incognito: true }, fetchIcon), false);
  assert.strictEqual(fetched, 0, 'a private tab never fetches or adds');
  assert.strictEqual(await icons.learn({ url: 'https://a.test/x', favicon: 'https://a.test/f.ico' }, fetchIcon), true);
  assert.match(icons.get('https://A.test/other/page'), /^data:image\/png;base64,/);
  assert.strictEqual(await icons.learn({ url: 'https://a.test/y', favicon: 'https://a.test/f.ico' }, fetchIcon), false);
  assert.strictEqual(fetched, 1, 'one per site: the same icon address is not fetched again');

  assert.strictEqual(await icons.learn({ url: 'https://big.test/', favicon: 'https://big.test/f.png' }, async () => png(MAX_BYTES + 1)), false);
  assert.strictEqual(await icons.learn({ url: 'https://html.test/', favicon: 'https://html.test/f' }, async () => ({ type: 'text/html', body: Buffer.from('x') })), false);
  assert.strictEqual(await icons.learn({ url: 'file:///C:/x.html', favicon: 'https://a.test/f.ico' }, fetchIcon), false);

  for (let i = 0; i < MAX_SITES + 5; i++) await icons.learn({ url: `https://s${i}.test/`, favicon: `https://s${i}.test/f.ico` }, fetchIcon);
  assert.strictEqual(Object.keys(icons.sites).length, MAX_SITES);
  assert.strictEqual(icons.get('https://a.test/'), '', 'the least recently seen site went first');
  assert.notStrictEqual(icons.get(`https://s${MAX_SITES + 4}.test/`), '');

  icons.keepOnly(['https://s504.test/page']);
  assert.deepStrictEqual(Object.keys(icons.sites), ['s504.test']);
  icons.flush();
  assert.deepStrictEqual(Object.keys(new SiteIcons(dir).sites), ['s504.test'], 'saved to site-icons.json');
  icons.keepOnly([]);
  assert.deepStrictEqual(icons.sites, {});
  // An icon still loading when history is cleared doesn't come back after the clear.
  let release;
  const pending = icons.learn({ url: 'https://late.test/', favicon: 'https://late.test/f.ico' }, () => new Promise((r) => { release = () => r(png()); }));
  icons.keepOnly([]);
  release();
  assert.strictEqual(await pending, false);
  assert.deepStrictEqual(icons.sites, {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an icon is judged by its bytes, as a browser does: an .ico sent as octet-stream or untyped showed the globe (1.10.8)', () => {
  const { iconType } = require('../src/main/site-icons');
  const b = (s) => Buffer.from(s, 'latin1');
  assert.equal(iconType(b('\0\0\x01\0\x01\0rest'), 'application/octet-stream'), 'image/x-icon');
  assert.equal(iconType(b('\x89PNG\r\n\x1a\nrest'), ''), 'image/png');
  assert.equal(iconType(b('GIF89a'), 'text/plain'), 'image/gif');
  assert.equal(iconType(b('\xff\xd8\xff\xe0'), ''), 'image/jpeg');
  assert.equal(iconType(b('RIFF\0\0\0\0WEBPVP8 '), ''), 'image/webp');
  assert.equal(iconType(b('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'), 'application/octet-stream'), 'image/svg+xml');
  assert.equal(iconType(b('<svg viewBox="0 0 1 1"></svg>'), 'image/svg+xml'), 'image/svg+xml');
  for (const page of ['<!doctype html><title>Just a moment</title>', '{"error":1}', '']) assert.equal(iconType(b(page), 'image/png'), null, `"${page}" named an image is still no image`);
});

test('icons a browser shows: an SVG with a byte-order mark or a DOCTYPE, and AVIF (1.11.0 review)', () => {
  const { iconType } = require('../src/main/site-icons');
  const b = (x) => Buffer.from(x, 'latin1');
  assert.equal(iconType(b('<?xml version="1.0"?><!-- Generator: Adobe Illustrator --><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><svg/>')), 'image/svg+xml');
  assert.equal(iconType(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b('<svg xmlns="http://www.w3.org/2000/svg"/>')])), 'image/svg+xml');
  assert.equal(iconType(b('\0\0\0\x1cftypavif\0\0\0\0')), 'image/avif');
  assert.equal(iconType(b('<!DOCTYPE html><html><svg></svg>')), null, 'a page with an svg inside is still a page');
});

test('the SVG check stays quick on hostile text (CodeQL: inefficient regular expression)', () => {
  const { iconType } = require('../src/main/site-icons');
  const t0 = Date.now();
  for (const evil of ['<!--' + ' '.repeat(4000), '<!DOCTYPE svg' + ' '.repeat(4000), '<?xml' + '<!-- -->'.repeat(500), ' \t'.repeat(2000) + '<svg']) iconType(Buffer.from(evil, 'latin1'));
  assert.ok(Date.now() - t0 < 200, `${Date.now() - t0} ms`);
  assert.equal(iconType(Buffer.from('<!-- a --><!-- b -->\n<svg/>')), 'image/svg+xml');
  assert.equal(iconType(Buffer.from('<!-- never closed <svg/>')), null);
});
