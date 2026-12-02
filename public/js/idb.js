// Device storage in IndexedDB (v0.9.0). Replaces localStorage for the big things: the list, the last synced copy,
// the copy of a list shared with you, and the TMDB and "Also in" caches. Small per-device settings stay in localStorage.
//
// Two stores:
//   kv    one record per name: 'state' (the list), 'base' ({ v, at }: the last synced copy), 'view' (a shared list),
//         'alsoin' (compact actor credits), 'meta' (when the one-time copy from localStorage ran)
//   tmdb  one record per TMDB answer: { k, t, v }, with an index on t so the oldest can be dropped
//
// Every call resolves (never rejects) so callers can't crash on storage: reads give undefined, writes give false.
// Safari can drop the connection after the app has been in the background, so a failed call reopens once and retries.
import { logStorage } from './util.js';

const DB_NAME = 'watchlist';
const DB_VERSION = 1;
let dbp = null; // Promise<IDBDatabase|null>
export let idbAvailable = null; // null until the first open finishes, then true or false
export let idbError = '';

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { idbError = errName(e); resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('tmdb')) db.createObjectStore('tmdb', { keyPath: 'k' }).createIndex('t', 't');
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab opening a newer version, or the browser closing it: forget it so the next call reopens.
      db.onversionchange = () => { db.close(); dbp = null; };
      db.onclose = () => { dbp = null; };
      resolve(db);
    };
    req.onerror = () => { idbError = errName(req.error); resolve(null); };
    req.onblocked = () => { /* an old tab holds it open; onsuccess follows once it closes */ };
  }).then((db) => {
    idbAvailable = !!db;
    if (!db) dbp = null; // try again next time
    return db;
  });
  return dbp;
}
export const idbOpen = () => open();

const errName = (e) => (e ? e.name || e.message || String(e) : '');

// Run fn(tx) in one transaction; resolves with { ok, value, error }. Retries once on a dropped connection.
async function run(stores, mode, fn, retry = true) {
  const db = await open();
  if (!db) return { ok: false, error: idbError || 'IndexedDB unavailable' };
  try {
    return await new Promise((resolve) => {
      const tx = db.transaction(stores, mode);
      let value;
      const out = fn(tx);
      if (out && typeof out.onsuccess !== 'undefined') out.onsuccess = () => { value = out.result; };
      tx.oncomplete = () => resolve({ ok: true, value });
      tx.onabort = tx.onerror = () => resolve({ ok: false, error: errName(tx.error) || 'aborted' });
    });
  } catch (e) {
    // InvalidStateError: the connection was closed under us (Safari after backgrounding). Reopen and try once more.
    dbp = null;
    if (retry) return run(stores, mode, fn, false);
    return { ok: false, error: errName(e) };
  }
}
async function runRetry(stores, mode, fn) {
  const r = await run(stores, mode, fn);
  if (r.ok || /Quota/i.test(r.error)) return r;
  dbp = null; // e.g. "Connection to Indexed Database server lost": reopen and try once more
  return run(stores, mode, fn, false);
}

// ---- kv ----
export async function kvGet(key) {
  const r = await runRetry('kv', 'readonly', (tx) => tx.objectStore('kv').get(key));
  return r.ok ? r.value : undefined;
}
// entries: [[key, value], ...] written together (all or nothing). value undefined deletes the key.
export async function kvSetMany(entries, label = 'device database') {
  const r = await runRetry('kv', 'readwrite', (tx) => {
    const st = tx.objectStore('kv');
    for (const [k, v] of entries) if (v === undefined) st.delete(k); else st.put(v, k);
  });
  if (!r.ok && idbAvailable !== false) logStorage({ key: `idb:${entries.map(([k]) => k).join('+')}`, chars: 0, error: r.error, retry: `not saved (${label})` });
  return r.ok;
}
export const kvSet = (key, value, label) => kvSetMany([[key, value]], label);
export const kvDel = (key) => kvSetMany([[key, undefined]]);

// ---- tmdb cache ----
export async function cacheRead(k) {
  const r = await runRetry('tmdb', 'readonly', (tx) => tx.objectStore('tmdb').get(k));
  return r.ok ? r.value : undefined;
}
export async function cacheWrite(rows) {
  const r = await runRetry('tmdb', 'readwrite', (tx) => { const st = tx.objectStore('tmdb'); for (const row of rows) st.put(row); });
  return r.ok;
}
export async function cacheDelete(k) { return (await runRetry('tmdb', 'readwrite', (tx) => tx.objectStore('tmdb').delete(k))).ok; }
export async function cacheClear() { return (await runRetry('tmdb', 'readwrite', (tx) => tx.objectStore('tmdb').clear())).ok; }
export async function cacheCount() {
  const r = await runRetry('tmdb', 'readonly', (tx) => tx.objectStore('tmdb').count());
  return r.ok ? r.value : 0;
}
// Drop the oldest answers so at most `keep` are left.
export async function cacheTrim(keep) {
  const n = await cacheCount();
  if (n <= keep) return 0;
  let drop = n - keep;
  await runRetry('tmdb', 'readwrite', (tx) => {
    const cur = tx.objectStore('tmdb').index('t').openCursor();
    cur.onsuccess = () => { const c = cur.result; if (c && drop > 0) { c.delete(); drop--; c.continue(); } };
  });
  return n - keep;
}
// Every cached answer's key, age and size, for Storage diagnostics (reads the whole cache; only on that page).
export async function cacheSummary() {
  const rows = [];
  const r = await runRetry('tmdb', 'readonly', (tx) => {
    const cur = tx.objectStore('tmdb').openCursor();
    cur.onsuccess = () => { const c = cur.result; if (c) { rows.push({ k: c.value.k, t: c.value.t, chars: JSON.stringify(c.value.v).length }); c.continue(); } };
  });
  return r.ok ? rows : null;
}
