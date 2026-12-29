'use strict';
// Dragging in the tab strip (1.11.1): the tab, or a whole group by its chip, follows the pointer and the others slide
// aside. It stays an HTML5 drag, so the same drag can go to another window's strip or out of the window.
const TAB_TYPE = 'application/x-novadm-tab'; // the tab or group id travels in the drag data; main checks it
const GROUP_TYPE = 'application/x-novadm-group';

/**
 * Where a dragged thing lands. units: the others in strip order, { left, width, gid, ids, chip, pinned } with left as if
 * the dragged one were not there; ids are the tabs in it. drag: { left, width, group (a whole group), gid (its group now),
 * pinned }. -> { at: units before it, index: in the tab order without the dragged ones, groupId }
 */
function slideTarget(units, drag) {
  // Past a neighbour once its middle is passed.
  let at = 0;
  while (at < units.length && units[at].left + units[at].width / 2 < drag.left) at++;
  const pins = units.filter((u) => u.pinned).length;
  if (drag.pinned) at = Math.min(at, pins); else if (drag.pinned === false) at = Math.max(at, pins);
  const next = units.slice(at).find((u) => u.ids.length);
  const all = units.flatMap((u) => u.ids);
  const index = next ? all.indexOf(next.ids[0]) : all.length;
  const before = units[at - 1];
  let groupId = null;
  if (!drag.group && !drag.pinned && before && before.gid != null) {
    const inside = units[at] && units[at].gid === before.gid;
    // At a group's end: in it while the tab lies well over it, so a click that slips joins nothing; a tab that is in it
    // already must be pulled away as clearly.
    const lean = drag.left < before.left + before.width + (drag.gid === before.gid ? drag.width : -before.width) / 4;
    if (inside || lean) groupId = before.gid;
  }
  return { at, index, groupId };
}

/** The strip's dragging. o: { host, tabEls, chipEls, tabs(), call(method, args), paintGroup(el, gid) } -> { start, end, rendering, rendered } */
function tabSlide(o) {
  const { host } = o;
  const nothing = document.createElement('canvas'); nothing.width = nothing.height = 1; // no picture at the pointer: the tab itself moves
  let drag = null; // { kind: 'tab'|'group', id, remote, els, units, width, grab, x, target, dropped }
  let own = false; // a drag of this strip's own is running, even when its tab has closed meanwhile
  let from = null; // where things stood just before the strip was drawn again after a drop

  const left = (el) => el.getBoundingClientRect().left - host.getBoundingClientRect().left + host.scrollLeft;
  const shown = (el) => el.offsetWidth > 0;
  const span = (els) => { const last = els[els.length - 1]; return left(last) + last.getBoundingClientRect().width + (parseFloat(getComputedStyle(last).marginRight) || 0) - left(els[0]); };

  const orderNow = () => o.tabs().map((t) => `${t.id}${t.pinned ? 'p' : ''}${t.group ? t.group.id + !!t.group.collapsed : ''}`).join();

  function measure() {
    drag.order = orderNow();
    for (const el of host.children) { el.style.transition = 'none'; el.style.transform = ''; }
    const tabs = o.tabs();
    const mine = (t) => !drag.remote && (drag.kind === 'tab' ? t.id === drag.id : !!t.group && t.group.id === drag.id);
    const members = (gid) => tabs.filter((t) => t.group && t.group.id === gid && !mine(t));
    drag.els = drag.remote ? [] : [...(drag.kind === 'group' ? [o.chipEls.get(drag.id)] : []), ...tabs.filter(mine).map((t) => o.tabEls.get(t.id))].filter((el) => el && shown(el));
    if (!drag.remote && !drag.els.length) return false; // it was closed meanwhile
    drag.width = drag.remote ? 168 : span(drag.els);
    const units = [];
    const seen = new Set();
    for (const t of tabs) {
      const gid = t.group ? t.group.id : null;
      if (gid != null && !seen.has(gid) && !(drag.kind === 'group' && mine(t))) {
        seen.add(gid);
        const chip = o.chipEls.get(gid);
        const folded = !!t.group.collapsed;
        // A dragged group goes beside another group, never into it: that one counts as a single thing.
        const whole = drag.kind === 'group' || folded;
        const els = whole ? [chip, ...members(gid).map((x) => o.tabEls.get(x.id))].filter(shown) : [chip];
        units.push({ els, gid, ids: whole ? members(gid).map((x) => x.id) : [], chip: true, pinned: false });
      }
      if (mine(t) || (gid != null && (drag.kind === 'group' || t.group.collapsed))) continue;
      units.push({ els: [o.tabEls.get(t.id)], gid, ids: [t.id], pinned: !!t.pinned });
    }
    const start = drag.els.length ? left(drag.els[0]) : Infinity;
    for (const u of units) { const l = left(u.els[0]); u.width = span(u.els); u.rest = l; u.left = l > start ? l - drag.width : l; }
    drag.units = units; drag.start = start;
    drag.end = units.reduce((n, u) => Math.max(n, u.left + u.width), 0);
    void host.offsetWidth; // the cleared transforms count before the new ones start
    for (const el of host.children) el.style.transition = '';
    return true;
  }

  function move(x) {
    drag.x = x;
    if (!drag.units && !measure()) return clear();
    const at = x - host.getBoundingClientRect().left + host.scrollLeft - drag.grab;
    const pins = drag.units.filter((u) => u.pinned).reduce((n, u) => Math.max(n, u.left + u.width), 0);
    const min = drag.pinned ? 0 : pins; const max = drag.pinned ? pins : drag.end;
    const l = Math.max(min, Math.min(max, at));
    drag.target = slideTarget(drag.units, { left: at, width: drag.width, group: drag.kind === 'group', gid: drag.gid, pinned: drag.pinned });
    for (const el of drag.els) el.style.transform = `translateX(${l - drag.start}px)`;
    drag.units.forEach((u, i) => {
      const d = u.left + (i >= drag.target.at ? drag.width : 0) - u.rest;
      for (const el of u.els) el.style.transform = d ? `translateX(${d}px)` : '';
    });
    if (drag.kind === 'tab' && drag.els[0]) o.paintGroup(drag.els[0], drag.target.groupId);
    return undefined;
  }

  /** Everything glides from where it is seen to where it belongs. */
  function settle(places) {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const el of host.children) { el.style.transition = 'none'; el.style.transform = ''; el.classList.remove('dragging', 'away'); }
    host.style.paddingRight = '';
    for (const [el, was] of places) {
      if (!el.isConnected || still) continue;
      const d = was - el.getBoundingClientRect().left;
      if (Math.abs(d) >= 1) el.animate([{ transform: `translateX(${d}px)` }, { transform: 'none' }], { duration: 140, easing: 'ease-out' });
    }
    void host.offsetWidth;
    for (const el of host.children) el.style.transition = '';
    host.classList.remove('sliding');
  }
  const places = () => new Map([...host.children].filter(shown).map((el) => [el, el.getBoundingClientRect().left]));
  function clear() {
    if (!drag) return;
    const d = drag;
    const seen = places();
    drag = null;
    if (d.kind === 'tab' && d.els && d.els[0]) o.paintGroup(d.els[0], d.gid);
    settle(seen);
  }

  function begin(kind, id, x, remote) {
    const t = kind === 'tab' && !remote ? o.tabs().find((n) => n.id === id) : null;
    drag = { kind, id, remote, x, grab: 0, gid: t && t.group ? t.group.id : null, pinned: remote ? false : !!(t && t.pinned), target: null };
    host.classList.add('sliding');
    if (remote) { host.style.paddingRight = '168px'; drag.grab = 84; } // room for it
    if (!measure()) { clear(); return; }
    if (!remote) drag.grab = Math.max(0, Math.min(drag.width, x - host.getBoundingClientRect().left + host.scrollLeft - drag.start));
  }

  const typeOf = (e) => { const types = e.dataTransfer ? [...e.dataTransfer.types] : []; return types.includes(TAB_TYPE) ? TAB_TYPE : types.includes(GROUP_TYPE) ? GROUP_TYPE : ''; };
  document.addEventListener('dragover', (e) => {
    if (!drag) {
      if (own) return;
      const type = typeOf(e); // from another window's strip: only over this strip
      if (!type || !e.target.closest || !e.target.closest('#tabstrip')) return;
      begin(type === TAB_TYPE ? 'tab' : 'group', null, e.clientX, true);
    }
    if (!drag || drag.dropped) return;
    if (drag.remote && !e.target.closest('#tabstrip')) { clear(); return; }
    e.preventDefault();
    for (const el of drag.els) el.classList.remove('away');
    move(e.clientX);
  });
  document.addEventListener('dragleave', (e) => {
    if (!drag || e.relatedTarget) return;
    if (drag.remote) clear(); else if (!drag.dropped) for (const el of drag.els) el.classList.add('away');
  });
  document.addEventListener('drop', (e) => {
    const type = typeOf(e);
    if (!drag && !own && type && e.target.closest('#tabstrip')) begin(type === TAB_TYPE ? 'tab' : 'group', null, e.clientX, true);
    if (!drag || drag.dropped) return;
    e.preventDefault();
    move(e.clientX);
    if (!drag) return;
    const { target, kind, remote, gid } = drag;
    const id = remote ? e.dataTransfer.getData(type) : drag.id;
    const order = o.tabs().map((t) => t.id);
    const same = !remote && (kind === 'tab' ? order.indexOf(id) === target.index && gid === target.groupId
      : order.indexOf(o.tabs().find((t) => t.group && t.group.id === id).id) === target.index);
    if (same) { clear(); return; }
    drag.dropped = true; // stays as it looks until the strip is drawn in its new order
    const mine = drag;
    setTimeout(() => { if (drag === mine) clear(); }, 400); // the move was refused
    if (kind === 'group') o.call(remote ? 'tabs.moveGroupHere' : 'tabs.moveGroup', { id, index: target.index });
    else o.call(remote ? 'tabs.moveHere' : 'tabs.move', { id: remote ? Number(id) : id, index: target.index, groupId: target.groupId });
  });
  document.addEventListener('pointermove', () => { own = false; }, true); // no pointer events come during a drag; a closed tab sends no dragend
  host.addEventListener('scroll', () => { if (drag && !drag.dropped && drag.target) move(drag.x); });

  return {
    active: () => !!drag && !drag.remote,
    start(e, kind, id, el) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(kind === 'tab' ? TAB_TYPE : GROUP_TYPE, String(id));
      if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(nothing, 0, 0);
      own = true;
      begin(kind, id, e.clientX || el.getBoundingClientRect().left, false);
      if (drag) for (const x of drag.els) x.classList.add('dragging');
    },
    /** The drag is over. -> true when it was let go outside this window's toolbar, with nothing there to take it. */
    end(e) {
      const outside = !!e.dataTransfer && e.dataTransfer.dropEffect === 'none' && (e.clientX < 0 || e.clientY < 0 || e.clientX > innerWidth || e.clientY > innerHeight);
      own = false;
      if (drag && !drag.dropped) clear();
      return outside;
    },
    /** Around drawing the strip: a dropped tab glides to its place; a strip that changed mid-drag is measured again. */
    rendering() { from = drag && drag.dropped ? places() : null; },
    rendered() {
      if (from) { drag = null; settle(from); from = null; } else if (drag && !drag.dropped) {
        if (drag.order !== orderNow()) { drag.units = null; move(drag.x); if (drag) for (const x of drag.els) x.classList.add('dragging'); }
      }
    },
  };
}

if (typeof module !== 'undefined') module.exports = { slideTarget };
