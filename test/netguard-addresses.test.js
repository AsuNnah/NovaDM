'use strict';
// netguard.js: which addresses are on this PC or a private network, at the edges of every range.
const test = require('node:test');
const assert = require('node:assert');
const { isPrivateIp, isPrivateUrl, isLocalPage, guardFor, sessionLookup, openerFor } = require('../src/main/netguard');

test('the first and last address of every private range, and their neighbours outside', () => {
  const inside = ['0.0.0.0', '0.255.255.255', '10.0.0.0', '10.255.255.255', '127.0.0.1', '127.255.255.255', '100.64.0.0', '100.127.255.255', '169.254.0.0', '169.254.255.255', '172.16.0.0', '172.31.255.255',
    '192.168.0.0', '192.168.255.255', '192.0.0.1', '198.18.0.0', '198.19.255.255', '224.0.0.1', '255.255.255.255',
    '::', '::1', '[::1]', 'fc00::1', 'fdff::1', 'fe80::1%eth0', 'febf::1', 'ff02::1', 'FE90::1', 'fea0::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101', '64:ff9b::10.0.0.1', '64:ff9b::a00:1'];
  const outside = ['1.0.0.0', '9.255.255.255', '11.0.0.0', '126.255.255.255', '128.0.0.0', '100.63.255.255', '100.128.0.0', '101.64.0.0', '169.253.1.1', '169.255.0.0', '168.254.1.1', '172.15.255.255', '172.32.0.0', '173.16.0.0', '192.167.255.255', '192.169.0.0', '191.168.1.1',
    '192.0.1.1', '192.1.0.0', '198.17.255.255', '198.20.0.0', '197.18.0.1', '223.255.255.255', '2001:4860::1', 'fbff::1', 'fe7f::1', 'fec0::1', '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::808:808', '', null, 'words', '1.2.3', '10.0.0.0.1'];
  assert.deepStrictEqual(inside.filter((a) => !isPrivateIp(a)), []); assert.deepStrictEqual(outside.filter(isPrivateIp), []);
});

test('names: reserved ones are local without a lookup; others go by every address they have', async () => {
  let asked = [];
  const lookup = async (h) => { asked.push(h); if (h.startsWith('none')) throw new Error('ENOTFOUND'); return h.startsWith('home') ? [{ address: '8.8.8.8' }, { address: '192.168.1.5' }] : [{ address: '8.8.8.8' }]; };
  const is = (u) => isPrivateUrl(u, { lookup });
  for (const u of ['http://localhost/', 'http://a.localhost/', 'http://nas.local/', 'http://x.internal/', 'http://box.lan./', 'http://router/', 'http://[::1]/', 'http://2130706433/', 'http://0x7f.1/']) assert.equal(await is(u), true, u);
  assert.deepStrictEqual(asked, []);
  assert.deepStrictEqual([await is('http://home.example/'), await is('http://open.example/'), await is('http://none.example/'), await is('nonsense'), await is('file:///x')], [true, false, false, false, false]);
  asked = []; await is('http://home.example/other'); await is('http://HOME.example./'); assert.deepStrictEqual(asked, [], 'remembered for a moment');
  assert.deepStrictEqual(['http://192.168.1.2/', 'http://nas.local/', 'http://nas/', 'http://home.example/', 'http://8.8.8.8/', '', 'file:///x'].map(isLocalPage), [true, true, true, false, false, false, false], 'a page is never local because of an answer it gave itself');
});

test('a remembered answer is used for 30 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e6 });
  let n = 0; const lookup = async () => { n++; return [{ address: '8.8.8.8' }]; };
  await isPrivateUrl('http://timed.example/', { lookup }); t.mock.timers.tick(29999); await isPrivateUrl('http://timed.example/', { lookup }); assert.equal(n, 1);
  t.mock.timers.tick(1); await isPrivateUrl('http://timed.example/', { lookup }); assert.equal(n, 2);
  const slow = isPrivateUrl('http://slow.example/', { lookup: () => new Promise(() => {}) }); t.mock.timers.tick(4000); assert.equal(await slow, false, 'a lookup that never answers');
});

test('the guard refuses for a page on the internet, not for one at home', async () => {
  await assert.rejects(guardFor('https://site.example/')('http://192.168.1.1/admin'), /private network/);
  await guardFor('https://site.example/')('http://8.8.8.8/'); await guardFor('http://192.168.1.9/media')('http://192.168.1.1/x');
});

test('behind a proxy no name is looked up here', async () => {
  const ses = (proxy) => ({ resolveProxy: async () => { if (!proxy) throw new Error('x'); return proxy; }, resolveHost: async () => ({ endpoints: [{ address: '10.0.0.1', family: 'ipv4' }] }) });
  assert.deepStrictEqual(await sessionLookup(ses('PROXY p:1'))('a.example'), []);
  for (const p of ['DIRECT', 'direct; PROXY p:1', '']) assert.deepStrictEqual(await sessionLookup(ses(p))('a.example'), [{ address: '10.0.0.1' }]);
  assert.deepStrictEqual(await sessionLookup({ resolveProxy: async () => '', resolveHost: async () => ({}) })('a.example'), []);
});

test('a guarded request connects through the pinned connection; behind a proxy or from a page at home, as usual', async () => {
  const made = []; class Transport { constructor(o) { this.o = o; made.push(this); } directOpen(url, o) { return ['pinned', url, o.headers]; } }
  const open = (url) => ['usual', url]; const ses = (p) => ({ resolveProxy: async () => { if (p instanceof Error) throw p; return p; } });
  const direct = ses('DIRECT'); const get = (s, page) => openerFor(s, page, { Transport, open })('https://cdn.example/x', { headers: { a: 1 } });
  assert.deepStrictEqual(await get(direct, 'https://site.example/'), ['pinned', 'https://cdn.example/x', { a: 1 }]); await get(direct, 'https://site.example/');
  assert.equal(made.length, 1, 'one per session'); assert.equal(made[0].o.refuse('10.0.0.1'), true);
  assert.equal((await get(ses(new Error('x')), 'https://site.example/'))[0], 'pinned');
  assert.equal((await get(ses('PROXY p:1; DIRECT'), 'https://site.example/'))[0], 'usual'); assert.equal((await get(direct, 'http://nas.local/'))[0], 'usual');
});

test('a site behind a bot check gets the request from the browser itself: the tab icon came back as a 403 page (1.10.7)', async () => {
  // The check answers NovaDM's own connection with 403 or 503 and a page, the browser's (with the site's cookies) with the file.
  const aborted = []; const answer = (status) => class { directOpen(url) { return { status, url, abort: () => aborted.push(url) }; } };
  const open = (url, o) => ({ status: 200, url, via: 'browser', guard: o.guard });
  const guard = () => {}; // a new session each time: the pinned connection is kept per session
  const get = (status) => openerFor({ resolveProxy: async () => 'DIRECT' }, 'https://site.example/', { Transport: answer(status), open })('https://site.example/favicon.ico', { guard });
  for (const status of [403, 503]) { const r = await get(status); assert.equal(r.via, 'browser', `${status}`); assert.equal(r.guard, guard, 'the address is still checked'); }
  assert.equal(aborted.length, 2, 'the refused answer is closed');
  for (const status of [200, 404]) assert.equal((await get(status)).status, status, 'other answers stay with the pinned connection');
});
