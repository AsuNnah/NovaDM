'use strict';
// Archives made to write outside their folder (audit of 2026-12-23): NovaDM leaves the unpacking to the system's tar, so this
// checks what that does with NovaDM's call, on Windows and on Linux.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { extractArchive } = require('../src/main/download/postprocess');
const { tarPath } = require('../src/main/util');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-har-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let missing = false;
try { execFileSync(tarPath(), ['--version']); } catch { missing = 'no tar program (libarchive-tools)'; }

/** A tar with these entries: [name, text] or [name, '', where the link points]. */
function tar(entries) {
  const blocks = entries.flatMap(([name, text = '', link = '']) => {
    const h = Buffer.alloc(512); const body = Buffer.from(text);
    h.write(name, 0, 100); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write('        ', 148); h.write(link ? '2' : '0', 156); h.write(link, 157, 100); h.write('ustar\0', 257); h.write('00', 263);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    return [h, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

/** A zip with one stored file. */
function zip(name, text, flags = 0) {
  const n = Buffer.from(name); const d = Buffer.from(text);
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0); common.writeUInt16LE(flags, 2); common.writeUInt32LE(zlib.crc32(d), 10);
  common.writeUInt32LE(d.length, 14); common.writeUInt32LE(d.length, 18); common.writeUInt16LE(n.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, n, d]);
  const dir = Buffer.concat([Buffer.from('PK\x01\x02\x14\0'), common, Buffer.alloc(14), n]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06'); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, dir, end]);
}

/** Unpacks it two folders deep: { r, all files, out: the ones outside the new folder }. */
async function unpack(name, bytes) {
  const top = fs.mkdtempSync(path.join(root, 'a-'));
  const dir = path.join(top, 'one', 'two'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name); fs.writeFileSync(file, bytes);
  const r = await extractArchive(file);
  const all = fs.readdirSync(top, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.join(e.parentPath, e.name));
  return { r, all, out: all.filter((f) => f !== file && !(r.folder && f.startsWith(r.folder + path.sep))) };
}

test('an archive cannot write outside the folder it is unpacked into', { skip: missing }, async () => {
  // The archives made here are real ones.
  const good = await unpack('good.tar', tar([['a/b.txt', 'hi']]));
  assert.equal(good.r.ok, true, good.r.error);
  assert.equal(fs.readFileSync(path.join(good.r.folder, 'a', 'b.txt'), 'utf8'), 'hi');
  const goodZip = await unpack('good.zip', zip('b.txt', 'hi'));
  assert.equal(goodZip.r.ok, true, goodZip.r.error);
  assert.equal(fs.readFileSync(path.join(goodZip.r.folder, 'b.txt'), 'utf8'), 'hi');

  const outside = path.join(root, 'outside'); fs.mkdirSync(outside);
  const abs = path.join(outside, 'abs.txt');
  for (const [name, bytes] of [
    ['up.tar', tar([['../../evil.txt', 'x']])],
    ['up.zip', zip('../../evil.txt', 'x')],
    ['back.zip', zip('..\\..\\evil.txt', 'x')],
    ['deep.tar', tar([['a/../../../evil.txt', 'x']])],
    ['abs.tar', tar([[abs, 'x']])],
    ['abs.zip', zip(abs, 'x')],
    ['link.tar', tar([['d', '', outside], ['d/through.txt', 'x']])],
    ['linkup.tar', tar([['d', '', '../..'], ['d/through.txt', 'x']])],
  ]) {
    const { r, out } = await unpack(name, bytes);
    assert.deepStrictEqual([out, fs.readdirSync(outside)], [[], []], name);
    if (!r.ok) assert.ok(r.error, name);
  }
});

test('a cut-off archive, a locked one and a name Windows keeps for itself end with an answer', { skip: missing }, async () => {
  const whole = zlib.gzipSync(tar([['a.txt', 'x'.repeat(5000)], ['b.txt', require('crypto').randomBytes(4000).toString('hex')]]));
  const cut = await unpack('cut.tar.gz', whole.subarray(0, whole.length / 2));
  assert.equal(cut.r.ok, false);
  assert.deepStrictEqual(cut.all.map((f) => path.basename(f)), ['cut.tar.gz'], 'no half folder');
  const locked = await unpack('locked.zip', zip('s.txt', 'secret secret secret', 1)); // the "encrypted" mark, and no password to give
  assert.equal(locked.r.ok, false);
  assert.match(locked.r.error, /password/, 'said at once, not after half an hour');
  assert.equal(locked.all.length, 1);
  const con = await unpack('con.zip', zip('CON', 'x'));
  assert.equal(typeof con.r.ok, 'boolean');
  assert.deepStrictEqual(con.out, []);
});

test('the downloads list says why an archive could not be unpacked', () => {
  const { dlLine } = require('../src/ui/format');
  const text = JSON.stringify(dlLine({ state: 'done', completedAt: Date.now(), size: 5, extract: 'error', extractError: 'it has a password, open it with a program that asks for it' }, []));
  assert.match(text, /could not be unpacked: it has a password/);
  assert.doesNotMatch(JSON.stringify(dlLine({ state: 'done', completedAt: Date.now(), size: 5, extract: 'error' }, [])), /unpacked:/);
});
