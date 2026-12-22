'use strict';
// tools/qc.js ui: one finding per problem however many screens show it, only new ones on a pull request; wording rules.
const test = require('node:test');
const assert = require('node:assert');
const { uiFindings, wording } = require('../tools/qc');

const problem = (where, rule = 'color-contrast') => ({ file: 'src/ui/panel.html', rule, where, message: 'm' });

test('qc ui: problems are merged over screens; a pull request sees only new ones and changed pictures', () => {
  const now = [{ screen: 'light-menu', percent: 0, problems: [problem('#a'), problem('#b')] },
    { screen: 'dark-menu', percent: 1.5, problems: [problem('#a')] }, { screen: 'light-media', error: 'boom\n at x' }];
  assert.deepStrictEqual(uiFindings(now).map((f) => `${f.check}/${f.rule}`), ['accessibility/color-contrast', 'accessibility/color-contrast', 'screens/broken', 'screens/changed']);
  const fresh = uiFindings(now, [{ screen: 'light-menu', problems: [problem('#a')] }]).filter((f) => f.check === 'accessibility');
  assert.strictEqual(fresh.length, 1);
  assert.match(fresh[0].message, /^`#b`/);
});

test('qc ui: wording is checked in text the user sees, not in code or comments', () => {
  const at = (file, line) => wording([[file, line]]).length;
  assert.strictEqual(at('src/ui/a.js', "say('Seamless downloads');"), 1);
  assert.strictEqual(at('src/ui/a.js', "const robust = 1; // robust, 5 PM"), 0);
  assert.strictEqual(at('src/ui/a.html', '<p>Starts at 5 PM</p>'), 1);
  assert.strictEqual(at('src/ui/a.html', '<p>Starts at 17:00, 5 pmol</p>'), 0);
});
