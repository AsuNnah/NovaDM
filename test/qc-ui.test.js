'use strict';
// tools/qc.js ui: one finding per problem however many screens show it, only new ones on a pull request; wording rules.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { uiFindings, wording } = require('../tools/qc');

const problem = (where, rule = 'color-contrast') => ({ file: 'src/ui/panel.html', rule, where, message: 'm' });

test('qc ui: problems are merged over screens; a pull request sees only new ones and changed pictures', () => {
  const now = [{ screen: 'light-menu', diff: 1, percent: 0, problems: [problem('#a'), problem('#b')] },
    { screen: 'dark-menu', diff: 9, percent: 0, problems: [problem('#a')] }, { screen: 'light-media', error: 'boom\n at x' }];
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

test('qc ui: a screen that failed on either side is not judged, and is said so', () => {
  const now = [{ screen: 'light-menu', diff: 0, problems: [problem('#a')] }, { screen: 'light-media', error: 'x' }];
  assert.deepStrictEqual(uiFindings(now, [{ screen: 'light-menu', error: 'x' }, { screen: 'light-media', error: 'x' }]), []);
});

test('qc ui: a problem that only moved is not new; one more of the same is', () => {
  const at = (...w) => [{ screen: 'light-menu', diff: 0, problems: w.map((x) => problem(x)) }];
  assert.strictEqual(uiFindings(at('p:nth-child(3)', 'div[data-id="8"]'), at('p:nth-child(2)', 'div[data-id="3"]')).length, 0);
  assert.strictEqual(uiFindings(at('p:nth-child(3)', 'p:nth-child(4)'), at('p:nth-child(2)')).length, 1);
});

test('qc ui: escaped quotes are read, comments over several lines are not', () => {
  assert.strictEqual(wording([['src/ui/a.js', "say('It\\'s seamless');"]]).length, 1);
  assert.strictEqual(wording([['src/ui/a.html', '<!-- one\nrobust\n--><p>ok</p>\n<p>oops</p>']]).map((f) => f.line).join(), '4');
});

test('qc ui: every page of the interface is one of the screens that are looked at', () => {
  const none = () => async () => {}; const PAGES = { chrome: 'main', panel: 'menu' }; // the toolbar and its panels are in many screens
  const names = require('../tools/compare-screens.js')({ pageOf: none, panelOf: none }).map(([name]) => name);
  const missing = fs.readdirSync(path.join(__dirname, '..', 'src', 'ui')).filter((f) => f.endsWith('.html') && f !== 'siteext-host.html').map((f) => f.slice(0, -5)).filter((p) => !names.includes(PAGES[p] || p));
  assert.deepStrictEqual(missing, [], 'add it to tools/compare-screens.js (siteext-host is never shown)'); assert.ok(names.includes('settings-proxy'));
  assert.strictEqual(new Set(names).size, names.length, 'two screens with one name overwrite each other');
});
