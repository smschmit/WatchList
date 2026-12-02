// Small helpers shared by every module: DOM building, toasts, parsing, downloads.

export function arr(v) { return Array.isArray(v) ? v : v ? [v] : []; }
export function toNum(v) { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
export function newId(p) { return p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}
// Save a string to localStorage. If the browser says storage is full, drop data that can be fetched again
// (the TMDB cache, plus any keys the caller names) and try once more. Returns false if it still didn't fit.
export const TMDB_CACHE_KEY = 'watchlist:tmdb-cache';
export function storeSet(key, str, alsoFree = []) {
  let first;
  try { localStorage.setItem(key, str); return true; } catch (e) { first = e; /* likely full; free space below */ }
  const freed = [];
  try {
    [TMDB_CACHE_KEY, ...alsoFree].forEach((k) => { const v = localStorage.getItem(k); if (v != null) { freed.push([k, v.length]); localStorage.removeItem(k); } });
  } catch {}
  let ok = false, second = null;
  try { localStorage.setItem(key, str); ok = true; } catch (e) { second = e; }
  logStorage({ key, chars: str.length, error: errName(first), retry: ok ? 'saved after freeing space' : `failed again (${errName(second)})`, freed });
  return ok;
}
// A short log of failed saves on this device, for Account → Storage diagnostics. Kept in its own small key; if even
// that can't be saved, the entries still show for the rest of the visit. Repeats of the same failure are counted.
export const STORAGE_LOG_KEY = 'watchlist:storage-log';
const errName = (e) => (e ? e.name || e.message || String(e) : '');
export const storageLog = (() => { try { const v = JSON.parse(localStorage.getItem(STORAGE_LOG_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })();
export function logStorage(entry) {
  const last = storageLog[storageLog.length - 1];
  const now = Date.now();
  if (last && last.key === entry.key && last.error === entry.error && last.retry === entry.retry && now - Date.parse(last.last || last.at) < 10 * 60e3) {
    last.count = (last.count || 1) + 1; last.last = new Date(now).toISOString(); last.chars = entry.chars;
  } else {
    storageLog.push({ at: new Date(now).toISOString(), page: location.hash || '#/', used: storageUsed(), ...entry });
    while (storageLog.length > 40) storageLog.shift();
  }
  try { localStorage.setItem(STORAGE_LOG_KEY, JSON.stringify(storageLog)); } catch {}
}
export function clearStorageLog() { storageLog.length = 0; try { localStorage.removeItem(STORAGE_LOG_KEY); } catch {} }
// Roughly how much this site keeps in localStorage, in bytes (strings are stored as UTF-16).
export function storageUsed() {
  let n = 0;
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += (k.length + (localStorage.getItem(k) || '').length) * 2; } } catch {}
  return n;
}
let toastTimer;
export function toast(msg, action) {
  const t = document.getElementById('toast');
  t.replaceChildren(el('span', {}, msg));
  if (action) t.append(el('button', { class: 'btn small', onclick: () => { t.hidden = true; action.run(); } }, action.label));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 3000);
}
export const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function download(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const today = () => new Date().toISOString().slice(0, 10);
// Today's date where you are (today() is UTC, which is already tomorrow on a US evening). For watched dates.
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function uniq(a) { return [...new Set(a.filter((x) => x != null))]; }
