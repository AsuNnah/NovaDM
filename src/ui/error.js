'use strict';
// The page shown when a site can't be opened: where it stopped (your PC, the address lookup or the site), what to
// do about it, and the exact code. browser.js opens it with u (address), c (code), d (name of the code), p (on a
// list of deceptive sites), h (the site insists on a secure connection) and x (name of the country profile).
const p = new URLSearchParams(location.search);
const url = p.get('u') || '';
const code = Number(p.get('c') || 0);
const $ = (id) => document.getElementById(id);
const bridge = window.novadmInternal;
let host = url;
try { host = new URL(url).host; } catch {}

// [where it stopped (0 PC, 1 lookup, 2 site), what the stop says, headline, text, main button, other button]
const DNS = ['Secure DNS settings', () => bridge.navigate('novadm://settings/privacy')];
const AGAIN = ['Try again', () => bridge.navigate(url), 'retry'];
const back = (label) => [label, () => bridge.call('phishing.back', { url })];
const cert = code <= -200 && code > -300;
const deceptive = p.get('p') === '1';
const profile = p.get('x') || '';
const LATER = 'Wait a moment and try again. If it keeps happening, try a different Secure DNS provider.';
const problem = profile ? [0, 'No proxy', `The proxy for “${profile}” isn’t answering`, 'While this country profile is on, NovaDM won’t connect without it, so sites never see your own address. Check that your proxy or VPN is running.', AGAIN, ['Browse from your connection', () => bridge.call('profile.off', { url })]]
  : deceptive ? [2, 'Deceptive', 'NovaDM stopped a deceptive site', 'It’s on a list of phishing and malware sites. Don’t enter passwords or card details. If a message or e-mail sent you here, it was probably a scam.', back('Go back'), ['Continue anyway', () => bridge.call('phishing.allow', { url }), '', 'bare red']]
  : cert ? [2, 'Not proven', 'Your connection isn’t private', 'The site couldn’t prove who it is. Someone on the network might be trying to read what you send, for example passwords, messages or card numbers.', back('Back to safety'), ['Advanced', advanced]]
  : code === -105 || code === -137 ? [1, 'Not found', 'This address can’t be found', 'Check the spelling, or try a different Secure DNS provider.', AGAIN, DNS]
  : code === -106 ? [0, 'Offline', 'You’re offline', 'Check your Wi-Fi or network cable.', AGAIN, ['Open settings', () => bridge.navigate('novadm://settings')]]
  : code === -7 || code === -118 ? [2, 'No answer', 'This site took too long to answer', `It may be busy, or blocked on this network. ${LATER}`, AGAIN, DNS]
  : code === -102 ? [2, 'Refused', 'This site refused the connection', `It may be down, or your network may be blocking it. ${LATER}`, AGAIN, DNS]
  : [-101, -100, -15].includes(code) ? [2, 'Dropped', 'This site dropped the connection', `It may be down, or your network may be blocking it. ${LATER}`, AGAIN, DNS]
  : [2, 'Not opened', 'This page can’t be opened', 'Something went wrong while loading it. Check the address and try again.', AGAIN, ['Open settings', () => bridge.navigate('novadm://settings')]];

const [stop, said, title, text, main, other] = problem;
const STOPS = [['pc', 'Your PC', 'Online'], ['search', 'Address lookup', 'Found'], ['globe', host || 'The site', 'Reached']];
$('route').append(...STOPS.map(([ic, name, ok], i) => {
  const s = i < stop ? 'done' : i === stop ? 'fail' : 'off'; const word = s === 'done' ? ok : s === 'fail' ? said : 'Not reached';
  const e = make('div', `stop ${s}`, `<span class="node">${icon(ic, 24)}${s === 'off' ? '' : `<em>${mark(s)}</em>`}</span><b></b><small></small>`);
  e.children[1].textContent = name; e.children[1].title = name; e.children[2].textContent = word;
  return e;
}));
$('route').setAttribute('aria-label', STOPS.map(([, name, ok], i) => `${name}: ${i < stop ? ok : i === stop ? said : 'not reached'}`).join('. '));
if (bridge && url) bridge.call('history.icon', { url }).then((src) => { if (!src) return; const img = make('img'); img.src = src; img.alt = ''; img.width = img.height = 24; $('route').lastChild.querySelector('svg').replaceWith(img); }).catch(() => {});
$('title').textContent = title;
$('hint').textContent = text;
$('code').textContent = deceptive ? 'Lists: Phishing URL Blocklist, uBlock Badware risks' : p.get('d') ? `${p.get('d')} (${code})` : `Error ${code}`;
for (const [id, [label, fn, ic, cls]] of [['retry', main], ['settings', other]]) { const b = $(id); b.innerHTML = ic ? icon(ic, 14) : ''; b.append(label); b.onclick = fn; if (cls) b.className = `btn ${cls}`; }
$('copy').onclick = async () => { await navigator.clipboard.writeText(`${$('code').textContent} ${url}`); $('copy').textContent = 'Copied'; };
$('retry').focus();

// Certificate errors: why, and "Proceed (unsafe)", which trusts that certificate for that site until NovaDM closes
// (browser.js allowCert). A site that insists on a secure connection (HSTS) has no way past the warning (SEC-107).
if (cert) {
  const why = {
    '-202': 'Its security certificate isn’t trusted by your computer.',
    '-200': 'Its security certificate belongs to another site. If this site opens in another browser, your network may be redirecting it: choose Cloudflare or Google as Secure DNS in Settings.',
    '-201': 'Its security certificate has expired or isn’t valid yet. Check that your computer’s date and time are right.',
  }[String(code)] || 'Its security certificate has a problem.';
  const strict = p.get('h') === '1';
  $('advText').textContent = `${why} The site may be set up wrongly, or someone may be intercepting your connection.${strict ? ' This site asks for a secure connection only, so you can’t proceed.' : ''}`;
  $('proceed').textContent = `Proceed to ${host} (unsafe)`;
  $('proceed').hidden = strict;
  $('proceed').onclick = async () => { const r = await bridge.call('cert.proceed', { url }).catch(() => null); $('proceedErr').hidden = !!(r && r.ok); };
}
function advanced() { const a = $('adv'); a.hidden = !a.hidden; $('settings').textContent = a.hidden ? 'Advanced' : 'Hide advanced'; $('settings').setAttribute('aria-expanded', String(!a.hidden)); }
