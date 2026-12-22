'use strict';
// The ad blocker with today's real filter lists. Lists reach users without a NovaDM release, so a broken one breaks
// NovaDM the same day. Report only.
//   node tools/qc-blocker.js [--history file.json] [--out findings.json]
//   lists      every list answers with rules, and hasn't shrunk to less than half since the last run
//   decisions  known ads and trackers are blocked; sign-in, payment, video, download and page files are let through
//   badlists   a list server that sends a web page, half a list or nothing doesn't replace good lists (no network)
//   speed      time per request, start-up and memory with everything loaded
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ElectronBlocker, fromElectronDetails, adsAndTrackingLists, fetchWithRetry } = require('@ghostery/adblocker-electron');
const { AdBlocker } = require('../src/main/adblock');
const { arg, git, annotation } = require('./qc');

const SRC = 'src/main/adblock.js';
const EXTRA = [...fs.readFileSync(path.join(__dirname, '..', SRC), 'utf8').matchAll(/const (?:EXTRA|PHISHING)_LISTS = \[([^\]]+)\]/g)].flatMap((m) => m[1].match(/https:[^']+/g));

// [address, kind of request, the page it is on]. Well-known public services only.
const BLOCK = [
  ['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'script'], ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script'], ['https://www.google-analytics.com/analytics.js', 'script'],
  ['https://www.googletagmanager.com/gtag/js?id=G-1', 'script'], ['https://connect.facebook.net/en_US/fbevents.js', 'script'], ['https://cdn.taboola.com/libtrc/x/loader.js', 'script'], ['https://widgets.outbrain.com/outbrain.js', 'script'],
  ['https://static.criteo.net/js/ld/publishertag.js', 'script'], ['https://c.amazon-adsystem.com/aax2/apstag.js', 'script'], ['https://static.hotjar.com/c/hotjar-1.js', 'script'], ['https://sb.scorecardresearch.com/beacon.js', 'script'],
  ['https://ib.adnxs.com/ut/v3/prebid', 'xhr'], ['https://ad.doubleclick.net/ddm/adj/x', 'image'], ['https://pixel.quantserve.com/pixel/p.gif', 'image'], ['https://bat.bing.com/bat.js', 'script'], ['https://www.clarity.ms/tag/x', 'script'],
  ['https://cdn.adsafeprotected.com/iasPET.1.js', 'script'], ['https://ads.pubmatic.com/AdServer/js/pwt/1/1/pwt.js', 'script'], ['https://fastlane.rubiconproject.com/a/api/fastlane.json', 'xhr'], ['https://cdn.popads.net/pop.js', 'script'],
];
const ALLOW = [
  ['https://accounts.google.com/gsi/client', 'script'], ['https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'subFrame'], ['https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js', 'script'],
  ['https://js.stripe.com/v3/', 'script'], ['https://www.paypal.com/sdk/js?client-id=x', 'script'], ['https://www.google.com/recaptcha/api.js', 'script'], ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'script'], ['https://js.hcaptcha.com/1/api.js', 'script'],
  ['https://cdn.jsdelivr.net/npm/vue@3/dist/vue.global.js', 'script'], ['https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'script'], ['https://fonts.googleapis.com/css2?family=Inter', 'stylesheet'], ['https://fonts.gstatic.com/s/inter/v1/a.woff2', 'font'],
  ['https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg', 'image'], ['https://github.githubassets.com/assets/app.js', 'script'], ['https://player.vimeo.com/video/1', 'subFrame'], ['https://www.youtube.com/embed/x', 'subFrame'],
  ['https://i.ytimg.com/vi/x/hqdefault.jpg', 'image'], ['https://cdn.shop.example/product/download.jpg', 'image'], ['https://media.shop.example/video/master.m3u8', 'xhr'], ['https://media.shop.example/video/seg-001.ts', 'xhr'],
  ['https://files.shop.example/releases/setup-1.0.exe', 'xhr'], ['https://shop.example/api/cart', 'xhr'], ['https://shop.example/assets/header.css', 'stylesheet'], ['https://api.openstreetmap.org/api/0.6/map', 'xhr'],
];
const blocks = (engine, [url, resourceType]) => { const r = engine.match(fromElectronDetails({ id: 1, url, resourceType, referrer: 'https://shop.example/' })); return Boolean(r.match || r.redirect); };

/** What is wrong with the text of a list, or ''. */
function listProblem(text) {
  if (/^\s*<(!doctype|html)/i.test(text)) return 'a web page came instead of the list';
  const rules = text.split('\n').filter((l) => l.trim() && !/^\s*(!|\[)/.test(l)).length;
  return rules < 5 ? `only ${rules} rules` : '';
}

/** NovaDM's own refresh with lists that go bad: which of them made it lose the good ones. */
async function badLists() {
  const net = require('../src/main/net');
  const real = net.fetchBuffer; const realError = console.error;
  const out = [];
  const goodRules = Array.from({ length: 500 }, (_, i) => `||ads${i}.example^`);
  const answers = { 'a web page': '<!DOCTYPE html><title>502</title>Bad gateway', 'half a list': `! Title: list\n${goodRules.slice(250).join('\n')}\n`, 'an empty answer': '' };
  for (const [name, body] of Object.entries(answers)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-lists-'));
    net.fetchBuffer = async (url) => ({ status: 200, body: Buffer.from(/resources\.json/.test(url) ? '{"redirects":[],"scriptlets":[]}' : body) });
    const b = Object.create(AdBlocker.prototype);
    const good = ElectronBlocker.parse(goodRules.join('\n'));
    Object.assign(b, { settings: { get: () => undefined, data: {}, store: { save() {} } }, cachePath: path.join(dir, 'e.bin'), myApplied: [], engine: good, ready: true, emit() {} });
    console.error = () => {}; // NovaDM may log the refusal
    try { await b.refresh(); } finally { console.error = realError; net.fetchBuffer = real; fs.rmSync(dir, { recursive: true, force: true }); }
    if (!blocks(b.engine, ['https://ads7.example/x.js', 'script'])) out.push(name);
  }
  return out;
}

async function main() {
  const findings = []; const say = [];
  const add = (check, rule, message, severity = 'medium') => { findings.push({ check, rule, file: SRC, line: 1, message, severity }); };

  const bad = await badLists();
  for (const name of bad) add('blocker-badlists', name, `When the list servers answer with ${name}, a refresh throws the good lists away: ads they blocked get through until the next one.`);
  say.push(`| Bad list answers | ${bad.length ? `lost the good lists: ${bad.join(', ')}` : 'the good lists stay'} |`);

  // Today's lists, each once.
  let before = {};
  try { before = JSON.parse(fs.readFileSync(arg('--history'), 'utf8')); } catch {} // the first run has none
  const texts = new Map(); const sizes = {};
  await Promise.all([...new Set([...adsAndTrackingLists, ...EXTRA])].map(async (u) => {
    const text = await fetchWithRetry(fetch, u).then((r) => (r.ok === false ? Promise.reject(new Error(`HTTP ${r.status}`)) : r.text())).catch((e) => e);
    const why = text instanceof Error ? `does not answer (${text.message})` : listProblem(text);
    const name = u.replace(/^https:\/\/([^/]+).*\/([^/]*)$/, '$1 $2').trim();
    if (!why) { texts.set(u, text); sizes[u] = text.split('\n').length; }
    if (why) add('blocker-lists', name, `The filter list ${u}: ${why}.`);
    else if (before[u] && sizes[u] < before[u] / 2) add('blocker-lists', name, `The filter list ${u} shrank from ${before[u]} to ${sizes[u]} lines since the last run.`);
  }));
  if (arg('--history')) fs.writeFileSync(arg('--history'), JSON.stringify({ ...before, ...Object.fromEntries(Object.entries(sizes).filter(([u, n]) => !(n < before[u] / 2))) })); // a shrunken list is measured against its old size until it is back
  say.push(`| Filter lists | ${texts.size} of ${new Set([...adsAndTrackingLists, ...EXTRA]).size} fine, ${Object.values(sizes).reduce((a, b) => a + b, 0)} lines |`);

  // The engine as NovaDM builds it, from the same texts.
  const checks = ['blocker-badlists', 'blocker-lists'];
  const adLists = [...adsAndTrackingLists, ...EXTRA.filter((u) => /oisd/.test(u))].filter((u) => texts.has(u));
  if (adLists.length > 10) {
    checks.push('blocker-decisions', 'blocker-speed');
    const heap = process.memoryUsage().rss; const t0 = performance.now();
    const engine = ElectronBlocker.parse(adLists.map((u) => texts.get(u)).join('\n'));
    const data = engine.serialize(); const t1 = performance.now();
    const loaded = ElectronBlocker.deserialize(data); const t2 = performance.now();
    const missed = BLOCK.filter((r) => !blocks(loaded, r)).map((r) => r[0]);
    const broken = ALLOW.filter((r) => blocks(loaded, r)).map((r) => r[0]);
    for (const u of broken) add('blocker-decisions', 'blocks too much', `Blocked, but pages need it: ${u}`);
    if (missed.length > 2) add('blocker-decisions', 'blocks too little', `${missed.length} of ${BLOCK.length} well-known ads and trackers get through: ${missed.join(', ')}`);
    const all = [...BLOCK, ...ALLOW]; const n = 200; const t3 = performance.now();
    for (let i = 0; i < n; i++) for (const r of all) blocks(loaded, r);
    const each = (performance.now() - t3) / (n * all.length);
    if (each > 0.5) add('blocker-speed', 'slow', `One request takes ${each.toFixed(2)} ms to judge; a page with 300 requests waits ${Math.round(each * 300)} ms.`);
    if (t2 - t1 > 1500) add('blocker-speed', 'slow start', `Loading the saved lists takes ${Math.round(t2 - t1)} ms at start-up.`);
    say.push(`| Ads and trackers blocked | ${BLOCK.length - missed.length} of ${BLOCK.length}${missed.length ? ` (not: ${missed.join(', ')})` : ''} |`, `| Needed requests let through | ${ALLOW.length - broken.length} of ${ALLOW.length} |`,
      `| Time per request | ${(each * 1000).toFixed(0)} µs |`, `| Building / loading the engine | ${Math.round(t1 - t0)} ms / ${Math.round(t2 - t1)} ms, ${(data.length / 1048576).toFixed(1)} MB on disk, about ${Math.round((process.memoryUsage().rss - heap) / 1048576)} MB more memory while building |`);
  } else say.push('| Decisions and speed | not checked: too few lists answered |');

  for (const f of findings) console.log(annotation(f));
  const text = `### Ad blocker with today's lists\n\n| | |\n|---|---|\n${say.join('\n')}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`); else console.log(text);
  if (arg('--out')) fs.writeFileSync(arg('--out'), JSON.stringify({ commit: git('rev-parse', 'HEAD').trim(), group: 'blocker', checks, findings }));
}

if (require.main === module) main().then(() => process.exit(0), (e) => { console.error(e.stack || e); process.exit(1); });

module.exports = { listProblem, badLists };
