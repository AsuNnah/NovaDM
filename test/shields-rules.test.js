'use strict';
// shields.js: every redirect rule with the addresses just beside it, and the memory behind the HTTPS upgrade.
const test = require('node:test');
const assert = require('node:assert');
const { Shields, debounce, stripTrackingParams, deAmpUrl, isLocalHost } = require('../src/main/shields');

const TO = 'https://target.example/a?b=1#c'; const enc = encodeURIComponent(TO);
const b64 = 'a1' + Buffer.from(TO).toString('base64url');
// hosts, path, parameters (null: the whole query is the address), value
const RULES = [
  [['google.com', 'www.google.co.uk', 'www.google.de'], '/url', ['q', 'url']], [['l.facebook.com', 'lm.facebook.com'], '/l.php', ['u']], [['l.instagram.com'], '/', ['u']],
  [['youtube.com', 'www.youtube.com', 'm.youtube.com'], '/redirect', ['q']], [['out.reddit.com'], '/t3_1', ['url']], [['steamcommunity.com'], '/linkfilter/', ['u', 'url']], [['steamcommunity.com'], '/linkfilter', ['u']],
  [['t.umblr.com'], '/redirect', ['z']], [['slack-redir.net'], '/link', ['url']], [['away.vk.com'], '/away.php', ['to']], [['linkedin.com', 'www.linkedin.com'], '/redir/redirect', ['url']], [['linkedin.com'], '/redir/redirect/', ['url']],
  [['duckduckgo.com'], '/l/', ['uddg']], [['duckduckgo.com'], '/l', ['uddg']], [['exit.sc'], '/', ['url']], [['deviantart.com', 'www.deviantart.com'], '/users/outgoing', null], [['href.li'], '/', null], [['bing.com', 'www.bing.com'], '/ck/a', ['u'], b64],
];

test('every redirect page leads straight to its target; an address that only looks like one is left alone', () => {
  for (const [hosts, path, params, value = enc] of RULES) {
    for (const host of hosts) for (const p of params || ['']) {
      const q = p ? `?x=1&${p}=${value}` : `?${value}`; const bare = `${host}${path}${q}`;
      assert.equal(debounce(`https://${bare}`), TO, bare); assert.equal(debounce(`http://${bare}`), TO, bare);
      const beside = [`https://x${bare}`, `https://${host}.evil.example${path}${q}`, `https://${host.replace('.', 'x')}${path}${q}`, `ftp://${bare}`];
      if (host !== 'out.reddit.com') beside.push(`https://${host}/x${path}${q}`, `https://${host}${path}x${q}`);
      if (path.includes('.')) beside.push(`https://${host}${path.replace('.', 'x')}${q}`);
      for (const u of beside) assert.equal(debounce(u), null, u);
    }
  }
});

test('a redirect page without a usable target is opened as it is', () => {
  for (const u of ['https://www.google.com/url', 'https://www.google.com/url?q=', 'https://www.google.com/url?q=javascript:alert(1)', 'https://www.google.com/url?q=/relative', 'https://href.li/?%', 'https://href.li/', 'https://www.bing.com/ck/a?u=a1!!', '', 'words', null]) assert.equal(debounce(u), null, String(u));
  const self = 'https://l.instagram.com/?u='; assert.equal(debounce(`${self}${encodeURIComponent(self)}`), self);
  assert.equal(debounce(`https://www.google.com/url?q=&url=${enc}`), TO, 'the next parameter when the first is empty');
  assert.equal(debounce(`https://www.bing.com/ck/a?u=${enc}`), TO, 'an address that isn\'t coded');
  assert.equal(debounce(`https://www.google.com/url?q=${b64}`), null, 'coded addresses are Bing\'s only');
  const odd = 'https://t.example/?a=~~~???>>>'; const code = Buffer.from(odd).toString('base64url'); assert.match(code, /[-_]/); assert.equal(debounce(`https://www.bing.com/ck/a?u=a1${code}`), new URL(odd).href);
});

test('every click identifier goes, whatever its case; the rest stays letter for letter', () => {
  const names = ['fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'igshid', 'igsh', 'mc_eid', '_hsenc', '_hsmi', '__hssc', '__hstc', '__hsfp', 'hsctatracking', 'mkt_tok', 'oly_anon_id', 'oly_enc_id', 'rb_clickid',
    's_cid', 'vero_id', 'wickedid', 'ml_subscriber', 'ml_subscriber_hash', 'srsltid', 'epik', 'sc_cid', 'li_fat_id', 'ck_subscriber_id'];
  for (const n of names) assert.equal(stripTrackingParams(`https://a.example/p?x=%20a+b&${n.toUpperCase()}=1&y#z`), 'https://a.example/p?x=%20a+b&y#z', n);
  assert.equal(stripTrackingParams('http://a.example/?gclid=1'), 'http://a.example/'); assert.equal(stripTrackingParams('https://a.example/?%67clid=1&%=2'), 'https://a.example/?%=2');
  for (const u of ['https://a.example/', 'https://a.example/?utm_source=x&gclidx=1', 'ftp://a.example/?gclid=1', 'words']) assert.equal(stripTrackingParams(u), null, u);
});

test('AMP copies: the publisher\'s own address, with its query and the right scheme', () => {
  const rows = { 'https://www.google.com/amp/s/news.example/story?x=1': 'https://news.example/story?x=1', 'https://google.co.uk/amp/news.example/story': 'http://news.example/story', 'https://news-example.cdn.ampproject.org/c/s/news.example/a.html': 'https://news.example/a.html',
    'https://news-example.cdn.ampproject.org/v/news.example/a': 'http://news.example/a', 'https://x.cdn.ampproject.org/wp/s/news.example/a': 'https://news.example/a', 'https://x.cdn.ampproject.org/i/s/news.example/a.jpg?w=1': 'https://news.example/a.jpg?w=1' };
  for (const [from, to] of Object.entries(rows)) assert.equal(deAmpUrl(from), to, from);
  for (const u of ['https://xgoogle.com/amp/s/a.example/b', 'https://google.com.evil.example/amp/s/a.example/b', 'https://www.google.com/x/amp/s/a.example/b', 'https://www.google.com/amp/', 'https://www.google.com/search?q=amp', 'https://cdn.ampproject.org.evil.example/c/s/a.example/b', 'https://x.cdn.ampproject.org/abc/s/a.example/b',
    'https://x.cdn.ampproject.org/c/s/nodot', 'https://x.cdn.ampproject.org/', 'ftp://www.google.com/amp/s/a.example/b', 'words']) assert.equal(deAmpUrl(u), null, u);
});

test('names and addresses that stay on http', () => {
  for (const h of ['', null, 'nas', 'localhost', 'a.local', 'a.localhost', 'a.test', 'a.internal', 'a.lan', 'a.home', 'a.corp', 'a.onion', 'a.i2p', 'NAS.LAN', '192.168.1.1', '8.8.8.8', '[::1]', '2001:db8::1']) assert.equal(isLocalHost(h), true, String(h));
  for (const h of ['a.example', 'lan.example', 'alocal.com', '1.2.3.4.example', 'x1.2.3.4', '1.2.3', 'a.localx']) assert.equal(isLocalHost(h), false, h);
});

const shields = (off = {}) => new Shields({ get: (k) => off[k] });
test('one address, all steps: redirect, AMP, identifiers, https; each counted once', () => {
  const s = shields(); const amp = 'http://www.google.com/amp/news.example/a?gclid=1&k=2';
  assert.equal(s.rewrite(`https://l.facebook.com/l.php?u=${encodeURIComponent(amp)}`), 'https://news.example/a?k=2');
  assert.deepStrictEqual(s.stats, { debounced: 1, stripped: 1, deAmp: 1, upgraded: 1 });
  assert.equal(shields().rewrite('https://news.example/'), null); assert.equal(shields().rewrite('https://a.example/?gclid=1'), 'https://a.example/');
  assert.equal(shields().rewrite(`https://href.li/?${enc}`), TO); assert.equal(shields().rewrite('https://www.google.com/amp/s/a.example/b'), 'https://a.example/b');
  const frame = shields(); const inFrame = (u) => frame.rewrite(u, { isMain: false });
  assert.deepStrictEqual([inFrame(`https://href.li/?${enc}`), inFrame('https://www.google.com/amp/s/a.example/b'), inFrame('http://a.example/'), inFrame('http://a.example/?gclid=1')], [null, null, null, 'http://a.example/']);
  const off = shields({ debounceLinks: false, deAmp: false, stripTrackingParams: false, httpsUpgrade: false });
  for (const u of [`https://href.li/?${enc}`, 'https://www.google.com/amp/s/a.example/b', 'https://a.example/?gclid=1', 'http://a.example/']) assert.equal(off.rewrite(u), null, u);
});

test('https upgrade: tried once, and a site that sends visitors back to http is left there', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const s = shields(); const http = 'http://back.example/x'; const https = 'https://back.example/x';
  assert.equal(s.rewrite(http), https); t.mock.timers.tick(15000);
  assert.equal(s.rewrite(http), https, 'a later visit is a new one'); t.mock.timers.tick(14999);
  assert.equal(s.rewrite(http), null, 'back within 15 seconds'); t.mock.timers.tick(1e6); assert.equal(s.rewrite(http), null); assert.equal(s.rewrite('http://back.example/other'), null);
  assert.equal(s.stats.upgraded, 2);
  for (const u of ['http://nas.lan/', 'http://a.example:8080/', 'https://a.example/']) assert.equal(s.rewrite(u), null, u);
});

test('a failed upgrade goes back to the address asked for; a typed one only when nothing answers https', () => {
  const s = shields(); s.rewrite('http://old.example/x?y');
  assert.equal(s.fallback('https://old.example/x?y', -107), 'http://old.example/x?y'); assert.equal(s.fallback('https://old.example/x?y', -107), null, 'once'); assert.equal(s.rewrite('http://old.example/z'), null);
  for (const code of [-100, -101, -102, -104, -107, -109, -118, -324]) assert.equal(shields().fallback('https://typed.example/', code, true), 'http://typed.example/', String(code));
  for (const [code, typed] of [[-201, true], [-107, false], [-105, true]]) assert.equal(shields().fallback('https://typed.example/', code, typed), null);
  const many = shields(); for (let i = 0; i <= 200; i++) many.rewrite(`http://s${i}.example/`);
  assert.deepStrictEqual([many.upgraded.size, many.recent.size, many.fallback('https://s0.example/', -102), many.fallback('https://s1.example/', -102)], [200, 200, null, 'http://s1.example/'], 'only the oldest is forgotten');
});
