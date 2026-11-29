// Cloud sync with Supabase (see supabase/setup.sql and config.js). Adapted from MedsApp.
//
// Owner: data lives on the device first and syncs in the background. Each sync does a
// three-way merge between the last synced copy ("base"), this device and the cloud, item
// by item (shows, favorite actors, and any lists a newer version added), so changes made on two devices both
// survive and deletions stick. When both sides changed the same item, this device wins.
//
// Viewer: someone the owner shared with by email. They see the owner's list read-only.

import { el, toast, storeSet, storageUsed } from './util.js';
import { state, setState, setReadOnly, normalizeState, loadState, writeLocal, localSaveOk, STATE_KEY, setFreeable } from './state.js';
import { render } from './router.js';
import { RECENT_KEY } from './recent.js';

const cfg = window.WATCHLIST_CONFIG || {};
const configured = !!(cfg.supabaseUrl && cfg.supabaseKey && window.supabase);
const BASE_KEY = 'watchlist:base';
const VIEW_KEY = 'watchlist:view';
const TABLE = 'watchlist_state';
const VIEWERS = 'watchlist_viewers';

let client = null;
let session = null;
let mode = 'signed-out'; // 'signed-out' | 'owner' | 'viewer'
let viewing = null; // { email, updatedAt } when in viewer mode
let viewers = [];
let status = { text: '', error: false };
let lastSync = null;
let syncing = false;
let again = false;
let timer = null;
// Local saves since startup, and how many of them the last good sync included. When they match and the cloud's
// timestamp hasn't moved, there's nothing to do, and the 650 KB copy-and-compare can be skipped.
let edits = 1; // starts "edited" so the first sync after loading always compares
let syncedEdits = 0;
// Bulk jobs (Updates check, Fill from TMDB, Link) save every few shows; hold syncing until they finish
// so the whole list isn't uploaded again and again mid-run. Saves still go to the device as usual.
let holds = 0;
let heldSync = false;

// ---- Merge ----
// Stable JSON (sorted keys), so the same data compares equal regardless of key order.
function canon(v) {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
}
function pick(b, l, r) {
  const bc = canon(b), lc = canon(l), rc = canon(r);
  if (lc === rc || rc === bc) return l; // same, or only this device changed it
  if (lc === bc) return r; // only the cloud changed it
  // Both changed: keep an edit over a deletion, otherwise prefer this device.
  if (l === undefined) return r;
  return l;
}
function mergeList(base, local, remote) {
  const index = (arr) => new Map((arr || []).map((x) => [x.id, x]));
  const b = index(base), l = index(local), r = index(remote);
  const ids = [...new Set([...l.keys(), ...r.keys()])];
  // Ids only in base were deleted on both sides.
  return ids.map((id) => pick(b.get(id), l.get(id), r.get(id))).filter((x) => x !== undefined);
}
function mergeKeyed(base, local, remote) {
  base = base || {}; local = local || {}; remote = remote || {};
  const out = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const v = pick(base[k], local[k], remote[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
function merge(base, local, remote) {
  base = base || {};
  return {
    ...mergeUnknown(base, local, remote),
    shows: mergeList(base.shows, local.shows, remote.shows),
    actors: mergeList(base.actors, local.actors, remote.actors),
    version: 1,
  };
}
// Parts a newer version of the app added: lists of items with ids merge item by item, anything else as a whole.
const KNOWN = ['shows', 'actors', 'version'];
const isIdList = (v) => Array.isArray(v) && v.every((x) => x && typeof x === 'object' && 'id' in x);
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
function mergeUnknown(base, local, remote) {
  const out = {};
  for (const k of new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])) {
    if (KNOWN.includes(k)) continue;
    const b = base[k], l = local[k], r = remote[k] === undefined ? b : remote[k];
    const v = [b, l, r].filter((x) => x !== undefined);
    const merged = v.every(isIdList) ? mergeList(b, l, r) : v.every(isMap) ? mergeKeyed(b, l, r) : pick(b, l, r);
    if (merged !== undefined) out[k] = merged;
  }
  return out;
}
window.watchMerge = merge; // exposed for testing

const plain = (s) => JSON.parse(JSON.stringify(s));
// The last synced copy is also kept in memory, so merges during this visit stay correct even if the
// device copy can't be saved. If it can't, storageFull makes that visible instead of failing silently.
let memBase = null; // { v, at }
let storageFull = false;
// The device never stores a second full copy of the list (that doubled the space used and filled phones).
// It stores a marker with a fingerprint of the last synced copy; after a reload, that copy is the saved list if
// the fingerprints match. If they don't (edits not synced before a reload, or an edit made while a sync was
// uploading), the copy counts as unknown: the next merge then keeps this device's edits rather than trusting
// a wrong copy. During a visit the exact copy is in memory.
const SAME = '=state:';
function fingerprint(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${str.length}:${(h >>> 0).toString(36)}`;
}
const getItem = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
function readBase() {
  if (memBase) return memBase.v;
  try {
    const raw = getItem(BASE_KEY);
    if (raw && raw.startsWith(SAME)) {
      const cur = getItem(STATE_KEY);
      return cur && fingerprint(cur) === raw.slice(SAME.length) ? JSON.parse(cur) : null;
    }
    return JSON.parse(raw || 'null');
  } catch { return null; }
}
const readBaseAt = () => { if (memBase) return memBase.at; try { return Number(localStorage.getItem(BASE_KEY + ':at') || 0); } catch { return 0; } };
function writeBase(v, at) {
  memBase = { v, at: at || 0 };
  const str = JSON.stringify(v);
  // First sync after an app update: the saved list can be this same list in an older layout. Save it in the
  // current one, or the fingerprint won't match after a reload and edits from other devices could be undone.
  if (getItem(STATE_KEY) !== str && JSON.stringify(state) === str) writeLocal();
  const value = SAME + fingerprint(str);
  // The viewer copy is only used when viewing someone else's list, so the owner can give its space up.
  const ok = storeSet(BASE_KEY, value, [VIEW_KEY]) && storeSet(BASE_KEY + ':at', String(at || 0));
  if (!ok && !storageFull) toast("This device's storage is full. Your list is synced, but keep this page open until it's fixed.");
  storageFull = !ok;
  return ok;
}
// If the list itself doesn't fit, give up a full last-synced copy first (kept in memory for this visit).
setFreeable(() => {
  const raw = getItem(BASE_KEY);
  if (!raw || raw.startsWith(SAME)) return [];
  if (!memBase) memBase = { v: readBase(), at: readBaseAt() };
  return [BASE_KEY, VIEW_KEY];
});
// Devices still holding a full copy from before: swap it for the marker when it matches the list.
(function shrinkBase() {
  const raw = getItem(BASE_KEY), cur = getItem(STATE_KEY);
  if (raw && cur && !raw.startsWith(SAME) && raw === cur) storeSet(BASE_KEY, SAME + fingerprint(cur));
})();

const errText = (e) => (e && (e.message || e.error_description || e.hint)) || String(e);

// ---- Status ----
function setStatus(text, error = false) {
  status = { text, error };
  renderStatus();
}
function ago(d) {
  if (!d) return '';
  const mins = Math.round((Date.now() - d) / 60000);
  return mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
}
function renderStatus() {
  const top = document.getElementById('sync-status');
  if (top) {
    top.hidden = !session;
    top.textContent = status.error ? (storageFull ? '⚠ Storage full' : '⚠ Not synced') : mode === 'viewer' ? 'View only' : lastSync ? `Synced ${ago(lastSync)}` : status.text;
    top.classList.toggle('error', status.error);
  }
  const line = document.getElementById('account-status');
  if (line) {
    line.textContent = status.error ? status.text : mode === 'viewer' ? '' : lastSync ? `Last synced ${ago(lastSync)}` : status.text;
    line.classList.toggle('error', status.error);
  }
  const banner = document.getElementById('viewer-banner');
  if (banner) {
    banner.hidden = mode !== 'viewer';
    banner.textContent = viewing
      ? `Watch list shared by ${viewing.email || 'the owner'} · view only · updated ${ago(viewing.updatedAt)}`
      : 'Nothing is shared with this account.';
  }
}

// ---- Owner sync ----
async function syncOwner() {
  if (syncing) { again = true; return; }
  syncing = true;
  try {
    setStatus('Syncing…');
    const uid = session.user.id;
    const startEdits = edits;
    // The list is large, so first check whether anything changed on either side.
    const { data: meta, error: metaErr } = await client.from(TABLE).select('updated_at').eq('user_id', uid).maybeSingle();
    if (metaErr) throw metaErr;
    const cloudSame = meta && readBaseAt() === new Date(meta.updated_at).getTime();
    if (cloudSame && startEdits === syncedEdits) {
      lastSync = Date.now();
      setStatus('Synced');
      return;
    }
    const base = cloudSame ? readBase() : null;
    let finalData, row = null;
    if (cloudSame && base) {
      // The cloud still holds exactly the last synced copy, so merging would just give back this device's list.
      // Skip downloading and comparing the whole list (slow on a phone after every add) and upload it.
      finalData = plain(state);
    } else {
      const res = await client.from(TABLE).select('data, updated_at').eq('user_id', uid).maybeSingle();
      if (res.error) throw res.error;
      row = res.data;
      const local = plain(state);
      const merged = row && row.data ? merge(readBase(), local, row.data) : local;
      if (canon(merged) !== canon(local)) {
        setState(normalizeState(merged));
        writeLocal();
        render();
      }
      finalData = plain(state);
    }
    let at = row ? new Date(row.updated_at).getTime() : 0;
    if (!row || canon(finalData) !== canon(row.data)) {
      const now = new Date();
      const { error: upErr } = await client.from(TABLE).upsert(
        { user_id: uid, owner_email: session.user.email, data: finalData, updated_at: now.toISOString() },
        { onConflict: 'user_id' });
      if (upErr) throw upErr;
      at = now.getTime();
    }
    const baseOk = writeBase(finalData, at);
    storageFull = !(baseOk && localSaveOk);
    syncedEdits = startEdits;
    lastSync = Date.now();
    if (storageFull) setStatus(`Synced to the cloud, but this device's storage is full (about ${(storageUsed() / 1e6).toFixed(1)} MB used), so it can't keep its own copy. Reopening the app may bring back old changes. Stay online and keep the app open.`, true);
    else setStatus('Synced');
  } catch (e) {
    console.error('Sync failed', e);
    setStatus(navigator.onLine === false ? 'Offline, will sync later' : `Sync failed: ${errText(e)}`, true);
  } finally {
    syncing = false;
    if (again) { again = false; schedule(500); }
  }
}

// ---- Viewer ----
async function loadShared() {
  const { data, error } = await client.from(TABLE)
    .select('user_id, owner_email, data, updated_at')
    .neq('user_id', session.user.id)
    .order('updated_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return data && data[0];
}
async function syncViewer() {
  try {
    const row = await loadShared();
    if (!row) {
      // Not shared (or no longer shared): drop any copy we were showing.
      viewing = null;
      setState(normalizeState(null));
      try { localStorage.removeItem(VIEW_KEY); } catch {}
      setStatus('Nothing is shared with this account', true);
      render();
      return;
    }
    viewing = { email: row.owner_email, updatedAt: new Date(row.updated_at).getTime() };
    setState(normalizeState(row.data));
    try { localStorage.setItem(VIEW_KEY, JSON.stringify({ viewing, data: row.data })); } catch {}
    lastSync = Date.now();
    setStatus('');
    render();
  } catch (e) {
    console.error('Refresh failed', e);
    setStatus('Could not refresh, showing last copy', true);
  }
}

// ---- Mode ----
async function decideMode() {
  if (cfg.ownerEmail) {
    return (session.user.email || '').toLowerCase() === cfg.ownerEmail.toLowerCase() ? 'owner' : 'viewer';
  }
  const uid = session.user.id;
  const { data: own, error } = await client.from(TABLE).select('user_id').eq('user_id', uid).maybeSingle();
  if (error) throw error;
  if (own) return 'owner';
  const shared = await loadShared();
  return shared ? 'viewer' : 'owner';
}
async function enter(newMode) {
  mode = newMode;
  edits++; // the list may have been swapped (sign-out/in): compare in full on the next sync
  setReadOnly(mode === 'viewer');
  document.body.classList.toggle('read-only', mode === 'viewer');
  if (mode === 'viewer') {
    try {
      const cached = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null');
      if (cached) { viewing = cached.viewing; setState(normalizeState(cached.data)); }
    } catch {}
    await syncViewer();
  } else if (mode === 'owner') {
    await loadViewers();
    await syncOwner();
  } else {
    viewing = null;
    setState(loadState());
  }
  render();
  renderAccount();
}

function schedule(ms = 1500) {
  clearTimeout(timer);
  if (!session) return;
  if (holds && mode === 'owner') { heldSync = true; return; }
  timer = setTimeout(() => (mode === 'owner' ? syncOwner() : mode === 'viewer' ? syncViewer() : connect()), ms);
}

// Work out whether this account is the owner or a viewer, then sync. Retried by
// "Sync now" if the first attempt failed (e.g. offline or the database isn't set up).
async function connect() {
  try {
    setStatus('Connecting…');
    await enter(await decideMode());
  } catch (e) {
    console.error(e);
    setStatus(`Could not connect: ${errText(e)}`, true);
    renderAccount();
  }
}

// ---- Sharing ----
async function loadViewers() {
  const { data, error } = await client.from(VIEWERS).select('viewer_email').eq('owner_id', session.user.id).order('created_at');
  viewers = error ? [] : data.map((v) => v.viewer_email);
}
async function addViewer(email) {
  email = email.trim().toLowerCase();
  if (!email || !email.includes('@')) return toast('Enter an email address.');
  if (email === (session.user.email || '').toLowerCase()) return toast('That is your own account.');
  const { error } = await client.from(VIEWERS).insert({ owner_id: session.user.id, viewer_email: email });
  if (error && !/duplicate/i.test(error.message)) return toast(`Could not share: ${error.message}`);
  await syncOwner(); // make sure there is data to see
  await loadViewers();
  renderAccount();
  toast(`Shared with ${email}`);
}
async function removeViewer(email) {
  if (!confirm(`Stop sharing with ${email}?`)) return;
  const { error } = await client.from(VIEWERS).delete().eq('owner_id', session.user.id).eq('viewer_email', email);
  if (error) return toast(`Could not remove: ${error.message}`);
  await loadViewers();
  renderAccount();
}

// ---- Account UI (Account page) ----
function renderAccount() {
  const box = document.getElementById('account');
  if (!box) return;
  box.replaceChildren();
  if (!configured) {
    box.append(el('p', { class: 'muted small' }, 'Cloud sync is not set up yet. Your data is saved on this device only.'));
    return;
  }
  if (!session) {
    const form = el('form', { class: 'account-form', onsubmit: async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      const { error } = await client.auth.signInWithPassword({ email: form.email.value.trim(), password: form.password.value });
      btn.disabled = false;
      if (error) toast(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
    } },
      el('p', { class: 'muted small' }, 'Sign in to load your list and sync it between devices.'),
      el('label', {}, 'Email', el('input', { name: 'email', type: 'email', autocomplete: 'username', required: true })),
      el('label', {}, 'Password', el('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
      el('button', { type: 'submit', class: 'btn primary' }, 'Sign in'));
    box.append(form);
    return;
  }
  box.append(
    el('p', {}, 'Signed in as ', el('b', {}, session.user.email), mode === 'viewer' ? el('span', { class: 'tag' }, 'view only') : null),
    el('p', { id: 'account-status', class: 'account-status' }),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', onclick: () => schedule(0) }, mode === 'viewer' ? 'Refresh' : 'Sync now'),
      el('button', { class: 'btn', onclick: () => { showPassword = !showPassword; renderAccount(); } }, 'Change password'),
      el('button', { class: 'btn', onclick: signOut }, 'Sign out')),
    showPassword ? passwordForm() : '',
  );
  renderStatus();
  if (mode === 'owner') {
    const input = el('input', { type: 'email', placeholder: 'their email', 'aria-label': 'Email to share with', autocomplete: 'off' });
    box.append(
      el('h3', { class: 'section' }, 'Shared with (view only)'),
      viewers.length
        ? el('div', { class: 'viewer-list' }, viewers.map((v) => el('div', { class: 'viewer-row' },
            el('span', {}, v), el('button', { class: 'btn small', onclick: () => removeViewer(v) }, 'Remove'))))
        : el('p', { class: 'muted small' }, 'No one yet.'),
      el('form', { class: 'viewer-add', onsubmit: (e) => { e.preventDefault(); addViewer(input.value).then(() => { input.value = ''; }); } },
        input, el('button', { type: 'submit', class: 'btn' }, 'Share')),
      el('p', { class: 'muted small' }, 'Each person also needs an account: create it in Supabase → Authentication → Users → Add user, then give them the email and password.'),
    );
  }
}

// Lets anyone signed in (owner or viewer) replace a temporary password with their own.
let showPassword = false;
function passwordForm() {
  const form = el('form', { class: 'account-form password-form', onsubmit: async (e) => {
    e.preventDefault();
    const pw = form.pw.value;
    if (pw.length < 8) return toast('Use at least 8 characters.');
    if (pw !== form.pw2.value) return toast('The two passwords do not match.');
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    const { error } = await client.auth.updateUser({ password: pw });
    btn.disabled = false;
    if (error) return toast(`Could not change password: ${errText(error)}`);
    showPassword = false;
    renderAccount();
    toast('Password changed. Use it next time you sign in.');
  } },
    el('label', {}, 'New password', el('input', { name: 'pw', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 })),
    el('label', {}, 'Type it again', el('input', { name: 'pw2', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 })),
    el('div', { class: 'btn-row' },
      el('button', { type: 'submit', class: 'btn primary' }, 'Save password'),
      el('button', { type: 'button', class: 'btn', onclick: () => { showPassword = false; renderAccount(); } }, 'Cancel')));
  return form;
}

async function signOut() {
  if (!confirm(mode === 'owner' ? 'Sign out? Your data stays on this device.' : 'Sign out?')) return;
  if (mode === 'owner') await syncOwner();
  await client.auth.signOut();
}

// ---- Boot ----
export function startCloud() {
  window.cloud = {
    configured,
    onLocalSave: () => { edits++; if (mode === 'owner') schedule(); },
    // Wrap a bulk job: no syncing while it runs, one sync after it ends (if anything asked for one).
    hold: () => { holds++; },
    release: () => { holds = Math.max(0, holds - 1); if (!holds && heldSync) { heldSync = false; schedule(); } },
    renderAccount: () => renderAccount(),
    syncNow: () => schedule(0),
    // What sync knows about this device's copies, for Account → Storage diagnostics.
    diag: () => {
      const raw = getItem(BASE_KEY), cur = getItem(STATE_KEY);
      const marker = !!raw && raw.startsWith(SAME);
      return {
        mode, signedIn: !!session, syncing, held: holds > 0, lastSync, status: status.text, statusError: status.error,
        storageFull, listSaveOk: localSaveOk, unsyncedEdits: edits !== syncedEdits,
        base: !raw ? 'none' : marker ? 'marker' : 'full copy', baseChars: raw ? raw.length : 0,
        baseMatchesSaved: marker ? !!cur && fingerprint(cur) === raw.slice(SAME.length) : !!raw && raw === cur,
        baseInMemory: !!memBase, baseAt: readBaseAt() || null,
        savedMatchesScreen: cur === JSON.stringify(state), savedChars: cur ? cur.length : 0,
      };
    },
    // Access token for the Netlify functions (TMDB lookups, sheet export).
    token: async () => {
      if (!client) return null;
      const { data } = await client.auth.getSession();
      return data && data.session ? data.session.access_token : null;
    },
  };

  if (!configured) { renderAccount(); return; }
  client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'watchlist-auth' },
  });

  let current = null;
  client.auth.onAuthStateChange((event, s) => {
    session = s;
    const uid = s ? s.user.id : null;
    if (uid === current) { renderAccount(); return; }
    current = uid;
    // Defer: Supabase recommends not awaiting other calls inside this callback.
    setTimeout(async () => {
      memBase = null; storageFull = false;
      if (!s) {
        try { localStorage.removeItem(BASE_KEY); localStorage.removeItem(BASE_KEY + ':at'); localStorage.removeItem(VIEW_KEY); localStorage.removeItem(RECENT_KEY); } catch {}
        setReadOnly(false);
        document.body.classList.remove('read-only');
        await enter('signed-out');
        return;
      }
      await connect();
    }, 0);
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(300); });
  window.addEventListener('online', () => schedule(300));
  setInterval(() => { if (!document.hidden) schedule(0); }, 2 * 60 * 1000);
  setInterval(renderStatus, 30 * 1000);
  renderAccount();
}
