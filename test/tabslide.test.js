'use strict';
// 1.11.1: where a dragged tab or group lands while the others slide aside (src/ui/tabslide.js).
const test = require('node:test');
const assert = require('node:assert');
const { slideTarget } = require('../src/ui/tabslide');

// Units are placed one after another, as if the dragged one were not there.
const strip = (...list) => { let left = 0; return list.map(([ids, width = 100, extra = {}]) => { const u = { ids, width, left, gid: null, pinned: false, ...extra }; left += width; return u; }); };
const tab = (left, extra) => ({ left, width: 100, group: false, gid: null, pinned: false, ...extra });

test('a tab passes a neighbour at its middle, not before', () => {
  const units = strip([[1]], [[2]], [[3]]);
  assert.equal(slideTarget(units, tab(0)).index, 0);
  assert.equal(slideTarget(units, tab(49)).index, 0);
  assert.equal(slideTarget(units, tab(51)).index, 1);
  assert.equal(slideTarget(units, tab(300)).index, 3);
  assert.equal(slideTarget(units, tab(-500)).index, 0);
  assert.equal(slideTarget([], tab(0)).index, 0);
});

test('groups: inside it joins, at the end it joins only while it leans on it', () => {
  const g = { gid: 'g1' };
  const units = strip([[1]], [[], 40, { ...g, chip: true }], [[2], 100, g], [[3], 100, g], [[4]]);
  assert.deepEqual(slideTarget(units, tab(240)), { at: 3, index: 2, groupId: 'g1' }); // between 2 and 3
  assert.deepEqual(slideTarget(units, tab(100)), { at: 1, index: 1, groupId: null }); // before the chip
  assert.deepEqual(slideTarget(units, tab(310)), { at: 4, index: 3, groupId: 'g1' }); // at its end, well over it
  assert.deepEqual(slideTarget(units, tab(339)), { at: 4, index: 3, groupId: null }); // a click that slipped by 1 px joins nothing
  assert.equal(slideTarget(units, tab(345, { gid: 'g1' })).groupId, 'g1', 'a member stays until pulled a quarter away');
  assert.equal(slideTarget(units, tab(370, { gid: 'g1' })).groupId, null);
});

test('a folded group counts its hidden tabs; the only tab of a group has no neighbour to join', () => {
  const units = strip([[1]], [[2, 3], 60, { gid: 'g1', chip: true }], [[4]]);
  assert.deepEqual(slideTarget(units, tab(165)), { at: 2, index: 3, groupId: null });
  assert.equal(slideTarget(units, tab(140)).groupId, 'g1');
  const alone = strip([[], 40, { gid: 'g1', chip: true }], [[4]]); // the dragged tab was all it had
  assert.deepEqual(slideTarget(alone, tab(10)), { at: 0, index: 0, groupId: null });
  assert.deepEqual(slideTarget(alone, tab(40, { gid: 'g1' })), { at: 1, index: 0, groupId: 'g1' });
});

test('pinned tabs stay first, the others after them; a whole group joins nothing', () => {
  const units = strip([[1], 36, { pinned: true }], [[2], 36, { pinned: true }], [[3]]);
  assert.equal(slideTarget(units, tab(0)).index, 2);
  assert.equal(slideTarget(units, tab(300, { pinned: true, width: 36 })).index, 2);
  const groups = strip([[1, 2], 240, { gid: 'g2' }], [[3]]);
  assert.deepEqual(slideTarget(groups, tab(200, { group: true, width: 240 })), { at: 1, index: 2, groupId: null });
});
