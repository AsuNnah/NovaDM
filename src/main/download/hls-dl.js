'use strict';
// HLS download: fetch the media playlist, download segments in parallel with bounded look-ahead,
// decrypt AES-128, convert TS to MP4 (or concatenate fMP4), and write the result in order.
//  - Parallel segment fetches start small and grow while total speed still rises (up to the
//    connection setting); 429/503 shrink them. On HTTP/1.1 servers more than 6 go through the
//    direct transport (Chromium allows only 6 per server).
//  - Live streams are recorded: the playlist is re-read and new segments are added until the user
//    stops the recording (or the stream ends); the file is finished and playable either way.
//  - Checkpoints: every 10 s / 32 MB the output is synced to disk, then progress is saved to
//    <file>.part.meta (never claims data that isn't on disk). AES keys are saved with it and the
//    media playlist is kept in <file>.part.m3u8, so a resume still works after the stream's
//    playlist or key links expire.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const net = require('../net');
const { retryAfterMs, speedOf, syncFile, uniquePath, moveInPlace } = require('../util');
const { readAll } = require('./merge-dl'); // the same reader, speed limits included
const hls = require('../media/hls');
const diagnostics = require('../diagnostics');
const { TsToMp4 } = require('../media/transmux');
const { writeDuration } = require('../media/mp4');
const { HttpError } = net;

const DEFAULT_WINDOW = 10; // segments downloaded ahead of the writer
const CHECKPOINT_MS = 10000;
const CHECKPOINT_BYTES = 32 * 1024 * 1024;
const START_WORKERS = 3;
const TUNE_MS = 2000; // time to measure each growth step
const BROWSER_H1_CAP = 6;
const LIVE_START_SEGMENTS = 3; // a recording starts this close to the live edge
// The waits sleep() can make: 5 ms up to 2 min in steps of about 10%.
const WAIT_STEPS_MS = [];
for (let s = 5; s < 120000; s = Math.ceil(s * 1.1)) WAIT_STEPS_MS.push(s);
WAIT_STEPS_MS.push(120000);
const COPY_PIECE = 128 * 1024; // a part taken from another copy is fetched in pieces this big
const PATIENCE_MS = 15 * 60 * 1000; // after the quick retries, a segment that keeps failing for a server reason is tried for this long

const mapKey = (map) => (map ? 'map:' + map.url + (map.range ? `:${map.range.offset}` : '') : '');
const cut = (data, { offset, length }) => {
  if (data.length < offset + length) throw new Error('The server sent another piece than asked');
  return data.subarray(offset, offset + length);
};

class HlsDownload extends EventEmitter {
  /**
   * @param {object} opts
   *   id, savePath, playlistUrl, mirrors[], copies[] (other playlists the page lists for this video), height, headers, session, limiter, taskLimiter, transport,
   *   concurrency (max parallel segments), retries, retryDelayMs, timeoutMs, convertTs (bool),
   *   openConn/fetchText (optional, for tests), checkpointMs, checkpointBytes
   */
  constructor(opts) {
    super();
    this.id = opts.id;
    this.savePath = opts.savePath;
    this.partPath = opts.savePath + '.part';
    this.metaPath = opts.savePath + '.part.meta';
    this.playlistCopyPath = opts.savePath + '.part.m3u8';
    this.playlistUrl = opts.playlistUrl;
    this.mirrors = opts.mirrors || [];
    this.copyUrls = opts.copies || [];
    this.pageUrl = opts.pageUrl || '';
    this._copyBusy = 0; // pieces of parts being fetched from another copy
    this.height = opts.height || 0; // the quality being downloaded, to pick the same one in a copy
    this.headers = opts.headers || {};
    this.session = opts.session;
    this.limiter = opts.limiter;
    this.taskLimiter = opts.taskLimiter || null;
    this.transport = opts.transport || null;
    this.concurrency = Math.min(32, Math.max(1, opts.concurrency || 6));
    this.minWindow = opts.window || DEFAULT_WINDOW;
    this.target = Math.min(this.concurrency, START_WORKERS); // parallel fetches right now
    this.steady = this.target >= this.concurrency;
    this.flatSteps = 0;
    this.lastStepSpeed = 0;
    this.stepStartedAt = 0;
    this.holdUntil = 0;
    this.httpMajor = 0; // learned from the first segment response
    this.checkpointMs = opts.checkpointMs || CHECKPOINT_MS;
    this.checkpointBytes = opts.checkpointBytes || CHECKPOINT_BYTES;
    this._lastCheckpoint = 0;
    this._checkpointWritten = 0;
    this._workers = 0;
    this.retries = opts.retries ?? 10;
    this.retryDelayMs = opts.retryDelayMs ?? 3000;
    this.timeoutMs = opts.timeoutMs ?? 30000;
    this.patienceMs = opts.patienceMs ?? PATIENCE_MS;
    this.liveGoneMs = opts.liveGoneMs ?? 60000; // a live playlist that can't be read for this long: the broadcast is over
    this.waitNote = ''; // shown in the list while a segment is being retried after the quick retries
    this._waiting = new Set(); // indexes of segments in that state
    this._sleepers = new Set();
    this.convertTs = opts.convertTs !== false;
    this._openConn = opts.openConn || null;
    this._fetchText = opts.fetchText;
    this.mediaPlaylist = null; // { text, url } of the media playlist being downloaded

    this.state = 'queued';
    this.error = null;
    this.segments = [];
    this.totalSegments = 0;
    this.doneSegments = 0;
    this.receivedBytes = 0;
    this.writtenBytes = 0;
    this.sizeEstimate = opts.sizeEstimate || -1;
    this.live = false;
    this.liveEnded = false; // recording stopped by the user, or the stream ended
    this.liveSeq = -1; // media sequence number of the last segment added
    this.liveGaps = 0; // segments that left the playlist before they could be fetched
    this.recordedSeconds = 0;
    this.resumed = false;
    this._stopping = false;
    this._keyCache = new Map();
    this._ready = new Map(); // index -> Buffer (decrypted segment awaiting write)
    this._nextWrite = 0;
    this._nextFetch = 0;
    this._lastEmit = 0;
    this._speed = [];
    this._out = null;
    this._tx = null;
    this._container = null; // 'ts' (converted) | 'fmp4' | 'raw'
    this._map = ''; // the header (EXT-X-MAP) written last
    this._resolveWriter = null;
    this._writing = false;
    this._writerIdle = Promise.resolve();
  }

  srcFor(url) {
    // The same segment path on each known mirror host.
    if (!this.mirrors.length) return [url];
    const urls = [url];
    try {
      const u = new URL(url);
      for (const m of this.mirrors) {
        try { const mu = new URL(m); urls.push(u.protocol + '//' + mu.host + u.pathname + u.search); } catch {}
      }
    } catch {}
    return urls;
  }

  async start() {
    if (this.state === 'downloading') return;
    this._stopping = false;
    this.state = 'downloading';
    this.emitUpdate(true);
    try {
      await this.loadPlaylist();
      if (this._stopping) return;
      fs.mkdirSync(path.dirname(this.savePath), { recursive: true });
      if (!this.tryResume()) {
        this._reset();
        this.keepOldRecording();
        this._out = fs.openSync(this.partPath, 'w');
      }
      this.savePlaylistCopy();
      this._lastCheckpoint = Date.now();
      this.emitUpdate(true);
      if (this.live) this.startLivePolling();
      await this.download();
      if (this._stopping) return;
      this.finish();
    } catch (err) {
      if (await this.keepRecording(err)) return;
      // A segment (or a write) that failed for good stops the workers too, which sets _stopping: that is still a failure
      // to report. Before 1.7.8 only a pause or cancel was told apart that way, so such a download was left
      // "downloading" with no connections and no message.
      if (!this._stopping || this.error) this.fail(err);
    }
  }

  /** A live recording can't be fetched again: when it fails, what there is becomes the finished file. */
  async keepRecording(err) {
    if (!this.live || this._cancelled || this._out === null || !this.writtenBytes || err.syscall === 'write') return false;
    diagnostics.add('note', [`video download ${this.id}: the recording ended early: ${err.message}`]);
    this.liveEnded = true;
    await this._writerIdle;
    this.finish();
    return this.state === 'done';
  }

  /** NovaDM was closed in the middle of a recording: that part is kept under its own name before a new one starts. */
  keepOldRecording() {
    try {
      if (this.live && fs.statSync(this.partPath).size > 0) moveInPlace(this.partPath, uniquePath(this.savePath.replace(/(\.\w+)?$/, ' (earlier)$1')));
    } catch {} // there is none
  }

  /** The first reads: a server's hiccup is waited out, as for the parts. */
  async firstText(url) {
    for (let attempt = 0; ; attempt++) {
      try { return await this.fetchText(url); } catch (err) {
        if ((err instanceof HttpError && err.fatal) || attempt >= Math.min(this.retries, 4) || this._stopping) throw err;
      }
      await this.backoff(attempt);
    }
  }

  async fetchText(url) {
    const headers = net.headersFor(this.headers, this.playlistUrl, url); // a playlist names addresses on any host
    if (this._fetchText) return this._fetchText(url, { headers });
    const r = await net.fetchText(url, { session: this.session, headers, timeoutMs: this.timeoutMs });
    return { text: r.body.toString('utf8'), finalUrl: r.finalUrl };
  }

  async loadPlaylist() {
    let p;
    this._variant = undefined; // known only from a master playlist read now, or from the saved copy
    try {
      const r = await this.firstText(this.playlistUrl);
      p = hls.parse(r.text, r.finalUrl || this.playlistUrl);
      let media = { text: r.text, url: r.finalUrl || this.playlistUrl };
      if (p.type === 'master') {
        if (!p.variants.length) throw new Error('Empty master playlist');
        const best = p.variants[0];
        this._variant = `${best.bandwidth}|${best.resolution ? best.resolution.height : 0}`; // saved with the progress (AU-22)
        if (best.audioSeparate) {
          const e = new Error('The sound is a separate stream');
          e.code = 'NEEDS_MERGE';
          throw e;
        }
        const r2 = await this.firstText(best.url);
        p = hls.parse(r2.text, r2.finalUrl || best.url);
        media = { text: r2.text, url: r2.finalUrl || best.url };
      }
      this.mediaPlaylist = { ...media, variant: this._variant };
    } catch (err) {
      if (err.code === 'NEEDS_MERGE') throw err;
      // The playlist link may have expired since the download started: continue from the saved copy.
      const saved = this.loadPlaylistCopy();
      if (!saved) throw err;
      p = hls.parse(saved.text, saved.url);
      this.mediaPlaylist = saved;
      this._variant = saved.variant; // undefined in a copy saved by 1.8.3 or earlier
    }
    if (p.type !== 'media') throw new Error('Not a media playlist');
    if (p.encryption === 'drm') throw new Error('Stream is DRM-protected and cannot be downloaded');
    this.live = p.live;
    this.segments = p.segments;
    if (this.live) {
      // Record from (almost) now, like a player joining the stream.
      this.segments = p.segments.slice(-LIVE_START_SEGMENTS);
      this.liveSeq = this.segments.length ? this.segments[this.segments.length - 1].seq : -1;
      this.targetDuration = p.targetDuration || 6;
      this.concurrency = Math.min(this.concurrency, 3);
      this.target = Math.min(this.target, this.concurrency);
      this.steady = true;
    }
    this.totalSegments = this.segments.length;
    if (!this.totalSegments) throw new Error('Playlist has no segments');
  }

  // ---- live recording ------------------------------------------------------------------------

  isRecording() { return this.live && !this.liveEnded; }

  startLivePolling() {
    let readAt = Date.now();
    const poll = async () => {
      if (!this.isRecording() || this._stopping) return;
      try {
        const r = await this.fetchText(this.mediaPlaylist.url);
        const p = hls.parse(r.text, r.finalUrl || this.mediaPlaylist.url);
        if (p.type === 'media') this.addLiveSegments(p);
        readAt = Date.now();
      } catch {
        // A missed refresh is fine; the next one catches up while the segments are still listed. Many broadcasts end by
        // taking the playlist away.
        if (Date.now() - readAt >= this.liveGoneMs) this.stopRecording();
      }
      if (this.isRecording() && !this._stopping) this._livePoll = setTimeout(poll, Math.max(1000, (this.targetDuration || 6) * 500));
    };
    this._livePoll = setTimeout(poll, Math.max(1000, (this.targetDuration || 6) * 500));
  }

  addLiveSegments(p) {
    const fresh = p.segments.filter((x) => x.seq > this.liveSeq);
    if (fresh.length && this.liveSeq >= 0 && fresh[0].seq > this.liveSeq + 1) this.liveGaps += fresh[0].seq - this.liveSeq - 1;
    for (const x of fresh) this.segments.push(x);
    if (fresh.length) {
      this.liveSeq = fresh[fresh.length - 1].seq;
      this.totalSegments = this.segments.length;
      this.fillWorkers();
    }
    if (p.endList) this.stopRecording(); // the broadcast ended
  }

  /** Stop recording: what has been fetched is written and the file is finished. */
  stopRecording() {
    if (!this.live || this.liveEnded) return;
    this.liveEnded = true;
    clearTimeout(this._livePoll);
    // Nothing more will be added: everything listed so far is the whole recording.
    this.totalSegments = this.segments.length;
    if (this._wakeLive) this._wakeLive();
    this.pumpWriter();
    if (this._workers === 0 && this._resolveWorkers) { this._resolveWorkers(); this._resolveWorkers = null; }
  }

  loadPlaylistCopy() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.playlistCopyPath, 'utf8'));
      return saved && saved.text && saved.url ? saved : null;
    } catch {
      return null;
    }
  }

  savePlaylistCopy() {
    if (this.live || !this.mediaPlaylist) return;
    try { fs.writeFileSync(this.playlistCopyPath, JSON.stringify(this.mediaPlaylist)); } catch {}
  }

  // Continue an earlier attempt: keep the bytes already written for whole segments.
  tryResume() {
    let m;
    try { m = JSON.parse(fs.readFileSync(this.metaPath, 'utf8')); } catch { return false; }
    if (!m || m.v !== 1 || this.live || m.totalSegments !== this.totalSegments || !(m.nextWrite > 0)) return false;
    // Another quality with the same number of parts (after Refresh link): its bytes don't fit the ones written (AU-22).
    if (m.variant !== undefined && this._variant !== undefined && m.variant !== this._variant) return false; // unknown: keep the bytes
    // Keys saved earlier: the key link may have expired (or now needs a login) since then.
    for (const [url, hex] of Object.entries(m.keys || {})) {
      if (/^[0-9a-f]{32}$/i.test(hex)) this._keyCache.set(url, Buffer.from(hex, 'hex'));
    }
    let fd;
    try { fd = fs.openSync(this.partPath, 'r+'); } catch { return false; }
    if (fs.fstatSync(fd).size < m.writtenBytes) { fs.closeSync(fd); return false; }
    // Cut to what was confirmed, then keep the same handle for appending (one file, no race).
    fs.ftruncateSync(fd, m.writtenBytes);
    fs.closeSync(fd);
    this._out = fs.openSync(this.partPath, 'a');
    this._nextWrite = this._nextFetch = this.doneSegments = m.nextWrite;
    this.writtenBytes = m.writtenBytes;
    this._container = m.container;
    this._map = m.mapWritten ? mapKey(this.segments[m.nextWrite - 1].map) : '';
    if (this._container === 'ts') {
      const startSeconds = this.segments.slice(0, m.nextWrite).reduce((s, x) => s + (x.duration || 0), 0);
      this._tx = this.makeTx({ initWritten: true, startSeconds });
    }
    this.resumed = true;
    this._checkpointWritten = this.writtenBytes;
    return true;
  }

  // Atomic progress file. Called only after the output was synced to disk (see checkpoint()).
  saveMeta() {
    if (this.live || !this._container) return;
    const keys = {};
    for (const [url, buf] of this._keyCache) if (!url.startsWith('map:') && buf.length === 16) keys[url] = buf.toString('hex');
    try {
      const tmp = this.metaPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        v: 1, nextWrite: this._nextWrite, writtenBytes: this.writtenBytes, container: this._container,
        mapWritten: !!this._map, totalSegments: this.totalSegments, keys, variant: this._variant, // left out when unknown
      }));
      fs.renameSync(tmp, this.metaPath);
    } catch {}
  }

  // Sync written data to disk, then record it as progress.
  async checkpoint() {
    if (this._out === null || this.live) return;
    await syncFile(this, this._out);
    this.saveMeta();
    this._lastCheckpoint = Date.now();
    this._checkpointWritten = this.writtenBytes;
  }

  makeTx(opts) {
    return new TsToMp4((b) => { fs.writeSync(this._out, b); this.writtenBytes += b.length; }, opts);
  }

  async download() {
    // Writer promise resolves when all segments are written (or we stop).
    const writerDone = new Promise((res) => { this._resolveWriter = res; });
    if (this._nextWrite >= this.totalSegments) { this._resolveWriter(); this._resolveWriter = null; }
    const workersDone = new Promise((res) => { this._resolveWorkers = res; });
    this.stepStartedAt = Date.now();
    this.fillWorkers();
    if (!this._workers && this._resolveWorkers) { this._resolveWorkers(); this._resolveWorkers = null; }
    this._tune = setInterval(() => this.tune(), 250);
    try {
      await workersDone;
    } finally {
      clearInterval(this._tune); this._tune = null;
    }
    if (!this._stopping && this.error) throw this.error;
    await writerDone;
    if (this.error) throw this.error;
  }

  // Look-ahead grows with the number of parallel fetches, so memory stays bounded.
  get window() { return Math.max(this.minWindow, this.target * 2); }

  maxTarget() {
    let max = this.concurrency;
    // Through the browser stack an HTTP/1.1 server gets at most 6 connections anyway.
    if (this.httpMajor === 1 && !this.canGoDirect()) max = Math.min(max, BROWSER_H1_CAP);
    return max;
  }

  canGoDirect() {
    if (this._openConn) return true;
    if (this._browserOnly) return false; // moved to the browser's connections after a refusal (see getBytes)
    const t = this.transport;
    if (!t || t.mode() === 'browser' || !this.segments.length) return false;
    return t.useDirect(this.segments[Math.min(this._nextFetch, this.segments.length - 1)].url);
  }

  fillWorkers() {
    while (!this._stopping && this._workers < this.target && (this._nextFetch < this.totalSegments || (this.isRecording() && this._workers === 0)) && Date.now() >= this.holdUntil) {
      this._workers++;
      this.worker().finally(() => {
        this._workers--;
        if (this._workers === 0 && this._resolveWorkers && (this._stopping || (this._nextFetch >= this.totalSegments && !this.isRecording()))) {
          this._resolveWorkers(); this._resolveWorkers = null;
        }
      });
    }
  }

  // Slow start for segments: double the parallel fetches while the total speed still rises.
  tune() {
    if (this._stopping) return;
    this.emitUpdate(); // the speed shown falls too when nothing arrives
    const now = Date.now();
    const limit = this.maxTarget();
    if (this.target > limit) this.target = limit;
    if (!this.steady && now >= this.holdUntil && this._workers >= this.target && now - this.stepStartedAt >= TUNE_MS) {
      const speed = this.recentSpeed(TUNE_MS);
      if (this.target >= limit) this.steady = true;
      else if (this.lastStepSpeed === 0 || speed > this.lastStepSpeed * 1.1) {
        this.lastStepSpeed = speed; this.flatSteps = 0;
        this.target = Math.min(limit, this.target * 2);
        this.stepStartedAt = now;
      } else if (++this.flatSteps >= 2) {
        this.steady = true;
      } else {
        this.stepStartedAt = now;
      }
    }
    this.fillWorkers();
  }

  // 429/503: the server wants fewer requests. Shrink and pause new fetches for a while.
  throttled(retryAfter) {
    this.target = Math.max(1, Math.min(this.target, this._workers) - 1);
    this.steady = true;
    this.holdUntil = Date.now() + (retryAfter || 5000);
  }

  async worker() {
    while (!this._stopping) {
      if (this._workers > this.target) return; // shrinking after 429/503
      // Respect the look-ahead window so memory stays bounded.
      if (this._nextFetch - this._nextWrite >= this.window) { await this.sleep(20); continue; }
      const idx = this._nextFetch;
      if (idx >= this.totalSegments) {
        if (!this.isRecording()) return;
        await new Promise((r) => { this._wakeLive = r; setTimeout(r, 500); });
        continue;
      }
      this._nextFetch++;
      try {
        const buf = await this.fetchSegment(idx);
        if (this._stopping) return;
        this._ready.set(idx, buf);
        this.pumpWriter();
      } catch (err) {
        if (this._stopping) return;
        if (this.live && err instanceof HttpError && err.fatal) { // gone from the server: a gap, the recording goes on
          this.liveGaps++;
          this._ready.set(idx, null);
          this.pumpWriter();
          continue;
        }
        this.error = err;
        this.stop();
        return;
      }
    }
  }

  async fetchSegment(idx) {
    const seg = this.segments[idx];
    const urls = this.srcFor(seg.url);
    let firstFailAt = 0;
    for (let attempt = 0; ; attempt++) {
      if (this._stopping) throw new Error('stopped');
      const url = urls[attempt % urls.length];
      try {
        let data = await this.getBytes(url, seg.range);
        if (seg.key && seg.key.method === 'AES-128') data = await this.decrypt(seg, data);
        const clean = hls.stripImageDisguise(data);
        if (clean !== data && !this._disguised) { this._disguised = true; diagnostics.add('note', [`video download ${this.id}: segments disguised as pictures, picture header removed`]); }
        const part = hls.isPicture(clean) ? (await this.fromCopy(idx)) || clean : clean; // a placeholder picture, not video
        this.doneWaiting(idx);
        return part;
      } catch (err) {
        const no = err instanceof HttpError && err.fatal && attempt >= urls.length - 1;
        if (no || attempt === 2) { // gone, or failing repeatedly: another copy may have this part
          const part = await this.fromCopy(idx);
          if (part) { this.doneWaiting(idx); return part; }
        }
        if (no) throw err; // "no" for good (403, 404, 410): expired or forbidden
        firstFailAt = firstFailAt || Date.now();
        // The quick retries are used up. A server that is only having a bad spell (HTTP 5xx, time-outs, dropped
        // connections) gets more time before the whole download is given up: with a long video one segment answering
        // HTTP 500 for a few minutes used to end it. The other connections keep going meanwhile.
        if (attempt >= this.retries) {
          if (Date.now() - firstFailAt >= this.patienceMs) {
            if (this.patienceMs > 0) err.message = `${err.message} (the server kept failing for ${Math.max(1, Math.round((Date.now() - firstFailAt) / 60000))} min)`;
            throw err;
          }
          this._waiting.add(idx);
          this.setWaitNote(`Server problem (${err instanceof HttpError ? 'HTTP ' + err.status : String(err.message || 'connection lost').slice(0, 40)}), trying again`);
        }
        if (err instanceof HttpError && (err.status === 429 || err.status === 503)) {
          this.throttled(err.retryAfter);
          await this.sleep(err.retryAfter || this.backoffMs(attempt));
          continue;
        }
        await this.backoff(attempt);
      }
    }
  }

  doneWaiting(idx) { if (this._waiting.delete(idx) && !this._waiting.size) this.setWaitNote(''); }

  // ---- other copies of the video -------------------------------------------------------------
  // Some hosts lose single parts of a video for good (HTTP 404, or a tiny picture instead). The site's player then
  // moves to another copy its page lists; NovaDM takes just the missing parts from there.

  /** Part `idx` from another copy, or null. */
  async fromCopy(idx) {
    if (this.live || !this.copyUrls.length) return null;
    this._copies = this._copies || this.loadCopies();
    for (const segments of await this._copies) {
      const data = await this.plainPart(segments[idx], (seg) => this.copyPart(seg));
      if (!data) continue;
      if (!this._usedCopy) { this._usedCopy = true; diagnostics.add('note', [`video download ${this.id}: some parts are gone at the source, taken from another copy the page lists`]); }
      return data;
    }
    return null;
  }

  /** The parts of every copy that is this same video: same number of parts, same lengths, and one equal part. */
  async loadCopies() {
    const out = [];
    const { isPrivateUrl, isLocalPage, sessionLookup } = require('../netguard');
    const look = this.session ? { lookup: sessionLookup(this.session) } : undefined; // Secure DNS, not the system's
    for (const url of this.copyUrls) {
      // The page names these addresses: only the web, never this PC or the home network unless the page itself is there (SEC-104).
      if (!/^https?:\/\//i.test(url) || (!isLocalPage(this.pageUrl) && await isPrivateUrl(url, look))) continue;
      try {
        let r = await this.fetchText(url);
        let p = hls.parse(r.text, r.finalUrl || url);
        if (p.type === 'master') {
          const v = p.variants.length === 1 ? p.variants[0] : p.variants.find((x) => x.resolution && x.resolution.height === this.height);
          if (!v || v.audioSeparate) continue;
          r = await this.fetchText(v.url);
          p = hls.parse(r.text, r.finalUrl || v.url);
        }
        if (p.type !== 'media' || p.live || p.encryption === 'drm' || p.segments.length !== this.segments.length) continue;
        if (p.segments.some((s, i) => Math.abs((s.duration || 0) - (this.segments[i].duration || 0)) > 0.05)) continue;
        if (await this.sameVideo(p.segments)) out.push(p.segments);
      } catch {} // this copy can't be reached: the next one
    }
    return out;
  }

  // One equal part near the start and one near the middle: many videos of a site open with the same intro part.
  async sameVideo(segments) {
    const n = segments.length;
    for (const from of n > 1 ? [0, Math.floor(n / 2)] : [0]) {
      if (!(await this.equalPartFrom(segments, from, Math.min(n, from + 10)))) return false;
    }
    return true;
  }

  async equalPartFrom(segments, from, to) {
    for (let i = from; i < to && !this._stopping; i++) {
      const mine = await this.plainPart(this.segments[i], (seg) => this.getBytes(seg.url, seg.range));
      if (!mine) continue; // this one is missing here too
      // The first piece is enough to compare (an encrypted part has to be whole to be read).
      const whole = !!(segments[i].key || segments[i].range);
      const theirs = await this.plainPart(segments[i], async (seg) => (whole ? this.copyPart(seg) : (await this.copyPiece(seg.url, 0)).data));
      if (!theirs || theirs.length < Math.min(mine.length, 4096)) return false;
      return whole ? theirs.equals(mine) : mine.subarray(0, theirs.length).equals(theirs);
    }
    return false;
  }

  /** One part, decrypted and without a picture header; null when it can't be had or is only a picture. */
  async plainPart(seg, get) {
    try {
      let data = await get(seg);
      if (seg.key && seg.key.method === 'AES-128') data = await this.decrypt(seg, data);
      data = hls.stripImageDisguise(data);
      return !data.length || hls.isPicture(data) ? null : data; // an empty answer is no part
    } catch {
      return null;
    }
  }

  // A second copy often sits on a slow server (measured: 20 KB/s per connection, over 2 minutes for one part), so a part
  // comes in pieces, several at once.
  async copyPart(seg) {
    if (seg.range) return this.getBytes(seg.url, seg.range);
    const first = await this.copyPiece(seg.url, 0);
    const rest = [];
    for (let at = first.data.length; at < first.total; at += COPY_PIECE) {
      rest.push(this.copyPiece(seg.url, at).then((p) => {
        if (p.total !== first.total || p.data.length !== Math.min(COPY_PIECE, first.total - at)) throw new Error('The server sent another piece than asked');
        return p.data;
      }));
    }
    return Buffer.concat([first.data, ...(await Promise.all(rest))]);
  }

  /** { data, total } of one piece; the whole part when the server doesn't do ranges. At most twice `concurrency` (32 at most) at once in all. */
  async copyPiece(url, at) {
    for (let a = 0; ; a++) {
      // Twice the user's setting (at most 32): a copy's server is slow per connection, not in total (issue #93).
      while (this._copyBusy >= Math.min(32, this.concurrency * 2) && !this._stopping) await this.sleep(50);
      if (this._stopping) throw new Error('stopped');
      this._copyBusy++;
      try {
        const opts = { session: this.session, headers: net.headersFor(this.headers, this.playlistUrl, url), range: `bytes=${at}-${at + COPY_PIECE - 1}`, timeoutMs: this.timeoutMs };
        const conn = this._openConn ? await this._openConn(url, opts) : this.transport ? await this.transport.open(url, { ...opts, direct: this.transport.useDirect(url) }) : await net.open(url, opts);
        if (conn.status >= 400) { conn.abort(); throw new HttpError(conn.status); }
        const cr = /^bytes (\d+)-\d+\/(\d+)$/.exec((conn.headers && conn.headers['content-range']) || '');
        if (conn.status === 206 ? !cr || Number(cr[1]) !== at || Number(cr[2]) > 256 * 1024 * 1024 : at > 0) { conn.abort(); throw new Error('The server sent another piece than asked'); }
        const data = await readAll(conn, {
          limiter: this.limiter, taskLimiter: this.taskLimiter, timeoutMs: this.timeoutMs, stopping: () => this._stopping, maxBytes: 256 * 1024 * 1024,
          onBytes: (n) => { this.receivedBytes += n; this.sample(n); this.emitUpdate(); },
        });
        return { data, total: cr && conn.status === 206 ? Number(cr[2]) : data.length };
      } catch (err) {
        if ((err instanceof HttpError && err.fatal) || a >= 3) throw err;
      } finally {
        this._copyBusy--;
      }
      await this.backoff(a);
    }
  }

  async getBytes(url, range, maxBytes) {
    const r = range ? `bytes=${range.offset}-${range.offset + range.length - 1}` : undefined;
    if (range && this._whole && this._whole.url === url) return cut(this._whole.data, range);
    const conn = await this.open(url, { session: this.session, headers: net.headersFor(this.headers, this.playlistUrl, url), range: r, timeoutMs: this.timeoutMs });
    if (!this.httpMajor) {
      const v = conn.res && (conn.res.httpVersionMajor || Number(String(conn.res.httpVersion || conn.httpVersion || '1').split('.')[0]));
      this.httpMajor = v || 1;
    }
    if (conn.status >= 400 && conn.status < 500 && conn.status !== 429 && conn.transport === 'direct' && !this._browserOnly) {
      // Refused on NovaDM's own connection (4xx) but maybe not on the browser's: some CDNs check the connection
      // itself (owner 1.9.2: an HLS stream stopped at part 8 with 404 every time). Browser connections from here on.
      conn.abort(); this._browserOnly = true;
      return this.getBytes(url, range, maxBytes);
    }
    if (conn.status >= 400) {
      conn.abort();
      const err = new HttpError(conn.status);
      err.retryAfter = retryAfterMs(conn.headers && conn.headers['retry-after']);
      throw err;
    }
    const data = await readAll(conn, {
      limiter: this.limiter, taskLimiter: this.taskLimiter, timeoutMs: this.timeoutMs, stopping: () => this._stopping, maxBytes,
      onBytes: (n) => { this.receivedBytes += n; this.sample(n); this.emitUpdate(); },
    });
    if (!range || conn.status === 206) return data;
    // A server without ranges sent the whole file: this part is cut out of it, and the next ones too.
    this._whole = { url, data };
    return cut(data, range);
  }

  // Browser stack by default; the direct transport once more than 6 parallel fetches are wanted from
  // an HTTP/1.1 server (or always, if the user chose that).
  open(url, opts) {
    if (this._openConn) return this._openConn(url, opts);
    const t = this.transport;
    if (!t) return net.open(url, opts);
    const direct = !this._browserOnly && t.useDirect(url) && (t.mode() === 'direct' || (this.httpMajor === 1 && this.target > BROWSER_H1_CAP));
    return t.open(url, { ...opts, direct });
  }

  async decrypt(seg, data) {
    let key = this._keyCache.get(seg.key.url);
    if (!key) {
      key = await this.getBytes(seg.key.url, null, 64 * 1024); // an AES-128 key is 16 bytes
      if (key.length !== 16) throw new Error('Invalid AES-128 key length');
      this._keyCache.set(seg.key.url, key);
    }
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, hls.ivFor(seg));
    return Buffer.concat([decipher.update(data), decipher.final()]);
  }

  pumpWriter() {
    if (this._writing) return;
    this._writing = true;
    this._writerIdle = new Promise((done) => queueMicrotask(() => this.drainWriter().finally(done)));
  }

  async drainWriter() {
    try {
      while (this._ready.has(this._nextWrite) && !this._stopping) {
        const idx = this._nextWrite;
        const buf = this._ready.get(idx);
        this._ready.delete(idx);
        if (buf) await this.writeSegment(idx, buf);
        this._nextWrite++;
        this.doneSegments++;
        if (buf) this.recordedSeconds += this.segments[idx].duration || 0;
        if (Date.now() - this._lastCheckpoint >= this.checkpointMs || this.writtenBytes - this._checkpointWritten >= this.checkpointBytes) {
          await this.checkpoint();
        }
        this.emitUpdate();
      }
    } catch (err) {
      this.error = err;
      this.stop();
    } finally {
      this._writing = false;
    }
    if ((this._nextWrite >= this.totalSegments && !this.isRecording()) || this._stopping) {
      if (this._resolveWriter) { this._resolveWriter(); this._resolveWriter = null; }
    }
  }

  async writeSegment(idx, buf) {
    const seg = this.segments[idx];
    if (this._container === null) this.initContainer(buf, seg);
    if (this._container === 'ts') {
      this._tx.push(buf, seg.duration); // the playlist duration keeps the timeline continuous
      this._tx.flushSegment(); // writes this segment's MP4 fragment now
      return;
    }
    // fMP4 or raw: the header, again when it changes (after an ad or a change of scene), then the segments as they are.
    if (this._container === 'fmp4' && seg.map && mapKey(seg.map) !== this._map) {
      await this.writeOut(await this.getMap(seg.map));
      this._map = mapKey(seg.map);
    }
    await this.writeOut(buf);
  }

  initContainer(firstBuf, seg) {
    const kind = hls.sniffContainer(firstBuf);
    diagnostics.add('note', [`video download ${this.id}: stream ${seg.map ? 'fmp4 (init map)' : kind}, ${this.segments.length} segments${this.live ? ', live' : ''}${seg.key ? ', encrypted ' + seg.key.method : ''}`]);
    if (seg.map || kind === 'fmp4') { this._container = 'fmp4'; return; }
    if (kind === 'ts' && this.convertTs) {
      this._container = 'ts';
      this._tx = this.makeTx({});
      return;
    }
    this._container = 'raw'; // TS kept as .ts, or packed audio
    if (kind === 'aac' || kind === 'mp3') this._soundOnly = kind;
  }

  async getMap(map) {
    const cacheKey = mapKey(map);
    if (this._keyCache.has(cacheKey)) return this._keyCache.get(cacheKey);
    const bytes = await this.getBytes(map.url, map.range);
    this._keyCache.set(cacheKey, bytes);
    return bytes;
  }

  writeOut(buf) {
    return new Promise((resolve, reject) => {
      fs.write(this._out, buf, 0, buf.length, null, (err) => {
        if (err) return reject(err);
        this.writtenBytes += buf.length;
        resolve();
      });
    });
  }

  sample(bytes) {
    const now = Date.now();
    this._speed.push([now, bytes]);
    const cut = now - Math.max(3000, TUNE_MS);
    while (this._speed.length && this._speed[0][0] < cut) this._speed.shift();
  }

  recentSpeed(ms) {
    const cut = Date.now() - ms;
    let total = 0;
    for (const [t, b] of this._speed) if (t >= cut) total += b;
    return total / (ms / 1000);
  }

  speed() { return speedOf(this._speed); }

  backoffMs(attempt) { return Math.min(this.retryDelayMs * Math.pow(1.6, attempt), 30000); }

  async backoff(attempt) { await this.sleep(this.backoffMs(attempt)); }

  /** The note in the list ("Server problem …, trying again"); the list is told at once, nothing else may be happening. */
  setWaitNote(text) {
    if (text === this.waitNote) return;
    this.waitNote = text;
    this.emitUpdate(true);
  }

  // Waits the next step at or above `ms` (see WAIT_STEPS_MS: never more than 2 min, and the timer only ever gets one of
  // those fixed values, not a number that came from a server's Retry-After), and is cut short when the download is
  // stopped: a pause must not wait out a long retry delay.
  sleep(ms) {
    const want = Number(ms) || 0;
    const delay = WAIT_STEPS_MS.find((s) => s >= want) || WAIT_STEPS_MS[WAIT_STEPS_MS.length - 1];
    return new Promise((resolve) => {
      const wake = () => { clearTimeout(timer); this._sleepers.delete(wake); resolve(); };
      const timer = setTimeout(wake, delay);
      this._sleepers.add(wake);
    });
  }

  stop() {
    this._stopping = true;
    for (const wake of [...this._sleepers]) wake();
    clearTimeout(this._livePoll);
    if (this._resolveWriter) { this._resolveWriter(); this._resolveWriter = null; }
    if (this._resolveWorkers && this._workers === 0) { this._resolveWorkers(); this._resolveWorkers = null; }
  }

  /** Pause keeping progress. Resolves once the last write has finished and progress is saved. */
  async pause() {
    if (this.state !== 'downloading') return;
    if (this.live) {
      // A live recording can't continue later: finish it, so the file is complete and playable.
      const done = new Promise((r) => { this.once('done', r); this.once('error', r); });
      this.stopRecording();
      await Promise.race([done, this.sleep(8000)]);
      return;
    }
    this.stop();
    this.state = 'paused';
    await this._writerIdle;
    await this.checkpoint().catch(() => {});
    this.closeOut();
    this.emitUpdate(true);
  }

  async cancel() {
    this._cancelled = true;
    this.stop();
    await this._writerIdle;
    this.closeOut();
    for (const f of [this.partPath, this.metaPath, this.playlistCopyPath]) { try { fs.rmSync(f, { force: true }); } catch {} }
    this._reset();
    this.state = 'queued';
  }

  _reset() {
    this._ready.clear(); this._nextWrite = 0; this._nextFetch = 0;
    this.doneSegments = 0; this.receivedBytes = 0; this.writtenBytes = 0;
    this._container = null; this._tx = null; this._map = '';
  }

  finish() {
    try {
      if (this._container === 'ts' && this._tx) this._tx.end();
      this.closeOut();
      if (this._container === 'ts' && this._tx) this.writeLength(this._tx.at);
      const at = moveInPlace(this.partPath, this._soundOnly ? this.savePath.replace(/\.(mp4|ts)$/i, `.${this._soundOnly}`) : this.savePath); // sound alone is no video
      fs.rmSync(this.metaPath, { force: true });
      fs.rmSync(this.playlistCopyPath, { force: true });
      if (at !== this.savePath) { this.savePath = at; this.emit('renamed', at); }
    } catch (err) { this.fail(err); return; }
    this.state = 'done';
    this.emit('done');
    this.emitUpdate(true);
  }

  // The converted MP4's header says "length unknown" until now. The file is reopened because a
  // resumed download writes in append mode, which ignores positions.
  writeLength(seconds) {
    let fd = null;
    try {
      fd = fs.openSync(this.partPath, 'r+');
      const ok = writeDuration(fd, seconds);
      diagnostics.add('note', [`video download ${this.id}: ${ok ? `length ${Math.round(seconds)} s written to the file` : 'length not written (no MP4 header found)'}`]);
    } catch (e) {
      diagnostics.add('warn', [`video download ${this.id}: length not written: ${e.message}`]); // the video itself is fine
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }

  fail(err) {
    this.error = err;
    this.state = 'error';
    this.stop();
    // Keep what was written: let the last write finish, sync, then save progress.
    this._writerIdle.then(() => this.checkpoint()).catch(() => {}).finally(() => this.closeOut());
    this.emit('error', err);
    this.emitUpdate(true);
  }

  closeOut() {
    if (this._out !== null) { try { fs.closeSync(this._out); } catch {} this._out = null; }
  }

  emitUpdate(force = false) {
    const now = Date.now();
    if (!force && now - this._lastEmit < 300) return;
    this._lastEmit = now;
    this.emit('progress', this.progress());
  }

  progress() {
    const frac = this.totalSegments ? this.doneSegments / this.totalSegments : 0;
    let size = this.sizeEstimate;
    if (this.doneSegments > 4 && this.writtenBytes > 0) size = Math.round(this.writtenBytes / frac);
    return {
      id: this.id, state: this.state, size, sizeIsEstimate: this.doneSegments < this.totalSegments,
      received: this.writtenBytes, percent: this.live ? 0 : frac * 100, resumable: !this.live,
      live: this.live, recording: this.isRecording(), recordedSeconds: Math.round(this.recordedSeconds), liveGaps: this.liveGaps,
      segments: this.totalSegments, doneSegments: this.doneSegments, connections: this.state === 'downloading' ? this._workers : 0,
      speed: this.state === 'downloading' ? this.speed() : 0,
      error: this.error ? String(this.error.message || this.error) : null,
      waitNote: this.state === 'downloading' ? this.waitNote : '',
    };
  }
}


module.exports = { HlsDownload };
