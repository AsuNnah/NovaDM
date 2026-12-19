'use strict';
// The new tab page: what is downloading, your bookmarks and where you were. It loads nothing from the internet.
// In a private window (theme.css, html.private) it says what is kept instead.
const bridge = window.novadmInternal;
const $ = (id) => document.getElementById(id);
for (const e of document.querySelectorAll('[data-mark]')) e.insertAdjacentHTML('afterbegin', mark(e.dataset.mark));

$('f').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('q').value.trim();
  if (v) bridge.navigate(v);
});

function clock() { $('clock').textContent = `${longDay(Date.now())}, ${hm(Date.now())}`; }
async function stats() {
  const s = await bridge.stats().catch(() => null);
  if (!s) return;
  $('s-ads').textContent = s.ads || 0; $('s-pop').textContent = s.popups || 0; $('s-dl').textContent = s.downloads || 0;
}

const ctx = { call: (m, a) => bridge.call(m, a), queues: [], remove: () => bridge.navigate('novadm://downloads'), refresh: () => bridge.navigate('novadm://downloads') };
// The files being worked on; nothing here when there are none.
function drawDownloads(list) {
  const files = list.filter((d) => !d.incognito && ['run', 'pause'].includes(dlState(d))).slice(0, 3);
  const had = document.activeElement && document.activeElement.closest('.nr');
  $('dlBox').hidden = !files.length;
  $('dls').replaceChildren(...files.map((d) => {
    const s = dlState(d); const row = make('div', 'nr', `<span class="nm">${mark(s)}<span title="${esc(d.name)}">${esc(d.name)}</span></span><span class="pb ${s}"><i style="--p:${Math.round(d.percent)}%"></i></span><span class="n">${s === 'pause' ? 'Paused' : d.speed > 0 && d.size > 0 ? `${fmtDur(((d.size - d.received) / d.speed) * 1000)} left` : d.speed > 0 ? `${fmtSize(d.speed)}/s` : 'Connecting'}</span>`);
    row.dataset.id = d.id; row.append(actButton(d, ctx));
    return row;
  }));
  const again = had && [...$('dls').children].find((r) => r.dataset.id === had.dataset.id);
  if (again) again.querySelector('button').focus();
}

/** A bookmark or a page you visited: opens here, or in a new tab with Ctrl or the middle button. */
function pageRow(before, title, open) {
  const row = make('div', 'hr', before); const b = make('button', 'ttl', esc(title));
  b.title = title; b.onclick = (e) => open(e.ctrlKey); b.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); open(true); } };
  row.append(b);
  return row;
}
async function drawPages() {
  const [b, h] = await Promise.all([bridge.call('bookmarks.state'), bridge.call('history.search', { limit: 60 })]);
  const marks = b.nodes.filter((n) => n.type === 'url').sort((x, y) => (y.parent === 'bar') - (x.parent === 'bar')).slice(0, 5);
  $('bmBox').hidden = !marks.length;
  $('bms').replaceChildren(...marks.map((n) => pageRow(pageIcon(n.url, n.icon), n.title || n.url, (tab) => bridge.call('bookmarks.open', { id: n.id, how: tab ? 'tab' : 'here' }))));
  const seen = new Set(); // each page once
  const last = h.items.filter((v) => !/^novadm:/.test(v.url) && !seen.has(v.url) && seen.add(v.url)).slice(0, 5);
  $('hBox').hidden = !last.length;
  $('hs').replaceChildren(...last.map((v) => pageRow(`<span class="n time">${sameDay(v.t) ? hm(v.t) : new Date(v.t).toLocaleDateString(EN, Date.now() - v.t < 6 * 864e5 ? { weekday: 'short' } : { day: 'numeric', month: 'short' })}</span>`, v.title || v.url, (tab) => bridge.call('history.open', { url: v.url, newTab: tab }))));
}

if (!document.documentElement.classList.contains('private')) {
  clock(); setInterval(clock, 10000);
  stats(); setInterval(stats, 4000);
  bridge.on('downloads', (d) => redraw(() => drawDownloads(d.list)));
  bridge.call('downloads.list').then((d) => drawDownloads(d.list));
  drawPages();
}
