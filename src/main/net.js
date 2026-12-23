'use strict';
// HTTP helpers on Chromium's network stack (Electron `net`), so requests share the browser's
// cookies, proxy settings, HTTP/2 and TLS behaviour.
const { net } = require('electron');
const zlib = require('zlib');
const { siteOf } = require('./util');

// Request headers worth replaying from the page's own request.
const SKIP_HEADERS = new Set([
  'host', 'connection', 'content-length', 'accept-encoding', 'range', 'if-range', 'if-none-match',
  'if-modified-since', 'cookie', 'user-agent', 'upgrade-insecure-requests', 'te', 'trailer',
  'transfer-encoding', 'keep-alive', 'proxy-connection', 'priority',
]);

function replayableHeaders(requestHeaders) {
  const out = {};
  for (const [k, v] of Object.entries(requestHeaders || {})) {
    const key = k.toLowerCase();
    if (SKIP_HEADERS.has(key) || key.startsWith('sec-') || key.startsWith(':')) continue;
    out[key] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

const REFERER_TAG = 'x-novadm-referer';

// Proxy login for NovaDM's own requests: () => { user, pass } | null (set by main from settings).
let proxyCreds = () => null;
function setProxyCredentials(fn) { proxyCreds = fn || (() => null); }
// Sign-ins for sites (per-site settings): (host) => { user, pass } | null.
let siteCreds = () => null;
function setSiteCredentials(fn) { siteCreds = fn || (() => null); }

/** Must be installed on every session NovaDM downloads with (see open()). */
function installRefererHook(ses) {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const h = details.requestHeaders;
    const key = Object.keys(h).find((k) => k.toLowerCase() === REFERER_TAG);
    if (!key) return callback({});
    const ref = h[key];
    delete h[key];
    for (const k of Object.keys(h)) if (k.toLowerCase() === 'referer') delete h[k];
    h.Referer = ref;
    callback({ requestHeaders: h });
  });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message || `HTTP ${status}`);
    this.status = status;
    // 408/425/429/5xx are worth retrying; other 4xx are not.
    this.fatal = status >= 400 && status < 500 && ![408, 425, 429].includes(status);
  }
}

function hostOfUrl(u) { try { return new URL(u).host.toLowerCase(); } catch { return ''; } }

function normHeaders(raw) {
  const out = Object.create(null); // a server's header names can't reach Object.prototype
  for (const [k, v] of Object.entries(raw || {})) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  return out;
}

// Headers that carry a sign-in; they stay with the host they were given for.
const SECRET_HEADER = /^(cookie|authorization|proxy-authorization|x-.*|.*(token|key|auth|secret).*)$/i;

/** May the sign-in headers given for `from` also go to `to`? Only to the same host, and never from https down to http. */
const keepsSecrets = (from, to) => hostOfUrl(from) === hostOfUrl(to) && !(/^https:/i.test(from) && /^http:/i.test(to));

/** The Referer a page's download carries, as browsers send it: the whole address only to the same site, nothing from https to http. */
function refererFor(page, url) {
  if (!/^https?:/i.test(page || '') || (/^https:/i.test(page) && !/^https:/i.test(url))) return '';
  try { return siteOf(page) === siteOf(url) ? page : new URL(page).origin + '/'; } catch { return ''; }
}

/** `headers` were given for `home`: what of them may go to `url`, an address someone else can choose (a redirect, a playlist, a mirror). */
function headersFor(headers, home, url) {
  const keep = keepsSecrets(home, url);
  const out = Object.fromEntries(Object.entries(headers || {}).filter(([k]) => keep || !SECRET_HEADER.test(k)));
  // Another site gets only the page's site, as in browsers. A Referer that already said more than that to `home` is the page's own choice.
  if (out.referer && out.referer === refererFor(out.referer, home)) out.referer = refererFor(out.referer, url);
  return out;
}

/**
 * Open a GET request and resolve when the response headers arrive.
 * Redirects are followed manually so the final URL is known.
 * Returns { res, req, status, headers, finalUrl, abort() }.
 */
function open(url, { session, headers = {}, range, timeoutMs = 30000, method = 'GET', hops = 0, guard, cookies = true } = {}) {
  return new Promise((resolve, reject) => {
    let finalUrl = url;
    let redirects = 0;
    let settled = false;
    // Cookies handed over with the download (browser extension, API) replace the session's, and only
    // go to the site they belong to: a redirect to another host continues without them.
    const explicitCookie = headers.cookie || headers.Cookie || '';
    // Sign-in headers given with a download (Authorization, API keys, tokens) belong to the site they were given for.
    const hasSecret = Object.keys(headers).some((k) => SECRET_HEADER.test(k) && headers[k]);
    const req = net.request({ url, method, session, useSessionCookies: cookies && !explicitCookie, redirect: 'manual', cache: 'no-store' });
    const ua = session ? session.getUserAgent() : null;
    const all = { ...headers };
    if (ua && !Object.keys(all).some((k) => k.toLowerCase() === 'user-agent')) all['user-agent'] = ua;
    if (range) all.range = range;
    // Chromium rejects a Referer set directly on net requests (ERR_BLOCKED_BY_CLIENT); the
    // session's onBeforeSendHeaders hook (see installRefererHook) turns this into a real Referer.
    if (all.referer) { all[REFERER_TAG] = all.referer; delete all.referer; }
    for (const [k, v] of Object.entries(all)) {
      if (v === undefined || v === null || v === '') continue;
      try { req.setHeader(k, v); } catch { /* header not allowed by Chromium */ }
    }
    const timer = setTimeout(() => fail(new Error('Connection timed out')), timeoutMs);
    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { req.abort(); } catch {}
      reject(err);
    }
    // A redirect can only be followed from inside this event (Electron cancels it otherwise), so a request that needs
    // an address check (`guard`, which may look a name up first) or that carries a cookie or sign-in header follows
    // redirects by hand: a new request per hop. Chromium drops a Cookie header we set ourselves on any redirect, so
    // the cookie and sign-in headers go on to the same host and stop at another host.
    const byHand = !!(guard || explicitCookie || hasSecret);
    req.on('redirect', (status, m, redirectUrl) => {
      if (++redirects + hops > 15) return fail(new Error('Too many redirects'));
      const next = headersFor(headers, url, redirectUrl);
      if (!byHand && next.referer === headers.referer) { finalUrl = redirectUrl; req.followRedirect(); return; }
      settled = true;
      clearTimeout(timer);
      try { req.abort(); } catch {}
      Promise.resolve()
        .then(() => (guard ? guard(redirectUrl) : undefined)) // may refuse the address (throws)
        .then(() => open(redirectUrl, { session, headers: next, range, timeoutMs, method, hops: redirects + hops, guard, cookies }))
        .then(resolve, reject);
    });
    req.on('response', (res) => {
      if (settled) { try { req.abort(); } catch {} return; }
      settled = true;
      clearTimeout(timer);
      resolve({
        req, res, finalUrl, status: res.statusCode, headers: normHeaders(res.headers),
        abort() { try { req.abort(); } catch {} },
      });
    });
    // Answer the proxy's sign-in once; if it asks again the password is wrong: give up (407) instead
    // of looping forever.
    // Sites with a sign-in in the per-site settings get it the same way, once.
    let triedLogin = false;
    req.on('login', (authInfo, callback) => {
      const c = triedLogin ? null : authInfo.isProxy ? proxyCreds() : siteCreds(finalUrl, authInfo.host);
      triedLogin = true;
      if (c) callback(c.user, c.pass); else callback();
    });
    req.on('error', (err) => fail(err));
    req.on('abort', () => fail(new Error('Aborted')));
    req.end();
  });
}

/** Read a whole response body (with an optional size cap). */
function readBody(conn, maxBytes = 64 * 1024 * 1024, idleMs = 30000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    let idle = setTimeout(onIdle, idleMs);
    function onIdle() { conn.abort(); reject(new Error('Connection stalled')); }
    conn.res.on('data', (c) => {
      clearTimeout(idle); idle = setTimeout(onIdle, idleMs);
      len += c.length;
      if (len > maxBytes) { clearTimeout(idle); conn.abort(); reject(new Error('Response too large')); return; }
      chunks.push(c);
    });
    conn.res.on('end', () => { clearTimeout(idle); resolve(Buffer.concat(chunks)); });
    conn.res.on('error', (e) => { clearTimeout(idle); reject(e); });
    conn.res.on('aborted', () => { clearTimeout(idle); reject(new Error('Connection closed')); });
  });
}

async function fetchBuffer(url, opts = {}) {
  const conn = await (opts.opener || open)(url, opts); // opener: a guarded fetch's pinned connection (netguard.js)
  if (conn.status >= 400) { conn.abort(); throw new HttpError(conn.status); }
  let body = await readBody(conn, opts.maxBytes, opts.timeoutMs);
  // A pinned connection doesn't unpack: some servers send playlists compressed though none was asked for.
  if (/gzip/i.test(conn.headers['content-encoding'] || '') && body[0] === 0x1f && body[1] === 0x8b) body = zlib.gunzipSync(body, { maxOutputLength: opts.maxBytes || 64 * 1024 * 1024 });
  return { status: conn.status, headers: conn.headers, finalUrl: conn.finalUrl, body };
}

async function fetchText(url, opts = {}) {
  const r = await fetchBuffer(url, { maxBytes: 16 * 1024 * 1024, ...opts });
  return { ...r, text: r.body.toString('utf8') };
}

/** Headers-only probe using a 1-byte range request; returns size, name hints and type. */
async function probe(url, opts = {}) {
  const conn = await open(url, { ...opts, range: 'bytes=0-0' });
  conn.abort();
  if (conn.status >= 400) throw new HttpError(conn.status);
  const h = conn.headers;
  let size = -1;
  let resumable = false;
  const cr = /bytes\s+\d+-\d+\/(\d+)/i.exec(h['content-range'] || '');
  if (conn.status === 206 && cr) { size = Number(cr[1]); resumable = true; }
  else if (h['content-length']) size = Number(h['content-length']);
  return {
    status: conn.status, finalUrl: conn.finalUrl, size, resumable,
    mime: (h['content-type'] || '').split(';')[0].trim().toLowerCase(),
    disposition: h['content-disposition'] || '', headers: h,
  };
}

module.exports = { refererFor, keepsSecrets, headersFor, open, readBody, fetchBuffer, fetchText, probe, replayableHeaders, installRefererHook, HttpError, setProxyCredentials, setSiteCredentials };
