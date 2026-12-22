'use strict';
// tools/qc-downloads.js: only the exact file or an error with a reason is a right end.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { judge, FILE, PAGE } = require('../tools/qc-downloads');

test('qc downloads: a wrong, short or missing file marked as finished is found', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-judge-')), 'f');
  const done = (content) => { fs.writeFileSync(file, content); return judge({ state: 'done', file }); };
  assert.strictEqual(done(FILE), '');
  assert.match(done(FILE.subarray(0, 1000)), /wrong file/);
  assert.match(done(PAGE), /sign-in page/);
  fs.rmSync(path.dirname(file), { recursive: true });
  assert.match(judge({ state: 'done', file }), /no file/);
  assert.strictEqual(judge({ state: 'error', error: 'HTTP 403' }), '');
  assert.match(judge({ state: 'error' }), /without saying why/);
  assert.match(judge({ state: 'error', error: 'x' }, [FILE], true), /gave up/, 'where the file could be had');
  assert.match(judge({ state: 'hang', error: 'not finished' }), /not finished/);
});
