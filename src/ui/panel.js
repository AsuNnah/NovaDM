'use strict';
// The view over the page: the toolbar's panels, dialogs, questions, address suggestions and notices.
const api = window.novadm;
const $ = (id) => document.getElementById(id);
const pop = $('pop');
const content = $('content');
const PRIVATE = document.documentElement.classList.contains('private') || new URLSearchParams(location.search).has('private');
const hostOf = (u) => { try { return new URL(u).host; } catch { return u || ''; } };
const shortUrl = (u) => String(u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
let current = null; // the panel, dialog or question that is open
let mediaData = { items: [], count: 0, eme: '' };
let guardSwitchedOn = ''; // the site whose Guard switch was just changed: some sites remember their ad-block verdict a while
let pipNote = ''; // why picture-in-picture didn't open, shown for a few seconds
let dlData = { list: [], summary: {} };
let shieldsData = {};
let addonsData = { missing: [] };
let queues = [];

// Width of each panel, and how far its right edge is from its button's (in the design the wide ones lean out a little).
const PLACE = {
  media: { width: 470, dx: 4 }, grabber: { width: 560, dx: 15 }, downloads: { width: 460, dx: -6 }, shields: { width: 400, dx: -27 }, menu: { width: 372, dx: 0, cls: 'scroll' }, history: { width: 440, dx: 0 },
  zoom: { width: 236, dx: 4 },
  tabsearch: { width: 440, left: 8, cls: 'search' }, dialog: { width: 540, center: true, top: 12, cls: 'dlg' }, question: { width: 364, center: true, top: 8, cls: 'toast' },
};
const EDGE = 7; // closest a panel gets to the window's side
let placed = null; // { name, fromRight }
// A question can open under a click that was meant for something else (a double-click on the one before it, or a page that
// times it): real clicks, Enter and Space do nothing in its first moment. Escape still closes it.
let askedAt = -Infinity; let early = false; // early: the mouse button went down in that moment, so the click it ends in doesn't count either
for (const type of ['mousedown', 'click', 'keydown']) {
  document.addEventListener(type, (e) => {
    if (!e.isTrusted) return;
    const now = performance.now() - askedAt < 400;
    if (type === 'mousedown') early = now;
    if (!(now || (type === 'click' && e.detail && early)) || (type === 'keydown' && e.key !== 'Enter' && e.key !== ' ')) return; // detail 0: a click by key
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
}
function place(name, fromRight = 8) {
  const p = PLACE[name];
  placed = { name, fromRight };
  askedAt = name === 'dialog' || name === 'question' ? performance.now() : -Infinity;
  pop.hidden = false;
  pop.className = `menu ${p.cls || 'panel'}`;
  pop.style.cssText = '';
  alignPanel();
  $('backdrop').hidden = false;
  $('backdrop').classList.toggle('dim', name === 'dialog');
  void pop.offsetWidth; // start the fade again
  pop.classList.add('in');
  const role = name === 'menu' ? '' : 'dialog';
  if (role) { pop.setAttribute('role', role); pop.setAttribute('aria-modal', String(name === 'dialog' || name === 'question')); } else { pop.removeAttribute('role'); pop.removeAttribute('aria-modal'); }
}
// Under the button that opened it. The toolbar's buttons keep their distance from the right edge when the window is
// resized, so the panel keeps it too.
function alignPanel() {
  if (!placed) return;
  const p = PLACE[placed.name];
  const w = Math.min(p.width, innerWidth - 2 * EDGE);
  const left = p.left != null ? p.left : p.center ? Math.round((innerWidth - w) / 2) : innerWidth - placed.fromRight - w + p.dx;
  Object.assign(pop.style, { width: `${w}px`, left: `${Math.max(EDGE, Math.min(innerWidth - w - EDGE, left))}px`, top: `${p.top || 0}px` });
}
window.addEventListener('resize', alignPanel);
// A screen reader hears the panel's own title.
new MutationObserver(() => { const h = content.querySelector('h1, h2, .tt b'); if (h) pop.setAttribute('aria-label', h.textContent); else pop.removeAttribute('aria-label'); }).observe(content, { childList: true });

/** Forget what was open (the main process already hid the view, or is told by close()). */
function reset() { current = null; placed = null; pressed = false; pop.hidden = true; $('backdrop').hidden = true; content.innerHTML = ''; closeMenu(); }
function close() { if (current === 'bookmark') commitBookmark(); api.call('panel.close'); reset(); }
$('backdrop').addEventListener('mousedown', close);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (current) close(); else closeNotice(); }
  // Tab stays inside a question or dialog.
  if (e.key === 'Tab' && current && /dialog|question/.test((placed || {}).name)) {
    const all = [...pop.querySelectorAll('button, input, select, summary, [tabindex="0"]')].filter((x) => x.offsetParent && !x.disabled);
    const i = all.indexOf(document.activeElement);
    if (all.length && (i < 0 || (e.shiftKey ? i === 0 : i === all.length - 1))) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
  }
});

const VIEWS = { grabber: renderGrab, media: renderMedia, downloads: renderDownloads, shields: renderShields, menu: renderMenu, tabsearch: renderTabSearch, history: renderHistory, shortcuts: renderShortcuts, zoom: renderZoom };
/** What has the focus; for an open dropdown list the dropdown, not the line in its list. */
const focused = () => { const a = document.activeElement; return (a && a.closest('select')) || a; };
/** Draws the open panel again, and puts the focus and the scroll position back where they were. */
function render() {
  const draw = VIEWS[current];
  if (!draw) return;
  const a = focused(); const key = a && content.contains(a) && a.dataset.k;
  const scroll = (content.querySelector('.scroller') || content).scrollTop;
  draw();
  (content.querySelector('.scroller') || content).scrollTop = scroll;
  if (key) { const same = content.querySelector(`[data-k="${CSS.escape(key)}"]`); if (same) same.focus({ preventScroll: true }); }
}
const named = (e, k) => { e.dataset.k = k; return e; };

api.on('open-panel', (d) => {
  pressed = false; // a new opening: no press from before counts
  if (d.toggle && current === d.name) return close();
  if (current) reset();
  if (d.name === 'media') ytdlpView = null;
  current = d.name;
  place(d.name === 'shortcuts' ? 'dialog' : d.name, d.anchor ? d.anchor.fromRight : undefined);
  if (d.name === 'grabber') startGrab();
  if (d.name === 'downloads') api.call('downloads.queues').then((r) => { queues = r.queues; if (current === 'downloads') render(); }).catch(() => {});
  if (d.name === 'shortcuts') shortcutList = d.list;
  render();
});
api.on('close-panel', reset);
// Owner (1.8.6, 1.9.1): a panel belongs to the tab you left, so it closes on a tab switch. A question waiting for an
// answer stays.
api.on('tab-switched', () => { if (current && (!placed || !/dialog|question/.test(placed.name))) close(); });
api.on('media', (d) => { mediaData = d; if (d.ytdlpAuto) ytdlpView = null; if (current !== 'media') return; if (busy()) held = true; else render(); });
// The list comes several times a second while downloads run: redrawing it under the user's hands wiped a link being
// typed and lost clicks. While busy the update waits; it is drawn when the user lets go (AU-27).
let pressed = false; let held = false;
function busy() { const a = focused(); return (!!a && a.tagName === 'INPUT' && !!a.value && content.contains(a)) || (!!a && a.tagName === 'SELECT' && current === 'media') || pressed || !!openedMenu; }
function drawHeld() { if (held && !busy()) { held = false; if (/^(downloads|media)$/.test(current)) render(); } }
document.addEventListener('pointerdown', () => { pressed = true; }, true);
document.addEventListener('pointerup', () => { pressed = false; setTimeout(drawHeld, 0); }, true); // after the click ran
document.addEventListener('focusout', () => setTimeout(drawHeld, 0), true);
// A press that never sees its release (the panel closed on mousedown, or the release landed in another view) must
// not hold the list for good.
const letGo = () => { pressed = false; };
document.addEventListener('pointercancel', letGo, true);
window.addEventListener('blur', letGo);
api.on('downloads', (d) => { dlData = d; if (current !== 'downloads') return; if (busy()) held = true; else render(); });
api.on('shields', (d) => { shieldsData = d; if (current === 'shields') render(); });
api.on('addons', (d) => { addonsData = d; if (current === 'menu') render(); });
api.call('addons.state').then((d) => { addonsData = d; }).catch(() => {});

/** The title row of a panel, with its buttons at the right. */
const titleRow = (title, ...right) => { const r = make('div', 'ph-row', `<h2>${title}</h2>`); r.append(...right); return r; };
const goTo = (url) => { api.call('tabs.new', { url }); close(); };

// ---- menu ----
function renderMenu() {
  content.innerHTML = '';
  const panel = (name) => () => api.call('panel.open', { name });
  const run = (method, arg) => () => { api.call(method, arg || {}); close(); };
  const page = (p) => run('tabs.new', { url: `novadm://${p}` });
  const menu = menuList([
    ['plus', 'New tab', 'Ctrl+T', run('tabs.new')], ['window', 'New window', 'Ctrl+N', run('window.new')], ['private', 'New private window', 'Ctrl+Shift+N', run('tabs.new', { incognito: true })], '-',
    ['download', 'Downloads', 'Ctrl+J', run('downloads.openPageTab')], ['queue', 'History', 'Ctrl+H', page('history')], ['star', 'Bookmarks', 'Ctrl+Shift+O', page('bookmarks')], '-',
    ['search', 'Find in page', 'Ctrl+F', run('find.open')], ['reader', 'Reader view', '', run('reader.open')], ['video', 'Videos on this page', '', panel('media')], ['grab', 'Grab page content', '', panel('grabber')], '-',
    ['plug', 'Get extensions (Chrome Web Store)', '', run('extensions.openStore')], ['levers', 'Settings', '', page('settings')], ['keys', 'Keyboard shortcuts', 'Ctrl+/', () => api.call('shortcuts.show')], ['flag', 'Report a problem…', '', run('diagnostics.save')], ['info', `About NovaDM ${esc(addonsData.current || '')}`, '', page('settings?section=about')],
  ]);
  menu.className = '';
  if (addonsData.update) content.append(updateBox(addonsData.update), make('hr'));
  content.append(menu);
  const missing = addonsData.missing || [];
  if (missing.length) {
    content.append(make('hr'), make('div', 'mh', 'Optional add-ons'));
    for (const a of missing) {
      const row = make('div', 'addon', `<b>${esc(a.name)}</b><span>${esc(a.why)}</span>`);
      row.append(button('Install…', '', '', () => goTo('novadm://settings?section=addons')), button('Don’t remind me', 'bare', '', () => api.call('addons.dismiss', { id: a.id })));
      content.append(row);
    }
  }
  setTimeout(() => { const first = content.querySelector('.mi'); if (first && !content.contains(document.activeElement)) first.focus(); }, 0);
}
// Self-updating (installed): downloading, then ready ("Restart to update"); otherwise a download link.
function updateBox(u) {
  const onClose = ON_LINUX ? '' : ', or it updates the next time it closes'; // Linux installs only on click (password)
  const v = esc(u.version); const ready = u.auto && u.phase === 'ready'; const loading = u.auto && u.phase === 'downloading';
  const [state, title, text] = ready ? ['done', `NovaDM ${v} is ready`, `${u.error ? `Not installed: ${esc(u.error)}. ` : ''}Restart NovaDM to finish updating${onClose}. Your settings, tabs and data are kept.`]
    : loading ? ['run', `Downloading NovaDM ${v}, ${u.percent || 0}%`, 'It downloads in the background and is checked before it installs.']
      : u.auto && u.phase === 'error' ? ['fail', `Couldn’t download NovaDM ${v}`, `${esc(u.error || '')} You can download it from GitHub instead.`]
        : ['done', `NovaDM ${v} is available`, `You have ${esc(addonsData.current || 'an older version')}. Download the new installer from GitHub. Your settings and data are kept.`];
  const box = make('div', 'upd', `<div class="tt">${mark(state)}<b>${title}</b></div><p>${text}</p>`);
  const acts = make('div', 'acts');
  if (!loading) acts.append(button(ready ? 'Restart to update' : 'Download…', 'pri', '', () => { api.call(ready ? 'update.install' : 'update.open'); close(); }));
  acts.append(button('What’s new', '', '', () => goTo('novadm://settings?section=about')), button('Later', 'bare', '', () => api.call('update.later')));
  box.append(acts);
  return box;
}

// ---- keyboard shortcuts (Ctrl+/) ----
let shortcutList = [];
const KEYS = /^(?:(?:(?:Ctrl|Shift|Alt)(?:\+| \+)\S*|F\d+|Esc|PgDn|middle-click|or|[/−0JC]) )+/; // the keys in front of "new tab" in "Ctrl+T new tab"
function renderShortcuts() {
  content.innerHTML = '';
  const list = make('div', 'scroller keys');
  for (const [title, text] of shortcutList) list.append(make('h3', '', esc(title)), make('ul', '', text.split(' · ').map((t) => { const k = KEYS.exec(t); return k ? `<li><span>${esc(t.slice(k[0].length))}</span><kbd>${esc(k[0].trim())}</kbd></li>` : `<li>${esc(t)}</li>`; }).join('')));
  const acts = make('div', 'acts'); const right = make('span', 'r-end'); const ok = button('Close', 'pri', '', close); right.append(ok); acts.append(right);
  content.append(make('h1', '', 'Keyboard shortcuts'), list, acts);
  setTimeout(() => ok.focus(), 30);
}

// ---- tab search (Ctrl+Shift+A) ----
async function renderTabSearch() {
  content.innerHTML = '';
  const { tabs = [] } = await api.call('tabs.list');
  if (current !== 'tabsearch') return;
  const box = make('input', 'inp'); box.placeholder = 'Search open tabs'; box.spellcheck = false; box.setAttribute('aria-label', 'Search open tabs');
  const list = make('div', 'scroller'); list.style.cssText = 'margin: 0; padding: 0; max-height: 60vh;'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Open tabs');
  let shown = []; let sel = 0;
  const go = (t) => { api.call('tabs.select', { id: t.id }); close(); };
  const draw = () => {
    const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = tabs.filter((t) => words.every((w) => `${t.title || ''} ${t.url || ''}`.toLowerCase().includes(w)));
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.innerHTML = '';
    shown.forEach((t, i) => {
      const row = make('div', `sr${i === sel ? ' on' : ''}`, `${pageIcon(t.url, t.favicon)}<span class="cut">${esc(t.title || 'New tab')}</span><span class="q cut">${esc(/newtab|^$/.test(t.url || '') ? '' : shortUrl(t.url))}</span>${t.group && t.group.title ? `<span class="gn">${esc(t.group.title)}</span>` : '<i></i>'}`);
      if (t.group && t.group.color !== 'blue') { const g = row.querySelector('.gn'); if (g) { g.style.background = t.group.hex; g.style.color = '#1B1B1B'; } }
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === sel));
      row.onmousedown = () => go(t);
      list.append(row);
      if (i === sel) row.scrollIntoView({ block: 'nearest' });
    });
    if (!shown.length) list.append(make('div', 'empty', 'No open tab matches.'));
  };
  box.oninput = () => { sel = 0; draw(); };
  box.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, Math.min(shown.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
    else if (e.key === 'Enter' && shown[sel]) go(shown[sel]);
  };
  content.append(box, list);
  draw();
  box.focus();
}

// ---- address bar suggestions (typed in the toolbar; this list sits right under it) ----
api.on('omni-suggest', (d) => {
  if (current && current !== 'omni') return; // another panel or a question is open
  current = 'omni'; placed = null;
  pop.hidden = false; pop.className = 'menu search sugg'; $('backdrop').hidden = false; $('backdrop').classList.remove('dim');
  pop.style.cssText = `left:${Math.max(4, d.left)}px;width:${d.width}px;top:0`;
  content.innerHTML = '';
  d.items.forEach((it, i) => {
    const row = make('div', 'sr srow', `${icon(it.kind === 'bookmark' ? 'star' : 'queue', 14)}<span class="cut stt">${esc(it.title || it.url)}</span><span class="q cut surl">${esc(shortUrl(it.url))}</span>`);
    row.dataset.i = i;
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const tab = e.button === 1 || e.ctrlKey;
      api.call(tab ? 'tabs.new' : 'nav.go', tab ? { url: it.url } : { input: it.url });
      close();
      api.call('omni.done');
    });
    content.append(row);
  });
});
api.on('omni-highlight', (d) => { if (current === 'omni') for (const r of content.querySelectorAll('.sr')) r.classList.toggle('on', Number(r.dataset.i) === d.index); });
api.on('omni-hide', () => { if (current === 'omni') close(); });

// ---- history (toolbar clock, Ctrl+Shift+H) ----
const hist = { tab: 'all', q: '', seq: 0 };
async function renderHistory() {
  // Ask first, then draw everything at once: a second render started meanwhile wins, never both.
  const seq = ++hist.seq;
  const d = await api.call('history.panel', { q: hist.q });
  if (current !== 'history' || seq !== hist.seq) return;
  content.innerHTML = '';
  // A private window gets no way into the normal History page.
  if (d.private) { content.append(titleRow('History'), make('div', 'empty', 'History isn’t kept in private windows.')); return; }
  content.append(titleRow('History', button('Full page', '', 'forward', () => goTo('novadm://history'))));
  const find = make('div', 'ph-row');
  const box = make('input', 'inp wide'); box.placeholder = 'Search history'; box.spellcheck = false; box.value = hist.q; box.setAttribute('aria-label', 'Search history');
  find.append(box);
  const tabs = make('div', 'filter');
  for (const [k, label] of [['all', 'All'], ['closed', 'Recently closed']]) {
    const b = make('button', hist.tab === k ? 'on' : '', label); b.setAttribute('aria-pressed', String(hist.tab === k));
    b.onclick = () => { hist.tab = k; renderHistory(); };
    tabs.append(b);
  }
  const list = make('div', 'scroller');
  const foot = make('div', 'ph-row'); foot.append(button('Clear browsing data…', 'bare red', '', () => goTo('novadm://history?clear=1')));
  content.append(find, tabs, list, foot);
  arrowKeys(content, '.hrow > .stt, input');
  const words = () => hist.q.toLowerCase().split(/\s+/).filter(Boolean);
  const rowOf = (t, title, url, fn) => {
    const row = make('div', 'hr hrow', `<span class="n">${hm(t)}</span><button class="stt cut">${esc(title)}</button><span class="q cut">${esc(url)}</span>`);
    row.lastChild.title = url;
    row.onclick = fn;
    return row;
  };
  const draw = (items, closed) => {
    list.innerHTML = '';
    if (hist.tab === 'closed') {
      const shown = closed.filter((c) => words().every((w) => `${c.title || ''} ${c.url || ''}`.toLowerCase().includes(w)));
      for (const c of shown) list.append(rowOf(c.t, c.window ? `Window, ${c.tabs} tab${c.tabs === 1 ? '' : 's'}: ${c.title || ''}` : (c.title || c.url), shortUrl(c.url), () => { api.call('history.reopenClosed', { id: c.id }); close(); }));
      if (!shown.length) list.append(make('div', 'empty', 'No closed tabs. Ctrl+Shift+T reopens the last one.'));
      return;
    }
    let day = '';
    for (const v of items) {
      const dd = dayName(v.t);
      if (dd !== day) { day = dd; list.append(make('h3', 'hday', esc(dd))); }
      const open = (newTab) => { api.call('history.open', { url: v.url, newTab }); if (!newTab) close(); };
      const row = rowOf(v.t, v.title || v.url, shortUrl(v.url), (e) => open(e.ctrlKey || e.metaKey));
      row.onauxclick = (e) => { if (e.button === 1) open(true); };
      if (v.n > 1) { const n = make('span', 'n', `×${v.n}`); n.title = `${v.n} visits in a row`; n.style.width = 'auto'; row.children[1].after(n); }
      const x = iconButton('Remove from history', 'close', 12, async (e) => { e.stopPropagation(); await api.call('history.remove', { ids: v.ids || [v.id] }); row.remove(); }); // a collapsed row removes all its visits
      x.classList.add('hx');
      row.append(x);
      list.append(row);
    }
    if (!items.length) list.append(make('div', 'empty', hist.q ? 'Nothing in your history matches.' : 'Nothing yet. Pages you open show up here, newest first.'));
  };
  draw(d.items, d.closed);
  let timer;
  box.oninput = () => {
    hist.q = box.value; clearTimeout(timer);
    if (hist.tab === 'closed') return draw([], d.closed);
    timer = setTimeout(async () => { const q = hist.q; const r = await api.call('history.panel', { q }); if (current === 'history' && q === hist.q && seq === hist.seq) draw(r.items, r.closed); }, 150);
  };
  box.focus();
}

// ---- downloads ----
const panelCtx = {
  call: (m, a) => { const r = api.call(m, a); if (m === 'downloads.openAddons') close(); return r; },
  get queues() { return queues; },
  // These need room or a question: the Downloads page shows them.
  properties: (d) => { api.call('downloads.openPageTab', { open: 'properties', id: d.id }); close(); },
  refresh: (d) => { api.call('downloads.openPageTab', { open: 'refresh', id: d.id }); close(); },
  remove: ([d]) => { api.call('downloads.openPageTab', { open: 'delete', id: d.id }); close(); },
  say: (title, text) => showNotice({ id: 0, state: 'fail', title, body: text, actions: [] }),
};
function renderDownloads() {
  content.innerHTML = '';
  const list = (dlData.list || []).filter((d) => d.incognito || !PRIVATE); // a private window lists its own downloads only
  const speed = list.reduce((s, d) => s + (dlState(d) === 'run' ? d.speed || 0 : 0), 0);
  const head = titleRow('Downloads');
  if (speed > 0) { const [n, u] = fmtSize(speed).split(' '); head.append(make('span', 'q', `<b class="n" style="color:var(--ink)">${n}</b> ${u}/s`)); }
  const all = button('Show all', '', 'forward', () => { api.call('downloads.openPageTab'); close(); });
  const right = make('span', 'r-end'); right.append(named(all, 'all')); head.append(right);
  content.append(head);
  const rows = make('div', 'scroller');
  if (!list.length) rows.append(make('div', 'empty', 'No downloads yet. Paste a link below to start one.'));
  // At most 30, running ones first (a long download stays reachable however many came after it): Show all has the rest.
  const rank = { run: 0, pause: 1, wait: 2, fail: 3, done: 4 };
  for (const d of list.slice().sort((a, b) => rank[dlState(a)] - rank[dlState(b)]).slice(0, 30)) rows.append(downloadRow(d));
  arrowKeys(rows, '.dp > .btn');
  const foot = make('div', 'ph-row');
  const input = make('input', 'inp wide'); input.placeholder = 'Paste a link to download'; input.spellcheck = false; input.setAttribute('aria-label', 'Paste a link to download');
  const add = () => { const url = input.value.trim(); if (!url) return input.focus(); api.call('downloads.addUrl', { url }).then((r) => { if (r && r.error) showNotice({ id: 0, state: 'fail', title: 'That link can’t be added', body: r.error, actions: [] }); }); input.value = ''; drawHeld(); };
  input.onkeydown = (e) => { if (e.key === 'Enter') add(); };
  foot.append(named(input, 'paste'), named(button('Add', '', '', add), 'add'));
  content.append(rows, foot);
}
function downloadRow(d) {
  const s = dlState(d);
  const row = make('div', `dp ${s}`, `<span class="nm">${mark(s)}<span class="cut">${esc(d.name)}</span></span>`);
  row.append(named(actButton(d, panelCtx), d.id));
  if (s === 'run' || s === 'pause') row.append(make('span', `pb ${s}`, `<i style="--p:${Math.min(100, d.percent || 0)}%"></i>`));
  row.append(make('small', 'note-line cut', esc(dlLine(d, queues, true))));
  row.title = d.name;
  row.oncontextmenu = (e) => { e.preventDefault(); popMenu({ x: e.clientX, y: e.clientY }, dlMenu(d, panelCtx)); };
  if (s === 'done') row.ondblclick = (e) => { if (!e.target.closest('button')) api.call('downloads.openFile', { id: d.id }); };
  return row;
}

// ---- Guard ----
let routeCheck = null; // the last "Check what sites see" result, until the profile changes
function renderShields() {
  content.innerHTML = '';
  const s = shieldsData;
  const count = make('span', 'r-end', `<b class="n">${s.count || 0}</b> blocked`);
  content.append(titleRow('Guard', make('span', 'q cut', esc(s.site || 'this page')), count));
  const row = (title, help, control, cls) => { const r = make('div', `gd ${cls || ''}`.trim(), `<div><b>${title}</b><small>${help}</small></div>`); if (control) r.append(control); content.append(r); return r; };
  const openPrivacy = () => goTo('novadm://settings?section=privacy');
  if (s.dnsFallback) row('Secure DNS isn’t working', 'Lookups use your network’s DNS.', named(button('Fix', '', '', openPrivacy), 'fix'), 'wn').prepend(svgNode(mark('wait'))); // REQ-307
  if (!s.global) row('Blocking is off everywhere', 'It’s turned off in Settings, Privacy.', named(button('Settings', '', '', openPrivacy), 'off'));
  const sw = (title, help, on, call) => {
    const l = make('label', 'toggle', `<input type="checkbox" class="sw" role="switch"${on ? ' checked' : ''}>`);
    named(l.firstChild, call).setAttribute('aria-label', title); l.firstChild.onchange = () => { if (call === 'shields.toggleSite') guardSwitchedOn = s.site; api.call(call); };
    row(title, help, l).classList.add('srow');
  };
  sw('Guard on this site', s.ready ? 'Blocks ads and trackers here.' : 'Blocks ads and trackers here. The lists are still loading.', s.siteEnabled, 'shields.toggleSite');
  if (guardSwitchedOn && guardSwitchedOn === s.site) content.append(named(make('div', 'note', 'The page was reloaded. If the site still complains, reload once more.'), 'reloadAgain'));
  if (s.protection) sw('Guard Extended', 'Hides details that identify your PC. Turn off if a site breaks.', s.protection.siteOn, 'shields.toggleHardening');
  if (s.popups) sw('Block pop-ups', 'Always, without asking.', s.popups === 'blocked', 'shields.togglePopupBlock');
  if (s.forget !== null && s.forget !== undefined) sw('Forget this site when NovaDM closes', 'You’ll be signed out.', s.forget, 'shields.toggleForget');
  // "Browse from" and "Check what sites see" (REQ-312, REQ-314)
  const profiles = s.profiles || []; const cur = profiles.find((p) => p.id === s.profile);
  const name = (p) => (p.country ? `${p.name}, ${p.country}` : p.name);
  if (profiles.length) {
    const sel = named(pickList([['', 'Your connection'], ...profiles.map((p) => [p.id, name(p)])], s.profile || '', async (id) => { routeCheck = null; await api.call('shields.setProfile', { id }); }), 'from');
    sel.classList.add('gsel'); sel.setAttribute('aria-label', 'Browse from'); sel.style.maxWidth = '160px';
    row('Browse from', cur ? `Time zone ${esc(cur.timeZone)}, language ${esc(cur.lang)}` : 'Sites see your own address and country.', sel).querySelector('small').classList.add('rsub');
  } else row('Browse from: your connection', 'Sites see your own address and country.', named(button('Add a country…', '', '', () => goTo('novadm://settings?section=network')), 'country'));
  if (routeCheck) {
    const c = routeCheck; const box = make('div', 'rcheck'); box.setAttribute('aria-live', 'polite');
    const line = (k, v, state) => box.append(make('div', 'rl', `<span class="k">${k}</span><span class="${state === 'fail' ? 'bad' : state === 'wait' ? 'wn' : ''}">${state ? mark(state) + ' ' : ''}${esc(v)}</span>`));
    if (c.error) line('Address', c.error, 'fail');
    else { line('Address', c.ip); line('Country (Cloudflare)', c.countryMatches === false ? `${c.country}, profile says ${c.profileCountry}` : c.country, c.countryMatches === false ? 'wait' : c.countryMatches ? 'done' : ''); }
    line('Time zone', c.timeZone); line('Language', c.lang);
    line('WebRTC', c.webrtcProtected ? 'no other address' : 'may show your own address', c.webrtcProtected ? 'done' : '');
    if (c.locationRefused) line('Location requests', 'refused', 'done');
    if (c.countryMatches === false) box.append(make('div', 'note', 'The proxy’s exit is in another country. Edit the profile, or ask your provider for that country.'));
    content.append(box);
  }
  const foot = make('div', 'ph-row');
  const check = named(button(routeCheck ? 'Check again' : 'Check what sites see', '', '', async () => {
    check.disabled = true; check.textContent = 'Checking…';
    try { routeCheck = await api.call('shields.checkRoute'); } catch { routeCheck = { error: 'The check failed' }; }
    if (current === 'shields') render();
  }), 'check');
  foot.append(check, named(button('Guard settings', 'bare', '', openPrivacy), 'settings'));
  content.append(foot);
}
const svgNode = (html) => make('span', '', html).firstChild;

// ---- videos on this page ----
const minutes = (s) => { s = Math.round(s); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const x = String(s % 60).padStart(2, '0'); return h ? `${h} h ${String(m).padStart(2, '0')} min` : m ? `${m} min ${x} s` : `${s} s`; };
const picture = (v) => (v && v.resolution && v.resolution.width ? `${v.resolution.width} × ${v.resolution.height}` : v && v.label && v.label !== 'Default' ? v.label : '');
const bytes = (o) => (o.size > 0 ? fmtSize(o.size) : o.sizeEstimate > 0 ? `about ${fmtSize(o.sizeEstimate)}` : '');
let ytdlpView = null; // what yt-dlp found, once it was asked
// A download button says "Added" for a moment after the click, also when the panel draws itself again meanwhile (1.11.0).
const added = new Map(); // button key -> until when
function addButton(key, label, cls, ic, done, act) {
  if ((added.get(key) || 0) > Date.now()) {
    const b = button(`${mark('done')}${done}`, 'done');
    b.setAttribute('aria-disabled', 'true'); b.title = 'Added to Downloads';
    return b;
  }
  const again = () => addButton(key, label, cls, ic, done, act);
  const b = button(label, cls, ic, async () => {
    const r = await api.call(...act());
    if (!r || !r.ok) return;
    added.set(key, Date.now() + 2000);
    const shown = again(); b.replaceWith(shown); // in place: the yt-dlp choices are not drawn again
    setTimeout(() => { added.delete(key); if (shown.isConnected) shown.replaceWith(again()); }, 2050);
  });
  return b;
}
const downloadButton = (it, first, url) => addButton(it.id, it.live ? 'Record' : 'Download', first ? 'pri' : '', '', it.live ? 'Recording' : 'Added', () => ['media.download', { id: it.id, variantUrl: url }]);
function renderMedia() {
  content.innerHTML = '';
  const items = mediaData.items || [];
  const head = titleRow('Videos on this page');
  const pip = named(button('', 'bare', 'pip', togglePip), 'pip');
  pip.title = 'Picture-in-picture: the video in a small window on top'; pip.setAttribute('aria-label', 'Picture-in-picture');
  head.append(pip);
  if (items.length) head.append(named(addButton('all', 'Download all', '', 'download', 'All added', () => ['media.downloadAll']), 'all'), named(button('Clear', 'bare', '', () => api.call('media.clear')), 'clear'));
  const list = make('div', 'scroller');
  content.append(head, list);
  if (pipNote) list.append(make('div', 'note', pipNote));
  if (mediaData.eme) list.append(make('div', 'note', 'This site protects its videos. If it also offers one without protection, that one is listed.'));
  // Found by yt-dlp in the background (YouTube), unless "Find with yt-dlp" was pressed.
  const yt = ytdlpView || (mediaData.ytdlpAuto ? ytdlpResult(mediaData.ytdlpAuto) : null);
  if (yt) list.append(yt);
  items.forEach((it, i) => list.append(videoRow(it, i === 0)));
  if (!items.length && !yt) list.append(make('div', 'empty', 'None found yet. Play the video and it will appear.'));
  const foot = make('div', 'pf', '<span>Something missing?</span>');
  if (mediaData.ytdlp) foot.append(named(button('Find with yt-dlp', '', 'search', findWithYtdlp), 'ytdlp'));
  const rep = named(button('Save a report', 'bare', '', () => api.call('media.report')), 'report');
  rep.title = 'Saves what this page loaded (types and sizes, addresses cut to the site name), to send instead of the link';
  foot.append(rep); content.append(foot);
  arrowKeys(list, '.vid > .btn');
}
async function togglePip() {
  const r = await api.call('media.pip');
  pipNote = r === 'refused' ? 'This site doesn’t allow its video in a separate window.' : r === 'none' ? 'Start the video first, then try again.' : '';
  if (current === 'media') render();
  if (pipNote) setTimeout(() => { pipNote = ''; if (current === 'media') render(); }, 6000);
}
async function findWithYtdlp() {
  ytdlpView = make('div', 'note tt', '<span class="spin"></span>Asking yt-dlp about this page…');
  render();
  ytdlpView = ytdlpResult(await api.call('media.ytdlpFind'));
  if (current === 'media') render();
}
function ytdlpResult(r) {
  if (!r || !r.ok) return make('div', 'note', esc((r && r.error) || 'yt-dlp found nothing here.'));
  const view = make('div', 'vid', `<div class="thumb">${icon('video', 18)}</div><div><b class="cut">${esc(r.title)}</b><small>${[r.duration ? minutes(r.duration) : '', 'found by yt-dlp'].filter(Boolean).join(', ')}</small></div>`);
  if (!r.choices.length) { view.querySelector('small').textContent = 'yt-dlp found nothing NovaDM can download.'; return view; }
  const sel = pickList(r.choices.map((label, i) => [i, label]), 0, null, 190); sel.setAttribute('aria-label', 'Quality');
  view.children[1].append(sel);
  view.append(addButton('ytdlp', 'Download', 'pri', '', 'Added', () => ['media.ytdlpDownload', { index: Number(sel.value) }]), make('i'));
  return view;
}
const picks = new Map(); // video id -> the quality chosen, kept while the list is drawn again
function videoRow(it, first) {
  const many = it.variants && it.variants.length > 1; const locked = it.encryption === 'drm';
  const facts = locked ? ['Protected by the site, can’t be downloaded'] : it.live ? ['Live'] : [
    it.kind === 'subtitle' && 'Subtitles', it.duration && minutes(it.duration), !many && (it.width ? `${it.width} × ${it.height}` : picture(it.variants && it.variants[0])), !many && bytes(it),
    it.mirrors && it.mirrors.length && `${it.mirrors.length + 1} sources`, it.playing && 'playing now'];
  const row = make('div', 'vid', `<div class="thumb">${it.thumbnail ? '' : icon(it.kind === 'subtitle' ? 'reader' : it.kind === 'audio' ? 'sound' : 'video', 18)}</div><div><b class="cut" title="${esc(it.name)}">${esc(it.name.replace(/(?: \[[^\]]*\])?\.\w{2,4}$/, ''))}</b><small>${esc(facts.filter(Boolean).join(', '))}</small></div>`);
  if (it.thumbnail) row.firstChild.style.backgroundImage = `url("${thumbUrl({ ...it, url: it.thumbnail })}")`;
  let url = null;
  if (many && !locked) {
    url = picks.get(it.id) || it.variants[0].url;
    const sel = named(pickList(it.variants.map((v) => [v.url, [picture(v), bytes(v)].filter(Boolean).join(', ')]), url, (v) => { url = v; picks.set(it.id, v); }, 190), `q${it.id}`);
    sel.setAttribute('aria-label', 'Quality'); row.children[1].append(sel);
  }
  const drop = () => api.call('media.remove', { id: it.id });
  row.append(locked ? make('i') : named(downloadButton(it, first, url), it.id), iconButton('Remove from this list', 'close', 12, drop));
  row.onkeydown = (e) => { if (e.key === 'Delete') drop(); };
  return row;
}

// ---- grab page content ----
const KINDS = [['image', 'Images'], ['video', 'Videos'], ['audio', 'Audio'], ['document', 'Documents'], ['archive', 'Archives'], ['program', 'Programs']];
const MIN_SIZES = [[0, 'Any size'], [100, 'Hide under 100 px'], [300, 'Hide under 300 px'], [600, 'Hide under 600 px'], [1000, 'Hide under 1000 px']];
const grab = { items: [], title: '', loading: false, kind: 'image', minSize: 300, q: '', selected: new Set(), allTabs: false, subfolder: true, error: '' };
async function startGrab(autoScroll = false) {
  grab.loading = true; grab.error = '';
  if (!autoScroll) grab.selected.clear();
  render();
  try {
    const res = await api.call('grab.scan', { autoScroll, allTabs: grab.allTabs });
    grab.items = res.items || [];
    grab.title = res.title || '';
    // Open on the first type that has something.
    if (!grab.items.some((i) => i.kind === grab.kind)) { const first = KINDS.find(([k]) => grab.items.some((i) => i.kind === k)); if (first) grab.kind = first[0]; }
  } catch { grab.error = 'This page couldn’t be read.'; }
  grab.loading = false;
  if (current === 'grabber') render();
}
function grabVisible() {
  const q = grab.q.toLowerCase();
  return grab.items.filter((i) => i.kind === grab.kind
    // Unknown dimensions pass the size filter: they're often the full-size links.
    && !(i.kind === 'image' && grab.minSize && i.w && i.h && Math.max(i.w, i.h) < grab.minSize)
    && (!q || `${i.name} ${i.alt} ${i.url}`.toLowerCase().includes(q)));
}
const thumbUrl = (it) => `novadm-thumb://img/?u=${encodeURIComponent(it.url)}&r=${encodeURIComponent(it.pageUrl || '')}${it.private ? '&p=1' : ''}`;
function renderGrab() {
  content.innerHTML = '';
  const filters = make('div', 'ph-row');
  const kinds = KINDS.filter(([k]) => k === grab.kind || k === 'image' || grab.items.some((i) => i.kind === k));
  const kind = named(pickList(kinds, grab.kind, (v) => { grab.kind = v; render(); }, 120), 'kind'); kind.setAttribute('aria-label', 'Type');
  const size = named(pickList(MIN_SIZES, grab.minSize, (v) => { grab.minSize = Number(v); render(); }, 160), 'size'); size.setAttribute('aria-label', 'Picture size'); size.hidden = grab.kind !== 'image';
  const find = named(make('input', 'inp'), 'find'); find.placeholder = 'Filter'; find.value = grab.q; find.style.width = '180px'; find.setAttribute('aria-label', 'Filter by name');
  find.oninput = () => { grab.q = find.value; drawGrab(); };
  filters.append(kind, size, find);
  const list = make('div', 'scroller'); list.id = 'glist';
  const foot = make('div', 'ph-row'); foot.id = 'gfoot';
  content.append(titleRow('Grab from this page', named(button('Close', 'bare', '', close), 'close')), filters, list, foot);
  arrowKeys(list, 'input');
  list.onkeydown = (e) => { if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); grabAll(); } else if (e.key === 'Enter') grabDownload(); };
  drawGrab();
}
const grabAll = () => { for (const i of grabVisible()) grab.selected.add(i.url); drawGrab(); };
function drawGrab() {
  const list = $('glist'); if (!list) return;
  list.innerHTML = '';
  const shown = grabVisible();
  if (grab.loading) list.append(make('div', 'empty tt', '<span class="spin"></span>Looking through the page…'));
  else if (grab.error) list.append(make('div', 'empty', esc(grab.error)));
  else if (!shown.length) list.append(make('div', 'empty', grab.items.length ? 'Nothing matches these filters.' : 'Nothing to download here. Try Load more if the page loads as you scroll.'));
  else for (const it of shown) {
    const row = make('label', 'hr grow', `<input type="checkbox"${grab.selected.has(it.url) ? ' checked' : ''}>${icon({ image: 'image', video: 'video', audio: 'sound' }[it.kind] || 'file', 14)}<span class="cut">${esc(it.name)}</span><span class="q r-end">${it.w ? `${it.w} × ${it.h}` : it.size > 0 ? fmtSize(it.size) : ''}</span>`);
    row.title = [it.alt, it.url].filter(Boolean).join('\n');
    if (it.kind === 'image') { const img = make('img', 'peek'); img.loading = 'lazy'; img.alt = ''; img.src = thumbUrl(it); img.onload = () => { if (!it.w && img.naturalWidth) { it.w = img.naturalWidth; it.h = img.naturalHeight; row.querySelector('.q').textContent = `${it.w} × ${it.h}`; } }; img.onerror = () => img.remove(); row.append(img); }
    row.firstChild.onchange = (e) => { if (e.target.checked) grab.selected.add(it.url); else grab.selected.delete(it.url); drawGrabFoot(); };
    list.append(row);
  }
  drawGrabFoot();
}
async function grabDownload() {
  const items = grab.items.filter((i) => grab.selected.has(i.url));
  if (!items.length) return;
  await api.call('grab.download', { items, subfolder: grab.subfolder });
  grab.selected.clear();
  drawGrab();
  const go = $('ggo'); if (go) { go.textContent = `Added ${items.length}`; setTimeout(() => { if (current === 'grabber') drawGrabFoot(); }, 1200); }
}
function drawGrabFoot() {
  const foot = $('gfoot'); if (!foot) return;
  const n = grab.items.filter((i) => grab.selected.has(i.url)).length;
  const more = button('Load more', '', '', () => startGrab(true)); more.title = 'Scroll through the page so more items appear, then look again';
  const own = tickBox('Own folder', grab.subfolder, (on) => { grab.subfolder = on; }); own.title = 'Save into a folder named after the page';
  const go = button(n ? `Download ${n}` : 'Download', 'pri', '', grabDownload); go.disabled = !n; go.id = 'ggo';
  const right = make('span', 'r-end'); right.append(go);
  foot.replaceChildren(button('Select all', 'bare', '', grabAll), button('None', 'bare', '', () => { grab.selected.clear(); drawGrab(); }), more, tickBox('All tabs', grab.allTabs, (on) => { grab.allTabs = on; startGrab(false); }), own, right);
}

// ---- questions ----
/** A question: a small card with a mark, a title, a text, an optional tick box and its answers. */
function question(name, state, title, text, { remember, acts }) {
  if (current && current !== name) reset();
  current = name; place('question');
  content.innerHTML = '';
  content.append(make('div', 'tt', `${state ? mark(state) : ''}<b>${title}</b>`), make('p', '', text));
  if (remember) content.append(remember);
  const row = make('div', 'acts'); row.append(...acts); content.append(row);
  setTimeout(() => acts[0].focus(), 30); // the first answer is the safe one
}
const done = (method, args) => { api.call(method, args); api.call('panel.close'); reset(); };

api.on('popup-ask', (d) => {
  const page = `<b>${esc(hostOf(d.pageUrl) || 'this page')}</b>`; const to = `<b>${esc(shortUrl(d.url))}</b>`;
  let title = 'Open a new window?'; let text = `${page} wants to open ${to}.`;
  if (d.fromClick) { title = 'Open link to another site?'; text = `This link on ${page} opens ${to} in a new tab.`; }
  if (d.reviewed) { title = 'Blocked pop-up'; text = d.reason === 'ad-redirect' ? `NovaDM stopped ${page} from sending this tab to a known ad site, ${to}.` : d.reason === 'ad' ? `NovaDM blocked a pop-up from ${page} because it goes to a known ad site, ${to}.` : `NovaDM blocked a pop-up from ${page} to ${to}.`; }
  const remember = tickBox('Remember my choice for this site', false);
  const answer = (allow) => done('popup.respond', { url: d.url, pageUrl: d.pageUrl, allow, always: remember.firstChild.checked, incognito: !!d.incognito });
  question('popup', '', title, text, { remember, acts: [button(d.reviewed ? 'Keep blocked' : 'Block', 'pri', '', () => answer(false)), button('Open', '', '', () => answer(true))] });
});
api.on('permission-ask', (d) => {
  const what = { media: 'use your camera and microphone', audioCapture: 'use your microphone', videoCapture: 'use your camera', geolocation: 'know your location', notifications: 'show notifications', midi: 'use MIDI devices' }[d.permission] || (d.scheme ? `open ${d.scheme}: links in another app` : `use ${d.permission}`);
  // App links: Remember starts unticked, so one Allow isn't kept by accident (AU-07).
  const remember = tickBox(d.scheme ? `Remember my choice for ${esc(d.scheme)}: links` : 'Remember my choice for this site', !d.scheme);
  const answer = (allow) => done('permission.respond', { ask: d.ask, allow, remember: remember.firstChild.checked });
  question('permission', '', 'Allow this?', `<b>${esc(hostOf(d.origin))}</b> wants to ${esc(what)}.`, { remember, acts: [button('Block', '', '', () => answer(false)), button('Allow', 'pri', '', () => answer(true))] });
});
// Password warnings (breach.js)
api.on('password-warning', (d) => {
  if (current && current !== 'password') return; // a question is open: don't cover it
  const ok = [button('OK', 'pri', '', close)];
  if (d.count) question('password', 'fail', 'This password was found in a data breach', `It appears ${d.count.toLocaleString('en')} time${d.count === 1 ? '' : 's'} in leaked password lists. Change it on <b>${esc(d.site)}</b> and anywhere else you use it.`, { acts: ok });
  else question('password', 'fail', 'Password sent without encryption', `<b>${esc(d.site)}</b> doesn’t use HTTPS, so the password you just entered could be read on the way. Avoid signing in here on public Wi-Fi, and don’t use this password anywhere else.`, { acts: ok });
});
// "When all downloads finish": a countdown before closing, sleep or shutdown.
let afterTimer = null;
api.on('afterdone-ask', (d) => {
  const end = (method) => () => { clearInterval(afterTimer); done(method); };
  question('afterdone', 'done', 'All downloads finished', '', { acts: [button('Cancel', 'pri', '', end('afterdone.cancel')), button('Do it now', '', '', end('afterdone.now'))] });
  const text = content.querySelector('p'); const ends = Date.now() + d.seconds * 1000;
  const tick = () => { const left = Math.max(0, Math.ceil((ends - Date.now()) / 1000)); text.innerHTML = `${esc(d.label)} in <b class="n">${left}</b> second${left === 1 ? '' : 's'}.`; if (!left || current !== 'afterdone') clearInterval(afterTimer); };
  clearInterval(afterTimer); tick(); afterTimer = setInterval(tick, 250);
});

// ---- new download ----
let ask = null; // { reqId, nameEdited, origName, folder, folderChosen, limit }
const queueWords = (q) => `${q.name}, ${q.next ? fmtNext(q.next) : 'starts now'}`;
const queuePick = (list, id) => { const s = pickList((list || [{ id: 'main', name: 'Main' }]).map((q) => [q.id, queueWords(q)]), 'main', null, 220); s.id = id; s.setAttribute('aria-label', 'Queue'); return s; };
const formRow = (form, label, ...things) => { form.append(make('label', '', label), ...things); if (things[0].id) form.children[form.children.length - 1 - things.length].htmlFor = things[0].id; };
async function showFree(dir, node) { const r = await api.call('downloads.freeSpace', { dir }); if (node.isConnected && r.free) node.textContent = `${fmtSize(r.free)} free on this drive`; }

api.on('download-ask', (d) => {
  ask = { reqId: d.reqId, nameEdited: false, origName: d.name, folder: d.folder, limit: 0 };
  // A link you copied gets a small question; Options opens the whole form.
  if (d.origin === 'clipboard') {
    const size = d.size > 0 ? `, ${fmtSize(d.size)}` : '';
    return question('download-ask', '', 'Download the copied link?', `<span id="na-copied">${esc(d.name)}</span><span id="na-size">${size}</span>`, { acts: [button('Download', 'pri', '', () => respondAsk('start')), button('Add paused', '', '', () => respondAsk('paused')), button('Options…', 'bare', '', () => downloadForm(d)), button('Cancel', 'bare', '', close)] });
  }
  downloadForm(d);
});
function downloadForm(d) {
  current = 'download-ask'; place('dialog');
  content.innerHTML = '';
  content.append(make('h1', '', `New download${d.incognito ? ' <span class="q" style="font:inherit;font-size:13px">in a private tab</span>' : ''}`));
  const form = make('div', 'form');
  const name = make('input', 'inp'); name.id = 'na-name'; name.spellcheck = false; name.value = d.name;
  name.oninput = () => { ask.nameEdited = name.value !== ask.origName; };
  formRow(form, 'File name', name);
  const size = make('span', '', `<b class="n" id="na-size">${d.size > 0 ? (d.sizeIsEstimate ? 'About ' : '') + fmtSize(d.size) : d.kind === 'hls' ? 'Stream' : 'Checking…'}</b> <span class="q" id="na-free"></span>`);
  formRow(form, 'Size', size);
  const from = make('span', 'cut', esc(hostOf(d.url))); from.title = d.url;
  formRow(form, 'From', from);
  const folder = make('input', 'inp'); folder.id = 'na-folder'; folder.readOnly = true;
  const pair = make('span', 'pair'); const change = button('Change', '', '', async () => { const r = await api.call('add.chooseFolder', { current: ask.folder }); if (r && r.folder && ask) { ask.folderChosen = true; showAskFolder(r.folder); } }); change.id = 'na-change';
  pair.append(folder, change); form.append(Object.assign(make('label', '', 'Save to'), { htmlFor: 'na-folder' }), pair);
  const queue = make('span'); queue.append(queuePick(d.queues, 'na-queue')); form.append(Object.assign(make('label', '', 'Queue'), { htmlFor: 'na-queue' }), queue);
  content.append(form);
  if (d.torrent) {
    if (d.torrent.files && d.torrent.files.length > 1) content.append(fileList(d.torrent.files, 'na-files'));
    else if (d.torrent.magnet) content.append(make('p', 'note', 'You can choose the files once the torrent’s details have arrived from other computers.'));
  }
  const more = make('details', '', `<summary class="fold">${icon('down', 12)}More options</summary>`);
  const extra = make('div', 'form');
  const limit = make('span', 'ck'); limit.style.gap = '4px'; limit.append(limitPick(0, (v) => { ask.limit = v; }), make('span', 'q', 'or a number in KB/s'));
  extra.append(make('label', '', 'Speed limit'), limit);
  const hash = make('input', 'inp'); hash.id = 'na-hash'; hash.placeholder = 'Optional: MD5, SHA-1, SHA-256 or SHA-512'; hash.spellcheck = false;
  formRow(extra, 'Checksum', hash);
  const dont = tickBox('Don’t ask again: start downloads right away', false); dont.firstChild.id = 'na-dontask';
  extra.append(make('span'), dont);
  more.append(extra); content.append(more);
  if (d.duplicate) {
    const line = make('div', 'gd', `${mark('wait')}<div><b class="cut">${esc(d.duplicate.name)}</b><small>${d.duplicate.state === 'done' ? 'You already downloaded this link.' : 'This link is already in your list.'}</small></div>`);
    line.style.marginTop = '12px';
    if (d.duplicate.state !== 'done') line.append(button('Resume that one', '', '', () => respondAsk('resumeExisting')));
    content.append(line);
  }
  const warn = make('p', 'note'); warn.id = 'na-warn'; warn.hidden = true; warn.style.color = 'var(--stop)'; content.append(warn);
  const acts = make('div', 'acts'); const right = make('span', 'r-end'); const go = button('Download', 'pri', 'download', () => respondAsk('start')); go.id = 'na-go';
  right.append(button('Add paused', '', '', () => respondAsk('paused')), go); acts.append(button('Cancel', 'bare', '', close), right); content.append(acts);
  content.onkeydown = (e) => { if (e.key === 'Enter' && current === 'download-ask' && (e.ctrlKey || e.target.matches('input'))) { e.preventDefault(); respondAsk(e.ctrlKey ? 'paused' : 'start'); } };
  showAskFolder(d.folder);
  setTimeout(() => { name.focus(); const dot = /\.tar\.\w+$/i.test(name.value) ? name.value.search(/\.tar\.\w+$/i) : name.value.lastIndexOf('.'); name.setSelectionRange(0, dot > 0 ? dot : name.value.length); }, 30);
}
function showAskFolder(f) {
  if (!ask) return;
  ask.folder = f;
  const x = $('na-folder');
  if (x) { x.value = f; x.title = f; showFree(f, $('na-free')); }
}
api.on('download-ask-update', (d) => {
  if (current !== 'download-ask' || !ask || ask.reqId !== d.reqId) return;
  const size = $('na-size'); const copied = $('na-copied');
  if (d.size > 0) size.textContent = (copied ? ', ' : '') + fmtSize(d.size);
  else if (size.textContent === 'Checking…') size.textContent = 'Unknown';
  if (d.name && !ask.nameEdited) { const n = $('na-name'); if (n) n.value = d.name; else copied.textContent = d.name; ask.origName = d.name; }
  if (d.folder && !ask.folderChosen) showAskFolder(d.folder);
  if (d.warning) { const w = $('na-warn'); if (w) { w.textContent = d.warning; w.hidden = false; } }
});
function respondAsk(action) {
  if (!ask) return;
  const v = (id) => { const e = $(id); return e ? e.value : ''; };
  const dont = $('na-dontask'); const a = ask;
  ask = null;
  api.call('add.respond', {
    reqId: a.reqId, action, name: a.nameEdited ? v('na-name').trim() : '', folder: a.folder, speedLimitKBps: a.limit, checksum: v('na-hash').trim(),
    dontAsk: !!(dont && dont.checked), queue: v('na-queue') || 'main', selected: checkedFiles('na-files'),
  });
  content.onkeydown = null;
  reset();
}
/** Files or links to choose from, all ticked; checkedFiles() gives the ticked indexes (0-based) or undefined. */
function tickList(rows, id) {
  const wrap = make('div', 'card files'); wrap.id = id;
  rows.forEach(([name, sub], i) => wrap.append(make('label', 'hr', `<input type="checkbox" data-i="${i}" checked><span class="cut">${esc(name)}</span>${sub}`)));
  arrowKeys(wrap, 'input');
  return wrap;
}
const fileList = (files, id) => tickList(files.map((f) => [f.path, `<span class="q">${fmtSize(f.length)}</span>`]), id);
function checkedFiles(id) { const w = $(id); return w ? [...w.querySelectorAll('input:checked')].map((c) => Number(c.dataset.i)) : undefined; }
/** The foot of a dialog with a tick list: All, None, Cancel and "Download n". */
function tickFoot(list, start) {
  const acts = make('div', 'acts'); const right = make('span', 'r-end');
  const go = button('', 'pri', '', start); go.id = 'la-go';
  const upd = () => { const n = list.querySelectorAll('input:checked').length; go.textContent = n ? `Download ${n}` : 'Download'; go.disabled = !n; };
  const all = (on) => () => { for (const c of list.querySelectorAll('input')) c.checked = on; upd(); };
  right.append(button('Cancel', '', '', close), go);
  acts.append(button('Select all', 'bare', '', all(true)), button('None', 'bare', '', all(false)), right);
  list.addEventListener('change', upd); upd();
  setTimeout(() => go.focus(), 30);
  return acts;
}
// A magnet link's details have arrived: which files to download?
api.on('torrent-files', (d) => {
  current = 'torrent-files'; place('dialog'); content.innerHTML = '';
  const list = fileList(d.files, 'tf-files');
  content.append(make('h1', '', 'Choose files'), make('p', 'q', `${esc(d.name)}, ${d.files.length} files`), list, tickFoot(list, () => { api.call('add.respond', { reqId: d.reqId, action: 'start', selected: checkedFiles('tf-files') }); reset(); }));
});
// Several links at once: pick which to download.
api.on('links-ask', (d) => {
  current = 'links-ask'; place('dialog'); content.innerHTML = '';
  let folder = '';
  const list = tickList(d.links.map((l) => [l.name, `<span class="q cut" style="max-width:45%" title="${esc(l.url)}">${esc(hostOf(l.url))}</span>`]), 'la-links');
  const form = make('div', 'form'); const where = make('input', 'inp'); where.id = 'la-folder'; where.readOnly = true; where.value = 'Sorted by file type';
  const pair = make('span', 'pair'); pair.append(where, button('Change', '', '', async () => { const r = await api.call('add.chooseFolder', { current: d.folder }); if (r && r.folder && current === 'links-ask') { folder = r.folder; where.value = folder; } }));
  const q = make('span'); q.append(queuePick(d.queues, 'la-queue'));
  form.append(Object.assign(make('label', '', 'Save to'), { htmlFor: 'la-folder' }), pair, Object.assign(make('label', '', 'Queue'), { htmlFor: 'la-queue' }), q);
  content.append(make('h1', '', d.origin === 'clipboard' ? `${d.links.length} download links copied` : `Download ${d.links.length} links`), list, form, tickFoot(list, () => { api.call('add.respond', { reqId: d.reqId, action: 'start', selected: checkedFiles('la-links'), folder, queue: $('la-queue').value }); reset(); }));
});

// ---- the page's size, from the address bar ----
async function renderZoom() {
  const set = async (to) => { value.textContent = `${await api.call('page.zoom', { to })}%`; };
  const value = make('b'); value.setAttribute('role', 'status');
  const row = make('div', 'zoom'); const reset100 = button('Reset', '', '', () => set('reset'));
  row.append(value, iconButton('Smaller (Ctrl+−)', 'min', 14, () => set('out')), iconButton('Larger (Ctrl++)', 'plus', 14, () => set('in')), reset100);
  content.replaceChildren(row); pop.setAttribute('aria-label', 'Page size');
  await set();
  reset100.focus();
}

// ---- bookmark popup (the star, Ctrl+D): name, folder, Done, Remove ----
let bmPop = null; // { id, title, input }
let bmSeq = 0; // the newest popup wins when two open in quick succession
function commitBookmark() {
  if (!bmPop) return;
  const { id, title, input } = bmPop;
  bmPop = null;
  const name = input.value.trim();
  if (name && name !== title) api.call('bookmarks.update', { id, title: name });
}
api.on('bookmark-popup', async (d) => {
  if (current) reset();
  current = 'bookmark'; placed = null;
  const W = 340; const right = d.anchor ? d.anchor.right : innerWidth - 150;
  pop.hidden = false; pop.className = 'menu toast bmp in'; $('backdrop').hidden = false; $('backdrop').classList.remove('dim');
  pop.style.cssText = `width:${W}px;left:${Math.max(8, Math.min(innerWidth - W - 8, right - W))}px;top:0`;
  const mine = ++bmSeq;
  const state = await api.call('bookmarks.state');
  if (mine !== bmSeq || current !== 'bookmark') return;
  content.innerHTML = '';
  let nodes = state.nodes; let parent = d.parent;
  const nameOf = (id) => (id === 'bar' ? 'Bookmarks bar' : id === 'other' ? 'Other bookmarks' : (nodes.find((n) => n.id === id) || {}).title || 'Folder');
  const input = make('input', 'inp'); input.id = 'bm-name'; input.value = d.title; input.spellcheck = false; input.placeholder = 'Name';
  bmPop = { id: d.id, title: d.title, input };
  const sel = make('select', 'inp bmsel'); sel.id = 'bm-folder'; sel.style.width = '100%';
  const tree = make('div'); tree.hidden = true;
  const fill = () => {
    const ids = [...new Set([...d.recent.map((f) => f.id).filter((id) => nodes.some((n) => n.id === id)), 'bar', 'other', parent])];
    sel.replaceChildren(...ids.map((id) => new Option(nameOf(id), id)), new Option('Choose another folder…', '__choose'));
    sel.value = String(parent);
  };
  const moveTo = (p) => { parent = p; fill(); api.call('bookmarks.move', { id: d.id, parent: p, index: 1e6 }); api.call('bookmarks.useFolder', { id: p }); };
  // The whole folder tree, to pick a folder or make a new one.
  let picked = parent;
  const drawTree = () => {
    const rows = make('div', 'card bmtree');
    const row = (id, label, depth) => { const r = make('button', `bmrow cut${String(id) === String(picked) ? ' sel' : ''}`, esc(label)); r.style.paddingLeft = `${12 + depth * 16}px`; r.onclick = () => { picked = id; drawTree(); }; rows.append(r); };
    const walk = (p, depth) => { for (const f of nodes.filter((n) => n.parent === p && n.type === 'folder')) { row(f.id, f.title, depth); walk(f.id, depth + 1); } };
    row('bar', 'Bookmarks bar', 0); walk('bar', 1); row('other', 'Other bookmarks', 0); walk('other', 1);
    arrowKeys(rows, '.bmrow');
    const acts = make('div', 'bmnew'); const name = make('input', 'inp'); name.placeholder = 'New folder name';
    const create = button('Create', '', '', async () => {
      const t = name.value.trim();
      if (!t) return name.focus();
      const r = await api.call('bookmarks.newFolder', { title: t, parent: picked });
      nodes = (await api.call('bookmarks.state')).nodes; picked = r.id; drawTree();
    });
    name.onkeydown = (e) => { if (e.key === 'Enter') create.click(); };
    acts.append(name, create, button('Choose', 'pri', '', () => { tree.hidden = true; moveTo(picked); }));
    tree.replaceChildren(rows, acts);
  };
  sel.onchange = () => {
    if (sel.value === '__choose') { picked = parent; drawTree(); tree.hidden = false; sel.value = String(parent); return; }
    tree.hidden = true;
    moveTo(/^\d+$/.test(sel.value) ? Number(sel.value) : sel.value);
  };
  fill();
  const form = make('div', 'form bmform'); formRow(form, 'Name', input); formRow(form, 'Folder', sel);
  const acts = make('div', 'acts'); const end = make('span', 'r-end');
  const ok = button('Done', 'pri', '', close); end.append(ok);
  acts.append(button('Remove', 'bare red', '', () => { bmPop = null; done('bookmarks.remove', { id: d.id }); }), end);
  input.onkeydown = (e) => { if (e.key === 'Enter') ok.click(); };
  content.append(make('div', 'tt', `${d.fresh ? mark('done') : ''}<b>${d.fresh ? 'Bookmark added' : 'Edit bookmark'}</b>`), form, tree, acts);
  setTimeout(() => { input.focus(); input.select(); }, 30);
});

// ---- notices: a mark, what happened and the button that helps. Good news leaves after 6 seconds; a failure stays. ----
function showNotice(d) {
  const n = make('div', `toast${d.state === 'fail' ? ' fail' : ''}`, `<div class="tt">${mark(d.state)}<b>${esc(d.title)}</b></div>${d.body ? `<p>${esc(d.body)}</p>` : ''}`);
  const gone = () => { n.remove(); sizeNotices(); };
  n.gone = gone;
  n.firstChild.append(iconButton('Close', 'close', 12, gone));
  if (d.actions.length) { const acts = make('div', 'acts'); d.actions.forEach((label, action) => acts.append(button(esc(label), '', '', () => { api.call('notice.act', { id: d.id, action }); gone(); }))); n.append(acts); }
  const host = $('notices');
  host.append(n);
  while (host.children.length > 4) (host.querySelector('.toast:not(.fail)') || host.firstChild).remove(); // a failure stays until it's closed
  if (d.state !== 'fail') { const leave = () => setTimeout(() => { if (n.matches(':hover, :focus-within')) leave(); else if (n.isConnected) gone(); }, 6000); leave(); }
  sizeNotices();
}
function sizeNotices() { const h = $('notices').offsetHeight; api.call('notice.size', { height: h ? h + 32 : 0 }); }
function closeNotice() { const last = $('notices').lastElementChild; if (last) last.gone(); }
api.on('notice', showNotice);
api.on('notice-focus', () => { const last = $('notices').lastElementChild; if (last) (last.querySelector('.acts .btn') || last.querySelector('.icb')).focus(); });
