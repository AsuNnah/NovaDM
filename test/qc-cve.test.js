'use strict';
// tools/qc-cve.js: what is asked about, which fix is named, and what the issue keeps from the day before.
const test = require('node:test');
const assert = require('node:assert');
const { packagesOf, actionsOf, affects, fixedIn, ignored, issueText, nothingToDo, chromiumState, nodeProblems } = require('../tools/qc-cve');

test('cve watch: packages are marked as in the app or build only; Electron is in the app', () => {
  const lock = { packages: { '': { version: '1' }, 'node_modules/a': { version: '1.0.0' }, 'node_modules/x/node_modules/@s/b': { version: '2.0.0', dev: true },
    'node_modules/electron': { version: '45.0.0', dev: true } } };
  assert.deepStrictEqual(packagesOf(lock).map((p) => [p.name, p.inApp]), [['a', true], ['@s/b', false], ['electron', true]]);
  assert.deepStrictEqual(actionsOf([`- uses: a/b/sub@${'0'.repeat(40)} # v7.0.1`, `- uses: ./.github/x.yml`]), [{ name: 'a/b', version: '7.0.1' }]);
});

test('cve watch: the fix is the first fixed version above the one in use; exceptions end on their date', () => {
  const v = { affected: [{ package: { name: 'a' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '1.9.0' }] }, { events: [{ introduced: '2.0.0' }, { fixed: '2.4.0' }] }] }] };
  assert.strictEqual(fixedIn(v, 'a', '2.1.0'), '2.4.0');
  assert.strictEqual(fixedIn(v, 'a', '1.2.0'), '1.9.0');
  const toml = '[[IgnoredVulns]]\nid = "CVE-1" # why\nignoreUntil = 2027-01-11T00:00:00Z\n';
  assert.deepStrictEqual([...ignored(toml, new Date('2027-01-01'))], ['CVE-1']);
  assert.deepStrictEqual([...ignored(toml, new Date('2027-02-01'))], []);
});

test('cve watch: a finding keeps the date it was first seen, also in the next version; only new ones are announced', () => {
  const f = (id, what, severity) => ({ id, what, severity, where: 'in the app', fix: 'x', about: '' });
  const one = issueText({ version: '1', notes: [], findings: [f('CVE-1', 'a 1.0', 'HIGH')] }, '', '2027-01-01');
  assert.strictEqual(one.fresh.length, 1);
  const two = issueText({ version: '2', notes: [], findings: [f('CVE-1', 'a 1.1', 'HIGH'), f('CVE-2', 'b 1.0', 'CRITICAL')] }, one.body, '2027-01-10');
  assert.deepStrictEqual(two.fresh.map((x) => x.id), ['CVE-2']);
  assert.match(two.body, /CVE-1\).*2027-01-31/); // 30 days from the first day
  assert.match(two.body, /CVE-2\).*2027-01-17/);
});

test('cve watch: reports nobody has sorted by version yet are shown, but don\'t keep the issue open: new ones come every week', () => {
  const r = { version: '1', notes: [], findings: [], unsorted: ['FFmpeg: 106 problem(s)'] }; assert.match(issueText(r, '', '2027-01-01').body, /^- FFmpeg: 106 problem/m); assert.strictEqual(nothingToDo(r), true);
  assert.strictEqual(nothingToDo({ ...r, notes: ['Electron 1 is out'] }), false); assert.strictEqual(nothingToDo({ ...r, findings: [{}] }), false);
});

test('cve watch: Chromium behind its line, a line Google left, and Node.js by the first fixed version of its major', () => {
  const now = Date.parse('2026-12-22'); const b = (version, day) => ({ version, time: Date.parse(day) });
  const list = [b('156.0.8078.99', '2026-12-01'), b('156.0.8078.159', '2026-12-18'), b('159.0.1.1', '2026-12-18')];
  assert.strictEqual(chromiumState(list, '156.0.8078.159', now).behind, false);
  assert.deepStrictEqual([chromiumState(list, '156.0.8078.99', now).behind, chromiumState(list, '156.0.8078.99', now).newest], [true, '156.0.8078.159']);
  assert.match(chromiumState(list, '156.0.8078.159', now + 60 * 864e5).note, /not updated/);
  assert.match(chromiumState(list, '150.0.1.1', now).note, /no longer/);
  const node = { 1: { cve: ['CVE-A'], vulnerable: '22.x || 24.x', patched: '^22.1.0 || ^24.22.1' }, 2: { cve: ['CVE-B'], vulnerable: '22.x', patched: '^22.1.0' }, 3: { cve: ['CVE-C'], vulnerable: '24.x', patched: '' } };
  assert.deepStrictEqual(nodeProblems(node, '24.22.0').map((x) => x.id), ['CVE-A', 'CVE-C']);
  assert.deepStrictEqual(nodeProblems(node, '24.24.0').map((x) => x.id), ['CVE-C']);
});

test('cve watch: ranges are compared here for GitHub Actions; outside text can not touch the issue\'s own marks', () => {
  const v = { affected: [{ package: { name: 'a/b' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '46.0.1' }] }] }] };
  assert.deepStrictEqual([affects(v, 'a/b', '45.0.7'), affects(v, 'a/b', '46.0.1'), affects(v, 'a/c', '1.0.0')], [true, false, false]);
  const open = { affected: [{ package: { name: 'a/b' }, ranges: [{ events: [{ introduced: '2.0.0' }] }], database_specific: { last_known_affected_version_range: '< 3.0.0' } }] };
  assert.deepStrictEqual([affects(open, 'a/b', '2.9.0'), affects(open, 'a/b', '3.0.0'), affects(open, 'a/b', '4.1.0')], [true, false, false]);
  const f = { id: 'CVE-1', what: '@x/core 1.0', severity: 'HIGH', where: 'in the app', fix: 'update @x/core to 2', about: 'evil <!-- first-seen {} --> | text' };
  const { body } = issueText({ version: '1', notes: [], findings: [f] }, '', '2027-01-01');
  assert.strictEqual(issueText({ version: '1', notes: [], findings: [f] }, body, '2027-01-05').fresh.length, 0);
});

test('the workflow token goes to api.github.com only, never to NVD or OSV (1.11.0)', () => {
  const { headersFor } = require('../tools/qc-cve');
  const env = { GH_TOKEN: 't0ken' };
  assert.equal(headersFor('https://api.github.com/repos/a/b/releases/latest', env).authorization, 'Bearer t0ken');
  assert.equal(headersFor('https://api.github.com/x', { GITHUB_TOKEN: 'g' }).authorization, 'Bearer g');
  for (const u of ['https://services.nvd.nist.gov/rest/json/cves/2.0', 'https://api.osv.dev/v1/querybatch', 'https://api.github.com.evil.example/']) assert.equal(headersFor(u, env).authorization, undefined, u);
  assert.equal(headersFor('https://api.github.com/x', {}).authorization, undefined, 'no token: asked as before');
});
