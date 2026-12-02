// Settings as text (#/settings, from Account and Where to watch): the region, My services and collections as plain
// text, to download, edit (or have Claude write) and bring back. Status options have their own text (statuses.js).
// Nothing changes until "Use these", and that has Undo.
import { el, toast, download, norm, newId, today, uniq } from '../util.js';
import { state, readOnly, save, canEdit } from '../state.js';
import { CATS, catByKey, RANGE, valuesOf, BLANK } from '../categories.js';
import { filtersFrom, render } from '../router.js';
import { REGIONS, watchRegion, myServices, serviceName } from '../watch.js';
import { getProviderList } from '../tmdb.js';
import { collections } from '../collections.js';

// ---------- To text ----------
const titleOf = (s) => `${s.title}${s.year ? ` (${s.year})` : ''}`;
const byId = (id) => state.shows.find((s) => s.id === id);
function filterText(query) {
  const p = new URLSearchParams(query || '');
  const bits = filtersFrom(p).map((f) => (RANGE[f.cat] ? `Year ${RANGE[f.cat].toLowerCase()} = ${f.value}` : `${catByKey[f.cat].label} ${f.not ? '!=' : '='} ${f.value}`));
  if (p.get('q')) bits.push(`Search = ${p.get('q')}`);
  return bits.join('; ');
}
export function settingsToText() {
  const lines = [
    '# Watch List settings: region, services and collections.',
    '# Lines starting with # are notes. Leave a line out to keep that setting as it is.',
    '# Status options have their own text (Account → Status options).',
    '',
    `# Region: one of ${REGIONS.map(([c]) => c).join(', ')}.`,
    `Region: ${watchRegion()}`,
    '# Services you subscribe to, separated by commas ("none" for no services).',
    `Services: ${myServices().join(', ') || 'none'}`,
    '',
    '# Collections. Each starts with "Collection:"; the lines under it belong to it, and any can be left out.',
    '# Filter: Column = value, separated by semicolons; != leaves a value out. Columns are the Browse names',
    '#   (My status, Genre, Tags, Tone, Decade, …), plus "Year from", "Year to" and "Search".',
    '# Add and Leave out: titles on your list, as Title (year), separated by semicolons.',
  ];
  for (const c of collections()) {
    const pinned = (c.pinned || []).map(byId).filter(Boolean).map(titleOf);
    const excluded = (c.excluded || []).map(byId).filter(Boolean).map(titleOf);
    lines.push('', `Collection: ${c.name}`);
    if (c.description) lines.push(`Description: ${c.description.replace(/\s*\n\s*/g, ' ')}`);
    lines.push(`Filter: ${filterText(c.query)}`);
    if (pinned.length) lines.push(`Add: ${pinned.join('; ')}`);
    if (excluded.length) lines.push(`Leave out: ${excluded.join('; ')}`);
  }
  return `${lines.join('\n')}\n`;
}

// ---------- From text ----------
const KEYS = { region: 'region', services: 'services', service: 'services', 'my services': 'services', collection: 'collection',
  description: 'description', filter: 'filter', add: 'add', titles: 'add', 'leave out': 'leave', 'left out': 'leave', exclude: 'leave' };
const COL_ALIASES = { 'year from': 'yfrom', from: 'yfrom', 'year to': 'yto', to: 'yto', search: 'q', status: 'status', 'my status': 'status' };
function catFor(name) {
  const n = norm(name);
  if (COL_ALIASES[n]) return COL_ALIASES[n];
  const c = CATS.find((x) => norm(x.label) === n || x.key.toLowerCase() === n) || CATS.find((x) => norm(x.label).startsWith(n));
  return c ? c.key : null;
}
// The value as the list spells it (so "comedy" finds Comedy), or as typed if no show has it yet.
function canonValue(cat, v, warnings, line) {
  const order = catByKey[cat].order; // built-in values (Tone: Light, Mixed, Dark…; My status: your status options)
  const pool = new Set(Array.isArray(order) ? order : []);
  for (const s of state.shows) for (const x of valuesOf(catByKey[cat], s)) if (x !== BLANK) pool.add(x);
  const hit = [...pool].find((x) => norm(x) === norm(v));
  if (!hit) warnings.push(`${line}: no show has ${catByKey[cat].label} = “${v}” yet; kept as typed.`);
  return hit || v;
}
function parseFilter(text, warnings, name) {
  const p = new URLSearchParams();
  for (const part of String(text || '').split(';').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(.+?)\s*(!=|=|:)\s*(.+)$/.exec(part);
    if (!m) { warnings.push(`${name}: “${part}” isn’t Column = value; skipped.`); continue; }
    const key = catFor(m[1]);
    if (!key) { warnings.push(`${name}: no column called “${m[1]}”; skipped.`); continue; }
    const v = m[3].trim();
    if (key === 'q') p.set('q', v);
    else if (RANGE[key]) { if (/^\d{4}$/.test(v)) p.set(key, v); else warnings.push(`${name}: “${part}” needs a four-digit year; skipped.`); }
    else p.append(m[2] === '!=' ? `x-${key}` : key, canonValue(key, v, warnings, name));
  }
  return p.toString();
}
function findShows(text, warnings, name) {
  const ids = [];
  for (const raw of String(text || '').split(';').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(.*?)\s*\((\d{4})\)$/.exec(raw);
    const title = norm(m ? m[1] : raw), year = m ? Number(m[2]) : null;
    const hits = state.shows.filter((s) => norm(s.title) === title && (!year || s.year === year));
    if (!hits.length) { warnings.push(`${name}: “${raw}” isn’t on your list; skipped.`); continue; }
    if (hits.length > 1) warnings.push(`${name}: “${raw}” matches ${hits.length} shows; used ${titleOf(hits[0])}. Add the year to pick another.`);
    ids.push(hits[0].id);
  }
  return uniq(ids);
}
// Returns { region, services, collections: [{ name, description?, query?, pinned?, excluded? }], warnings }.
// A setting the text doesn't mention is left undefined (kept as it is).
export function parseSettingsText(text) {
  const out = { collections: [], warnings: [] };
  let cur = null;
  String(text || '').split(/\r?\n/).forEach((rawLine, i) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^([A-Za-z ]+?)\s*:\s*(.*)$/.exec(line);
    const key = m && KEYS[m[1].trim().toLowerCase()];
    if (!key) { out.warnings.push(`Line ${i + 1}: “${line.slice(0, 40)}” isn’t a setting this page knows; skipped.`); return; }
    const v = m[2].trim();
    if (key === 'region') {
      const code = v.toUpperCase();
      const known = REGIONS.find(([c, n]) => c === code || n.toLowerCase() === v.toLowerCase());
      if (known) out.region = known[0]; else out.warnings.push(`Region “${v}” isn’t one this app offers; region kept as it is.`);
    } else if (key === 'services') {
      out.services = /^none$/i.test(v) ? [] : uniq(v.split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean));
    } else if (key === 'collection') {
      if (!v) { out.warnings.push(`Line ${i + 1}: a collection needs a name; skipped.`); cur = null; return; }
      cur = { name: v };
      out.collections.push(cur);
    } else if (!cur) {
      out.warnings.push(`Line ${i + 1}: “${m[1]}” belongs under a “Collection:” line; skipped.`);
    } else if (key === 'description') cur.description = v;
    else if (key === 'filter') cur.query = parseFilter(v, out.warnings, cur.name);
    else if (key === 'add') cur.pinned = findShows(v, out.warnings, cur.name);
    else if (key === 'leave') cur.excluded = findShows(v, out.warnings, cur.name);
  });
  const names = out.collections.map((c) => c.name.toLowerCase());
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  if (dup.length) out.warnings.push(`Listed twice: ${uniq(dup).join(', ')}; the last one wins.`);
  return out;
}

// Services spelled as the app shows them for the region ("disney plus" → Disney+, as the services picker folds it).
// Needs a TMDB lookup; if it fails, they're kept as typed.
async function canonServices(region, names) {
  try {
    const known = new Map();
    for (const p of await getProviderList(region)) {
      const { name, via } = serviceName(p.name);
      if (via) continue;
      known.set(p.name.toLowerCase(), name);
      known.set(name.toLowerCase(), name);
    }
    const unknown = [];
    const fixed = names.map((n) => {
      const hit = known.get(n.toLowerCase()) || known.get(serviceName(n).name.toLowerCase());
      if (!hit) unknown.push(n);
      return hit || n;
    });
    return { names: uniq(fixed), unknown };
  } catch { return { names, unknown: [] }; }
}

function applySettings(next) {
  if (!canEdit()) return;
  const KEYS_SAVED = ['watchRegion', 'myServices', 'collections'];
  const before = Object.fromEntries(KEYS_SAVED.filter((k) => k in state).map((k) => [k, JSON.parse(JSON.stringify(state[k]))]));
  if (next.region) state.watchRegion = next.region;
  if (next.services) state.myServices = next.services;
  if (next.collections.length) {
    const list = Array.isArray(state.collections) ? state.collections : (state.collections = []);
    for (const n of next.collections) {
      let c = list.find((x) => x.name.toLowerCase() === n.name.toLowerCase());
      if (!c) { c = { id: newId('c'), name: n.name, description: '', query: '', pinned: [], excluded: [], createdAt: today() }; list.push(c); }
      for (const k of ['description', 'query', 'pinned', 'excluded']) if (n[k] !== undefined) c[k] = n[k];
    }
  }
  save();
  toast('Settings imported', { label: 'Undo', run: () => {
    for (const k of KEYS_SAVED) { if (k in before) state[k] = before[k]; else delete state[k]; }
    save();
  } });
}

// ---------- Page ----------
export function viewSettingsText() {
  const wrap = el('div', { class: 'account-page' }, el('h1', {}, 'Settings as text'));
  const area = el('textarea', { rows: 14, 'aria-label': 'Settings as text', spellcheck: 'false', placeholder: 'Region: US\nServices: Netflix, Hulu\n\nCollection: My type of sitcoms\nFilter: Genre = Comedy; Tone = Light' });
  const preview = el('div', { class: 'import-preview' });
  const file = el('input', { type: 'file', accept: '.txt,text/plain', hidden: true, onchange: (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) f.text().then((t) => { area.value = t; check(); });
  } });
  const check = async () => {
    const next = parseSettingsText(area.value);
    preview.replaceChildren(el('p', { class: 'muted small' }, 'Checking…'));
    if (next.services && next.services.length) {
      const { names, unknown } = await canonServices(next.region || watchRegion(), next.services);
      next.services = names;
      if (unknown.length) next.warnings.push(`Not services TMDB lists for this region (kept as typed): ${unknown.join(', ')}.`);
    }
    if (next.region && next.region !== watchRegion() && !next.services) next.warnings.push('The region changes but there’s no Services line, so your services stay as they are. Check them on Where to watch afterwards.');
    const existing = new Map(collections().map((c) => [c.name.toLowerCase(), c]));
    const items = [
      next.region && next.region !== watchRegion() ? `Region: ${watchRegion()} → ${next.region}` : null,
      next.services ? `Services: ${next.services.join(', ') || 'none'}` : null,
      ...next.collections.map((n) => {
        const c = existing.get(n.name.toLowerCase());
        const what = [n.description !== undefined && 'description', n.query !== undefined && (n.query ? `filter (${filterText(n.query)})` : 'no filter'),
          n.pinned && `${n.pinned.length} added`, n.excluded && `${n.excluded.length} left out`].filter(Boolean).join(', ');
        return `${c ? 'Update' : 'New'} collection “${n.name}”${what ? `: ${what}` : ''}`;
      }),
    ].filter(Boolean);
    const untouched = collections().filter((c) => !next.collections.some((n) => n.name.toLowerCase() === c.name.toLowerCase()));
    preview.replaceChildren(...[
      items.length ? el('ul', { class: 'small' }, items.map((x) => el('li', {}, x))) : el('p', { class: 'small' }, 'Nothing to change.'),
      untouched.length && next.collections.length ? el('p', { class: 'small muted' }, `Not in the text, left as they are: ${untouched.map((c) => c.name).join(', ')}.`) : null,
      ...next.warnings.map((w) => el('p', { class: 'small maybe' }, w)),
      items.length ? el('div', { class: 'btn-row' },
        el('button', { class: 'btn primary', type: 'button', onclick: () => { applySettings(next); preview.replaceChildren(); render(); } }, 'Use these'),
        el('button', { class: 'btn', type: 'button', onclick: () => preview.replaceChildren() }, 'Cancel')) : null].filter(Boolean));
  };
  wrap.append(el('section', { class: 'card' },
    el('p', { class: 'small' }, 'Your region, the services you pay for and your collections as plain text. Download it, edit it (or ask Claude to write one in this format) and bring it back here. Nothing changes until you press Use these, and Undo puts things back.'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', onclick: () => download(`watch-list-settings-${today()}.txt`, settingsToText(), 'text/plain') }, 'Download as text'),
      el('button', { class: 'btn', type: 'button', onclick: () => { area.value = settingsToText(); } }, 'Show current as text'),
      readOnly ? null : el('button', { class: 'btn', type: 'button', onclick: () => file.click() }, 'Open a file…'), file),
    readOnly ? null : el('div', {}, area, el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', onclick: check }, 'Preview')), preview),
    el('p', { class: 'muted small' }, 'Status options have their own text: ', el('a', { href: '#/statuses' }, 'Status options'), ' → Import or export as text.')));
  return wrap;
}
