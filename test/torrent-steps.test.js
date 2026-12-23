'use strict';
// download/torrent-dl.js: a torrent's steps one by one, against a stand-in aria2 whose every answer the test sets.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { TorrentDownload, insideDir } = require('../src/main/download/torrent-dl');
const DL = path.resolve('/dl');
const at = (...p) => path.join(DL, ...p);

/** answers: method -> value | (...params) => value; an Error is thrown. The clock is the test's: step() is one poll. */
function make(opts = {}, answers = {}) {
  const calls = []; const events = [];
  const aria2 = { start: async () => { if (answers.start instanceof Error) throw answers.start; }, call: async (m, ...p) => { calls.push([m, ...p]); const a = answers[m]; const r = typeof a === 'function' ? a(...p) : a; if (r instanceof Error) throw r; return r === undefined ? 'g1' : r; } };
  const d = new TorrentDownload({ id: 7, aria2, dir: DL, pollMs: 1e6, ...opts }); const emit = d.emit.bind(d); d.emit = (n, ...a) => { events.push([n, ...a]); return n === 'error' ? true : emit(n, ...a); };
  const tellable = { status: 'active', totalLength: '1000', completedLength: '250', downloadSpeed: '50', uploadSpeed: '5', uploadLength: '500', connections: '4', numSeeders: '3', seeder: 'false', infoHash: 'abc' };
  return Object.assign(d, { calls, events, answers, names: () => events.map((e) => e[0]), methods: () => calls.map((c) => c[0]), tell: (o) => { answers.tellStatus = { ...tellable, ...o }; }, step: async () => { calls.length = events.length = 0; await d.tick(); }, stop: () => clearTimeout(d.timer) });
}

test('only paths really inside the download folder count', () => {
  for (const p of ['a', '..a', 'a/../b']) assert.equal(insideDir(DL, at(p)), true, p); for (const p of ['.', '..', '../x', '../../etc']) assert.equal(insideDir(DL, path.join(DL, p)), false, p); assert.equal(insideDir(DL, DL + 'x'), false); assert.equal(insideDir(path.join(DL, 'a', '..'), at('b')), true);
});

test('starting: a new one is added, one from before goes on, one aria2 no longer knows is added again', async () => {
  const go = async (opts, answers = {}) => { const d = make(opts, answers); await d.start(); d.stop(); return [d.calls, d.phase, d.state, d]; }; const magnet = 'magnet:?x';
  assert.deepStrictEqual((await go({ magnet })).slice(0, 3), [[['addUri', [magnet], { dir: DL }]], 'metadata', 'downloading']); assert.deepStrictEqual((await go({ magnet, selectFiles: '1,3' }))[0], [['addUri', [magnet], { dir: DL, 'select-file': '1,3' }]]);
  assert.deepStrictEqual((await go({ torrent: 'T' })).slice(0, 2), [[['addTorrent', 'T', [], { dir: DL }]], 'downloading']); assert.deepStrictEqual((await go({ torrent: 'T', askFiles: () => {} })).slice(0, 2), [[['addTorrent', 'T', [], { dir: DL, pause: 'true' }]], 'choosing'], 'waits for the choice'); assert.deepStrictEqual((await go({ torrent: 'T', askFiles: () => {}, selectFiles: '2' })).slice(0, 2), [[['addTorrent', 'T', [], { dir: DL, 'select-file': '2' }]], 'downloading']);
  const before = (status, more) => go({ torrent: 'T', gid: 'g0', ...more }, { tellStatus: status instanceof Error ? status : { status } }); const m = async (...x) => (await before(...x))[0].map((c) => c[0]);
  for (const s of ['paused', 'waiting']) assert.deepStrictEqual(await m(s), ['tellStatus', 'unpause']); assert.deepStrictEqual((await before('paused'))[0][0], ['tellStatus', 'g0', ['status']]); for (const s of ['removed', 'error', 'complete', new Error('unknown gid')]) assert.deepStrictEqual(await m(s), ['tellStatus', 'addTorrent']); assert.deepStrictEqual(await m('active'), ['tellStatus']);
  const asks = await before('paused', { askFiles: () => {} }); assert.deepStrictEqual([asks[0].length, asks[1]], [1, 'choosing'], 'the files were never chosen: ask'); assert.deepStrictEqual(await m('paused', { askFiles: () => {}, selectFiles: '1' }), ['tellStatus', 'unpause']); assert.deepStrictEqual(await m('active', { askFiles: () => {} }), ['tellStatus']);
  const d = (await go({ torrent: 'T' }))[3]; assert.deepStrictEqual(d.events.map((e) => [e[0], e[1].state || e[1]]), [['progress', 'connecting'], ['gid', 'g1']]); const bad = (await go({}, { start: new Error('no aria2') }))[3]; assert.deepStrictEqual([bad.state, bad.events.at(-1)[1].message, bad.progress().error, bad.progress().errorCode], ['error', 'no aria2', 'no aria2', null]);
});

test('numbers for the list', async () => {
  const d = make({ gid: 'g' }); const empty = { id: 7, state: 'queued', size: -1, received: 0, percent: 0, speed: 0, connections: 0, seeders: 0, phase: '', resumable: true, infoHash: '', error: null, errorCode: null, seeding: false, uploadSpeed: 0, uploaded: 0, ratio: 0, peers: 0 }; assert.deepStrictEqual(d.progress(), empty);
  d.state = 'downloading'; d.phase = 'downloading'; d.tell({}); await d.step(); d.stop(); const full = { ...empty, state: 'downloading', phase: 'downloading', size: 1000, received: 250, percent: 25, speed: 50, connections: 4, seeders: 3, infoHash: 'abc', uploadSpeed: 5, uploaded: 500, ratio: 0.5, peers: 4 }; assert.deepStrictEqual(d.events, [['progress', full]]);
  d.state = 'paused'; assert.equal(d.progress().speed, 0); d.error = Object.assign(new Error('x'), { code: 'C' }); assert.deepStrictEqual([d.progress().error, d.progress().errorCode], ['x', 'C']); d.error = 'plain'; assert.deepStrictEqual([d.progress().error, d.progress().errorCode], ['plain', null]);
});

test('the name and paths a torrent gives are used only inside the download folder, and told once', async () => {
  const d = make({ gid: 'g' }); d.state = d.phase = 'downloading'; const told = async (name, files) => { d.tell({ bittorrent: { info: { name } }, files: files.map((p) => ({ path: p })) }); await d.step(); d.stop(); return d.events.filter((e) => e[0] !== 'progress'); };
  assert.deepStrictEqual(await told('Pics', [at('Pics', 'a'), path.resolve('/etc/x'), '', at('Pics', 'b')]), [['renamed', at('Pics')], ['paths', [at('Pics', 'a'), at('Pics', 'b')]]]); assert.deepStrictEqual(await told('Pics', [at('Pics', 'a'), at('Pics', 'b')]), []); assert.deepStrictEqual(await told('Pics', [at('Pics', 'a')]), [['paths', [at('Pics', 'a')]]]);
  for (const name of ['../x', 'a/b', '.', '..']) assert.deepStrictEqual(await told(name, []), [], name); d.tell({ bittorrent: {} }); await d.step(); d.stop(); assert.deepStrictEqual(d.names(), ['progress']);
});

test('a magnet link: once its info is there the real download takes over', async () => {
  const go = async (o) => { const d = make({ magnet: 'm', gid: 'g0', ...o }, { removeDownloadResult: new Error('gone already'), unpause: new Error('busy') }); d.state = 'downloading'; d.phase = 'metadata'; d.tell({ followedBy: ['g9'] }); await d.step(); d.stop(); return d; };
  const d = await go({}); assert.deepStrictEqual([d.gid, d.phase, d.calls.slice(1), d.events], ['g9', 'choosing', [['removeDownloadResult', 'g0']], [['gid', 'g9']]]); const c = await go({ selectFiles: '1' }); assert.deepStrictEqual([c.phase, c.calls.slice(1)], ['downloading', [['removeDownloadResult', 'g0'], ['unpause', 'g9']]]);
  const m = make({ gid: 'g' }); m.state = 'downloading'; m.phase = 'metadata'; m.tell({ status: 'complete', followedBy: [] }); await m.step(); m.stop(); assert.deepStrictEqual(m.names(), ['progress'], 'only the info is complete, not the files');
});

test('choosing files: shown with their place in the torrent; the choice starts it, cancelling removes it', async () => {
  const list = [{ index: '1', path: at('Pics', 'a.jpg'), length: '10', completedLength: '4', selected: 'true' }, { index: '2', path: at('Pics', 'sub', 'b'), length: '20', completedLength: '0', selected: 'false' }, { index: '3', path: at('other'), length: '1', completedLength: '0', selected: 'true' }];
  const go = async (askFiles) => { const d = make({ gid: 'g', askFiles }, { getFiles: list }); d.state = 'downloading'; d.phase = 'choosing'; d.name = 'Pics'; d.tell({ dir: DL }); await d.step(); d.stop(); return d; }; let shown;
  const d = await go(async (f) => { shown = f; return '2'; }); assert.deepStrictEqual(shown, [{ index: 1, path: 'a.jpg', length: 10, done: 4, selected: true }, { index: 2, path: path.join('sub', 'b'), length: 20, done: 0, selected: false }, { index: 3, path: 'other', length: 1, done: 0, selected: true }]);
  assert.deepStrictEqual(d.calls.slice(1), [['getFiles', 'g'], ['changeOption', 'g', { 'select-file': '2' }], ['unpause', 'g']]); assert.deepStrictEqual([d.phase, d.selectFiles, d.events], ['downloading', '2', [['files', shown], ['selected', '2']]]); assert.equal((await go(null)).selectFiles, '1,2,3', 'nobody to ask: all');
  const no = await go(async () => null); assert.deepStrictEqual([no.state, no.methods().slice(1), no.events.at(-1)[0], no.events.at(-1)[1].code, no.events.at(-1)[1].message], ['cancelled', ['getFiles', 'forceRemove', 'removeDownloadResult'], 'error', 'CANCELLED', 'Cancelled']);
  const bare = make({ gid: 'g' }, { getFiles: [list[0]] }); assert.equal((await bare.files())[0].path, path.join('Pics', 'a.jpg'), 'no name known yet');
});

test('complete: said once, then it shares until aria2 stops', async () => {
  const d = make({ gid: 'g' }); d.state = d.phase = 'downloading'; const all = { completedLength: '1000' }; d.tell(all); await d.step(); assert.deepStrictEqual([d.state, d.names()], ['downloading', ['progress']], 'all there, still being checked'); d.tell({ ...all, seeder: 'true', totalLength: '0', completedLength: '0' }); await d.step(); assert.equal(d.state, 'downloading');
  d.tell({ seeder: 'true' }); await d.step(); assert.equal(d.state, 'downloading', 'seeder of a part'); d.tell({ ...all, seeder: 'true' }); await d.step(); assert.deepStrictEqual([d.state, d.phase, d.names(), d.events[0][1].seeding], ['done', 'seeding', ['progress', 'done'], true]);
  await d.step(); assert.deepStrictEqual(d.events, [['seeding', { seeding: true, uploadSpeed: 5, uploaded: 500, ratio: 0.5, peers: 4 }]]); d.stop(); d.timer = null; d.tell({ ...all, status: 'complete' }); await d.step(); assert.deepStrictEqual([d.phase, d.events[0][1].seeding, d.timer], ['', false, null], 'finished sharing: asks no more');
  const one = make({ gid: 'g' }); one.state = one.phase = 'downloading'; one.tell({ ...all, status: 'complete' }); await one.step(); one.stop(); assert.deepStrictEqual([one.state, one.phase, one.names()], ['done', '', ['progress', 'done']]);
  await one.stopSeeding(); assert.deepStrictEqual([one.calls.at(-1), one.events.at(-1)[1].seeding], [['forceRemove', 'g'], false]);
});

test('errors: what aria2 says about the torrent counts at once, a missed answer only the fifth time', async (t) => {
  const poll = async (tellStatus, times) => { const d = make({ gid: 'g', pollMs: 1 }, { tellStatus, forcePause: new Error('x') }); d.state = 'downloading'; d.poll(); const end = Date.now() + 3000; while (d.state === 'downloading' && Date.now() < end) await new Promise((r) => setTimeout(r, 2)); d.stop(); assert.equal(d.methods().filter((m) => m === 'tellStatus').length, times); assert.deepStrictEqual([d.state, d.calls.at(-1)], ['error', ['forcePause', 'g']]); return d.error; };
  const e = await poll({ status: 'error', errorCode: '9', errorMessage: 'disk full' }, 1); assert.deepStrictEqual([e.code, e.message], ['TORRENT_9', 'disk full']); assert.equal((await poll({ status: 'error', errorCode: '9' }, 1)).message, 'aria2 error 9'); assert.equal((await poll(new Error('timeout'), 5)).message, 'timeout');
  let n = 0; const last = await poll(() => (++n % 5 ? new Error('slow') : n > 9 ? { status: 'error', errorCode: '1' } : { status: 'active' }), 10); assert.equal(last.code, 'TORRENT_1', 'an answer in between starts the count again'); void t;
});

test('pause, cancel, and nothing more after either', async () => {
  const d = make({ gid: 'g' }, { forcePause: new Error('x'), forceRemove: new Error('x'), removeDownloadResult: new Error('x') }); await d.pause(); assert.deepStrictEqual([d.state, d.calls], ['queued', []], 'nothing runs yet');
  for (const s of ['downloading', 'connecting']) { d.state = s; d.calls.length = d.events.length = 0; await d.pause(); assert.deepStrictEqual([d.state, d.calls, d.events[0][1].state], ['paused', [['forcePause', 'g']], 'paused']); }
  for (const s of ['paused', 'cancelled', 'error']) { d.state = s; await d.step(); assert.deepStrictEqual(d.calls, [], s); } d.calls.length = 0; await d.cancel(); assert.deepStrictEqual([d.state, d.calls], ['cancelled', [['forceRemove', 'g'], ['removeDownloadResult', 'g']]]);
  const none = make(); none.state = 'downloading'; await none.pause(); await none.cancel(); await none.stopSeeding(); assert.deepStrictEqual(none.calls, []); const r = make({ gid: 'g' }); r.state = 'downloading'; r.tell({ status: 'removed' }); await r.step(); assert.deepStrictEqual([r.state, r.timer], ['cancelled', null], 'removed elsewhere');
});
