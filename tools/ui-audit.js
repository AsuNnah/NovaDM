'use strict';
// Accessibility checks on the screen that is open now, for compare-ui.js (tools/qc.js ui): axe-core's WCAG 2.2 AA rules,
// a walk with the Tab key, and NovaDM's own pages at 200 % zoom.
const fs = require('fs');

const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** src/ui/chrome.html for app://ui/chrome.html?x and novadm://downloads/queues. Null for a web page. */
function sourceOf(url) {
  const m = /^(?:app:\/\/ui\/|novadm:\/\/)([\w-]+)/.exec(url);
  return m ? `src/ui/${m[1]}.html` : null;
}

// In the page: what can take the keyboard, and what shows that it has it.
const HELPERS = `(() => {
  const name = (e) => e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : '') + (e.getAttribute('aria-label') ? '[' + e.getAttribute('aria-label').slice(0, 30) + ']' : '');
  const seen = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getBoundingClientRect().width > 1;
  // The control and three parents: the address bar, for one, lights up its frame.
  const look = (e) => { const out = []; for (let x = e, i = 0; x && i < 4; x = x.parentElement, i++) { const c = getComputedStyle(x); out.push(c.outlineStyle, c.outlineWidth, c.outlineColor, c.boxShadow, c.borderColor, c.backgroundColor); } return out.join(); };
  window.__audit = { name, seen, look,
    all: () => [...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')].filter((e) => !e.disabled && e.tabIndex >= 0 && e.type !== 'hidden' && !e.closest('[inert]') && seen(e)) };
})()`;

async function tabWalk(wc) {
  const run = (code) => wc.executeJavaScript(code, true);
  await run(HELPERS);
  // Tab starts from the top of the page, not from what had the focus. The look of each control without the focus, to compare with its look when Tab reaches it.
  await run(`(() => { const s = document.createElement('span'); s.tabIndex = -1; document.body.prepend(s); s.focus(); s.blur(); s.remove(); })();
    window.__plain = new Map(__audit.all().map((e) => [e, __audit.look(e)])); window.__reached = new Set(); window.__dull = new Set(); 1`);
  wc.focus();
  for (let i = 0; i < 250; i++) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await sleep(15);
    // Back at the first control: every one has had its turn.
    if (await run(`(() => { const e = document.activeElement; if (!e || e === document.body) return false; if (e === [...__reached][0] && __reached.size > 1) return true;
      __reached.add(e); if (__plain.has(e) && __plain.get(e) === __audit.look(e)) __dull.add(e); return false; })()`)) break;
  }
  // One radio of a group takes the Tab key; arrows move inside it.
  // Leaves no focus ring behind for the next picture.
  return run(`(() => { document.activeElement?.blur(); const radio = (e) => e.type === 'radio' && [...__reached].some((r) => r.name === e.name);
    return { missed: [...__plain.keys()].filter((e) => e.isConnected && __audit.seen(e) && !__reached.has(e) && !radio(e)).map(__audit.name), dull: [...__dull].map(__audit.name) }; })()`);
}

/** Problems on one view: [{ file, rule, where, message }]. */
async function audit(wc, { keyboard = false, zoom = false } = {}) {
  const file = sourceOf(wc.getURL());
  if (!file) return [];
  const out = [];
  await wc.executeJavaScript(`${AXE}; 1`, true);
  const found = await wc.executeJavaScript(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'], resultTypes: ['violations'] })
    .then((r) => r.violations.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => ({ where: n.target.join(' '), why: (n.any[0] || n.all[0] || n.none[0] || {}).message || '' })) })))`, true);
  for (const v of found) for (const n of v.nodes) out.push({ file, rule: v.id, where: n.where, message: `${v.help}. ${n.why}`.trim() });
  if (keyboard) {
    const { missed, dull } = await tabWalk(wc);
    for (const where of missed) out.push({ file, rule: 'keyboard-unreachable', where, message: 'The Tab key never reaches this control.' });
    for (const where of dull) out.push({ file, rule: 'focus-not-visible', where, message: 'Nothing shows that this control has the keyboard focus.' });
  }
  if (zoom) {
    const before = wc.getZoomFactor();
    wc.setZoomFactor(2);
    await sleep(300);
    const over = await wc.executeJavaScript('document.documentElement.scrollWidth - document.documentElement.clientWidth', true);
    wc.setZoomFactor(before);
    await sleep(150);
    if (over > 2) out.push({ file, rule: 'zoom-overflow', where: 'page', message: `At 200 % zoom the page is ${over} px wider than its window, so it must be scrolled sideways.` });
  }
  return out;
}

module.exports = { audit, sourceOf };
