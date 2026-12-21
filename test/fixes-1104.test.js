'use strict';
// 1.10.4: an ad-block list rule must not be able to run its own code through a scriptlet argument.
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { CosmeticFilter } = require('@ghostery/adblocker-electron');
require('../src/main/adblock'); // installs the fix

// How the engine (resources.js assembleScript) wraps a scriptlet: its arguments go into backtick strings.
const scriptlet = (body) => `(${body})(...[\`{{1}}\`,\`{{2}}\`,\`{{3}}\`].filter((a,i) => a !== '{{'+(i+1)+'}}').map((a) => decodeURIComponent(a)))`;
function run(rule) {
  const box = {}; box.globalThis = box;
  const code = CosmeticFilter.parse(rule).getScript(() => scriptlet('function (...args) { globalThis.ARGS = args; }'));
  vm.runInNewContext(code, box);
  return box;
}

test('a backtick in a scriptlet argument stays inside the argument', () => {
  const box = run('example.com##+js(x, a`\\,Function`globalThis.RAN=1```\\,`)');
  assert.equal(box.RAN, undefined, 'the rule ran its own code');
  assert.deepEqual(box.ARGS, ['a`,Function`globalThis.RAN=1```,`']);
});

test("$' and $` in an argument stay text (replace() reads them as the rest of the script)", () => {
  const box = run("example.com##+js(x, $', $`, $&$$)");
  assert.deepEqual(box.ARGS, ["$'", '$`', '$&$$']);
});

test('normal arguments reach the scriptlet unchanged', () => {
  assert.deepEqual(run('example.com##+js(x, a.b(c)[0], $x{y}|z*, q`r)').ARGS, ['a.b(c)[0]', '$x{y}|z*', 'q`r']);
});
