'use strict';
// Queues and schedules (novadm://downloads/queues): the queues at the left, the chosen one's form and week at the right.
// Nothing is saved before Save. Uses `api`, `items` and `queueInfo` of downloads.js.
/* exported showQueues */
/* global api, items, queueInfo, loadQueues, goTo */
const DAYS = [['Mon', 1], ['Tue', 2], ['Wed', 3], ['Thu', 4], ['Fri', 5], ['Sat', 6], ['Sun', 0]];
let draft = null; let qAt = '';

const inQueue = (id) => items.filter((d) => (d.queue || 'main') === id);
const minutesOf = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
/** "7", "7:5" and "07:05" are times; anything else isn't. */
function timeOf(text) { const m = /^\s*(\d{1,2})(?:[:.](\d{1,2}))?\s*$/.exec(text); return m && m[1] < 24 && (m[2] || 0) < 60 ? `${m[1].padStart(2, '0')}:${(m[2] || '0').padStart(2, '0')}` : ''; }
/** The running hours on one day, as [from, to] in minutes. A run past midnight goes on at the start of the next day. */
function runsOn(s, day) {
  const on = (d) => !s.days || !s.days.length || s.days.includes(d);
  const a = minutesOf(s.start || '00:00'); const b = s.stop ? minutesOf(s.stop) : 1440;
  const over = s.stop && b < a;
  return [over && on((day + 6) % 7) && b > 0 ? [0, b] : null, on(day) ? [a, over || b === a ? 1440 : b] : null].filter(Boolean);
}

function showQueues() {
  draft = JSON.parse(JSON.stringify(queueInfo.queues));
  if (!draft.some((q) => q.id === qAt)) qAt = (draft.find((q) => q.schedule && q.schedule.enabled) || draft[0]).id;
  drawQueues();
}

function drawQueues() {
  const host = document.getElementById('queues');
  const q = draft.find((x) => x.id === qAt);
  const general = queueInfo.maxActive || 3;
  host.replaceChildren();
  const head = make('div', 'head'); head.append(button('All downloads', '', 'back', () => goTo('')), make('h1', '', 'Queues and schedules'));
  host.append(head, make('p', 'lead', 'Files in a queue with a schedule start when its time comes and pause when it ends. Without an end time the queue runs until it’s done.'));
  const cols = make('div', 'qs'); host.append(cols);

  const list = make('div', 'ql');
  for (const x of draft) {
    const on = x.schedule && x.schedule.enabled;
    const n = inQueue(x.id).length;
    const b = make('button', `qi${x === q ? ' on' : ''}`, `<b class="cut">${esc(x.name)}</b>${n ? `<span class="n">${n}</span>` : '<i></i>'}<small>${x.fresh ? 'Not saved yet' : !on ? 'No schedule, runs any time' : x.next ? `Next run ${new Date(x.next).toLocaleDateString(EN, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')}, ${hm(x.next)}` : 'Runs by its schedule'}</small>`);
    b.setAttribute('aria-pressed', String(x === q));
    b.onclick = () => { qAt = x.id; drawQueues(); document.querySelector('.qi.on').focus(); };
    list.append(b);
  }
  list.append(button('New queue', '', 'plus', () => { const id = `q${Date.now().toString(36)}`; draft.push({ id, fresh: true, name: `Queue ${draft.length}`, maxActive: 0, schedule: { enabled: true, start: '01:00', stop: '06:00', days: [] } }); qAt = id; drawQueues(); document.getElementById('qName').select(); }));
  arrowKeys(list, '.qi');

  const s = q.schedule = q.schedule || { enabled: false, start: '01:00', stop: '06:00', days: [] };
  const edit = make('div', 'qe'); const form = make('div', 'form');
  const label = (text, id) => { const l = make('label', '', text); if (id) l.htmlFor = id; return l; };
  const name = make('input', 'inp'); name.id = 'qName'; name.value = q.name; name.style.width = '240px'; name.maxLength = 40; name.disabled = q.id === 'main';
  name.oninput = () => { q.name = name.value.trim() || q.name; list.querySelector('.qi.on b').textContent = q.name; };
  const once = pickList([[0, `Same as Settings (${general})`], ...Array.from({ length: 10 }, (_, i) => [i + 1, i + 1])], q.maxActive || 0, (v) => { q.maxActive = Number(v); drawQueues(); document.getElementById('qOnce').focus(); }, q.maxActive ? 70 : 190);
  once.id = 'qOnce';
  const onceBox = make('span'); onceBox.append(once, make('span', 'q', q.maxActive ? ` or Same as Settings (${general})` : ''));
  const when = make('span', 'ck'); const tick = tickBox('Start at', s.enabled, (v) => { s.enabled = v; drawQueues(); document.querySelector('.qe .ck input').focus(); });
  const time = (key, what) => {
    const i = make('input', 'inp n'); i.value = s[key] || ''; i.style.width = '66px'; i.maxLength = 5; i.setAttribute('aria-label', what); i.disabled = !s.enabled;
    i.onchange = () => { const t = timeOf(i.value); if (t || (key === 'stop' && !i.value.trim())) s[key] = t; i.value = s[key] || ''; drawWeek(); };
    return i;
  };
  when.append(tick, time('start', 'Start time'), make('span', '', 'until'), time('stop', 'End time'), make('span', 'q', 'leave the end empty to run until it’s done'));
  form.append(label('Name', 'qName'), name, label('Files at once', 'qOnce'), onceBox, label('Schedule'), when);

  const week = make('div', 'week'); week.hidden = !s.enabled;
  const drawWeek = () => {
    week.innerHTML = `<span></span><div class="hours" aria-hidden="true">${['00', '06', '12', '18', '24'].map((h) => `<i>${h}</i>`).join('')}</div>`;
    for (const [text, d] of DAYS) {
      const all = !s.days || !s.days.length;
      const box = tickBox(text, all || s.days.includes(d), (on) => {
        const days = DAYS.map(([, x]) => x).filter((x) => (x === d ? on : all || s.days.includes(x)));
        if (days.length) s.days = days.length === 7 ? [] : days.sort(); // none at all would mean every day: the last one stays
        drawWeek(); week.querySelectorAll('input')[DAYS.findIndex((x) => x[1] === d)].focus();
      });
      const runs = runsOn(s, d);
      week.append(box, make('div', 'lane', runs.length ? runs.map(([a, b]) => `<i style="--a:${a / 14.4}%;--w:${(b - a) / 14.4}%"></i>`).join('') : '<em>No run</em>'));
    }
  };
  drawWeek();

  const files = inQueue(q.id).filter((d) => d.state !== 'done');
  const card = make('div', 'card', files.map((d) => `<div class="hr">${mark(dlState(d))}<span class="cut">${esc(d.name)}</span><span class="n r-end">${d.size > 0 ? fmtSize(d.size) : ''}</span></div>`).join(''));
  const acts = make('div', 'acts'); const end = make('span', 'r-end');
  const save = button('Save', 'pri', '', async () => { const id = qAt; await api.call('downloads.saveQueues', { queues: draft.map(({ fresh: _fresh, next: _next, active: _active, ...x }) => x) }); await loadQueues(); qAt = id; showQueues(); const b = document.getElementById('qSave'); b.textContent = 'Saved'; b.focus(); setTimeout(() => { b.textContent = 'Save'; }, 1200); });
  save.id = 'qSave';
  end.append(button('Cancel', '', '', () => goTo('')), save);
  const now = (method) => () => api.call(`downloads.${method}`, { queue: q.id });
  const start = button('Start now', '', 'resume', now('startQueue')); const stop = button('Stop now', '', 'pause', now('stopQueue')); start.disabled = stop.disabled = !!q.fresh;
  acts.append(start, stop);
  if (q.id !== 'main') acts.append(button('Delete queue…', 'bare red', '', () => dialogBox(`Delete the queue “${esc(q.name)}”?`, files.length ? `Its ${files.length === 1 ? 'file moves' : `${files.length} files move`} to Main. Nothing is deleted from your computer.` : 'It has no files in it.', [['Cancel'], ['Delete queue', 'stop', () => { draft = draft.filter((x) => x !== q); qAt = 'main'; drawQueues(); document.getElementById('qSave').click(); }]])));
  acts.append(end);
  edit.append(form, week, make('h3', '', 'In this queue'), files.length ? card : make('p', 'q', 'Empty. “Move to queue” in a download’s menu puts files here.'), acts);
  cols.append(list, edit);
}
if (typeof module !== 'undefined') module.exports = { timeOf, runsOn };
