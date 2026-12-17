'use strict';
// 1.9.7: sign-ins that live in session cookies (no expiry date) survive closing NovaDM, as in Chrome with
// "Continue where you left off": Chromium never writes them to disk, so NovaDM keeps them itself, encrypted
// (Windows DPAPI through safeStorage), and puts them back once at the next start.
const fs = require('fs');

/** Rebuilds the cookies.set() details for a cookie from cookies.get(). */
function toSetDetails(c) {
  const host = c.domain.replace(/^\./, '');
  const d = { url: `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`, name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly };
  if (!c.hostOnly) d.domain = c.domain; // a host-only cookie gets no domain, or it would reach sub-domains
  d.sameSite = c.sameSite || 'unspecified'; // left out, Electron would make it Lax
  return d;
}

/** At close: the session cookies, encrypted into `file`. Nothing is written when encryption isn't available. */
async function save(ses, file, crypt) {
  // A partitioned (CHIPS) cookie is left out: it would come back for its site everywhere, not only inside one site.
  const list = (await ses.cookies.get({})).filter((c) => c.session && !c.partitionKey).map(toSetDetails);
  fs.rmSync(file, { force: true });
  if (!list.length || !(await crypt.available())) return 0;
  fs.writeFileSync(file, await crypt.encrypt(JSON.stringify(list)));
  return list.length;
}

/** At start: puts them back and deletes the file (once, like a restored session). */
async function restore(ses, file, crypt) {
  if (!fs.existsSync(file)) return 0;
  const data = fs.readFileSync(file);
  fs.rmSync(file, { force: true });
  let list;
  try { list = JSON.parse(await crypt.decrypt(data)); } catch { return 0; } // another user or machine: nothing to restore
  let n = 0;
  for (const d of Array.isArray(list) ? list : []) {
    if (await ses.cookies.set(d).then(() => true, () => false)) n++;
  }
  return n;
}

module.exports = { save, restore, toSetDetails };
