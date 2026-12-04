'use strict';
const bridge = window.novadmInternal;
const $ = (id) => document.getElementById(id);
let current = {};

const TOGGLES = ['secureDnsStrict', 'adblock', 'categoryFolders', 'convertTsToMp4', 'pageTitleNames', 'autoResume', 'notifyOnComplete', 'clipboardWatch', 'startWithWindows', 'preventSleep', 'markOfTheWeb', 'torrentAskFiles', 'openTorrentFiles', 'torrentTrackerList', 'apiEnabled', 'magnetHandler', 'extractArchives', 'deleteAfterExtract', 'showBookmarksBar', 'restoreTabs', 'blockThirdPartyCookies', 'httpsUpgrade', 'debounceLinks', 'stripTrackingParams', 'deAmp', 'clearHistoryOnExit', 'clearCookiesOnExit', 'clearCacheOnExit', 'breachCheck', 'phishingCheck', 'updateCheck', 'ytdlpAuto', 'memorySaver'];
const TEXTS = ['clipboardExtensions', 'proxyServer', 'proxyBypass', 'proxyPac', 'proxyUser', 'afterArgs', 'webhookUrl'];
const NUMBERS = { connections: [1, 32], maxActive: [1, 10], speedLimitKBps: [0, 1e7], minMediaKB: [0, 1e6], torrentSeedMinutes: [0, 100000], torrentUploadKBps: [0, 1e7], apiPort: [1024, 65535] };
const SELECTS = ['secureDns', 'popupMode', 'searchEngine', 'downloadTransport', 'proxyMode', 'proxyType', 'closeToTray', 'scanDownloads', 'theme', 'accent', 'uiScale', 'discardTabsAfter', 'fingerprinting', 'securityLevel'];

function flashSaved() {
  const s = $('saved');
  s.classList.add('on');
  clearTimeout(flashSaved.t);
  flashSaved.t = setTimeout(() => s.classList.remove('on'), 1200);
}

async function save(patch) {
  current = await bridge.setSettings(patch);
  render();
  flashSaved();
  // DNS status updates after the new servers are tested.
  if ('secureDns' in patch || 'secureDnsCustom' in patch || 'secureDnsStrict' in patch) setTimeout(async () => { current = await bridge.getSettings(); renderDns(); }, 4500);
}

function fillOptions() {
  const dns = $('secureDns');
  dns.innerHTML = '';
  for (const [key, p] of Object.entries(current.dnsProviders || {})) dns.add(new Option(p.name, key));
  dns.add(new Option('Custom', 'custom'));
  dns.add(new Option('Off (use network DNS)', 'off'));
  const se = $('searchEngine');
  se.innerHTML = '';
  for (const [key, e] of Object.entries(current.searchEngines || {})) se.add(new Option(e.name, key));
}

// REQ-309: the sites forgotten when NovaDM closes, each with a remove button.
function renderForget() {
  const box = $('forgetList');
  box.textContent = '';
  const sites = current.forgetSites || [];
  if (!sites.length) { const e = document.createElement('div'); e.className = 'fempty'; e.textContent = 'No sites yet.'; box.append(e); return; }
  for (const site of sites) {
    const r = document.createElement('div'); r.className = 'frow';
    const n = document.createElement('span'); n.textContent = site;
    const x = document.createElement('button'); x.className = 'fx'; x.textContent = '✕'; x.title = 'Stop forgetting ' + site; x.setAttribute('aria-label', 'Remove ' + site);
    x.onclick = () => save({ forgetSites: sites.filter((s) => s !== site) });
    r.append(n, x); box.append(r);
  }
}

// REQ-311: how many of My filters are on, and the lines that are not rules.
function renderMyFilters(error) {
  const el = $('myFiltersStatus');
  const st = current.myFiltersStatus || { rules: 0, bad: [] };
  el.className = 'status';
  if (error) { el.textContent = error; el.classList.add('warn'); return; }
  const on = `${st.rules} rule${st.rules === 1 ? '' : 's'} on.`;
  if (!st.bad.length) { el.textContent = on; return; }
  el.textContent = `${on} Not understood: ${st.bad.map((b) => `line ${b.line}`).join(', ')}${st.more ? ` and ${st.more} more` : ''}.`;
  el.title = st.bad.map((b) => `${b.line}: ${b.text}`).join('\n');
  el.classList.add('warn');
}

function renderDns() {
  const st = current.dnsStatus || {};
  const el = $('dnsStatus');
  el.className = 'status';
  if (st.mode === 'secure' && st.unreachable) { el.textContent = st.note; el.classList.add('warn'); }
  else if (st.mode === 'secure') { el.textContent = 'Active: lookups are encrypted.'; el.classList.add('ok'); }
  else if (st.mode === 'automatic') { el.textContent = st.note || 'Encrypted when possible, normal DNS as fallback.'; el.classList.add('warn'); }
  else if (st.mode === 'off') { el.textContent = 'Off: using your network’s DNS.'; }
  else {
    // Still testing the DNS servers at startup: show progress and check again shortly.
    el.textContent = 'Checking…';
    clearTimeout(renderDns.retry);
    renderDns.retry = setTimeout(async () => { current = await bridge.getSettings(); renderDns(); }, 1000);
  }
  $('customRow').hidden = current.secureDns !== 'custom';
  $('strictRow').hidden = current.secureDns === 'off';
}

function render() {
  for (const k of TOGGLES) $(k).checked = !!current[k];
  for (const k of Object.keys(NUMBERS)) if (document.activeElement !== $(k)) $(k).value = current[k];
  for (const k of SELECTS) $(k).value = current[k];
  for (const k of TEXTS) if (document.activeElement !== $(k)) $(k).value = current[k] || '';
  if (document.activeElement !== $('torrentSeedRatio')) $('torrentSeedRatio').value = current.torrentSeedRatio ?? 1;
  $('askEach').checked = !current.skipEditor;
  const pm = current.proxyMode;
  $('proxyManualRow').hidden = pm !== 'manual';
  $('proxyBypassRow').hidden = pm !== 'manual';
  $('proxyPacRow').hidden = pm !== 'pac';
  $('proxyAuthRow').hidden = pm !== 'manual' && pm !== 'pac';
  $('proxyPass').placeholder = current.proxyHasPassword ? 'Password saved' : 'Password';
  $('afterProgramShow').textContent = current.afterProgram || 'None';
  renderRules();
  renderForget();
  if (document.activeElement !== $('myFilters')) $('myFilters').value = current.myFilters || '';
  renderMyFilters();
  renderProfiles();
  if (document.activeElement !== $('secureDnsCustom')) $('secureDnsCustom').value = current.secureDnsCustom || '';
  $('downloadDir').textContent = current.downloadDir || '';
  $('downloadDir').title = current.downloadDir || '';
  renderDns();
}

async function renderExtensions() {
  const host = $('extList');
  let data;
  try { data = await bridge.call('extensions.list'); } catch { data = { list: [] }; }
  host.innerHTML = '';
  if (!data.ready) {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<div class="lbl"><span>Loading extensions…</span></div>';
    host.appendChild(row);
    setTimeout(renderExtensions, 1500);
    return;
  }
  if (!data.list.length) {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<div class="lbl"><span>No extensions installed.</span></div>';
    host.appendChild(row);
    return;
  }
  for (const e of data.list) {
    const row = document.createElement('div'); row.className = 'row';
    const lbl = document.createElement('div'); lbl.className = 'lbl';
    const b = document.createElement('b'); b.textContent = `${e.name} ${e.version ? '· ' + e.version : ''}`;
    const s = document.createElement('span'); s.textContent = e.description || e.id;
    lbl.append(b, s);
    if (e.limited) {
      const w = document.createElement('span'); w.style.color = 'var(--warn, #e0a030)';
      w.textContent = "Blocks with Chrome's declarativeNetRequest, which NovaDM can't run: it won't block anything here. NovaDM's own ad blocker (Guard) does that job.";
      lbl.append(w);
    }
    const rm = document.createElement('button'); rm.textContent = 'Remove';
    rm.onclick = async () => { rm.disabled = true; rm.textContent = 'Removing…'; await bridge.call('extensions.remove', { id: e.id }); renderExtensions(); };
    if (e.hasOptions) {
      const op = document.createElement('button'); op.textContent = 'Options';
      op.onclick = () => bridge.call('extensions.options', { id: e.id });
      row.append(lbl, op, rm);
    } else row.append(lbl, rm);
    host.appendChild(row);
  }
}

// Linux wording for the Windows-specific texts (data-linux), and rows that mean nothing there (data-windows-only).
function forThisSystem(doc = document, platform = navigator.platform) {
  if (!/^Linux/.test(platform)) return;
  for (const el of doc.querySelectorAll('[data-linux]')) el.textContent = el.dataset.linux;
  for (const el of doc.querySelectorAll('[data-windows-only]')) el.hidden = true;
}

async function init() {
  forThisSystem();
  if (!bridge) return;
  $('openStore').onclick = () => bridge.call('extensions.openStore');
  renderExtensions();
  current = await bridge.getSettings();
  fillOptions();
  render();
  for (const k of TOGGLES) $(k).addEventListener('change', () => save({ [k]: $(k).checked }));
  for (const k of SELECTS) $(k).addEventListener('change', () => save({ [k]: $(k).value }));
  $('torrentSeedRatio').addEventListener('change', () => save({ torrentSeedRatio: Math.max(0, Math.min(100, Number($('torrentSeedRatio').value) || 0)) }));
  for (const [k, [min, max]] of Object.entries(NUMBERS)) {
    $(k).addEventListener('change', () => {
      let v = Math.round(Number($(k).value));
      if (!Number.isFinite(v)) v = current[k];
      v = Math.min(max, Math.max(min, v));
      save({ [k]: v });
    });
  }
  $('secureDnsCustom').addEventListener('change', () => save({ secureDnsCustom: $('secureDnsCustom').value.trim() }));
  for (const k of TEXTS) $(k).addEventListener('change', () => save({ [k]: $(k).value.trim() }));
  $('askEach').addEventListener('change', () => save({ skipEditor: !$('askEach').checked }));
  $('proxyPass').addEventListener('change', async () => {
    const r = await bridge.setProxyPassword($('proxyPass').value);
    $('proxyPass').value = '';
    if (r && r.ok === false) $('proxyPassState').textContent = r.error;
    current = await bridge.getSettings(); render(); flashSaved();
  });
  $('chooseDir').addEventListener('click', async () => { current = await bridge.chooseDownloadDir(); render(); });
  initFfmpeg();
  initAria2();
  initProfiles();
  initRules();
  initIntegration();
  initYtdlp();
  initSiteExtensions();
  initSearch();
}

// An add-on that isn't installed: say so, and what doesn't work without it.
function notInstalled(el, what) {
  el.textContent = `\u26a0 Not installed: ${what}`;
  el.classList.add('warn');
}

// ---- Search: hide the settings whose text (label, help, choices) doesn't match ----
function initSearch() {
  const box = $('settingsSearch');
  box.addEventListener('input', () => {
    const q = box.value.trim().toLowerCase();
    let shown = 0;
    for (const card of document.querySelectorAll('.card')) {
      const head = card.previousElementSibling && card.previousElementSibling.tagName === 'H2' ? card.previousElementSibling : null;
      const headHit = !!q && !!head && head.textContent.toLowerCase().includes(q);
      let any = false;
      for (const row of card.querySelectorAll(':scope > .row')) {
        const hit = !q || headHit || row.textContent.toLowerCase().includes(q);
        row.classList.toggle('nomatch', !hit);
        if (hit && !row.hidden) any = true;
      }
      card.classList.toggle('nomatch', !any);
      if (head) head.classList.toggle('nomatch', !any);
      if (any) shown++;
    }
    $('noMatch').hidden = shown > 0;
  });
}

// ---- FFmpeg (Add-ons) ----
function renderFfmpeg(st) {
  const el = $('ffStatus');
  el.className = 'status';
  if (st.installed) {
    el.textContent = `FFmpeg ${st.version} is ready` + (st.custom ? ` (${st.path})` : '');
    el.classList.add('ok');
  } else if (st.installing) { el.textContent = 'Installing…'; return; } else notInstalled(el, 'joining WebM / plain MP4 picture and sound, saving sound only, and repairing videos don\u2019t work yet.');
  $('ffInstall').hidden = !!st.installed && !st.custom;
  $('ffInstall').textContent = st.installed ? 'Install NovaDM\'s copy' : 'Install';
  $('ffRemove').hidden = !st.installed;
  showGoBack($('ffBack'), st);
}

// TD-012: after an update, the copy it replaced is kept; this button puts it back (a broken new build has a way back).
function showGoBack(btn, st) {
  btn.hidden = st.previous == null || !!st.custom;
  btn.textContent = st.previous ? `Go back to ${st.previous}` : 'Go back to the earlier copy';
}
async function goBack(name, statusEl, render) {
  try { render(await bridge.call(`${name}.restore`)); } catch (e) { statusEl.textContent = `Could not go back: ${e.message}`; statusEl.className = 'status warn'; }
}

async function initFfmpeg() {
  const refresh = async () => { try { renderFfmpeg(await bridge.call('ffmpeg.status')); } catch {} };
  const phaseText = { checking: 'Finding the newest build…', downloading: 'Downloading…', verifying: 'Checking the download…', unpacking: 'Unpacking…' };
  bridge.on('ffmpeg', (p) => {
    const el = $('ffStatus');
    const bar = $('ffBar');
    if (p.phase === 'error') { el.textContent = p.error; el.className = 'status warn'; bar.hidden = true; return; }
    if (p.phase === 'done') { bar.hidden = true; refresh(); return; }
    el.textContent = phaseText[p.phase] || p.phase;
    if (p.phase === 'downloading' && p.size > 0) {
      bar.hidden = false;
      bar.firstElementChild.style.width = Math.round((p.received / p.size) * 100) + '%';
      el.textContent = `Downloading… ${Math.round(p.received / 1048576)} of ${Math.round(p.size / 1048576)} MB`;
    }
  });
  $('ffInstall').onclick = async () => {
    $('ffInstall').disabled = true;
    const r = await bridge.call('ffmpeg.install');
    $('ffInstall').disabled = false;
    if (r && r.ok) renderFfmpeg(r.status);
  };
  $('ffChoose').onclick = async () => renderFfmpeg(await bridge.call('ffmpeg.choose'));
  $('ffRemove').onclick = async () => renderFfmpeg(await bridge.call('ffmpeg.uninstall'));
  $('ffBack').onclick = () => goBack('ffmpeg', $('ffStatus'), renderFfmpeg);
  refresh();
}

// ---- rules: categories/folders and per-site settings ----
const CAT_NAMES = { video: 'Video', music: 'Music', images: 'Images', documents: 'Documents', archives: 'Archives', programs: 'Programs', other: 'Other' };
function renderRules() {
  const list = $('ruleList');
  if (!list || list.contains(document.activeElement)) return;
  list.innerHTML = '';
  (current.categoryRules || []).forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<div class="mini"><select data-k="by"><option value="type">File type</option><option value="site">Site</option><option value="text">Address contains</option></select>
      <input type="text" data-k="value" placeholder="e.g. psd ai" spellcheck="false"> <span>→</span>
      <select data-k="category">${Object.entries(CAT_NAMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input type="text" data-k="folder" placeholder="Folder (optional)" spellcheck="false"><button data-a="pick">…</button><button data-a="del">Remove</button></div>`;
    for (const el of row.querySelectorAll('[data-k]')) el.value = r[el.dataset.k] || (el.dataset.k === 'category' ? 'other' : '');
    row.addEventListener('change', () => saveRules());
    row.querySelector('[data-a="pick"]').onclick = async () => { const f = await bridge.settingsOp('chooseFolder'); if (f && f.folder) { row.querySelector('[data-k="folder"]').value = f.folder; saveRules(); } };
    row.querySelector('[data-a="del"]').onclick = () => { row.remove(); saveRules(); };
    list.append(row);
  });
  const sites = $('siteList');
  if (sites.contains(document.activeElement)) return;
  sites.innerHTML = '';
  (current.siteSettings || []).forEach((s) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<div class="mini capped"><label>Site<input type="text" data-k="site" placeholder="example.com" spellcheck="false"></label>
      <label>Connections<input type="number" data-k="connections" min="0" max="32" title="0 = the general setting"></label>
      <label>Limit KB/s<input type="number" data-k="speedLimitKBps" min="0" step="50" title="0 = no limit"></label>
      <label>Browser name<input type="text" data-k="userAgent" placeholder="Optional" spellcheck="false"></label>
      <label>Sign-in<input type="text" data-k="user" placeholder="User name" spellcheck="false"></label>
      <label>Password<input type="password" data-p="1" placeholder="${s.hasPassword ? 'Saved' : 'None'}"></label>
      <button data-a="del">Remove</button></div>`;
    for (const el of row.querySelectorAll('[data-k]')) el.value = s[el.dataset.k] ?? (el.type === 'number' ? 0 : '');
    row.addEventListener('change', async (e) => {
      if (e.target.dataset.p) { await saveSites(); await bridge.settingsOp('sitePassword', { site: row.querySelector('[data-k="site"]').value.trim(), password: e.target.value }); e.target.value = ''; current = await bridge.getSettings(); renderRules(); flashSaved(); return; }
      saveSites();
    });
    row.querySelector('[data-a="del"]').onclick = () => { row.remove(); saveSites(); };
    sites.append(row);
  });
}
function rowsOf(id) {
  return [...$(id).querySelectorAll('.row')].map((row) => {
    const o = {};
    for (const el of row.querySelectorAll('[data-k]')) o[el.dataset.k] = el.type === 'number' ? Number(el.value) || 0 : el.value.trim();
    return o;
  });
}
function saveRules() { return save({ categoryRules: rowsOf('ruleList').filter((r) => r.value) }); }
function saveSites() { return save({ siteSettings: rowsOf('siteList').filter((s) => s.site) }); }
$('clearNow').onclick = () => bridge.navigate('novadm://history?clear=1');
$('myFiltersSave').onclick = () => {
  const text = $('myFilters').value;
  // The same limits as main (settings.js refuses anything bigger and keeps the saved rules).
  if (new TextEncoder().encode(text).length > 64 * 1024) return renderMyFilters('Too big: My filters can hold at most 64 KB. Nothing was saved.');
  if (text.split('\n').length > 2000) return renderMyFilters('Too many lines: My filters can hold at most 2,000. Nothing was saved.');
  save({ myFilters: text });
};

function initRules() {
  $('ruleAdd').onclick = async () => { await save({ categoryRules: [...(current.categoryRules || []), { by: 'type', value: '', category: 'other', folder: '' }] }); renderRules(); };
  $('siteAdd').onclick = async () => { await save({ siteSettings: [...(current.siteSettings || []), { site: '', connections: 0, speedLimitKBps: 0, userAgent: '', user: '' }] }); renderRules(); };
  $('afterProgramChoose').onclick = async () => { current = await bridge.settingsOp('chooseProgram'); render(); };
  $('afterProgramClear').onclick = () => save({ afterProgram: '' });
}

// ---- site extensions ----
function renderSiteExtensions(list) {
  const host = $('seList');
  host.innerHTML = '';
  for (const e of list || []) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<div class="lbl"><b></b><span></span></div><label class="sw"><input type="checkbox"><i></i></label><button>Remove</button>`;
    row.querySelector('b').textContent = `${e.name} ${e.version}`;
    row.querySelector('span').textContent = (e.description ? e.description + ' · ' : '') + 'Reads: ' + e.matches.join(', ');
    const cb = row.querySelector('input');
    cb.checked = e.enabled;
    cb.onchange = async () => renderSiteExtensions(await bridge.call('siteext.setEnabled', { id: e.id, enabled: cb.checked }));
    row.querySelector('button').onclick = async () => renderSiteExtensions(await bridge.call('siteext.remove', { id: e.id }));
    host.append(row);
  }
}
function siteExtMessage(text) { $('seMsg').hidden = !text; $('seMsgText').textContent = text || ''; }
async function initSiteExtensions() {
  const refresh = async () => { try { renderSiteExtensions(await bridge.call('siteext.list')); } catch {} };
  const after = (r) => { siteExtMessage(r && r.error ? r.error : r && r.ok ? `Installed ${r.name}.` : ''); refresh(); };
  $('seFolder').onclick = async () => after(await bridge.call('siteext.installFolder'));
  $('seGitHubAdd').onclick = async () => { siteExtMessage('Downloading…'); after(await bridge.call('siteext.installGitHub', { url: $('seGitHub').value.trim() })); };
  refresh();
}

// ---- yt-dlp (Add-ons) ----
function initYtdlp() {
  const render = (st) => {
    const el = $('ytStatus');
    el.className = 'status';
    if (st.installed) { el.textContent = `yt-dlp ${st.version} is ready` + (st.custom ? ` (${st.path})` : ''); el.classList.add('ok'); }
    else if (st.installing) el.textContent = 'Installing…';
    else notInstalled(el, '\u201cFind with yt-dlp\u201d in the media panel doesn\u2019t work yet.');
    $('ytInstall').hidden = !!st.installed && !st.custom;
    $('ytInstall').textContent = st.installed ? 'Install NovaDM\'s copy' : 'Install';
    $('ytRemove').hidden = !st.installed;
    showGoBack($('ytBack'), st);
  };
  const refresh = async () => { try { render(await bridge.call('ytdlp.status')); } catch {} };
  bridge.on('ytdlp', (p) => {
    const el = $('ytStatus'); const bar = $('ytBar');
    if (p.phase === 'error') { el.textContent = p.error; el.className = 'status warn'; bar.hidden = true; return; }
    if (p.phase === 'done') { bar.hidden = true; refresh(); return; }
    el.textContent = { checking: 'Reading the release…', downloading: 'Downloading…', verifying: 'Checking the download…' }[p.phase] || p.phase;
    if (p.phase === 'downloading' && p.size > 0) { bar.hidden = false; bar.firstElementChild.style.width = Math.round((p.received / p.size) * 100) + '%'; }
  });
  $('ytInstall').onclick = async () => { $('ytInstall').disabled = true; const r = await bridge.call('ytdlp.install'); $('ytInstall').disabled = false; if (r && r.ok) render(r.status); };
  $('ytChoose').onclick = async () => render(await bridge.call('ytdlp.choose'));
  $('ytRemove').onclick = async () => render(await bridge.call('ytdlp.uninstall'));
  $('ytBack').onclick = () => goBack('ytdlp', $('ytStatus'), render);
  refresh();
}

// ---- other browsers and apps (local API) ----
async function renderIntegration() {
  let st;
  try { st = await bridge.call('integration.status'); } catch { return; }
  const el = $('apiStatus');
  el.className = 'status';
  if (!st.enabled) el.textContent = 'Off.';
  else if (st.running) { el.textContent = `On: http://127.0.0.1:${st.port}`; el.classList.add('ok'); }
  else { el.textContent = st.error || 'Starting…'; el.classList.add('warn'); }
  $('apiKeyRow').hidden = !st.enabled;
  $('apiPortRow').hidden = !st.enabled;
  $('apiKey').textContent = st.key || '';
}
function initIntegration() {
  $('apiCopy').onclick = async () => { await bridge.call('integration.copyKey'); $('apiCopy').textContent = 'Copied'; setTimeout(() => { $('apiCopy').textContent = 'Copy'; }, 1000); };
  $('apiNewKey').onclick = async () => { await bridge.call('integration.newKey'); renderIntegration(); };
  $('openExtFolder').onclick = () => bridge.call('integration.openExtensionFolder');
  for (const id of ['apiEnabled', 'apiPort']) $(id).addEventListener('change', () => setTimeout(renderIntegration, 400));
  renderIntegration();
}

// ---- aria2 (Add-ons) ----
async function initAria2() {
  const render = (st) => {
    const el = $('a2Status');
    el.className = 'status';
    if (st.installed) { el.textContent = `aria2 ${st.version || ''} is ready` + (st.custom ? ` (${st.path})` : st.system ? ' (from the system)' : ''); el.classList.add('ok'); }
    else if (st.installing) el.textContent = 'Installing…';
    else notInstalled(el, st.systemOnly ? 'install the aria2 package: sudo apt install aria2' : 'torrents and magnet links can\u2019t be downloaded yet.');
    // Linux: aria2 comes with the system (a .deb dependency), so there is nothing to install or remove here.
    $('a2Install').hidden = !!st.systemOnly || (!!st.installed && !st.custom);
    $('a2Remove').hidden = !st.installed || !!st.system;
  };
  const refresh = async () => { try { render(await bridge.call('torrents.status')); } catch {} };
  bridge.on('aria2', (p) => {
    const el = $('a2Status');
    const bar = $('a2Bar');
    if (p.phase === 'error') { el.textContent = p.error; el.className = 'status warn'; bar.hidden = true; return; }
    if (p.phase === 'done') { bar.hidden = true; refresh(); return; }
    el.textContent = { downloading: 'Downloading…', verifying: 'Checking the download…', unpacking: 'Unpacking…' }[p.phase] || p.phase;
    if (p.phase === 'downloading' && p.size > 0) { bar.hidden = false; bar.firstElementChild.style.width = Math.round((p.received / p.size) * 100) + '%'; }
  });
  $('a2Install').onclick = async () => { $('a2Install').disabled = true; const r = await bridge.call('torrents.install'); $('a2Install').disabled = false; if (r && r.ok) render(r.status); };
  $('a2Choose').onclick = async () => render(await bridge.call('torrents.choose'));
  $('a2Remove').onclick = async () => render(await bridge.call('torrents.uninstall'));
  refresh();
}

// ---- about ----
async function initAbout() {
  const render = (a, checked) => {
    $('aboutVersion').textContent = `NovaDM ${a.version}`;
    $('aboutBuild').textContent = `${a.install === 'installed' ? 'Installed' : a.install === 'portable' ? 'Portable' : 'Run from source'} · Electron ${a.electron} · Chromium ${a.chromium}`;
    const u = a.update;
    const el = $('aboutUpdate');
    el.className = 'status';
    if (u && u.phase === 'ready') { el.textContent = `NovaDM ${u.version} is ready. Restart to finish updating.`; el.classList.add('ok'); }
    else if (u && u.phase === 'downloading') el.textContent = `Downloading NovaDM ${u.version}… ${u.percent || 0}%`;
    else if (u && u.phase === 'error') { el.textContent = `Couldn’t download NovaDM ${u.version}: ${u.error || ''}`; el.classList.add('warn'); }
    else if (u) { el.textContent = `NovaDM ${u.version} is available.`; el.classList.add('warn'); }
    else if (checked === false) { el.textContent = 'Couldn’t reach GitHub. Try again later.'; el.classList.add('warn'); }
    else if (checked) { el.textContent = 'You have the latest version.'; el.classList.add('ok'); }
    else el.textContent = a.auto ? 'Updates install by themselves.' : 'New versions show on the menu button.';
    $('aboutInstall').hidden = !(u && u.phase === 'ready');
    renderNotes(a.notes);
    if (a.addons) renderAddons(a.addons);
  };
  // Update preview: what's new in each version since this one (text from GitHub, shown as text only).
  const node = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  const renderNotes = (list) => {
    const box = $('aboutNotes');
    box.textContent = '';
    $('aboutNotesRow').hidden = !(list && list.length);
    for (const r of list || []) {
      box.append(node('h3', `What's new in NovaDM ${r.version}`));
      for (const s of r.sections) {
        if (s.title) box.append(node('h4', s.title));
        const ul = node('ul');
        for (const it of s.items) ul.append(node('li', it));
        box.append(ul);
      }
    }
  };
  // Add-ons and Electron: newest versions, Update buttons, and warnings for untested versions.
  const renderAddons = (list) => {
    const box = $('aboutAddons');
    box.textContent = '';
    for (const a of list) {
      const row = node('div', '', 'row');
      const lbl = node('div', '', 'lbl');
      lbl.append(node('b', a.name));
      lbl.append(node('span', a.error ? `Couldn’t check: ${a.error}`
        : `${a.installed ? `Installed: ${a.installed}` : 'Not installed'}${a.latest ? ` · Newest: ${a.latest}` : ''}`));
      const msg = a.warn || a.note || (a.update ? 'Update available.' : a.installed && !a.error ? 'Up to date.' : '');
      if (msg) lbl.append(node('div', (a.warn ? '⚠ ' : '') + msg, `status${a.warn ? ' warn' : a.update || a.note ? '' : ' ok'}`));
      // Known security problems (addon-vulns.js): the installed version and the newest one.
      const sec = a.security;
      if (sec && a.installed) {
        const list = (l) => l.slice(0, 4).map((v) => v.id + (v.severity ? ` (${v.severity.toLowerCase()})` : '')).join(', ') + (l.length > 4 ? ` and ${l.length - 4} more` : '');
        let text = '';
        let bad = false;
        if (sec.error) text = `Couldn’t look up known security problems (${sec.source}): ${sec.error}`;
        else if (sec.installed && sec.installed.length) {
          bad = true;
          const after = sec.latest ? (sec.latest.length ? ` ${a.latest} still has ${sec.latest.length}.` : ` ${a.latest} has none: update.`) : '';
          text = `⚠ Known security problems in ${a.installed} (${sec.source}): ${list(sec.installed)}.${after}`;
        } else if (sec.latest && sec.latest.length) {
          bad = true;
          text = `No known security problems in ${a.installed}. ⚠ The newest, ${a.latest}, has ${sec.latest.length} (${list(sec.latest)}): better to wait for a fix.`;
        } else if (sec.installed) text = `No known security problems (${sec.source}).`;
        if (text && sec.note) text += ` ${sec.note}`;
        if (text) lbl.append(node('div', text, `status${bad ? ' warn' : sec.error ? '' : ' ok'}`));
      }
      row.append(lbl);
      if (a.action) {
        const acts = node('div', '', 'ffacts');
        const btn = node('button', a.warn ? 'Update anyway' : 'Update');
        btn.onclick = async () => {
          if (a.warn && !confirm(`${a.warn}\n\nUpdate ${a.name} to ${a.latest} anyway?`)) return;
          btn.disabled = true; btn.textContent = 'Updating…';
          const r = await bridge.call(a.action, a.args || {}).catch((e) => ({ ok: false, error: e.message }));
          btn.textContent = r && r.ok ? 'Updated' : 'Failed';
          if (r && r.ok) $('aboutCheck').click(); // show the new versions
        };
        acts.append(btn);
        row.append(acts);
      }
      box.append(row);
    }
  };
  let info;
  try { info = await bridge.call('about.info'); } catch { return; }
  render(info);
  $('aboutCheck').onclick = async () => {
    $('aboutCheck').disabled = true;
    $('aboutUpdate').textContent = 'Checking…';
    $('aboutAddons').textContent = '';
    try { const r = await bridge.call('about.check'); render(r, r.checked); } finally { $('aboutCheck').disabled = false; }
  };
  $('aboutInstall').onclick = () => bridge.call('update.install');
  $('aboutReleases').onclick = () => bridge.navigate('https://github.com/AsuNnah/NovaDM/releases');
}

// novadm://settings?section=addons (add-on warning) or ?section=about (menu); scrolled to once the
// sections above it have filled in, so it doesn't move away.
const section = $(new URLSearchParams(location.search).get('section') || '-');
Promise.allSettled([init(), initAbout()]).then(() => { if (section) setTimeout(() => section.scrollIntoView(), 100); });

// ---- Country profiles (1.8.1, REQ-312) ----
let editing = null; // the profile being edited (a copy), or null
function renderProfiles() {
  const list = $('profileList');
  list.textContent = '';
  for (const p of current.proxyProfiles || []) {
    const row = document.createElement('div'); row.className = 'row';
    const lbl = document.createElement('div'); lbl.className = 'lbl';
    const b = document.createElement('b'); b.textContent = p.country ? `${p.name} · ${p.country}` : p.name;
    const s = document.createElement('span'); s.textContent = `${p.type.toUpperCase()} ${p.server} · ${p.timeZone} · ${p.lang}${p.id === current.proxyProfile ? ' · in use' : ''}`;
    lbl.append(b, s);
    const edit = document.createElement('button'); edit.textContent = 'Edit'; edit.onclick = () => openProfile(p);
    const del = document.createElement('button'); del.textContent = 'Delete';
    del.onclick = () => save({ proxyProfiles: (current.proxyProfiles || []).filter((x) => x.id !== p.id) });
    row.append(lbl, edit, del);
    list.append(row);
  }
}
function openProfile(p) {
  editing = p ? { ...p } : { id: 'p' + Date.now().toString(36), name: '', country: '', type: 'socks5', server: '', user: '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, lang: navigator.language };
  $('pfName').value = editing.name; $('pfCountry').value = editing.country; $('pfType').value = editing.type; $('pfServer').value = editing.server;
  $('pfUser').value = editing.user || ''; $('pfPass').value = ''; $('pfPass').placeholder = editing.hasPassword ? 'Password saved' : 'Password';
  $('pfTz').value = editing.timeZone; $('pfLang').value = editing.lang; $('pfError').textContent = '';
  $('profileEdit').hidden = false; $('pfName').focus();
}
function initProfiles() {
  const c = $('pfCountry');
  c.add(new Option('Choose…', ''));
  for (const [code, [name]] of Object.entries(current.countries || {}).sort((a, b) => a[1][0].localeCompare(b[1][0]))) c.add(new Option(`${name} (${code})`, code));
  // ICU lists some zones by their old names (Asia/Calcutta): the table's current names are added so a country always fills in.
  const zones = new Set([...Intl.supportedValuesOf('timeZone'), ...Object.values(current.countries || {}).map((r) => r[1])]);
  for (const tz of [...zones].sort()) $('pfTz').add(new Option(tz, tz));
  c.onchange = () => { const row = (current.countries || {})[c.value]; if (row) { $('pfTz').value = row[1]; $('pfLang').value = row[2]; } };
  $('profileAdd').onclick = () => openProfile(null);
  $('pfCancel').onclick = () => { editing = null; $('profileEdit').hidden = true; };
  $('pfSave').onclick = async () => {
    const p = { ...editing, name: $('pfName').value.trim(), country: $('pfCountry').value, type: $('pfType').value, server: $('pfServer').value.trim(), user: $('pfUser').value.trim(), timeZone: $('pfTz').value, lang: $('pfLang').value.trim() };
    const others = (current.proxyProfiles || []).filter((x) => x.id !== p.id);
    await save({ proxyProfiles: [...others, p] });
    if (!(current.proxyProfiles || []).some((x) => x.id === p.id)) { $('pfError').textContent = 'Not saved: check the proxy (host:port), the time zone and the language.'; return; }
    if ($('pfPass').value) { const r = await bridge.settingsOp('profilePassword', { id: p.id, password: $('pfPass').value }); if (r && r.ok === false) { $('pfError').textContent = r.error; return; } current = await bridge.getSettings(); }
    editing = null; $('profileEdit').hidden = true; renderProfiles();
  };
}
