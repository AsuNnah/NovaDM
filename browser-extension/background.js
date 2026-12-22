'use strict';
// NovaDM extension, background service worker: right-click "Download with NovaDM", the browser's
// downloads sent to NovaDM (optional), and videos/streams seen on pages (listed in the popup).
importScripts('lib.js');
const { DEFAULTS, shouldIntercept, classifyResponse, cookieHeader, addBody, apiUrl } = globalThis.NovaLib;

const settings = () => chrome.storage.local.get(DEFAULTS);

async function cookiesFor(url) {
  try { return cookieHeader(await chrome.cookies.getAll({ url })); } catch { return ''; }
}

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Is it NovaDM that answers? While NovaDM is closed another program could hold its port: it must prove that it knows the
 * key (HMAC of a random number) before it gets the key, a link or a cookie. Resolves with NovaDM's version.
 */
async function meetNovaDM(s) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const ping = await (await fetch(`${apiUrl(s, 'ping')}?nonce=${nonce}`)).json();
  const bytes = (x) => new TextEncoder().encode(x);
  const key = await crypto.subtle.importKey('raw', bytes(s.key || ' '), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await crypto.subtle.sign('HMAC', key, bytes(`${new URL(apiUrl(s, '')).port}:${nonce}`)));
  if (!ping.proof) throw new Error('Update NovaDM to 1.10.5 or newer');
  if (ping.proof !== want) throw new Error('The key is not right');
  return ping.version;
}

/** Hand a link to NovaDM. Resolves with NovaDM's answer, or throws when it can't be reached. */
async function sendToNovaDM({ url, name, referer, pageUrl, size, start }) {
  const s = await settings();
  if (!s.key) throw new Error('Not connected: add NovaDM’s key in the extension options');
  await meetNovaDM(s);
  const res = await fetch(apiUrl(s, 'downloads'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.key}` },
    body: JSON.stringify(addBody({ url, name, referer, pageUrl, size, start, cookies: await cookiesFor(url) })),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `NovaDM answered ${res.status}`);
  return body;
}

function flash(text, color) {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2500);
}

// ---- right-click menu ----
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'link', title: 'Download link with NovaDM', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'media', title: 'Download with NovaDM', contexts: ['video', 'audio', 'image'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.menuItemId === 'link' ? info.linkUrl : info.srcUrl;
  if (!/^(https?:\/\/|magnet:\?)/i.test(url || '')) return flash('?', '#e2574c');
  sendToNovaDM({ url, referer: info.pageUrl || (tab && tab.url) || '', pageUrl: info.pageUrl || '' })
    .then(() => flash('✓', '#35c28a'))
    .catch(() => flash('!', '#e2574c'));
});

// ---- the browser's own downloads ----
const fallback = new Set(); // links handed back to the browser because NovaDM couldn't take them

chrome.downloads.onCreated.addListener(async (item) => {
  if (fallback.has(item.url)) { fallback.delete(item.url); return; }
  const s = await settings();
  if (!shouldIntercept(item, s, chrome.runtime.id)) return;
  try { await chrome.downloads.cancel(item.id); await chrome.downloads.erase({ id: item.id }); } catch { return; }
  try {
    await sendToNovaDM({ url: item.finalUrl || item.url, name: (item.filename || '').split(/[\\/]/).pop(), referer: item.referrer, pageUrl: item.referrer, size: item.fileSize || item.totalBytes });
    flash('✓', '#35c28a');
  } catch {
    // NovaDM isn't running or refused: let the browser download it after all.
    fallback.add(item.finalUrl || item.url);
    chrome.downloads.download({ url: item.finalUrl || item.url });
    flash('!', '#e2574c');
  }
});

// ---- videos and streams seen on pages ----
async function mediaOf(tabId) {
  const key = 'media:' + tabId;
  return (await chrome.storage.session.get(key))[key] || [];
}

// One change at a time per tab: videos found together would each write over the others' list.
const turns = new Map();
function inTurn(tabId, job) {
  const next = (turns.get(tabId) || Promise.resolve()).then(job).catch(() => {});
  turns.set(tabId, next);
  return next;
}

async function setMedia(tabId, list) {
  await chrome.storage.session.set({ ['media:' + tabId]: list });
  chrome.action.setBadgeBackgroundColor({ color: '#5b7cfa', tabId });
  chrome.action.setBadgeText({ text: list.length ? String(list.length) : '', tabId });
}

chrome.webRequest.onHeadersReceived.addListener((d) => {
  if (d.tabId < 0) return;
  const h = Object.fromEntries((d.responseHeaders || []).map((x) => [x.name.toLowerCase(), x.value]));
  const kind = classifyResponse(d.url, h['content-type'], h['content-length']);
  if (!kind) return;
  inTurn(d.tabId, async () => {
    const list = await mediaOf(d.tabId);
    if (list.some((m) => m.url === d.url) || list.length >= 50) return;
    list.push({ url: d.url, kind, size: Number(h['content-length']) || 0, pageUrl: d.initiator || '' });
    return setMedia(d.tabId, list);
  });
}, { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame', 'xmlhttprequest', 'media', 'other'] }, ['responseHeaders']);

chrome.tabs.onUpdated.addListener((tabId, change) => { if (change.url) inTurn(tabId, () => setMedia(tabId, [])); });
chrome.tabs.onRemoved.addListener((tabId) => inTurn(tabId, () => chrome.storage.session.remove('media:' + tabId)).then(() => turns.delete(tabId)));

// ---- popup / options ----
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === 'media') return reply({ list: await mediaOf(msg.tabId) });
    if (msg.type === 'send') {
      try { await sendToNovaDM(msg.item); reply({ ok: true }); } catch (e) { reply({ ok: false, error: e.message }); }
      return;
    }
    if (msg.type === 'check') {
      const s = { ...(await settings()), ...(msg.settings || {}) };
      try {
        reply({ ok: true, version: await meetNovaDM(s), error: '' });
      } catch (e) {
        reply({ ok: false, error: /key is not|^Update/.test(e.message) ? e.message : 'NovaDM is not running, or its connection for other apps is off (Settings → Other browsers and apps)' });
      }
    }
  })();
  return true;
});
