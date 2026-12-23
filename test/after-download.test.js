'use strict';
// download/postprocess.js: the mark, the virus scan, unpacking and the video rewrite, for Windows and Linux on either system:
// the system's name and its programs are stand-ins, the files are real.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const child = require('child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-after-')); test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const FILE = require.resolve('../src/main/download/postprocess');
let n = 0; const folder = () => { const d = path.join(root, String(n++)); fs.mkdirSync(d); return d; };
const put = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
/** The module fresh (it remembers where Defender is), with execFile answered by run(exe, args) => { err, out, errOut }. */
function load(t, platform, run = () => ({})) {
  const was = Object.getOwnPropertyDescriptor(process, 'platform'); Object.defineProperty(process, 'platform', { ...was, value: platform }); t.after(() => Object.defineProperty(process, 'platform', was));
  const ran = []; const m = t.mock.method(child, 'execFile', (exe, args, opts, cb) => { ran.push([exe, args, opts]); const r = run(exe, args) || {}; setImmediate(() => cb(r.err || null, r.out || '', r.errOut || '')); });
  delete require.cache[FILE]; const post = require(FILE); m.mock.restore(); t.after(() => { delete require.cache[FILE]; }); return Object.assign({ ran }, post);
}
const fail = (code, more) => Object.assign(new Error('failed'), { code, ...more });

test('"from the internet": with its addresses, except in a private window; only on Windows', (t) => {
  const p = load(t, 'win32'); const written = {}; let full = false; t.mock.method(fs, 'writeFileSync', (f, s) => { if (full) throw new Error('FAT'); written[f] = s; }); const mark = (o) => { assert.equal(p.markOfTheWeb('f', o), true); return written['f:Zone.Identifier']; }; const url = 'https://a.example/f'; const referrer = 'HTTP://a.example/';
  assert.equal(mark({ url, referrer }), `[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=${referrer}\r\nHostUrl=${url}\r\n`); assert.equal(mark(), '[ZoneTransfer]\r\nZoneId=3\r\n'); assert.equal(mark({ url: 'blob:https://x', referrer: 'x https://y' }), '[ZoneTransfer]\r\nZoneId=3\r\n'); assert.equal(mark({ url, referrer, incognito: true }), '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=about:internet\r\n');
  full = true; assert.equal(p.markOfTheWeb('f'), false); full = false; Object.defineProperty(process, 'platform', { value: 'linux', configurable: true }); assert.equal(p.markOfTheWeb('g'), false); assert.equal(written['g:Zone.Identifier'], undefined);
});

test('everything unpacked is marked, folders inside folders too', (t) => {
  const p = load(t, 'win32'); const d = folder(); const files = [put(d, 'a'), put(d, 'x', 'b'), put(d, 'x', 'y', 'c')]; const marked = []; t.mock.method(fs, 'writeFileSync', (f) => { if (f.includes('b:')) throw new Error('no'); marked.push(f); });
  assert.equal(p.markTree(d, {}), 2); assert.deepStrictEqual(marked.sort(), [files[0], files[2]].map((f) => f + ':Zone.Identifier').sort()); assert.equal(p.markTree(path.join(d, 'none')), 0); assert.equal(p.readMarkOfTheWeb(path.join(d, 'none')), '');
});

test('Defender: the newest version is used, and only while its service runs', async (t) => {
  const env = { ...process.env }; t.after(() => { process.env = env; }); const d = folder(); process.env.ProgramData = path.join(d, 'data'); process.env.ProgramFiles = path.join(d, 'files'); const plat = (v) => path.join(d, 'data', 'Microsoft', 'Windows Defender', 'Platform', v, 'MpCmdRun.exe');
  let service = { out: 'STATE  : 4  RUNNING' }; let answer = { out: 'found no threats' }; const start = () => load(t, 'win32', (exe) => (exe === 'sc.exe' ? service : answer)); assert.deepStrictEqual(await start().scanFile('f'), { result: 'unavailable', detail: 'Microsoft Defender is not available' });
  const old = put(d, 'files', 'Windows Defender', 'MpCmdRun.exe'); let p = start(); await p.scanFile('f'); assert.equal(p.ran.at(-1)[0], old); for (const v of ['4.18.9.1-0', '4.18.10.2-0', '4.18.2.9-0']) put(plat(v)); fs.mkdirSync(plat('4.19.1.1-0'), { recursive: true });
  p = start(); assert.deepStrictEqual(await p.scanFile('f', { timeoutMs: 9 }), { result: 'clean', detail: '' }); assert.deepStrictEqual(p.ran, [['sc.exe', ['query', 'WinDefend'], { timeout: 5000, windowsHide: true }], [plat('4.18.10.2-0'), ['-Scan', '-ScanType', '3', '-File', 'f'], { timeout: 9, windowsHide: true }]]); await p.scanFile('g'); assert.equal(p.ran.length, 3, 'the service is asked once a minute');
  answer = { err: fail(2), errOut: 'Threat : Bad/Thing \r\nfound 1 threats' }; assert.deepStrictEqual(await p.scanFile('f'), { result: 'threat', detail: 'Bad/Thing' }); answer = { err: fail(2, { killed: true }) }; assert.deepStrictEqual(await p.scanFile('f'), { result: 'error', detail: 'The scan took too long' }); answer = { err: fail(2) }; assert.equal((await p.scanFile('f')).detail, 'The scan did not finish');
  answer = { out: 'found no threats' }; service = { out: 'STATE : 1  STOPPED' }; assert.deepStrictEqual(await start().scanFile('f'), { result: 'unavailable', detail: 'Microsoft Defender is turned off (another antivirus is in charge)' }); service = { err: fail(1) }; assert.equal((await start().scanFile('f')).result, 'clean', 'not known: tried anyway');
});

test('what the scanners say', (t) => {
  const p = load(t, 'linux'); const rows = [['Scanning f found no threats.', 'clean', ''], ['found 2 threats\nThreat   : A/B  \nThreat : C', 'threat', 'A/B'], ['found 12 threats', 'threat', '12 threat(s)'], ['found 1 threat', 'threat', '1 threat(s)'], ['found 0 threats', 'error', 'The scan did not finish'], ['x [Failed] no access \r\ny', 'error', '[Failed] no access'], ['Failed with hr = 0x800106ba. Check', 'error', 'Failed with hr = 0x800106ba.'], [undefined, 'error', 'The scan did not finish']];
  for (const [out, result, detail] of rows) assert.deepStrictEqual(p.parseScanOutput(out), { result, detail }, String(out)); const clam = [[0, 'x: Y FOUND', 'clean', ''], [1, '/a b: c: Win.Test-1 FOUND\n', 'threat', 'c: Win.Test-1'], [1, 'x', 'threat', 'threat'], [1, undefined, 'threat', 'threat'], [1, '/f: Heuristics.Limits.Exceeded.MaxFileSize FOUND', 'error', 'Too large for ClamAV to scan'], [1, '/f: X.Heuristics.Limits.Exceeded FOUND', 'threat', 'X.Heuristics.Limits.Exceeded'], [2, 'a\r\nlast one \n', 'error', 'last one'], [2, '', 'error', 'The scan did not finish'], [2, undefined, 'error', 'The scan did not finish']];
  for (const [code, out, result, detail] of clam) assert.deepStrictEqual(p.parseClamOutput(code, out), { result, detail }, `${code} ${out}`);
});

test('ClamAV: the quick scanner first, the slow one when it doesn\'t run', async (t) => {
  const d = folder(); const quick = put(d, 'clamdscan'); const slow = put(d, 'clamscan'); const answers = {}; const p = load(t, 'linux', (exe) => answers[exe]); const scan = (list = [quick, slow]) => { p.ran.length = 0; return p.scanWithClamAV('f', 9, list); };
  assert.equal((await scan()).result, 'clean'); assert.deepStrictEqual(p.ran, [[quick, ['--fdpass', '--no-summary', 'f'], { timeout: 9 }]]); answers[quick] = { err: fail(2), errOut: 'no daemon' }; answers[slow] = { err: fail(1), out: 'f: Bad FOUND' }; assert.deepStrictEqual(await scan(), { result: 'threat', detail: 'Bad' }); assert.deepStrictEqual(p.ran[1], [slow, ['-r', '--alert-exceeds-max', '--no-summary', 'f'], { timeout: 9 }]);
  assert.deepStrictEqual(await scan([quick]), { result: 'error', detail: 'no daemon' }); answers[slow] = { err: fail('ENOENT') }; assert.equal((await scan()).result, 'error', 'a scanner that can\'t start is no clean file'); answers[slow] = { err: fail(null, { killed: true }) }; assert.equal((await scan()).detail, 'The scan took too long'); assert.deepStrictEqual(await scan([path.join(d, 'none'), d]), { result: 'unavailable', detail: 'ClamAV is not installed' });
});

test('what is scanned, and what can be unpacked', (t) => {
  const p = load(t, 'linux'); const w = (s) => ['programs', 'archives', 'video'].map((c) => p.wantsScan(s, c)); assert.deepStrictEqual([w('all'), w('off'), w('programs')], [[true, true, true], [false, false, false], [true, true, false]]);
  for (const f of ['a.zip', 'a.7Z', 'a.rar', 'a.tar', 'a.tgz', 'a.tbz2', 'a.txz', 'a.tar.gz', 'a.tar.bz2', 'a.tar.xz', 'a.tar.zst', 'a.cab', 'a.iso']) assert.equal(p.isArchive(f), true, f); for (const f of ['a.gz', 'azip', 'a.zip.txt', '', undefined]) assert.equal(p.isArchive(f), false, String(f));
});

test('unpacking goes into a new folder of its own, which is gone again when it fails', async (t) => {
  let answer = {}; const p = load(t, 'linux', () => answer); const d = folder(); const f = put(d, 'pics.tar.gz'); const go = (file = f) => p.extractArchive(file, { tarPath: 'TAR' });
  assert.deepStrictEqual(await go(), { ok: true, folder: path.join(d, 'pics') }); assert.deepStrictEqual(p.ran[0], ['TAR', ['--passphrase', 'none', '-xf', f, '-C', path.join(d, 'pics')], { windowsHide: true, timeout: 1800000 }]); assert.equal((await go()).folder, path.join(d, 'pics (1)')); assert.equal((await go()).folder, path.join(d, 'pics (2)')); assert.equal((await go(put(d, '.zip'))).folder, path.join(d, 'extracted'));
  answer = { err: fail(1), errOut: 'tar: Damaged \r\ntar: Error exit delayed from previous errors.\n' }; assert.deepStrictEqual(await go(), { ok: false, folder: '', error: 'tar: Damaged' }); assert.equal(fs.existsSync(path.join(d, 'pics (3)')), false); assert.equal(fs.existsSync(path.join(d, 'pics (2)')), true); answer = { err: fail(1) }; assert.equal((await go()).error, 'failed'); answer = { err: Object.assign(new Error(''), { code: 1 }) }; assert.equal((await go()).error, 'Could not unpack this archive');
});

const box = (type, ...inside) => { const body = Buffer.concat(inside); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
test('a video in fragments is recognised', (t) => {
  const p = load(t, 'linux'); const d = folder(); const is = (b) => { const f = path.join(d, 'v'); fs.writeFileSync(f, b); return p.isFragmentedMp4(f); }; const far = Buffer.concat([box('ftyp'), box('mdat', Buffer.alloc(1 << 20)), box('moof')]);
  assert.deepStrictEqual([is(Buffer.concat([box('ftyp'), box('moof')])), is(box('moov', box('mvex'))), is(box('moov', box('trak'))), is(box('ftyp')), is(Buffer.alloc(0)), is(far), p.isFragmentedMp4(path.join(d, 'none'))], [true, true, false, false, false, false, false]);
});

test('the video rewrite replaces the file only when it is whole, and waits for a player that has it open', async (t) => {
  const p = load(t, 'linux'); const d = folder(); const f = path.join(d, 'v.mp4'); const args = []; const go = (size, o) => { fs.writeFileSync(f, Buffer.alloc(100)); return p.makeFaststart(f, { run: async (a) => { args.push(a); if (size instanceof Error) throw size; fs.writeFileSync(a.at(-1), Buffer.alloc(size, 1)); } }, { waitMs: 1, retries: 2, ...o }); }; const left = () => fs.readdirSync(d);
  assert.deepStrictEqual(await go(90), { ok: true, size: 90 }); assert.equal(fs.statSync(f).size, 90); assert.deepStrictEqual(args[0], ['-i', f, '-map', '0', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', f + '.faststart.part']); assert.deepStrictEqual(await go(89), { ok: false, error: 'FFmpeg\'s file is too small (89 of 100 bytes)' }); assert.deepStrictEqual([fs.statSync(f).size, left()], [100, ['v.mp4']]); assert.deepStrictEqual(await go(new Error('no codec')), { ok: false, error: 'no codec' });
  const rename = fs.renameSync; let busy = 2; let code = 'EBUSY'; t.mock.method(fs, 'renameSync', (...a) => { if (busy-- > 0) throw fail(code); return rename(...a); }); for (code of ['EBUSY', 'EPERM', 'EACCES']) { busy = 2; assert.equal((await go(100)).ok, true, code); } busy = 3; assert.equal((await go(100)).ok, false, 'in the end it gives up'); busy = 1; code = 'ENOSPC'; assert.equal((await go(100)).ok, false); assert.deepStrictEqual([fs.statSync(f).size, left()], [100, ['v.mp4']]);
});
