'use strict';
// media/dash.js: whole manifests with everything read from them, compared value by value.
const test = require('node:test');
const assert = require('node:assert');
const dash = require('../src/main/media/dash');
const BASE = 'https://v.example/show/main.mpd';
const mpd = (inner, attrs = 'mediaPresentationDuration="PT10S"') => dash.parse(`<?xml version="1.0"?><!DOCTYPE MPD><MPD ${attrs}>${inner}</MPD>`, BASE);
const rep = (inner, { p = '', as = '', r = 'id="v" bandwidth="500"', attrs, before = '' } = {}) => mpd(`<Period ${p}><AdaptationSet ${as}>${before}<Representation ${r}>${inner}</Representation></AdaptationSet></Period>`, attrs).periods[0].sets[0].representations[0];
const at = (f) => `https://v.example/show/${f}`;

test('lengths of time', () => {
  const rows = { PT10S: 10, 'PT1H2M3.5S': 3723.5, P1DT2H: 93600, P1Y2M3D: 365 * 86400 + 60 * 86400 + 3 * 86400, ' PT5M ': 300, 'P1.5D': 129600, 'PT1.5H1.5M': 5490, 'P0.5Y0.5M': 182.5 * 86400 + 15 * 86400, '': 0, '10S': 0, xPT5S: 0, PT5Sx: 0, P: 0 };
  for (const [s, n] of Object.entries(rows)) assert.equal(dash.parseDuration(s), n, s); assert.equal(dash.parseDuration(undefined), 0);
});

test('templates', () => {
  const v = { RepresentationID: 'v1', Number: 7, Time: 90, Bandwidth: 5, SubNumber: 2 };
  assert.equal(dash.fillTemplate('$RepresentationID$/$Number$-$Number%05d$_$Time$.$Bandwidth$.$SubNumber%02d$$$x$Other$', v), 'v1/7-00007_90.5.02$x$Other$');
  assert.equal(dash.fillTemplate('$Number$', {}), '$Number$'); assert.equal(dash.fillTemplate('$Number%099d$', { Number: 1 }), '1'.padStart(20, '0'), 'a manifest can\'t ask for endless zeros');
});

test('a manifest with two periods: names, sizes, languages, protection and addresses, inherited where missing', () => {
  const m = mpd(`<!-- <Period/> --><BaseURL> media/ </BaseURL>
<Period id="p1" duration="PT4S"><AdaptationSet id="1" contentType="VIDEO" mimeType="video/mp4" codecs="avc1" width="640" height="360" lang="en" label="Main"><BaseURL>v/</BaseURL>
 <cenc:x a='1'/><Representation id="a&amp;b" bandwidth="900" width="1280" height="720" codecs="hvc1"><BaseURL>hi.mp4</BaseURL></Representation><Representation bandwidth="100"/></AdaptationSet>
 <AdaptationSet mimeType="audio/mp4"><ContentProtection/><Label>D&#233;f &#x26; <![CDATA[<x>]]></Label><Representation id="s" lang="fr"/></AdaptationSet><AdaptationSet id="none"/></Period>
<Period><AdaptationSet><Representation codecs="wvtt"><ContentProtection/></Representation></AdaptationSet></Period>`, 'mediaPresentationDuration="PT10S" minimumUpdatePeriod="PT2S" suggestedPresentationDelay="PT3S"');
  const plain = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === '_levels' ? undefined : v)));
  const r = (o) => ({ id: '', kind: 'video', bandwidth: 0, width: 0, height: 0, codecs: '', mimeType: '', lang: '', label: '', drm: false, _base: at('media/'), _periodStart: 0, _periodDuration: 4, _live: null, ...o });
  assert.deepStrictEqual(plain(m), { live: false, duration: 10, minimumUpdatePeriod: 2, suggestedPresentationDelay: 3, periods: [
    { id: 'p1', start: 0, duration: 4, sets: [
      { id: '1', kind: 'video', lang: 'en', representations: [r({ id: 'a&b', bandwidth: 900, width: 1280, height: 720, codecs: 'hvc1', mimeType: 'video/mp4', lang: 'en', label: 'Main', _base: at('media/v/hi.mp4') }), r({ bandwidth: 100, width: 640, height: 360, codecs: 'avc1', mimeType: 'video/mp4', lang: 'en', label: 'Main', _base: at('media/v/') })] },
      { id: '', kind: 'audio', lang: '', representations: [r({ id: 's', kind: 'audio', mimeType: 'audio/mp4', lang: 'fr', label: 'Déf & <x>', drm: true })] }, { id: 'none', kind: 'other', lang: '', representations: [] }] },
    { id: '1', start: 4, duration: 6, sets: [{ id: '', kind: 'text', lang: '', representations: [r({ kind: 'text', codecs: 'wvtt', drm: true, _periodStart: 4, _periodDuration: 6 })] }] }] });
  const times = (inner, attrs) => mpd(inner, attrs).periods.map((p) => [p.start, p.duration]);
  assert.deepStrictEqual(times('<Period start="PT1S"/><Period start="PT5S"/>'), [[1, 4], [5, 5]]); assert.deepStrictEqual(times('<Period duration="PT3S"/><Period duration="PT2S"/>', 'x="1"'), [[0, 3], [3, 2]]); assert.equal(mpd('<Period duration="PT3S"/>', 'x="1"').duration, 3);
  const live = mpd('<Period/>', 'type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z" timeShiftBufferDepth="PT1M"'); assert.deepStrictEqual([live.live, live.availabilityStart, live.timeShiftBufferDepth], [true, Date.UTC(2026, 0, 1), 60]);
  for (const t of ['', null, '<MPDX>', '<!--<MPD >-->']) assert.throws(() => dash.parse(t, BASE), /Not a DASH manifest/);
  assert.equal(dash.parse('<mpd:MPD><!-- <MPD > --></mpd:MPD>', BASE).periods.length, 0); assert.equal(mpd('<Period id="x"><b></Period><Period id="y"/>').periods.map((p) => p.id).join(), 'x,y', 'a tag left open');
});

test('picture, sound or text: by type first, then by codec', () => {
  const kind = (as, r) => rep('', { as, r }).kind;
  const rows = [['contentType="video" mimeType="audio/mp4"', '', 'video'], ['mimeType="audio/mp4"', 'mimeType="video/mp4"', 'video'], ['contentType="Audio"', '', 'audio'], ['mimeType="Audio/webm"', '', 'audio'], ['contentType="text"', '', 'text'], ['mimeType="text/vtt"', '', 'text'], ['mimeType="application/mp4"', 'codecs="stpp"', 'text'], ['codecs="ttml"', '', 'text'],
    ...['avc1', 'hvc1', 'hev1', 'vp9', 'vp09', 'av01'].map((c) => ['', `codecs="${c.toUpperCase()}"`, 'video']), ...['mp4a.40.2', 'opus', 'ac-3', 'ec-3', 'flac'].map((c) => [`codecs="${c}"`, '', 'audio']), ['', '', 'other'], ['mimeType="x/video/"', '', 'other'], ['mimeType="x/audio/"', '', 'other'], ['mimeType="x/text/"', '', 'other']];
  for (const [as, r, want] of rows) assert.equal(kind(as, r), want, `${as} | ${r}`);
});

test('parts by a timeline: repeats, jumps, and a repeat up to the next entry or the end', () => {
  const t = (s, a = '', o) => dash.segmentsFor(rep(`<SegmentTemplate timescale="10" media="$RepresentationID$-$Number$-$Time$.m4s" initialization="i-$Bandwidth$.mp4" ${a}><SegmentTimeline>${s}</SegmentTimeline></SegmentTemplate>`, o), o);
  const r = t('<S t="100" d="20" r="1"/><S d="5"/><S t="200" d="30"/>', 'startNumber="3" presentationTimeOffset="100"');
  assert.deepStrictEqual(r, { init: { url: at('i-500.mp4'), range: null }, index: null, whole: false, timescale: 10, segments: [['v-3-100', 0, 2], ['v-4-120', 2, 2], ['v-5-140', 4, 0.5], ['v-6-200', 10, 3]].map(([f, time, duration]) => ({ url: at(f + '.m4s'), range: null, time, duration })) });
  const count = (...x) => t(...x).segments.length;
  assert.equal(count('<S t="0" d="20" r="-1"/><S t="50" d="10"/>'), 4); assert.equal(count('<S d="30" r="-1"/>'), 4, 'to the end of the period'); assert.equal(count('<S t="50" d="30" r="-1"/>', 'presentationTimeOffset="50"'), 4); assert.equal(count('<S d="0" r="5"/><S r="-1"/>'), 0); assert.equal(count('<S d="30" r="-1"/>', '', { attrs: 'x="1"' }), 1, 'no end known');
  assert.equal(count('<S d="1" r="900000000"/>'), 200000, 'a manifest can\'t ask for billions');
  const now = Date.UTC(2026, 0, 1, 0, 1); const live = (s, a, p = '') => count(s, a, { attrs: 'type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z"', p, now });
  assert.equal(live('<S t="0" d="25" r="-1"/>'), 24, 'live: only parts that are complete'); assert.equal(live('<S t="0" d="25" r="-1"/>', '', 'start="PT30S"'), 12); assert.equal(live('<S t="5" d="25" r="-1"/>', 'presentationTimeOffset="5"'), 24); assert.equal(live('<S t="0" d="7" r="-1"/>'), 85); assert.equal(live('<S t="0" d="25" r="-1"/><S t="100" d="1"/>'), 5);
});

test('parts by number: a whole video, and live by the clock', () => {
  const parts = (a, o) => dash.segmentsFor(rep(`<SegmentTemplate media="$Number$.$Time$" ${a}/>`, o), o);
  const r = parts('duration="4" startNumber="0"'); assert.deepStrictEqual(r.segments, [0, 1, 2].map((k) => ({ url: at(`${k}.${k * 4}`), range: null, time: k * 4, duration: 4 }))); assert.equal(r.init, null);
  assert.deepStrictEqual(parts('timescale="2" duration="10"').segments, [0, 1].map((k) => ({ url: at(`${k + 1}.${k * 10}`), range: null, time: k * 5, duration: 5 }))); assert.equal(parts('duration="4"', { attrs: 'x="1"' }).segments.length, 1); assert.deepStrictEqual(parts('').segments, []); assert.equal(parts('timescale="1000000" duration="1"').segments.length, 200000);
  const start = Date.UTC(2026, 0, 1); const live = (sec, a, more = '', p = '') => parts(a, { attrs: `type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z" ${more}`, p, now: start + sec * 1000 }).segments;
  assert.deepStrictEqual(live(21, 'timescale="2" duration="10" presentationTimeOffset="6"'), [0, 1, 2, 3].map((k) => ({ url: at(`${k + 1}.${6 + k * 10}`), range: null, time: k * 5, duration: 5 })));
  const nums = (l) => [l.length, l[0] && l[0].time, l.length && l[l.length - 1].time];
  assert.deepStrictEqual(nums(live(1000, 'duration="5"')), [60, 700, 995]); assert.deepStrictEqual(nums(live(1000, 'duration="5"', 'timeShiftBufferDepth="PT22S"')), [4, 980, 995]); assert.deepStrictEqual(nums(live(1000, 'duration="5"', 'timeShiftBufferDepth="PT22S"', 'start="PT990S"')), [2, 0, 5]); assert.deepStrictEqual(live(4, 'duration="5"'), []);
  const later = dash.segmentsFor(rep('<SegmentTemplate media="b$Number$" timescale="1"/>', { as: 'mimeType="video/mp4"', before: '<SegmentTemplate media="a" duration="5" initialization="i"><x/></SegmentTemplate>' })); assert.deepStrictEqual([later.init.url, later.segments.map((s) => s.url)], [at('i'), [at('b1'), at('b2')]], 'the closer entry wins, the rest is inherited');
});

test('parts by a list, by an index in the file, or one whole file', () => {
  const list = dash.segmentsFor(rep('<SegmentList timescale="2" duration="6"><Initialization sourceURL="i.mp4" range="0-99"/><SegmentURL media="a" mediaRange="100-199"/><SegmentURL media="b"/></SegmentList>'));
  assert.deepStrictEqual(list, { init: { url: at('i.mp4'), range: { offset: 0, length: 100 } }, index: null, whole: false, timescale: 2, segments: [{ url: at('a'), range: { offset: 100, length: 100 }, time: 0, duration: 3 }, { url: at('b'), range: null, time: 3, duration: 3 }] });
  const bare = dash.segmentsFor(rep('<SegmentList><SegmentURL/></SegmentList>')); assert.deepStrictEqual([bare.init, bare.segments], [null, [{ url: BASE, range: null, time: 0, duration: 0 }]]);
  const own = '<BaseURL>f.mp4</BaseURL>'; const base = (x) => dash.segmentsFor(rep(own + x)); const file = at('f.mp4');
  assert.deepStrictEqual(base('<SegmentBase indexRange="700-799"><Initialization range="10-699"/></SegmentBase>'), { init: { url: file, range: { offset: 10, length: 690 } }, segments: [], index: { url: file, range: { offset: 700, length: 100 } }, whole: false });
  assert.deepStrictEqual(base('<SegmentBase indexRange=" 700-799 "/>').init.range, { offset: 0, length: 700 }); assert.deepStrictEqual(base('<SegmentBase indexRange="700-799"><Initialization/></SegmentBase>').init.range, { offset: 0, length: 700 });
  for (const x of ['', '<SegmentBase/>']) assert.deepStrictEqual(base(x), { init: null, segments: [{ url: file, range: null, time: 0, duration: 10 }], index: null, whole: true });
  const range = (s) => dash.segmentsFor(rep(`<SegmentList><SegmentURL mediaRange="${s}"/></SegmentList>`)).segments[0].range; for (const s of ['x1-2', '1-2x', '1-', '-2', '1']) assert.equal(range(s), null, s);
});

test('an index in the file gives each part\'s place and time', () => {
  const sidx = Buffer.alloc(12 + 20 + 3 * 12); sidx.writeUInt32BE(sidx.length); sidx.write('sidx', 4); sidx.writeUInt32BE(1, 12); sidx.writeUInt32BE(10, 16); sidx.writeUInt32BE(20, 20); sidx.writeUInt32BE(8, 24); sidx.writeUInt16BE(3, 30);
  [[100, 30], [0x80000000 + 50, 5], [200, 40]].forEach(([size, d], i) => { sidx.writeUInt32BE(size, 32 + i * 12); sidx.writeUInt32BE(d, 36 + i * 12); });
  const r = dash.segmentsFromSidx(sidx, 'u', 1000); const from = 1000 + sidx.length + 8;
  assert.deepStrictEqual(r, [{ url: 'u', range: { offset: from, length: 100 }, time: 2, duration: 3 }, { url: 'u', range: { offset: from + 150, length: 200 }, time: 5.5, duration: 4 }]);
  assert.throws(() => dash.segmentsFromSidx(Buffer.from('\0\0\0\x08free', 'latin1'), 'u', 0), /No segment index/);
});

test('which quality and which language is taken', () => {
  const v = (id, height, bandwidth, drm = false) => ({ id, kind: 'video', height, bandwidth, drm, lang: '' }); const a = (id, bandwidth, lang, drm = false) => ({ id, kind: 'audio', height: 0, bandwidth, lang, drm });
  const p = { sets: [{ representations: [v('s', 360, 1), v('b1', 1080, 5), v('b2', 1080, 9)] }, { representations: [a('en', 64, 'en-US'), a('id', 128, 'id'), a('no', 96, '', true), { kind: 'text', id: 't' }] }] };
  const pick = (o, x = p) => { const r = dash.pick(x, o); return [r.video && r.video.id, r.audio && r.audio.id, r.drm]; };
  assert.deepStrictEqual([pick(), pick({ height: 720 }), pick({ height: 1080 }), pick({ height: 100 }), pick({ videoId: 'b1', audioId: 'en' }), pick({ videoId: 'gone', audioId: 'gone' }), pick({ lang: 'EN' }), pick({ lang: 'fr' }), pick({ audioId: 'no' })],
    [['b2', 'id', false], ['s', 'id', false], ['b2', 'id', false], ['s', 'id', false], ['b1', 'en', false], ['b2', 'id', false], ['b2', 'en', false], ['b2', 'id', false], ['b2', 'no', true]]);
  assert.deepStrictEqual(pick({}, { sets: [] }), [null, null, false]); assert.deepStrictEqual(pick({}, { sets: [{ representations: [v('x', 1, 1, true)] }] }), ['x', null, true]);
});
