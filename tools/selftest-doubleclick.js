'use strict';
// In-app self-test (1.10.8): the second click of a double-click doesn't answer the question that opens under it.
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, overlayView, addFlow, downloads, settings, setPanel }) => {
  const result = {};
  try {
    settings.set({ skipEditor: false });
    const wc = overlayView.webContents;
    const js = (code) => wc.executeJavaScript(code);
    const at = async (sel) => { for (let i = 0; i < 100; i++) { const p = await js(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null; })()`); if (p) return p; await sleep(20); } throw new Error('not shown: ' + sel); };
    const mouse = (type, p) => wc.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 }); const click = (p) => { mouse('mouseDown', p); mouse('mouseUp', p); };
    const enter = () => { for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Enter' }); };
    const added = () => downloads.list().length;
    const GO = "document.getElementById('na-go')";
    // Three downloads at once; the first is answered, and the next opens in the same place.
    for (const n of ['a', 'b', 'c']) addFlow.request({ kind: 'http', url: `http://127.0.0.1:9/${n}.bin`, size: 5, name: `${n}.bin` });
    const first = await at(GO); await sleep(600); click(first);
    for (let i = 0; i < 100 && (await js("(document.getElementById('na-name') || {}).value")) !== 'b.bin'; i++) await sleep(5);
    const second = await at(GO); click(second); enter(); await sleep(250);
    result.afterDoubleClick = added(); result.stillAsking = await js("(document.getElementById('na-name') || {}).value");
    await sleep(500); click(second); await sleep(300); result.afterRealClick = added();
    await sleep(500); await js("document.getElementById('na-name').focus()"); enter(); await sleep(300); result.afterEnter = added();
    // The same for a permission question a page asks.
    setPanel(true); wc.send('novadm:event', 'permission-ask', { ask: 1, origin: 'https://site.example', permission: 'geolocation' });
    const ALLOW = "[...document.querySelectorAll('.acts button')].find((b) => b.textContent === 'Allow')";
    const allow = await at(ALLOW); click(allow); await sleep(100); result.permissionStillAsked = await js(`!!(${ALLOW})`);
    // Pressed in the first moment and let go after it: still the click that was meant for something else.
    mouse('mouseDown', allow); await sleep(500); mouse('mouseUp', allow); await sleep(200); result.slowClickStopped = await js(`!!(${ALLOW})`);
    click(allow); await sleep(200); result.permissionAnswered = !(await js(`!!(${ALLOW})`));
    result.ok = result.afterDoubleClick === 1 && result.stillAsking === 'b.bin' && result.afterRealClick === 2 && result.afterEnter === 3 && result.permissionStillAsked && result.slowClickStopped && result.permissionAnswered;
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  fs.writeFileSync(path.join(os.tmpdir(), 'novadm-selftest-doubleclick.json'), JSON.stringify(result, null, 2));
  app.exit(0);
};
