'use strict';
// tools/qc-blocker.js tells a filter list from what a broken server sends instead.
const test = require('node:test');
const assert = require('node:assert');
const { listProblem } = require('../tools/qc-blocker');

test('qc blocker: web pages and empty lists are not lists', () => {
  const list = `[Adblock Plus 2.0]\n! Title: x\n${Array.from({ length: 9 }, (_, i) => `||ads${i}.example^`).join('\n')}`;
  assert.strictEqual(listProblem(list), '');
  assert.match(listProblem('\n<!DOCTYPE html><title>502</title>'), /web page/);
  assert.match(listProblem('! only\n! comments\n'), /only 0 rules/);
});
