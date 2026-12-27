'use strict';
// transport.js, its rules without a network (#304: tests caught 55 % of small breaks): when the browser's own connection
// is used, how a proxy is chosen, the Secure DNS lookup, which headers go out, redirects and time-outs. undici (Node's
// HTTP client) is a stand-in here that records what it is given.
const test = require('node:test');
const assert = require('node:assert');
const tls = require('tls');
const Module = require('module');
const { PassThrough } = require('stream');

const made = []; // [kind, options]
let answer = null; // (url, opts) -> response, or a promise of one
const sent = []; // [url, opts]
class Agent { constructor(o) { this.o = o; made.push(['Agent', o]); } close() { this.closed = 'close'; } destroy() { this.closed = 'destroy'; } }
class ProxyAgent extends Agent { constructor(o) { super(o); made[made.length - 1][0] = 'ProxyAgent'; } }
const fake = { Agent, ProxyAgent, request: async (url, o) => { sent.push([url, o]); return answer(url, o); }, buildConnector: (o) => Object.assign((opts, cb) => cb(null, null), { o }) };
const m = new Module(require.resolve('undici')); m.exports = fake; m.loaded = true; require.cache[require.resolve('undici')] = m;
const { Transport } = require('../src/main/transport');

const resp = (statusCode, headers = {}) => ({ statusCode, headers, body: new PassThrough() });
function session({ proxy = 'DIRECT', endpoints = [{ address: '127.0.0.1', family: 'ipv4' }], cookies = [] } = {}) {
  const asked = [];
  return {
    asked,
    resolveProxy: async () => { if (proxy instanceof Error) throw proxy; return proxy; },
    resolveHost: async (host, o) => { asked.push([host, o]); if (endpoints instanceof Error) throw endpoints; return { endpoints }; },
    getUserAgent: () => 'UA/1',
    cookies: { get: async ({ url }) => (cookies === 'throw' ? Promise.reject(new Error('x')) : cookies.filter((c) => !c.only || url.includes(c.only))) },
  };
}
const settings = (mode) => ({ get: (k) => (k === 'downloadTransport' ? mode : undefined) });
test.beforeEach(() => { made.length = 0; sent.length = 0; answer = () => resp(200); });

test('mode and useDirect: auto unless set; browser-only never; a blocked host waits until its time is over', (t) => {
  assert.equal(new Transport({}).mode(), 'auto');
  assert.equal(new Transport({ settings: settings(undefined) }).mode(), 'auto');
  assert.equal(new Transport({ settings: settings('browser') }).useDirect('https://a.example/'), false);
  const tr = new Transport({ settings: settings('direct') });
  assert.equal(tr.useDirect('https://a.example/'), true);
  assert.equal(tr.useDirect('not a url'), false);
  t.mock.method(Date, 'now', () => 1000);
  tr.blockDirect('https://a.example/x', 'why');
  assert.deepStrictEqual(tr.directBlocked.get('a.example'), { reason: 'why', until: 1000 + 600000 });
  assert.equal(tr.useDirect('https://a.example/'), false);
  Date.now.mock.mockImplementation(() => 1000 + 600000); // its time is over at that very moment
  assert.equal(tr.useDirect('https://a.example/'), true);
  assert.equal(tr.useDirect('https://b.example/'), true, 'another host is not blocked');
  tr.blockDirect('not a url', 'x'); // ignored, no throw
  for (let i = 0; i < 1100; i++) tr.blockDirect(`https://h${i}.example/`, 'x');
  assert.ok(tr.directBlocked.size <= 1000, 'the list is capped');
});

test('directFailure: one failure is a hiccup, a second within 10 minutes blocks; failures 2 s apart or less are one', (t) => {
  let now = 50000; t.mock.method(Date, 'now', () => now);
  const tr = new Transport({});
  const err = (code, message = 'boom') => Object.assign(new Error(message), code ? { code } : {});
  tr.directFailure('https://a.example/', err('E1'));
  assert.equal(tr.directFailed.get('a.example'), 50000); assert.equal(tr.directBlocked.size, 0);
  now += 1999; tr.directFailure('https://a.example/', err('E1'));
  assert.equal(tr.directFailed.get('a.example'), 50000, 'together: one failure'); assert.equal(tr.directBlocked.size, 0);
  now = 52000; tr.directFailure('https://a.example/', err('E2'));
  assert.equal(tr.directBlocked.get('a.example').reason, 'E2', 'exactly 2 s later counts'); assert.equal(tr.directFailed.has('a.example'), false);
  tr.directFailure('https://b.example/', err(undefined, 'no code'));
  now += 600000; tr.directFailure('https://b.example/', err(undefined, 'no code'));
  assert.equal(tr.directBlocked.has('b.example'), false, 'exactly 10 minutes later: a new first failure');
  assert.equal(tr.directFailed.get('b.example'), now);
  now += 5000; tr.directFailure('https://b.example/', err(undefined, 'no code'));
  assert.equal(tr.directBlocked.get('b.example').reason, 'no code', 'no code: the message is the reason');
  for (const code of ['NOVADM_SOCKS', 'NOVADM_PROXY_HTTP', 'NOVADM_CERT']) {
    const u = `https://${code}.example/`; tr.directFailure(u, err(code));
    assert.ok(tr.directBlocked.has(new URL(u).hostname), `${code} blocks at once`);
  }
  for (const code of ['XNOVADM_SOCKS', 'NOVADM_SOCKSX']) { const u = `https://${code}.example/`; tr.directFailure(u, err(code)); assert.ok(!tr.directBlocked.has(new URL(u).hostname), code); }
});

test('open: browser stack by default with the session; a refused or failing direct client falls back; a success clears the failure', async () => {
  const ses = session(); const other = session(); const seen = [];
  const browserOpen = async (url, o) => { seen.push(o.session); if (url.includes('undef')) throw undefined; return { via: 'browser', o }; };
  const tr = new Transport({ session: ses, browserOpen, settings: settings('auto') });
  assert.equal((await tr.open('https://a.example/', { range: 'bytes=0-' })).o.range, 'bytes=0-');
  await tr.open('https://a.example/', { session: other });
  assert.deepStrictEqual(seen, [ses, other]);
  await assert.rejects(tr.open('https://undef.example/'), (e) => e === undefined, 'a thrown nothing stays nothing');
  for (const status of [401, 403]) {
    let aborted = false; seen.length = 0;
    tr.directOpen = async () => ({ status, abort: () => { aborted = true; } });
    assert.equal((await tr.open(`https://s${status}.example/`, { direct: true, session: other })).via, 'browser');
    assert.ok(aborted); assert.equal(tr.directBlocked.get(`s${status}.example`).reason, String(status)); assert.deepStrictEqual(seen, [other]);
  }
  tr.directFailed.set('ok.example', 1);
  tr.directOpen = async (url, o) => ({ status: 200, session: o.session });
  assert.equal((await tr.open('https://ok.example/', { direct: true })).session, ses);
  assert.equal(tr.directFailed.has('ok.example'), false);
  seen.length = 0; tr.directOpen = async () => { throw Object.assign(new Error('tls'), { code: 'EPROTO' }); };
  assert.equal((await tr.open('https://bad.example/', { direct: true, session: other })).via, 'browser');
  assert.ok(tr.directFailed.has('bad.example')); assert.deepStrictEqual(seen, [other]);
});

test('dispatcherFor: proxies, SOCKS and plain http behind a proxy; one agent per proxy and session kind', async () => {
  const tr = new Transport({ session: session() });
  const d = await tr.dispatcherFor('https://a.example/', session({ proxy: new Error('no answer') }));
  assert.equal(made[0][0], 'Agent', 'no proxy answer: direct');
  const o = d.o;
  assert.deepStrictEqual([o.connections, o.pipelining, o.allowH2, o.keepAliveTimeout], [64, 1, false, 4000]);
  assert.deepStrictEqual([o.connect.allowH2, o.connect.timeout], [false, 15000]);
  const roots = tls.getCACertificates('default'); const own = tls.getCACertificates('system');
  assert.ok(roots.every((c) => o.connect.ca.includes(c)) && own.every((c) => o.connect.ca.includes(c)), 'Node\'s roots and the system store');
  const ses = tr.session;
  const d1 = await tr.dispatcherFor('https://a.example/', ses);
  assert.strictEqual(await tr.dispatcherFor('https://b.example/', ses), d1, 'the same agent for the same proxy and session');
  const d2 = await tr.dispatcherFor('https://a.example/', session());
  assert.notStrictEqual(d2, d1, 'another session gets its own');
  assert.strictEqual(d2.o.connect.ca, d1.o.connect.ca, 'the certificates are read once');
  assert.strictEqual(await tr.dispatcherFor('https://a.example/', Object.assign(session({ proxy: ';' }), {})), d2, 'an empty answer is DIRECT');

  const p = await tr.dispatcherFor('https://a.example/?from=http://x', session({ proxy: '  PROXY proxy.example:8080 ; DIRECT' }));
  assert.equal(made.at(-1)[0], 'ProxyAgent');
  assert.equal(p.o.uri, 'http://proxy.example:8080'); assert.equal(p.o.token, undefined); assert.equal(p.o.connections, 64);
  assert.deepStrictEqual([p.o.requestTls.allowH2, Array.isArray(p.o.requestTls.ca)], [false, true]);
  tr.proxyCredentials = () => ({ user: 'u', pass: 'p' });
  const s = await tr.dispatcherFor('https://a.example/', session({ proxy: 'HTTPS secure.example:443' }));
  assert.equal(s.o.uri, 'https://secure.example:443'); assert.equal(s.o.token, `Basic ${Buffer.from('u:p').toString('base64')}`);
  const odd = await tr.dispatcherFor('http://a.example/', session({ proxy: 'SOMEPROXY x:1' }));
  assert.equal(made.at(-1)[0], 'Agent'); assert.ok(odd);

  await assert.rejects(tr.dispatcherFor('https://a.example/', session({ proxy: 'socks5 s.example:1080' })), { code: 'NOVADM_SOCKS' });
  assert.ok(await tr.dispatcherFor('https://a.example/', session({ proxy: 'PROXY socks.example:1' })), 'a proxy named socks is not SOCKS');
  await assert.rejects(tr.dispatcherFor('http://a.example/', session({ proxy: 'PROXY p.example:1' })), { code: 'NOVADM_PROXY_HTTP' });
  await assert.rejects(tr.dispatcherFor('http://a.example/', session({ proxy: 'HTTPS p.example:1' })), { code: 'NOVADM_PROXY_HTTP' });

  const guarded = new Transport({ session: session(), refuse: () => false });
  assert.equal((await guarded.dispatcherFor('https://a.example/', guarded.session)).o.pipelining, 0, 'guarded reads: a socket per request');
  const certs = new Transport({ session: session(), certFor: () => [] });
  assert.equal(typeof (await certs.dispatcherFor('https://a.example/', certs.session)).o.connect, 'function', 'accepted certificates: the normal session');
  assert.equal(typeof (await certs.dispatcherFor('https://a.example/', session())).o.connect, 'object', 'not other sessions');
});

test('the Secure DNS lookup: the session answers; IPv4 first; refused addresses; errors keep or get a code', async () => {
  const look = async (ses, refuse, ...args) => {
    const tr = new Transport({ session: ses, refuse });
    const d = await tr.dispatcherFor('https://a.example/', ses);
    return new Promise((resolve) => d.o.connect.lookup('a.example', ...args, (...r) => resolve(r)));
  };
  const both = [{ address: '::1', family: 'ipv6' }, { address: '10.1.1.1', family: 'ipv4' }];
  assert.deepStrictEqual(await look(session({ endpoints: both }), null), [null, '10.1.1.1', 4]);
  assert.deepStrictEqual(await look(session({ endpoints: both.slice(0, 1) }), null, {}), [null, '::1', 6]);
  assert.deepStrictEqual(await look(session({ endpoints: both }), null, { all: true }), [null, [{ address: '::1', family: 6 }, { address: '10.1.1.1', family: 4 }]]);
  const six = session(); await look(six, null, { family: 6 }); await look(six, null, { family: 4 }); await look(six, null);
  assert.deepStrictEqual(six.asked.map(([, o]) => o.queryType), ['AAAA', undefined, undefined]);
  const [none] = await look(session({ endpoints: [] }), null, {});
  assert.deepStrictEqual([none.code, none.message], ['ENOTFOUND', 'DNS lookup failed for a.example']);
  const [guard] = await look(session({ endpoints: both }), (ip) => ip === '10.1.1.1', {});
  assert.equal(guard.code, 'NOVADM_GUARD', 'one refused address is enough');
  assert.deepStrictEqual(await look(session({ endpoints: both }), () => false, {}), [null, '10.1.1.1', 4]);
  const [plain] = await look(session({ endpoints: new Error('down') }), null, {});
  assert.equal(plain.code, 'ENOTFOUND');
  const [coded] = await look(session({ endpoints: Object.assign(new Error('x'), { code: 'EAI_AGAIN' }) }), null, {});
  assert.equal(coded.code, 'EAI_AGAIN');
});

test('directOpen: headers like the browser, cookies per host, redirects, flat response headers', async () => {
  const ses = session({ cookies: [{ name: 'sid', value: '1', only: 'a.example' }, { name: 'x', value: '2', only: 'a.example' }] });
  const tr = new Transport({ session: ses });
  const hop = { host: 'h', connection: 'c', 'keep-alive': 'k', 'transfer-encoding': 't', upgrade: 'u', 'proxy-connection': 'p', te: 't', trailer: 't' };
  answer = (url) => (url.endsWith('/start') ? resp(302, { location: '/end' }) : resp(206, { 'Content-Range': 'bytes 0-1/2', 'set-cookie': ['a=1', 'b=2'] }));
  const conn = await tr.directOpen('https://a.example/start', { headers: { ...hop, 'X-NovaDM-Referer': 'r', empty: '', nothing: null, Accept: '*/*' }, range: 'bytes=0-1', session: ses });
  const h = sent[0][1].headers;
  for (const k of [...Object.keys(hop), 'x-novadm-referer', 'empty', 'nothing']) assert.ok(!(k in h), `${k} is not sent`);
  assert.deepStrictEqual([h.accept, h['user-agent'], h.range, h['accept-encoding'], h.cookie], ['*/*', 'UA/1', 'bytes=0-1', 'identity', 'sid=1; x=2']);
  assert.equal(sent[0][1].method, 'GET'); assert.equal(sent[0][1].headersTimeout, 30000);
  assert.deepStrictEqual(sent.map(([u]) => u), ['https://a.example/start', 'https://a.example/end']);
  assert.deepStrictEqual([conn.status, conn.finalUrl, conn.transport, conn.httpVersion], [206, 'https://a.example/end', 'direct', '1.1']);
  assert.deepStrictEqual(conn.headers, { 'content-range': 'bytes 0-1/2', 'set-cookie': 'a=1, b=2' });

  sent.length = 0; answer = () => resp(200);
  await tr.directOpen('https://a.example/', { headers: { 'user-agent': 'Own', 'accept-encoding': 'gzip', Cookie: 'given=1' }, session: ses });
  assert.deepStrictEqual([sent[0][1].headers['user-agent'], sent[0][1].headers['accept-encoding'], sent[0][1].headers.cookie, sent[0][1].headers.range], ['Own', 'gzip', 'given=1', undefined]);
  sent.length = 0; answer = (url) => (url.includes('a.example') ? resp(301, { location: 'https://b.example/f' }) : resp(200));
  await tr.directOpen('https://a.example/', { headers: { cookie: 'given=1' }, session: ses });
  assert.equal(sent[1][1].headers.cookie, undefined, 'a cookie handed over stays with its own site');
  assert.equal((await tr.cookieHeader('https://a.example/', session({ cookies: 'throw' }))), '', 'a cookie store error: none');

  for (const [status, follows] of [[300, true], [399, true], [299, false], [400, false]]) {
    sent.length = 0; answer = (url) => (url.endsWith('/r') ? resp(status, { location: '/s' }) : resp(200));
    assert.equal((await tr.directOpen('https://a.example/r', { session: ses })).status, follows ? 200 : status, String(status));
  }
  sent.length = 0; answer = () => resp(302, {}); // no location: the answer itself
  assert.equal((await tr.directOpen('https://a.example/r', { session: ses })).status, 302);
  let redirects = 0; answer = () => { redirects++; return resp(302, { location: '/again' }); };
  await assert.rejects(tr.directOpen('https://a.example/', { session: ses }), /Too many redirects/);
  assert.equal(redirects, 15);
});

test('directOpen: refused literal addresses, our own deadline, and an aborted body reports "aborted"', async () => {
  const ses = session();
  const guarded = new Transport({ session: ses, refuse: (ip) => ip === '10.0.0.5' || ip === '::5' });
  await assert.rejects(guarded.directOpen('http://10.0.0.5/', { session: ses }), { code: 'NOVADM_GUARD' });
  await assert.rejects(guarded.directOpen('http://[::5]/', { session: ses }), { code: 'NOVADM_GUARD' }, 'an IPv6 address in brackets');
  answer = (url) => (url.includes('ok.example') ? resp(302, { location: 'http://10.0.0.5/' }) : resp(200));
  await assert.rejects(guarded.directOpen('https://ok.example/', { session: ses }), { code: 'NOVADM_GUARD' }, 'also after a redirect');

  const tr = new Transport({ session: ses });
  const late = resp(200); let destroyed = false; late.body.destroy = () => { destroyed = true; };
  let release; answer = () => new Promise((r) => { release = () => r(late); });
  await assert.rejects(tr.directOpen('https://slow.example/', { session: ses, timeoutMs: 30 }), { code: 'ETIMEDOUT', message: 'Connection timed out' });
  assert.ok(sent.at(-1)[1].signal.aborted, 'the request is told to stop');
  release(); await new Promise((r) => setImmediate(r));
  assert.ok(destroyed, 'an answer that comes too late is closed');

  answer = () => resp(200);
  const conn = await tr.directOpen('https://a.example/', { session: ses });
  const told = []; conn.res.on('aborted', () => told.push('aborted'));
  for (const e of [Object.assign(new Error('a'), { name: 'AbortError' }), Object.assign(new Error('b'), { code: 'UND_ERR_ABORTED' }), new Error('other')]) conn.res.emit('error', e);
  assert.deepStrictEqual(told, ['aborted', 'aborted']);
  conn.abort(); assert.ok(conn.res.destroyed);
});

test('close: the agents are closed (or destroyed at once) and new requests get new ones', async () => {
  const tr = new Transport({ session: session() });
  const a = await tr.dispatcherFor('https://a.example/', tr.session);
  await tr.close();
  assert.equal(a.closed, 'close'); assert.equal(tr.agents.size, 0);
  const b = await tr.dispatcherFor('https://a.example/', tr.session);
  assert.notStrictEqual(b, a);
  await tr.close({ now: true }); assert.equal(b.closed, 'destroy');
});

test('an accepted certificate: looked up by host and port (not 443), passes by its fingerprint, else refused', async () => {
  const crypto = require('crypto');
  const raw = Buffer.from('a certificate'); const fp = `sha256/${crypto.createHash('sha256').update(raw).digest('base64')}`;
  const asked = [];
  const tr = new Transport({ session: session(), certFor: (host) => { asked.push(host); return host.startsWith('ok') ? [fp] : host.startsWith('other') ? ['sha256/else'] : []; } });
  let socket; let failWith = null;
  const realBuild = fake.buildConnector;
  fake.buildConnector = (o) => (opts, cb) => (failWith ? cb(failWith) : cb(null, o.rejectUnauthorized === false ? socket : 'strict'));
  const connect = tr.acceptedCertConnector({});
  fake.buildConnector = realBuild;
  const run = (opts) => new Promise((r) => connect(opts, (err, s) => r([err, s])));
  const sock = (authorized, cert = { raw }) => ({ authorized, getPeerCertificate: () => cert, destroy() { this.destroyed = true; } });

  assert.deepStrictEqual(await run({ protocol: 'https:', hostname: 'Plain.example', port: 443 }), [null, 'strict'], 'nothing accepted: the strict check');
  assert.deepStrictEqual(await run({ protocol: 'http:', hostname: 'ok.example' }), [null, 'strict'], 'not https: strict');
  socket = sock(false); assert.deepStrictEqual(await run({ protocol: 'https:', hostname: 'OK.example', port: '443' }), [null, socket], 'the accepted fingerprint passes');
  socket = sock(false); await run({ protocol: 'https:', hostname: 'ok.example', port: 8443 });
  assert.deepStrictEqual(asked.slice(-1), ['ok.example:8443']);
  socket = sock(true); assert.deepStrictEqual(await run({ protocol: 'https:', hostname: 'other.example' }), [null, socket], 'a valid certificate passes anyway');
  socket = sock(false); const [err] = await run({ protocol: 'https:', hostname: 'other.example' });
  assert.deepStrictEqual([err.code, err.message, socket.destroyed], ['NOVADM_CERT', 'certificate is not the one accepted for other.example', true]);
  socket = sock(false, {}); assert.equal((await run({ protocol: 'https:', hostname: 'other.example' }))[0].code, 'NOVADM_CERT', 'no certificate: refused');
  failWith = new Error('refused'); assert.equal((await run({ protocol: 'https:', hostname: 'ok.example' }))[0], failWith);
  assert.deepStrictEqual(asked.slice(0, 2), ['plain.example', 'ok.example'], 'the host lower-cased, port 443 left out');
});
