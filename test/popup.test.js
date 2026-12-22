'use strict';
// 1.7.7: the pop-up guard with a per-site "always block" next to the per-site "always allow".
const test = require('node:test');
const assert = require('node:assert');
const { PopupGuard } = require('../src/main/popup');

function guard(initial = {}) {
  const data = { popupMode: 'ask', popupAllow: [], popupBlock: [], ...initial };
  return Object.assign(new PopupGuard({ get: (k) => data[k], set: (c) => Object.assign(data, c) }), { data });
}
const page = 'https://shop.example/page';
const other = 'https://elsewhere.example/landing';

test('without a site list the modes work as before', () => {
  const g = guard();
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: null }), 'ask', 'a script opens another site: ask');
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: { mods: false } }), 'ask', 'a real click on a link to another site: ask');
  assert.equal(g.decideRequest({ pageUrl: page, url: 'https://shop.example/other', click: { mods: false } }), 'open', 'a link within the site');
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: { mods: true } }), 'open', 'Ctrl / middle click');
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: null, isAd: true }), 'block', 'an ad site');
  assert.equal(guard({ popupMode: 'block' }).decideRequest({ pageUrl: page, url: other, click: null }), 'block');
  assert.equal(guard({ popupMode: 'allow' }).decideRequest({ pageUrl: page, url: other, click: null }), 'open');
});

test('a site that is always blocked: its pop-ups never ask; the user\'s own clicks still open', () => {
  const g = guard({ popupBlock: ['shop.example'] });
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: null }), 'block', 'opened by a script');
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: { mods: false } }), 'block', 'a plain click that opens another site (the usual click-under trick) is blocked, not asked');
  assert.equal(g.decideRequest({ pageUrl: page, url: 'https://shop.example/other', click: { mods: false } }), 'open', 'a link within the site still works');
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: { mods: true } }), 'open', 'Ctrl / middle click is the user\'s own choice');
  assert.equal(g.decideRequest({ pageUrl: page, url: other, click: { mods: true }, isAd: true }), 'block', 'but never an ad site');
  assert.equal(g.decideRequest({ pageUrl: page, url: 'javascript:void(0)', click: null }), 'block');
  // The explicit choice beats the general setting, both ways round.
  assert.equal(guard({ popupMode: 'allow', popupBlock: ['shop.example'] }).decideRequest({ pageUrl: page, url: other, click: null }), 'block');
  assert.equal(guard({ popupMode: 'block', popupAllow: ['shop.example'] }).decideRequest({ pageUrl: page, url: other, click: null }), 'open');
  // Other sites are not affected, and a sub-domain counts as the same site.
  assert.equal(g.decideRequest({ pageUrl: 'https://news.example/a', url: other, click: null }), 'ask');
  assert.equal(g.decideRequest({ pageUrl: 'https://www.shop.example/x', url: other, click: null }), 'block');
});

test('blocking and allowing a site take it off the other list; both can be undone', () => {
  const g = guard({ popupAllow: ['shop.example'] });
  g.blockSite(page, true);
  assert.deepEqual([g.data.popupBlock, g.data.popupAllow], [['shop.example'], []]);
  assert.ok(g.siteBlocked(page) && !g.siteAllowed(page));
  g.allowSite(page, true);
  assert.deepEqual([g.data.popupBlock, g.data.popupAllow], [[], ['shop.example']]);
  g.blockSite(page, true); g.blockSite(page, false);
  assert.deepEqual(g.data.popupBlock, [], 'back to the general setting');
  g.blockSite('not an address', true);
  g.blockSite('', true);
  assert.deepEqual(g.data.popupBlock, [], 'nothing is added for an address without a site');
  g.blockSite(page, true); g.blockSite(page, true);
  assert.deepEqual(g.data.popupBlock, ['shop.example'], 'no duplicates');
});

test('every row of the table at the top of popup.js, for all three modes and both lists', () => {
  const { PopupGuard } = require('../src/main/popup');
  const page = 'https://www.site.example/a'; const own = 'https://site.example/b'; const other = 'https://other.example/';
  const rows = [ // request, ask, block, allow, site always blocked
    [{ url: other, isAd: true, click: { mods: true } }, 'block', 'block', 'open', 'block'], // "allow" is the user's word for everything
    [{ url: 'about:blank', click: { mods: true } }, 'block', 'block', 'open', 'block'],
    [{ url: undefined, click: null }, 'block', 'block', 'open', 'block'],
    [{ url: own, click: { mods: false } }, 'open', 'open', 'open', 'open'],
    [{ url: other, click: { mods: true } }, 'open', 'open', 'open', 'open'],
    [{ url: other, click: { mods: false } }, 'ask', 'ask', 'open', 'block'],
    [{ url: other, click: null }, 'ask', 'block', 'open', 'block'],
    [{ url: own, click: null }, 'ask', 'block', 'open', 'block'],
  ];
  const guard = (data) => new PopupGuard({ get: (k) => data[k], set: (p) => Object.assign(data, p) });
  for (const [r, ...want] of rows) {
    const got = ['ask', 'block', 'allow'].map((popupMode) => guard({ popupMode }).decideRequest({ pageUrl: page, ...r }));
    got.push(guard({ popupBlock: ['site.example'] }).decideRequest({ pageUrl: page, ...r }));
    assert.deepStrictEqual(got, want, JSON.stringify(r));
    assert.equal(guard({ popupMode: 'block', popupAllow: ['site.example'] }).decideRequest({ pageUrl: page, ...r }), 'open', 'always allowed: ' + JSON.stringify(r));
    assert.equal(guard({}).decideRequest({ pageUrl: page, ...r }), want[0], 'ask is the default');
  }
});

test('a site is on one list at a time, and taking it off one doesn\'t put it on the other', () => {
  const { PopupGuard } = require('../src/main/popup');
  const data = { popupBlock: ['a.example', 'b.example'] }; const g = new PopupGuard({ get: (k) => data[k], set: (p) => Object.assign(data, p) });
  g.allowSite('https://www.a.example/x'); assert.deepStrictEqual(data, { popupAllow: ['a.example'], popupBlock: ['b.example'] });
  g.blockSite('https://a.example/'); assert.deepStrictEqual(data, { popupAllow: [], popupBlock: ['b.example', 'a.example'] });
  g.blockSite('https://a.example/', false); assert.deepStrictEqual(data, { popupAllow: [], popupBlock: ['b.example'] });
  g.allowSite('not an address'); g.blockSite(''); assert.deepStrictEqual(data, { popupAllow: [], popupBlock: ['b.example'] });
  assert.deepStrictEqual([g.siteAllowed(''), g.siteBlocked(undefined), g.siteBlocked('https://x.b.example/')], [false, false, true]);
});
