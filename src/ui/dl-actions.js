'use strict';
// What can be done with a download: the row's button and its menu, the same on the Downloads page and in the panel.
// `ctx` is the page: { call, queues, remove(list), refresh(d), properties(d), say(title, text) }.
/* exported runAct, actButton, dlMenu */
const ARCHIVE = /\.(zip|7z|rar|tar|tgz|tbz2|txz|tar\.gz|tar\.bz2|tar\.xz|tar\.zst|cab|iso)$/i;

function runAct(act, d, ctx) {
  const on = (m, more) => ctx.call(`downloads.${m}`, { id: d.id, ...more });
  switch (act) {
    case 'stop': return on('stopRecording');
    case 'pause': return on('pause');
    case 'folder': return on('showInFolder');
    case 'refresh': return ctx.refresh(d);
    case 'move': return on('changeFolder');
    case 'install': return ctx.call('downloads.openAddons');
    case 'remove': return d.state === 'done' && d.scan !== 'threat' ? on('remove') : ctx.remove([d]);
    default: return on('resume');
  }
}

function actButton(d, ctx) {
  const [act, ic, label] = dlAct(d);
  const b = button(label, '', ic, (e) => { e.stopPropagation(); runAct(b.dataset.act, d, ctx); });
  b.dataset.act = act;
  return b;
}

function dlMenu(d, ctx) {
  const on = (m, more) => () => ctx.call(`downloads.${m}`, { id: d.id, ...more });
  const done = d.state === 'done';
  const convert = (label, action) => ['sound', label, '', async () => {
    const r = await ctx.call('downloads.convert', { id: d.id, action });
    if (r && !r.ok) ctx.say('This needs something first', r.code === 'NEEDS_FFMPEG' ? 'Install FFmpeg in Settings, Add-ons, then try again.' : r.error);
  }];
  const items = [];
  if (done && d.scan !== 'threat') items.push(['file', 'Open', '', on('openFile')]);
  items.push(['folder', 'Show in folder', '', on('showInFolder')], ['info', 'Properties', 'Alt+Enter', () => ctx.properties(d)], '-', ['file', 'Copy download link', '', on('copyLink')]);
  if (d.pageUrl) items.push(['file', 'Copy page link', '', on('copyLink', { which: 'page' })], ['globe', 'Open download page', '', on('openPage')]);
  if (!done && !d.native && !['convert', 'torrent', 'merge'].includes(d.kind)) items.push(['retry', 'Refresh link, if it has expired…', '', () => ctx.refresh(d)]);
  items.push('-');
  if (!done && ctx.queues.length > 1) for (const q of ctx.queues) if (q.id !== (d.queue || 'main')) items.push(['queue', `Move to queue “${esc(q.name)}”`, '', on('setQueue', { queue: q.id })]);
  if (d.seeding) items.push(['close', 'Stop seeding', '', on('stopSeeding')]);
  if (done && ARCHIVE.test(d.name)) items.push(['folder', 'Extract here', '', on('extract')]);
  if (done && d.category === 'video') items.push(convert('Save sound only (.m4a)', 'audio'));
  if (done && ['video', 'music'].includes(d.category)) items.push(convert('Convert sound to MP3', 'mp3'));
  if (done && d.category === 'video') items.push(convert('Repair video', 'repair'));
  if (d.kind !== 'convert') items.push(['download', 'Download again', '', on('redownload')]);
  items.push('-');
  if (done) items.push(['close', 'Remove from list', '', on('remove')]);
  items.push(['trash', done ? 'Delete file…' : 'Cancel and delete', 'Del', () => ctx.remove([d]), 'red']);
  return items;
}
