'use strict';
const api = window.novadm;
const pop = document.getElementById('pop');
const content = document.getElementById('content');
let current = null; // 'media' | 'downloads' | 'shields' | 'menu' | 'popup' | 'permission'
let mediaData = { items: [], count: 0, eme: '' };
let dlData = { list: [], summary: {} };
let shieldsData = {};
let addonsData = { missing: [] };

// Position and size of each popover (under its toolbar button; grabber and prompts centered).
const PLACE = {
  media: { right: '186px', width: '380px' },
  grabber: { left: '50%', right: 'auto', transform: 'translateX(-50%)', width: 'min(940px, calc(100% - 32px))', height: 'calc(100% - 24px)' },
  downloads: { right: '102px', width: '400px' },
  shields: { right: '206px', width: '320px' },
  menu: { right: '12px', width: '290px' },
  prompt: { left: '50%', right: 'auto', transform: 'translateX(-50%)', width: '420px' },
  dialog: { left: '50%', right: 'auto', transform: 'translateX(-50%)', width: '480px', top: '40px' },
  bookmark: { width: '340px' },
  history: { right: '220px', width: '360px', height: 'min(500px, calc(100% - 20px))' },
  tabsearch: { left: '50%', right: 'auto', transform: 'translateX(-50%)', width: '520px', top: '8px' },
};
function place(name) {
  pop.removeAttribute('style');
  pop.className = '';
  Object.assign(pop.style, PLACE[name] || PLACE.menu);
  if (name === 'grabber') pop.classList.add('grab');
  if (name === 'prompt') pop.classList.add('prompt');
  if (name === 'bookmark') pop.classList.add('bmp');
  if (name === 'dialog') pop.classList.add('prompt', 'dlg');
  void pop.offsetWidth; // restart the entrance animation
  pop.classList.add('in');
}

function close() { if (current === 'bookmark') commitBookmark(); api.call('panel.close'); current = null; pressed = false; }
document.getElementById('backdrop').addEventListener('mousedown', close);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

api.on('open-panel', (d) => {
  pressed = false; // a new opening: no press from before counts
  if (d.toggle && current === d.name) return close();
  if (d.name === 'history') hist.menu = false;
  if (d.name === 'media' && current !== 'media') ytdlpView = null;
  current = d.name;
  place(d.name);
  anchored = d.anchor ? { name: d.name, fromRight: d.anchor.fromRight } : null;
  alignToButton();
  if (d.name === 'grabber') startGrab();
  render();
});
api.on('close-panel', () => { current = null; });
// Under the button that opened it, its right edge on the button's. The toolbar's buttons stay at the same distance from
// the right edge when the window is resized, so the panel keeps that distance too (the fixed offsets above drift).
let anchored = null;
function alignToButton() {
  if (!anchored || anchored.name !== current) return;
  const left = window.innerWidth - anchored.fromRight - pop.offsetWidth;
  Object.assign(pop.style, { right: 'auto', left: Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, left)) + 'px' });
}
window.addEventListener('resize', alignToButton);
// Owner (1.8.6, 1.9.1): a panel belongs to the tab you left, so it closes on a tab switch. A question waiting for an
// answer (a page's dialog, a prompt) stays.
api.on('tab-switched', () => { if (current && current !== 'prompt' && current !== 'dialog') close(); });
api.on('media', (d) => { mediaData = d; if (d.ytdlpAuto) ytdlpView = null; if (current === 'media') render(); });
// The list comes several times a second while downloads run: redrawing it under the user's hands wiped a link being
// typed and lost clicks. While busy the update waits; it is drawn when the user lets go (AU-27).
let pressed = false; let dlHeld = false;
function busy() { const a = document.activeElement; return (!!a && a.tagName === 'INPUT' && !!a.value && content.contains(a)) || pressed; }
function drawHeld() { if (dlHeld && !busy()) { dlHeld = false; if (current === 'downloads') render(); } }
document.addEventListener('pointerdown', () => { pressed = true; }, true);
document.addEventListener('pointerup', () => { pressed = false; setTimeout(drawHeld, 0); }, true); // after the click ran
document.addEventListener('focusout', () => setTimeout(drawHeld, 0), true);
// A press that never sees its release (the panel closed on mousedown, or the release landed in another view) must
// not hold the list for good.
const letGo = () => { pressed = false; };
document.addEventListener('pointercancel', letGo, true);
window.addEventListener('blur', letGo);
api.on('downloads', (d) => { dlData = d; if (current !== 'downloads') return; if (busy()) dlHeld = true; else render(); });
api.on('shields', (d) => { shieldsData = d; if (current === 'shields') render(); });
api.on('addons', (d) => { addonsData = d; if (current === 'menu') render(); });
api.call('addons.state').then((d) => { addonsData = d; }).catch(() => {});
api.on('popup-ask', (d) => showPopupPrompt(d));
api.on('permission-ask', (d) => showPermissionPrompt(d));
api.on('download-ask', (d) => showDownloadAsk(d));
api.on('download-ask-update', (d) => updateDownloadAsk(d));
api.on('links-ask', (d) => showLinksAsk(d));
api.on('afterdone-ask', (d) => showAfterDone(d));
api.on('torrent-files', (d) => showTorrentFiles(d));
api.on('password-warning', (d) => showPasswordWarning(d));

// ---- bookmark popup (the star / Ctrl+D): name, folder, Done, Remove ----
let bmPop = null; // { id, title, name input }
let bmSeq = 0; // the newest popup wins when two open in quick succession
api.on('bookmark-popup', (d) => showBookmarkPopup(d));
function commitBookmark() {
  if (!bmPop) return;
  const { id, title, input } = bmPop;
  bmPop = null;
  const name = input.value.trim();
  if (name && name !== title) api.call('bookmarks.update', { id, title: name });
}
async function showBookmarkPopup(d) {
  current = 'bookmark'; place('bookmark');
  const W = 340;
  const right = d.anchor ? d.anchor.right : window.innerWidth - 150;
  Object.assign(pop.style, { left: Math.max(8, Math.min(window.innerWidth - W - 8, right - W)) + 'px', right: 'auto', top: ((d.anchor ? d.anchor.bottom : 80) + 6) + 'px' });
  content.innerHTML = '';
  const mine = ++bmSeq;
  const state = await api.call('bookmarks.state');
  if (mine !== bmSeq || current !== 'bookmark') return;
  let nodes = state.nodes;
  let parent = d.parent;
  const nameOf = (id) => (id === 'bar' ? 'Bookmarks bar' : id === 'other' ? 'Other bookmarks' : (nodes.find((n) => n.id === id) || {}).title || 'Folder');
  content.append(el('div', 'hdr', `<div class="t">${d.fresh ? 'Bookmark added' : 'Edit bookmark'}</div>`));
  const body = el('div', 'bmpop');
  const input = el('input', 'inp');
  input.value = d.title; input.spellcheck = false; input.placeholder = 'Name';
  bmPop = { id: d.id, title: d.title, input };
  const sel = el('select', 'bmsel');
  const tree = el('div', 'bmtree'); tree.hidden = true;
  const fill = () => {
    sel.innerHTML = '';
    const seen = new Set();
    const opt = (v, label) => { if (seen.has(v)) return; seen.add(v); const o = el('option'); o.value = String(v); o.textContent = label; sel.append(o); };
    for (const f of d.recent) if (nodes.some((n) => n.id === f.id)) opt(f.id, nameOf(f.id));
    opt('bar', 'Bookmarks bar'); opt('other', 'Other bookmarks'); opt(parent, nameOf(parent));
    const more = el('option'); more.value = '__choose'; more.textContent = 'Choose another folder…'; sel.append(more);
    sel.value = String(parent);
  };
  const moveTo = (p) => {
    parent = p; fill();
    api.call('bookmarks.move', { id: d.id, parent: p, index: 1e6 });
    api.call('bookmarks.useFolder', { id: p });
  };
  // The whole folder tree, to pick a folder or make a new one.
  let picked = parent;
  const drawTree = () => {
    tree.innerHTML = '';
    const row = (id, label, depth) => {
      const r = el('div', 'bmrow' + (String(id) === String(picked) ? ' sel' : ''), esc(label));
      r.style.paddingLeft = (10 + depth * 16) + 'px';
      r.onclick = () => { picked = id; drawTree(); };
      tree.append(r);
    };
    const walk = (p, depth) => { for (const f of nodes.filter((n) => n.parent === p && n.type === 'folder')) { row(f.id, f.title, depth); walk(f.id, depth + 1); } };
    row('bar', 'Bookmarks bar', 0); walk('bar', 1);
    row('other', 'Other bookmarks', 0); walk('other', 1);
    const acts = el('div', 'bmnew');
    const name = el('input', 'inp'); name.placeholder = 'New folder name';
    const make = el('button', 'btn sm', 'Create');
    make.onclick = async () => {
      const t = name.value.trim();
      if (!t) return name.focus();
      const r = await api.call('bookmarks.newFolder', { title: t, parent: picked });
      nodes = (await api.call('bookmarks.state')).nodes;
      picked = r.id; drawTree();
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') make.click(); });
    const use = el('button', 'btn sm pri', 'Choose');
    use.onclick = () => { tree.hidden = true; moveTo(picked); };
    acts.append(name, make, use);
    tree.append(acts);
  };
  sel.onchange = () => {
    if (sel.value === '__choose') { picked = parent; drawTree(); tree.hidden = false; sel.value = String(parent); return; }
    tree.hidden = true;
    moveTo(/^\d+$/.test(sel.value) ? Number(sel.value) : sel.value);
  };
  fill();
  const field = (label, ctrl) => { const f = el('div', 'bmfield'); f.append(el('label', null, label), ctrl); return f; };
  body.append(field('Name', input), field('Folder', sel), tree);
  const acts = el('div', 'acts');
  const rem = el('button', 'btn', 'Remove');
  rem.style.color = 'var(--danger, #e2574c)';
  rem.onclick = () => { bmPop = null; api.call('bookmarks.remove', { id: d.id }); current = null; api.call('panel.close'); };
  const done = el('button', 'btn pri', 'Done');
  done.onclick = () => { commitBookmark(); current = null; api.call('panel.close'); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done.click(); });
  acts.append(rem, el('div', 'sp'), done);
  content.append(body, acts);
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

// ---- password warnings (breach.js) ----
function showPasswordWarning(d) {
  if (current && current !== 'password') return; // a question is open: don't cover it
  current = 'password'; place('prompt');
  content.innerHTML = '';
  const title = d.count ? 'This password was found in a data breach' : 'Password sent without encryption';
  const text = d.count
    ? `The password you just used on <b>${esc(d.site)}</b> appears ${d.count.toLocaleString()} time${d.count === 1 ? '' : 's'} in leaked password lists, so attackers try it. Change it on this site and anywhere else you use it.`
    : `<b>${esc(d.site)}</b> isn't using HTTPS, so the password you just entered was sent in readable form. Avoid signing in here on public Wi-Fi, and don't reuse this password.`;
  content.append(el('div', 'hdr', `<div class="t">⚠ ${title}</div>`), el('div', 'q', text));
  const acts = el('div', 'acts');
  const ok = el('button', 'btn pri', 'OK');
  ok.onclick = () => { current = null; api.call('panel.close'); };
  acts.append(ok);
  content.append(acts);
  setTimeout(() => ok.focus(), 30);
}
api.on('omni-suggest', (d) => showSuggestions(d));
api.on('omni-highlight', (d) => highlightSuggestion(d.index));
api.on('omni-hide', () => { if (current === 'omni') { current = null; content.innerHTML = ''; api.call('panel.close'); } });

// ---- address bar suggestions (typed in the toolbar; this list sits right under it) ----
function showSuggestions(d) {
  if (current && current !== 'omni') return; // another panel or a question is open
  current = 'omni';
  place('omni');
  Object.assign(pop.style, { left: Math.max(4, d.left) + 'px', width: d.width + 'px', right: 'auto', top: '2px' });
  content.innerHTML = '';
  const list = el('div', 'body sugg');
  d.items.forEach((it, i) => {
    const row = el('div', 'srow');
    row.dataset.i = i;
    row.append(el('span', 'sic', it.kind === 'bookmark' ? STAR_SVG : CLOCK_SVG));
    const t = el('div', 'stx');
    t.append(el('span', 'stt', esc(it.title || it.url)), el('span', 'surl', esc(it.url)));
    row.append(t);
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      api.call(e.button === 1 || e.ctrlKey ? 'tabs.new' : 'nav.go', e.button === 1 || e.ctrlKey ? { url: it.url } : { input: it.url });
      current = null; content.innerHTML = '';
      api.call('panel.close');
      api.call('omni.done');
    });
    list.append(row);
  });
  content.append(list);
}
function highlightSuggestion(i) {
  if (current !== 'omni') return;
  for (const r of content.querySelectorAll('.srow')) r.classList.toggle('sel', Number(r.dataset.i) === i);
}
const STAR_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>';
const CLOCK_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';

function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
function fmtDur(s) { if (!s) return ''; s = Math.round(s); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const x = s % 60; return (h ? h + 'h ' : '') + (h || m ? m + 'm ' : '') + (h ? '' : x + 's'); }
function fmtSpeed(b) { return b > 0 ? fmtSize(b) + '/s' : ''; }

function render() {
  if (current === 'grabber') return renderGrab();
  if (current === 'media') return renderMedia();
  if (current === 'downloads') return renderDownloads();
  if (current === 'shields') return renderShields();
  if (current === 'menu') return renderMenu();
  if (current === 'tabsearch') return renderTabSearch();
  if (current === 'history') return renderHistory();
}

// ---- media ----
function renderMedia() {
  content.innerHTML = '';
  const hdr = el('div', 'hdr');
  hdr.append(el('div', 't', 'Detected media'));
  hdr.append(el('div', 'sp'));
  if (mediaData.ytdlp) {
    const yt = el('a', null, 'Find with yt-dlp'); yt.style.marginRight = '12px'; yt.onclick = () => findWithYtdlp();
    hdr.append(yt);
  }
  if (mediaData.items && mediaData.items.length) {
    const all = el('a', null, 'Download all'); all.onclick = () => api.call('media.downloadAll');
    const clr = el('a', null, 'Clear'); clr.style.marginLeft = '12px'; clr.onclick = () => api.call('media.clear');
    hdr.append(all, clr);
  }
  content.append(hdr);
  if (mediaData.eme) content.append(el('div', 'note', 'This site asked for DRM — showing the unprotected version it provided, if any.'));
  // Found by yt-dlp in the background (YouTube), unless "Find with yt-dlp" was clicked.
  const ytView = ytdlpView || (mediaData.ytdlpAuto ? ytdlpResult(mediaData.ytdlpAuto) : null);
  if (ytView) content.append(ytView);
  const items = mediaData.items || [];
  if (!items.length) { if (!ytView) content.append(el('div', 'empty', 'No media detected yet.<br>Play a video, and it will appear here.')); return; }
  for (const it of items) content.append(mediaRow(it));
}

// yt-dlp: what it finds on this page, as a short list of choices.
let ytdlpView = null;
async function findWithYtdlp() {
  ytdlpView = el('div', 'body');
  ytdlpView.append(el('div', 'empty', '<div class="spinner"></div>Asking yt-dlp about this page…'));
  render();
  ytdlpView = ytdlpResult(await api.call('media.ytdlpFind'));
  if (current === 'media') render();
}
function ytdlpResult(r) {
  const view = el('div', 'body');
  if (!r || !r.ok) {
    view.append(el('div', 'note', esc((r && r.error) || 'yt-dlp found nothing here')));
  } else {
    view.append(el('div', 'note', `yt-dlp: <b>${esc(r.title)}</b>${r.duration ? ' · ' + fmtDur(r.duration) : ''}`));
    r.choices.forEach((label, index) => {
      const row = el('div', 'row');
      row.append(el('div', 'meta', `<div class="nm">${esc(label)}</div>`));
      const dl = el('div', 'iconbtn'); dl.title = 'Download'; dl.innerHTML = dlSvg();
      dl.onclick = () => { api.call('media.ytdlpDownload', { index }); flash(dl); };
      row.append(dl);
      view.append(row);
    });
    if (!r.choices.length) view.append(el('div', 'empty', 'Nothing NovaDM can download was found.'));
  }
  return view;
}

function mediaRow(it) {
  const row = el('div', 'row');
  const thumb = el('div', 'thumb', it.kind === 'subtitle' ? ccSvg() : playSvg());
  if (it.thumbnail) { thumb.style.backgroundImage = `url("${String(it.thumbnail).replace(/["\\]/g, '')}")`; thumb.innerHTML = ''; }
  const meta = el('div', 'meta');
  meta.append(el('div', 'nm', esc(it.name)));
  const tags = el('div', 'tags');
  if (it.playing) tags.append(el('span', 'tag play', 'Playing'));
  if (it.encryption === 'drm') tags.append(el('span', 'tag drm', 'Protected'));
  if (it.live) tags.append(el('span', 'tag', 'Live'));
  if (it.kind === 'subtitle') tags.append(el('span', 'tag', 'Subtitle'));
  if (it.duration) tags.append(el('span', 'tag', fmtDur(it.duration)));
  const size = it.size > 0 ? it.size : it.sizeEstimate;
  if (size > 0) tags.append(el('span', 'tag', (it.size > 0 ? '' : '~') + fmtSize(size)));
  if (it.mirrors && it.mirrors.length) tags.append(el('span', 'tag', (it.mirrors.length + 1) + ' mirrors'));
  meta.append(tags);
  row.append(thumb, meta);

  let chosenVariant = it.variants && it.variants.length > 1 ? it.variants[0].url : null;
  if (it.variants && it.variants.length > 1) {
    const sel = el('select');
    for (const v of it.variants) { const o = el('option'); o.value = v.url; o.textContent = v.label + (v.sizeEstimate > 0 ? ' · ~' + fmtSize(v.sizeEstimate) : ''); sel.append(o); }
    sel.onchange = () => { chosenVariant = sel.value; };
    meta.append(sel);
  }
  if (it.encryption !== 'drm') {
    const dl = el('div', 'iconbtn'); dl.title = it.live ? 'Record' : 'Download'; dl.innerHTML = dlSvg();
    dl.onclick = () => { api.call('media.download', { id: it.id, variantUrl: chosenVariant }); flash(dl); };
    row.append(dl);
  }
  const x = el('div', 'iconbtn'); x.title = 'Remove'; x.innerHTML = xSvg();
  x.onclick = () => api.call('media.remove', { id: it.id });
  row.append(x);
  return row;
}

function flash(node) { node.style.color = 'var(--ok)'; setTimeout(() => (node.style.color = ''), 900); }

// ---- downloads ----
function renderDownloads() {
  content.innerHTML = '';
  const hdr = el('div', 'hdr');
  hdr.append(el('div', 't', 'Downloads'), el('div', 'sp'));
  const all = el('a', null, 'Show all downloads'); all.onclick = () => { api.call('downloads.openPageTab'); close(); };
  hdr.append(all);
  content.append(hdr);
  // A private window lists its own downloads only.
  const list = (dlData.list || []).filter((d) => d.incognito || !document.documentElement.classList.contains('private'));
  if (!list.length) { content.append(el('div', 'empty', 'No downloads yet.')); }
  // At most 30: unfinished ones first (a long download stays reachable however many came after it), then the newest.
  const finished = (d) => (d.state === 'done' ? 1 : 0);
  for (const d of list.slice().sort((a, b) => finished(a) - finished(b)).slice(0, 30)) content.append(dlRow(d)); // Show all downloads has the rest
  const foot = el('div', 'foot');
  const input = el('input'); input.placeholder = 'Paste a link to download'; input.style.cssText = 'flex:1;height:28px;border-radius:7px;border:1px solid var(--line);background:var(--bg3);color:var(--fg);padding:0 9px;outline:none;';
  input.onkeydown = (e) => { if (e.key === 'Enter' && input.value.trim()) { api.call('downloads.addUrl', { url: input.value.trim() }); input.value = ''; drawHeld(); } };
  foot.append(input);
  content.append(foot);
}

function dlRow(d) {
  const row = el('div', 'row');
  const thumb = el('div', 'thumb', catSvg(d.category));
  const meta = el('div', 'meta');
  meta.append(el('div', 'nm', esc(d.name)));
  const tags = el('div', 'tags');
  const pct = Math.round(d.percent || 0);
  const stateText = d.phase === 'metadata' ? 'Getting torrent info…' : d.seeding ? 'Seeding' : d.recording ? 'Recording ' + fmtDur(d.recordedSeconds || 0) : { downloading: fmtSpeed(d.speed) || 'Downloading', connecting: 'Connecting…', paused: 'Paused', queued: 'Queued', done: 'Completed', error: 'Error', scheduled: 'Scheduled' }[d.state] || d.state;
  tags.append(el('span', 'tag', stateText));
  if (d.size > 0) tags.append(el('span', 'tag', fmtSize(d.received) + ' / ' + fmtSize(d.size)));
  else if (d.doneSegments) tags.append(el('span', 'tag', d.doneSegments + '/' + d.segments + ' parts'));
  if (d.state === 'error' && d.error) tags.append(el('span', 'tag drm', esc(d.error).slice(0, 40)));
  meta.append(tags);
  if (d.state === 'downloading' || d.state === 'connecting' || d.state === 'paused') {
    const bar = el('div', 'bar'); const i = el('i'); i.style.width = pct + '%'; bar.append(i); meta.append(bar);
  }
  row.append(thumb, meta);
  const actions = el('div'); actions.style.display = 'flex'; actions.style.gap = '2px';
  const icon = (title, svg, fn) => { const b = el('div', 'iconbtn'); b.title = title; b.innerHTML = svg; b.onclick = fn; return b; };
  if (d.recording) actions.append(icon('Stop recording', stopSvg(), () => api.call('downloads.stopRecording', { id: d.id })));
  else if (d.state === 'downloading' || d.state === 'connecting') actions.append(icon('Pause', pauseSvg(), () => api.call('downloads.pause', { id: d.id })));
  else if (['paused', 'error', 'queued', 'scheduled'].includes(d.state)) actions.append(icon('Resume', playSmSvg(), () => api.call('downloads.resume', { id: d.id })));
  // Remove only for finished ones: cancelling deletes the partial file, so it stays on the Downloads page, which asks (AU-05).
  if (d.state === 'done') actions.append(icon('Open', folderSvg(), () => api.call('downloads.showInFolder', { id: d.id })), icon('Remove', xSvg(), () => api.call('downloads.remove', { id: d.id })));
  row.append(actions);
  if (d.state === 'done') row.ondblclick = () => api.call('downloads.openFile', { id: d.id });
  return row;
}

// ---- shields ----
function renderShields() {
  content.innerHTML = '';
  const s = shieldsData;
  // 1.8.0: one line of facts, one main switch and small switches (the owner found the old buttons too many).
  const hdr = el('div', 'hdr gh');
  hdr.append(el('div', 't', 'Guard'), el('span', 'gsite', esc(s.site || 'this page')), el('div', 'sp'), el('span', 'gcount', `${s.count || 0} blocked`));
  content.append(hdr);
  const openSettings = () => { api.call('tabs.new', { url: 'novadm://settings?section=privacy' }); close(); };
  if (s.dnsFallback) { // REQ-307
    const bar = el('div', 'dnsbar', '<span>⚠ Secure DNS isn’t working</span>');
    const fix = el('button', 'link'); fix.textContent = 'Fix'; fix.title = 'Lookups use your network’s DNS. Open the Secure DNS setting.'; fix.onclick = openSettings;
    bar.append(fix); content.append(bar);
  }
  const row = (label, on, call, cls, title) => {
    const r = el('label', 'srow' + (cls ? ' ' + cls : ''));
    const box = el('input'); box.type = 'checkbox'; box.checked = !!on; box.setAttribute('aria-label', label);
    box.onchange = () => api.call(call);
    const sw = el('span', 'sw'); sw.append(box, el('i'));
    r.append(el('span', null, esc(label)), sw);
    if (title) r.title = title;
    content.append(r);
  };
  if (!s.global) content.append(el('div', 'note', 'Ad blocking is off for all sites (Settings).'));
  row('Guard on this site', s.siteEnabled, 'shields.toggleSite', 'main');
  if (s.protection) row('Guard Extended', s.protection.siteOn, 'shields.toggleHardening', null, "Fingerprinting protection and the security level. Turn it off for a site that doesn't work; the page reloads.");
  if (s.popups) row('Block pop-ups', s.popups === 'blocked', 'shields.togglePopupBlock', null, 'Always block the pop-ups and new tabs this site opens on its own.');
  if (s.forget !== null && s.forget !== undefined) row('Forget this site when NovaDM closes', s.forget, 'shields.toggleForget', null, 'Its cookies and site data are deleted when NovaDM closes, so you are signed out. Its tabs still come back.');
  if (!s.ready) content.append(el('div', 'note', 'Filter lists are still loading…'));
  renderRoute(s);
  const foot = el('div', 'foot');
  const link = el('button', 'link'); link.textContent = 'Guard settings'; link.onclick = openSettings;
  foot.append(link);
  content.append(foot);
}

// "Browse from" and "Check what sites see" (1.8.1, REQ-312, REQ-314).
let routeCheck = null; // the last check's result, until the profile changes
function renderRoute(s) {
  const profiles = s.profiles || [];
  const cur = profiles.find((p) => p.id === s.profile);
  content.append(el('div', 'msep'));
  const r = el('div', 'srow route');
  const sub = cur ? `Time zone ${cur.timeZone} · language ${cur.lang}` : 'Sites see your own address and country';
  r.append(el('span', null, `Browse from<small class="rsub">${esc(sub)}</small>`));
  if (profiles.length) {
    const sel = el('select', 'gsel'); sel.setAttribute('aria-label', 'Browse from');
    for (const [id, name] of [['', 'Your connection'], ...profiles.map((p) => [p.id, p.country ? `${p.name} · ${p.country}` : p.name])]) {
      const o = el('option'); o.value = id; o.textContent = name; o.selected = id === (s.profile || ''); sel.append(o);
    }
    sel.onchange = async () => { routeCheck = null; await api.call('shields.setProfile', { id: sel.value }); };
    r.append(sel);
  } else {
    const add = el('button', 'link'); add.textContent = 'Add a country…';
    add.title = 'Country profiles use a proxy or VPN exit you have (Settings › Network).';
    add.onclick = () => { api.call('tabs.new', { url: 'novadm://settings?section=network' }); close(); };
    r.append(add);
  }
  content.append(r);
  const box = el('div', 'rcheck'); box.setAttribute('aria-live', 'polite');
  const btn = el('button', 'link'); btn.textContent = routeCheck ? 'Check again' : 'Check what sites see';
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'Checking…';
    try { routeCheck = await api.call('shields.checkRoute'); } catch { routeCheck = { error: 'The check failed' }; }
    if (current === 'shields') renderShields();
  };
  if (routeCheck) {
    const c = routeCheck;
    const line = (k, v, cls) => { const d = el('div', 'rl'); d.append(el('span', 'k', esc(k)), el('span', cls || '', esc(v))); box.append(d); };
    if (c.error) line('Address', c.error, 'bad');
    else {
      line('Address', c.ip);
      line('Country (Cloudflare)', c.countryMatches === false ? `${c.country}, profile says ${c.profileCountry}` : c.country + (c.countryMatches ? ' ✓' : ''), c.countryMatches === false ? 'warn' : c.countryMatches ? 'ok' : '');
    }
    line('Time zone', c.timeZone);
    line('Language', c.lang);
    line('WebRTC', c.webrtcProtected ? 'no other address ✓' : 'may show your own address', c.webrtcProtected ? 'ok' : '');
    if (c.locationRefused) line('Location requests', 'refused ✓', 'ok');
    if (c.countryMatches === false) box.append(el('div', 'rnote', 'The proxy’s exit is in another country. Edit the profile, or ask your provider for that country.'));
    content.append(box);
  }
  const brow = el('div', 'srow'); brow.append(btn); content.append(brow);
}

// ---- menu ----
function renderMenu() {
  content.innerHTML = '';
  // Add-ons that aren't installed (the warning on the menu button).
  if (addonsData.update) {
    const u = addonsData.update;
    // Self-updating (installed): downloading -> ready ("Restart to update"); otherwise a download link.
    const onClose = /^Linux/.test(navigator.platform) ? '' : ', or it updates the next time it closes'; // Linux installs only on click (password)
    const [title, text] = u.auto && u.phase === 'ready' ? [`NovaDM ${esc(u.version)} is ready`, (u.error ? `Not installed: ${esc(u.error)}. ` : '') + `Restart NovaDM to finish updating${onClose}. Your settings, tabs and data are kept.`]
      : u.auto && u.phase === 'downloading' ? [`Downloading NovaDM ${esc(u.version)}… ${u.percent || 0}%`, 'It downloads in the background and is checked before it installs.']
        : u.auto && u.phase === 'error' ? [`Couldn’t download NovaDM ${esc(u.version)}`, `${esc(u.error || '')} You can download it from GitHub instead.`]
          : [`NovaDM ${esc(u.version)} is available`, `You have ${esc(addonsData.current || 'an older version')}. Download the new installer from GitHub; your settings and data are kept.`];
    const box = el('div', 'addon-warn upd', `<div class="t">${title}</div><div class="w">${text}</div>`);
    const links = el('div', 'links');
    const ready = u.auto && u.phase === 'ready';
    if (!(u.auto && u.phase === 'downloading')) {
      const go = el('button', 'btn sm pri', ready ? 'Restart to update' : 'Download…');
      go.onclick = () => { api.call(ready ? 'update.install' : 'update.open'); close(); };
      links.append(go);
    }
    const news = el('button', 'btn sm', 'What’s new');
    news.onclick = () => { api.call('tabs.new', { url: 'novadm://settings?section=about' }); close(); };
    links.append(news);
    const later = el('button', 'btn sm', 'Later');
    later.onclick = () => api.call('update.later');
    links.append(later);
    box.append(links);
    content.append(box);
  }
  const missing = addonsData.missing || [];
  if (missing.length) {
    const box = el('div', 'addon-warn', '<div class="t">⚠ Add-ons not installed</div>');
    for (const a of missing) {
      const row = el('div', 'a', `<b>${esc(a.name)}</b> <span class="w">– ${esc(a.why)}</span>`);
      const links = el('div', 'links');
      const install = el('button', 'btn sm pri', 'Install…');
      install.onclick = () => { api.call('tabs.new', { url: 'novadm://settings?section=addons' }); close(); };
      const later = el('button', 'btn sm', 'Don’t remind me');
      later.onclick = () => api.call('addons.dismiss', { id: a.id });
      links.append(install, later);
      row.append(links);
      box.append(row);
    }
    content.append(box);
  }
  // [label, icon, shortcut, method, arg]; null draws a divider between groups (like Chrome and Brave).
  const items = [
    ['New tab', 'newtab', 'Ctrl+T', 'tabs.new', {}],
    ['New window', 'window', 'Ctrl+N', 'window.new', {}],
    ['New private window', 'private', 'Ctrl+Shift+N', 'tabs.new', { incognito: true }],
    null,
    ['Downloads', 'download', 'Ctrl+J', 'downloads.openPageTab', {}],
    ['History', 'history', 'Ctrl+H', 'tabs.new', { url: 'novadm://history' }],
    ['Bookmarks', 'star', 'Ctrl+Shift+O', 'tabs.new', { url: 'novadm://bookmarks' }],
    null,
    ['Find in page', 'find', 'Ctrl+F', 'find.open', {}],
    ['Reader view', 'reader', '', 'reader.open', {}],
    ['Detected media', 'media', '', '_panel', 'media'],
    ['Grab page content', 'grab', '', '_panel', 'grabber'],
    null,
    ['Get extensions (Chrome Web Store)', 'puzzle', '', 'extensions.openStore', {}],
    null,
    ['Settings', 'gear', '', 'tabs.new', { url: 'novadm://settings' }],
    ['Report a problem…', 'flag', '', 'diagnostics.save', {}],
    [`About NovaDM${addonsData && addonsData.current ? ' ' + addonsData.current : ''}`, 'info', '', 'tabs.new', { url: 'novadm://settings?section=about' }],
  ];
  for (const item of items) {
    if (!item) { content.append(el('div', 'msep')); continue; }
    const [label, icon, keys, method, arg] = item;
    const mi = el('div', 'menuitem', `${menuIcon(icon)}<span class="ml">${esc(label)}</span>${keys ? `<span class="mk">${esc(keys)}</span>` : ''}`);
    mi.onclick = () => { if (method === '_panel') { api.call('panel.open', { name: arg }); } else { api.call(method, arg); close(); } };
    content.append(mi);
  }
}

// Menu icons: 24×24 outlines in the text colour.
const MENU_ICONS = {
  newtab: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 9v6M9 12h6"/>',
  window: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9h17"/>',
  private: '<path d="M3 11h18M6.5 11l1.8-5.5h7.4l1.8 5.5"/><circle cx="7.5" cy="16" r="2.8"/><circle cx="16.5" cy="16" r="2.8"/><path d="M10.3 16h3.4"/>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
  history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  find: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  reader: '<path d="M5 5.5h14M5 10h14M5 14.5h14M5 19h9"/>',
  media: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M10 9.3v5.4l4.6-2.7z"/>',
  grab: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  puzzle: '<path d="M9 4.5a2 2 0 0 1 4 0V6h3.5a1 1 0 0 1 1 1v3.5H19a2 2 0 0 1 0 4h-1.5V18a1 1 0 0 1-1 1H13v-1.5a2 2 0 0 0-4 0V19H5.5a1 1 0 0 1-1-1v-3.5H6a2 2 0 0 0 0-4H4.5V7a1 1 0 0 1 1-1H9z"/>',
  gear: '<circle cx="12" cy="12" r="2.6"/><circle cx="12" cy="12" r="6.3"/><path d="M12 3v2.6M12 18.4V21M3 12h2.6M18.4 12H21M5.6 5.6l1.9 1.9M16.5 16.5l1.9 1.9M5.6 18.4l1.9-1.9M16.5 7.5l1.9-1.9"/>',
  flag: '<path d="M5.5 21V4M5.5 4.5h11.5l-2.3 4.2 2.3 4.3H5.5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.4"/>',
};
function menuIcon(name) {
  return `<svg class="mi-ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${MENU_ICONS[name] || ''}</svg>`;
}

// ---- tab search (Ctrl+Shift+A) ----
async function renderTabSearch() {
  content.innerHTML = '';
  const { tabs = [] } = await api.call('tabs.list');
  const box = el('input');
  box.placeholder = 'Search open tabs';
  box.spellcheck = false;
  box.style.cssText = 'width:100%;height:42px;padding:0 14px;border:none;border-bottom:1px solid var(--line);background:transparent;color:var(--fg);font:inherit;font-size:14px;outline:none;';
  const list = el('div', 'sugg ts');
  list.style.cssText = 'max-height:60vh;overflow:auto;';
  let shown = [];
  let sel = 0;
  const go = (t) => { api.call('tabs.select', { id: t.id }); close(); };
  const draw = () => {
    const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = tabs.filter((t) => words.every((w) => `${t.title || ''} ${t.url || ''}`.toLowerCase().includes(w)));
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.innerHTML = '';
    shown.forEach((t, i) => {
      const row = el('div', 'srow' + (i === sel ? ' sel' : ''), `<div class="stx"><span class="stt">${esc(t.title || 'New tab')}</span><span class="surl">${esc(t.url || '')}</span></div>`);
      row.onmousedown = () => go(t);
      list.append(row);
    });
    if (!shown.length) list.append(el('div', 'note', 'No open tab matches.'));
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

// ---- History panel (toolbar clock, Ctrl+Shift+H) ----
const GLOBE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17"/></svg>';
const TRASH_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/></svg>';
const DOTS_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>';
const hist = { tab: 'all', q: '', menu: false, seq: 0 };
const hmTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function hmDay(t) {
  const d = new Date(t); const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  return diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: today.getFullYear() === d.getFullYear() ? undefined : 'numeric' });
}
function hmIcon(src) {
  const ic = el('span', 'sic');
  if (src) { const img = el('img'); img.src = src; img.width = img.height = 16; img.alt = ''; ic.append(img); } else ic.innerHTML = GLOBE_SVG;
  return ic;
}

async function renderHistory() {
  // Ask first, then draw everything at once: a second render started meanwhile wins, never both.
  const seq = ++hist.seq;
  const d = await api.call('history.panel', { q: hist.q });
  if (current !== 'history' || seq !== hist.seq) return;
  content.innerHTML = '';
  const hdr = el('div', 'hdr');
  hdr.append(el('div', 't', 'History'), el('div', 'sp'));
  const trash = el('div', 'iconbtn', TRASH_SVG); trash.title = 'Clear browsing data'; trash.setAttribute('role', 'button');
  const more = el('div', 'iconbtn', DOTS_SVG); more.title = 'More'; more.setAttribute('role', 'button');
  const clearData = () => { api.call('tabs.new', { url: 'novadm://history?clear=1' }); close(); };
  trash.onclick = clearData;
  more.onclick = () => { hist.menu = !hist.menu; renderHistory(); };
  if (!d.private) hdr.append(trash, more); // a private window gets no way into the normal History page
  content.append(hdr);
  if (hist.menu && !d.private) {
    const m = el('div', 'sugg');
    const item = (label, fn) => { const r = el('div', 'menuitem', `<span class="ml">${esc(label)}</span>`); r.onclick = fn; m.append(r); };
    item('Open the full History page', () => { api.call('tabs.new', { url: 'novadm://history' }); close(); });
    item('Clear browsing data…', clearData);
    m.append(el('div', 'msep'));
    content.append(m);
  }
  if (d.private) {
    content.append(el('div', 'empty', 'History isn’t kept in private windows.'));
    return;
  }
  const box = el('input', 'inp'); box.placeholder = 'Search history'; box.spellcheck = false; box.value = hist.q;
  box.style.cssText = 'margin:10px 14px 8px;width:calc(100% - 28px);';
  const seg = el('div', 'seg hseg'); seg.style.margin = '0 14px 6px';
  for (const [k, label] of [['all', 'All'], ['closed', 'Recently closed']]) {
    const b = el('button', hist.tab === k ? 'on' : '', label);
    b.onclick = () => { hist.tab = k; renderHistory(); };
    seg.append(b);
  }
  const list = el('div', 'body hl'); list.style.cssText = 'flex:1;min-height:0;';
  content.append(box, seg, list);
  const words = () => hist.q.toLowerCase().split(/\s+/).filter(Boolean);
  const draw = (items, closed) => {
    list.innerHTML = '';
    if (hist.tab === 'closed') {
      const shown = closed.filter((c) => words().every((w) => `${c.title || ''} ${c.url || ''}`.toLowerCase().includes(w)));
      for (const c of shown) {
        const row = el('div', 'srow hrow');
        row.append(hmIcon(c.icon), el('div', 'stx', `<span class="stt">${esc(c.window ? `Window (${c.tabs} tab${c.tabs === 1 ? '' : 's'}): ${c.title || ''}` : (c.title || c.url))}</span>`), el('span', 'htm', esc(hmTime(c.t))));
        row.onclick = () => { api.call('history.reopenClosed', { id: c.id }); close(); };
        list.append(row);
      }
      if (!shown.length) list.append(el('div', 'empty', 'No recently closed tabs.'));
      return;
    }
    let day = '';
    for (const v of items) {
      const dd = hmDay(v.t);
      if (dd !== day) { day = dd; list.append(el('div', 'hday', esc(dd))); }
      const row = el('div', 'srow hrow'); row.title = v.url;
      const x = el('div', 'iconbtn hx', xSvg()); x.title = 'Remove from history'; // a collapsed row removes all its visits
      row.append(hmIcon(v.icon), el('div', 'stx', `<span class="stt">${esc(v.title || v.url)}</span>`));
      if (v.n > 1) { const n = el('span', 'hn', '×' + v.n); n.title = `${v.n} visits in a row`; row.append(n); }
      row.append(el('span', 'htm', esc(hmTime(v.t))), x);
      x.onclick = async (e) => { e.stopPropagation(); await api.call('history.remove', { ids: v.ids || [v.id] }); row.remove(); };
      row.onclick = (e) => { api.call('history.open', { url: v.url, newTab: e.ctrlKey || e.metaKey }); if (!(e.ctrlKey || e.metaKey)) close(); };
      row.onauxclick = (e) => { if (e.button === 1) api.call('history.open', { url: v.url, newTab: true }); };
      list.append(row);
    }
    if (!items.length) list.append(el('div', 'empty', hist.q ? 'Nothing in your history matches.' : 'Your history is empty.'));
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

// ---- content grabber ----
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
    if (!grab.items.some((i) => i.kind === grab.kind)) {
      const first = KINDS.find(([k]) => grab.items.some((i) => i.kind === k));
      if (first) grab.kind = first[0];
    }
  } catch (e) {
    grab.error = 'Could not read this page.';
  }
  grab.loading = false;
  if (current === 'grabber') render();
}

function grabVisible() {
  const q = grab.q.toLowerCase();
  return grab.items.filter((i) => {
    if (i.kind !== grab.kind) return false;
    // Unknown dimensions pass the size filter: they're often the full-size links.
    if (i.kind === 'image' && grab.minSize && i.w && i.h && Math.max(i.w, i.h) < grab.minSize) return false;
    if (q && !(i.name + ' ' + i.alt + ' ' + i.url).toLowerCase().includes(q)) return false;
    return true;
  });
}

function thumbUrl(it) {
  return 'novadm-thumb://img/?u=' + encodeURIComponent(it.url) + '&r=' + encodeURIComponent(it.pageUrl || '') + (it.private ? '&p=1' : '');
}

function renderGrab() {
  content.innerHTML = '';
  const hdr = el('div', 'hdr');
  hdr.append(el('div', 't', 'Grab from this page'));
  const sub = el('div', null, esc(grab.title)); sub.style.cssText = 'color:var(--fg3);font-size:12px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;';
  hdr.append(sub);
  const x = el('div', 'iconbtn', xSvg()); x.title = 'Close'; x.onclick = close;
  hdr.append(x);
  content.append(hdr);

  // Filters
  const bar = el('div', 'gbar');
  const chips = el('div', 'chips');
  for (const [k, label] of KINDS) {
    const n = grab.items.filter((i) => i.kind === k).length;
    if (!n && k !== 'image') continue;
    const c = el('button', 'chip' + (grab.kind === k ? ' on' : ''), `${label} ${n}`);
    c.onclick = () => { grab.kind = k; render(); };
    chips.append(c);
  }
  bar.append(chips, el('div', 'sp'));
  if (grab.kind === 'image') {
    const ms = el('select');
    for (const [v, l] of MIN_SIZES) ms.add(new Option(l, v));
    ms.value = grab.minSize;
    ms.onchange = () => { grab.minSize = Number(ms.value); render(); };
    bar.append(ms);
  }
  const search = el('input', 'gsearch'); search.placeholder = 'Filter'; search.value = grab.q;
  search.oninput = () => { grab.q = search.value; renderGrabBody(); updateGrabFooter(); };
  bar.append(search);
  content.append(bar);

  const body = el('div', 'gbody'); body.id = 'gbody';
  content.append(body);
  renderGrabBody();

  // Footer
  const foot = el('div', 'foot'); foot.id = 'gfoot';
  content.append(foot);
  updateGrabFooter();
}

function renderGrabBody() {
  const body = document.getElementById('gbody');
  if (!body) return;
  body.innerHTML = '';
  if (grab.loading) { body.append(el('div', 'empty', '<div class="spinner"></div>Looking through the page…')); return; }
  if (grab.error) { body.append(el('div', 'empty', esc(grab.error))); return; }
  const list = grabVisible();
  if (!list.length) {
    body.append(el('div', 'empty', grab.items.length ? 'Nothing matches these filters.' : 'Nothing to download found on this page.<br>Try “Load more” if the page loads items as you scroll.'));
    return;
  }
  if (grab.kind === 'image') {
    const grid = el('div', 'grid');
    for (const it of list) {
      const t = el('div', 'tile' + (grab.selected.has(it.url) ? ' sel' : ''));
      t.title = (it.alt ? it.alt + '\n' : '') + it.url;
      const img = el('img'); img.loading = 'lazy'; img.decoding = 'async'; img.src = thumbUrl(it);
      img.onload = () => {
        if (!it.w && img.naturalWidth) {
          it.w = img.naturalWidth; it.h = img.naturalHeight;
          const d = t.querySelector('.dim'); if (d) d.textContent = `${it.w}×${it.h}`;
        }
      };
      img.onerror = () => { img.remove(); t.append(el('div', 'empty', '<span style="font-size:11px">No preview</span>')); };
      t.append(img, el('div', 'ck', grab.selected.has(it.url) ? checkSvg() : ''), el('div', 'dim', it.w ? `${it.w}×${it.h}` : ''));
      t.onclick = () => toggleSel(it, t);
      grid.append(t);
    }
    body.append(grid);
  } else {
    for (const it of list) {
      const row = el('label', 'lrow');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = grab.selected.has(it.url);
      cb.onchange = () => { if (cb.checked) grab.selected.add(it.url); else grab.selected.delete(it.url); updateGrabFooter(); };
      const nm = el('div', 'nm2');
      nm.append(el('div', null, esc(it.alt && it.kind !== 'video' ? `${it.name} — ${it.alt}` : it.name)), el('div', 'u', esc(it.url)));
      row.append(cb, nm);
      if (it.size > 0) row.append(el('span', 'tag', fmtSize(it.size)));
      body.append(row);
    }
  }
}

function toggleSel(it, tile) {
  if (grab.selected.has(it.url)) grab.selected.delete(it.url); else grab.selected.add(it.url);
  const on = grab.selected.has(it.url);
  tile.classList.toggle('sel', on);
  tile.querySelector('.ck').innerHTML = on ? checkSvg() : '';
  updateGrabFooter();
}

function updateGrabFooter() {
  const foot = document.getElementById('gfoot');
  if (!foot) return;
  foot.innerHTML = '';
  const visible = grabVisible();
  const all = el('a', null, 'Select all'); all.onclick = () => { for (const i of visible) grab.selected.add(i.url); renderGrabBody(); updateGrabFooter(); };
  const none = el('a', null, 'None'); none.onclick = () => { grab.selected.clear(); renderGrabBody(); updateGrabFooter(); };
  for (const a of [all, none]) { a.style.color = 'var(--accent)'; a.style.cursor = 'default'; }
  const more = el('button', 'btn sm', 'Load more'); more.title = 'Scroll through the page so lazy-loaded items appear, then scan again';
  more.onclick = () => startGrab(true);
  const tabsLbl = el('label', null, `<input type="checkbox" ${grab.allTabs ? 'checked' : ''}> All tabs`);
  tabsLbl.querySelector('input').onchange = (e) => { grab.allTabs = e.target.checked; startGrab(false); };
  const sub = el('label', null, `<input type="checkbox" ${grab.subfolder ? 'checked' : ''}> Own folder`);
  sub.title = 'Save into a folder named after the page';
  sub.querySelector('input').onchange = (e) => { grab.subfolder = e.target.checked; };
  const n = grab.items.filter((i) => grab.selected.has(i.url)).length;
  const go = el('button', 'btn pri', n ? `Download ${n}` : 'Download');
  go.disabled = !n;
  go.style.opacity = n ? '1' : '.5';
  go.onclick = async () => {
    if (!n) return;
    const items = grab.items.filter((i) => grab.selected.has(i.url));
    await api.call('grab.download', { items, subfolder: grab.subfolder });
    grab.selected.clear();
    go.textContent = `Added ${items.length}`;
    setTimeout(() => { if (current === 'grabber') { renderGrabBody(); updateGrabFooter(); } }, 1200);
  };
  foot.append(all, none, more, tabsLbl, sub, el('div', 'sp'), go);
}

// ---- prompts (pop-up guard, permissions) ----
function showPopupPrompt(d) {
  current = 'popup'; place('prompt');
  content.innerHTML = '';
  const page = esc(hostOf(d.pageUrl) || 'This page');
  const dest = esc(d.url || '');
  let title = 'Open a new window?';
  let text = `<b>${page}</b> is trying to open a pop-up:`;
  if (d.fromClick) { title = 'Open link to another site?'; text = `This link on <b>${page}</b> opens another site in a new tab:`; }
  if (d.reviewed) {
    title = 'Blocked pop-up';
    text = d.reason === 'ad-redirect' ? `NovaDM stopped <b>${page}</b> from sending this tab to a known ad site:`
      : d.reason === 'ad' ? `NovaDM blocked this pop-up from <b>${page}</b> because it goes to a known ad site:`
      : `NovaDM blocked this pop-up from <b>${page}</b>:`;
  }
  content.append(el('div', 'hdr', `<div class="t">${title}</div>`));
  content.append(el('div', 'q', `${text}<br><b style="color:var(--accent)">${dest}</b>`));
  const chk = el('label', 'chk', `<input type="checkbox" id="pp-remember"> Remember my choice for ${page} (always open, or always block)`);
  content.append(chk);
  const acts = el('div', 'acts');
  const open = el('button', 'btn', 'Open'); open.onclick = () => { respondPopup(d, true); };
  const block = el('button', 'btn pri', d.reviewed ? 'Keep blocked' : 'Block'); block.onclick = () => { respondPopup(d, false); };
  acts.append(block, open);
  content.append(acts);
}
function respondPopup(d, allow) {
  const remember = document.getElementById('pp-remember');
  api.call('popup.respond', { url: d.url, pageUrl: d.pageUrl, allow, always: remember && remember.checked, incognito: !!d.incognito });
  close();
}

function showPermissionPrompt(d) {
  current = 'permission'; place('prompt');
  content.innerHTML = '';
  const label = { media: 'use your camera and microphone', audioCapture: 'use your microphone', videoCapture: 'use your camera', geolocation: 'know your location', notifications: 'show notifications', midi: 'use MIDI devices' }[d.permission] || (d.scheme ? `open ${d.scheme}: links in another app` : 'use ' + d.permission);
  content.append(el('div', 'hdr', '<div class="t">Permission request</div>'));
  content.append(el('div', 'q', `<b>${esc(hostOf(d.origin))}</b> wants to ${esc(label)}.`));
  // App links: Remember starts unticked, so one Allow isn't kept by accident (AU-07).
  content.append(el('label', 'chk', `<input type="checkbox" id="pm-remember"${d.scheme ? '' : ' checked'}> Remember my choice${d.scheme ? ` for ${esc(d.scheme)}: links` : ''}`));
  const acts = el('div', 'acts');
  const allow = el('button', 'btn pri', 'Allow'); allow.onclick = () => respondPerm(true);
  const block = el('button', 'btn', 'Block'); block.onclick = () => respondPerm(false);
  acts.append(allow, block);
  content.append(acts);
}
function respondPerm(allow) {
  const r = document.getElementById('pm-remember');
  api.call('permission.respond', { allow, remember: r && r.checked });
  close();
}

function hostOf(u) { try { return new URL(u).host; } catch { return u || ''; } }

// ---- new download dialog ----
let ask = null; // { reqId, nameEdited, origName, folder }
function showDownloadAsk(d) {
  current = 'download-ask'; place('dialog');
  ask = { reqId: d.reqId, nameEdited: false, origName: d.name, folder: d.folder };
  content.innerHTML = '';
  const title = d.origin === 'clipboard' ? 'Download the copied link?' : 'New download';
  content.append(el('div', 'hdr', `<div class="t">${title}</div><div class="sp"></div>${d.incognito ? '<span class="tag">Private tab</span>' : ''}`));
  const frm = el('div', 'frm');
  frm.innerHTML = `
    <div class="k">File name</div><div class="v"><input class="inp" id="na-name" spellcheck="false"></div>
    <div class="k">Size</div><div class="v"><span class="txt" id="na-size"></span></div>
    <div class="k">From</div><div class="v"><span class="txt" id="na-from"></span></div>
    <div class="k">Save to</div><div class="v"><span class="txt" id="na-folder"></span><button class="btn sm" id="na-change">Change</button></div>
    ${queueRow(d.queues, 'na-queue')}`;
  content.append(frm);
  const name = frm.querySelector('#na-name');
  name.value = d.name;
  name.addEventListener('input', () => { ask.nameEdited = name.value !== ask.origName; });
  frm.querySelector('#na-size').textContent = d.size > 0 ? (d.sizeIsEstimate ? 'About ' : '') + fmtSize(d.size) : (d.kind === 'hls' ? 'Stream' : 'Checking…');
  const from = frm.querySelector('#na-from'); from.textContent = hostOf(d.url); from.title = d.url;
  showAskFolder(d.folder);
  frm.querySelector('#na-change').onclick = async () => {
    const r = await api.call('add.chooseFolder', { current: ask.folder });
    if (r && r.folder && ask) { ask.folderChosen = true; showAskFolder(r.folder); }
  };

  if (d.torrent) {
    if (d.torrent.files && d.torrent.files.length > 1) content.append(fileList(d.torrent.files, 'na-files'));
    else if (d.torrent.magnet) content.append(el('div', 'notice', 'You can choose the files once the torrent’s details have arrived from other computers.'));
  }
  const more = el('details', 'more');
  more.innerHTML = `<summary>More options</summary><div class="frm" style="padding:6px 0 0">
    <div class="k">Speed limit</div><div class="v"><input class="inp num" id="na-limit" type="number" min="0" step="100" value="0"><span style="color:var(--fg3);font-size:12px">KB/s for this download (0 = no limit)</span></div>
    <div class="k">Checksum</div><div class="v"><input class="inp" id="na-hash" placeholder="Optional: MD5, SHA-1, SHA-256 or SHA-512 to check" spellcheck="false"></div></div>`;
  content.append(more);

  if (d.duplicate) {
    const n = el('div', 'notice');
    const st = d.duplicate.state === 'done' ? 'already downloaded' : 'already in your list (' + d.duplicate.state + ')';
    n.innerHTML = `<span>This link is ${esc(st)}: <b>${esc(d.duplicate.name)}</b></span><span class="sp"></span>`;
    if (d.duplicate.state !== 'done') { const b = el('button', 'btn sm', 'Resume that one'); b.onclick = () => respondAsk('resumeExisting'); n.append(b); }
    content.append(n);
  }
  const warn = el('div', 'notice warn', '');
  warn.id = 'na-warn'; warn.hidden = true;
  content.append(warn);
  content.append(el('label', 'chk', '<input type="checkbox" id="na-dontask"> Don&#39;t ask again: start downloads right away'));
  const acts = el('div', 'acts');
  const cancel = el('button', 'btn', 'Cancel'); cancel.onclick = () => close();
  const paused = el('button', 'btn', 'Add paused'); paused.onclick = () => respondAsk('paused');
  const go = el('button', 'btn pri', 'Download'); go.id = 'na-go'; go.onclick = () => respondAsk('start');
  acts.append(cancel, el('div', 'sp'), paused, go);
  content.append(acts);
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') respondAsk('start'); });
  setTimeout(() => { name.focus(); const dot = name.value.lastIndexOf('.'); name.setSelectionRange(0, dot > 0 ? dot : name.value.length); }, 30);
}
function showAskFolder(f) {
  if (!ask) return;
  ask.folder = f;
  const x = document.getElementById('na-folder');
  if (x) { x.textContent = f; x.title = f; }
}
function updateDownloadAsk(d) {
  if (current !== 'download-ask' || !ask || ask.reqId !== d.reqId) return;
  const size = document.getElementById('na-size');
  if (d.size > 0) size.textContent = fmtSize(d.size);
  else if (size.textContent === 'Checking…') size.textContent = 'Unknown';
  if (d.name && !ask.nameEdited) { const n = document.getElementById('na-name'); n.value = d.name; ask.origName = d.name; }
  if (d.folder && !ask.folderChosen) showAskFolder(d.folder);
  if (d.warning) { const w = document.getElementById('na-warn'); w.textContent = d.warning; w.hidden = false; }
}
function respondAsk(action) {
  if (!ask) return;
  const v = (id) => { const e = document.getElementById(id); return e ? e.value : ''; };
  const dont = document.getElementById('na-dontask');
  api.call('add.respond', {
    reqId: ask.reqId, action, name: ask.nameEdited ? v('na-name').trim() : '', folder: ask.folder,
    speedLimitKBps: Number(v('na-limit')) || 0, checksum: v('na-hash').trim(), dontAsk: !!(dont && dont.checked),
    queue: v('na-queue') || 'main', selected: checkedFiles('na-files'),
  });
  ask = null; current = null;
}

// Files of a torrent, all ticked; checkedFiles() gives the ticked indexes (0-based) or undefined.
function fileList(files, id) {
  const wrap = el('div', 'links');
  wrap.id = id;
  files.forEach((f, i) => wrap.append(el('label', 'lrow', `<input type="checkbox" data-i="${i}" checked><div class="nm2"><div>${esc(f.path)}</div><div class="u">${fmtSize(f.length)}</div></div>`)));
  return wrap;
}
function checkedFiles(id) {
  const w = document.getElementById(id);
  return w ? [...w.querySelectorAll('input:checked')].map((c) => Number(c.dataset.i)) : undefined;
}

// A magnet link's details have arrived: which files to download?
function showTorrentFiles(d) {
  current = 'torrent-files'; place('dialog');
  ask = { reqId: d.reqId };
  content.innerHTML = '';
  content.append(el('div', 'hdr', `<div class="t">Choose files</div><div class="sp"></div><span class="tag">${esc(d.files.length)} files</span>`));
  content.append(el('div', 'q', `<b>${esc(d.name)}</b>`));
  const list = fileList(d.files, 'tf-files');
  content.append(list);
  const acts = el('div', 'acts');
  const go = el('button', 'btn pri', '');
  const upd = () => { const n = list.querySelectorAll('input:checked').length; go.textContent = n ? `Download ${n}` : 'Download'; go.disabled = !n; };
  const all = el('button', 'btn sm', 'All'); all.onclick = () => { list.querySelectorAll('input').forEach((c) => { c.checked = true; }); upd(); };
  const none = el('button', 'btn sm', 'None'); none.onclick = () => { list.querySelectorAll('input').forEach((c) => { c.checked = false; }); upd(); };
  const cancel = el('button', 'btn', 'Cancel'); cancel.onclick = () => close();
  list.addEventListener('change', upd); upd();
  go.onclick = () => { api.call('add.respond', { reqId: d.reqId, action: 'start', selected: checkedFiles('tf-files') }); ask = null; current = null; };
  acts.append(all, none, el('div', 'sp'), cancel, go);
  content.append(acts);
}

// Queue choice, only when the user has made queues besides Main.
function queueRow(queues, id) {
  if (!queues || queues.length < 2) return '';
  const opts = queues.map((q) => `<option value="${esc(q.id)}">${esc(q.name)}${q.scheduled ? ' (scheduled)' : ''}</option>`).join('');
  return `<div class="k">Queue</div><div class="v"><select id="${id}" style="height:30px">${opts}</select></div>`;
}

// "When all downloads finish": countdown before closing / sleep / shutdown, with Cancel.
let afterTimer = null;
function showAfterDone(d) {
  current = 'afterdone'; place('prompt');
  content.innerHTML = '';
  content.append(el('div', 'hdr', '<div class="t">All downloads finished</div>'));
  const q = el('div', 'q', '');
  content.append(q);
  const acts = el('div', 'acts');
  const cancel = el('button', 'btn pri', 'Cancel'); cancel.onclick = () => { clearInterval(afterTimer); api.call('afterdone.cancel'); current = null; };
  const now = el('button', 'btn', 'Do it now'); now.onclick = () => { clearInterval(afterTimer); api.call('afterdone.now'); current = null; };
  acts.append(cancel, now);
  content.append(acts);
  const ends = Date.now() + d.seconds * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((ends - Date.now()) / 1000));
    q.innerHTML = `${esc(d.label)} in <b>${left}</b> second${left === 1 ? '' : 's'}.`;
    if (!left) clearInterval(afterTimer);
  };
  clearInterval(afterTimer);
  tick();
  afterTimer = setInterval(tick, 250);
  setTimeout(() => cancel.focus(), 30);
}

// Several links at once: pick which to download.
function showLinksAsk(d) {
  current = 'links-ask'; place('dialog');
  ask = { reqId: d.reqId, folder: '' };
  content.innerHTML = '';
  const title = d.origin === 'clipboard' ? `${d.links.length} download links copied` : `Download ${d.links.length} links`;
  content.append(el('div', 'hdr', `<div class="t">${esc(title)}</div>`));
  const list = el('div', 'links');
  d.links.forEach((l, i) => {
    list.append(el('label', 'lrow', `<input type="checkbox" data-i="${i}" checked><div class="nm2"><div>${esc(l.name)}</div><div class="u">${esc(l.url)}</div></div>`));
  });
  content.append(list);
  const frm = el('div', 'frm', '<div class="k">Save to</div><div class="v"><span class="txt" id="la-folder"></span><button class="btn sm" id="la-change">Change</button></div>' + queueRow(d.queues, 'la-queue'));
  content.append(frm);
  const showFolder = () => { const x = document.getElementById('la-folder'); x.textContent = ask.folder || 'Sorted by file type'; x.title = ask.folder || ''; };
  showFolder();
  frm.querySelector('#la-change').onclick = async () => {
    const r = await api.call('add.chooseFolder', { current: d.folder });
    if (r && r.folder && ask) { ask.folder = r.folder; showFolder(); }
  };
  const acts = el('div', 'acts');
  const go = el('button', 'btn pri', '');
  go.id = 'la-go';
  const count = () => list.querySelectorAll('input:checked').length;
  const upd = () => { go.textContent = `Download ${count()}`; go.disabled = !count(); };
  const all = el('button', 'btn sm', 'All'); all.onclick = () => { list.querySelectorAll('input').forEach((c) => { c.checked = true; }); upd(); };
  const none = el('button', 'btn sm', 'None'); none.onclick = () => { list.querySelectorAll('input').forEach((c) => { c.checked = false; }); upd(); };
  const cancel = el('button', 'btn', 'Cancel'); cancel.onclick = () => close();
  list.addEventListener('change', upd);
  upd();
  go.onclick = () => {
    const selected = [...list.querySelectorAll('input:checked')].map((c) => Number(c.dataset.i));
    const q = document.getElementById('la-queue');
    api.call('add.respond', { reqId: ask.reqId, action: 'start', selected, folder: ask.folder, queue: q ? q.value : 'main' });
    ask = null; current = null;
  };
  acts.append(all, none, el('div', 'sp'), cancel, go);
  content.append(acts);
}

// ---- icons ----
function playSvg() { return '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>'; }
function playSmSvg() { return '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>'; }
function stopSvg() { return '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>'; }
function pauseSvg() { return '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>'; }
function ccSvg() { return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 11h2M8 14h2M14 11h2M14 14h2"/></svg>'; }
function dlSvg() { return '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10m0 0l-3.5-3.5M12 14l3.5-3.5"/><path d="M5 19h14"/></svg>'; }
function checkSvg() { return '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>'; }
function xSvg() { return '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'; }
function folderSvg() { return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'; }
function catSvg(cat) {
  const m = { video: playSvg(), music: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/><path d="M9 18V5l12-2v13"/></svg>' };
  return m[cat] || '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>';
}
