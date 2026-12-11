'use strict';
// The stream addresses a page's own player script lists. Some video sites name several copies of one video (on
// different servers) and their player moves to the next copy when a part is gone; NovaDM sees only the copy that
// is playing. Text in, addresses out: nothing from the page is run.

const MAX_TEXT = 500 * 1024;
const MAX_COPIES = 6; // more addresses than this in one script is a list of different videos

/** Text packed with the common "p,a,c,k,e,d" packer, unpacked by replacing its numbered words; '' when there is none. */
function unpack(text) {
  const m = /\}\('((?:[^'\\]|\\.)*)',(\d+),(\d+),'((?:[^'\\]|\\.)*)'\.split\('\|'\)/.exec(text);
  if (!m) return '';
  const radix = Number(m[2]);
  const words = m[4].split('|');
  if (radix < 2 || radix > 62) return '';
  const digit = (c) => (c >= 'a' ? c.charCodeAt(0) - 87 : c >= 'A' ? c.charCodeAt(0) - 29 : Number(c)); // 0-9 a-z A-Z
  const number = (w) => [...w].reduce((n, c) => n * radix + digit(c), 0);
  return m[1].replace(/\\(['\\])/g, '$1').replace(/\b[0-9a-zA-Z]{1,6}\b/g, (w) => words[number(w)] || w);
}

/** The addresses in one script that look like HLS playlists, made absolute: [] unless there are 2 to 6 of them. */
function streamsIn(text, base) {
  text = String(text || '').slice(0, MAX_TEXT);
  const plain = (unpack(text) || text).replace(/\\\//g, '/');
  const found = new Set();
  for (const m of plain.matchAll(/["']([^"'\s<>\\]{1,3000})\\?["']/g)) {
    if (!/\.m3u8(\?|$)|\/(master|index|playlist)[^/?]*\.txt(\?|$)/i.test(m[1])) continue;
    try { const u = new URL(m[1], base); if (/^https?:$/.test(u.protocol)) found.add(u.href); } catch {}
  }
  return found.size >= 2 && found.size <= MAX_COPIES ? [...found] : [];
}

module.exports = { unpack, streamsIn };
