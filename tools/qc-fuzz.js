'use strict';
// Random and broken input for everything in NovaDM that reads what a website, server or file says. Whatever comes in, a
// parser may give a result or say clearly what is wrong; it may not crash on a missing value, hang, or let a file name
// out of its folder. With --strict (pull requests) a finding fails the run.
//   node tools/qc-fuzz.js [--strict] [--seconds 20 (each)] [--seed 1234] [--only hls,names] [--base <ref>] [--out findings.json]
// A finding names its seed and input: add the input to test/ as a normal test when it is fixed.
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');

const root = path.join(__dirname, '..');
const src = (f) => require(path.join(root, 'src/main', f));
const SLOW_MS = 1000; // one input: a page or a server could make NovaDM stand still with it
const HANG_MS = 15000;

const PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=0x0123\n#EXT-X-MAP:URI="i.mp4",BYTERANGE="100@0"\n#EXTINF:6.0,a\n#EXT-X-BYTERANGE:500@100\na.ts\n#EXTINF:4,\nb.ts\n#EXT-X-ENDLIST\n';
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="a"\nv.m3u8\n';
const MPD = '<MPD type="static" mediaPresentationDuration="PT1M"><Period><AdaptationSet mimeType="video/mp4"><SegmentTemplate media="s-$Number%05d$.m4s" initialization="i.mp4" timescale="1000" duration="4000" startNumber="1"><SegmentTimeline><S t="0" d="4000" r="3"/></SegmentTimeline></SegmentTemplate><Representation id="1" bandwidth="100" width="1280" height="720"/></AdaptationSet></Period></MPD>';
const HOSTILE = ['../', '..\\', '/etc/passwd', 'C:\\Windows\\', 'CON', 'aux.txt', 'nul', '\u202e', '\u200b', '\0', '%00', '%2e%2e%2f', "'; rm -rf /", '$(id)', '`id`', '<img src=x onerror=alert(1)>', 'javascript:alert(1)',
  '--exec', '"', "'", ';', '😀', 'e\u0301', '-1', '1e999', 'NaN', '99999999999999999999', '__proto__', 'constructor', '\r\n', ' ', '.', 'x'];

/** fast-check generators: broken copies of real input, soups of its words, and one piece repeated very often. */
function generators(fc) {
  const cut = fc.record({ at: fc.nat(5000), del: fc.nat(40), put: fc.oneof(fc.constantFrom(...HOSTILE), fc.string({ maxLength: 12 })) });
  const edit = (t, edits) => edits.reduce((s, e) => { const i = e.at % (s.length + 1); return s.slice(0, i) + e.put + s.slice(i + e.del); }, t);
  const text = (seeds, words = []) => fc.oneof(
    fc.tuple(fc.constantFrom(...seeds), fc.array(cut, { minLength: 1, maxLength: 6 })).map(([s, e]) => edit(s, e)),
    fc.array(fc.oneof(fc.constantFrom(...words, ...HOSTILE), fc.string({ maxLength: 20 })), { maxLength: 40 }).map((a) => a.join('')),
    fc.tuple(fc.constantFrom(...words, ...HOSTILE, ...seeds), fc.integer({ min: 100, max: 20000 })).map(([w, n]) => w.repeat(Math.min(n, Math.ceil(200000 / Math.max(1, w.length))))),
  );
  const bytes = (seeds) => fc.oneof(fc.uint8Array({ maxLength: 4000 }).map((a) => Buffer.from(a)),
    fc.tuple(fc.constantFrom(...seeds), fc.array(fc.tuple(fc.nat(100000), fc.integer({ min: 0, max: 255 })), { minLength: 1, maxLength: 12 }), fc.nat(100)).map(([s, e, drop]) => {
      const b = Buffer.from(s); for (const [i, v] of e) if (b.length) b[i % b.length] = v;
      return b.subarray(0, Math.max(0, b.length - (drop > 60 ? drop : 0)));
    }));
  return { text, bytes };
}

// eslint-disable-next-line no-control-regex -- looks for exactly these characters
const safeName = (n) => typeof n === 'string' && n.length > 0 && n.length <= 200 && !/[\u0000-\u001f<>:"/\\|?*\u007f\u202a-\u202e]/.test(n) && !/[. ]$/.test(n) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n);
const box = (type, body) => { const b = Buffer.alloc(8 + body.length); b.writeUInt32BE(b.length, 0); b.write(type, 4, 'latin1'); body.copy(b, 8); return b; };

/** name -> [source file, input generator, what to do with one input (throws when the result is wrong)]. */
const TARGETS = {
  hls: ['media/hls.js', (g) => g.text([PLAYLIST, MASTER], ['#EXTM3U\n', '#EXTINF:', '#EXT-X-KEY:', '#EXT-X-STREAM-INF:', 'URI="', 'BANDWIDTH=', '\n', ',', 'BYTERANGE=']), (m) => (x) => m.parse(x, 'https://a.example/v/index.m3u8')],
  dash: ['media/dash.js', (g) => g.text([MPD], ['<MPD>', '</MPD>', '<Period>', '<S t="0" d="1" r="9999999999"/>', '<SegmentTemplate ', 'media="$Number$"', 'duration="', 'PT', '$Time$', '>']), (m) => (x) => {
    const r = m.parse(x, 'https://a.example/v/m.mpd');
    for (const rep of r.periods.flatMap((p) => p.sets).flatMap((s) => s.representations).slice(0, 3)) m.segmentsFor(rep);
  }],
  names: ['util.js', (g) => g.text(['report.pdf', 'attachment; filename="a.txt"', "attachment; filename*=UTF-8''na%C3%AFve.txt", "attachment; filename*=iso-8859-1''caf%E9.txt"], ['filename=', "filename*=UTF-8''", '%', '.exe', 'attachment;']), (m) => (x) => {
    for (const n of [x, m.filenameFromDisposition(x), m.filenameFromUrl(x), m.filenameFromUrl(`https://a.example/${x}`)]) {
      const out = m.sanitizeFilename(n);
      if (!safeName(out)) throw new WrongResult(`unsafe file name ${JSON.stringify(out)}`);
    }
  }],
  address: ['address.js', (g) => g.text(['example.com/a?b=c', 'https://example.com', 'localhost:80', 'novadm://settings'], ['http://', 'view-source:', 'data:text/html,', 'about:', 'chrome-extension://', '.com', '@']), (m) => (x) => {
    const u = m.normalizeUrl(x, { searchUrl: (q) => `https://search.example/?q=${encodeURIComponent(q.isWellFormed() ? q : '')}` });
    if (!/^(https?|novadm|about|file|view-source|chrome-extension):/i.test(u)) throw new WrongResult(`the address bar would open ${JSON.stringify(u.slice(0, 80))}`);
  }],
  torrent: ['torrent/bencode.js', (g) => g.bytes([Buffer.from('d8:announce20:http://t.example/ann4:infod5:filesld6:lengthi5e4:pathl1:a1:beee4:name3:dir12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaaee'), Buffer.from('l'.repeat(5000)), Buffer.from('d1:a'.repeat(3000))]), (m) => (x) => { m.torrentInfo(x); }],
  magnet: ['torrent/bencode.js', (g) => g.text(['magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=a&tr=http%3A%2F%2Ft'], ['&dn=', '&tr=', 'xt=', '%', '=']), (m) => (x) => m.parseMagnet(x)],
  mp4: ['media/mp4.js', (g) => g.bytes([Buffer.concat([box('ftyp', Buffer.from('isom0000isom')), box('moov', Buffer.concat([box('mvhd', Buffer.alloc(100)), box('trak', box('mdia', box('mdhd', Buffer.alloc(24))))])), box('sidx', Buffer.alloc(40, 1)), box('moof', Buffer.alloc(30))])]), (m) => (x) => {
    const b = m.readBoxes(x); m.parseInit(x); const s = b.find((y) => y.type === 'sidx'); if (s) m.parseSidx(x, s);
  }],
  ts: ['media/transmux.js', (g) => g.bytes([Buffer.concat(Array.from({ length: 8 }, (_, i) => { const p = Buffer.alloc(188, 255); p[0] = 0x47; p[1] = 0x40; p[2] = i; p[3] = 0x10 + i; return p; }))]), (m) => (x) => { const t = new m.TsToMp4(() => {}); t.push(x); t.flushSegment(); t.end(); m.firstPts(x); }],
  picture: ['media/hls.js', (g) => g.bytes([Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(60), Buffer.from('IEND'), Buffer.alloc(200, 0x47)])]), (m) => (x) => { m.isPicture(x); m.stripImageDisguise(x); m.sniffContainer(x); }],
  scripts: ['media/page-streams.js', (g) => g.text(["eval(function(p,a,c,k,e,d){return p}('0 1=\"2://3/4.5\"',10,6,'var|x|https|a|b|m3u8'.split('|')))", '"https://a.example/1.m3u8","https://b.example/1.m3u8"'], ["}('", "'.split('|')", '\\', '|', "',62,9,'", '.m3u8"', '"/']), (m) => (x) => {
    for (const u of m.streamsIn(x, 'https://a.example/')) if (!/^https?:/.test(u)) throw new WrongResult(`a stream address of another kind: ${u.slice(0, 80)}`);
  }],
  classify: ['media/classify.js', (g) => g.text(['https://a.example/v/seg-1.ts?x=1', 'https://a.example/master.m3u8'], ['.mp4', '?', '&', '/', 'https://', 'range=', '%']), (m) => (x) => { m.classify({ url: x, mime: x.slice(0, 40), size: 5, headers: {} }); m.dedupeKey(x); m.mirrorKey(x); }],
  bookmarks: ['bookmarks-import.js', (g) => g.text(['<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3>F</H3><DL><p><DT><A HREF="https://a.example" ADD_DATE="1">A</A></DL></DL>', '{"roots":{"bookmark_bar":{"children":[{"type":"url","name":"a","url":"https://a"}]}}}'], ['<DT>', '<A HREF="', '<H3>', '</DL>', '{"children":[', ']}']), (m) => (x) => m.fromFileText(x)],
  filters: ['adblock.js', (g) => g.text(['||ads.example^$third-party\n##.ad\nexample.com##+js(set, a, 1)', '/ad[0-9]+/$script'], ['||', '^', '$', '##', '#@#', '/(a+)+$/', '+js(', ',domain=', '\n']), (m) => (x) => m.readMyFilters(x.slice(0, 64000))],
  redact: ['redact.js', (g) => g.text(['C:\\Users\\user\\Downloads\\bank.pdf https://u:p@example.com/x?token=1 someone@example.com'], ['C:\\Users\\', 'https://', '@', '/', '\\', 'file://', '~']), (m) => (x) => {
    const s = m.redact(`${x} at https://user:pw@example.com/secret?t=1 `, { user: 'bob-example', pc: 'pc-example', home: '/home/bob-example' });
    if (/secret\?t=1|user:pw@/.test(s)) throw new WrongResult('an address with its path or sign-in stays in the report');
  }],
};

class WrongResult extends Error {}
/** Clear errors are fine; these say the code met something it never thought of. */
const isCrash = (e) => e instanceof WrongResult || e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || !(e instanceof Error);

async function work({ name, seed, seconds, shared }) {
  const fc = await import('fast-check');
  // adblock.js loads Electron, which gives plain Node only a path: readMyFilters needs none of it.
  const [file, gen, make] = TARGETS[name];
  const run = make(src(file));
  const view = new Uint8Array(shared); const clock = new BigInt64Array(shared, 0, 1);
  const note = (x) => { const b = Buffer.from(typeof x === 'string' ? x : x.toString('hex')).subarray(0, view.length - 16); view.set(b, 16); new Uint32Array(shared, 8, 1)[0] = b.length; };
  let cases = 0;
  const problem = (x) => {
    note(x); Atomics.store(clock, 0, BigInt(Date.now())); cases++;
    const t0 = performance.now();
    let why = null;
    try { run(x); } catch (e) { if (isCrash(e)) why = `${e instanceof WrongResult ? '' : `${e?.name || 'thrown'}: `}${e?.message || e}`; }
    const ms = performance.now() - t0;
    Atomics.store(clock, 0, 0n);
    return why || (ms > SLOW_MS ? `took ${Math.round(ms)} ms` : null);
  };
  // After the first failure fast-check tries smaller inputs, so the last one that failed is the clearest.
  let last = null;
  const property = fc.property(gen(generators(fc)), (x) => { const why = problem(x); if (why) { last = { why, x }; throw new Error(why); } });
  await fc.assert(property, { seed, numRuns: 1e7, plugins: [fc.interruptAfterTimeLimit(seconds * 1000)] }).catch(() => {}); // `last` has the failure
  parentPort.postMessage({ cases, why: last && last.why, input: !last ? '' : typeof last.x === 'string' ? last.x : `hex ${last.x.toString('hex')}` });
}

/** Runs one target in a worker; a hang ends it. */
function fuzz(name, seed, seconds) {
  return new Promise((resolve) => {
    const shared = new SharedArrayBuffer(64 * 1024);
    const w = new Worker(__filename, { workerData: { name, seed, seconds, shared }, stdout: true, stderr: true });
    const clock = new BigInt64Array(shared, 0, 1);
    const lastInput = () => Buffer.from(new Uint8Array(shared, 16, new Uint32Array(shared, 8, 1)[0])).toString();
    const end = (r) => { clearInterval(watch); w.terminate(); resolve({ name, seed, cases: 0, ...r }); };
    const watch = setInterval(() => {
      const since = Number(Atomics.load(clock, 0));
      if (since && Date.now() - since > HANG_MS) end({ why: `still running after ${HANG_MS / 1000} s`, input: lastInput() });
    }, 500);
    w.on('message', end);
    // Out of memory is what an attacker wants; anything else means the check itself is broken.
    w.on('error', (e) => end(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? { why: 'used up all memory', input: lastInput() } : { broken: e.message, why: null }));
  });
}

async function main() {
  const { arg, git, annotation, changedLines, strict } = require('./qc');
  const seed = Number(arg('--seed', Math.floor(Math.random() * 2 ** 31)));
  const base = arg('--base');
  const changed = base && changedLines(base);
  const names = (arg('--only') ? arg('--only').split(',') : Object.keys(TARGETS)).filter((n) => !changed || changed.has(`src/main/${TARGETS[n][0]}`) || changed.has('tools/qc-fuzz.js'));
  const seconds = Number(arg('--seconds', 20));
  const results = await Promise.all(names.map((n) => fuzz(n, seed, seconds)));
  const findings = results.filter((r) => r.why).map((r) => ({ check: 'fuzz', rule: r.name, file: `src/main/${TARGETS[r.name][0]}`, line: 1, severity: 'medium',
    message: `Again: node tools/qc-fuzz.js --only ${r.name} --seed ${r.seed} --seconds ${seconds}. ${r.why.slice(0, 200)}. Input (${r.input.length} characters): ${JSON.stringify(r.input.slice(0, 2000))}${r.input.length > 2000 ? " (cut)" : ""}` }));
  for (const f of findings) console.log(annotation(f));
  const text = `### Broken input for the parsers (seed ${seed})\n\n| Parser | Inputs tried | Result |\n|---|---|---|\n${results.map((r) => `| ${r.name} | ${r.cases || ''} | ${r.broken ? `could not run: ${r.broken}` : r.why || 'fine'} |`).join('\n')}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`); else console.log(text);
  if (arg('--out')) fs.writeFileSync(arg('--out'), JSON.stringify({ commit: git('rev-parse', 'HEAD').trim(), group: 'hostile', checks: [], findings })); // no checks: a night without luck must not close an issue
  strict(findings, () => true);
  if (results.some((r) => r.broken)) process.exitCode = 2; // the check itself is broken
  process.exit(); // without an argument: exit(undefined) would forget exitCode
}

if (!isMainThread && workerData?.shared) work(workerData);
else if (require.main === module) main();

module.exports = { fuzz, TARGETS };
