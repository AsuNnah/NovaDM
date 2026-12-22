'use strict';
// Bookmarks page (novadm://bookmarks, Ctrl+Shift+O): the folders at the side, what is in the open one beside them;
// open, rename, new folder, drag to move (onto a folder at the side too), delete; import, export; bookmarks bar on or off.
const bridge = window.novadmInternal;
const $ = (id) => document.getElementById(id);
let state = { nodes: [], showBar: false };
let editing = null;
let pendingEdit = null; // a new folder: its name is typed as soon as it shows
let drag = null; // id of the node being dragged
let at = 'bar'; // the folder that is open
const sel = new Set(); // ticked nodes (check boxes)
let lastTick = null; // the last box ticked, for Shift+click ranges
let order = []; // node ids in the order they are shown

const kids = (parent) => state.nodes.filter((n) => n.parent === parent);
const byId = (id) => state.nodes.find((n) => n.id === id);
const count = (id) => kids(id).reduce((c, n) => c + (n.type === 'folder' ? count(n.id) : 1), 0);
const ROOTS = { bar: 'Bookmarks bar', other: 'Other bookmarks' };
const nameOf = (id) => ROOTS[id] || byId(id).title;
const items = (n) => `${n} bookmark${n === 1 ? '' : 's'}`;
const pathOf = (n) => { const out = []; for (let p = byId(n.parent); p; p = byId(p.parent)) out.unshift(p.title); return out.join(' › '); };

async function refresh() {
  state = await bridge.call('bookmarks.state');
  const s = await bridge.getSettings();
  $('showBar').checked = s.showBookmarksBar !== false;
  render();
}

function say(text, bad) { const m = $('msg'); m.textContent = text; m.className = bad ? 'bad' : 'q'; m.hidden = !text; }

const below = (id) => kids(id).flatMap((n) => [n.id, ...(n.type === 'folder' ? below(n.id) : [])]); // everything inside a folder
const search = () => $('q').value.trim().toLowerCase();
const hits = () => state.nodes.filter((n) => n.type === 'url' && (n.title + ' ' + n.url).toLowerCase().includes(search())).map((n) => n.id);
// Select all / none / invert act on what the search shows, or on the open folder.
const scope = () => (search() ? hits() : kids(at).map((n) => n.id));

function tick(n, on, shift) {
  let ids = [n.id, ...(n.type === 'folder' ? below(n.id) : [])];
  const a = order.indexOf(lastTick);
  const b = order.indexOf(n.id);
  if (shift && a !== -1 && b !== -1) ids = order.slice(Math.min(a, b), Math.max(a, b) + 1);
  for (const id of ids) { if (on) sel.add(id); else sel.delete(id); }
  lastTick = n.id;
  keepScroll(render);
}
function keepScroll(fn) { const y = window.scrollY; fn(); window.scrollTo(0, y); }

// Dragging near the top or bottom edge scrolls the page, so a bookmark can be dropped on a place that is out of
// sight (the browser's own scrolling during a drag did not happen here). Stops when the drag ends or leaves the window.
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const edge = { y: 0, at: 0, timer: 0 };
function edgeStop() { clearInterval(edge.timer); edge.timer = 0; }
document.addEventListener('dragover', (e) => {
  if (drag == null) return;
  edge.y = e.clientY; edge.at = performance.now();
  if (edge.timer) return;
  edge.timer = setInterval(() => {
    if (drag == null || performance.now() - edge.at > 800) return edgeStop();
    const near = 80; const h = window.innerHeight;
    const d = edge.y < near ? edge.y - near : edge.y > h - near ? edge.y - (h - near) : 0; // pixels into the edge zone; negative = up
    if (d) window.scrollBy(0, Math.sign(d) * Math.max(2, Math.round(Math.abs(d) / 3)));
  }, 16);
}, true);
for (const type of ['dragend', 'drop']) document.addEventListener(type, edgeStop, true);

// What the ticked nodes stand for: bookmarks and folders, folders counting what is inside.
function chosen() {
  const all = new Set();
  for (const id of sel) if (byId(id)) { all.add(id); if (byId(id).type === 'folder') for (const x of below(id)) all.add(x); }
  const nodes = [...all].map(byId);
  return { ids: [...sel].filter(byId), urls: nodes.filter((n) => n.type === 'url').length, folders: nodes.filter((n) => n.type === 'folder').length };
}

function folderOptions() {
  const res = [];
  const walk = (parent, depth) => { for (const f of kids(parent).filter((n) => n.type === 'folder')) { res.push([f.id, '\u2003'.repeat(depth) + f.title]); walk(f.id, depth + 1); } };
  for (const [root, label] of Object.entries(ROOTS)) { res.push([root, label]); walk(root, 1); }
  return res;
}

function updateBar() {
  for (const id of [...sel]) if (!byId(id)) sel.delete(id);
  const n = sel.size;
  $('selcount').textContent = `${n} ticked`;
  $('selbar').hidden = !n;
  const pick = $('moveTo');
  const keep = pick.value;
  pick.innerHTML = '';
  for (const [v, label] of folderOptions()) pick.append(Object.assign(document.createElement('option'), { value: String(v), textContent: label }));
  pick.value = [...pick.options].some((o) => o.value === keep) ? keep : 'other';
}

const ask = (title, text, label, cls) => new Promise((ok) => { dialogBox(title, text, [['Cancel', '', () => ok(false)], [label, cls, () => ok(true)]]).addEventListener('close', () => ok(false)); });
async function bulk(action) {
  const c = chosen();
  if (!c.ids.length) return;
  const what = `${c.folders ? `${c.folders} folder${c.folders === 1 ? '' : 's'} and ` : ''}${items(c.urls)}`;
  if (action === 'delete' && !await ask(`Delete ${what}?`, '', 'Delete', 'stop')) return;
  if ((action === 'open' || action === 'private') && c.urls > 10 && !await ask(`Open ${c.urls} ${action === 'open' ? 'tabs' : 'tabs in a private window'}?`, '', 'Open', 'pri')) return;
  const parent = /^\d+$/.test($('moveTo').value) ? Number($('moveTo').value) : $('moveTo').value;
  const r = await bridge.call('bookmarks.bulk', { action, ids: c.ids, parent });
  if (action === 'delete') { say(`Deleted ${what}.`); sel.clear(); }
  else if (action === 'move') { say(r.count ? `Moved ${r.count} item${r.count === 1 ? '' : 's'}.` : 'Nothing was moved (a folder can’t go inside itself).', !r.count); if (r.count) sel.clear(); }
  else say(`Opened ${items(r.count)}.`);
  await refresh();
}

function render() {
  if (editing != null) return;
  const list = $('list');
  list.innerHTML = '';
  order = [];
  const q = search();
  if (q) {
    const found = hits().map(byId);
    const card = make('div', 'card');
    if (!found.length) card.append(make('p', 'empty', 'No bookmark matches your search.'));
    for (const n of found) card.append(row(n, true));
    drawFolders();
    list.append(card);
    updateBar();
    return;
  }
  if (!ROOTS[at] && !byId(at)) at = 'bar';
  drawFolders();
  const card = make('div', 'card');
  for (const n of kids(at)) card.append(row(n));
  if (!card.children.length) card.append(make('p', 'empty', at === 'bar' ? 'Nothing on the bar yet. Press Ctrl+D on any page to add it.' : 'Empty. Drag a bookmark onto this folder, or press Ctrl+D on any page.'));
  list.append(card);
  updateBar();
}

// The folders at the side; a bookmark dropped on one goes into it.
function drawFolders() {
  const had = document.activeElement && document.activeElement.dataset.folder;
  $('folders').replaceChildren(...folderOptions().map(([id, label]) => {
    const depth = label.length - label.trimStart().length;
    const b = make('button', `si${id === at ? ' on' : ''}`, `${icon('folder', 14)}<span></span><span class="n">${kids(id).length}</span>`);
    b.children[1].textContent = label.trimStart(); b.style.paddingLeft = `${12 + depth * 14}px`; b.dataset.folder = id;
    if (id === at) b.setAttribute('aria-current', 'page');
    b.onclick = () => openFolder(id);
    b.ondragover = (e) => { if (drag != null && drag !== id) { e.preventDefault(); b.classList.add('drop-into'); } };
    b.ondragleave = () => b.classList.remove('drop-into');
    b.ondrop = (e) => { if (drag == null) return; e.preventDefault(); const from = drag; drag = null; move(from, { parent: id, index: 1e6 }); };
    if (String(id) === had) setTimeout(() => b.focus(), 0);
    return b;
  }));
}
function openFolder(id) { at = id; editing = null; $('q').value = ''; sel.clear(); render(); }
async function move(id, to) {
  const res = await bridge.call('bookmarks.move', { id, ...to });
  if (res && !res.ok) say('That folder can’t go inside itself.', true);
  await refresh();
}

// before / after a row, or inside a folder (its middle).
function zone(el, e, isFolder) {
  const r = el.getBoundingClientRect();
  const f = (e.clientY - r.top) / Math.max(1, r.height);
  if (isFolder && f > 0.3 && f < 0.7) return 'into';
  return f < 0.5 ? 'before' : 'after';
}
function dropOn(n, z) {
  if (z === 'into') return { parent: n.id, index: 1e6 };
  const sibs = kids(n.parent).map((s) => s.id);
  let index = sibs.indexOf(n.id) + (z === 'after' ? 1 : 0);
  const from = sibs.indexOf(drag);
  if (from !== -1 && from < index) index--; // the node leaves its old place first
  return { parent: n.parent, index };
}

function row(n, flat) {
  const isFolder = n.type === 'folder';
  order.push(n.id);
  const r = make('div', `hr${sel.has(n.id) ? ' picked' : ''}`);
  r.dataset.id = n.id;
  const cb = make('input'); cb.type = 'checkbox'; cb.checked = sel.has(n.id); cb.setAttribute('aria-label', `Tick ${n.title || n.url}`);
  cb.onclick = (e) => tick(n, cb.checked, e.shiftKey);
  const ico = make('span', '', isFolder ? icon('folder', 14) : pageIcon(n.url, /^data:image\//.test(n.icon || '') ? n.icon : '')).firstChild;
  const ttl = make('button', 'ttl'); ttl.textContent = n.title || n.url; ttl.title = isFolder ? items(count(n.id)) : n.url;
  ttl.onclick = (e) => (isFolder ? openFolder(n.id) : bridge.call('bookmarks.open', { id: n.id, how: e.ctrlKey ? 'tab' : 'here' }));
  if (!isFolder) ttl.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); bridge.call('bookmarks.open', { id: n.id, how: 'tab' }); } };
  const url = make('span', 'url');
  url.textContent = isFolder ? items(count(n.id)) : flat ? pathOf(n) || nameOf(n.parent) : n.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  const form = make('div', 'form'); form.hidden = true;
  const field = (value, name) => { const i = make('input', 'inp'); i.value = value || ''; i.placeholder = name; i.setAttribute('aria-label', name); i.spellcheck = false; return i; };
  const fTitle = field(n.title, 'Name'); const fUrl = field(n.url, 'Address');
  form.append(fTitle);
  if (!isFolder) form.append(fUrl);
  const edit = button('Edit', 'sm'); const del = button('Delete', 'sm red');
  const finish = async () => {
    await bridge.call('bookmarks.update', { id: n.id, title: fTitle.value.trim(), ...(isFolder ? {} : { url: fUrl.value.trim() }) });
    editing = null;
    refresh();
  };
  const begin = () => { editing = n.id; r.draggable = false; form.hidden = false; r.classList.add('edit'); edit.textContent = 'Save'; fTitle.focus(); fTitle.select(); };
  edit.onclick = () => { if (editing === n.id) finish(); else begin(); };
  for (const f of [fTitle, fUrl]) f.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(); if (e.key === 'Escape') { editing = null; render(); } });
  del.onclick = async () => {
    if (isFolder && count(n.id) && !await ask(`Delete the folder “${esc(n.title)}”?`, `The ${items(count(n.id))} in it are deleted too.`, 'Delete', 'stop')) return;
    await bridge.call('bookmarks.remove', { id: n.id });
    refresh();
  };
  const acts = make('span', 'ed'); acts.append(edit, del);
  r.append(cb, ico, ttl, url, form, acts, make('i', 'gap'));
  if (pendingEdit === n.id) { pendingEdit = null; setTimeout(begin, 0); }
  if (!flat) {
    r.draggable = true;
    r.addEventListener('dragstart', (e) => { drag = n.id; e.dataTransfer.setData('text/plain', String(n.id)); e.dataTransfer.effectAllowed = 'move'; });
    r.addEventListener('dragend', () => { drag = null; for (const x of document.querySelectorAll('.drop-before,.drop-after,.drop-into')) x.classList.remove('drop-before', 'drop-after', 'drop-into'); });
    r.addEventListener('dragover', (e) => {
      if (drag == null || drag === n.id) return;
      e.preventDefault();
      for (const x of document.querySelectorAll('.drop-before,.drop-after,.drop-into')) x.classList.remove('drop-before', 'drop-after', 'drop-into');
      r.classList.add('drop-' + zone(r, e, isFolder));
    });
    r.addEventListener('dragleave', () => r.classList.remove('drop-before', 'drop-after', 'drop-into'));
    r.addEventListener('drop', async (e) => {
      if (drag == null || drag === n.id) return;
      e.preventDefault();
      const to = dropOn(n, zone(r, e, isFolder));
      const id = drag;
      drag = null;
      move(id, to);
    });
  }
  return r;
}

$('q').addEventListener('input', render);
// Ctrl+Up and Ctrl+Down move a bookmark without dragging; the arrows alone go from one to the next.
$('list').addEventListener('keydown', async (e) => {
  const el = e.target.closest('.hr'); const n = el && byId(/^\d+$/.test(el.dataset.id) ? Number(el.dataset.id) : el.dataset.id);
  if (!n || editing != null || search() || !e.ctrlKey || !/^Arrow(Up|Down)$/.test(e.key)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const i = kids(n.parent).findIndex((s) => s.id === n.id) + (e.key === 'ArrowUp' ? -1 : 1);
  if (i < 0 || i >= kids(n.parent).length) return;
  await move(n.id, { parent: n.parent, index: i });
  const now = $('list').querySelector(`[data-id="${n.id}"] input`); if (now) now.focus();
});
arrowKeys($('list'), '.hr > input');
arrowKeys($('folders'), '.si');
$('selAll').onclick = () => { for (const id of scope()) sel.add(id); keepScroll(render); };
$('selNone').onclick = () => { for (const id of scope()) sel.delete(id); keepScroll(render); };
$('selInvert').onclick = () => { for (const id of scope()) { if (sel.has(id)) sel.delete(id); else sel.add(id); } keepScroll(render); };
$('bulkMove').onclick = () => bulk('move');
$('bulkOpen').onclick = () => bulk('open');
$('bulkPrivate').onclick = () => bulk('private');
$('bulkDelete').onclick = () => bulk('delete');
$('showBar').onchange = () => bridge.call('bookmarks.setBar', { show: $('showBar').checked });
$('newFolder').onclick = async () => {
  const r = await bridge.call('bookmarks.newFolder', { title: 'New folder', parent: at });
  await refresh();
  if (r && r.id != null) { pendingEdit = r.id; render(); }
};
const done = (r) => {
  if (r && r.ok) say(`Imported ${r.added} bookmark${r.added === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already here or not web pages)` : ''}.`);
  else if (r && r.error) say('Could not import: ' + r.error, true);
  refresh();
};
$('import').onclick = async () => {
  const { list } = await bridge.call('bookmarks.browsers');
  const box = make('div', '', `<p class="q">${list.length ? 'Reads the bookmarks of another browser on this PC, or a bookmarks file. Only a copy is read, and nothing is sent anywhere.' : 'No other browser with bookmarks was found on this PC. A bookmarks file works too.'}</p>`);
  const from = (label, fn) => { const b = button(esc(label), '', '', async () => { d.close(); done(await fn()); }); b.style.cssText = 'display:flex;margin-top:8px'; box.append(b); };
  list.forEach((b, i) => from(`${b.browser}, ${b.profile}`, () => bridge.call('bookmarks.importFrom', { index: i })));
  from('From a file…', () => bridge.call('bookmarks.import'));
  const d = dialogBox('Import bookmarks', box, [['Cancel', '']]);
};
$('export').title = 'Saves an HTML file that Chrome, Edge, Brave and Firefox can import';
$('export').onclick = () => bridge.call('bookmarks.export');
bridge.on('bookmarks', (d) => { state = d; render(); });
refresh();
