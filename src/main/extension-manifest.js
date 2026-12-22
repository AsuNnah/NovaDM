'use strict';
// Reading a Chrome extension's manifest.
const fs = require('fs');
const path = require('path');

// Manifest V3 blockers (uBlock Origin Lite, AdGuard…) hand their rules to Chrome through
// declarativeNetRequest. Electron has no such API, so they load but block nothing.
const usesDnr = (m) => !!m && [...(m.permissions || []), ...(m.optional_permissions || [])].some((p) => typeof p === 'string' && /^declarativeNetRequest/.test(p));
const optionsPageOf = (m) => (m && (m.options_page || (m.options_ui && m.options_ui.page))) || '';

const asks = (m) => [...((m && m.permissions) || []), ...((m && m.host_permissions) || []), ...((m && m.content_scripts) || []).flatMap((c) => c.matches || [])].filter((p) => typeof p === 'string');
/** What an update may use that the installed version may not. */
function newPermissions(old, next) {
  const had = new Set(asks(old));
  const everySite = had.has('<all_urls>') || had.has('*://*/*');
  return [...new Set(asks(next))].filter((p) => !had.has(p) && !(everySite && /:\/\//.test(p)) && !(everySite && p === '<all_urls>'));
}

/**
 * The extension functions of a session, for the store library's updater: a new version that may do more than the old one
 * is loaded only after ask(old, manifest, more) says yes. Declined ones keep the old version and are left alone. The new
 * one waits in holdDir: the next start loads the newest version it finds among the extensions, asked or not.
 */
function askingUpdates(api, ask, holdDir, declined = new Set()) {
  let next = null;
  return {
    extensions: {
      getAllExtensions: () => api.getAllExtensions().filter((e) => !declined.has(e.id)),
      getExtension: (id) => api.getExtension(id),
      removeExtension: (id) => { next = api.getExtension(id); }, // the library removes the old one first; here only once the new one may come
      loadExtension: async (dir) => {
        const old = next;
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
        const more = newPermissions(old.manifest, manifest);
        if (more.length) {
          const held = path.join(holdDir, old.id);
          fs.rmSync(held, { recursive: true, force: true });
          fs.mkdirSync(holdDir, { recursive: true });
          fs.renameSync(dir, held);
          if (!(await ask(old, manifest, more))) {
            declined.add(old.id);
            fs.rmSync(held, { recursive: true, force: true });
            throw new Error('the update asks for more permissions and was declined');
          }
          fs.renameSync(held, dir);
        }
        api.removeExtension(old.id);
        return api.loadExtension(dir);
      },
    },
  };
}

module.exports = { newPermissions, askingUpdates, usesDnr, optionsPageOf };
