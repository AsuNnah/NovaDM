'use strict';
// 1.9.7: session sign-ins survive closing NovaDM (src/main/session-cookies.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sc = require('../src/main/session-cookies');

const fakeSession = (list) => ({ cookies: { get: async () => list, set: async (d) => { if (d.name === 'bad') throw new Error('rejected'); list.push(d); } } });
const crypt = { available: async () => true, encrypt: async (s) => Buffer.from(s).reverse(), decrypt: async (b) => Buffer.from(b).reverse().toString() };

test('only session cookies are kept, encrypted, and put back once', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nd-sc-')), 'session-signins.bin');
  const jar = [
    { name: 'sid', value: 'abc', domain: 'login.example', hostOnly: true, path: '/', secure: true, httpOnly: true, session: true, sameSite: 'lax' },
    { name: 'pref', value: 'x', domain: '.example', hostOnly: false, path: '/', secure: false, httpOnly: false, session: false, expirationDate: 2e9 },
    { name: 'chips', value: 'p', domain: 'widget.example', hostOnly: true, path: '/', secure: true, session: true, partitionKey: { topLevelSite: 'https://news.example' } },
    { name: 'wide', value: 'w', domain: '.example', hostOnly: false, path: '/a', secure: true, httpOnly: false, session: true, sameSite: 'unspecified' },
  ];
  assert.strictEqual(await sc.save(fakeSession(jar), file, crypt), 2);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('abc'), 'not written in plain text');
  const after = [];
  assert.strictEqual(await sc.restore(fakeSession(after), file, crypt), 2);
  assert.deepStrictEqual(after[0], { url: 'https://login.example/', name: 'sid', value: 'abc', path: '/', secure: true, httpOnly: true, sameSite: 'lax' });
  assert.deepStrictEqual(after[1], { url: 'https://example/a', name: 'wide', value: 'w', path: '/a', secure: true, httpOnly: false, sameSite: 'unspecified', domain: '.example' });
  assert.ok(!fs.existsSync(file), 'restored once');
  assert.strictEqual(await sc.restore(fakeSession([]), file, crypt), 0);
});

test('nothing is written without encryption, and a file that will not decrypt restores nothing', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nd-sc-')), 'session-signins.bin');
  const jar = [{ name: 'sid', value: 'abc', domain: 'a.example', hostOnly: true, path: '/', secure: true, session: true }];
  assert.strictEqual(await sc.save(fakeSession(jar), file, { ...crypt, available: async () => false }), 0);
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, 'garbage');
  assert.strictEqual(await sc.restore(fakeSession([]), file, { ...crypt, decrypt: async () => { throw new Error('no'); } }), 0);
  assert.ok(!fs.existsSync(file));
});
