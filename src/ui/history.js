'use strict';
// History page (novadm://history, Ctrl+H): search, open, remove, clear browsing data.
const bridge = window.novadmInternal;
const $ = (id) => document.getElementById(id);
const PAGE = 150;
let items = [];
let done = false;
const selected = new Set();
const place = (u) => { try { const x = new URL(u); return (x.hostname.replace(/^www\./, '') + x.pathname).replace(/\/$/, ''); } catch { return u; } };
const dayLabel = (t) => { const name = dayName(t); return /^(Today|Yesterday)$/.test(name) ? `${name}, ${longDay(t)}` : name; };

async function load(reset) {
  if (reset) { items = []; done = false; }
  const before = items.length ? items[items.length - 1].t : 0;
  const r = await bridge.call('history.search', { q: $('q').value, limit: PAGE, before: before || undefined });
  if (r.private) { $('list').replaceChildren(make('p', 'empty', 'History isn’t kept in private windows.')); $('moreBox').hidden = true; return; }
  items = items.concat(r.items || []);
  done = (r.items || []).length < PAGE;
  render();
}

async function remove(ids) {
  await bridge.call('history.remove', { ids });
  items = items.filter((i) => !ids.includes(i.id));
  for (const id of ids) selected.delete(id);
  render();
}

function makeRow(v) {
  const row = make('div', 'hr');
  row.dataset.id = v.id;
  const cb = make('input'); cb.type = 'checkbox'; cb.checked = selected.has(v.id); cb.setAttribute('aria-label', `Tick ${v.title || v.url}`);
  cb.onchange = () => { if (cb.checked) selected.add(v.id); else selected.delete(v.id); row.classList.toggle('picked', cb.checked); renderBulk(); };
  row.classList.toggle('picked', cb.checked);
  const ttl = make('button', 'ttl', esc(v.title || v.url));
  ttl.title = v.url;
  ttl.onclick = (e) => bridge.call('history.open', { url: v.url, newTab: e.ctrlKey });
  ttl.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); bridge.call('history.open', { url: v.url, newTab: true }); } };
  row.append(cb, make('span', 'n time', hm(v.t)), make('span', '', pageIcon(v.url, v.icon)).firstChild, ttl, make('span', 'url', esc(place(v.url))), iconButton('Remove from history', 'close', 12, () => remove([v.id])));
  return row;
}

function render() {
  const list = $('list');
  list.innerHTML = '';
  if (!items.length) list.append(make('p', 'empty', $('q').value ? 'No page matches your search.' : 'Nothing yet. Pages you open show up here, newest first. Private windows are never recorded.'));
  let card = null; let day = '';
  for (const v of items) {
    const label = dayLabel(v.t);
    if (label !== day) { day = label; card = make('div', 'card'); list.append(make('h3', '', esc(label)), card); }
    card.append(makeRow(v));
  }
  $('moreBox').hidden = done || !items.length;
  renderBulk();
}
function renderBulk() {
  $('bulk').hidden = !selected.size;
  $('selCount').textContent = `${selected.size} ticked`;
}

function askClear() {
  const box = make('div', 'form', '<label for="range">Time range</label><select class="inp" id="range"><option value="hour">Last hour</option><option value="day">Last 24 hours</option><option value="week">Last 7 days</option><option value="all" selected>All time</option></select><span class="k">What</span><div style="display:grid;gap:8px"></div>');
  const what = { history: tickBox('Browsing history', true), cookies: tickBox('Cookies and site data, of all time', false), cache: tickBox('Cached images and files, of all time', false) };
  box.lastChild.append(...Object.values(what), make('small', '', 'Clearing cookies signs you out of most sites.'));
  dialogBox('Clear browsing data', box, [['Cancel', ''], ['Clear', 'pri', async () => {
    const on = Object.fromEntries(Object.entries(what).map(([k, l]) => [k, l.firstChild.checked]));
    await bridge.call('history.clear', { range: box.querySelector('#range').value, ...on });
    load(true);
  }]]);
}

let qTimer = null;
$('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => load(true), 200); });
$('more').onclick = () => load(false);
$('selNone').onclick = () => { selected.clear(); render(); };
$('selDelete').onclick = () => remove([...selected]);
$('clearBtn').onclick = askClear;
arrowKeys($('list'), '.hr input');
$('list').addEventListener('keydown', (e) => {
  const row = e.target.closest('.hr');
  if (e.key !== 'Delete' || !row) return;
  const next = row.nextElementSibling || row.previousElementSibling; const id = next && next.dataset.id;
  remove(selected.size ? [...selected] : [Number(row.dataset.id)]).then(() => { const r = id && $('list').querySelector(`[data-id="${id}"] input`); if (r) r.focus(); });
});
// Visits from other tabs while this page is open.
bridge.on('history', () => { if (!$('q').value && !selected.size && window.scrollY < 50 && !$('list').contains(document.activeElement)) load(true); });
if (new URLSearchParams(location.search).get('clear')) askClear();
load(true);
