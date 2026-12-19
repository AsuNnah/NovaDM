'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { accentFor, contrast } = require('../src/main/accent');

test('the accent follows the system on Auto, and every choice is readable in light and dark', () => {
  assert.deepStrictEqual(accentFor('auto', '0078d4ff'), accentFor('auto', ''), "Windows' own blue is the design's blue");
  assert.notDeepStrictEqual(accentFor('auto', 'e81123ff'), accentFor('auto', ''), 'another Windows accent is used');
  assert.deepStrictEqual(accentFor('#ec4899', '0078d4ff'), accentFor('#ec4899', ''), 'a picked colour wins over the system');
  for (const c of ['auto', '#2563eb', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', '#10b981', '#06b6d4', '#000000', '#ffffff']) {
    const { light, dark } = accentFor(c, '');
    for (const on of ['#F3F3F3', '#FBFBFB', '#FFFFFF', light[1]]) assert.ok(contrast(light[0], on) >= 4.5, `${c} light on ${on}`);
    for (const on of ['#202020', '#2B2B2B', '#333333', dark[1]]) assert.ok(contrast(dark[0], on) >= 4.5, `${c} dark on ${on}`);
  }
});
