// Status options page: add, rename, color and reorder the statuses, and import or export them as text.
// One compact line per status: drag handle, color dot (opens a palette), name, count, spoilers flag, remove.
import { el, toast, download } from '../util.js';
import { state, save, canEdit } from '../state.js';
import { STATUS_COLORS, statusList } from '../categories.js';
import { go, listHash } from '../router.js';

const colorClass = (c) => (c === 'none' ? 'swatch-none' : `st-${c}`);

export function viewStatuses() {
  const list = statusList();
  const used = new Map();
  for (const sh of state.shows) if (sh.status) used.set(sh.status, (used.get(sh.status) || 0) + 1);
  const commit = (next, msg) => {
    if (!canEdit()) return false;
    state.statusSettings = { ...(state.statusSettings || {}), list: next };
    save();
    if (msg) toast(msg);
    return true;
  };
  const move = (from, to, focus = true) => {
    if (to < 0 || to >= list.length || to === from) return;
    const next = [...list]; next.splice(to, 0, next.splice(from, 1)[0]);
    commit(next);
    if (focus) requestAnimationFrame(() => document.querySelector(`.status-row[data-i="${to}"] .drag-handle`)?.focus());
  };
  const rename = (i, input) => {
    const old = list[i].name, name = input.value.trim();
    if (name === old) return;
    if (!name) { input.value = old; return toast('A status needs a name.'); }
    if (list.some((x, j) => j !== i && x.name.toLowerCase() === name.toLowerCase())) { input.value = old; return toast(`There is already a “${name}” status.`); }
    if (!canEdit()) { input.value = old; return; }
    const n = used.get(old) || 0;
    for (const sh of state.shows) if (sh.status === old) sh.status = name;
    commit(list.map((x, j) => (j === i ? { ...x, name } : x)), n ? `Renamed; ${n} show${n === 1 ? '' : 's'} updated` : 'Renamed');
  };
  const remove = (i) => {
    const n = used.get(list[i].name) || 0;
    if (n) return toast(`${n} show${n === 1 ? ' has' : 's have'} this status. Change ${n === 1 ? 'it' : 'them'} first.`,
      { label: 'Show them', run: () => go(listHash([{ cat: 'status', value: list[i].name }])) });
    const gone = list[i];
    if (commit(list.filter((_, j) => j !== i))) toast(`Removed “${gone.name}”`, { label: 'Undo', run: () => { const back = statusList().filter((x) => x.name !== gone.name); back.splice(i, 0, gone); commit(back); } });
  };

  const ol = el('ol', { class: 'status-rows card' });
  const rows = list.map((st, i) => {
    const name = el('input', { class: 'status-name', value: st.name, 'aria-label': 'Status name', onchange: () => rename(i, name) });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    const n = used.get(st.name) || 0;
    // The handle drags (mouse or finger); with the keyboard, focus it and use the up and down arrows.
    const handle = el('button', { type: 'button', class: 'drag-handle', title: 'Drag to reorder (or arrow keys)', 'aria-label': `Move ${st.name}: use arrow keys` }, '⠿');
    handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); }
      if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); }
    });
    const dot = el('button', { type: 'button', class: `color-dot ${colorClass(st.color)}`, title: `Color: ${STATUS_COLORS[st.color]}`, 'aria-label': `Color for ${st.name}: ${STATUS_COLORS[st.color]}`,
      'aria-haspopup': 'true', onclick: (e) => { e.stopPropagation(); openPalette(dot, st.color, (c) => { if (c !== st.color) commit(list.map((x, j) => (j === i ? { ...x, color: c } : x))); }); } });
    const spoil = el('button', { type: 'button', class: `chip small spoiler-flag ${st.spoilers ? 'active' : ''}`, 'aria-pressed': String(!!st.spoilers),
      title: 'When on, choosing this status turns on a TV show’s Show spoilers switch (episode titles and stills)',
      onclick: () => commit(list.map((x, j) => (j === i ? { ...x, spoilers: !st.spoilers } : x))) }, st.spoilers ? '✓ Spoilers' : 'Spoilers');
    const row = el('li', { class: 'status-row', 'data-i': i },
      handle, dot,
      el('span', { class: `pill status-preview ${st.color === 'none' ? '' : `st-${st.color}`}` }, name),
      n ? el('a', { class: 'muted small status-count', href: listHash([{ cat: 'status', value: st.name }]), title: `${n} show${n === 1 ? '' : 's'}` }, String(n))
        : el('span', { class: 'muted small status-count', title: 'Not used' }, '0'),
      spoil,
      el('button', { class: 'btn small ghost danger', type: 'button', 'aria-label': `Remove ${st.name}`, title: 'Remove', onclick: () => remove(i) }, '✕'));
    dragWith(handle, row, ol, (to) => move(i, to, false));
    return row;
  });
  ol.append(...rows);

  const newName = el('input', { placeholder: 'New status', 'aria-label': 'New status name' });
  const add = (e) => {
    e.preventDefault();
    const name = newName.value.trim();
    if (!name) return;
    if (list.some((x) => x.name.toLowerCase() === name.toLowerCase())) return toast(`There is already a “${name}” status.`);
    const taken = new Set(list.map((x) => x.color));
    const color = Object.keys(STATUS_COLORS).find((c) => c !== 'none' && !taken.has(c)) || 'none';
    if (commit([...list, { name, color }], `Added “${name}”`))
      requestAnimationFrame(() => document.querySelector('.status-add input')?.focus());
  };
  return el('div', { class: 'statuses-page' },
    el('h1', {}, 'Status options'),
    el('p', { class: 'muted small' }, 'This order is used in the status menus and on the browse page. Drag ⠿ to reorder, tap the dot to change the color. Renaming a status updates every show that has it. “Spoilers” statuses switch on a TV show’s episode titles and stills when you pick them.'),
    ol,
    el('form', { class: 'card status-add row', onsubmit: add }, newName, el('button', { class: 'btn primary', type: 'submit' }, 'Add')),
    textSection(list, used, commit),
    el('p', {}, el('a', { href: '#/account' }, '← Account')));
}

// Drag a row by its handle with mouse or touch. Rows move live; on release onDrop(newIndex) runs if it moved.
// The dragged row itself never leaves the DOM (its neighbours move around it), since moving it would drop the
// pointer capture and end the drag after one step. Move and release are watched on the window for the same reason.
function dragWith(handle, row, ol, onDrop) {
  let start = null, lastY = 0, raf = 0;
  const reorder = () => {
    for (;;) {
      const prev = row.previousElementSibling, next = row.nextElementSibling;
      if (prev && lastY < prev.getBoundingClientRect().top + prev.offsetHeight / 2) ol.insertBefore(prev, row.nextElementSibling);
      else if (next && lastY > next.getBoundingClientRect().top + next.offsetHeight / 2) ol.insertBefore(next, row);
      else break;
    }
  };
  // Near the top or bottom of the screen, keep scrolling (even with the finger held still) to reach rows out of view.
  const tick = () => {
    const step = lastY < 60 ? -12 : lastY > innerHeight - 60 ? 12 : 0;
    if (step) { scrollBy(0, step); reorder(); }
    raf = requestAnimationFrame(tick);
  };
  const move = (e) => { if (!start) return; lastY = e.clientY; reorder(); };
  const end = () => {
    if (!start) return;
    const from = start.from, to = [...ol.children].indexOf(row);
    start = null;
    cancelAnimationFrame(raf);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    row.classList.remove('dragging');
    if (to !== from) onDrop(to);
  };
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch { /* capture is a nicety; window listeners do the work */ }
    start = { from: [...ol.children].indexOf(row) };
    lastY = e.clientY;
    row.classList.add('dragging');
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    raf = requestAnimationFrame(tick);
  });
}

// A small grid of colors under the dot. Picking one, tapping outside or Escape closes it.
function openPalette(anchor, current, onPick) {
  document.querySelector('.palette')?.remove();
  const close = () => { pal.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true); window.removeEventListener('resize', close); };
  const pal = el('div', { class: 'palette card', role: 'group', 'aria-label': 'Colors' },
    Object.entries(STATUS_COLORS).map(([c, label]) => el('button', { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(c === current),
      class: `swatch ${colorClass(c)} ${c === current ? 'current' : ''}`, onclick: () => { close(); onPick(c); } })));
  document.body.append(pal);
  const r = anchor.getBoundingClientRect();
  const top = r.bottom + scrollY + 6;
  const left = Math.max(8, Math.min(r.left + scrollX, scrollX + document.documentElement.clientWidth - pal.offsetWidth - 8));
  Object.assign(pal.style, { top: `${top}px`, left: `${left}px` });
  pal.querySelector('.current')?.focus();
  const outside = (e) => { if (!pal.contains(e.target)) close(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); anchor.focus(); } };
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', close);
  });
}

// ---------- Text import and export ----------
// One status per line: name | color | spoilers. Lines starting with # are notes. JSON ([{ name, color, spoilers }]) works too,
// so a list written by Claude or kept in a notes app can be pasted in.
const COLOR_ALIASES = { grey: 'gray', black: 'ink', solid: 'ink', violet: 'purple', fuchsia: 'magenta', aqua: 'cyan', turquoise: 'teal',
  emerald: 'mint', gold: 'yellow', amber: 'orange', rose: 'pink', burgundy: 'maroon', 'no color': 'none', '': 'none', '-': 'none' };
function colorKey(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (STATUS_COLORS[v]) return v;
  if (v in COLOR_ALIASES) return COLOR_ALIASES[v];
  const byLabel = Object.entries(STATUS_COLORS).find(([, label]) => label.toLowerCase() === v);
  return byLabel ? byLabel[0] : null;
}
export function statusesToText(list) {
  return ['# Watch List status options, in menu order.',
    '# One per line: name | color | spoilers (add "spoilers" if picking it should turn on a TV show\'s spoilers).',
    `# Colors: ${Object.keys(STATUS_COLORS).join(', ')}`,
    '',
    ...list.map((x) => [x.name, x.color, x.spoilers ? 'spoilers' : ''].filter(Boolean).join(' | '))].join('\n') + '\n';
}
export function parseStatusText(text) {
  const warnings = [];
  let items;
  const t = String(text || '').trim();
  if (/^[[{]/.test(t)) {
    let data;
    try { data = JSON.parse(t); } catch { return { list: [], warnings: ['That looks like JSON but isn’t valid.'] }; }
    const arr = Array.isArray(data) ? data : Array.isArray(data.statuses) ? data.statuses : Array.isArray(data.list) ? data.list : [];
    items = arr.map((x) => (typeof x === 'string' ? { name: x } : x)).map((x) => ({ name: x && x.name, color: x && x.color, spoilers: !!(x && x.spoilers) }));
  } else {
    items = t.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => {
      const parts = line.replace(/^[-*•]\s+|^\d+[.)]\s+/, '').split(/\s*[|\t]\s*/);
      return { name: parts[0], color: parts[1], spoilers: parts.slice(1).some((p) => /spoil/i.test(p)) };
    });
  }
  const list = [];
  for (const x of items) {
    const name = String(x.name || '').trim();
    if (!name) continue;
    if (list.some((y) => y.name.toLowerCase() === name.toLowerCase())) { warnings.push(`“${name}” is listed twice; kept the first.`); continue; }
    let color = colorKey(x.color);
    if (!color) { warnings.push(`“${x.color}” isn’t a color here; “${name}” gets no color.`); color = 'none'; }
    list.push({ name, color, spoilers: !!x.spoilers });
  }
  if (!list.length) warnings.push('No statuses found.');
  return { list, warnings };
}
function textSection(list, used, commit) {
  const area = el('textarea', { rows: 8, placeholder: 'Watching | green\nFinished | gray | spoilers', 'aria-label': 'Status options as text', spellcheck: 'false' });
  const preview = el('div', { class: 'import-preview' });
  const file = el('input', { type: 'file', accept: '.txt,.json,text/plain,application/json', hidden: true, onchange: (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    f.text().then((t) => { area.value = t; check(); });
  } });
  const check = () => {
    const { list: next, warnings } = parseStatusText(area.value);
    const names = new Set(next.map((x) => x.name));
    const left = list.filter((x) => !names.has(x.name) && used.get(x.name));
    const dropped = list.filter((x) => !names.has(x.name) && !used.get(x.name));
    preview.replaceChildren(...[
      next.length ? el('div', { class: 'chips' }, next.map((x) => el('span', { class: `pill status-pill ${x.color === 'none' ? '' : `st-${x.color}`}` }, x.name, x.spoilers ? ' ·✓' : ''))) : null,
      left.length ? el('p', { class: 'small' }, `Still used, so kept at the end: ${left.map((x) => `${x.name} (${used.get(x.name)})`).join(', ')}. To rename one, rename it in the list above instead.`) : null,
      dropped.length ? el('p', { class: 'small' }, `Not in the text and unused, so removed: ${dropped.map((x) => x.name).join(', ')}.`) : null,
      ...warnings.map((w) => el('p', { class: 'small maybe' }, w)),
      next.length ? el('div', { class: 'btn-row' },
        el('button', { class: 'btn primary', type: 'button', onclick: () => {
          if (!confirm(`Replace your status options with these ${next.length}?`)) return;
          const before = list;
          if (commit([...next, ...left], `Imported ${next.length} statuses`)) toast(`Imported ${next.length} statuses`, { label: 'Undo', run: () => commit(before) });
        } }, 'Use these'),
        el('button', { class: 'btn', type: 'button', onclick: () => { preview.replaceChildren(); } }, 'Cancel')) : null].filter(Boolean));
  };
  return el('details', { class: 'card status-text' },
    el('summary', {}, el('b', {}, 'Import or export as text')),
    el('p', { class: 'small muted' }, 'One status per line: name | color | spoilers. You can ask Claude to write a list in this format, or download yours, edit it and bring it back. Nothing changes until you press Use these.'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', onclick: () => download('watch-list-statuses.txt', statusesToText(list), 'text/plain') }, 'Download as text'),
      el('button', { class: 'btn', type: 'button', onclick: () => { area.value = statusesToText(list); } }, 'Show current as text'),
      el('button', { class: 'btn edit-only', type: 'button', onclick: () => file.click() }, 'Open a file…'), file),
    el('div', { class: 'edit-only' }, area, el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', onclick: check }, 'Preview')), preview));
}
