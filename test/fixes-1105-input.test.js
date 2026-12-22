'use strict';
// 1.10.5, what comes from outside: names, links, playlists, torrents, bookmark files. Each case failed before its fix.
const test = require('node:test');
const assert = require('node:assert');
const util = require('../src/main/util');
const { normalizeUrl } = require('../src/main/address');
const { debounce } = require('../src/main/shields');
const dash = require('../src/main/media/dash');
const mp4 = require('../src/main/media/mp4');
const { torrentInfo } = require('../src/main/torrent/bencode');
const { parseHtml } = require('../src/main/bookmarks');
const { redact } = require('../src/main/redact');

const quick = (fn, ms = 500) => { const t0 = performance.now(); const r = fn(); assert.ok(performance.now() - t0 < ms, `took ${Math.round(performance.now() - t0)} ms`); return r; };
const clear = (fn) => { try { fn(); } catch (e) { assert.ok(!/TypeError|RangeError|ReferenceError/.test(e.name), `${e.name}: ${e.message}`); assert.ok(e.message); } };

test('names: a shortened name keeps its protection, ends cleanly and fits a Linux folder', () => {
  assert.match(util.sanitizeFilename(`aux.${'txt'.repeat(100)}.zip`), /^_aux\./, 'AUX is a device on Windows');
  assert.doesNotMatch(util.sanitizeFilename('etc passwd '.repeat(40)), /[. ]$/);
  for (const name of [`${'日'.repeat(150)}.mp4`, `${'😀'.repeat(100)}.mp4`, '日'.repeat(200)]) {
    const out = util.sanitizeFilename(name);
    assert.ok(Buffer.byteLength(`${out}.part.meta.tmp`) <= 255, `${Buffer.byteLength(out)} bytes`);
    assert.ok(out.isWellFormed(), 'no half character');
    if (name.endsWith('.mp4')) assert.match(out, /\.mp4$/);
  }
  assert.strictEqual(util.sanitizeFilename('report.pdf'), 'report.pdf');
});

test('links: brackets that belong to an address stay, brackets around it go', () => {
  const one = (t) => util.extractLinks(t);
  assert.deepStrictEqual(one('https://host.example/files/setup(1).zip'), ['https://host.example/files/setup(1).zip']);
  assert.deepStrictEqual(one('https://en.example/wiki/Foo_(bar)'), ['https://en.example/wiki/Foo_(bar)']);
  assert.deepStrictEqual(one('(see https://a.example/x), [text](https://b.example/y).'), ['https://a.example/x', 'https://b.example/y']);
  assert.deepStrictEqual(one('https://a.example/img[01-20].jpg'), ['https://a.example/img[01-20].jpg'], 'patterns as before');
  assert.deepStrictEqual(one('[a](https://a.example/1)[b](https://b.example/2) (https://c.example/3),(https://d.example/4) url(https://e.example/x.png);x'), ['https://a.example/1', 'https://b.example/2', 'https://c.example/3', 'https://d.example/4', 'https://e.example/x.png']);
  const t0 = Date.now(); one(`https://a.example/x${')'.repeat(200000)}`); one('https://a.example/['.repeat(20000)); one(`https://a.example/${'.'.repeat(200000)}x`);
  assert.ok(Date.now() - t0 < 1500, 'a page can put any text on the clipboard');
});

test('address bar: this computer and the local network open over http', () => {
  const s = { searchUrl: (q) => `https://search.example/?q=${q}` };
  for (const a of ['localhost:3000', '192.168.1.1', '192.168.1.1/setup', 'printer.local', '127.0.0.1:8080/x']) assert.strictEqual(normalizeUrl(a, s), `http://${a}`);
  assert.strictEqual(normalizeUrl('example.com/a', s), 'https://example.com/a');
  assert.strictEqual(normalizeUrl('https://192.168.1.1', s), 'https://192.168.1.1');
});

test('redirect links with a broken address are left alone', () => {
  assert.strictEqual(debounce('https://href.li/?https://example.com/100%'), null);
  assert.strictEqual(debounce('https://href.li/?%'), null);
  assert.strictEqual(debounce('https://href.li/?https%3A%2F%2Fexample.com%2Fa'), 'https://example.com/a');
});

const mpd = (inner) => `<MPD type="static" mediaPresentationDuration="PT1M"><Period><AdaptationSet mimeType="video/mp4">${inner}<Representation id="1" bandwidth="1"/></AdaptationSet></Period></MPD>`;
const firstRep = (text) => dash.parse(text, 'https://a.example/m.mpd').periods[0].sets[0].representations[0];

test('DASH: a list or number without end can not freeze NovaDM; a broken manifest is named as such', () => {
  const endless = firstRep(mpd('<SegmentTemplate media="s$Number$" timescale="1"><SegmentTimeline><S t="0" d="1" r="4000000000"/></SegmentTimeline></SegmentTemplate>'));
  assert.ok(quick(() => dash.segmentsFor(endless), 3000).segments.length <= 200000);
  const wide = firstRep(mpd('<SegmentTemplate media="s$Number%0999999999d$" duration="60" timescale="1"/>'));
  assert.ok(quick(() => dash.segmentsFor(wide)).segments[0].url.length < 200);
  assert.throws(() => dash.parse('<MPD ../type="static"><Period/>', 'https://a.example/'), /DASH/);
  const usual = firstRep(mpd('<SegmentTemplate media="s$Number%05d$.m4s" duration="10" timescale="1"/>'));
  assert.deepStrictEqual(dash.segmentsFor(usual).segments.slice(0, 2).map((x) => x.url), ['https://a.example/s00001.m4s', 'https://a.example/s00002.m4s']);
});

test('torrent files: numbers where names belong, and endless nesting, are a clear error', () => {
  for (const t of ['d4:infod5:filesld6:lengthi5e4:pathi7eee4:name3:diree', 'd4:infod5:filesld6:lengthi5e4:pathli99eeee4:name3:diree', 'd4:infod5:filesli5ee4:name3:diree', 'd13:announce-listi5e4:infod6:lengthi5e4:name1:aee', 'l'.repeat(200000)]) {
    assert.throws(() => torrentInfo(Buffer.from(t)), /Not a valid torrent file/, t.slice(0, 40));
  }
});

test('MP4 headers with missing or cut parts are a clear error', () => {
  const box = mp4.makeBox;
  assert.throws(() => mp4.parseInit(Buffer.concat([box('ftyp', Buffer.alloc(8)), box('moov', box('trak', Buffer.alloc(0)))])), /damaged/);
  assert.throws(() => mp4.parseInit(box('moov', box('trak', box('tkhd', Buffer.alloc(2))))), /damaged/);
  const cut = box('sidx', Buffer.alloc(6));
  assert.throws(() => mp4.parseSidx(cut, mp4.readBoxes(cut)[0]), /damaged/);
});

test('bookmark files and reports stay quick on repeated text', () => {
  quick(() => clear(() => parseHtml('<A HREF="'.repeat(30000))));
  assert.strictEqual(parseHtml('<DL><p><DT><A HREF="https://a.example/?x=1&amp;y=2" ICON="data:image/png;base64,AA==">T</A></DL>').other[0].url, 'https://a.example/?x=1&y=2');
  for (const word of ['constructor', '%25', '.', 'a.b-', 'x+']) quick(() => redact(word.repeat(30000), { user: 'someone', pc: 'thispc', home: '/home/someone' }), 1000);
  assert.strictEqual(redact('mail me at first.last+x@example.com now', { user: 'nobody', pc: 'nopc', home: '/none' }), 'mail me at [e-mail] now');
});
