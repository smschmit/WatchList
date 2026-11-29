// Storage diagnostics (#/storage, from Account): what this device keeps and where, how much room the browser gives
// the site, what makes the list big, whether the saved copies line up, and a log of failed saves. Read-only except
// for clearing caches that can be fetched again, re-saving the list, and syncing.
import { el, toast, download, today, storageLog, clearStorageLog, STORAGE_LOG_KEY } from '../util.js';
import { state, writeLocal, storageMode, migration, STATE_KEY } from '../state.js';
import { render } from '../router.js';
import { APP_VERSION } from '../version.js';
import { kvGet, kvSet, cacheSummary, idbError } from '../idb.js';
import { clearTmdbCache } from '../tmdb.js';
import { clearAlsoStore } from '../alsoin.js';

// What each localStorage key is. Since v0.8.4 only small settings live there; the old big keys are listed in case
// a device still has them (the one-time copy failed, or this browser can't use IndexedDB).
const LS_KEYS = {
  [STATE_KEY]: 'Your list (old place, before v0.8.4)',
  'watchlist:base': 'Last synced marker (old, before v0.8.4)',
  'watchlist:base:at': 'Last synced time (old, before v0.8.4)',
  'watchlist:view': 'Copy of a shared list (old, before v0.8.4)',
  'watchlist:tmdb-cache': 'TMDB answers cache (old, before v0.8.4)',
  'watchlist:alsoin': '"Also in" credits (old, before v0.8.4)',
  'watchlist:recent': 'Recently viewed',
  'watchlist:review': 'Link review queue',
  [STORAGE_LOG_KEY]: 'This storage log',
  'watchlist-auth': 'Sign-in session',
};
const LOG_LABELS = { [STATE_KEY]: 'Your list', 'idb:state': 'Your list', 'idb:state+base': 'Your list and last synced copy',
  'idb:view': 'Copy of a shared list', 'idb:alsoin': '"Also in" credits', 'idb:migrate': 'Copy from localStorage', 'watchlist:tmdb-cache': 'TMDB answers cache' };

const chars = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '');
const size = (v) => (v == null ? 0 : JSON.stringify(v).length);
const when = (t) => (t ? new Date(t).toLocaleString() : 'never');

function lsTable() {
  const rows = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); rows.push({ key: k, chars: k.length + (localStorage.getItem(k) || '').length }); } } catch {}
  return rows.sort((a, b) => b.chars - a.chars);
}

// What makes the list big: top-level parts, each show field summed over all shows, the largest shows and actors.
function listBreakdown() {
  const top = Object.keys(state).map((k) => ({ part: k, chars: size(state[k]), count: Array.isArray(state[k]) ? state[k].length : isObj(state[k]) ? Object.keys(state[k]).length : '' }))
    .sort((a, b) => b.chars - a.chars);
  const fields = {};
  for (const sh of state.shows) {
    for (const [k, v] of Object.entries(sh)) {
      const f = fields[k] || (fields[k] = { field: k, chars: 0, filled: 0 });
      const n = size(v); f.chars += n + k.length + 4;
      if (!(v == null || v === '' || v === false || (Array.isArray(v) && !v.length))) f.filled++;
    }
  }
  const showRows = state.shows.map((sh) => {
    let big = ['', 0];
    for (const [k, v] of Object.entries(sh)) { const n = size(v); if (n > big[1]) big = [k, n]; }
    return { title: sh.title, id: sh.id, chars: size(sh), biggest: `${big[0]} (${chars(big[1])})` };
  }).sort((a, b) => b.chars - a.chars).slice(0, 12);
  const actorRows = state.actors.map((a) => ({ name: a.name, chars: size(a), credits: (a.credits || []).length }))
    .sort((a, b) => b.chars - a.chars).slice(0, 10);
  return { total: size(state), top, fields: Object.values(fields).sort((a, b) => b.chars - a.chars), showRows, actorRows };
}
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function table(head, rows) {
  return el('div', { class: 'storage-table-wrap' }, el('table', { class: 'small tally storage-table' },
    el('tr', {}, ...head.map((h) => el('th', {}, h))), ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c))))));
}
const okLine = (good, text) => el('li', { class: good ? '' : 'error' }, good ? '✓ ' : '⚠ ', text);

// Everything on the page, as one object (also what "Download report" saves).
export async function storageDiagnostics() {
  const idb = storageMode === 'idb';
  const [saved, base, view, also, meta, answers, estimate, persisted] = await Promise.all([
    idb ? kvGet('state') : null, idb ? kvGet('base') : null, idb ? kvGet('view') : null, idb ? kvGet('alsoin') : null, idb ? kvGet('meta') : null,
    idb ? cacheSummary() : null,
    navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().catch(() => null) : null,
    navigator.storage && navigator.storage.persisted ? navigator.storage.persisted().catch(() => null) : null,
  ]);
  let savedMatchesScreen = null;
  if (idb) savedMatchesScreen = saved !== undefined && JSON.stringify(saved) === JSON.stringify(state);
  else { try { savedMatchesScreen = localStorage.getItem(STATE_KEY) === JSON.stringify(state); } catch {} }
  const records = idb ? [
    { name: 'state', label: 'Your list', chars: size(saved) },
    { name: 'base', label: 'Last synced copy', chars: size(base && base.v), note: base ? `cloud copy from ${when(base.at)}` : 'none yet' },
    { name: 'view', label: 'Copy of a list shared with you', chars: size(view), clear: true },
    { name: 'alsoin', label: '"Also in" actor credits', chars: size(also), note: also ? `${Object.keys(also).length} actor${Object.keys(also).length === 1 ? '' : 's'}` : '', clear: true },
    { name: 'tmdb', label: 'TMDB answers', chars: (answers || []).reduce((a, r) => a + r.chars, 0), note: `${(answers || []).length} saved`, clear: true },
  ] : [];
  return {
    app: APP_VERSION, at: new Date().toISOString(), userAgent: navigator.userAgent,
    storageMode, idbError: idb ? '' : idbError, migration: migration || (meta && meta.migration) || null,
    estimate: estimate ? { usage: estimate.usage, quota: estimate.quota } : null, persisted,
    records, savedMatchesScreen, savedChars: size(saved),
    largestAnswers: (answers || []).sort((a, b) => b.chars - a.chars).slice(0, 10),
    localStorage: lsTable(),
    sync: window.cloud && window.cloud.diag ? window.cloud.diag() : null,
    list: listBreakdown(),
    log: storageLog,
  };
}

export function viewStorage() {
  const page = el('div', { class: 'account-page storage-page' }, el('section', { class: 'card' }, el('h2', {}, 'Storage on this device'), el('p', { class: 'muted small' }, 'Measuring…')));
  storageDiagnostics().then((d) => page.replaceChildren(...cards(d))).catch((e) => page.append(el('p', { class: 'error small' }, `Could not read storage: ${e.message || e}`)));
  return page;
}

function cards(d) {
  const idb = d.storageMode === 'idb';
  const quota = d.estimate && d.estimate.quota;
  const used = d.estimate && d.estimate.usage;

  // ---- Summary ----
  const m = d.migration;
  const summary = el('section', { class: 'card' }, el('h2', {}, 'Storage on this device'),
    el('p', { class: `small ${idb ? '' : 'error'}` }, idb
      ? 'Your list, the last synced copy and the caches are kept in this browser\'s database (IndexedDB), which has room for far more than the old 5 MB of local storage.'
      : `This browser couldn't open its database (IndexedDB${d.idbError ? `: ${d.idbError}` : ''}), so the list is kept in local storage the old way (about 5 MB) and the last synced copy only while the app is open. Syncing keeps the cloud copy current.`),
    m ? el('p', { class: `small ${m.ok ? 'muted' : 'error'}` }, m.ok
      ? `Moved from local storage on ${when(m.at)}: the list (${chars(m.chars || 0)} characters), the last synced copy (${m.base}), ${m.answers || 0} TMDB answers${m.view ? ', the shared-list copy' : ''}${m.alsoin ? ', "Also in" credits' : ''}.`
      : `The move from local storage failed on ${when(m.at)} (${m.why}), so the old copy is still in use. It's tried again on the next load.`) : null,
    used != null ? el('div', { class: 'storage-meter', title: `${pct(used, quota)} used` },
      el('div', { class: 'storage-meter-fill', style: `width:${Math.min(100, (used / Math.max(1, quota)) * 100)}%` })) : null,
    el('p', { class: 'small' }, used != null
      ? `The browser counts ${mb(used)} used for this site (offline files included) of ${mb(quota || 0)} it allows. `
      : 'This browser doesn\'t report how much room the site has. ',
      d.persisted == null ? '' : d.persisted ? 'Storage is marked persistent (the browser won\'t clear it to free space).' : 'Storage isn\'t marked persistent, so the browser may clear it when the device is low on space (your list is also in the cloud).'));

  // ---- Health checks ----
  const s = d.sync;
  const checks = el('ul', { class: 'small storage-checks' });
  if (s) {
    checks.append(
      okLine(s.listSaveOk, s.listSaveOk ? 'The last save of your list on this device worked.' : 'The last save of your list on this device failed.'),
      okLine(!s.storageFull, s.storageFull ? 'Sync reports this device couldn\'t save its copy.' : 'Sync reports no storage problem.'),
      okLine(d.savedMatchesScreen !== false, d.savedMatchesScreen ? 'The saved list matches what is on screen.' : 'The saved list differs from what is on screen (a save still running or failed). Use "Save list again".'),
      s.mode === 'owner' ? (idb
        ? okLine(s.baseSaved !== false, s.baseSaved === false ? 'The last synced copy couldn\'t be saved on this device; it is kept in memory for this visit.'
          : `Last synced copy ${s.baseInMemory ? `from ${when(s.baseAt)}` : 'not loaded yet (normal before the first sync)'}${s.baseMatchesScreen === false ? (s.unsyncedEdits ? ', older than the screen because of edits not synced yet' : ', different from the screen until the next sync') : s.baseMatchesScreen ? ', same as the screen' : ''}.`)
        : okLine(true, 'Last synced copy is kept in memory only (no IndexedDB).')) : null,
      el('li', {}, `Signed in: ${s.signedIn ? s.mode : 'no'} · last sync ${when(s.lastSync)}${s.syncing ? ' · syncing now' : ''}${s.held ? ' · paused for a bulk job' : ''}${s.statusError ? ` · ${s.status}` : ''}`));
  } else {
    checks.append(el('li', {}, 'Sync is not running on this page.'));
  }
  const health = el('section', { class: 'card' }, el('h2', {}, 'Checks'), checks,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn small edit-only', onclick: async () => { toast(await writeLocal() ? 'List saved on this device.' : 'Still couldn\'t save.'); render(); } }, 'Save list again'),
      el('button', { class: 'btn small', onclick: () => { if (window.cloud && window.cloud.syncNow) { window.cloud.syncNow(); toast('Syncing…'); setTimeout(render, 4000); } } }, 'Sync now'),
      persistButton()));

  // ---- What is stored ----
  const clears = {
    view: () => kvSet('view', undefined),
    alsoin: () => clearAlsoStore(),
    tmdb: () => clearTmdbCache(),
  };
  const total = d.records.reduce((a, r) => a + r.chars, 0);
  const recRows = d.records.map((r) => [el('span', {}, r.label, r.note ? el('span', { class: 'muted' }, ` · ${r.note}`) : ''), chars(r.chars), pct(r.chars, total),
    r.clear && r.chars ? el('button', { class: 'btn small', onclick: async () => { if (!confirm(`Clear ${r.label}? It's fetched again when needed.`)) return; await clears[r.name](); toast('Cleared.'); render(); } }, 'Clear') : '']);
  const lsRows = d.localStorage.map(({ key, chars: n }) => [el('span', {}, LS_KEYS[key] || (key.startsWith('watchlist') ? 'Setting' : 'Not this app\'s (or unknown)'), el('br'), el('code', { class: 'muted' }, key)), chars(n)]);
  const lsTotal = d.localStorage.reduce((a, r) => a + r.chars, 0);
  const keysCard = el('section', { class: 'card' }, el('h2', {}, 'What is stored'),
    idb ? el('p', { class: 'muted small' }, 'In the device database. Sizes in characters (as text; the database may store them more compactly).') : null,
    idb ? table(['What', 'Size', '%', ''], recRows) : null,
    idb ? el('div', { class: 'btn-row' }, el('button', { class: 'btn small', onclick: async () => {
      if (!confirm('Clear every cache (TMDB answers, "Also in" credits, shared-list copy)? Your list and settings stay.')) return;
      await Promise.all(Object.values(clears).map((f) => f()));
      toast('Caches cleared.'); render();
    } }, 'Clear all caches')) : null,
    d.largestAnswers.length ? el('details', {}, el('summary', {}, 'Largest TMDB answers'),
      table(['Answer', 'Size', 'Saved'], d.largestAnswers.map((r) => [el('code', {}, r.k), chars(r.chars), when(r.t)]))) : null,
    el('details', { open: !idb }, el('summary', {}, `Local storage: settings (${chars(lsTotal)} characters)`),
      table(['Key', 'Size'], lsRows)));

  // ---- List breakdown ----
  const L = d.list;
  const listCard = el('section', { class: 'card' }, el('h2', {}, 'What makes the list big'),
    el('p', { class: 'small' }, `${state.shows.length} shows, ${state.actors.length} favorite actors, ${chars(L.total)} characters. That's ${chars(Math.round(L.total / Math.max(1, state.shows.length)))} per show on average.`),
    el('details', { open: true }, el('summary', {}, 'Parts of the list'),
      table(['Part', 'Size', '%', 'Items'], L.top.map((r) => [r.part, chars(r.chars), pct(r.chars, L.total), String(r.count)]))),
    el('details', {}, el('summary', {}, 'Show fields, summed over all shows'),
      table(['Field', 'Size', '%', 'Shows with it'], L.fields.slice(0, 25).map((r) => [r.field, chars(r.chars), pct(r.chars, L.total), String(r.filled)]))),
    el('details', {}, el('summary', {}, 'Largest shows'),
      table(['Show', 'Size', 'Biggest field'], L.showRows.map((r) => [el('a', { href: `#/show/${encodeURIComponent(r.id)}` }, r.title), chars(r.chars), r.biggest]))),
    el('details', {}, el('summary', {}, 'Largest favorite actors'),
      table(['Actor', 'Size', 'Credits'], L.actorRows.map((r) => [r.name, chars(r.chars), String(r.credits)]))));

  // ---- Log ----
  const label = (k) => LOG_LABELS[k] || LS_KEYS[k] || k;
  const logCard = el('section', { class: 'card' }, el('h2', {}, 'Failed saves on this device'),
    d.log.length
      ? table(['When', 'What', 'Size', 'Result'], [...d.log].reverse().map((e) => [
        `${when(e.at)}${e.count > 1 ? ` (×${e.count}, last ${when(e.last)})` : ''}`,
        el('span', {}, label(e.key), el('br'), el('span', { class: 'muted' }, `${e.error || ''} on ${e.page || ''}`)),
        e.chars ? chars(e.chars) : '',
        el('span', {}, e.retry || '', e.freed && e.freed.length ? el('span', { class: 'muted' }, ` · freed ${e.freed.map(([k, n]) => `${label(k)} ${chars(n)}`).join(', ')}`) : '')]))
      : el('p', { class: 'small' }, 'None recorded.'),
    d.log.length ? el('div', { class: 'btn-row' }, el('button', { class: 'btn small', onclick: () => { clearStorageLog(); render(); } }, 'Clear log')) : null);

  // ---- Report ----
  const reportCard = el('section', { class: 'card' }, el('h2', {}, 'Report'),
    el('p', { class: 'small' }, 'Everything on this page as one file, to compare devices or send along with a bug report. It contains show titles and sizes, not your notes.'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn small', onclick: async () => { const r = await storageDiagnostics(); console.log('Storage diagnostics', r); download(`watch-list-storage-${today()}.json`, JSON.stringify(r, null, 1), 'application/json'); } }, 'Download report'),
      el('a', { class: 'btn small', href: '#/account' }, 'Back to Account')));

  return [summary, health, keysCard, listCard, logCard, reportCard];
}

function persistButton() {
  if (!navigator.storage || !navigator.storage.persist) return null;
  return el('button', { class: 'btn small', onclick: async () => {
    const ok = await navigator.storage.persist().catch(() => false);
    toast(ok ? 'The browser will keep this site\'s data.' : 'The browser said no (it often decides on its own, e.g. once the app is installed).');
    render();
  } }, 'Ask browser to keep data');
}
