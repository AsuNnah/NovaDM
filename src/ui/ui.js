'use strict';
// Icons, status marks and the logo for every NovaDM page. Load it before the page's own script.
// Icons are drawn on a 20 px grid with 1.5 px lines. In a page's HTML, <i data-ic="pause" data-s="14"></i> becomes one.
const ICONS = {
  download: 'M10 3v10M5.5 8.5 10 13l4.5-4.5M4 17h12', pause: 'M7 4v12M13 4v12', resume: 'M6 4v12l10-6z', retry: 'M16 10a6 6 0 1 1-2-4.5M16 2.5v4h-4',
  shield: 'M10 2.5 16 5v5c0 3.5-2.4 6-6 7.5C6.4 16 4 13.5 4 10V5z', queue: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6v4l3 2', video: 'M3 4.5h14v11H3zM8.5 7.5v5l4-2.5z',
  folder: 'M3 5h5l2 2h7v9H3z', file: 'M5 2.5h7l3 3v12H5zM11.5 2.5v3.5H15', back: 'M12 4 6 10l6 6', forward: 'M8 4l6 6-6 6', menu: 'M3 6h14M3 10h14M3 14h14', close: 'M5 5l10 10M15 5 5 15',
  pip: 'M3 4h14v12H3zM10 10h5v4h-5z', plus: 'M10 4v12M4 10h12', more: 'M4 10h1.5M9.25 10h1.5M14.5 10h1.5', min: 'M5 10h10', max: 'M5.5 5.5h9v9h-9z',
  star: 'M10 2.5l2.3 4.9 5.2.5-3.9 3.6 1.1 5.2L10 14l-4.7 2.7 1.1-5.2L2.5 7.9l5.2-.5z', reader: 'M3 4h14M3 8h14M3 12h14M3 16h8',
  grab: 'M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4M7.5 7.5h5v5h-5z', search: 'M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM12.5 12.5 17 17', lock: 'M4.5 9h11v8h-11zM7 9V6a3 3 0 0 1 6 0v3',
  globe: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM3 10h14M10 3c-3.5 4-3.5 10 0 14M10 3c3.5 4 3.5 10 0 14', down: 'M5 8l5 5 5-5', right: 'M8 5l5 5-5 5',
  levers: 'M3 6h7M14 6h3M3 14h3M10 14h7M12 3v6M8 11v6', image: 'M3 4h14v12H3zM3 13.5l4-4 4 4 2-2 4 4', trash: 'M4 6h12M8 6V3.5h4V6M5.5 6l1 11h7l1-11',
  plug: 'M7 3v4M13 3v4M5 7h10v3a5 5 0 0 1-10 0zM10 15v3', window: 'M3 4h14v12H3zM3 8h14', private: 'M2.5 10c3-5 12-5 15 0-3 5-12 5-15 0zM4 16 16 4',
  flag: 'M5 17V3h10l-2.5 3.5L15 10H5', info: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 9v5M10 5.5v2', keys: 'M2 5h16v10H2zM5 8.5h1.5M9.25 8.5h1.5M13.5 8.5H15M6 12h8',
  pc: 'M3 4h14v9H3zM7 16.5h6M10 13v3.5', sound: 'M3 8h3l4-4v12l-4-4H3zM13 7c1.5 2 1.5 4 0 6', muted: 'M3 8h3l4-4v12l-4-4H3zM13 8l4 4M17 8l-4 4', popup: 'M3 6h10v10H3zM7 3h10v10',
};
const MARKS = {
  run: '<path d="M2 1.5 9 5.5 2 9.5z" fill="currentColor"/>', pause: '<path d="M2 1.5h2.5v8H2zM6.5 1.5H9v8H6.5z" fill="currentColor"/>',
  wait: '<circle cx="5.5" cy="5.5" r="3.7" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  fail: '<path d="M2 2l7 7M9 2 2 9" stroke="currentColor" stroke-width="2"/>', done: '<path d="M1.5 5.5 4.5 8.5 9.5 2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>',
};
const icon = (name, size = 16) => `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
const mark = (state) => `<svg class="mk ${state}" viewBox="0 0 11 11" width="11" height="11" aria-hidden="true">${MARKS[state]}</svg>`;

// The logo, Track N: an N whose top right corner is a block in the accent colour, set apart by a gap. Each size has its own pixel grid, so it stays sharp.
const LOGO = {
  16: ['M2 14V2h3l6 7.5V6h3v8h-3L5 6.5V14z', 'M10 2h4v3h-4z'],
  32: ['M5 27V5h5l12 15V12h5v15h-5L10 12v15z', 'M19 5h8v5h-8z'],
  48: ['M8 40V8h7l18 22V19h7v21h-7L15 18v22z', 'M29 8h11v8H29z'],
};
/** `mono` is one colour. */
function trackN(size, mono = false) {
  const g = size < 24 ? 16 : size < 40 ? 32 : 48;
  const [n, block] = LOGO[g];
  return `<svg class="logo" viewBox="0 0 ${g} ${g}" width="${size}" height="${size}" aria-hidden="true"><path fill="currentColor" d="${n}"/><path fill="${mono ? 'currentColor' : 'var(--accent)'}" d="${block}"/></svg>`;
}

function drawIcons(root = document) {
  for (const e of root.querySelectorAll('[data-ic]')) e.outerHTML = e.dataset.ic === 'logo' ? trackN(Number(e.dataset.s) || 16) : icon(e.dataset.ic, Number(e.dataset.s) || 16);
}
drawIcons();

// Small builders every page uses.
/** An element with a class and (already escaped) HTML. */
function make(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
/** A button: label, extra classes (pri bare red stop sm), an icon before the label, and what it does. */
function button(label, cls, ic, fn) {
  const b = make('button', `btn ${cls || ''}`.trim(), (ic ? icon(ic, 14) : '') + label);
  b.type = 'button';
  if (fn) b.onclick = fn;
  return b;
}
/** A square button with only an icon; `name` is what it's called. */
function iconButton(name, ic, size, fn) { const b = make('button', 'icb', icon(ic, size)); b.type = 'button'; b.title = name; b.setAttribute('aria-label', name); if (fn) b.onclick = fn; return b; }
/** A tick box with its words. */
function tickBox(label, on, fn) { const l = make('label', 'ck', `<input type="checkbox"${on ? ' checked' : ''}><span>${label}</span>`); if (fn) l.firstChild.onchange = () => fn(l.firstChild.checked); return l; }
/** A list to pick one of: [[value, label]…]. */
function pickList(options, value, fn, width) {
  const s = make('select', 'inp');
  for (const [v, label] of options) s.add(new Option(label, v));
  s.value = String(value);
  if (width) s.style.width = `${width}px`;
  if (fn) s.onchange = () => fn(s.value);
  return s;
}
// The keys of an open dropdown list are its own: Escape closes the list, not the panel around it.
window.addEventListener('keydown', (e) => { if (e.target.closest && e.target.closest('select:open')) e.stopImmediatePropagation(); }, true);
/** Up, Down, Home and End move between the things in `host` that match `selector`. */
function arrowKeys(host, selector) {
  host.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (!step || e.target.matches('select, textarea, input:not([type=checkbox])')) return;
    const all = [...host.querySelectorAll(selector)].filter((x) => x.offsetParent && !x.disabled);
    if (!all.length) return;
    e.preventDefault();
    const i = all.findIndex((x) => x === document.activeElement || x.contains(document.activeElement));
    all[Math.max(0, Math.min(all.length - 1, i < 0 && step > 0 ? 0 : i + step))].focus();
  });
}
/** A menu: [icon, label, shortcut, action, 'red'] each, or '-' for a line. Arrow keys, Enter, and Esc work in it. */
function menuList(items, done) {
  const m = make('div', 'menu'); m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === '-') { m.append(make('hr')); continue; }
    const [ic, label, keys, fn, cls] = it;
    const b = make('button', `mi ${cls || ''}`.trim(), `${ic ? icon(ic, 15) : '<i></i>'}<span>${label}</span><kbd>${keys || ''}</kbd>`);
    b.setAttribute('role', 'menuitem'); b.type = 'button';
    b.onclick = () => { if (done) done(); fn(); };
    b.onmousemove = () => b.focus({ preventScroll: true });
    m.append(b);
  }
  arrowKeys(m, '.mi');
  return m;
}
/** Opens a menu at a point or under an element, and gives the focus back when it closes. */
let openedMenu = null;
function popMenu(at, items, width) {
  closeMenu();
  const back = document.activeElement;
  const m = menuList(items, closeMenu);
  m.classList.add('popmenu');
  if (width) m.style.minWidth = `${width}px`;
  document.body.append(m);
  const r = at.getBoundingClientRect ? at.getBoundingClientRect() : { right: at.x + m.offsetWidth, bottom: at.y, top: at.y };
  const below = r.bottom + 4;
  m.style.left = `${Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth))}px`;
  m.style.top = `${Math.max(8, below + m.offsetHeight > innerHeight - 8 ? r.top - m.offsetHeight - 4 : below)}px`;
  openedMenu = { m, back };
  m.querySelector('.mi').focus();
  return m;
}
function closeMenu() { if (!openedMenu) return false; const { m, back } = openedMenu; openedMenu = null; m.remove(); if (back && back.isConnected) back.focus(); return true; }
document.addEventListener('pointerdown', (e) => { if (openedMenu && !openedMenu.m.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (openedMenu && (e.key === 'Escape' || e.key === 'Tab')) { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); } }, true);

/** A speed limit in KB/s as words: No limit, the usual speeds, or a number of your own. fn(kbps, final): final is false while the number is still being typed. */
function limitPick(value, fn, width) {
  const box = make('span', 'pair');
  const STEPS = [[0, 'No limit'], [500, '500 KB/s'], [1024, '1 MB/s'], [2048, '2 MB/s'], [5120, '5 MB/s'], [10240, '10 MB/s'], [51200, '50 MB/s']];
  const has = STEPS.some(([v]) => v === value);
  const sel = pickList([...STEPS, ...(has ? [] : [[value, `${value} KB/s`]]), ['own', 'A number…']], value, (v) => {
    if (v !== 'own') return fn(Number(v), true);
    const inp = make('input', 'inp'); inp.type = 'number'; inp.min = 0; inp.value = value || ''; inp.setAttribute('aria-label', 'Speed limit in KB/s'); inp.placeholder = 'KB/s'; inp.style.width = `${width || 110}px`;
    const give = (final) => () => fn(Math.max(0, Math.round(Number(inp.value) || 0)), final);
    inp.oninput = give(false); inp.onchange = give(true);
    sel.replaceWith(inp); inp.focus();
  }, width || 110);
  sel.setAttribute('aria-label', 'Speed limit');
  box.append(sel);
  return box;
}

// NovaDM's own pages use the toolbar's icons in tabs and lists; the new tab page and the rest use the logo.
const OWN_ICONS = { downloads: 'download', settings: 'levers', history: 'queue', bookmarks: 'star', reader: 'reader' };
const ownIcon = (url) => { const m = /^novadm:\/\/([a-z]+)/.exec(url || 'novadm://newtab'); return m ? OWN_ICONS[m[1]] || 'logo' : ''; };
/** The icon of a page: NovaDM's own, the site's, or a globe. */
const pageIcon = (url, favicon, size = 14) => { const own = ownIcon(url); return own === 'logo' ? trackN(size) : own ? icon(own, size) : favicon ? `<img src="${String(favicon).replace(/"/g, '&quot;')}" alt="" width="${size}" height="${size}">` : icon('globe', size); };

/**
 * A dialog in the middle of the page (the browser keeps the focus in it and closes it with Esc).
 * `buttons`: [label, class, what it does], the last one the main one; return false to keep it open.
 */
function dialogBox(title, body, buttons) {
  closeMenu();
  const d = make('dialog', 'dlg', `<h2>${title}</h2>`);
  d.setAttribute('aria-label', d.firstChild.textContent); // `title` is escaped HTML
  if (typeof body === 'string') d.append(make('p', '', body)); else if (body) d.append(body);
  const right = make('span', 'r-end');
  for (const [label, cls, fn] of buttons) right.append(button(label, cls, '', async () => { if (!fn || (await fn(d)) !== false) d.close(); }));
  const acts = make('div', 'acts'); acts.append(right); d.append(acts);
  d.addEventListener('mousedown', (e) => { if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); } });
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  return d;
}
/** Runs a redraw that comes by itself, but never between a press and its release: the button under the pointer would be replaced and the click lost. The newest one waits. */
let pressing = false; let waiting = null;
function redraw(fn) { if (pressing) waiting = fn; else fn(); }
{
  const free = () => { pressing = false; setTimeout(() => { if (waiting && !pressing) { const fn = waiting; waiting = null; fn(); } }, 0); }; // after the click ran
  document.addEventListener('pointerdown', () => { pressing = true; }, true);
  for (const e of ['pointerup', 'pointercancel']) document.addEventListener(e, free, true);
  window.addEventListener('blur', free);
}

/** One of a page's own addresses, for history.pushState. A private window's page keeps its mark, so a reload still looks and acts private. */
const ownUrl = (page, section) => { const q = new URLSearchParams(location.search).has('private') ? ['private=1'] : []; if (section) q.unshift(`section=${section}`); return page + (q.length ? `?${q.join('&')}` : ''); };
