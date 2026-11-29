// TMDB lookups through the Netlify function in netlify/functions/tmdb.mjs, and turning TMDB data into the list's columns.
import { factsFromDetails, initialLabel } from './facts.js';
import { regionName, langName } from './sources.js';
import { cacheRead, cacheWrite, cacheDelete, cacheTrim, cacheClear } from './idb.js';

// ---------- TMDB ----------
// Responses are cached on this device (IndexedDB, one record each; not synced) so pages open fast and work offline.
// Before v0.8.5 they shared localStorage's ~5 MB with the list and were capped at ~1 MB; now only their number is capped.
const CACHE_MAX = 1500;
let setsSinceTrim = 0;
export const cfg = window.WATCHLIST_CONFIG || {};

export const memCache = new Map();
// maxAge: how long a saved answer stays good (default 7 days). The in-memory copy lasts until the page reloads.
export async function cacheGet(key, maxAge = 7 * 864e5) {
  const mem = memCache.get(key);
  if (mem && Date.now() - mem.t < maxAge) return mem.v;
  const hit = await cacheRead(key);
  if (hit && Date.now() - hit.t < maxAge) { memCache.set(key, { t: hit.t, v: hit.v }); return hit.v; }
  return undefined;
}
export function cacheSet(key, v) {
  const t = Date.now();
  memCache.set(key, { t, v });
  cacheWrite([{ k: key, t, v }]).then(() => { if (++setsSinceTrim >= 50) { setsSinceTrim = 0; cacheTrim(CACHE_MAX); } });
}
// Forget every saved answer (Storage diagnostics → Clear).
export async function clearTmdbCache() { memCache.clear(); return cacheClear(); }
export async function tmdb(path, params = {}) {
  const qs = new URLSearchParams(params);
  let res;
  if (window.tmdbMock) return window.tmdbMock(path, params); // used by local tests
  if (cfg.tmdbDevToken && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    res = await fetch(`https://api.themoviedb.org/3${path}?${qs}`, { headers: { Authorization: `Bearer ${cfg.tmdbDevToken}` } });
  } else {
    const token = window.cloud && window.cloud.token && await window.cloud.token();
    if (!token) throw new Error('Sign in to look things up on TMDB.');
    qs.set('path', path);
    res = await fetch(`/.netlify/functions/tmdb?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const why = body.error || body.status_message || (res.status === 429 ? 'TMDB is busy, try again in a moment' : '');
    throw new Error(`TMDB lookup failed (${res.status})${why ? `: ${why}` : ''}`);
  }
  return res.json();
}
// Forget one saved answer, so the next lookup asks TMDB again.
export function uncache(key) {
  memCache.delete(key);
  return cacheDelete(key);
}
export async function cached(key, fn, maxAge) {
  const hit = await cacheGet(key, maxAge);
  if (hit !== undefined) return hit;
  const v = await fn();
  cacheSet(key, v);
  return v;
}
export function getCast(t) {
  return cached(`cast:${t.type}:${t.id}`, async () => {
    const d = await tmdb(t.type === 'tv' ? `/tv/${t.id}/aggregate_credits` : `/movie/${t.id}/credits`);
    return (d.cast || []).slice(0, 40).map((c) => ({
      id: c.id, name: c.name, profile: c.profile_path,
      character: c.character || (c.roles || []).map((x) => x.character).filter(Boolean).slice(0, 2).join(' / '),
      episodes: c.total_episode_count || null,
    }));
  });
}
export const SKIP_GENRES = [10767, 10763]; // talk shows, news
// TMDB's movie and TV genre IDs (they rarely change, so they're kept here rather than fetched).
// TV's combined genres are split so one name covers both kinds: "Sci-Fi & Fantasy" counts as Sci-Fi and Fantasy.
const GENRES = { 28: ['Action'], 12: ['Adventure'], 16: ['Animation'], 35: ['Comedy'], 80: ['Crime'], 99: ['Documentary'],
  18: ['Drama'], 10751: ['Family'], 14: ['Fantasy'], 36: ['History'], 27: ['Horror'], 10402: ['Music'], 9648: ['Mystery'],
  10749: ['Romance'], 878: ['Sci-Fi'], 10770: ['TV Movie'], 53: ['Thriller'], 10752: ['War'], 37: ['Western'],
  10759: ['Action', 'Adventure'], 10762: ['Kids'], 10763: ['News'], 10764: ['Reality'], 10765: ['Sci-Fi', 'Fantasy'],
  10766: ['Soap'], 10767: ['Talk'], 10768: ['War', 'Politics'] };
export const genreNames = (ids) => [...new Set((ids || []).flatMap((id) => GENRES[id] || []))];
// Key bumped (person2: billing order and vote counts; person3: genres and rating; person4: birthday and full dates, for ages)
// so older cached copies aren't used.
export async function getPerson(pid, { fresh = false } = {}) {
  if (fresh) await uncache(`person4:${pid}`);
  return cached(`person4:${pid}`, async () => {
    const [p, c] = await Promise.all([tmdb(`/person/${pid}`), tmdb(`/person/${pid}/combined_credits`)]);
    const seen = new Map();
    for (const x of c.cast || []) {
      const type = x.media_type;
      if (type !== 'tv' && type !== 'movie') continue;
      const k = `${type}:${x.id}`;
      const date = x.first_air_date || x.release_date || '';
      const item = seen.get(k) || {
        id: x.id, type, title: x.name || x.title, year: date ? Number(date.slice(0, 4)) : null, date: date || null, poster: x.poster_path,
        character: '', episodes: 0, popularity: x.popularity || 0, voteCount: x.vote_count || 0, rating: x.vote_average || 0, order: null,
        genres: genreNames(x.genre_ids),
        appearance: SKIP_GENRES.some((g) => (x.genre_ids || []).includes(g)) || /\b(self|himself|herself|themselves)\b/i.test(x.character || ''),
      };
      if (x.character && !item.character.includes(x.character)) item.character = [item.character, x.character].filter(Boolean).join(' / ');
      item.episodes += x.episode_count || 0;
      if (typeof x.order === 'number' && (item.order === null || x.order < item.order)) item.order = x.order;
      seen.set(k, item);
    }
    return { id: p.id, name: p.name, profile: p.profile_path, bio: p.biography || '', known: p.known_for_department || '',
      birthday: p.birthday || null, deathday: p.deathday || null, birthplace: p.place_of_birth || '',
      credits: [...seen.values()].sort((a, b) => (b.year || 0) - (a.year || 0)) };
  });
}

// How big a part was, from what combined_credits gives: episode count for TV, billing order for movies.
// TV: 2+ episodes is recurring, 1 is a guest spot. Movies: billed 1-3 is a lead, 4-8 supporting, lower a small role.
export const RECURRING_EPISODES = 2;
export function roleTier(c) {
  if (c.type === 'tv') return c.episodes >= RECURRING_EPISODES ? 'Recurring' : c.episodes === 1 ? 'Guest' : '';
  if (typeof c.order !== 'number') return '';
  return c.order <= 2 ? 'Lead' : c.order <= 7 ? 'Supporting' : 'Small role';
}
export const isMajorRole = (c) => ['Recurring', 'Lead', 'Supporting'].includes(roleTier(c));
// "Known for" score: how big the part was times how well known the title is (log of TMDB's vote count,
// which tracks lasting reach better than popularity, which is what's trending this week).
// TV weight grows with episodes and tops out at 10, so a long soap doesn't outrank a famous show.
export function knownScore(c) {
  const weight = c.type === 'tv' ? Math.min(1, (c.episodes || 0) / 10)
    : typeof c.order !== 'number' ? 0.25 : c.order <= 2 ? 1 : c.order <= 7 ? 0.6 : 0.25;
  return weight * Math.log10(1 + (c.voteCount || 0));
}

export async function searchTmdb(query, type) {
  return (await searchTmdbPage(query, type)).hits;
}
// One page of search results, plus whether TMDB has more. Kept in memory only (not localStorage):
// search-as-you-type makes many throwaway queries that would push details and people out of the saved cache.
const searchCache = new Map();
export async function searchTmdbPage(query, type, page = 1) {
  const key = `${type}:${page}:${query.trim().toLowerCase()}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.t < 864e5) return hit.v;
  const d = await tmdb(`/search/${type}`, { query, include_adult: 'false', ...(page > 1 ? { page: String(page) } : {}) });
  const hits = (d.results || []).filter((x) => type !== 'multi' || x.media_type === 'tv' || x.media_type === 'movie').map((x) => {
    const t = type === 'multi' ? x.media_type : type;
    const date = x.first_air_date || x.release_date || '';
    return { id: x.id, type: t, title: x.name || x.title, original: x.original_name || x.original_title, year: date ? Number(date.slice(0, 4)) : null,
      poster: x.poster_path, overview: x.overview || '', popularity: x.popularity || 0 };
  });
  const v = { hits, more: (d.page || page) < (d.total_pages || 1) };
  searchCache.set(key, { t: Date.now(), v });
  if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
  return v;
}

// One page of people. Only actors (TMDB's known_for_department Acting): actor pages list cast credits only, so a
// director or writer would open on an empty filmography. Shares the in-memory search cache.
export async function searchPeoplePage(query, page = 1) {
  const key = `person:${page}:${query.trim().toLowerCase()}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.t < 864e5) return hit.v;
  const d = await tmdb('/search/person', { query, include_adult: 'false', ...(page > 1 ? { page: String(page) } : {}) });
  const hits = (d.results || []).filter((x) => x.known_for_department === 'Acting').map((x) => ({
    id: x.id, name: x.name, profile: x.profile_path, popularity: x.popularity || 0,
    knownFor: (x.known_for || []).filter((k) => k.media_type === 'tv' || k.media_type === 'movie').slice(0, 3)
      .map((k) => ({ id: k.id, type: k.media_type, title: k.name || k.title })),
  }));
  const v = { hits, more: (d.page || page) < (d.total_pages || 1) };
  searchCache.set(key, { t: Date.now(), v });
  if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
  return v;
}

// Turn TMDB details into the sheet's columns.
export { regionName, langName } from './sources.js';
export function splitGenres(gs) {
  const out = [];
  for (const g of gs || []) for (let part of g.name.split(' & ')) {
    if (part === 'Science Fiction') part = 'Sci-Fi';
    if (part === 'Politics') part = 'Political';
    if (!out.includes(part)) out.push(part);
  }
  return out;
}
// maxAge: pass a day for shows still airing, so episode counts and "next episode" stay current.
export function getDetails(t, maxAge) {
  return cached(`details:${t.type}:${t.id}`, () => tmdb(`/${t.type}/${t.id}`), maxAge);
}
// A movie series TMDB groups together ("Toy Story Collection"): its films in release order. Cached for 30 days.
export function getCollection(id) {
  return cached(`collection:${id}`, async () => {
    const d = await tmdb(`/collection/${id}`);
    return { id: d.id, name: d.name, parts: (d.parts || []).map((p) => ({ type: 'movie', id: p.id, title: p.title, date: p.release_date || '' }))
      .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')) };
  }, 30 * 864e5);
}
// Facts only Extra details shows: director and writers (movies), age rating, keywords. One lookup per title,
// kept small (just these), cached for 30 days. `region` picks the age rating (US unless the list's region differs).
const WRITING_JOBS = { Screenplay: 'screenplay', Writer: 'writer', Story: 'story', 'Original Story': 'story', Novel: 'novel', Book: 'book', Author: 'author', Characters: 'characters', Teleplay: 'teleplay' };
export function getMoreFacts(t, region = 'US') {
  return cached(`more:${t.type}:${t.id}:${region}`, async () => {
    const d = await tmdb(`/${t.type}/${t.id}`, { append_to_response: t.type === 'movie' ? 'credits,release_dates,keywords' : 'content_ratings,keywords' });
    const crew = (d.credits && d.credits.crew) || [];
    const writers = new Map();
    for (const c of crew) if (c.department === 'Writing' && WRITING_JOBS[c.job]) writers.set(c.name, [...new Set([...(writers.get(c.name) || []), WRITING_JOBS[c.job]])]);
    let cert = '';
    const pick = (list) => list.find((r) => r.iso_3166_1 === region) || list.find((r) => r.iso_3166_1 === 'US');
    if (t.type === 'movie') {
      const r = pick((d.release_dates && d.release_dates.results) || []);
      const dates = (r && r.release_dates) || [];
      const best = dates.find((x) => x.type === 3 && x.certification) || dates.find((x) => x.certification);
      cert = best ? `${best.certification}${r.iso_3166_1 !== 'US' ? ` (${r.iso_3166_1})` : ''}` : '';
    } else {
      const r = pick((d.content_ratings && d.content_ratings.results) || []);
      cert = r && r.rating ? `${r.rating}${r.iso_3166_1 !== 'US' ? ` (${r.iso_3166_1})` : ''}` : '';
    }
    const kw = d.keywords ? (d.keywords.keywords || d.keywords.results || []).map((k) => k.name) : [];
    return {
      directors: [...new Set(crew.filter((c) => c.job === 'Director').map((c) => c.name))],
      writers: [...writers.entries()].slice(0, 6).map(([name, jobs]) => ({ name, jobs })),
      cert, keywords: kw,
      collection: d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name } : null,
    };
  }, 30 * 864e5);
}
// Main key art: backdrops with no text on them (iso_639_1 null), best voted first, at most 6.
// TMDB doesn't tie backdrops to seasons, so these are the safest bet against spoilers, not a guarantee.
export function getBackdrops(t) {
  return cached(`backdrops:${t.type}:${t.id}`, async () => {
    const d = await tmdb(`/${t.type}/${t.id}/images`, { include_image_language: 'null' });
    return (d.backdrops || []).filter((b) => !b.iso_639_1 && b.file_path)
      .sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0) || (b.vote_count || 0) - (a.vote_count || 0))
      .slice(0, 6).map((b) => ({ path: b.file_path }));
  });
}
// Every image TMDB has for a title (English or no text), best voted first, for "More images". Kept in memory only:
// a big movie has hundreds, which would crowd the saved cache.
const imageCache = new Map();
export async function getAllImages(t) {
  const key = `${t.type}:${t.id}`;
  if (imageCache.has(key)) return imageCache.get(key);
  const d = await tmdb(`/${t.type}/${t.id}/images`, { include_image_language: 'en,null' });
  const slim = (list) => (list || []).filter((x) => x.file_path)
    .sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0) || (b.vote_count || 0) - (a.vote_count || 0))
    .map((x) => ({ path: x.file_path, w: x.width, h: x.height }));
  const v = { backdrops: slim(d.backdrops), posters: slim(d.posters), logos: slim(d.logos) };
  imageCache.set(key, v);
  if (imageCache.size > 30) imageCache.delete(imageCache.keys().next().value);
  return v;
}
// Age on a date, from birthday (both 'YYYY-MM-DD'). Null if either is missing.
export function ageOn(birthday, date) {
  if (!birthday || !date || birthday.length < 10 || date.length < 10) return null;
  let n = Number(date.slice(0, 4)) - Number(birthday.slice(0, 4));
  if (date.slice(5) < birthday.slice(5)) n--;
  return n >= 0 ? n : null;
}
// Where a title is streaming, free, for rent or for sale in one country (TMDB's data, from JustWatch).
// TMDB answers for every country at once; only the one asked for is kept. Cached for a day, since catalogs change.
export async function fetchWatchProviders(t, region) {
  const d = await tmdb(`/${t.type}/${t.id}/watch/providers`);
  const r = (d.results || {})[region] || {};
  const slim = (list) => (list || []).map((p) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path, order: p.display_priority ?? 999 }));
  return { link: r.link || '', flatrate: slim(r.flatrate), free: slim(r.free), ads: slim(r.ads), rent: slim(r.rent), buy: slim(r.buy) };
}
export function getWatchProviders(t, region) {
  return cached(`watch:${region}:${t.type}:${t.id}`, () => fetchWatchProviders(t, region), 864e5);
}
// Every streaming service in a region (TV and movie lists combined), for the My services picker.
export function getProviderList(region) {
  return cached(`providers:${region}`, async () => {
    const [tv, movie] = await Promise.all(['tv', 'movie'].map((k) => tmdb(`/watch/providers/${k}`, { watch_region: region })));
    const seen = new Map();
    for (const p of [...(tv.results || []), ...(movie.results || [])]) {
      if (seen.has(p.provider_id)) continue;
      const order = (p.display_priorities && p.display_priorities[region]) ?? p.display_priority ?? 999;
      seen.set(p.provider_id, { id: p.provider_id, name: p.provider_name, logo: p.logo_path, order });
    }
    return [...seen.values()];
  });
}
// Every episode of a season, slimmed to what the Episodes card shows (about 4 KB a season).
// maxAge: a day for the current season of a show still airing, else the 7-day default.
export function getSeasonEpisodes(t, n, maxAge) {
  return cached(`eps:${t.id}:${n}`, async () => {
    const d = await tmdb(`/tv/${t.id}/season/${n}`);
    return (d.episodes || []).map((e) => ({ ep: e.episode_number, name: e.name || '', overview: (e.overview || '').slice(0, 700),
      air: e.air_date || null, runtime: e.runtime || null, still: e.still_path || null }));
  }, maxAge);
}
export async function detailsToShow(t, d) {
  d = d || await getDetails(t);
  if (t.type === 'tv') {
    const ended = /ended|canceled/i.test(d.status || '');
    const facts = factsFromDetails(d);
    return {
      title: d.name, format: d.type === 'Miniseries' ? 'Miniseries' : 'Series',
      year: d.first_air_date ? Number(d.first_air_date.slice(0, 4)) : null,
      endYear: ended && d.last_air_date ? Number(d.last_air_date.slice(0, 4)) : null,
      seasons: d.number_of_seasons || null, episodes: d.number_of_episodes || null,
      epLength: (d.episode_run_time && d.episode_run_time[0]) || (d.last_episode_to_air && d.last_episode_to_air.runtime) || null,
      showStatus: initialLabel(facts), facts,
      genres: splitGenres(d.genres), network: (d.networks && d.networks[0] && d.networks[0].name) || '',
      country: d.origin_country && d.origin_country[0] ? regionName(d.origin_country[0]) : '',
      languages: d.original_language ? [langName(d.original_language)] : [],
      tmdb: { id: d.id, type: 'tv', poster: d.poster_path },
    };
  }
  return {
    title: d.title, format: 'Movie', year: d.release_date ? Number(d.release_date.slice(0, 4)) : null,
    epLength: d.runtime || null, genres: splitGenres(d.genres),
    network: (d.production_companies && d.production_companies[0] && d.production_companies[0].name) || '',
    country: d.origin_country && d.origin_country[0] ? regionName(d.origin_country[0]) : (d.production_countries && d.production_countries[0] ? regionName(d.production_countries[0].iso_3166_1) : ''),
    languages: d.original_language ? [langName(d.original_language)] : [],
    tmdb: { id: d.id, type: 'movie', poster: d.poster_path },
  };
}
