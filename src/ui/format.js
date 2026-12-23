'use strict';
// Shared by the Downloads page, the downloads panel and the new tab page, so all three say the same about a download.
/* exported esc, dlState, dlLine, dlAct, fmtClock, dayName, fmtFull */
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
function fmtSize(b) {
  if (!(b >= 0)) return '';
  let i = 0; let n = b;
  while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? n : n >= 100 ? Math.round(n) : n.toFixed(n < 10 && i > 2 ? 2 : 1)} ${UNITS[i]}`;
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}
const fmtClock = (sec) => fmtDur((sec || 0) * 1000);
const hm = (t) => new Date(t).toTimeString().slice(0, 5); // 24 hours, like the schedules
const EN = 'en-GB'; // day and month names in NovaDM's own language
const sameDay = (t, u = Date.now()) => new Date(t).toDateString() === new Date(u).toDateString();
/** "13:25" today, "17 Dec, 13:25" before. */
const fmtWhen = (t) => (!t ? '' : sameDay(t) ? hm(t) : `${new Date(t).toLocaleDateString(EN, { day: 'numeric', month: 'short' })}, ${hm(t)}`);
/** "18 Dec 2026, 13:22". */
const fmtFull = (t) => (t ? `${new Date(t).toLocaleDateString(EN, { day: 'numeric', month: 'short', year: 'numeric' })}, ${hm(t)}` : '');
/** "01:00" today, "Mon 01:00" in the coming week. */
const fmtNext = (t) => (sameDay(t) ? hm(t) : `${new Date(t).toLocaleDateString(EN, { weekday: 'short' })} ${hm(t)}`);
/** "Friday 18 December" */
const longDay = (t) => new Date(t).toLocaleDateString(EN, { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '');
/** Today, Yesterday, or the date: the headings of a history list. */
function dayName(t) {
  const d = new Date(t); const now = new Date();
  const ago = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  return ago <= 0 ? 'Today' : ago === 1 ? 'Yesterday' : d.toLocaleDateString(EN, { weekday: 'long', day: 'numeric', month: 'long', year: now.getFullYear() === d.getFullYear() ? undefined : 'numeric' });
}
/** "2.42 of 3.90 GB", or only what arrived when the size isn't known. */
function fmtOf(received, size, about) {
  if (!(size > 0)) return fmtSize(received);
  const [a, unit] = fmtSize(received).split(' '); const b = fmtSize(size);
  return `${b.endsWith(' ' + unit) ? a : `${a} ${unit}`} of ${about ? 'about ' : ''}${b}`;
}

// What scans a finished file: ClamAV on Linux (when it is installed), Microsoft Defender on Windows.
const ON_LINUX = typeof navigator !== 'undefined' && /^Linux/.test(navigator.platform);
const SCANNER = ON_LINUX ? 'ClamAV' : 'Microsoft Defender';

/** The state a download is shown in: run, pause, wait, fail or done (the marks and the groups of the list). */
function dlState(d) {
  if (d.state === 'done') return d.scan === 'threat' ? 'fail' : 'done';
  return { downloading: 'run', connecting: 'run', paused: 'pause', error: 'fail' }[d.state] || 'wait';
}

/** Why a download failed: [what happened, the code or detail, the action that helps]. */
function dlFail(d) {
  const e = String(d.error || ''); const code = (/\bHTTP (\d{3})\b/.exec(e) || [])[1];
  if (d.scan === 'threat') return [`${SCANNER} found a threat`, 'It may harm your PC', 'remove'];
  if (d.errorCode === 'LINK_EXPIRED') return ['The download link expired', code ? `HTTP ${code}` : '', 'refresh'];
  if (d.errorCode === 'NO_SPACE') return ['Not enough disk space', e.replace(/^not enough disk space: n/i, 'N'), d.received > 0 ? 'retry' : 'move'];
  if (d.errorCode === 'NEEDS_FFMPEG') return ['Joining this video needs FFmpeg', 'Optional add-on', 'install'];
  if (d.errorCode === 'NEEDS_ARIA2') return ['Torrents need aria2', 'Optional add-on', 'install'];
  if (d.errorCode === 'DRM') return ['Protected by the site', 'Can’t be downloaded', 'remove'];
  if (code === '404' || code === '410') return ['The file is no longer at this address', e.replace(/^.*?(HTTP)/, '$1'), 'retry'];
  if (/stall|no data|timed? ?out/i.test(e)) return ['The connection stalled', e, 'retry'];
  return [e || 'Something went wrong', '', 'retry'];
}

/** The button on a download's row: [action, icon, label]. */
function dlAct(d) {
  if (d.recording) return ['stop', 'max', 'Stop'];
  const s = dlState(d);
  if (s === 'run') return ['pause', 'pause', 'Pause'];
  if (s === 'done') return ['folder', 'folder', 'Folder'];
  if (s !== 'fail') return ['resume', 'resume', 'Resume'];
  return { retry: ['resume', 'retry', 'Retry'], refresh: ['refresh', 'retry', 'Refresh…'], move: ['move', 'folder', 'Folder…'], install: ['install', 'download', 'Install…'], remove: ['remove', 'close', 'Remove'] }[dlFail(d)[2]];
}

const CHECKED = { ok: 'checksum matches', mismatch: 'the checksum does NOT match', checking: 'checking the checksum', error: 'the checksum could not be checked' };
const SCANNED = { scanning: `scanning with ${SCANNER}`, clean: 'no threats found', error: 'the scan did not finish', unavailable: ON_LINUX ? 'not scanned, ClamAV is not installed' : 'not scanned, Microsoft Defender is turned off' };

/** The second line of a download, as plain text. `queues` come from downloads.queues; `short` is for the panel. */
function dlLine(d, queues = [], short = false) {
  const of = fmtOf(d.received, d.size, d.sizeIsEstimate);
  const left = d.speed > 0 && d.size > 0 ? `${fmtDur(((d.size - d.received) / d.speed) * 1000)} left` : '';
  const parts = d.segments && !(d.size > 0) ? `part ${d.doneSegments || 0} of ${d.segments}` : '';
  const line = (...a) => a.filter(Boolean).join(', ');
  switch (dlState(d)) {
    case 'run': {
      if (d.phase === 'metadata') return 'Getting the torrent’s details from other computers';
      if (d.phase === 'choosing') return 'Waiting for you to choose the files';
      if (d.kind === 'convert') return `Converting ${d.from || ''}`;
      if (d.joining) return 'Joining picture and sound with FFmpeg';
      if (d.recording) return line('Recording', fmtClock(d.recordedSeconds), fmtSize(d.received), d.speed > 0 && `${fmtSize(d.speed)}/s`);
      const conns = !short && d.connections ? `${d.connections} ${d.kind === 'torrent' ? 'peer' : 'connection'}${d.connections === 1 ? '' : 's'}` : '';
      return line(d.speed > 0 ? `${fmtSize(d.speed)}/s` : d.state === 'connecting' ? 'Connecting' : 'Downloading', conns, left, of, parts, d.waitNote);
    }
    case 'pause': return line('Paused', of, parts);
    case 'fail': return line(...dlFail(d).slice(0, short ? 1 : 2));
    case 'wait': {
      const q = queues.find((x) => x.id === (d.queue || 'main'));
      const why = d.state !== 'scheduled' ? 'Waiting for its turn' : `Waiting for ${q ? q.name : 'its queue'}${q && q.next ? `, ${fmtNext(q.next)}` : ''}`;
      return line(why, !short && (d.received > 0 ? of : d.size > 0 && fmtSize(d.size)));
    }
    default: {
      if (d.seeding) return line(`Seeding, ${fmtSize(d.uploadSpeed || 0)}/s up`, `ratio ${(d.ratio || 0).toFixed(2)}`, !short && fmtSize(d.size));
      const unpack = { extracting: 'unpacking', done: `unpacked to ${String(d.extractedTo || '').split(/[\\/]/).pop()}`, error: `could not be unpacked${d.extractError ? `: ${String(d.extractError).slice(0, 100)}` : ''}` }[d.extract];
      return line(`Finished ${fmtWhen(d.completedAt)}`, d.live && `recorded ${fmtClock(d.recordedSeconds)}`, d.optimizing && 'getting it ready for playback', CHECKED[d.verify], SCANNED[d.scan], unpack, !short && fmtSize(d.size));
    }
  }
}

if (typeof module !== 'undefined') module.exports = { fmtSize, fmtOf, fmtDur, dlState, dlFail, dlAct, dlLine };
