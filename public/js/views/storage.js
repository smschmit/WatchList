// Storage diagnostics (#/storage, from Account): what this device keeps, how close it is to the browser's cap,
// what makes the list big, whether the sync copies line up, and a log of failed saves. Read-only except for
// clearing caches that can be fetched again, re-saving the list, and syncing.
import { el, toast, download, today, storageUsed, storageLog, clearStorageLog, STORAGE_LOG_KEY, TMDB_CACHE_KEY } from '../util.js';
import { state, writeLocal, STATE_KEY } from '../state.js';
import { render } from '../router.js';
import { APP_VERSION } from '../version.js';

const PROBE_KEY = 'watchlist:__probe';
const PROBE_RESULT_KEY = 'watchlist:storage-probe';

// What each key is, and whether it can be cleared safely (true = it's fetched or rebuilt again when needed).
const KEYS = {
  'watchlist:state': ['Your list', false],
  'watchlist:base': ['Last synced copy (marker)', false],
  'watchlist:base:at': ['Last synced time', false],
  'watchlist:view': ['Copy of a list shared with you', true],
  [TMDB_CACHE_KEY]: ['TMDB answers cache', true],
  'watchlist:alsoin': ['"Also in" actor credits cache', true],
  'watchlist:recent': ['Recently viewed', false],
  'watchlist:review': ['Link review queue', false],
  [STORAGE_LOG_KEY]: ['This storage log', false],
  [PROBE_RESULT_KEY]: ['Last capacity measurement', false],
  'watchlist-auth': ['Sign-in session', false],
};

const chars = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '');
const size = (v) => (v == null ? 0 : JSON.stringify(v).length);
const when = (t) => (t ? new Date(t).toLocaleString() : 'never');
const getItem = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

// Every localStorage key with its size in characters (key + value).
function keyTable() {
  const rows = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); rows.push({ key: k, chars: k.length + (localStorage.getItem(k) || '').length }); } } catch {}
  return rows.sort((a, b) => b.chars - a.chars);
}
// Chrome stores a value that is all Latin-1 at 1 byte per character and anything else at 2, so the list (which has
// accented and non-Latin titles) usually costs 2 bytes a character. The probe uses the same kind of text.
const wide = (s) => /[^\u0000-ÿ]/.test(s || '');

// How many more characters fit, found by test-saving filler text and removing it straight away. Synchronous, so
// nothing else can save in between; the probe key is always removed.
function probeFree(wideText) {
  const ch = wideText ? 'Ā' : 'x';
  const fits = (n) => {
    try { localStorage.setItem(PROBE_KEY, ch.repeat(n)); return true; } catch { return false; } finally { try { localStorage.removeItem(PROBE_KEY); } catch {} }
  };
  if (!fits(0)) return 0;
  let lo = 0, hi = 1 << 16;
  while (hi <= 16e6 && fits(hi)) { lo = hi; hi *= 2; }
  if (hi > 16e6) return lo; // more than 16M characters free: plenty, stop there
  while (hi - lo > 2048) { const m = Math.floor((lo + hi) / 2); if (fits(m)) lo = m; else hi = m; }
  return lo;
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

function lastProbe() { try { return JSON.parse(getItem(PROBE_RESULT_KEY) || 'null'); } catch { return null; } }

function table(head, rows) {
  return el('div', { class: 'storage-table-wrap' }, el('table', { class: 'small tally storage-table' },
    el('tr', {}, ...head.map((h) => el('th', {}, h))), ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c))))));
}
const okLine = (good, text) => el('li', { class: good ? '' : 'error' }, good ? '✓ ' : '⚠ ', text);

// Everything on the page, as one object (also what "Download report" saves).
export function storageDiagnostics() {
  const keys = keyTable();
  const used = keys.reduce((a, r) => a + r.chars, 0);
  const saved = getItem(STATE_KEY);
  return {
    app: APP_VERSION, at: new Date().toISOString(), userAgent: navigator.userAgent,
    localStorage: { usedChars: used, usedBytesIfUtf16: storageUsed(), keys, listIsWide: wide(saved) },
    probe: lastProbe(),
    sync: window.cloud && window.cloud.diag ? window.cloud.diag() : null,
    list: listBreakdown(),
    log: storageLog,
  };
}

export function viewStorage() {
  const page = el('div', { class: 'account-page storage-page' });
  const d = storageDiagnostics();
  const ls = d.localStorage;
  const probe = d.probe;
  const cap = probe ? probe.usedChars + probe.freeChars : null;

  // ---- Summary ----
  const summary = el('section', { class: 'card' }, el('h2', {}, 'Storage on this device'),
    el('p', { class: 'small' }, `The app keeps ${chars(ls.usedChars)} characters in this browser's local storage (about ${mb(ls.usedBytesIfUtf16)} if stored at 2 bytes each). Browsers allow roughly 5 MB per site. Your list is ${chars(d.list.total)} characters${ls.listIsWide ? ', with non-Latin characters, so it costs 2 bytes each' : ''}.`),
    capacityBlock(probe, cap, d.list.total));

  // ---- Health checks ----
  const s = d.sync;
  const checks = el('ul', { class: 'small storage-checks' });
  if (s) {
    checks.append(
      okLine(s.listSaveOk, s.listSaveOk ? 'The last save of your list on this device worked.' : 'The last save of your list on this device failed (storage full).'),
      okLine(!s.storageFull, s.storageFull ? 'Sync reports storage full.' : 'Sync reports no storage problem.'),
      okLine(s.savedMatchesScreen, s.savedMatchesScreen ? 'The saved list matches what is on screen.' : 'The saved list differs from what is on screen (an edit not saved, or saved in an older layout). Use "Save list again".'),
      okLine(s.base !== 'full copy', s.base === 'marker' ? `Last synced copy is a small marker (${s.baseChars} characters).` : s.base === 'none' ? 'No last synced copy on this device yet (normal before the first sync).' : `Last synced copy is a FULL copy (${chars(s.baseChars)} characters). The next sync replaces it with a marker.`),
      s.mode === 'owner' ? okLine(s.baseMatchesSaved || s.unsyncedEdits, s.baseMatchesSaved ? 'Last synced copy matches the saved list.' : s.unsyncedEdits ? 'Last synced copy differs from the saved list because of edits not synced yet (normal for a moment after an edit).' : 'Last synced copy doesn\'t match the saved list. After a reload, the next merge would keep this device\'s version of every changed show. "Sync now" fixes it.') : null,
      el('li', {}, `Signed in: ${s.signedIn ? s.mode : 'no'} · last sync ${when(s.lastSync)} · cloud copy from ${when(s.baseAt)}${s.syncing ? ' · syncing now' : ''}${s.held ? ' · paused for a bulk job' : ''}${s.statusError ? ` · ${s.status}` : ''}`));
  } else {
    checks.append(el('li', {}, 'Sync is not running on this page.'));
  }
  const health = el('section', { class: 'card' }, el('h2', {}, 'Checks'), checks,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn small edit-only', onclick: () => { toast(writeLocal() ? 'List saved on this device.' : 'Still doesn\'t fit.'); render(); } }, 'Save list again'),
      el('button', { class: 'btn small', onclick: () => { if (window.cloud && window.cloud.syncNow) { window.cloud.syncNow(); toast('Syncing…'); setTimeout(render, 4000); } } }, 'Sync now'),
      persistButton()));

  // ---- Keys ----
  const keyRows = ls.keys.map(({ key, chars: n }) => {
    const [label, clearable] = KEYS[key] || [key.startsWith('watchlist:') ? 'Setting' : 'Not this app\'s (or unknown)', false];
    return [el('span', {}, label, el('br'), el('code', { class: 'muted' }, key)), chars(n), pct(n, cap || ls.usedChars),
      clearable ? el('button', { class: 'btn small', onclick: () => { if (!confirm(`Clear ${label}? It's fetched again when needed.`)) return; try { localStorage.removeItem(key); } catch {} toast('Cleared.'); render(); } }, 'Clear') : ''];
  });
  const keysCard = el('section', { class: 'card' }, el('h2', {}, 'What is stored'),
    el('p', { class: 'muted small' }, `Sizes in characters. % is of ${cap ? 'the measured cap' : 'what the app uses (measure the cap above for a truer figure)'}.`),
    table(['Key', 'Size', '%', ''], keyRows),
    el('div', { class: 'btn-row' }, el('button', { class: 'btn small', onclick: () => {
      if (!confirm('Clear every cache (TMDB answers, "Also in" credits, shared-list copy)? Your list and settings stay.')) return;
      ['watchlist:view', TMDB_CACHE_KEY, 'watchlist:alsoin'].forEach((k) => { try { localStorage.removeItem(k); } catch {} });
      toast('Caches cleared.'); render();
    } }, 'Clear all caches')));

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
  const logCard = el('section', { class: 'card' }, el('h2', {}, 'Failed saves on this device'),
    d.log.length
      ? table(['When', 'What', 'Size', 'Result'], [...d.log].reverse().map((e) => [
        `${when(e.at)}${e.count > 1 ? ` (×${e.count}, last ${when(e.last)})` : ''}`,
        el('span', {}, (KEYS[e.key] || [e.key])[0], el('br'), el('span', { class: 'muted' }, `${e.error || ''} on ${e.page || ''}`)),
        chars(e.chars || 0),
        el('span', {}, e.retry || '', e.freed && e.freed.length ? el('span', { class: 'muted' }, ` · freed ${e.freed.map(([k, n]) => `${(KEYS[k] || [k])[0]} ${chars(n)}`).join(', ')}`) : '', e.used ? el('span', { class: 'muted' }, ` · ${mb(e.used)} used`) : '')]))
      : el('p', { class: 'small' }, 'None recorded. Failed saves from v0.8.3 on show up here, with what was being saved and how full storage was.'),
    d.log.length ? el('div', { class: 'btn-row' }, el('button', { class: 'btn small', onclick: () => { clearStorageLog(); render(); } }, 'Clear log')) : null);

  // ---- Report ----
  const reportCard = el('section', { class: 'card' }, el('h2', {}, 'Report'),
    el('p', { class: 'small' }, 'Everything on this page as one file, to compare devices or send along with a bug report. It contains show titles and sizes, not your notes.'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn small', onclick: () => { const r = storageDiagnostics(); console.log('Storage diagnostics', r); download(`watch-list-storage-${today()}.json`, JSON.stringify(r, null, 1), 'application/json'); } }, 'Download report'),
      el('a', { class: 'btn small', href: '#/account' }, 'Back to Account')));

  page.append(summary, health, keysCard, listCard, logCard, reportCard);
  browserEstimate(summary);
  return page;
}

// Measured cap, free space and headroom, with the button that measures it.
function capacityBlock(probe, cap, listChars) {
  const box = el('div');
  const btn = el('button', { class: 'btn small', onclick: () => {
    btn.disabled = true; btn.textContent = 'Measuring…';
    setTimeout(() => {
      const used = keyTable().reduce((a, r) => a + r.chars, 0);
      const isWide = wide(getItem(STATE_KEY));
      const free = probeFree(isWide);
      const result = { at: new Date().toISOString(), usedChars: used, freeChars: free, wide: isWide, app: APP_VERSION };
      try { localStorage.setItem(PROBE_RESULT_KEY, JSON.stringify(result)); } catch {}
      render();
    }, 30);
  } }, probe ? 'Measure again' : 'Measure free space');
  if (probe) {
    const room = probe.freeChars;
    const copies = listChars ? room / listChars : 0;
    const level = room < listChars * 0.25 ? 'error' : '';
    box.append(
      el('div', { class: 'storage-meter', title: `${pct(probe.usedChars, cap)} used` },
        el('div', { class: `storage-meter-fill ${level}`, style: `width:${Math.min(100, (probe.usedChars / Math.max(1, cap)) * 100)}%` })),
      el('p', { class: `small ${level}` }, `Measured ${when(probe.at)}: about ${chars(cap)} characters fit in all${probe.wide ? ' (counting 2-byte characters, as the list is stored)' : ''}. ${chars(probe.usedChars)} used (${pct(probe.usedChars, cap)}), ${chars(room)} free. `,
        listChars ? `That's room for the list to grow by ${Math.round(copies * 100)}%${copies < 1 ? ', less than one more copy of it' : ''}.` : ''),
      el('p', { class: 'muted small' }, 'Measuring briefly fills storage with test text and removes it at once. Measured numbers go stale as things change.'));
  } else {
    box.append(el('p', { class: 'muted small' }, 'Measure free space to see how much more fits on this device. It briefly fills storage with test text and removes it at once.'));
  }
  box.append(el('div', { class: 'btn-row' }, btn));
  return box;
}

// The browser's own estimate for the whole site (includes the offline file cache, not only local storage).
function browserEstimate(card) {
  if (!navigator.storage || !navigator.storage.estimate) return;
  const p = el('p', { class: 'muted small' });
  card.append(p);
  Promise.all([navigator.storage.estimate(), navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(null)]).then(([e, persisted]) => {
    p.textContent = `Browser's estimate for the whole site (offline files included): ${mb(e.usage || 0)} used of ${mb(e.quota || 0)} allowed. Local storage has its own, smaller cap of about 5 MB. ${persisted == null ? '' : persisted ? 'Storage is marked persistent (the browser won\'t clear it to free space).' : 'Storage is not marked persistent, so the browser may clear it when the phone is low on space.'}`;
  }).catch(() => {});
}
function persistButton() {
  if (!navigator.storage || !navigator.storage.persist) return null;
  return el('button', { class: 'btn small', onclick: async () => {
    const ok = await navigator.storage.persist().catch(() => false);
    toast(ok ? 'The browser will keep this site\'s data.' : 'The browser said no (it often decides on its own, e.g. once the app is installed).');
    render();
  } }, 'Ask browser to keep data');
}
