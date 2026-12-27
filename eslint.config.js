'use strict';
// Code checks for GitHub (pull-request.yml, findings.yml). Strict on purpose: unused and unreachable code, silent mistakes.
const fs = require('fs');
const path = require('path');
const js = require('@eslint/js');
const globals = require('globals');
const slop = require('./tools/eslint-slop');

// The UI pages load ui.js, format.js, dl-actions.js and tabslide.js as classic scripts: their top-level names are globals there.
const shared = {};
for (const f of ['ui.js', 'format.js', 'dl-actions.js', 'tabslide.js']) {
  const src = fs.readFileSync(path.join(__dirname, 'src/ui', f), 'utf8');
  for (const m of src.matchAll(/^(?:async\s+)?(?:function\*?|const|let|var|class)\s+([\w$]+)/gm)) shared[m[1]] = 'writable';
}

const rules = {
  'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none', ignoreRestSiblings: true, argsIgnorePattern: '^_' }],
  'no-empty': ['error', { allowEmptyCatch: true }],
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'no-shadow': 'error',
  'no-dupe-else-if': 'error',
  'no-duplicate-imports': 'error',
  'no-self-compare': 'error',
  'no-unreachable-loop': 'error',
  'no-useless-return': 'error',
  'no-useless-constructor': 'error',
  'no-useless-rename': 'error',
  'no-useless-concat': 'error',
  'no-lonely-if': 'error',
  'no-else-return': 'error',
  'no-console': ['error', { allow: ['warn', 'error'] }],
  'no-debugger': 'error',
  'no-alert': 'error',
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  complexity: ['error', 60],
  'max-depth': ['error', 6],
};

module.exports = [
  { ignores: ['node_modules/**', '.groundwork/**', '.claude/**', 'dist/**', 'build/**', 'docs/**', 'groundwork/**', 'graphify-out/**', 'outputs/**',
    'inputs/**', 'screenshots/**', 'site-extensions/**', 'src/ui/preload-toolbar.gen.js', 'src/ui/fonts/**'] },
  js.configs.recommended,
  { files: ['**/*.js'], languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } }, rules },
  // Unfinished or careless code. silent-catch looks only at changed lines (QC_CHANGED=1): old ones have a reason in review.
  { files: ['**/*.js'], plugins: { slop },
    rules: { 'slop/commented-code': 'error', 'slop/todo-without-issue': 'error',
      ...(process.env.QC_CHANGED ? { 'slop/silent-catch': 'error' } : {}) } },
  { files: ['src/**/*.js', 'browser-extension/**/*.js'], rules: { 'slop/placeholder': 'error' } }, // tests and benches may use filler text
  { files: ['test/**/*.js'], rules: { 'slop/test-without-assert': 'error', 'slop/mock-only-test': 'error' } },
  // Code that runs in pages: the preloads and the scripts NovaDM injects.
  { files: ['src/main/*-preload.js', 'src/main/preload*.js', 'src/ui/preload-*.js', 'browser-extension/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.webextensions, ...globals.serviceworker } } },
  { files: ['src/ui/**/*.js'], ignores: ['src/ui/preload-*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, ...shared } },
    // Top-level names are shared between pages; tools/check-unused.js finds the ones no page uses.
    rules: { 'no-unused-vars': ['error', { vars: 'local', args: 'after-used', caughtErrors: 'none', argsIgnorePattern: '^_' }],
      'no-redeclare': ['error', { builtinGlobals: false }] } },
  // Exceptions, one per line with its reason (listed by tools/qc.js so they stay visible):
  // detect-preload.js and siteext-host.js run page scripts the user or a trusted list chose, on purpose (alert #228).
  { files: ['src/main/detect-preload.js', 'src/ui/siteext-host.js'], rules: { 'no-new-func': 'off' } },
  // Command-line tools and tests may print.
  { files: ['tools/**/*.js', 'test/**/*.js', 'eslint.config.js'], rules: { 'no-console': 'off' } },
];
