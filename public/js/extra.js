// "Extra details": facts most visits don't need, folded away on show, title and actor pages. Open or closed is
// remembered on this device, once for all three pages. Also the Wikipedia summary shown under TMDB's description.
import { el } from './util.js';
import { cached, getDetails, getMoreFacts } from './tmdb.js';
import { watchRegion } from './watch.js';
import { wikipediaFor } from './wikidata.js';
import { fmtDate } from './facts.js';
import { regionName, langName } from './sources.js';

const OPEN_KEY = 'watchlist:extra-open';
export function extraOpen() { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } }
function setExtraOpen(v) { try { localStorage.setItem(OPEN_KEY, v ? '1' : '0'); } catch { /* per-device nicety only */ } }

// A folded "Extra details" section. fill(box) runs the first time it's open; onToggle(open) on every change.
export function extraSection(fill, { onToggle } = {}) {
  const body = el('div', { class: 'extra-body small' });
  const box = el('details', { class: 'extra-details' }, el('summary', {}, 'Extra details'), body);
  let filled = false;
  const go = () => { if (box.open && !filled) { filled = true; fill(body); } };
  box.open = extraOpen();
  box.addEventListener('toggle', () => { setExtraOpen(box.open); go(); if (onToggle) onToggle(box.open); });
  go();
  return box;
}

// Wikipedia link, IMDb id and summary for a TMDB title. Cached for 30 days (it rarely changes).
export function getWiki(t) {
  return cached(`wiki:${t.type}:${t.id}`, () => wikipediaFor(t), 30 * 864e5);
}
// The Wikipedia summary as a paragraph with a credit link; stays hidden when there isn't one.
export function wikiBlurb(t) {
  const p = el('div', { class: 'wiki-blurb', hidden: true });
  getWiki(t).then((w) => {
    if (!w.extract) return;
    p.append(el('p', {}, w.extract), el('p', { class: 'small muted' }, 'From ',
      el('a', { href: w.url, target: '_blank', rel: 'noopener' }, 'Wikipedia'), ' (CC BY-SA)'));
    p.hidden = false;
  }).catch(() => {});
  return p;
}

const row = (label, value) => (value == null || value === '' || (Array.isArray(value) && !value.length) ? null
  : el('div', { class: 'extra-row' }, el('span', { class: 'muted' }, `${label}: `), value));
const list = (xs) => (xs || []).filter(Boolean).join(', ');
const money = (n) => (n > 0 ? `$${n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n.toLocaleString('en-US')}` : '');
const hm = (min) => (min ? (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim() : `${min} min`) : '');
// TMDB keywords (user-added, so noisy): the first dozen, the rest behind "+N more".
function keywordRow(kws) {
  if (!kws.length) return null;
  const SHOWN = 12;
  const span = el('span', {}, kws.slice(0, SHOWN).join(', '));
  if (kws.length > SHOWN) span.append(' ', el('button', { class: 'linklike', type: 'button', title: 'Show the rest', onclick: (e) => { span.textContent = kws.join(', '); e.stopPropagation(); } }, `+${kws.length - SHOWN} more`));
  return row('TMDB keywords', span);
}
const ext = (href, label) => el('a', { href, target: '_blank', rel: 'noopener' }, label);

// Extra details for a TMDB title (on the list or not). `s`: the show on your list, if it is.
export function titleExtra(t, s = null) {
  return extraSection((body) => {
    body.append(el('p', { class: 'muted' }, 'Loading…'));
    Promise.all([getDetails(t), getWiki(t).catch(() => ({})), getMoreFacts(t, watchRegion()).catch(() => ({}))]).then(([d, w, more]) => {
      const tv = t.type === 'tv';
      const original = d.original_name || d.original_title;
      const added = s && s.sources.map((x) => /^Added in app \((\d{4}-\d{2})\)$/.exec(x)).find(Boolean);
      const imdb = d.imdb_id || w.imdb;
      body.replaceChildren(...[
        original && original !== (d.name || d.title) ? row('Original title', original) : null,
        tv ? row('Created by', list((d.created_by || []).map((c) => c.name))) : null,
        !tv ? row('Directed by', list(more.directors)) : null,
        !tv ? row('Written by', list((more.writers || []).map((x) => `${x.name} (${x.jobs.join(', ')})`))) : null,
        row('Rated', more.cert),
        tv ? row('Aired', [fmtDate(d.first_air_date), d.in_production ? 'still running' : fmtDate(d.last_air_date)].filter(Boolean).join(' – ')) : row('Released', fmtDate(d.release_date)),
        tv ? row('Size', [d.number_of_seasons && `${d.number_of_seasons} season${d.number_of_seasons === 1 ? '' : 's'}`,
          d.number_of_episodes && `${d.number_of_episodes} episodes`, (d.episode_run_time || [])[0] && `about ${d.episode_run_time[0]} min each`].filter(Boolean).join(' · ')) : row('Runtime', hm(d.runtime)),
        tv ? row('Networks', list((d.networks || []).map((n) => n.name))) : null,
        tv && d.type ? row('Type', d.type) : null,
        row('Original language', d.original_language ? langName(d.original_language) : ''),
        row('Spoken languages', list((d.spoken_languages || []).map((l) => l.english_name || l.name))),
        row('Countries', list((d.production_countries || []).map((c) => regionName(c.iso_3166_1)))),
        row('Companies', list((d.production_companies || []).slice(0, 4).map((c) => c.name))),
        !tv ? row('Budget', money(d.budget)) : null,
        !tv ? row('Box office', money(d.revenue)) : null,
        d.vote_count ? row('TMDB rating', `${(d.vote_average || 0).toFixed(1)} / 10 from ${d.vote_count.toLocaleString('en-US')} votes`) : null,
        added ? row('Added to your list', added[1]) : null,
        keywordRow((s && s.sourced && s.sourced.keywords && s.sourced.keywords.length ? s.sourced.keywords : more.keywords) || []),
        el('div', { class: 'extra-row extra-links' },
          ext(`https://www.themoviedb.org/${t.type}/${t.id}`, 'TMDB'),
          imdb ? [' · ', ext(`https://www.imdb.com/title/${imdb}/`, 'IMDb')] : null,
          w.url ? [' · ', ext(w.url, 'Wikipedia')] : null,
          d.homepage ? [' · ', ext(d.homepage, 'Official site')] : null),
      ].filter(Boolean));
    }).catch((e) => body.replaceChildren(el('p', { class: 'muted' }, e.message)));
  });
}
