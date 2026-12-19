'use strict';
// 1.10.0: one look for every NovaDM screen. The colours, fonts and controls are in theme.css; a page that brings its own fails here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const UI = path.join(__dirname, '../src/ui');
const read = (f) => fs.readFileSync(path.join(UI, f), 'utf8');
const pages = fs.readdirSync(UI).filter((f) => f.endsWith('.html') && f !== 'siteext-host.html');

test('every screen takes its colours and fonts from theme.css', () => {
  for (const f of fs.readdirSync(UI).filter((x) => x.endsWith('.css') && x !== 'theme.css')) {
    const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    const own = css.match(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])|\b(?:rgba?|hsla?)\([^)]*\)/gi) || [];
    assert.deepStrictEqual(own, [], `${f} has its own colour`);
    for (const m of css.matchAll(/font(?:-family)?:\s*([^;}]+)/g)) assert.match(m[1], /^(inherit|[\d.]+)$|var\(--(ui|disp|mono)\)/, `${f} has its own font: ${m[1]}`);
  }
  for (const f of pages) {
    assert.match(read(f), /href="theme\.css"/, f);
    assert.doesNotMatch(read(f), /<style/, `${f}: styles belong in a stylesheet`);
  }
});

test('text is readable (WCAG AA, 4.5:1) in light, dark and private windows', () => {
  const { contrast } = require('../src/main/accent');
  const css = read('theme.css');
  const blocks = [...css.matchAll(/--bg:[^}]*/g)].map((m) => Object.fromEntries([...m[0].matchAll(/--(\w+):\s*(#[0-9a-f]{6})/gi)].map((x) => [x[1], x[2]])));
  assert.equal(blocks.length, 2, 'light and dark');
  for (const c of blocks) {
    for (const on of ['bg', 'surface', 'raised']) for (const t of ['ink', 'muted', 'accent', 'wait', 'stop']) assert.ok(contrast(c[t], c[on]) >= 4.5, `${t} on ${on}: ${contrast(c[t], c[on]).toFixed(2)}`);
    assert.ok(contrast(c.on, c.accent) >= 4.5 && contrast(c.bg, c.ink) >= 4.5);
  }
});

test('no control of 1.9 was lost in the new screens', () => {
  const KEEP = {
    'panel.js dl-actions.js downloads.js format.js downloads.html ui.js': 'New tab|New window|New private window|Downloads|History|Bookmarks|Find in page|Reader view|Videos on this page|Grab page content|Get extensions (Chrome Web Store)|Settings|Report a problem…|About NovaDM|Install…|Don’t remind me|Resume all|Pause all|When all finish|All types|Find a file|Running|Finished|Show in folder|Properties|Copy download link|Copy page link|Open download page|Refresh link|Move to queue|Download again|Cancel and delete|Stop seeding|Extract here|Save sound only (.m4a)|Convert sound to MP3|Repair video|Remove from list|Delete file|Clear selection|Mirrors|Saved to|Can resume|Average speed|Date added|Active time|Last written|Speed limit|File name|Save to|More options|Checksum|Don’t ask again|Add paused|Download all|Clear|Find with yt-dlp|Record|Hide under|Select all|Load more|All tabs|Own folder|Guard on this site|Guard Extended|Block pop-ups|Forget this site when NovaDM closes|Add a country…|Check what sites see|Guard settings|Show all|Paste a link to download|Search history|Recently closed|Full page|Clear browsing data…|Open folder|Open torrent|Import|Export',
    'queues.js': 'Files at once|Start at|until|Start now|Stop now|Delete queue|New queue|Save|Cancel',
    'settings.html': 'Theme|Accent colour|Size of NovaDM’s screens|Page size|Show the bookmarks bar|Find a setting|Secure DNS|Strict only|Custom DNS-over-HTTPS address|Block ads and trackers|My filters|Pop-ups and new windows|Block third-party cookies|Fingerprinting protection|Security level|Use HTTPS when the site supports it|Skip tracking redirects|Remove tracking codes from addresses|Open the original page instead of AMP|Warn about leaked passwords|Warn about deceptive sites|When NovaDM closes, clear|Forget these sites when NovaDM closes|Clear browsing data|Save to|Ask before each download|Resume unfinished downloads when NovaDM starts|Notifications|Sort into folders by type|Connections per download|Connection method|Downloads at the same time|Speed limit|aria2|FFmpeg|yt-dlp|Use my own…|Remove|Use yt-dlp by itself on YouTube|Check for updates|All releases|Restart to update|Tell me when a new version is out',
    'bookmarks.html bookmarks.js': 'Search bookmarks|New folder|Import…|Export for other browsers…|Show the bookmarks bar|Select all|Select none|Invert selection|Move|Open in tabs|Open private|Delete|Edit|Other bookmarks',
    'history.html history.js': 'Search history|Clear browsing data…|Show more|Remove from history',
    'error.js': 'Try again|Secure DNS settings|offline|can’t be found|took too long|Back to safety|Advanced|Proceed|Go back|Continue anyway|Browse from your connection',
    'newtab.html': 'Search the web|ads blocked|pop-ups stopped|downloads',
  };
  for (const [files, labels] of Object.entries(KEEP)) {
    const text = files.split(' ').map(read).join('\n');
    assert.deepStrictEqual(labels.split('|').filter((l) => !text.includes(l)), [], files);
  }
});

test('queue times: what can be typed, and which days a schedule runs', () => {
  const { timeOf, runsOn } = require('../src/ui/queues');
  assert.deepStrictEqual(['1', '7.5', '23:59', '24:00', '1:75', 'soon', ''].map(timeOf), ['01:00', '07:05', '23:59', '', '', '', '']);
  const night = { enabled: true, start: '22:00', stop: '06:30', days: [1] }; // Monday night goes on into Tuesday
  assert.deepStrictEqual([1, 2, 3].map((d) => runsOn(night, d)), [[[1320, 1440]], [[0, 390]], []]);
  assert.deepStrictEqual(runsOn({ ...night, stop: '22:00' }, 1), [[1320, 1440]]); // the same time twice: until midnight, as the scheduler does
});

test('"Folder…" after a full disk keeps the checksum, limit and queue; "Download again" starts plain', () => {
  const { DownloadManager } = require('../src/main/download/manager');
  const r = { kind: 'http', name: 'a.zip', sources: ['https://x.test/a.zip'], expectedHash: 'ab', speedLimitKBps: 500, queue: 'night' };
  const run = (dir) => DownloadManager.prototype.redownload.call({ records: new Map([['1', r]]), add: (s) => s }, '1', dir);
  const { expectedHash, speedLimitKBps, queue, dir } = run('/other');
  assert.deepStrictEqual([expectedHash, speedLimitKBps, queue, dir], ['ab', 500, 'night', '/other']);
  assert.equal(run().queue, undefined);
});

test('the New download dialog says "starts now" for a queue whose time is now', () => {
  const { AddFlow } = require('../src/main/add-flow');
  const two = (n) => String(n).padStart(2, '0'); const now = new Date(); const h = now.getHours();
  const at = (from, to) => ({ enabled: true, start: `${two((h + from + 24) % 24)}:00`, stop: `${two((h + to + 24) % 24)}:00` });
  const next = (schedule) => AddFlow.prototype.queueChoices.call({ downloads: { queues: () => [{ id: 'q', name: 'Q', schedule }] } })[0].next;
  assert.equal(next(at(-1, 2)), 0);
  assert.ok(next(at(2, 4)) > Date.now());
});
