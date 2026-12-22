'use strict';
// ESLint rules for code that looks finished but isn't: the marks careless or machine-written changes leave.
// Used by eslint.config.js; tools/qc.js reports them.

const comments = (context) => context.sourceCode.getAllComments();
const ISSUE = /#\d+|issues\/\d+/;
// A comment line that is code: a statement ending in ; { } or ), an assignment, or a call.
const CODE = /^\s*(?:(?:const|let|var|if|for|while|return|await|throw|function|class|import|export)\b.*[;{})]|[\w$.[\]'"]+(?:\(.*\)|\s[-+*/]?= .+);|[})\]];?)\s*$/;
const PLACEHOLDER = /lorem ipsum|your (?:code|logic) here|implement (?:this|me)\b|not (?:yet )?implemented|replace (?:this|me) with/i;
const isTestCall = (n) => n.type === 'CallExpression' && n.callee.type === 'Identifier' && ['test', 'it'].includes(n.callee.name);
const ASSERT = /^(?:assert\w*|expect|ok|equal|deepEqual|strictEqual|throws|rejects|match|fail|check\w*|verify\w*)$/;

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const [k, v] of Object.entries(node)) {
    if (k === 'parent') continue;
    if (Array.isArray(v)) v.forEach((c) => walk(c, visit));
    else if (v && typeof v.type === 'string') walk(v, visit);
  }
}

const rules = {
  'commented-code': {
    meta: { type: 'suggestion', docs: { description: 'Code left in a comment: delete it (git keeps the history).' } },
    create: (context) => ({
      Program() {
        let example = -2; // the line after which a usage example runs on
        for (const c of comments(context)) {
          if (c.type !== 'Line') continue;
          const t = c.value.replace(/^\s*/, '');
          if (/\b(?:usage|example|e\.g\.)\b.*:?\s*$/i.test(t) || example === c.loc.start.line - 1) { example = c.loc.start.line; continue; }
          if (CODE.test(t) && !/^(?:e\.g\.|eg|i\.e\.)/i.test(t) && !/\b(?:shortcut|eslint|global)\b/.test(t)) {
            context.report({ loc: c.loc, message: 'Commented-out code: delete it, git keeps the history.' });
          }
        }
      },
    }),
  },
  'todo-without-issue': {
    meta: { type: 'suggestion', docs: { description: 'A TODO needs an issue number, or it is never done.' } },
    create: (context) => ({
      Program() {
        for (const c of comments(context)) {
          if (/\b(?:TODO|FIXME|XXX|HACK)\b/.test(c.value) && !ISSUE.test(c.value)) {
            context.report({ loc: c.loc, message: 'TODO/FIXME without an issue number (#123): open an issue or do it now.' });
          }
        }
      },
    }),
  },
  placeholder: {
    meta: { type: 'problem', docs: { description: 'Placeholder text left in the code.' } },
    create: (context) => {
      const check = (node, text) => { if (PLACEHOLDER.test(text)) context.report({ node, message: `Placeholder text left in: "${text.trim().slice(0, 60)}".` }); };
      return {
        Literal(node) { if (typeof node.value === 'string') check(node, node.value); },
        TemplateElement(node) { check(node, node.value.raw); },
        Program() { for (const c of comments(context)) if (PLACEHOLDER.test(c.value)) context.report({ loc: c.loc, message: 'Placeholder text left in a comment.' }); },
      };
    },
  },
  'silent-catch': {
    meta: { type: 'suggestion', docs: { description: 'An error swallowed without a word on why that is safe.' } },
    create: (context) => {
      const src = context.sourceCode;
      // A comment inside the block, or on the same line after it, is the reason.
      const explained = (block) => src.getCommentsInside(block).length > 0
        || src.getAllComments().some((c) => c.loc.start.line === block.loc.end.line && c.range[0] >= block.range[1]);
      const empty = (b) => b && b.type === 'BlockStatement' && b.body.length === 0;
      return {
        CatchClause(node) { if (empty(node.body) && !explained(node.body)) context.report({ node, message: 'Empty catch hides the error: handle it or add a one-line reason.' }); },
        'CallExpression[callee.property.name="catch"]'(node) {
          const fn = node.arguments[0];
          if (fn && /FunctionExpression$/.test(fn.type) && empty(fn.body) && !explained(fn.body)) {
            context.report({ node, message: 'Empty .catch() hides the error: handle it or add a one-line reason.' });
          }
        },
      };
    },
  },
  'test-without-assert': {
    meta: { type: 'problem', docs: { description: 'A test that checks nothing passes whatever the code does.' } },
    create: (context) => ({
      CallExpression(node) {
        if (!isTestCall(node)) return;
        const fn = node.arguments.find((a) => /FunctionExpression$/.test(a.type));
        if (!fn) return;
        const calls = [];
        walk(fn.body, (n) => {
          if (n.type !== 'CallExpression') return;
          const c = n.callee;
          calls.push(c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' ? `${c.object.name || ''}.${c.property.name || ''}` : '');
        });
        const asserts = calls.filter((name) => name.split('.').some((p) => ASSERT.test(p)) || /^t\.(?:plan|assert)/.test(name));
        const throwsNode = [];
        walk(fn.body, (n) => { if (n.type === 'ThrowStatement') throwsNode.push(n); });
        if (asserts.length === 0 && throwsNode.length === 0) {
          context.report({ node, message: 'This test checks nothing (no assert): it passes whatever the code does.' });
        }
      },
    }),
  },
  'mock-only-test': {
    meta: { type: 'suggestion', docs: { description: 'A test whose only checks are that mocks were called.' } },
    create: (context) => ({
      CallExpression(node) {
        if (!isTestCall(node)) return;
        const fn = node.arguments.find((a) => /FunctionExpression$/.test(a.type));
        if (!fn) return;
        const checks = [];
        walk(fn.body, (n) => {
          if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.name === 'assert') checks.push(context.sourceCode.getText(n));
        });
        if (checks.length && checks.every((t) => /\.mock\.(?:calls|callCount)/.test(t))) {
          context.report({ node, message: 'This test only checks that mocks were called: also check the result the user sees.' });
        }
      },
    }),
  },
};

module.exports = { meta: { name: 'novadm-slop' }, rules };
