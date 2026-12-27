'use strict';
// The Downloads page: every file with what it's doing, in groups; the ones that need attention right after the running
// ones. A file's properties open under the list. Queues and schedules are in queues.js.
/* global showQueues */
const api = window.novadmInternal;
const $ = (id) => document.getElementById(id);

let items = [];
let queueInfo = { queues: [{ id: 'main', name: 'Main' }], afterAllDone: 'nothing' };
const state = { show: 'all', type: '', q: '' };
const ticked = new Set();
const rows = new Map(); // id -> row (kept and updated, so the focus and a click in progress survive)
let current = ''; // the file the arrow keys are on
let det = null; // { id, hash, limit } while the properties are open

const SHOW = [['all', 'All downloads', () => true], ['run', 'Running'], ['wait', 'Waiting'], ['fail', 'Needs attention'], ['done', 'Finished']];
const GROUPS = [['run', 'Running'], ['fail', 'Needs attention'], ['wait', 'Waiting'], ['done', 'Finished']];
const TYPES = { video: 'Videos', music: 'Music', images: 'Images', documents: 'Documents', archives: 'Archives', programs: 'Programs', other: 'Other' };
const groupOf = (d) => { const s = dlState(d); return s === 'pause' ? 'wait' : s; };
const find = (id) => items.find((d) => d.id === id);
const inShow = (d, key) => (key === 'all' ? true : key.startsWith('q:') ? (d.queue || 'main') === key.slice(2) : groupOf(d) === key);

function shown() {
  const q = state.q.toLowerCase();
  return items.filter((d) => inShow(d, state.show) && (!state.type || (d.category || 'other') === state.type) && (!q || d.name.toLowerCase().includes(q)));
}

const ctx = {
  call: (m, a) => api.call(m, a),
  get queues() { return queueInfo.queues; },
  refresh: askRefresh, remove: askDelete, properties: (d) => openDetails(d.id),
  say: (title, text) => dialogBox(esc(title), esc(text), [['OK', 'pri']]),
};

// ---- the side list ----
function drawNav() {
  const nav = $('nav');
  const keep = nav.contains(document.activeElement) && document.activeElement.dataset.k;
  nav.innerHTML = '';
  const item = (key, label, n, ic) => {
    const b = make('button', `si${state.show === key ? ' on' : ''}`, `${ic ? icon(ic, 14) : ''}<span class="cut">${esc(label)}</span>${n ? `<span class="n">${n}</span>` : ''}`);
    b.dataset.k = key; b.setAttribute('aria-pressed', String(state.show === key));
    nav.append(b);
    return b;
  };
  for (const [key, label] of SHOW) item(key, label, items.filter((d) => inShow(d, key)).length).onclick = () => show(key);
  nav.append(make('div', 'sh', 'Queues'));
  for (const q of queueInfo.queues) item(`q:${q.id}`, q.name, items.filter((d) => inShow(d, `q:${q.id}`)).length).onclick = () => show(`q:${q.id}`);
  const all = item('queues', 'Queues and schedules', 0, 'queue'); all.removeAttribute('aria-pressed'); all.onclick = () => goTo('queues');
  if (keep) { const b = nav.querySelector(`[data-k="${CSS.escape(keep)}"]`); if (b) b.focus(); }
}
function show(key) { state.show = key; draw(); }
arrowKeys($('nav'), '.si');

// ---- the list ----
function makeRow(d) {
  const el = make('div', 'r', `<input type="checkbox" tabindex="-1">${icon(d.category === 'video' ? 'video' : 'file', 18)}<span class="nm cut"><b class="cut"></b><small class="cut"></small></span><span class="bar"></span><span class="pc"></span>`);
  el.setAttribute('role', 'listitem');
  el.dataset.id = d.id;
  el.querySelector('input').onclick = (e) => { e.stopPropagation(); tick(d.id, e.target.checked); };
  el.querySelector('.nm b').onclick = (e) => { if (e.detail > 1) return; const x = find(d.id); if (x && x.state === 'done') ctx.call('downloads.openFile', { id: d.id }); };
  // The row opens the file too; the name opened it on its first click (AU-15).
  el.ondblclick = (e) => { const x = find(d.id); if (x && x.state === 'done' && !e.target.closest('button, input, .nm b')) ctx.call('downloads.openFile', { id: d.id }); };
  el.oncontextmenu = (e) => { e.preventDefault(); focusRow(d.id); popMenu({ x: e.clientX, y: e.clientY }, dlMenu(find(d.id), ctx), 290); };
  el.onfocus = () => { if (current !== d.id) { current = d.id; for (const [id, r] of rows) r.tabIndex = id === current ? 0 : -1; if (det && det.id !== d.id) openDetails(d.id); } };
  return el;
}
function updateRow(el, d) {
  const s = dlState(d); const line = dlLine(d, queueInfo.queues); const busy = s === 'run' || s === 'pause';
  el.className = `r ${s}${ticked.has(d.id) ? ' picked' : ''}`;
  const [box, name, small] = [el.querySelector('input'), el.querySelector('.nm b'), el.querySelector('small')];
  box.checked = ticked.has(d.id); box.setAttribute('aria-label', `Tick ${d.name}`);
  if (name.textContent !== d.name) { name.textContent = d.name; name.title = d.savePath; }
  if (small.textContent !== line) { small.textContent = line; small.title = line; }
  el.querySelector('.bar').innerHTML = busy ? `<span class="pb ${s}"><i style="--p:${Math.min(100, d.percent || 0)}%"></i></span>` : '';
  el.querySelector('.pc').innerHTML = busy ? `${Math.floor(d.percent || 0)}%` : mark(s);
  const want = dlAct(d).join();
  if (el.dataset.act !== want) {
    el.dataset.act = want;
    const had = el.contains(document.activeElement) && document.activeElement.matches('button');
    for (const b of el.querySelectorAll('button')) b.remove();
    const act = actButton(d, ctx); act.onclick = (e) => { e.stopPropagation(); runAct(act.dataset.act, find(d.id), ctx); };
    const more = iconButton(`More for ${d.name}`, 'more', 16, (e) => { e.stopPropagation(); popMenu(more, dlMenu(find(d.id), ctx), 290); });
    act.tabIndex = more.tabIndex = -1; more.setAttribute('aria-haspopup', 'menu');
    el.append(act, more);
    if (had) act.focus({ preventScroll: true });
  }
  el.setAttribute('aria-label', `${d.name}. ${line}. ${dlAct(d)[2]}: Enter`);
}
function drawList() {
  const list = $('list'); const vis = shown();
  const had = document.activeElement && document.activeElement.closest('.r') ? document.activeElement : null;
  const visible = new Set(vis.map((d) => d.id));
  for (const [id, el] of rows) if (!visible.has(id)) { el.remove(); rows.delete(id); }
  if (!vis.some((d) => d.id === current)) current = '';
  const want = [];
  const order = GROUPS.map(([key, title]) => [key, title, vis.filter((d) => groupOf(d) === key)]).filter(([, , l]) => l.length);
  if (!current && order.length) current = order[0][2][0].id;
  for (const [key, title, files] of order) {
    let box = list.querySelector(`[data-group="${key}"]`);
    if (!box) { box = make('section', '', `<h3>${title}</h3><div class="card" role="list" aria-label="${title}"></div>`); box.dataset.group = key; }
    want.push(box);
    const card = box.lastChild;
    files.forEach((d, i) => {
      let el = rows.get(d.id);
      if (!el) { el = makeRow(d); rows.set(d.id, el); }
      updateRow(el, d);
      el.tabIndex = d.id === current ? 0 : -1;
      if (card.children[i] !== el) card.insertBefore(el, card.children[i] || null);
    });
  }
  if (!want.length) want.push(make('p', 'q empty', state.q ? `No file here matches “${esc(state.q)}”.` : 'No files here.'));
  want.forEach((box, i) => { if (list.children[i] !== box) list.insertBefore(box, list.children[i] || null); });
  while (list.children.length > want.length) list.lastChild.remove();
  if (had && had.isConnected && document.activeElement !== had) had.focus({ preventScroll: true }); // it moved to another group
}
function draw() {
  for (const id of [...ticked]) if (!find(id)) ticked.delete(id);
  const none = !items.length;
  for (const e of document.querySelectorAll('.zero')) e.hidden = !none;
  for (const e of document.querySelectorAll('.some')) e.hidden = none;
  const paste = $('paste'); const home = none ? $('pasteHere') : $('bulk').parentNode;
  if (paste.parentNode !== home) { const typing = document.activeElement === $('addUrl'); if (none) home.append(paste); else $('bulk').after(paste); if (typing) $('addUrl').focus(); $('addUrl').placeholder = none ? 'Links, a pattern like img[001-100].jpg, a magnet link or a copied cURL command' : 'Paste links, a pattern like img[001-100].jpg, a magnet link or a copied cURL command'; }
  const run = items.filter((d) => dlState(d) === 'run');
  const speed = run.reduce((s, d) => s + (d.speed || 0), 0); const conns = run.reduce((s, d) => s + (d.connections || 0), 0);
  $('summary').innerHTML = speed > 0 ? `<b class="n">${fmtSize(speed).split(' ')[0]}</b> ${fmtSize(speed).split(' ')[1]}/s${conns ? ` over ${conns} connection${conns === 1 ? '' : 's'}` : ''}` : '';
  const types = Object.keys(TYPES).filter((t) => items.some((d) => (d.category || 'other') === t));
  if ($('type').dataset.has !== types.join()) { $('type').dataset.has = types.join(); $('type').replaceChildren(new Option('All types', ''), ...types.map((t) => new Option(TYPES[t], t))); if (state.type && !types.includes(state.type)) state.type = ''; $('type').value = state.type; }
  $('bulk').hidden = !ticked.size; if (!none) paste.hidden = !!ticked.size;
  $('bulkCount').textContent = `${ticked.size} file${ticked.size === 1 ? '' : 's'} ticked`;
  drawNav();
  drawList();
}
function tick(id, on) { if (on) ticked.add(id); else ticked.delete(id); draw(); }
function focusRow(id) { const r = rows.get(id); if (r) r.focus(); }

// Keys on the list: arrows move, Space ticks, Enter does what the row's button says, Shift+F10 opens the menu.
$('list').addEventListener('keydown', (e) => {
  const row = e.target.closest('.r'); if (!row) return;
  const d = find(row.dataset.id); if (!d) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('button')) return; // the button does its own thing
  const act = { ' ': () => tick(d.id, !ticked.has(d.id)), Enter: () => (e.altKey ? toggleDetails(d.id) : runAct(dlAct(d)[0], d, ctx)), Delete: () => askDelete(ticked.size ? tickedFiles() : [d]), F10: () => popMenu(row.querySelector('.icb'), dlMenu(d, ctx), 290), ContextMenu: () => popMenu(row.querySelector('.icb'), dlMenu(d, ctx), 290) }[e.key];
  if (!act || (e.key === 'F10' && !e.shiftKey)) return;
  e.preventDefault(); act();
});
arrowKeys($('list'), '.r');
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input:not([type=checkbox]), select') || document.querySelector('dialog') || $('files').hidden) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); for (const d of shown()) ticked.add(d.id); draw(); }
  if (e.key === 'Escape') { if (det) closeDetails(); else if (ticked.size) { ticked.clear(); draw(); } }
});

// ---- properties, under the list ----
const midCut = (u) => { try { const x = new URL(u); const p = x.pathname.split('/').filter(Boolean); return x.host ? `${x.host}/${p.length > 1 ? '…/' : ''}${p.length ? decodeURIComponent(p[p.length - 1]) : ''}` : u; } catch { return u; } };
const whole = (u) => String(u).replace(/^https?:\/\//, '').replace(/\/$/, '');
function toggleDetails(id) { if (det && det.id === id) closeDetails(); else openDetails(id); }
async function openDetails(id) { if (!det || det.id !== id) det = { id, hash: {} }; await drawDetails(); focusRowInView(id); }
function focusRowInView(id) { const r = rows.get(id); if (r) r.scrollIntoView({ block: 'nearest' }); }
function closeDetails() { const id = det && det.id; const inside = $('det').contains(document.activeElement); det = null; $('det').hidden = true; if (inside && id) focusRow(id); }
async function drawDetails() {
  const id = det && det.id;
  const p = id && await api.call('downloads.properties', { id }); const d = id && find(id);
  if (!det || det.id !== id) return;
  if (!p || !d) return closeDetails();
  const box = $('det'); const s = dlState(d); const done = p.state === 'done';
  const at = box.contains(document.activeElement) && document.activeElement.dataset.k;
  const top = box.scrollTop;
  box.hidden = false; box.replaceChildren();
  const link = (label, k, fn) => { const b = make('button', 'lnk', label); b.dataset.k = k; b.onclick = () => fn(b); return b; };
  const row = (k, v, ...more) => { const r = make('div', '', `<dt>${k}</dt><dd></dd>`); r.lastChild.append(...[v, ...more].flatMap((x, i) => (i ? [' ', x] : [x])).filter((x) => x !== '')); return r; };
  const say = (text, title) => { const e = make('span', '', esc(text)); if (title) e.title = title; return e; };
  const col = (...r) => { const l = make('dl'); l.append(...r.filter(Boolean)); return l; };
  const size = (n) => say(fmtSize(n), `${Math.round(n).toLocaleString('en')} bytes`);

  const head = make('div', 'dh', `${mark(s)}<b class="cut" title="${esc(p.savePath)}">${esc(p.name)}</b>`); const right = make('span', 'r-end');
  const act = dlAct(d); if (act[0] !== 'folder') { const b = actButton(d, ctx); b.dataset.k = 'act'; right.append(b); }
  const fold = button('Show in folder', '', 'folder', () => ctx.call('downloads.showInFolder', { id })); fold.dataset.k = 'folder';
  const shut = button('Close', 'bare', '', closeDetails); shut.dataset.k = 'close'; right.append(fold, shut); head.append(right);

  const status = done ? 'Finished' : s === 'run' ? `${p.state === 'connecting' ? 'Connecting' : 'Downloading'}, ${Math.floor(d.percent || 0)}%` : s === 'pause' ? `Paused, ${Math.floor(d.percent || 0)}%` : s === 'fail' ? dlFail(d).slice(0, 2).filter(Boolean).join(', ') : 'Waiting';
  const limit = row('Speed limit', '');
  if (det.limit) { const l = limitPick(p.speedLimitKBps || 0, async (v, final) => { if (!final) return; await api.call('downloads.setSpeedLimit', { id, kbps: v }); det.limit = false; drawDetails(); }); l.firstChild.dataset.k = 'limit'; limit.lastChild.append(l); }
  else limit.lastChild.append(p.speedLimitKBps ? `${fmtSize(p.speedLimitKBps * 1024)}/s` : 'None', ' ', link('Set', 'limit', () => { det.limit = true; drawDetails(); }));
  const check = !p.expectedHash ? 'None given' : CHECKED[p.verify] ? CHECKED[p.verify][0].toUpperCase() + CHECKED[p.verify].slice(1) : 'When the download finishes';
  const when = done ? p.completedAt : p.modifiedAt;
  const copy = (u, page) => link('Copy', page ? 'copyPage' : 'copy', (b) => { ctx.call('downloads.copyLink', { id, which: page ? 'page' : '' }); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1200); });
  const hash = (algo, name) => row(name, det.hash[algo] ? make('span', 'hash', esc(det.hash[algo])) : link('Calculate', algo, async (b) => { b.textContent = 'Calculating…'; const mine = det; try { mine.hash[algo] = (await api.call('downloads.checksum', { id, algo })).hash; } catch { mine.hash[algo] = 'The file couldn’t be read'; } drawDetails(); }));

  const cols = make('div', 'cols');
  cols.append(
    col(row('Status', status), row('Size', p.size > 0 ? size(p.size) : 'Unknown'), row('Downloaded', size(p.received)), row('Average speed', p.avgSpeed ? `${fmtSize(p.avgSpeed)}/s` : 'Not known yet'), row('Active time', p.activeMs ? fmtDur(p.activeMs) : 'None yet'),
      p.meta && p.meta.duration ? row('Duration', fmtClock(p.meta.duration)) : null, p.meta && p.meta.width ? row('Resolution', `${p.meta.width} × ${p.meta.height}`) : null),
    col(row('Can resume', p.resumable === false ? 'No, the server doesn’t support it' : p.resumable ? 'Yes' : 'Unknown until it starts'), !done && !p.native ? limit : null, row('Checksum check', say(check, p.expectedHash)), row('Date added', fmtFull(p.addedAt)), row(done ? 'Finished' : 'Last written', when ? fmtWhen(when) : 'Not yet'),
      p.segments ? row('Parts', `${p.doneSegments || 0} of ${p.segments}`) : null, p.directConnections ? row('Connections', `${p.connections}, ${p.directConnections} of them direct`) : null, p.kind === 'hls' ? row('Stream', p.convertTs ? 'Saved as MP4' : 'Saved as received') : null),
    col(row('Saved to', say(p.folder || '', p.savePath), link('Open', 'open', () => ctx.call('downloads.showInFolder', { id }))),
      row('Download page', p.pageUrl ? say(whole(p.pageUrl), p.pageUrl) : 'None', p.pageUrl ? link('Open', 'page', () => ctx.call('downloads.openPage', { id })) : ''),
      row('Download link', p.sourceUrl ? say(midCut(p.sourceUrl), p.sourceUrl) : 'None', p.sourceUrl ? copy(p.sourceUrl) : ''),
      row('Mirrors', p.mirrors.length ? say(p.mirrors.map(midCut).join(', '), p.mirrors.join('\n')) : 'None'),
      ...(done ? [hash('md5', 'MD5'), hash('sha256', 'SHA-256')] : [row('MD5, SHA-256', 'Available when the download has finished')]),
      p.infoHash ? row('Info hash', make('span', 'hash', esc(p.infoHash))) : null,
      p.btFiles && p.btFiles.length > 1 ? row('Files', make('span', '', p.btFiles.map((f, i) => `${!p.selectFiles || p.selectFiles.split(',').includes(String(i + 1)) ? mark('done') : '<i class="q">not chosen:</i>'} ${esc(f.path)}, ${fmtSize(f.length)}`).join('<br>'))) : null,
      p.native ? row('Handled by', 'The browser. This kind of link can’t be fetched again, so it can’t resume after NovaDM closes.') : null,
      p.incognito ? row('Private', 'From a private tab. Not kept in the list after NovaDM closes.') : null));
  box.append(head, make('span', `track ${s}`, p.parts.map((x) => `<i style="--p:${x}%"></i>`).join('')), cols);
  box.scrollTop = top;
  if (at) { const b = box.querySelector(`[data-k="${at}"]`); if (b) b.focus({ preventScroll: true }); }
}
// F6 (main.js): between the list and the open details. False when there is nowhere to go.
window.nextArea = () => {
  if (!det || $('files').hidden) return false;
  if ($('det').contains(document.activeElement)) focusRow(det.id); else $('det').querySelector('button').focus();
  return true;
};

// ---- questions ----
function askRefresh(d) {
  const body = make('div', '', `<p>Continue <b>${esc(d.name)}</b> from a new link. What was already downloaded is kept.</p>`);
  const err = make('p', 'bad'); err.hidden = true; err.setAttribute('role', 'alert');
  const fail = (t) => { err.textContent = t; err.hidden = false; return false; };
  if (d.pageUrl) {
    body.append(make('p', '', 'Open the page and start the download (or play the video) there again. NovaDM picks up the new link and continues.'));
    const acts = make('p'); acts.append(button('Open download page', 'pri', 'globe', async () => { const r = await api.call('downloads.refreshFromPage', { id: d.id }); if (r && r.ok) box.close(); else fail((r && r.error) || 'The page couldn’t be opened.'); })); body.append(acts);
  }
  const url = make('input', 'inp'); url.placeholder = 'https://'; url.spellcheck = false; url.style.cssText = 'width:100%;margin-top:8px'; url.setAttribute('aria-label', 'New link');
  body.append(make('p', '', d.pageUrl ? 'Or paste a new link to the same file:' : 'Paste a new link to the same file:'), url, err);
  const use = async () => { err.hidden = true; const r = await api.call('downloads.refreshLink', { id: d.id, url: url.value.trim() }); return r && r.ok ? true : fail((r && r.error) || 'That link didn’t work.'); };
  const box = dialogBox('Refresh link', body, [['Cancel'], ['Use this link', d.pageUrl ? '' : 'pri', use]]);
  url.onkeydown = async (e) => { if (e.key === 'Enter' && await use()) box.close(); };
}
function askDelete(list) {
  if (!list.length) return;
  const done = list.some((d) => d.state === 'done');
  dialogBox(list.length === 1 ? 'Delete this download?' : `Delete ${list.length} downloads?`,
    `${list.length === 1 ? `<b>${esc(list[0].name)}</b><br>` : ''}${done ? 'The file will be deleted from your computer.' : 'The partly downloaded data will be deleted.'} This can’t be undone.`,
    [['Cancel'], ['Delete', 'stop', () => { for (const d of list) { api.call('downloads.cancel', { id: d.id, deleteFile: true }); ticked.delete(d.id); } }]]);
}

// ---- buttons ----
$('resumeAll').onclick = () => api.call('downloads.resumeAll');
$('pauseAll').onclick = () => api.call('downloads.pauseAll');
const openTorrent = async () => { const r = await api.call('downloads.openTorrent'); if (r && r.error) ctx.say('The torrent couldn’t be opened', r.error); };
const importFile = async () => { const r = await api.call('downloads.import'); if (r && r.ok) ctx.say('Imported', `${r.added} downloads added (${r.skipped} already here), ${r.settings} settings changed.`); else if (r && r.error) ctx.say('The file couldn’t be imported', r.error); };
const exportFile = async () => { const r = await api.call('downloads.export'); if (r && r.ok) ctx.say('Exported', `${r.downloads} downloads and your settings were saved. Passwords, keys and cookies are not in the file.`); else if (r && r.error) ctx.say('The file couldn’t be saved', r.error); };
$('openTorrent').onclick = openTorrent; $('importBtn').onclick = importFile;
$('more').onclick = () => popMenu($('more'), [['folder', 'Open folder', '', () => api.call('downloads.openFolder')], ['file', 'Open torrent…', '', openTorrent], '-', ['back', 'Import…', '', importFile], ['forward', 'Export…', '', exportFile], '-', ['close', 'Clear finished from the list', '', () => api.call('downloads.clearCompleted')]], 230);
$('type').onchange = () => { state.type = $('type').value; draw(); };
$('q').oninput = () => { state.q = $('q').value; draw(); };
$('q').onkeydown = (e) => { if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); focusRow(current); } };
$('afterAllDone').onchange = () => api.call('downloads.setAfterAllDone', { action: $('afterAllDone').value });
async function addUrl() {
  const url = $('addUrl').value.trim();
  if (!url) return $('addUrl').focus();
  const r = await api.call('downloads.addUrl', { url });
  const ok = r && r.ok;
  if (ok) $('addUrl').value = '';
  $('addErr').textContent = ok ? '' : (r && r.error) || 'Enter a link that starts with http:// or https://'; $('addErr').hidden = !!ok;
}
$('addBtn').onclick = addUrl;
$('addUrl').onkeydown = (e) => { if (e.key === 'Enter') addUrl(); };
$('addUrl').oninput = () => { $('addErr').hidden = true; };
const tickedFiles = () => items.filter((d) => ticked.has(d.id));
$('bResume').onclick = () => { for (const d of tickedFiles()) if (d.state !== 'done') api.call('downloads.resume', { id: d.id }); };
$('bPause').onclick = () => { for (const d of tickedFiles()) api.call('downloads.pause', { id: d.id }); };
// Only finished downloads leave the list; unfinished ones stay ticked, and the user is told why.
$('bRemove').onclick = () => {
  const left = [];
  for (const d of tickedFiles()) if (d.state === 'done') { api.call('downloads.remove', { id: d.id }); ticked.delete(d.id); } else left.push(d);
  draw();
  if (left.length) ctx.say(left.length === 1 ? '1 download isn’t finished' : `${left.length} downloads aren’t finished`, `Only finished downloads can be removed from the list. To remove ${left.length === 1 ? 'this one' : 'these'}, use Delete files: it stops the download and deletes the partly downloaded data.`);
};
$('bDelete').onclick = () => askDelete(tickedFiles());
$('bNone').onclick = () => { ticked.clear(); draw(); };

// ---- data ----
async function loadQueues() {
  try { queueInfo = await api.call('downloads.queues'); } catch {}
  if (!$('afterAllDone').contains(document.activeElement)) $('afterAllDone').value = queueInfo.afterAllDone || 'nothing';
}
async function loadSpace() {
  const r = await api.call('downloads.freeSpace', {});
  $('where').textContent = r.dir; $('where').title = r.dir;
  if (r.free) $('free').innerHTML = `${fmtSize(r.free)} free`;
}
// The details follow at most about once a second; the last change always gets there. Not while text in them is selected, to copy it.
let detTimer = 0;
function followDetails() {
  if (detTimer) return;
  detTimer = setTimeout(() => {
    detTimer = 0;
    const s = getSelection();
    if (det && !s.isCollapsed && $('det').contains(s.anchorNode)) return followDetails();
    redraw(() => { if (det && !det.limit) drawDetails(); });
  }, 900);
}
function apply(data) {
  items = data.list || [];
  redraw(draw);
  if (det && !det.limit) followDetails();
}
/** The list ('') or the queues page ('queues'), each with its own address, so Back works. */
function goTo(section) {
  history.pushState(null, '', ownUrl('downloads.html', section));
  route();
}
function route() {
  const at = new URLSearchParams(location.search);
  const queues = at.get('section') === 'queues';
  $('queues').hidden = !queues; $('files').hidden = queues;
  if (queues) showQueues(); else draw();
  // The toolbar panel's menu: "Properties", "Refresh link" and "Delete" open here, on that file.
  for (const [key, fn] of [['properties', (d) => { openDetails(d.id); focusRow(d.id); }], ['refresh', askRefresh], ['delete', (d) => askDelete([d])]]) { const d = find(at.get(key)); if (d) { history.replaceState(null, '', ownUrl('downloads.html')); fn(d); } }
}
window.addEventListener('popstate', route);

Promise.all([api.call('downloads.list'), loadQueues(), loadSpace()]).then(([data]) => {
  items = data.list || [];
  route();
  api.on('downloads', apply);
  if (!items.length && !$('files').hidden) $('addUrl').focus();
});
setInterval(async () => { await loadQueues(); loadSpace(); if (!$('files').hidden) draw(); }, 15000);
