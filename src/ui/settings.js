'use strict';
// Settings: settings.html has the sections and their controls; every control is saved as soon as it changes.
const bridge = window.novadmInternal;
const $ = (id) => document.getElementById(id);
let current = {};

const TOGGLES = ['secureDnsStrict', 'adblock', 'hideCookieBanners', 'categoryFolders', 'convertTsToMp4', 'pageTitleNames', 'autoResume', 'notifyOnComplete', 'clipboardWatch', 'startWithWindows', 'preventSleep', 'markOfTheWeb', 'torrentAskFiles', 'openTorrentFiles', 'torrentTrackerList', 'apiEnabled', 'magnetHandler', 'extractArchives', 'deleteAfterExtract', 'showBookmarksBar', 'restoreTabs', 'blockThirdPartyCookies', 'httpsUpgrade', 'debounceLinks', 'stripTrackingParams', 'deAmp', 'clearHistoryOnExit', 'clearCookiesOnExit', 'clearCacheOnExit', 'breachCheck', 'phishingCheck', 'updateCheck', 'ytdlpAuto', 'memorySaver'];
const TEXTS = ['clipboardExtensions', 'proxyServer', 'proxyBypass', 'proxyPac', 'proxyUser', 'afterArgs', 'webhookUrl'];
const NUMBERS = { connections: [1, 32], maxActive: [1, 10], minMediaKB: [0, 1e6], torrentSeedMinutes: [0, 100000], apiPort: [1024, 65535], retries: [0, 100], retryDelaySec: [1, 300], timeoutSec: [5, 600], minSplitKB: [64, 102400], torrentPort: [0, 65535] };
const SELECTS = ['secureDns', 'popupMode', 'searchEngine', 'downloadTransport', 'proxyMode', 'proxyType', 'closeToTray', 'scanDownloads', 'theme', 'accent', 'uiScale', 'discardTabsAfter', 'fingerprinting', 'securityLevel'];

const LIMITS = ['speedLimitKBps', 'torrentUploadKBps'];

/** A line that says how something stands: '' plain, 'done', 'wait' (not there yet) or 'fail' with their marks, 'warn' for something to look at. */
function say(el, state, text) {
  el.className = state === 'warn' ? 'warn' : `st ${state}`;
  el.innerHTML = state ? mark(state === 'warn' ? 'wait' : state) : '';
  el.append(make('span', '', esc(text)));
}
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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
  const sites = current.forgetSites || [];
  box.className = sites.length ? 'fs' : 'q';
  box.textContent = sites.length ? '' : 'No sites';
  for (const site of sites) {
    const chip = make('span', 'frow', `<span>${esc(site)}</span>`);
    const x = iconButton(`Stop forgetting ${site}`, 'close', 12, () => save({ forgetSites: sites.filter((s) => s !== site) })); x.classList.add('fx');
    chip.append(x); box.append(chip);
  }
}

// REQ-311: how many of My filters are on, and the lines that are not rules.
function renderMyFilters(error) {
  const el = $('myFiltersStatus');
  const st = current.myFiltersStatus || { rules: 0, bad: [] };
  if (error) { say(el, 'fail', error); return; }
  const on = `${st.rules} rule${st.rules === 1 ? '' : 's'} on`;
  el.title = st.bad.map((b) => `${b.line}: ${b.text}`).join('\n');
  if (!st.bad.length) { el.className = 'q'; el.textContent = on; return; }
  say(el, 'warn', `${on}. Not understood: ${st.bad.map((b) => `line ${b.line}`).join(', ')}${st.more ? ` and ${st.more} more` : ''}`);
}

function renderDns() {
  const st = current.dnsStatus || {};
  const el = $('dnsStatus');
  if (st.mode === 'secure' && st.unreachable) say(el, 'warn', st.note);
  else if (st.mode === 'secure') say(el, 'done', 'On. Lookups are encrypted.');
  else if (st.mode === 'automatic') say(el, 'warn', st.note || 'Encrypted when possible, normal DNS otherwise.');
  else if (st.mode === 'off') say(el, '', 'Off. Your network’s DNS is used.');
  else {
    // Still testing the DNS servers at startup: show progress and check again shortly.
    say(el, '', 'Checking…');
    clearTimeout(renderDns.retry);
    renderDns.retry = setTimeout(async () => { current = await bridge.getSettings(); renderDns(); }, 1000);
  }
  $('strictRow').hidden = current.secureDns === 'off';
}

function render() {
  for (const k of TOGGLES) $(k).checked = !!current[k];
  for (const k of Object.keys(NUMBERS)) if (document.activeElement !== $(k)) $(k).value = current[k];
  for (const k of SELECTS) $(k).value = current[k];
  for (const k of TEXTS) if (document.activeElement !== $(k)) $(k).value = current[k] || '';
  $('sumFiles').textContent = current.maxActive; $('sumConns').textContent = current.connections; $('sumAll').textContent = current.maxActive * current.connections;
  for (const k of LIMITS) if (!$(k).contains(document.activeElement)) $(k).replaceChildren(limitPick(current[k] || 0, (v, final) => final && save({ [k]: v }), 190));
  if (document.activeElement !== $('torrentSeedRatio')) $('torrentSeedRatio').value = current.torrentSeedRatio ?? 1;
  if (document.activeElement !== $('homepage')) $('homepage').value = current.homepage === 'novadm://newtab' ? '' : current.homepage;
  $('askEach').checked = !current.skipEditor;
  const pm = current.proxyMode;
  $('proxyManualRow').hidden = pm !== 'manual';
  $('proxyBypassRow').hidden = pm !== 'manual';
  $('proxyPacRow').hidden = pm !== 'pac';
  $('proxyAuthRow').hidden = pm !== 'manual' && pm !== 'pac';
  $('proxyPass').placeholder = current.proxyHasPassword ? 'Password saved' : 'Password';
  $('afterProgramShow').textContent = current.afterProgram || '';
  $('afterProgramClear').hidden = !current.afterProgram;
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
  const line = (text) => host.append(make('div', 'set', `<span class="help" style="grid-column:1/-1">${text}</span>`));
  if (!data.ready) { line('Loading extensions…'); setTimeout(renderExtensions, 1500); return; }
  if (!data.list.length) { line('No extensions installed.'); return; }
  for (const e of data.list) {
    const row = make('div', 'set', `<b>${esc(e.name)}${e.version ? ` <span class="q" style="font-weight:400">${esc(e.version)}</span>` : ''}</b><span class="help">${esc(e.description || e.id)}${e.limited ? `<span class="warn">${mark('wait')}<span>It blocks with Chrome’s declarativeNetRequest, which NovaDM can’t run, so it won’t block anything here. Guard does that job.</span></span>` : ''}</span><span class="ctl"></span>`);
    const rm = button('Remove', 'bare red', '', async () => { rm.disabled = true; rm.textContent = 'Removing…'; await bridge.call('extensions.remove', { id: e.id }); renderExtensions(); });
    if (e.hasOptions) row.lastChild.append(button('Options', '', '', () => bridge.call('extensions.options', { id: e.id })));
    row.lastChild.append(rm);
    host.append(row);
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
  $('myFiltersEdit').onclick = () => { const b = $('myFiltersBox'); b.hidden = !b.hidden; $('myFiltersEdit').setAttribute('aria-expanded', String(!b.hidden)); if (!b.hidden) $('myFilters').focus(); };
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
      save({ [k]: v }).then(() => { $(k).value = current[k]; }); // a refused value shows as the one in use
    });
  }
  $('secureDnsCustom').addEventListener('change', () => save({ secureDnsCustom: $('secureDnsCustom').value.trim(), ...($('secureDnsCustom').value.trim() ? { secureDns: 'custom' } : {}) }));
  for (const k of TEXTS) $(k).addEventListener('change', () => save({ [k]: $(k).value.trim() }));
  $('homepage').addEventListener('change', () => { const v = $('homepage').value.trim(); save({ homepage: !v ? 'novadm://newtab' : /^[a-z][a-z\d+.-]*:\/\//i.test(v) ? v : `https://${v}` }).then(() => { $('homepage').value = current.homepage === 'novadm://newtab' ? '' : current.homepage; }); });
  $('askEach').addEventListener('change', () => save({ skipEditor: !$('askEach').checked }));
  $('proxyPass').addEventListener('change', async () => {
    const r = await bridge.setProxyPassword($('proxyPass').value);
    $('proxyPass').value = '';
    if (r && r.ok === false) $('proxyPassState').textContent = r.error;
    current = await bridge.getSettings(); render(); flashSaved();
  });
  $('chooseDir').addEventListener('click', async () => { current = await bridge.chooseDownloadDir(); render(); });
  initAddon('ff', 'ffmpeg', 'ffmpeg', true);
  initAddon('a2', 'aria2', 'torrents', false);
  initProfiles();
  initRules();
  initIntegration();
  initAddon('yt', 'ytdlp', 'ytdlp', true);
  initSiteExtensions();
  initSearch();
  for (const b of document.querySelectorAll('.more')) b.onclick = () => { const t = b.nextElementSibling; t.hidden = !t.hidden; b.textContent = t.hidden ? 'More' : 'Less'; b.setAttribute('aria-expanded', String(!t.hidden)); };
}

// ---- sections and search ----
const SECTIONS = [...document.querySelectorAll('.pane > section')].map((s) => s.id);
const ALIAS = { addons: 'add-ons', network: 'country-profiles' }; // the names before 1.10.0, still used inside NovaDM
function showSection(id, push) {
  id = ALIAS[id] || id;
  if (!SECTIONS.includes(id)) id = SECTIONS[0];
  if (push) history.pushState(null, '', ownUrl('settings.html', id)); else if (sectionInUrl() !== id) history.replaceState(null, '', ownUrl('settings.html', id));
  $('settingsSearch').value = '';
  for (const e of document.querySelectorAll('.nomatch, .found')) e.classList.remove('nomatch', 'found');
  $('noMatch').hidden = true;
  for (const s of SECTIONS) $(s).hidden = s !== id;
  for (const b of document.querySelectorAll('.si')) { const on = b.dataset.section === id; b.classList.toggle('on', on); if (on) { b.setAttribute('aria-current', 'page'); b.scrollIntoView({ block: 'nearest' }); } else b.removeAttribute('aria-current'); }
  document.querySelector('.pane').scrollTop = 0;
}
function sectionInUrl() { return new URLSearchParams(location.search).get('section'); }
for (const b of document.querySelectorAll('.si')) b.onclick = () => showSection(b.dataset.section, true);
document.querySelector('.side').addEventListener('keydown', (e) => { if (/^(Arrow(Up|Down)|Home|End)$/.test(e.key) && e.target.matches('.si')) setTimeout(() => document.activeElement.click(), 0); });
arrowKeys(document.querySelector('.side'), '.si');
window.addEventListener('popstate', () => showSection(sectionInUrl()));
showSection(sectionInUrl());

// Every setting whose words (label, help, choices) match, whatever section it is in.
function initSearch() {
  const box = $('settingsSearch');
  box.addEventListener('input', () => {
    const q = box.value.trim().toLowerCase();
    if (!q) return showSection(sectionInUrl());
    let any = false;
    const hit = (e) => e.textContent.toLowerCase().includes(q);
    for (const id of SECTIONS) {
      const s = $(id); const whole = hit(s.querySelector('h1')); let found = false;
      for (const card of s.querySelectorAll('.card')) {
        const head = card.previousElementSibling; const all = whole || (head && head.tagName === 'H3' && hit(head)); let some = false;
        for (const row of card.querySelectorAll('.set, .add, .rule, .sum3')) { const on = all || hit(row); row.classList.toggle('nomatch', !on); if (on && !row.hidden) some = true; }
        card.classList.toggle('nomatch', !some);
        for (let h = head; h && h.matches('h3, p'); h = h.previousElementSibling) { h.classList.toggle('nomatch', !some); if (h.tagName === 'H3') break; }
        found = found || some;
      }
      s.hidden = !found; s.classList.toggle('found', found); any = any || found;
    }
    for (const b of document.querySelectorAll('.si')) b.classList.remove('on');
    $('noMatch').hidden = any;
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box.value) { box.value = ''; showSection(sectionInUrl()); } });
}

// ---- add-ons: aria2, FFmpeg and yt-dlp, each with its state, Install, Use my own…, Go back and Remove ----
const PHASES = { checking: 'Finding the newest', downloading: 'Downloading', verifying: 'Checking it', unpacking: 'Unpacking' };
function initAddon(key, event, api, back) {
  const el = $(`${key}Status`); const bar = $(`${key}Bar`); const b = (name) => $(`${key}${name}`);
  const show = (st) => {
    const where = st.custom ? `, your own: ${st.path}` : st.system ? ', from the system' : '';
    if (st.installed) say(el, 'done', `Ready, ${st.version || ''}${where}`);
    else if (st.installing) return say(el, '', 'Installing…');
    else say(el, 'wait', st.systemOnly ? 'Not installed: sudo apt install aria2' : 'Not installed');
    // Linux: aria2 comes with the system (a .deb dependency), so there is nothing to install or remove here.
    b('Install').hidden = !!st.systemOnly || (!!st.installed && !st.custom);
    b('Install').textContent = st.installed ? 'Install NovaDM’s copy' : 'Install';
    b('Install').classList.toggle('pri', !st.installed);
    b('Remove').hidden = !st.installed || !!st.system;
    if (!back) return;
    // TD-012: after an update, the copy it replaced is kept; this button puts it back (a broken new build has a way back).
    b('Back').hidden = st.previous == null || !!st.custom;
    b('Back').textContent = st.previous ? `Go back to ${st.previous}` : 'Go back to the earlier copy';
  };
  const refresh = async () => { try { show(await bridge.call(`${api}.status`)); } catch {} };
  bridge.on(event, (p) => {
    bar.hidden = !(p.phase === 'downloading' && p.size > 0);
    if (p.phase === 'error') return say(el, 'fail', p.error);
    if (p.phase === 'done') return refresh();
    say(el, '', `${PHASES[p.phase] || p.phase}…`);
    if (!bar.hidden) { bar.firstElementChild.style.setProperty('--p', `${Math.round((p.received / p.size) * 100)}%`); el.lastChild.textContent = `${Math.round(p.received / 1048576)} of ${Math.round(p.size / 1048576)} MB`; }
  });
  b('Install').onclick = async () => { b('Install').disabled = true; const r = await bridge.call(`${api}.install`); b('Install').disabled = false; if (r && r.ok) show(r.status); };
  b('Choose').onclick = async () => show(await bridge.call(`${api}.choose`));
  b('Remove').onclick = async () => show(await bridge.call(`${api}.uninstall`));
  if (back) b('Back').onclick = async () => { try { show(await bridge.call(`${api}.restore`)); } catch (e) { say(el, 'fail', `Could not go back: ${e.message}`); } };
  refresh();
}

// ---- rules: categories/folders and per-site settings ----
const CAT_NAMES = { video: 'Video', music: 'Music', images: 'Images', documents: 'Documents', archives: 'Archives', programs: 'Programs', other: 'Other' };
function renderRules() {
  const list = $('ruleList');
  if (!list || list.contains(document.activeElement)) return;
  list.innerHTML = '';
  (current.categoryRules || []).forEach((r) => {
    const row = make('div', 'rule', `<select class="inp" data-k="by" aria-label="Rule for"><option value="type">File type</option><option value="site">Site</option><option value="text">Address contains</option></select>
      <input class="inp" type="text" data-k="value" placeholder="For example psd ai" spellcheck="false" aria-label="What to match" style="width:170px"><label class="q" style="align-self:center">goes to</label>
      <select class="inp" data-k="category" aria-label="Category">${Object.entries(CAT_NAMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input class="inp" type="text" data-k="folder" placeholder="Folder (optional)" spellcheck="false" aria-label="Folder" style="width:170px"><button class="btn" data-a="pick">Choose…</button><span class="r-end"><button class="btn bare red" data-a="del">Remove</button></span>`);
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
    const input = (label, attrs, width) => `<label>${label}<input class="inp" spellcheck="false" style="width:${width}px" ${attrs}></label>`;
    const row = make('div', 'rule', `${input('Site', 'type="text" data-k="site" placeholder="example.com"', 160)}${input('Connections', 'type="number" data-k="connections" min="0" max="32" title="0: as in Settings, Downloads"', 84)}${input('Limit, KB/s', 'type="number" data-k="speedLimitKBps" min="0" step="50" title="0: no limit"', 84)}${input('Browser name', 'type="text" data-k="userAgent" placeholder="Optional"', 130)}${input('User name', 'type="text" data-k="user" placeholder="None"', 110)}${input('Password', `type="password" data-p="1" placeholder="${s.hasPassword ? 'Saved' : 'None'}"`, 100)}<span class="r-end"><button class="btn bare red" data-a="del">Remove</button></span>`);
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
  return [...$(id).querySelectorAll('.rule')].map((row) => {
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
  host.innerHTML = list && list.length ? '' : '<div class="set"><span class="help" style="grid-column:1/-1">None yet.</span></div>';
  for (const e of list || []) {
    const row = make('div', 'set', `<b>${esc(e.name)} <span class="q" style="font-weight:400">${esc(e.version)}</span></b><span class="help">${e.description ? `${esc(e.description)} ` : ''}Reads ${esc(e.matches.join(', '))}</span><span class="ctl"><label class="toggle"><input type="checkbox" class="sw" role="switch" aria-label="${esc(e.name)}"></label><button class="btn bare red">Remove</button></span>`);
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

// ---- other browsers and apps (local API) ----
async function renderIntegration() {
  let st;
  try { st = await bridge.call('integration.status'); } catch { return; }
  const el = $('apiStatus');
  if (!st.enabled) el.textContent = '';
  else if (st.running) say(el, 'done', `On, at http://127.0.0.1:${st.port}`);
  else say(el, st.error ? 'fail' : '', st.error || 'Starting…');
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

// ---- about ----
async function initAbout() {
  const show = (a, checked) => {
    $('aboutVersion').textContent = a.version;
    $('aboutBuild').textContent = `${a.install === 'installed' ? 'Installed' : a.install === 'portable' ? 'Portable' : 'Run from source'}. Electron ${a.electron}, Chromium ${a.chromium}`;
    const u = a.update;
    const el = $('aboutUpdate');
    if (u && u.phase === 'ready') say(el, 'done', `NovaDM ${u.version} is ready. Restart to finish updating.`);
    else if (u && u.phase === 'downloading') say(el, 'run', `Downloading NovaDM ${u.version}, ${u.percent || 0}%`);
    else if (u && u.phase === 'error') say(el, 'fail', `Couldn’t download NovaDM ${u.version}: ${u.error || ''}`);
    else if (u) say(el, 'wait', `NovaDM ${u.version} is available.`);
    else if (checked === false) say(el, 'fail', 'Couldn’t reach GitHub. Try again later.');
    else if (checked) say(el, 'done', 'You have the latest version.');
    else el.textContent = a.auto ? 'Updates install by themselves. When one is ready, Restart to update appears here.' : 'A new version shows on the menu button, with a link to download it.';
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
      box.append(node('h3', `NovaDM ${r.version}`));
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
    $('aboutAddonsRow').hidden = !list.length;
    for (const a of list) {
      const help = node('span', '', 'help');
      const line = (state, text) => { const e = make('span'); say(e, state, text); help.append(e); };
      help.append(a.error ? `Couldn’t check: ${a.error}` : `${a.installed ? `Installed: ${a.installed}` : 'Not installed'}${a.latest ? `. Newest: ${a.latest}` : ''}`);
      const msg = a.warn || a.note || (a.update ? 'Update available.' : a.installed && !a.error ? 'Up to date.' : '');
      if (msg) line(a.warn ? 'warn' : a.update || a.note ? '' : 'done', msg);
      // Known security problems (addon-vulns.js): the installed version and the newest one.
      const sec = a.security;
      if (sec && a.installed) {
        const few = (l) => l.slice(0, 4).map((v) => v.id + (v.severity ? ` (${v.severity.toLowerCase()})` : '')).join(', ') + (l.length > 4 ? ` and ${l.length - 4} more` : '');
        let text = ''; let state = 'done';
        if (sec.error) { state = ''; text = `Couldn’t look up known security problems (${sec.source}): ${sec.error}`; }
        else if (sec.installed && sec.installed.length) {
          state = 'fail';
          const after = sec.latest ? (sec.latest.length ? ` ${a.latest} still has ${sec.latest.length}.` : ` ${a.latest} has none: update.`) : '';
          text = `Known security problems in ${a.installed} (${sec.source}): ${few(sec.installed)}.${after}`;
        } else if (sec.latest && sec.latest.length) {
          state = 'warn';
          text = `No known security problems in ${a.installed}. The newest, ${a.latest}, has ${sec.latest.length} (${few(sec.latest)}): better to wait for a fix.`;
        } else if (sec.installed) text = sec.unmatched ? `No security problems known for ${a.installed}.` : `No known security problems (${sec.source}).`;
        if (sec.unmatched === null) { if (state === 'done') state = ''; text += ' The newest reports couldn’t be read.'; }
        if (sec.unmatched) { if (state === 'done') state = ''; text += ` ${sec.unmatched} recent ${sec.unmatched === 1 ? 'report has' : 'reports have'} no version numbers yet (${sec.source}), so ${sec.unmatched === 1 ? 'it' : 'they'} may or may not concern yours.`; }
        if (text) line(state, sec.note ? `${text} ${sec.note}` : text);
      }
      const row = make('div', 'set', `<b>${esc(a.name)}</b>`); const ctl = node('span', '', 'ctl');
      row.append(help, ctl);
      if (a.action) {
        const update = async () => {
          btn.disabled = true; btn.textContent = 'Updating…';
          const r = await bridge.call(a.action, a.args || {}).catch((e) => ({ ok: false, error: e.message }));
          btn.textContent = r && r.ok ? 'Updated' : 'Failed';
          if (r && r.ok) $('aboutCheck').click(); // show the new versions
        };
        const btn = button(a.warn ? 'Update anyway…' : 'Update', '', '', () => (a.warn ? void dialogBox(`Update ${esc(a.name)} to ${esc(a.latest)} anyway?`, esc(a.warn), [['Cancel', 'pri'], ['Update anyway', '', () => { update(); }]]) : update()));
        ctl.append(btn);
      }
      box.append(row);
    }
  };
  let info;
  try { info = await bridge.call('about.info'); } catch { return; }
  show(info);
  $('aboutCheck').onclick = async () => {
    $('aboutCheck').disabled = true;
    say($('aboutUpdate'), '', 'Checking…');
    try { const r = await bridge.call('about.check'); show(r, r.checked); } finally { $('aboutCheck').disabled = false; }
  };
  $('aboutInstall').onclick = () => bridge.call('update.install');
  $('aboutKeys').onclick = () => bridge.call('about.keys');
  $('aboutReport').onclick = () => bridge.call('about.report');
  for (const [id, file] of [['aboutLicence', 'LICENSE'], ['aboutPrivacy', 'PRIVACY.md'], ['aboutNotices', 'THIRD-PARTY-NOTICES.txt']]) $(id).onclick = () => bridge.navigate(`https://github.com/AsuNnah/NovaDM/blob/main/${file}`);
  $('aboutSource').onclick = () => bridge.navigate('https://github.com/AsuNnah/NovaDM');
  $('aboutReleases').onclick = () => bridge.navigate('https://github.com/AsuNnah/NovaDM/releases');
}

init();
initAbout();

// ---- Country profiles (1.8.1, REQ-312) ----
let editing = null; // the profile being edited (a copy), or null
function renderProfiles() {
  const list = $('profileList');
  list.textContent = '';
  for (const p of current.proxyProfiles || []) {
    const using = p.id === current.proxyProfile;
    const row = make('div', 'set', `<b>${esc(p.country ? `${p.name}, ${p.country}` : p.name)}</b><span class="help">${esc(p.type.toUpperCase())} ${esc(p.server)}, ${esc(p.timeZone)}, ${esc(p.lang)}${using ? `<span class="st done">${mark('done')}In use</span>` : ''}</span><span class="ctl"></span>`);
    row.lastChild.append(button('Edit', '', '', () => openProfile(p)), button('Delete', 'bare red', '', () => save({ proxyProfiles: (current.proxyProfiles || []).filter((x) => x.id !== p.id) })));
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
