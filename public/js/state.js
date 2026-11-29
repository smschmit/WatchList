// The watch list itself: loading, normalizing, saving, and looking things up.
// Data lives on the device first (IndexedDB, see idb.js) and syncs to Supabase when signed in (cloud.js).
import { arr, toNum, newId, toast, storeSet, logStorage, TMDB_CACHE_KEY } from './util.js';
import { idbOpen, kvGet, kvSet, kvSetMany, cacheWrite } from './idb.js';

export const STATE_KEY = 'watchlist:state'; // localStorage key used before v0.8.4 (and when IndexedDB can't be used)

export let state; // set by main.js at startup
export let readOnly = false;
export let localSaveOk = true; // whether the last save to this device worked
// Where the list is kept on this device: 'idb' normally; 'local' (localStorage, the old way) only if this browser
// can't open IndexedDB. Set by loadState.
export let storageMode = 'idb';
// What the one-time copy from localStorage did on this load, for Storage diagnostics.
export let migration = null;
// Other modules read `state` and `readOnly` directly (live bindings) and change them only through these.
export function setState(s) { state = s; }
export function setReadOnly(v) { readOnly = v; }
let renderer = () => {};
export function setRenderer(fn) { renderer = fn; }

// ---------- State ----------
export function normShow(s) {
  return {
    id: s.id || newId('s'),
    title: s.title || 'Untitled',
    format: s.format || '',
    year: toNum(s.year), endYear: toNum(s.endYear),
    seasons: toNum(s.seasons), episodes: toNum(s.episodes), epLength: toNum(s.epLength),
    showStatus: s.showStatus || '',
    genres: arr(s.genres), structure: s.structure || '',
    country: s.country || '', languages: arr(s.languages), tags: arr(s.tags),
    network: s.network || '', confidence: s.confidence || '', researchNotes: s.researchNotes || '',
    status: s.status || '', want: s.want || '', recommend: s.recommend || '',
    sources: arr(s.sources), notes: s.notes || '', rating: toNum(s.rating),
    tmdb: s.tmdb || null,
    facts: s.facts || null, // what TMDB said at the last check (see facts.js); never edited by hand
    factsAck: s.factsAck || '', // the facts you dismissed on the Updates page
    spoilers: !!s.spoilers, // Show spoilers switch: episode stills are shown only when on (images.js)
    // Your own values for the fields filled from TMDB/Wikidata. null = not set, so the sourced value shows (see fieldOf in shows.js);
    // '' or [] = you cleared it on purpose.
    fiction: ownStr(s.fiction), tone: ownStr(s.tone), setting: ownList(s.setting), era: ownList(s.era),
    sourced: s.sourced || null, // what TMDB and Wikidata said at the last fill (sources.js); never edited by hand
    tagsReviewedAt: s.tagsReviewedAt || null, // last time you saved this show in the Tag Deck
    watchedAt: /^\d{4}-\d{2}-\d{2}$/.test(s.watchedAt || '') ? s.watchedAt : null, // the day you finished it (set by Finished / Watched it; editable)
    watch: s.watch || null, // where it streamed at the last look (watch.js): { region, at, stream: [names], free: [names], shop: n, news }
    ...pickExtra(s, SHOW_KEYS),
  };
}
export const SHOW_KEYS = ['id', 'title', 'format', 'year', 'endYear', 'seasons', 'episodes', 'epLength', 'showStatus', 'genres',
  'structure', 'country', 'languages', 'tags', 'network', 'confidence', 'researchNotes', 'status', 'want', 'recommend',
  'sources', 'notes', 'rating', 'tmdb', 'facts', 'factsAck', 'fiction', 'tone', 'setting', 'era', 'sourced', 'tagsReviewedAt', 'spoilers', 'watch', 'watchedAt'];
const ownStr = (v) => (v == null ? null : String(v));
const ownList = (v) => (v == null ? null : arr(v));
export function normActor(a) {
  return { id: a.id || `p${a.tmdbId}`, tmdbId: a.tmdbId, name: a.name || '', profile: a.profile || null,
    note: a.note || '', credits: arr(a.credits), creditsAt: a.creditsAt || null, ...pickExtra(a, ['id', 'tmdbId', 'name', 'profile', 'note', 'credits', 'creditsAt']) };
}
// Keep fields a newer version added, so an older copy of the app doesn't drop them.
export function pickExtra(o, known) {
  const out = {};
  for (const k of Object.keys(o || {})) if (!known.includes(k)) out[k] = o[k];
  return out;
}
export function normalizeState(s) {
  s = s || {};
  return { ...s, version: 1, shows: arr(s.shows).map(normShow), actors: arr(s.actors).map(normActor) };
}
// Load the list from the device. The first time v0.8.4+ runs, it copies what localStorage holds into IndexedDB,
// reads it back to check, and only then removes the old keys; if anything fails it keeps using localStorage.
export async function loadState() {
  const db = await idbOpen();
  if (!db) { storageMode = 'local'; return normalizeState(readLegacy()); }
  storageMode = 'idb';
  const saved = await kvGet('state');
  if (saved !== undefined) return normalizeState(saved);
  let raw = null;
  try { raw = localStorage.getItem(STATE_KEY); } catch {}
  if (!raw) return normalizeState(null);
  const data = await migrate(raw);
  if (data) return normalizeState(data);
  storageMode = 'local';
  return normalizeState(readLegacy());
}
function readLegacy() { try { return JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); } catch { return null; } }

// Legacy keys and what they become.
const LEGACY = { base: 'watchlist:base', baseAt: 'watchlist:base:at', view: 'watchlist:view', alsoin: 'watchlist:alsoin', probe: 'watchlist:storage-probe' };
// Same fingerprint cloud.js used before v0.8.4 for its "last synced" marker.
function fingerprint(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${str.length}:${(h >>> 0).toString(36)}`;
}
async function migrate(raw) {
  const ls = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const json = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
  const data = json(raw);
  if (data === undefined) { migration = { at: new Date().toISOString(), ok: false, why: 'the saved list could not be read' }; return null; }
  // The last synced copy: a marker that stands for the saved list (v0.8.1+) if its fingerprint matches, or an
  // older full copy. Anything else counts as unknown, as it did before.
  const baseRaw = ls(LEGACY.base);
  let base;
  if (baseRaw && baseRaw.startsWith('=state:')) base = fingerprint(raw) === baseRaw.slice(7) ? data : undefined;
  else if (baseRaw) base = json(baseRaw);
  const at = Number(ls(LEGACY.baseAt) || 0);
  const entries = [['state', data]];
  if (base) entries.push(['base', { v: base, at }]);
  const view = json(ls(LEGACY.view));
  if (view) entries.push(['view', view]);
  const also = json(ls(LEGACY.alsoin));
  if (also && typeof also === 'object') entries.push(['alsoin', also]);
  const ok = await kvSetMany(entries, 'copy from localStorage');
  const back = ok ? await kvGet('state') : undefined;
  if (!ok || JSON.stringify(back) !== JSON.stringify(data)) {
    migration = { at: new Date().toISOString(), ok: false, why: ok ? 'the copy read back differently' : 'saving to IndexedDB failed' };
    logStorage({ key: 'idb:migrate', chars: raw.length, error: migration.why, retry: 'kept using localStorage' });
    if (ok) await kvSetMany(entries.map(([k]) => [k, undefined])); // don't leave a half copy behind; try again next load
    return null;
  }
  // TMDB answers are only a cache: copy them if they parse, then drop the old keys either way.
  const cache = json(ls(TMDB_CACHE_KEY));
  let answers = 0;
  if (cache && typeof cache === 'object') {
    const rows = Object.entries(cache).filter(([, x]) => x && x.t).map(([k, x]) => ({ k, t: x.t, v: x.v }));
    if (rows.length && await cacheWrite(rows)) answers = rows.length;
  }
  migration = { at: new Date().toISOString(), ok: true, chars: raw.length, base: base ? (baseRaw.startsWith('=state:') ? 'marker' : 'full copy') : baseRaw ? 'unknown (dropped)' : 'none', view: !!view, alsoin: !!also, answers };
  await kvSet('meta', { migratedAt: migration.at, migration });
  try { [STATE_KEY, LEGACY.base, LEGACY.baseAt, LEGACY.view, LEGACY.alsoin, LEGACY.probe, TMDB_CACHE_KEY].forEach((k) => localStorage.removeItem(k)); } catch {}
  return data;
}

// Save the list on this device. Saves don't pile up: while one runs, every edit made meanwhile shares one more save
// that starts when it finishes (and copies the list as it is then). Resolves to whether it worked.
let inflight = null;
let queued = null;
export function writeLocal() {
  if (storageMode === 'local') return Promise.resolve(writeLegacy());
  if (!inflight) return startSave();
  if (!queued) queued = inflight.then(() => { queued = null; return startSave(); });
  return queued;
}
function startSave() {
  const p = kvSet('state', state, 'your list').then((ok) => {
    if (inflight === p) inflight = null;
    const was = localSaveOk;
    localSaveOk = ok;
    if (!ok && was) toast('Could not save on this device. Your list is safe in the cloud while you stay signed in and online.');
    return ok;
  });
  inflight = p;
  return p;
}
// After a sync: save the list and the last synced copy together, so one is never saved without the other
// (a newer synced copy next to an older list would make the next merge undo changes from other devices).
// With localStorage only (no IndexedDB), the synced copy isn't saved and stays in memory for the visit.
export function writeLocalAndBase(base) {
  if (storageMode === 'local') return Promise.resolve({ list: writeLegacy(), base: false });
  const p = kvSetMany([['state', state], ['base', base]], 'your list and the last synced copy').then((ok) => {
    if (inflight === p) inflight = null;
    localSaveOk = ok;
    return { list: ok, base: ok };
  });
  inflight = p;
  return p;
}
// When the app is hidden or closed, start a waiting save now instead of after the one in progress.
export function flushLocal() { if (queued) startSave(); }
function writeLegacy() {
  const str = JSON.stringify(state);
  const ok = storeSet(STATE_KEY, str);
  localSaveOk = ok;
  if (!ok) toast('Could not save on this device: storage is full.');
  return ok;
}
export function save({ quiet = false } = {}) {
  writeLocal();
  if (window.cloud) window.cloud.onLocalSave();
  if (!quiet) renderer();
}
// Run a bulk job (many saves in a row) with cloud syncing held until it ends; see hold/release in cloud.js.
export async function bulk(fn) {
  const c = window.cloud;
  if (c && c.hold) c.hold();
  try { return await fn(); } finally { if (c && c.release) c.release(); }
}
export function canEdit() {
  if (readOnly) { toast('View only.'); return false; }
  return true;
}

export const showById = (id) => state.shows.find((s) => s.id === id);
export const actorByTmdb = (tid) => state.actors.find((a) => a.tmdbId === tid);

export function listShowFor(c) {
  return state.shows.find((s) => s.tmdb && s.tmdb.id === c.id && s.tmdb.type === c.type);
}
