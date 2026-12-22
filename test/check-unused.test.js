'use strict';
// tools/check-unused.js finds each kind of unused code it is meant to find, and nothing that is used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { find } = require('../tools/check-unused');

test('check-unused: planted unused code is found, used code is not', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-unused-'));
  const files = {
    'src/main/ipc.js': "const handlers = {\n    'tabs.used': () => 1,\n    'tabs.unused': () => 2,\n};\nsendUI('heard', {});\nsendUI('unheard', {});\n",
    'src/main/settings.js': "function defaults() {\n  return {\n    readMe: 1,\n    neverRead: 2,\n  };\n}\nsettings.get('readMe');\n",
    'src/ui/page.js': "api.call('tabs.used');\napi.call('tabs.gone');\napi.on('heard', () => {});\napi.on('ghost', () => {});\n"
      + "function usedFn() {}\nfunction deadFn() {}\nusedFn();\nel.className = 'used-class';\n",
    'src/ui/page.css': '.used-class { color: red; }\n.dead-class, #dead-id { color: blue; }\n@media (max-width: 1px) { .used-class { color: red; } }\n',
    'src/ui/page.html': '<link href="page.css"><img src="img/used.svg">\n',
    'src/ui/img/used.svg': '<svg/>', 'src/ui/img/dead.svg': '<svg/>',
  };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  const got = find(root).map((x) => `${x.rule}:${x.name}`).sort();
  fs.rmSync(root, { recursive: true, force: true });
  assert.deepStrictEqual(got, ['css-class:dead-class', 'css-id:dead-id', 'event-unheard:unheard', 'event-unsent:ghost', 'file:dead.svg',
    'ipc-method:tabs.unused', 'ipc-missing:tabs.gone', 'setting:neverRead', 'ui-function:deadFn']);
});
