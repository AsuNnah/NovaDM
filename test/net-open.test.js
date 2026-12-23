'use strict';
// net.js: every request NovaDM makes itself. Electron's `net` is replaced by a scripted server, so redirects, sign-ins,
// time limits and cut connections can be tried one by one.
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { EventEmitter } = require('events');
const Module = require('module');

const load = Module._load;
let answer; // (req) => what the server does
const asked = [];
class Req extends EventEmitter {
  constructor(o) { super(); this.o = o; this.headers = {}; this.aborted = false; asked.push(this); }
  setHeader(k, v) { if (k === 'forbidden') throw new Error('not allowed'); this.headers[k] = v; }
  end() { setImmediate(() => answer(this)); }
  abort() { if (this.aborted) return; this.aborted = true; this.emit('abort'); }
  followRedirect() { this.followed = true; }
  reply(status, headers = {}, body = '') {
    const res = Object.assign(new EventEmitter(), { statusCode: status, headers });
    this.emit('response', res);
    setImmediate(() => { if (body !== null) { if (body.length) res.emit('data', Buffer.from(body)); res.emit('end'); } });
    return res;
  }
}
Module._load = function (id, ...rest) { return id === 'electron' ? { net: { request: (o) => new Req(o) } } : load.call(this, id, ...rest); };
const net = require('../src/main/net');
const ask = (how) => { asked.length = 0; answer = how; };

test('a request carries the headers it was given; the Referer travels under its own name until the session hook', async () => {
  ask((r) => r.reply(200, { 'Content-Type': ['text/plain'], '__proto__x': 'a' }));
  const c = await net.open('https://a.example/f', { session: { getUserAgent: () => 'UA' }, headers: { referer: 'https://a.example/', accept: '*/*', empty: '', forbidden: 'x' }, range: 'bytes=0-' });
  assert.deepStrictEqual(asked[0].headers, { accept: '*/*', 'user-agent': 'UA', range: 'bytes=0-', 'x-novadm-referer': 'https://a.example/' });
  assert.equal(c.headers['content-type'], 'text/plain');
  let hook; net.installRefererHook({ webRequest: { onBeforeSendHeaders: (f) => { hook = f; } } });
  hook({ requestHeaders: { 'X-NovaDM-Referer': 'https://a.example/', Referer: 'wrong', b: '1' } }, (r) => assert.deepStrictEqual(r, { requestHeaders: { b: '1', Referer: 'https://a.example/' } }));
  hook({ requestHeaders: { b: '1' } }, (r) => assert.deepStrictEqual(r, {}, 'other requests are left alone'));
});

test('a redirect to another site leaves the cookie and the sign-in behind; to the same site they go along', async () => {
  const go = async (to) => {
    ask((r) => (r.o.url.endsWith('/start') ? r.emit('redirect', 302, 'GET', to) : r.reply(200)));
    const c = await net.open('https://a.example/start', { headers: { cookie: 'sid=1', authorization: 'Bearer x', accept: '*/*' } });
    assert.equal(c.finalUrl, to);
    return asked[1].headers;
  };
  assert.deepStrictEqual(await go('https://a.example/file'), { cookie: 'sid=1', authorization: 'Bearer x', accept: '*/*' });
  assert.deepStrictEqual(await go('https://evil.example/file'), { accept: '*/*' });
  assert.deepStrictEqual(await go('http://a.example/file'), { accept: '*/*' }, 'nor from https down to http');
});

test('"without cookies" still holds after a redirect', async () => {
  ask((r) => (r.o.url.endsWith('/start') ? r.emit('redirect', 302, 'GET', 'https://a.example/file') : r.reply(200)));
  await net.open('https://a.example/start', { cookies: false, guard: () => {}, range: 'bytes=5-' });
  assert.deepStrictEqual(asked.map((r) => [r.o.useSessionCookies, r.headers.range]), [[false, 'bytes=5-'], [false, 'bytes=5-']], 'and so does the part of the file asked for');
});

test('a redirect the guard refuses is never requested; endless redirects end', async () => {
  ask((r) => r.emit('redirect', 302, 'GET', 'http://127.0.0.1/admin'));
  await assert.rejects(net.open('https://a.example/', { guard: (u) => { if (u.includes('127.0.0.1')) throw new Error('refused'); } }), /refused/);
  assert.equal(asked.length, 1);
  ask((r) => r.emit('redirect', 302, 'GET', r.o.url + 'x'));
  await assert.rejects(net.open('https://a.example/', { headers: { cookie: 'a=1' } }), /Too many redirects/);
  assert.equal(asked.length, 16);
  ask((r) => { r.emit('redirect', 302, 'GET', 'https://b.example/f'); r.reply(200); });
  const c = await net.open('https://a.example/');
  assert.ok(asked[0].followed && asked.length === 1, 'without anything to protect the same request goes on');
  assert.equal(c.finalUrl, 'https://b.example/f');
});

test('no answer in time, a broken line and a cancelled request are errors', async () => {
  ask(() => {});
  await assert.rejects(net.open('https://a.example/', { timeoutMs: 20 }), /timed out/);
  assert.ok(asked[0].aborted);
  ask((r) => r.emit('error', new Error('net::ERR_CONNECTION_RESET')));
  await assert.rejects(net.open('https://a.example/'), /RESET/);
  ask((r) => r.abort());
  await assert.rejects(net.open('https://a.example/'), /Aborted/);
});

test('a site or proxy gets its password once: a wrong one is not repeated forever', async () => {
  net.setProxyCredentials(() => ({ user: 'p', pass: '1' }));
  net.setSiteCredentials((url, host) => (host === 'a.example' ? { user: 's', pass: '2' } : null));
  const given = [];
  ask((r) => { for (const i of [0, 1]) r.emit('login', { isProxy: !!r.o.url.endsWith('proxy'), host: 'a.example' }, (...a) => given.push([i, ...a])); r.reply(401); });
  await net.open('https://a.example/site');
  await net.open('https://a.example/proxy');
  assert.deepStrictEqual(given, [[0, 's', '2'], [1], [0, 'p', '1'], [1]]);
  net.setProxyCredentials(); net.setSiteCredentials();
});

test('a body that is too large, stops, or is cut off is refused, not returned in part', async () => {
  const conn = (res) => ({ res, abort() { this.aborted = true; } });
  const start = (max, idle) => { const res = new EventEmitter(); const c = conn(res); return { res, c, done: net.readBody(c, max, idle) }; };
  const big = start(4); big.res.emit('data', Buffer.alloc(5)); await assert.rejects(big.done, /too large/); assert.ok(big.c.aborted);
  const slow = start(100, 20); slow.res.emit('data', Buffer.alloc(5)); await assert.rejects(slow.done, /stalled/); assert.ok(slow.c.aborted);
  const cut = start(100); cut.res.emit('data', Buffer.alloc(5)); cut.res.emit('aborted'); await assert.rejects(cut.done, /closed/);
  const bad = start(100); bad.res.emit('error', new Error('boom')); await assert.rejects(bad.done, /boom/);
});

test('fetchText unpacks a gzip answer nobody asked for, and turns an error page into an error', async () => {
  ask((r) => r.reply(200, { 'content-encoding': 'gzip' }, zlib.gzipSync('#EXTM3U')));
  assert.equal((await net.fetchText('https://a.example/')).text, '#EXTM3U');
  for (const [status, fatal] of [[404, true], [403, true], [408, false], [429, false], [503, false]]) {
    ask((r) => r.reply(status));
    await assert.rejects(net.fetchText('https://a.example/'), (e) => e.status === status && e.fatal === fatal, `${status}`);
  }
});

test('probe: the size comes from the range answer, or the length when the server has no ranges', async () => {
  ask((r) => r.reply(206, { 'content-range': 'bytes 0-0/5000', 'content-length': '1', 'content-type': 'Video/MP4; x=1', 'content-disposition': 'attachment' }, null));
  const { headers, ...p } = await net.probe('https://a.example/v');
  assert.deepStrictEqual(p, { status: 206, finalUrl: 'https://a.example/v', size: 5000, resumable: true, mime: 'video/mp4', disposition: 'attachment' });
  assert.ok(headers && asked[0].aborted && asked[0].headers.range === 'bytes=0-0');
  ask((r) => r.reply(200, { 'content-length': '700' }, null));
  assert.deepStrictEqual((({ size, resumable }) => [size, resumable])(await net.probe('https://a.example/v')), [700, false]);
  ask((r) => r.reply(206, { 'content-range': 'bytes 0-0/*' }, null));
  assert.equal((await net.probe('https://a.example/v')).size, -1, 'unknown');
  ask((r) => r.reply(410, {}, null));
  await assert.rejects(net.probe('https://a.example/v'), (e) => e.status === 410);
});

test('replayableHeaders keeps what the page sent, less what belongs to the connection or the browser', () => {
  assert.deepStrictEqual(net.replayableHeaders({ Accept: '*/*', Cookie: 'a=1', Range: 'bytes=0-', 'Sec-Fetch-Mode': 'cors', ':authority': 'x', 'X-Token': ['a', 'b'], 'User-Agent': 'UA' }), { accept: '*/*', 'x-token': 'a, b' });
});

test('which headers stay on their own site, and which Referer another site gets', () => {
  const home = 'https://a.example/x'; const other = 'https://b.example/y'; const kept = (h, to) => Object.keys(net.headersFor(h, home, to));
  const secret = ['Cookie', 'authorization', 'Proxy-Authorization', 'x-any', 'my-token-a', 'api-key', 'oauth2', 'client-secret-id']; const all = Object.fromEntries(['accept', 'max-x', 'my-cookie', ...secret].map((k) => [k, '1']));
  assert.deepStrictEqual(kept(all, other), ['accept', 'max-x', 'my-cookie']); assert.deepStrictEqual(kept(all, 'https://A.example/z'), Object.keys(all)); assert.deepStrictEqual(kept(all, 'http://a.example/z'), ['accept', 'max-x', 'my-cookie']); assert.deepStrictEqual(kept(all, 'https://a.example:8443/'), ['accept', 'max-x', 'my-cookie']);
  assert.deepStrictEqual([net.keepsSecrets('http://a.example/', 'https://a.example/'), net.keepsSecrets('http://a.example/', 'http://a.example/?u=http:'), net.keepsSecrets(home, 'https://a.example/?u=http://x')], [true, true, true]);
});

test('a page asking for "without" or with its own cookie; empty values and a second user agent are not sent', async () => {
  const sent = async (o) => { ask((r) => r.reply(200)); await net.open('https://a.example/', o); return asked[0]; }; const session = { getUserAgent: () => 'UA' };
  assert.deepStrictEqual([(await sent({})).o.useSessionCookies, (await sent({ headers: { cookie: 'a=1' } })).o.useSessionCookies, (await sent({ headers: { Cookie: 'a=1' } })).o.useSessionCookies, (await sent({ cookies: false })).o.useSessionCookies], [true, false, false, false]);
  const { o } = await sent({}); assert.deepStrictEqual([o.method, o.redirect, o.cache], ['GET', 'manual', 'no-store']); assert.deepStrictEqual((await sent({ session, headers: { 'User-Agent': 'own' } })).headers, { 'User-Agent': 'own' }); assert.deepStrictEqual((await sent({ headers: { a: undefined, b: null, c: '', d: '0' } })).headers, { d: '0' });
});

test('which errors are worth another try', () => {
  const fatal = (s) => new net.HttpError(s).fatal; assert.deepStrictEqual([399, 400, 404, 408, 425, 429, 499, 500, 503].map(fatal), [false, true, true, false, false, false, true, false, false]); assert.equal(new net.HttpError(404).message, 'HTTP 404'); assert.equal(new net.HttpError(404, 'gone').message, 'gone');
});
