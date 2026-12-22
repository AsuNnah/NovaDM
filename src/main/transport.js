'use strict';
// Download transports.
//   browser - Electron `net` (Chromium network stack): the page's own cookies, TLS, proxy, Secure DNS.
//             Chromium allows only 6 connections per server on HTTP/1.1.
//   direct  - undici (Node's HTTP client) with no per-server cap. To behave like the browser it takes:
//             cookies copied from the browsing session, the page's replayed headers, Secure DNS through
//             session.resolveHost(), the session's proxy (HTTP proxies), and Windows' certificate store.
// Both return the same connection shape as net.open(): { res, status, headers, finalUrl, abort }.
const { capSize } = require('./housekeeping');
const tls = require('tls');
const net = require('./net');

let undici = null;
function getUndici() { if (!undici) undici = require('undici'); return undici; }

let caBundle = null;
function caCertificates() {
  if (caBundle) return caBundle;
  try {
    // Node's bundled roots plus Windows' store (antivirus HTTPS scanning and company CAs live there).
    caBundle = [...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])];
  } catch {
    caBundle = undefined;
  }
  return caBundle;
}

const BLOCK_MS = 10 * 60000; // a server refused NovaDM's own client: how long the browser stack is used for it

const HOP_HEADERS = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer']);

class Transport {
  /** browserOpen (tests): replaces net.open for the browser stack. */
  /** refuse (guarded fetches, SEC-104): address -> true to refuse connecting to it; checked at connect time. */
  /** certFor (REQ-308): host[:port] -> fingerprints ('sha256/<base64>') the user proceeded past, normal session only. */
  constructor({ session, settings, browserOpen, refuse, certFor }) {
    this.session = session;
    this.refuse = refuse || null;
    this.certFor = certFor || null;
    this.settings = settings;
    this.browserOpen = browserOpen || net.open;
    this.agents = new Map(); // proxy key -> undici dispatcher
    this.directBlocked = new Map(); // host -> { reason, until } (direct refused; use the browser stack)
    this.directFailed = new Map(); // host -> when its last request failed, if none worked since
  }

  // ---- policy ----------------------------------------------------------------------------------

  mode() { return this.settings ? this.settings.get('downloadTransport') || 'auto' : 'auto'; }

  /** Should an extra connection to this URL go direct? */
  useDirect(url) {
    const m = this.mode();
    if (m === 'browser') return false;
    let host = '';
    try { host = new URL(url).hostname; } catch { return false; }
    const b = this.directBlocked.get(host);
    if (b && Date.now() < b.until) return false;
    return m === 'direct' || m === 'auto';
  }

  blockDirect(url, reason) {
    try { this.directBlocked.set(new URL(url).hostname, { reason, until: Date.now() + BLOCK_MS }); capSize(this.directBlocked); } catch {}
  }

  /** One failure can be a hiccup; a second one with no success in between blocks. A proxy that can't work blocks at once. */
  directFailure(url, err) {
    const host = new URL(url).hostname; const ago = Date.now() - this.directFailed.get(host);
    const never = /^NOVADM_(SOCKS|PROXY_HTTP|CERT)$/.test(err.code);
    if (!never && ago < 2000) return; // connections that fail together are one failure
    if (never || ago < BLOCK_MS) {
      this.directFailed.delete(host);
      return this.blockDirect(url, err.code || err.message);
    }
    this.directFailed.set(host, Date.now()); capSize(this.directFailed);
  }

  /**
   * Open a request. opts: { headers, range, timeoutMs, direct (bool), session }
   * A direct request that is refused (403 before data), or fails twice, blocks direct mode for that host for a
   * while, so later connections use the browser stack.
   */
  async open(url, opts = {}) {
    const ses = opts.session || this.session;
    if (!opts.direct) {
      try {
        return await this.browserOpen(url, { ...opts, session: ses });
      } catch (err) {
        // A file stored gzip-encoded (some S3/CDN setups): Chromium decodes it and fails on every range (AU-30).
        // NovaDM's own client saves the stored bytes, as curl does; browser-only mode keeps the error.
        if (!/ERR_CONTENT_DECODING_FAILED/.test(err && err.message) || this.mode() === 'browser') throw err;
        return this.directOpen(url, { ...opts, session: ses });
      }
    }
    try {
      const conn = await this.directOpen(url, { ...opts, session: ses });
      // Some CDNs refuse clients that don't look like a browser (TLS fingerprint, bot checks). Ask again
      // through the browser stack; if that is refused too, the caller sees a real 403 (connection limit).
      if (conn.status === 401 || conn.status === 403) {
        conn.abort();
        this.blockDirect(url, String(conn.status));
        return this.browserOpen(url, { ...opts, session: ses });
      }
      this.directFailed.delete(new URL(url).hostname);
      return conn;
    } catch (err) {
      // Whatever went wrong with NovaDM's own client (TLS refusal, a proxy that won't tunnel, a
      // timeout...), the browser's connection is the safe answer.
      this.directFailure(url, err);
      return this.browserOpen(url, { ...opts, session: ses });
    }
  }

  // ---- direct (undici) -------------------------------------------------------------------------

  async dispatcherFor(url, ses) {
    const { Agent, ProxyAgent } = getUndici();
    let proxy = 'DIRECT';
    try { proxy = await ses.resolveProxy(url); } catch {}
    // "PROXY host:port; DIRECT" -> first entry. SOCKS isn't supported by undici: use the browser stack.
    const first = String(proxy || 'DIRECT').split(';')[0].trim();
    if (/^SOCKS/i.test(first)) { const e = new Error('SOCKS proxy: browser stack only'); e.code = 'NOVADM_SOCKS'; throw e; }
    // undici reaches every site through a proxy with a CONNECT tunnel, which many proxies only allow
    // for HTTPS. Plain http:// links behind a proxy stay with the browser (it forwards them normally).
    if (/^(PROXY|HTTPS)\s/i.test(first) && /^http:/i.test(url)) { const e = new Error('http through a proxy: browser stack only'); e.code = 'NOVADM_PROXY_HTTP'; throw e; }
    // The certificates the user accepted apply to the normal session only: other sessions get their own agents.
    const key = (first || 'DIRECT') + (ses === this.session ? '' : '|other');
    let d = this.agents.get(key);
    if (d) return d;
    const connect = {
      allowH2: false, // also needed here: the agent's own option doesn't reach acceptedCertConnector, and HTTP/2 is slow on far servers
      ca: caCertificates(),
      timeout: 15000,
      // Secure DNS: resolve through the browser session (DNS-over-HTTPS when enabled).
      lookup: (hostname, options, cb) => {
        if (typeof options === 'function') { cb = options; options = {}; }
        ses.resolveHost(hostname, { queryType: options && options.family === 6 ? 'AAAA' : undefined })
          .then((r) => {
            const list = (r.endpoints || []).map((e) => ({ address: e.address, family: e.family === 'ipv6' ? 6 : 4 }));
            if (!list.length) return cb(Object.assign(new Error('DNS lookup failed for ' + hostname), { code: 'ENOTFOUND' }));
            if (this.refuse && list.some((x) => this.refuse(x.address))) return cb(refused());
            if (options && options.all) return cb(null, list);
            const v4 = list.find((x) => x.family === 4) || list[0];
            cb(null, v4.address, v4.family);
          })
          .catch((e) => cb(Object.assign(e, { code: e.code || 'ENOTFOUND' })));
      },
    };
    const m = /^PROXY\s+(.+)$/i.exec(first) || /^HTTPS\s+(.+)$/i.exec(first);
    if (m) {
      const scheme = /^HTTPS/i.test(first) ? 'https' : 'http';
      const creds = this.proxyCredentials ? this.proxyCredentials() : null;
      const token = creds ? 'Basic ' + Buffer.from(`${creds.user}:${creds.pass}`).toString('base64') : undefined;
      d = new ProxyAgent({ uri: `${scheme}://${m[1]}`, token, connections: 64, requestTls: { ca: caCertificates(), allowH2: false } });
    } else {
      // Many sockets per origin: the whole point of direct mode. HTTP/1.1 so each range is its own TCP stream.
      // pipelining 1 = one request at a time on a socket, which then stays open for the next part (0 closes it). It is
      // dropped after 4 s without work: a server may close it any moment, and the next request on it would fail.
      // Guarded reads (refuse) keep 0: they have no browser stack to fall back on.
      d = new Agent({ connections: 64, pipelining: this.refuse ? 0 : 1, connect: this.certFor && ses === this.session ? this.acceptedCertConnector(connect) : connect, allowH2: false, keepAliveTimeout: 4000 });
    }
    this.agents.set(key, d);
    return d;
  }

  /** A host the user proceeded past (REQ-308): its certificate passes when its SHA-256 fingerprint is the accepted one. */
  acceptedCertConnector(connect) {
    const { buildConnector } = getUndici();
    const strict = buildConnector(connect);
    const loose = buildConnector({ ...connect, rejectUnauthorized: false });
    return (opts, cb) => {
      const port = opts.port && String(opts.port) !== '443' ? ':' + opts.port : '';
      const fps = opts.protocol === 'https:' ? this.certFor(String(opts.hostname).toLowerCase() + port) : null;
      if (!fps || !fps.length) return strict(opts, cb);
      return loose(opts, (err, socket) => {
        if (err) return cb(err);
        const cert = socket.getPeerCertificate();
        const fp = cert && cert.raw ? 'sha256/' + require('crypto').createHash('sha256').update(cert.raw).digest('base64') : '';
        if (socket.authorized || fps.includes(fp)) return cb(null, socket);
        socket.destroy();
        cb(Object.assign(new Error('certificate is not the one accepted for ' + opts.hostname), { code: 'NOVADM_CERT' }));
      });
    };
  }

  async cookieHeader(url, ses) {
    try {
      const list = await ses.cookies.get({ url });
      return list.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return '';
    }
  }

  async directOpen(url, { headers = {}, range, timeoutMs = 30000, session: ses }) {
    const { request } = getUndici();
    const dispatcher = await this.dispatcherFor(url, ses);
    let current = url;
    // Cookies handed over with the download go only to the host they came for (see net.open).
    const explicitCookie = headers.cookie || headers.Cookie || '';
    for (let hop = 0; hop < 15; hop++) {
      // A literal address (also after a redirect) never reaches the lookup above: check it here.
      if (this.refuse) { const hn = new URL(current).hostname.replace(/^\[|\]$/g, ''); if (require('net').isIP(hn) && this.refuse(hn)) throw refused(); }
      const h = {};
      const keep = net.keepsSecrets(url, current);
      for (const [k, v] of Object.entries(headers)) {
        const key = k.toLowerCase();
        if (v == null || v === '' || HOP_HEADERS.has(key) || key === 'x-novadm-referer') continue;
        if (!keep && net.SECRET_HEADER.test(key)) continue; // Authorization, API keys, tokens stay with the host they were given for
        h[key] = String(v);
      }
      if (!h['user-agent']) h['user-agent'] = ses.getUserAgent();
      if (range) h.range = range;
      if (!h['accept-encoding']) h['accept-encoding'] = 'identity'; // ranges must be byte-exact
      delete h.cookie;
      const cookie = explicitCookie && keep ? explicitCookie : await this.cookieHeader(current, ses);
      if (cookie) h.cookie = cookie;
      // Our own deadline as well as undici's: a proxy that drops a CONNECT tunnel can leave undici's
      // request pending even after its signal is aborted.
      const ac = new AbortController();
      let timer;
      const pending = request(current, { method: 'GET', headers: h, dispatcher, signal: ac.signal, headersTimeout: timeoutMs, bodyTimeout: timeoutMs });
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const e = Object.assign(new Error('Connection timed out'), { code: 'ETIMEDOUT' });
          ac.abort(e);
          reject(e);
          pending.then((late) => { try { late.body.on('error', () => {}); late.body.destroy(); } catch {} }, () => {});
        }, timeoutMs);
      });
      let resp;
      try {
        resp = await Promise.race([pending, deadline]);
      } finally {
        clearTimeout(timer);
      }
      const status = resp.statusCode;
      if (status >= 300 && status < 400 && resp.headers.location) {
        resp.body.on('error', () => {}); // destroying the unread redirect body reports an abort
        resp.body.destroy();
        current = new URL(resp.headers.location, current).href;
        continue;
      }
      const flat = {};
      for (const [k, v] of Object.entries(resp.headers)) flat[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      const body = resp.body;
      // Shape the body like Electron's IncomingMessage: data/end/error/aborted + pause/resume.
      body.on('error', (e) => { if (e && (e.name === 'AbortError' || e.code === 'UND_ERR_ABORTED')) body.emit('aborted'); });
      return {
        res: body, status, headers: flat, finalUrl: current, transport: 'direct', httpVersion: '1.1',
        abort() { try { body.destroy(); } catch {} },
      };
    }
    throw new Error('Too many redirects');
  }

  async close({ now = false } = {}) {
    const old = [...this.agents.values()];
    this.agents.clear(); // first: a request made while the old ones finish needs a new one
    for (const d of old) { try { await (now ? d.destroy() : d.close()); } catch {} }
  }
}

function refused() { return Object.assign(new Error('Not fetched: a page on the internet asked for an address on this PC or a private network'), { code: 'NOVADM_GUARD' }); }


module.exports = { Transport };
