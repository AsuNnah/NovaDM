'use strict';
// An answer of a server that the test plays itself, in the form net.open() and transport.open() give one.
const { EventEmitter } = require('events');

/** Sends `body` in pieces and then ends, is cut (`end: 'error' | 'aborted'`) or says nothing more ('silent'). */
function answer(status, headers = {}, body = Buffer.alloc(0), { end = 'end', step = 64 * 1024 } = {}) {
  const res = new EventEmitter(); let off = 0; let paused = false; let ended = false; const conn = { status, headers, res, aborted: 0, abort() { this.aborted++; } };
  const go = () => setImmediate(() => {
    if (paused || conn.aborted || ended) return;
    if (off < body.length) { const piece = body.subarray(off, off + step); off += step; res.emit('data', piece); return go(); }
    ended = true; if (end === 'error') res.emit('error', new Error('cut')); else if (end !== 'silent') res.emit(end);
  });
  res.pause = () => { paused = true; }; res.resume = () => { if (paused) { paused = false; go(); } }; go();
  return conn;
}
/** Waits until ok() is true; false after about 4 s. */
async function until(ok) { for (let i = 0; i < 2000; i++) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 2)); } return false; }

module.exports = { answer, until };
