'use strict';
// tools/eslint-slop.js: each rule catches its planted case and leaves the normal one alone.
const { describe, it } = require('node:test');
const { RuleTester } = require('eslint');
const { rules } = require('../tools/eslint-slop');

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs' } });
const bad = (code) => ({ code, errors: 1 });

tester.run('commented-code', rules['commented-code'], {
  valid: ['// Send the file again when the server drops it.\nx();', '// Usage:\n//   const tx = new T();\n//   tx.end();\nx();'],
  invalid: [bad('// const old = load();\nx();'), bad('// retry(url);\nx();'), bad('x();\n// }')],
});
tester.run('todo-without-issue', rules['todo-without-issue'], {
  valid: ['// TODO(#123): split the queue\nx();'],
  invalid: [bad('// TODO: handle errors\nx();'), bad('/* FIXME later */ x();')],
});
tester.run('placeholder', rules.placeholder, {
  valid: ["const s = 'Download finished';"],
  invalid: [bad("const s = 'Lorem ipsum dolor';"), bad('throw new Error(`Not implemented`);'), bad('// your code here\nx();')],
});
tester.run('silent-catch', rules['silent-catch'], {
  valid: ['try { x(); } catch {} // the file may be gone already', 'try { x(); } catch { /* best effort */ }', 'p.catch(() => {}); // closed tab',
    'try { x(); } catch (e) { log(e); }'],
  invalid: [bad('try { x(); } catch {}'), bad('p.catch(() => {});'), bad('p.catch(function () {});')],
});
tester.run('test-without-assert', rules['test-without-assert'], {
  valid: ["test('a', () => { assert.strictEqual(f(), 1); });", "test('b', async (t) => { await assert.rejects(f()); });",
    "it('c', () => { if (f() !== 1) throw new Error('bad'); });", "test('d', () => { checkAll(); });"],
  invalid: [bad("test('a', () => { f(); });"), bad("it('b', async () => { await run(); console.log('ok'); });")],
});
tester.run('mock-only-test', rules['mock-only-test'], {
  valid: ["test('a', () => { const m = mock.fn(); f(m); assert.strictEqual(m.mock.calls.length, 1); assert.strictEqual(out, 2); });"],
  invalid: [bad("test('a', () => { const m = mock.fn(); f(m); assert.strictEqual(m.mock.calls.length, 1); });")],
});
