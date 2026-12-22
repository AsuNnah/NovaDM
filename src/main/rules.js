'use strict';
// User rules applied when a download is added:
//  - category rules: by file type, site or address text -> a category and/or a folder of its own
//    (settings.categoryRules: [{ by: 'type' | 'site' | 'text', value, category, folder }])
//  - per-site settings: connections, user agent, speed limit and a sign-in for one site
//    (settings.siteSettings: [{ site, connections, userAgent, speedLimitKBps, user, passEnc }])
const { extOf, hostOf } = require('./util');
const net = require('net');
const { isLocalHost } = require('./shields');
const { isPrivateIp } = require('./netguard');

const CATEGORIES = ['video', 'music', 'images', 'documents', 'archives', 'programs', 'other'];

function siteMatches(pattern, host) {
  const p = String(pattern || '').trim().toLowerCase().replace(/^\*\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return !!p && !!host && (host === p || host.endsWith('.' + p));
}

/** The first category rule that fits this download: { category, folder } (either may be empty). */
function categoryFor(rules, { url = '', name = '' }) {
  const host = hostOf(url);
  const ext = extOf(name) || extOf(String(url).split(/[?#]/)[0]);
  for (const r of Array.isArray(rules) ? rules : []) {
    if (!r || !r.value) continue;
    const vals = String(r.value).toLowerCase().split(/[\s,;]+/).map((x) => x.replace(/^\./, '')).filter(Boolean);
    const hit = r.by === 'type' ? vals.includes(ext)
      : r.by === 'site' ? vals.some((v) => siteMatches(v, host))
      : r.by === 'text' ? vals.some((v) => String(url).toLowerCase().includes(v) || String(name).toLowerCase().includes(v))
      : false;
    if (hit) return { category: CATEGORIES.includes(r.category) ? r.category : '', folder: typeof r.folder === 'string' ? r.folder.trim() : '' };
  }
  return { category: '', folder: '' };
}

/** Per-site settings for a URL, or null. */
function siteSettingsFor(list, url) {
  const host = hostOf(url);
  return (Array.isArray(list) ? list : []).find((s) => s && siteMatches(s.site, host)) || null;
}

/**
 * The site entry whose sign-in may answer `url` (host: who really asks), or null. A password goes out over https, and over
 * plain http only to this network's own devices (routers, NAS) or when the entry itself says http://: anyone on the way
 * can pretend to be the http:// version of a site.
 */
function signInFor(list, url, host) {
  const s = siteSettingsFor(list, 'https://' + host);
  if (!s || !s.user) return null;
  const secure = /^https:/i.test(url) && hostOf(url) === String(host).toLowerCase();
  const ip = String(host).replace(/^\[|\]$/g, '');
  return secure || (net.isIP(ip) ? isPrivateIp(ip) : isLocalHost(host)) || /^\s*http:\/\//i.test(s.site) ? s : null;
}

module.exports = { signInFor, categoryFor, siteSettingsFor, CATEGORIES };
