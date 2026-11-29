// A show on the list: details, pickers, notes, edit dialog, cast.
import { toNum, el, toast, uniq, localToday } from '../util.js';
import { state, readOnly, save, canEdit, showById } from '../state.js';
import { isMovie, fieldOf, isSourced, setField, SOURCED_KEYS } from '../shows.js';
import { FICTION, TONE, ERA_ORDER } from '../sources.js';
import { fillOne } from '../fill.js';
import { stars } from '../categories.js';
import { getDetails } from '../tmdb.js';
import { linkShow, fillFromTmdb, checkFacts, setStatus, seenStatus } from '../library.js';
import { imagesSection } from '../images.js';
import { episodesFor } from '../episodes.js';
import { collectionsLine } from './collections.js';
import { whereToWatch } from '../watch.js';
import { describeNext, fmtDate, updateFor } from '../facts.js';
import { pinTitle } from '../pagetitle.js';
import { chipLink, poster, metaLine, SELECTS, castGrid, tmdbPicker, favLine, statusSelect } from '../ui.js';
import { titleExtra, wikiBlurb } from '../extra.js';
import { franchiseLine } from '../franchise.js';
import { REC_PREFIX, recommenders } from '../categories.js';
import { listHash } from '../router.js';
import { recordView } from '../recent.js';

export function viewShow(r) {
  const s = showById(r.id);
  if (!s) return el('p', { class: 'muted' }, 'Show not found. ', el('a', { href: '#/' }, 'Back to browse'));
  recordView({ kind: 'show', id: s.id });
  const wrap = el('div', { class: 'show-page' });
  const images = imagesSection(s);
  const selects = {};
  const onStatus = () => { if (selects.status && selects.status.redraw) selects.status.redraw(); if (watchedField) watchedField.draw(); };
  let watchedField = null;
  const eps = episodesFor(s, { onStatus });
  const watchedBtn = eps ? null : movieWatched(s, onStatus);
  const field = (key, label) => {
    const sel = el('select', { disabled: readOnly, onchange: () => {
      if (!canEdit()) return;
      s[key] = sel.value;
      save({ quiet: true });
      toast('Saved');
    } },
      SELECTS[key]().map((v) => el('option', { value: v, selected: v === s[key] }, v || '—')));
    selects[key] = sel;
    return el('label', { class: 'field' }, label, sel);
  };
  const notes = el('textarea', { rows: 3, readOnly, placeholder: 'Notes' }, s.notes);
  notes.addEventListener('change', () => { if (!canEdit()) return; s.notes = notes.value; save({ quiet: true }); toast('Saved'); });

  // My status uses the same colored pill and menu as the cards, a size bigger.
  selects.status = statusSelect(s, { cls: 'big', onChange: (unlocked) => {
    if (unlocked && eps) eps.refresh();
    if (watchedBtn) watchedBtn.draw();
    if (watchedField) watchedField.draw();
  } });
  watchedField = watchedOn(s);
  const chips = (cat, list) => el('div', { class: 'chips' }, list.map((v) => chipLink(cat, v)));
  const h1 = el('h1', {}, s.title);
  wrap.append(el('div', { class: 'show-head' },
    poster(s.tmdb && s.tmdb.poster, 'w342', 'poster big'),
    el('div', { class: 'show-head-body' },
      h1,
      el('p', { class: 'muted' }, metaLine(s)),
      eps ? eps.upNext : watchedBtn && watchedBtn.box,
      favLine(s, { cls: '', budget: 100 }),
      s.showStatus || s.structure || s.country ? el('p', { class: 'small' },
        [s.showStatus && `Show status: ${s.showStatus}`, s.structure, [s.country, s.languages.join(', ')].filter(Boolean).join(' / ')].filter(Boolean).join(' · ')) : null,
      factsLine(s),
      whereToWatch(s.tmdb, s),
      chips('genre', s.genres), sourcedFields(s), chips('tag', s.tags), collectionsLine(s), franchiseLine(s.tmdb),
      descriptionBox(s),
      s.tmdb && s.tmdb.id ? titleExtra(s.tmdb, s) : null,
      el('div', { class: 'fields' }, el('div', { class: 'field' }, 'My status', selects.status), watchedField.box, field('want', 'Want to watch?'), field('recommend', 'Use to recommend'), ratingField(s)),
      recommendedBy(s),
      el('label', { class: 'field wide' }, 'Notes', notes),
      s.researchNotes ? el('p', { class: 'small muted' }, `Research notes: ${s.researchNotes}`) : null,
      s.sources.some((x) => !x.startsWith(REC_PREFIX)) ? el('p', { class: 'small muted' }, `Source: ${s.sources.filter((x) => !x.startsWith(REC_PREFIX)).join(', ')}`) : null,
      el('div', { class: 'btn-row edit-only' },
        el('button', { class: 'btn', onclick: () => openEdit(s) }, 'Edit details'),
        s.tmdb && s.tmdb.id ? el('button', { class: 'btn', onclick: (e) => fillBoth(s, e.target) }, 'Fill blanks from TMDB') : null,
        el('a', { class: 'btn', href: `#/tags/deck?id=${encodeURIComponent(s.id)}` }, 'Review in Tag Deck'),
        s.tmdb && s.tmdb.id && s.tmdb.type === 'tv' ? el('button', { class: 'btn', onclick: (e) => checkOne(s, e.target) }, 'Check for updates') : null,
        el('button', { class: 'btn danger', onclick: () => deleteShow(s) }, 'Delete')))));
  if (eps) wrap.append(eps.card);
  if (images) wrap.append(images);
  wrap.append(castSection(s));
  pinTitle(h1);
  return wrap;
}
// Movies have no episode tracker, so they get a one-tap "Watched it" that sets the status to Finished (or its stand-in).
function movieWatched(s, onStatus) {
  if (!isMovie(s) || readOnly) return null;
  const box = el('div', { class: 'up-next' });
  const draw = () => {
    const target = seenStatus();
    box.hidden = !target || s.status === target;
    box.replaceChildren(el('button', { class: 'btn small primary', onclick: () => {
      if (!canEdit()) return;
      const before = s.status, beforeAt = s.watchedAt;
      setStatus(s, target); save({ quiet: true }); onStatus(); draw();
      toast(`${s.title}: ${target}`, { label: 'Undo', run: () => { s.status = before; s.watchedAt = beforeAt; save({ quiet: true }); onStatus(); draw(); } });
    } }, '✓ Watched it'));
  };
  draw();
  return { box, draw };
}
// What TMDB said at the last check, kept apart from your own show status label above it.
function factsLine(s) {
  const f = s.facts;
  if (!f) return null;
  return el('p', { class: 'small muted facts-line' },
    `TMDB, checked ${fmtDate(f.checkedAt)}: ${[f.status, describeNext(f)].filter(Boolean).join(', ')}`,
    !readOnly && updateFor(s) ? el('span', {}, ' · ', el('a', { href: '#/updates' }, 'something to review')) : null);
}
// Fiction · Tone · Era · Setting, each a link to that browse value. Values from TMDB/Wikidata are marked.
const FIELD_LABELS = { fiction: 'Fiction', tone: 'Tone', era: 'Era', setting: 'Setting' };
function sourcedFields(s) {
  const bits = SOURCED_KEYS.map((k) => {
    const v = fieldOf(s, k);
    const list = Array.isArray(v) ? v : v ? [v] : [];
    if (!list.length) return null;
    const src = isSourced(s, k) && s.sourced.from && s.sourced.from[k];
    return el('span', { class: 'field-bit' }, el('span', { class: 'muted' }, `${FIELD_LABELS[k]}: `),
      list.map((x, i) => [i ? ', ' : '', el('a', { href: listHash([{ cat: k, value: x }]) }, x)]),
      isSourced(s, k) ? el('span', { class: 'src', title: src === 'guess' ? 'Guessed: nothing said otherwise' : `From ${src || 'TMDB'}; Edit details to change` }, src === 'guess' ? ' (guess)' : ' ·') : null);
  }).filter(Boolean);
  return bits.length ? el('p', { class: 'small sourced-fields' }, bits.map((b, i) => [i ? '  ' : '', b])) : null;
}
async function fillBoth(s, btn) {
  if (!canEdit()) return;
  btn.disabled = true;
  await fillFromTmdb(s);
  try { await fillOne(s); } catch (e) { toast(e.message); }
  btn.disabled = false;
}
async function checkOne(s, btn) {
  if (!canEdit()) return;
  btn.disabled = true;
  try {
    const changes = await checkFacts(s);
    save();
    toast(changes.length ? changes.join(' · ') : `TMDB: ${s.facts.status}. Nothing new since the last check.`);
  } catch (e) { toast(e.message); btn.disabled = false; }
}
// 1–5 stars. Tapping the current rating clears it.
function ratingField(s) {
  const box = el('div', { class: 'stars', role: 'group', 'aria-label': 'My rating' });
  const draw = () => box.replaceChildren(...[1, 2, 3, 4, 5].map((n) => el('button', {
    class: `star${s.rating >= n ? ' on' : ''}`, disabled: readOnly, title: s.rating === n ? 'Clear rating' : `${n} star${n > 1 ? 's' : ''}`,
    'aria-pressed': String(s.rating === n),
    onclick: () => { if (!canEdit()) return; s.rating = s.rating === n ? null : n; save({ quiet: true }); draw(); toast(s.rating ? `Rated ${stars(s.rating)}` : 'Rating cleared'); },
  }, s.rating >= n ? '★' : '☆')));
  draw();
  return el('div', { class: 'field' }, 'My rating', box);
}
// TMDB's summary, then Wikipedia's opening paragraph under it (or on its own when TMDB has none). Open by default;
// collapsible if it gets in the way.
export function descriptionBox(s) {
  if (!s.tmdb || !s.tmdb.id) return null;
  const tmdbPart = el('div');
  const wiki = wikiBlurb(s.tmdb);
  const box = el('details', { class: 'description', open: true, hidden: true }, el('summary', {}, 'Description'), tmdbPart, wiki);
  const reveal = () => { box.hidden = !tmdbPart.childNodes.length && wiki.hidden; };
  new MutationObserver(reveal).observe(wiki, { attributes: true, attributeFilter: ['hidden'] });
  getDetails(s.tmdb).then((d) => {
    if (!d.overview) return;
    tmdbPart.append(d.tagline ? el('p', { class: 'small muted' }, el('i', {}, d.tagline)) : null, el('p', {}, d.overview));
    reveal();
  }).catch(() => {});
  return box;
}
// When you watched it: a date, set by Finished or Watched it, which you can change or clear.
function watchedOn(s) {
  const box = el('div', { class: 'field watched-field' });
  const draw = () => {
    if (readOnly) { box.replaceChildren('Watched', el('div', {}, s.watchedAt ? fmtDate(s.watchedAt) : '—')); return; }
    const input = el('input', { type: 'date', value: s.watchedAt || '', max: localToday(), 'aria-label': 'Date watched', onchange: () => {
      if (!canEdit()) { input.value = s.watchedAt || ''; return; }
      s.watchedAt = input.value || null; save({ quiet: true }); toast(s.watchedAt ? `Watched ${fmtDate(s.watchedAt)}` : 'Watched date cleared');
    } });
    box.replaceChildren('Watched on', input);
  };
  draw();
  return { box, draw };
}
// Who recommended it: names kept in Source as "Recommended by: Anna", so they also browse under Recommended by.
function recommendedBy(s) {
  const box = el('div', { class: 'field wide rec-by' });
  const draw = () => {
    const names = s.sources.filter((x) => x.startsWith(REC_PREFIX)).map((x) => x.slice(REC_PREFIX.length));
    if (readOnly && !names.length) { box.hidden = true; return; }
    const chips = names.map((n) => el('span', { class: 'chip' },
      el('a', { href: listHash([{ cat: 'recby', value: n }]) }, n),
      readOnly ? null : el('button', { class: 'x linklike', type: 'button', 'aria-label': `Remove ${n}`, onclick: () => {
        if (!canEdit()) return;
        s.sources = s.sources.filter((x) => x !== REC_PREFIX + n); save({ quiet: true }); draw();
      } }, '×')));
    const input = el('input', { placeholder: names.length ? 'Add another' : 'Name', list: 'dl-recby', 'aria-label': 'Recommended by' });
    const add = (e) => {
      e.preventDefault();
      const n = input.value.trim().replace(/\s+/g, ' ');
      if (!n || !canEdit()) return;
      if (!names.some((x) => x.toLowerCase() === n.toLowerCase())) { s.sources = [...s.sources, REC_PREFIX + n]; save({ quiet: true }); toast(`Recommended by ${n}`); }
      draw();
      box.querySelector('input')?.focus();
    };
    box.replaceChildren(...['Recommended by', el('div', { class: 'chips' }, chips),
      readOnly ? null : el('form', { class: 'row', onsubmit: add }, input, el('button', { class: 'btn small', type: 'submit' }, 'Add'),
        el('datalist', { id: 'dl-recby' }, recommenders().filter((n) => !names.includes(n)).map((n) => el('option', { value: n }))))].filter(Boolean));
  };
  draw();
  return box;
}
export function deleteShow(s) {
  if (!canEdit() || !confirm(`Delete “${s.title}” from your list?`)) return;
  const i = state.shows.indexOf(s);
  state.shows.splice(i, 1);
  save({ quiet: true });
  history.back();
  toast(`Deleted ${s.title}`, { label: 'Undo', run: () => { state.shows.splice(i, 0, s); save(); } });
}

export const EDIT_FIELDS = [
  ['title', 'Title'], ['format', 'Format'], ['year', 'Release year', 'number'], ['endYear', 'End year', 'number'],
  ['seasons', 'Seasons', 'number'], ['episodes', 'Episodes', 'number'], ['epLength', 'Episode length (min)', 'number'],
  ['showStatus', 'Show status'], ['genres', 'Genres (comma-separated)', 'list'], ['structure', 'Structure'],
  ['country', 'Country'], ['languages', 'Languages (comma-separated)', 'list'],
  ['fiction', 'Fiction', 'choice', FICTION], ['tone', 'Tone', 'choice', TONE], ['era', `Era (comma-separated: ${ERA_ORDER.join(', ')})`, 'list'],
  ['setting', 'Setting (comma-separated places, most specific: Brooklyn, not US)', 'list'], ['tags', 'Tags (comma-separated)', 'list'],
  ['network', 'Network / platform'], ['sources', 'Source (comma-separated)', 'list'], ['confidence', 'Research confidence'],
  ['researchNotes', 'Research notes'],
];
const cur = (s, k) => (SOURCED_KEYS.includes(k) ? fieldOf(s, k) : s[k]);
export function openEdit(s) {
  if (!canEdit()) return;
  const dlg = el('dialog', { class: 'edit-dialog' });
  const form = el('form', { method: 'dialog', class: 'edit-form' },
    el('h2', {}, `Edit ${s.title}`),
    EDIT_FIELDS.map(([k, label, type, opts]) => el('label', { class: 'field' }, label,
      isSourced(s, k) ? el('span', { class: 'muted small' }, ' (from TMDB/Wikidata)') : null,
      type === 'choice' ? el('select', { name: k }, ['', ...opts].map((v) => el('option', { value: v, selected: v === fieldOf(s, k) }, v || '—'))) :
      el('input', { name: k, type: type === 'number' ? 'number' : 'text', value: type === 'list' ? cur(s, k).join(', ') : cur(s, k) ?? '',
        list: ['format', 'showStatus', 'structure', 'network', 'country', 'confidence'].includes(k) ? `dl-${k}` : null }))),
    ['format', 'showStatus', 'structure', 'network', 'country', 'confidence'].map((k) =>
      el('datalist', { id: `dl-${k}` }, uniq(state.shows.map((x) => x[k])).filter(Boolean).sort().map((v) => el('option', { value: v })))),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn primary', value: 'save' }, 'Save'),
      el('button', { class: 'btn', value: 'cancel', formnovalidate: true }, 'Cancel')));
  dlg.append(form);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'save') {
      for (const [k, , type] of EDIT_FIELDS) {
        const v = form.elements[k].value.trim();
        const val = type === 'number' ? toNum(v) : type === 'list' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v;
        if (SOURCED_KEYS.includes(k)) { if (JSON.stringify(val) !== JSON.stringify(fieldOf(s, k))) setField(s, k, val); }
        else s[k] = val;
      }
      if (!s.title) s.title = 'Untitled';
      save();
      toast('Saved');
    }
    dlg.remove();
  });
  document.body.append(dlg);
  dlg.showModal();
}

export function castSection(s) {
  const sec = el('section', { class: 'card cast' }, el('h2', {}, 'Cast'));
  if (!s.tmdb || !s.tmdb.id) {
    sec.append(el('p', { class: 'muted small' }, s.tmdb && s.tmdb.none ? 'Marked as not on TMDB.' : 'Link this title to TMDB to see its cast.'));
    if (!readOnly) sec.append(tmdbPicker(s.title, isMovie(s) ? 'movie' : 'tv', s.year, (hit) => linkShow(s, hit)));
    return sec;
  }
  castGrid(sec, s.tmdb);
  if (!readOnly) sec.append(el('button', { class: 'btn small ghost', onclick: () => { if (canEdit() && confirm('Unlink from TMDB?')) { s.tmdb = null; save(); } } }, 'Wrong show? Unlink from TMDB'));
  return sec;
}
