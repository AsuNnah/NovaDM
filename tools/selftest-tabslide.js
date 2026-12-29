'use strict';
// In-app self-test (1.11.1): a dragged tab follows the pointer and the others slide aside; let go, it stands where the gap
// was; a cancelled drag puts all back; a tab from another window gets a gap; a tab closed mid-drag breaks nothing. The
// drag events are sent to the strip's own handlers (a real mouse drag can't be driven from a script).
const os = require('os');
const path = require('path');
const { finish } = require('./in-app');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-tabslide.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, browser, chromeView, getWindow }) => {
  const result = { checks: {} };
  const c = result.checks;
  try {
    const win = getWindow();
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(1200, 700); await sleep(600);
    const errors = [];
    chromeView.webContents.on('console-message', (e) => { if (/Uncaught/.test(e.message)) errors.push(e.message.slice(0, 160)); });
    const ui = (code) => chromeView.webContents.executeJavaScript(code);
    const A = browser.order[0];
    const [B, C, D] = [1, 2, 3].map(() => browser.createTab({ url: 'novadm://newtab', win: 'normal', background: true }));
    await sleep(900);
    await ui(`(() => {
      window.T = (id) => document.querySelector('.tab[data-id="' + id + '"]');
      window.X = (id) => Math.round(T(id).getBoundingClientRect().left);
      window.dt = new DataTransfer();
      window.fire = (el, type, x, more) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: 24, ...more }));
      return true;
    })()`);
    const xs = () => ui(`[${[A, B, C, D]}].map((id) => T(id) ? X(id) : null)`);
    const w = await ui(`T(${A}).offsetWidth`);
    const x0 = await xs();

    // A dragged 1.7 tabs to the right: it is under the pointer, B and C stand one place to the left, D has not moved.
    await ui(`fire(T(${A}), 'dragstart', X(${A}) + 20); fire(T(${C}), 'dragover', ${x0[0]} + 20 + ${Math.round(w * 1.7)}); true`);
    await sleep(300);
    const x1 = await xs(); result.start = x0; result.during = x1;
    const near = (a, b) => Math.abs(a - b) <= 2;
    c.tabFollowsThePointer = near(x1[0], x0[0] + w * 1.7);
    c.othersSlideAside = near(x1[1], x0[0]) && near(x1[2], x0[1]) && near(x1[3], x0[3]);
    c.noLineHints = await ui("!document.querySelector('#tabs .drop-before, #tabs .drop-after')");

    await ui(`fire(T(${C}), 'drop', ${x0[0]} + 20 + ${Math.round(w * 1.7)}); fire(T(${A}), 'dragend', 0); true`);
    await sleep(600);
    const x2 = await xs(); result.after = x2;
    c.landsInTheGap = browser.order.join() === [B, C, A, D].join() && near(x2[0], x0[2]) && near(x2[1], x0[0]);
    const clean = () => ui("![...document.querySelectorAll('#tabs > *')].some((e) => e.style.transform || e.classList.contains('dragging')) && !document.querySelector('#tabs.sliding')");
    c.nothingLeftBehind = await clean();

    // Cancelled (Escape): all back, order the same.
    await ui(`fire(T(${D}), 'dragstart', X(${D}) + 20); fire(T(${B}), 'dragover', 30); true`); await sleep(250);
    const moved = await ui(`X(${D})`);
    await ui(`dt.dropEffect = 'none'; fire(T(${D}), 'dragend', 300); true`); await sleep(400);
    c.cancelPutsItBack = moved < x0[1] && browser.order.join() === [B, C, A, D].join() && near(await ui(`X(${D})`), x0[3]) && await clean();

    // From another window: a gap opens under the pointer, and closes when the drag leaves.
    await ui(`dt = new DataTransfer(); dt.setData('application/x-novadm-tab', '999999'); fire(document.getElementById('tabs'), 'dragover', ${x0[1]} + 90); true`);
    await sleep(300);
    c.gapForAnotherWindowsTab = await ui(`X(${A}) - X(${C}) > ${w} || X(${C}) - X(${B}) > ${w}`);
    await ui(`fire(document.getElementById('tabs'), 'dragleave', 0); true`); await sleep(300);
    c.gapCloses = near(await ui(`X(${C})`), x0[1]) && await clean();

    // Dropped on a folded group: the group opens, so the tab in use stays in sight.
    const g = browser.addToGroup(B); browser.updateGroup(g, { title: 'Work', collapsed: true }); browser.selectTab(D); await sleep(400);
    await ui(`(() => { dt = new DataTransfer(); const r = document.querySelector('.tgroup').getBoundingClientRect(); const x = r.left + r.width * 0.6; fire(T(${D}), 'dragstart', X(${D}) + 20); fire(T(${A}), 'dragover', x + 20); fire(T(${A}), 'drop', x + 20); fire(T(${D}), 'dragend', 0); })()`);
    await sleep(500);
    c.foldedGroupOpens = browser.tabs.get(D).groupId === g && await ui(`T(${D}).offsetWidth > 0`);
    browser.removeFromGroup(B); browser.removeFromGroup(D); browser.selectTab(C); await sleep(300);

    // The bookmarks bar still marks where a bookmark lands.
    c.bookmarkMarks = await ui("(() => { const b = document.getElementById('bm-other'); b.classList.add('drop-into'); const s = getComputedStyle(b).outlineStyle; b.classList.remove('drop-into'); return s === 'solid'; })()");

    // The dragged tab closes meanwhile.
    await ui(`dt = new DataTransfer(); fire(T(${C}), 'dragstart', X(${C}) + 20); fire(T(${B}), 'dragover', 40); true`);
    browser.closeTab(C); await sleep(500);
    await ui(`fire(T(${B}), 'dragover', 60); true`); await sleep(100);
    c.closedWhileDragged = await clean();
    c.noErrors = errors.length === 0; result.errors = errors;
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  finish(app, OUT, result, { checks: c });
};
