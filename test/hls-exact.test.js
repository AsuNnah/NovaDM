'use strict';
// media/hls.js: whole playlists with everything read from them, compared value by value.
const test = require('node:test');
const assert = require('node:assert');
const hls = require('../src/main/media/hls');
const BASE = 'https://v.example/show/main.m3u8?t=1';

test('a master playlist: every quality, sound track and subtitle, best first', () => {
  const m = hls.parse(`\uFEFF#EXTM3U\r
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=audio,GROUP-ID="a1",NAME="English, stereo",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a2",NAME="In the video"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",URI="/s.m3u8",DEFAULT=NO
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="a2"
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4200000,RESOLUTION=1920X1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=59.94,AUDIO="a1",SUBTITLES="s"
# a remark in between

https://cdn.example/hi.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,AUDIO="s"
hi2.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1
none.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1
`, BASE);
  const v = (o) => ({ url: '', bandwidth: 0, avgBandwidth: 0, resolution: null, codecs: '', frameRate: 0, audioGroup: '', subtitleGroup: '', audioSeparate: false, ...o });
  assert.deepStrictEqual(m, { type: 'master', drm: false,
    variants: [v({ url: 'https://v.example/show/hi2.m3u8', bandwidth: 6000000, resolution: { width: 1920, height: 1080 }, audioGroup: 's' }),
      v({ url: 'https://cdn.example/hi.m3u8', bandwidth: 5000000, avgBandwidth: 4200000, resolution: { width: 1920, height: 1080 }, codecs: 'avc1.640028,mp4a.40.2', frameRate: 59.94, audioGroup: 'a1', subtitleGroup: 's', audioSeparate: true }),
      v({ url: 'https://v.example/show/low.m3u8', bandwidth: 800000, resolution: { width: 640, height: 360 }, audioGroup: 'a2' }), v({ url: 'https://v.example/show/none.m3u8' })],
    renditions: [{ type: 'AUDIO', groupId: 'a1', name: 'English, stereo', language: 'en', isDefault: true, url: 'https://v.example/show/audio/en.m3u8' }, { type: 'AUDIO', groupId: 'a2', name: 'In the video', language: '', isDefault: false, url: '' },
      { type: 'SUBTITLES', groupId: 's', name: '', language: '', isDefault: false, url: 'https://v.example/s.m3u8' }] });
  assert.throws(() => hls.parse('<html>#EXTM3U', BASE), /Not an HLS playlist/); assert.throws(() => hls.parse(null, BASE), /Not an HLS/);
  for (const [k, drm] of [['METHOD=SAMPLE-AES,URI="skd://1"', true], ['METHOD=NONE', false], ['METHOD=AES-128,URI="k"', false], ['METHOD=AES-128,KEYFORMAT="com.widevine"', true], ['METHOD=AES-128,KEYFORMAT="identity"', false], ['URI="x"', false], ['METHOD=none,KEYFORMAT="com.widevine"', false], ['METHOD=AES-128,KEYFORMAT="other"', false]]) {
    assert.equal(hls.parse(`#EXTM3U\n#EXT-X-SESSION-KEY:${k}\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8`, BASE).drm, drm, k);
  }
});

test('a media playlist: times, titles, keys, byte ranges and jumps belong to the right part', () => {
  const m = hls.parse(`#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:7
#EXT-X-MAP:URI="init.mp4",BYTERANGE="100@20"
#EXTINF:5.5,First, part
#EXT-X-BYTERANGE:1000@500
all.ts
#EXTINF:4
#EXT-X-BYTERANGE:300
all.ts
#EXT-X-BYTERANGE:50
other.ts
#EXT-X-KEY:METHOD=AES-128,URI="/k",IV=0xAB
#EXT-X-DISCONTINUITY
#EXTINF:x,
c.ts
#EXT-X-KEY:METHOD=NONE
#EXT-X-MAP:URI="two.mp4"
#EXTINF:2,
d.ts
#EXT-X-ENDLIST`, BASE);
  const at = (f) => `https://v.example/show/${f}`; const map = { url: at('init.mp4'), range: { length: 100, offset: 20 } }; const key = { method: 'AES-128', url: 'https://v.example/k', iv: '0xAB', keyFormat: 'identity' };
  const seg = (url, seq, o) => ({ url: at(url), duration: 6, title: '', range: null, key: null, map, discontinuity: false, seq, ...o });
  assert.deepStrictEqual(m, { type: 'media', duration: 17.5, targetDuration: 6, mediaSequence: 7, endList: true, live: false, playlistType: '', encryption: 'aes128', hasMap: true, segments: [
    seg('all.ts', 7, { duration: 5.5, title: 'First, part', range: { length: 1000, offset: 500 } }), seg('all.ts', 8, { duration: 4, range: { length: 300, offset: 1500 } }), seg('other.ts', 9, { range: { length: 50, offset: 0 } }),
    seg('c.ts', 10, { duration: 0, key, discontinuity: true }), seg('d.ts', 11, { duration: 2, map: { url: at('two.mp4'), range: null } })] });
  const kind = (...l) => hls.parse(['#EXTM3U', ...l, 'a.ts'].join('\n'), BASE);
  assert.deepStrictEqual([kind(), kind('#EXT-X-PLAYLIST-TYPE: vod'), kind('#EXT-X-PLAYLIST-TYPE:EVENT'), kind('#EXT-X-ENDLIST')].map((p) => [p.live, p.playlistType, p.hasMap]), [[true, '', false], [false, 'VOD', false], [true, 'EVENT', false], [false, '', false]]);
  const enc = (...k) => kind(...k.map((x) => `#EXT-X-KEY:${x}`)).encryption;
  const A = 'METHOD=AES-128,URI="k"'; const D = 'METHOD=SAMPLE-AES'; const U = 'METHOD=AES-256';
  assert.deepStrictEqual([enc(), enc('METHOD=NONE'), enc(''), enc(A), enc(D), enc(U), enc(A, D), enc(D, A), enc(D, U), enc(A, U), enc(U, A)], ['none', 'none', 'none', 'aes128', 'drm', 'unsupported', 'drm', 'drm', 'drm', 'aes128', 'aes128']);
});

test('the key\'s start value: the given one, or the part\'s number, in 16 bytes', () => {
  const iv = (seq, v) => hls.ivFor({ seq, key: v === undefined ? null : { iv: v } }).toString('hex');
  assert.equal(iv(0x01020304), '00000000000000000000000001020304'); assert.equal(iv(2 ** 32 * 5 + 6, ''), '00000000000000000000000500000006');
  assert.equal(iv(1, '0xAB'), '000000000000000000000000000000ab'); assert.equal(iv(1, '0Xff' + '0'.repeat(32)), '0'.repeat(32)); assert.equal(iv(1, '00112233445566778899aabbccddeeff'), '00112233445566778899aabbccddeeff');
});

test('names of qualities', () => {
  const rows = [[{ resolution: { height: 720 }, bandwidth: 5 }, '720p'], [{ url: 'x/1080P/a' }, '1080p'], [{ url: 'x/360p.m3u8', bandwidth: 9000 }, '360p'], [{ url: 'x/20p', bandwidth: 128499 }, '128 kbps'], [{}, 'Default']];
  for (const [v, want] of rows) assert.equal(hls.variantLabel(v), want);
});

const bytes = (...b) => Buffer.from(b); const pad = (b, n) => Buffer.concat([b, Buffer.alloc(Math.max(0, n - b.length))]);
const box = (type, size = 16, n = 400) => { const b = Buffer.alloc(n); b.writeUInt32BE(size); b.write(type, 4, 'latin1'); return b; };
const ts = (n = 800) => { const b = Buffer.alloc(n, 1); for (let i = 0; i < n; i += 188) b[i] = 0x47; return b; };

test('what a part is, from its first bytes', () => {
  const id3 = (size, ...after) => Buffer.concat([bytes(0x49, 0x44, 0x33, 4, 0, 0, (size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127), Buffer.alloc(size), bytes(...after)]);
  const rows = [[null, 'unknown'], [ts().subarray(0, 7), 'unknown'], [ts(), 'ts'], [ts().subarray(0, 188), 'ts'], [pad(bytes(0x47), 189), 'unknown'], [pad(bytes(0x48), 400), 'unknown'],
    ...['ftyp', 'styp', 'moof', 'sidx', 'moov', 'emsg', 'prft'].map((t) => [box(t), 'fmp4']), [box('mdat'), 'unknown'],
    [pad(bytes(0xff, 0xf1), 8), 'aac'], [pad(bytes(0xff, 0xf9), 8), 'aac'], [pad(bytes(0xff, 0xfb), 8), 'unknown'], [pad(bytes(0xfe, 0xf1), 8), 'unknown'],
    [id3(5, 0xff, 0xf1), 'aac'], [id3(300, 0xff, 0xfb), 'mp3'], [id3(20000, 0xff, 0xf1), 'aac'], [id3(3, 0x47, 0), 'audio'], [id3(3, 0xff, 0x10), 'audio'], [id3(2100000, 0xff, 0xe2), 'mp3'], [pad(bytes(0x49, 0x44, 0x34), 20), 'unknown'], [pad(bytes(0x49, 0x45, 0x33), 20), 'unknown']];
  for (const [b, want] of rows) assert.equal(hls.sniffContainer(b), want, b ? b.subarray(0, 12).toString('hex') : 'null');
});

test('a part hidden behind a picture is found; a real picture, or a sound file, is left as it is', () => {
  const heads = { png: bytes(0x89, 0x50, 0x4e, 0x47, 1, 1, 1, 1, 1, 1, 1, 1), jpg: bytes(0xff, 0xd8, 0xff, 1), gif: Buffer.from('GIF89a11'), bmp: Buffer.from('BM11'), webp: Buffer.from('RIFF1111WEBP') };
  for (const [name, head] of Object.entries(heads)) {
    const t = ts(); const f = box('moof'); const cut = (b) => hls.stripImageDisguise(Buffer.concat([head, b]));
    assert.ok(cut(t).equals(t), `${name} before TS`); assert.ok(cut(f).equals(f), `${name} before fMP4`);
    const picture = Buffer.concat([head, Buffer.alloc(500, 1)]); assert.equal(hls.stripImageDisguise(picture), picture, name); assert.equal(hls.isPicture(picture), true, name); assert.equal(hls.isPicture(Buffer.concat([head, t])), false, name);
  }
  const png = heads.png; const same = (b) => assert.equal(hls.stripImageDisguise(b), b);
  same(Buffer.concat([Buffer.from('RIFF1111WAVE'), ts()])); same(ts()); same(null); same(Buffer.concat([png, ts(376)]).subarray(0, 399)); same(Buffer.concat([png, Buffer.alloc(64 * 1024), ts()]));
  same(Buffer.concat([png, box('moof', 7)])); same(Buffer.concat([png, box('free')]));
  const two = Buffer.concat([png, ts()]); two[png.length + 376] = 0; two[png.length + 188 * 3] = 0; same(two);
  for (const b of [null, ts(), Buffer.alloc(500)]) assert.equal(hls.isPicture(b), false);
  const least = Buffer.concat([png, ts(377)]); assert.equal(least.length, 389); same(least); const enough = Buffer.concat([png, ts(388)]); assert.equal(hls.stripImageDisguise(enough).length, 388);
});
