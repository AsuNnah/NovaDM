'use strict';
// Known security problems (CVEs) in a NovaDM version that is already with users: its npm packages, Electron with its
// Chromium and Node.js, the add-ons it installs, and the pinned GitHub actions. Report only.
//   node tools/qc-cve.js --ref <tag or branch> [--issue]
// --issue (GitHub workflows on main only): keeps one issue, "Security watch: NovaDM x.y.z", and comments on new findings.
// Only names and versions of public packages are sent, to OSV.dev and the US NVD;
// Electron's, Node's and Chromium's own release lists are read as well.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { lookupFor, unmatched } = require('../src/main/addon-vulns');
const { cmp } = require('../src/main/addon-updates');
const { git, arg } = require('./qc');

const DAYS = { CRITICAL: 7, HIGH: 30, MODERATE: 90, MEDIUM: 90 }; // to fix it in; lower or unrated: with the next release
const RANK = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** api.github.com answers 403 to too many questions without a token (seen twice on 2026-12-23): the workflow's, when given. */
function headersFor(url, env = process.env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  return { 'content-type': 'application/json', ...(token && new URL(url).host === 'api.github.com' ? { authorization: `Bearer ${token}` } : {}) };
}

async function fetchJson(url, opts = {}) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...opts, headers: headersFor(url), signal: AbortSignal.timeout(60000) }).catch((e) => ({ ok: false, status: e.message }));
    if (r.ok) return r.json();
    if (i === 3) throw new Error(`${new URL(url).host} answered ${r.status}`);
    await sleep(8000 * (i + 1)); // NVD allows 5 questions in 30 seconds
  }
}

/** Packages of a package-lock.json: [{ name, version, inApp }], each version once. */
function packagesOf(lock) {
  const out = new Map();
  for (const [where, p] of Object.entries(lock.packages)) {
    if (!where || !p.version || p.link) continue;
    const name = p.name || where.slice(where.lastIndexOf('node_modules/') + 13);
    const key = `${name}@${p.version}`;
    out.set(key, { name, version: p.version, inApp: !p.dev || Boolean(out.get(key)?.inApp) || name === 'electron' });
  }
  return [...out.values()];
}

/** Pinned actions of workflow texts: [{ name, version }]. */
function actionsOf(texts) {
  const out = new Map();
  for (const m of texts.join('\n').matchAll(/uses:\s*([\w.-]+\/[\w.-]+)[^@\s]*@[0-9a-f]{40}\s*#\s*v?(\d[\w.]*)/g)) out.set(m[1] + m[2], { name: m[1], version: m[2] });
  return [...out.values()];
}

/** The advisory's first fixed version above the one in use, or ''. */
function fixedIn(vuln, name, version) {
  const fixes = (vuln.affected || []).filter((a) => a.package?.name === name).flatMap((a) => a.ranges || []).flatMap((r) => r.events || []).map((e) => e.fixed).filter(Boolean);
  return fixes.filter((v) => cmp(v, version) > 0).sort(cmp)[0] || '';
}

/** Ids left out on purpose in osv-scanner.toml, until their date. */
function ignored(toml, today = new Date()) {
  return new Set([...toml.matchAll(/^id = "([^"]+)"[^\n]*\nignoreUntil = (\S+)/gm)].filter((m) => new Date(m[2]) > today).map((m) => m[1]));
}

/** Is our Chromium the newest build of its line (156.0.8078.x), and does Google still update that line? */
function chromiumState(builds, ours, now) {
  const line = ours.replace(/\.\d+$/, '.');
  const same = builds.filter((b) => b.version.startsWith(line)).sort((a, b) => cmp(b.version, a.version));
  if (!same.length) return { behind: false, note: `Google's list of Chromium builds no longer has the ${line}x line: it gets no security fixes. Move to an Electron with a newer Chromium.` };
  const date = new Date(same[0].time).toISOString().slice(0, 10);
  const old = now - same[0].time > 30 * 864e5;
  return { newest: same[0].version, date, behind: cmp(same[0].version, ours) > 0, note: old ? `Google has not updated the Chromium ${line}x line since ${date}: it probably gets no more security fixes. Move to an Electron with a newer Chromium.` : '' };
}

/** Problems of a Node.js version in the Node project's own list ("vulnerable": "22.x || 24.x", "patched": "^24.22.1"). */
function nodeProblems(index, version) {
  const major = version.split('.')[0];
  const parts = (s) => String(s || '').split('||').map((x) => x.trim());
  return Object.values(index).filter((v) => parts(v.vulnerable).some((x) => x.replace(/^[\^~=v]+/, '').split('.')[0] === major))
    .filter((v) => { const fix = parts(v.patched).map((x) => x.replace(/^[\^~>=v]+/, '')).find((x) => x.split('.')[0] === major); return !fix || cmp(fix, version) > 0; })
    .flatMap((v) => (v.cve || []).map((id) => ({ id, severity: String(v.severity || '').toUpperCase().replace('UNKNOWN', ''), about: v.description || v.overview || '' })));
}

/** Is this version inside one of the advisory's ranges? For ecosystems OSV can't compare versions of itself. */
function affects(vuln, name, version) {
  const beyond = (a) => { // the end of an open range is told here: "< 3.0.0", "<= 3.28.2"
    const m = /^(<=?) ?([\d.]+)$/.exec(a.database_specific?.last_known_affected_version_range || '');
    return m ? cmp(version, m[2]) > (m[1] === '<' ? -1 : 0) : false;
  };
  return (vuln.affected || []).filter((a) => a.package?.name === name && !beyond(a)).some((a) => (a.versions || []).includes(version) || (a.ranges || []).some((r) => {
    let inside = false;
    for (const e of r.events || []) {
      if (e.introduced !== undefined && (e.introduced === '0' || cmp(version, e.introduced) >= 0)) inside = true;
      if (e.fixed && cmp(version, e.fixed) >= 0) inside = false;
      if (e.last_affected && cmp(version, e.last_affected) > 0) inside = false;
    }
    return inside;
  }));
}

async function osvPackages(list, ecosystem) {
  const byVersion = ecosystem === 'npm'; // OSV finds nothing for GitHub Actions when it is asked with a version

  const out = [];
  for (let i = 0; i < list.length; i += 500) {
    const part = list.slice(i, i + 500);
    const { results } = await fetchJson('https://api.osv.dev/v1/querybatch', { method: 'POST', body: JSON.stringify({ queries: part.map((p) => ({ ...(byVersion ? { version: p.version } : {}), package: { name: p.name, ecosystem } })) }) });
    for (const [k, r] of results.entries()) for (const v of r.vulns || []) out.push([part[k], v.id]);
  }
  const found = [];
  for (const [p, id] of out) {
    const v = await fetchJson(`https://api.osv.dev/v1/vulns/${id}`);
    if (v.withdrawn || (!byVersion && !affects(v, p.name, p.version))) continue;
    const fix = fixedIn(v, p.name, p.version);
    found.push({ id: (v.aliases || []).find((a) => /^CVE-/.test(a)) || id, ids: [id, ...(v.aliases || [])], severity: String(v.database_specific?.severity || '').toUpperCase(),
      what: `${p.name} ${p.version}`, where: ecosystem === 'npm' ? (p.inApp ? 'in the app' : 'build tool only') : 'GitHub workflows',
      fix: fix ? `update ${p.name} to ${fix}` : 'no fixed version yet', about: v.summary || '' });
  }
  return found;
}

/** Everything about one version: { version, findings, notes }. */
async function check(ref) {
  const show = (f) => git('show', `${ref}:${f}`);
  const version = JSON.parse(show('package.json')).version;
  const lock = JSON.parse(show('package-lock.json'));
  const workflows = git('ls-tree', '-r', '--name-only', ref, '.github/workflows').split('\n').filter(Boolean).map(show);
  const notes = []; const unsorted = [];
  const skip = ignored(fs.readFileSync(path.join(__dirname, '..', 'osv-scanner.toml'), 'utf8')); // today's exceptions, not the release's
  const findings = [...await osvPackages(packagesOf(lock), 'npm'), ...await osvPackages(actionsOf(workflows), 'GitHub Actions')];

  // Electron: what is inside it, and what a newer patch release of the same line would bring.
  const electron = lock.packages['node_modules/electron'].version;
  const releases = await fetchJson('https://releases.electronjs.org/releases.json');
  const mine = releases.find((r) => r.version === electron);
  const newer = releases.filter((r) => r.version.split('.')[0] === electron.split('.')[0] && !/-/.test(r.version) && cmp(r.version, electron) > 0).sort((a, b) => cmp(b.version, a.version))[0];
  const majors = [...new Set(releases.filter((r) => !/-/.test(r.version)).map((r) => Number(r.version.split('.')[0])))].sort((a, b) => b - a).slice(0, 3);
  if (!majors.includes(Number(electron.split('.')[0]))) findings.push({ id: 'No more security fixes', severity: 'HIGH', what: `Electron ${electron}`, where: 'in the app', fix: `move to Electron ${majors[0]}`, about: `Electron supports only ${majors.join(', ')}` });
  if (newer) notes.push(`Electron ${newer.version} is out for the same line (Chromium ${newer.chrome}, Node.js ${newer.node}); NovaDM ${version} has ${electron} (Chromium ${mine?.chrome}, Node.js ${mine?.node}).`);
  if (mine) {
    const builds = await fetchJson('https://chromiumdash.appspot.com/fetch_releases?platform=Windows&num=300');
    const bring = (part) => (newer && cmp(newer[part], mine[part]) > 0 ? `Electron ${newer.version} brings ${newer[part]}` : 'the next Electron patch release');
    const c = chromiumState(builds, mine.chrome, Date.now());
    if (c.behind) findings.push({ id: 'Security builds missed', severity: 'HIGH', what: `Chromium ${mine.chrome}`, where: 'in the app', fix: bring('chrome'), about: `Google's newest build of this line is ${c.newest} from ${c.date}` });
    if (c.note) findings.push({ id: 'No more security fixes', severity: 'HIGH', what: `Chromium ${mine.chrome}`, where: 'in the app', fix: 'an Electron with a newer Chromium', about: c.note });
    for (const x of nodeProblems(await fetchJson('https://raw.githubusercontent.com/nodejs/security-wg/main/vuln/core/index.json'), mine.node)) findings.push({ ...x, what: `Node.js ${mine.node}`, where: 'in the app', fix: bring('node') });
  } else notes.push(`Electron ${electron} is not in Electron's release list: Chromium and Node.js were not checked.`);

  // Add-ons: NovaDM installs the newest yt-dlp and FFmpeg, and one fixed aria2.
  const tag = async (repo) => (await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`)).tag_name;
  const aria2 = /version: '([\d.]+)'/.exec(show('src/main/torrent/aria2.js'))[1];
  const ffmpeg = (await fetchJson('https://api.github.com/repos/FFmpeg/FFmpeg/tags?per_page=100')).map((t) => t.name).filter((n) => /^n\d+(\.\d+)+$/.test(n)).sort((a, b) => cmp(b, a))[0];
  for (const [id, name, v] of [['ytdlp', 'yt-dlp', await tag('yt-dlp/yt-dlp')], ['ffmpeg', 'FFmpeg', ffmpeg], ['aria2', 'aria2', aria2]]) {
    const look = lookupFor(id, id === 'ffmpeg' && /^n\d+\.\d+$/.test(v) ? `${v}.0` : v);
    if (!look) { notes.push(`${name} ${v}: no exact version to look up.`); continue; }
    for (const x of await look(fetchJson)) findings.push({ ...x, what: `${name} ${v}`, where: 'add-on', fix: id === 'aria2' ? 'a newer aria2 in src/main/torrent/aria2.js' : 'users get the fix with the add-on\'s next release', about: '' });
    await sleep(7000);
    if (id !== 'ytdlp') { // OSV answers for yt-dlp; NVD for these
      const open = (await unmatched(fetchJson, name)).filter((cve) => !skip.has(cve));
      if (open.length) unsorted.push(`${name}: ${open.length} problem(s) of the last 4 months are not matched to versions yet, so look at them by hand: ${open.slice(0, 12).map((x) => `[${x}](https://nvd.nist.gov/vuln/detail/${x})`).join(', ')}${open.length > 12 ? ', …' : ''}.`);
      await sleep(7000);
    }
  }
  const seen = new Set();
  return { version, notes, unsorted, findings: findings.filter((f) => ![f.id, ...(f.ids || [])].some((id) => skip.has(id))).filter((f) => !seen.has(f.id + f.what) && seen.add(f.id + f.what))
    .sort((a, b) => (RANK[b.severity] || 0) - (RANK[a.severity] || 0) || a.what.localeCompare(b.what)) };
}

const plus = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
const cell = (s) => String(s).replace(/<!--/g, '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 160);
const MARK = '<!-- qc-key: security-watch -->';
const ROWS = 120;

/** Reports not matched to versions yet are no reason for an issue: there are always some for FFmpeg (newest build, which NovaDM
 *  uses only to copy tracks and to make MP3s), and what can be done about them is known only when they are matched. */
const nothingToDo = (r) => !r.findings.length && !r.notes.length;

/** The issue: its text, and the findings that weren't in the old one. First-seen dates are kept in the text. */
function issueText({ version, findings, notes: toDo, unsorted = [] }, oldBody, today) {
  const notes = [...toDo, ...unsorted];
  let first = {};
  try { first = JSON.parse(/<!-- first-seen (.*?) -->/s.exec(oldBody)[1]); } catch {} // a new issue has none
  const key = (f) => `${f.id} ${f.what.replace(/ [^ ]+$/, '')}`; // the same problem in the next version keeps its date
  const fresh = findings.filter((f) => !first[key(f)]);
  const dates = Object.fromEntries(findings.map((f) => [key(f), first[key(f)] || today]));
  const due = (f) => (DAYS[f.severity] ? plus(dates[key(f)], DAYS[f.severity]) : 'next release');
  const body = [MARK, `Known security problems in **NovaDM ${version}**, the version users have. Checked every day; last change ${today}.`, '',
    ...notes.map((n) => `- ${n}`), ...(notes.length ? [''] : []),
    '| Problem | Severity | In | Where | Fix | Due |', '|---|---|---|---|---|---|',
    ...findings.slice(0, ROWS).map((f) => `| ${/^(CVE|GHSA)-/.test(f.id) ? `[${f.id}](https://osv.dev/list?q=${f.id})` : f.id} ${cell(f.about)} | ${f.severity.toLowerCase() || 'not rated'} | \`${cell(f.what)}\` | ${f.where} | ${cell(f.fix).replace(/@/g, '@\u200b')} | ${due(f)} |`),
    ...(findings.length > ROWS ? ['', `… and ${findings.length - ROWS} more.`] : []), '',
    '**For a coding agent:** start with what is in the app. Check first whether NovaDM uses the affected part; an Electron patch release or a package update goes through a normal version (tests, changelog, own pull request). A problem that can\'t be reached goes into `osv-scanner.toml` with its reason and an end date.',
    '', `<!-- first-seen ${JSON.stringify(dates)} -->`].join('\n');
  return { body, fresh };
}

async function main() {
  const ref = arg('--ref') || 'HEAD';
  const r = await check(ref);
  const today = new Date().toISOString().slice(0, 10);
  const { body } = issueText(r, '', today);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body.replace(/<!--[\s\S]*?-->/g, '')); else console.log(body);
  for (const f of r.findings.filter((x) => x.where === 'in the app' && ['CRITICAL', 'HIGH'].includes(x.severity))) console.log(`::warning title=QC security::${f.id} (${f.severity.toLowerCase()}) in ${f.what}: ${f.fix}`);
  console.log(`${r.findings.length} known problem(s) in NovaDM ${r.version}`);
  if (!process.argv.includes('--issue')) return;

  const gh = (args, input) => execFileSync('gh', [...args, '--repo', process.env.GITHUB_REPOSITORY], { encoding: 'utf8', input });
  gh(['label', 'create', 'qc:security', '--color', 'b60205', '--description', 'Known security problems in the released version', '--force']);
  const open = JSON.parse(gh(['issue', 'list', '--label', 'qc:security', '--state', 'open', '--limit', '100', '--json', 'number,body'])).find((i) => i.body.startsWith(MARK));
  if (nothingToDo(r)) { if (open) gh(['issue', 'close', String(open.number), '--comment', `No known problem in NovaDM ${r.version} any more.`]); return; }
  const next = issueText(r, open?.body || '', today);
  const title = `Security watch: NovaDM ${r.version}`;
  if (!open) { gh(['issue', 'create', '--title', title, '--label', 'qc:security', '--body-file', '-'], next.body); return; }
  const plain = (s) => s.replace(/last change \S+/, '').trim();
  if (plain(next.body) !== plain(open.body)) gh(['issue', 'edit', String(open.number), '--title', title, '--body-file', '-'], next.body);
  // A comment, so GitHub notifies the owner.
  if (next.fresh.length) gh(['issue', 'comment', String(open.number), '--body-file', '-'], `New since the last check:\n${next.fresh.slice(0, 30).map((f) => `- ${f.id} (${f.severity.toLowerCase() || 'not rated'}) in ${f.what}, ${f.where}: ${f.fix}`).join('\n')}`);
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e); process.exit(1); }); // a check that couldn't run must not look clean

module.exports = { headersFor, packagesOf, actionsOf, affects, fixedIn, ignored, issueText, nothingToDo, chromiumState, nodeProblems };
