// Franchise line for movies: "Part of the Toy Story Collection" with its other films in release order, each linking
// to the show on your list (status shown, ✓ when seen) or to its title page. TMDB groups movies only, not TV.
import { el } from './util.js';
import { listShowFor } from './state.js';
import { seenStatusNames } from './categories.js';
import { getDetails, getCollection } from './tmdb.js';

// t: { type, id } of the movie on this page. Returns an element that fills in once TMDB answers (hidden until then).
export function franchiseLine(t) {
  const p = el('p', { class: 'small franchise-line', hidden: true });
  if (!t || t.type !== 'movie' || !t.id) return p;
  getDetails(t).then(async (d) => {
    const c = d.belongs_to_collection;
    if (!c) return;
    p.hidden = false;
    p.append(el('span', { class: 'muted' }, 'Part of '), el('b', {}, c.name));
    let parts;
    try { parts = (await getCollection(c.id)).parts; } catch { return; } // the name alone if the list can't load
    if (parts.length < 2) return;
    const seen = new Set(seenStatusNames());
    p.append(': ', ...parts.flatMap((x, i) => {
      const year = x.date ? ` (${x.date.slice(0, 4)})` : '';
      const s = listShowFor(x);
      const label = `${s ? s.title : x.title}${year}`;
      const node = x.id === t.id ? el('span', { class: 'franchise-here' }, label)
        : el('a', { href: s ? `#/show/${encodeURIComponent(s.id)}` : `#/title/movie-${x.id}`, class: s ? (seen.has(s.status) ? 'also-seen' : 'franchise-mine') : 'also-other',
          title: s ? (s.status || 'On your list') : 'Not on your list' }, label, s && seen.has(s.status) ? ' ✓' : '');
      return [i ? ' · ' : '', node];
    }));
  }).catch(() => {});
  return p;
}
