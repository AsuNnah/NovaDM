'use strict';
// TD-010: the media download part moved out of main.js. Same result as the old code for each kind.
const test = require('node:test');
const assert = require('assert');
const { downloadSpec } = require('../src/main/media/download-spec');

const base = { url: 'https://cdn.example/m', headers: { Referer: 'https://example.com/' }, pageUrl: 'https://example.com/w', mirrors: [] };
const v = (url, extra) => ({ url, resolution: { width: 1280, height: 720 }, sizeEstimate: 500, duration: 60, ...extra });
const view = { name: 'Clip.mp4', variants: [{ url: 'https://cdn.example/720', name: 'Clip 720p.mp4' }, { url: 'https://cdn.example/480', name: 'Clip 480p.mp4' }] };

test('DASH, HLS (one playlist and separate sound) and a plain file give the same download as before', () => {
  const dash = downloadSpec({ ...base, kind: 'dash', duration: 90, variants: [v('https://cdn.example/720', { repId: 'v1' })] }, view, 'https://cdn.example/720');
  assert.deepStrictEqual([dash.kind, dash.name, dash.playlistUrl, dash.size, dash.meta], ['dash', 'Clip 720p.mp4', base.url, 500, { duration: 90, width: 1280, height: 720, videoId: 'v1' }]);

  const hls = downloadSpec({ ...base, kind: 'hls', variants: [v('https://cdn.example/720'), v('https://cdn.example/480', { resolution: { width: 854, height: 480 } })] }, view, 'https://cdn.example/480', { convertTs: false });
  assert.deepStrictEqual([hls.kind, hls.name, hls.playlistUrl, hls.convertTs, hls.meta], ['hls', 'Clip 480p.mp4', 'https://cdn.example/480', false, { duration: 60, width: 854, height: 480 }]);

  const sep = downloadSpec({ ...base, kind: 'hls', variants: [v('https://cdn.example/720', { audioSeparate: true })] }, view, undefined, { convertTs: false });
  assert.deepStrictEqual([sep.separateAudio, sep.playlistUrl, sep.convertTs, sep.name], [true, base.url, true, 'Clip 720p.mp4'], 'the master playlist; always converted');

  const audio = downloadSpec({ ...base, kind: 'audio', size: 42, mime: 'audio/mp4' }, { name: 'Song.m4a' });
  assert.deepStrictEqual([audio.kind, audio.url, audio.sources, audio.category, audio.size, audio.name], ['http', base.url, [base.url], 'music', 42, 'Song.m4a']);
  assert.strictEqual(downloadSpec({ ...base, kind: 'file' }, null).category, undefined, 'a file is sorted by its name');
});
