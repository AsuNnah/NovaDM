'use strict';
// The accent colour of NovaDM's own screens (Settings → Appearance): a light-mode and a dark-mode shade of the
// Windows accent or of the colour the user picked, each readable (WCAG AA, 4.5:1) as text on every NovaDM surface.

const DEFAULT = { light: ['#005FB8', '#FFFFFF'], dark: ['#60CDFF', '#00131C'] }; // Windows 11's own blue
const WORST = { light: '#F3F3F3', dark: '#333333' }; // the surface with the least contrast in each mode (theme.css)

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
/** WCAG contrast of two hex colours. */
function contrast(a, b) {
  const lum = (h) => rgb(h).map((v) => v / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** { light: [accent, on], dark: [accent, on] } for the saved setting ('auto' or '#rrggbb') and the system's accent ('rrggbbaa' or ''). */
function accentFor(setting, system = '') {
  const own = /^#[0-9a-f]{6}$/i.test(setting || '') ? setting : '';
  const base = own || (/^[0-9a-f]{6}/i.test(system || '') ? '#' + system.slice(0, 6) : '');
  if (!base || /^#0078d[47]$/i.test(base)) return DEFAULT;
  const shade = (mode, to) => {
    for (let k = 0; ; k += 0.05) { const c = hex(rgb(base).map((v) => v + (to - v) * Math.min(1, k))); if (k >= 1 || contrast(c, WORST[mode]) >= 4.5) return c; }
  };
  return { light: [shade('light', 0), '#FFFFFF'], dark: [shade('dark', 255), '#00131C'] };
}

function accentCss(setting, system) {
  const { light, dark } = accentFor(setting, system);
  const vars = ([accent, on]) => `:root{--accent:${accent} !important;--on:${on} !important;}`;
  return `${vars(light)}@media (prefers-color-scheme: dark){${vars(dark)}}`;
}

module.exports = { accentFor, accentCss, contrast };
