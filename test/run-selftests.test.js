'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { problem, scrub, summary } = require('../tools/run-selftests');

test('a self-test passes only when its result says so', () => {
  assert.equal(problem({ ok: true, checks: { a: true } }), '');
  assert.match(problem(null), /no result/);
  assert.equal(problem({ ok: true, checks: { a: true, b: false } }), 'failed checks: b');
  assert.equal(problem({ fatal: 'Error: x\n at y' }), 'Error: x');
  assert.match(problem({}), /not ok/); // crashed before it set ok
});

test('the public report names failed and flaky tests, without the user name or an e-mail address', () => {
  const mail = ['someone', 'mail.example'].join('@');
  const text = summary([{ name: 'a', state: 'ok', why: '' }, { name: 'b', state: 'failed', why: 'lost' }, { name: 'c', state: 'flaky', why: 'slow' }], 'Linux');
  assert.match(text, /Linux: 1 of 3 passed/); assert.match(text, /Failed twice \(1\)\*\*\n- `b`: lost/); assert.match(text, /Flaky.*\(1\)\*\*\n- `c`: slow/);
  assert.equal(scrub(`/home/someone/x ${mail}`, '/home/someone'), '~/x <e-mail>');
});
