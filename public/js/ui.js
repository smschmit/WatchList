// Pieces of UI used on several pages.
import { el, toast, uniq, norm } from './util.js';
import { state, readOnly, save, canEdit, actorByTmdb, listShowFor } from './state.js';
import { isMovie, totalHours, fmtHours, years } from './shows.js';
import { WANT_ORDER, favNamesFor, actorEpisodes, statusMenuChoices, statusColors, defaultStatusColor } from './categories.js';
import { go, listHash } from './router.js';
import { searchTmdbPage, getCast } from './tmdb.js';
import { wireAlsoIn } from './alsoin.js';
import { toggleFavorite, setStatus } from './library.js';

export const IMG = 'https://image.tmdb.org/t/p/';

export function emptyState() {
  return el('div', { class: 'card empty' },
    el('h2', {}, 'No shows yet'),
    el('p', {}, 'Sign in to load your list from the cloud, or import a backup file (for the first time: data/seed.json from the repo).'),
    el('a', { class: 'btn primary', href: '#/account' }, 'Account & import'));
}

export function chipLink(cat, value, n, filters = []) {
  return el('a', { class: `chip ${cat === 'status' ? statusClass(value) : ''}`, href: listHash([...filters, { cat, value }]) },
    value, n != null ? el('span', { class: 'count' }, n) : null);
}
// Status as a pill button, used wherever a show's status appears. Tapping it opens the app's own colored pill menu
// (on phones too: the phone's built-in picker can't show colors). Pills are one fixed width; long names wrap.
// Read-only viewers get a plain pill. onChange(unlocked) runs after a pick; .redraw() refreshes it after an outside change.
export function statusSelect(s, { onChange = null, cls = '' } = {}) {
  if (readOnly) return s.status ? el('span', { class: `pill status-pill ${cls} ${statusClass(s.status)}` }, s.status) : null;
  const btn = el('button', { type: 'button', 'aria-haspopup': 'menu' });
  const draw = () => {
    btn.className = `pill status-select ${cls} ${statusClass(s.status)}`;
    btn.textContent = s.status || '—';
    btn.setAttribute('aria-label', `Status for ${s.title}: ${s.status || 'none'}`);
  };
  draw();
  btn.redraw = draw;
  btn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (Date.now() - Number(btn.dataset.closedAt || 0) < 500) return; // this tap just closed its menu
    const r = btn.getBoundingClientRect();
    // A keyboard "click" has no position; open over the pill instead.
    const x = e.detail ? e.clientX : r.left + r.width / 2, y = e.detail ? e.clientY : r.top + r.height / 2;
    const cur = s.status || '';
    const choices = SELECTS.status();
    openStatusMenu({ choices: choices.includes(cur) ? choices : [...choices, cur], current: cur, anchor: btn, x, y, onPick: (v) => {
      if (!canEdit()) return;
      const unlocked = setStatus(s, v); draw();
      save({ quiet: true }); toast(`${s.title}: ${s.status || 'no status'}${unlocked ? ' · spoilers on' : ''}`);
      if (onChange) onChange(unlocked);
    } });
  });
  return btn;
}
// A pill menu placed so the current status sits right under the pointer (or finger).
export function openStatusMenu({ choices, current, anchor, x, y, onPick }) {
  document.querySelector('.status-menu')?.remove();
  const close = () => {
    menu.remove();
    document.removeEventListener('pointerdown', outside, true); window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', close); document.removeEventListener('keydown', key, true);
  };
  const pick = (v) => { close(); if (v !== current) onPick(v); anchor.focus({ preventScroll: true }); };
  const items = choices.map((v) => el('button', { type: 'button', role: 'menuitem',
    class: `pill status-menu-item ${statusClass(v)} ${v === current ? 'current' : ''}`, onclick: () => pick(v) }, v || '—'));
  const menu = el('div', { class: 'status-menu', role: 'menu' }, items);
  document.body.append(menu);
  const cur = items[Math.max(0, choices.indexOf(current))];
  const mh = menu.offsetHeight, mw = menu.offsetWidth;
  const vh = innerHeight, vw = innerWidth;
  let top = y - (cur.offsetTop + cur.offsetHeight / 2);
  let left = x - Math.min(cur.offsetWidth / 2, 24);
  top = Math.max(4, Math.min(top, vh - mh - 4));
  left = Math.max(4, Math.min(left, vw - mw - 4));
  Object.assign(menu.style, { top: `${top}px`, left: `${left}px` });
  // A long menu scrolls inside itself; keep the current status in view.
  if (cur.offsetTop + cur.offsetHeight > menu.clientHeight) menu.scrollTop = cur.offsetTop - menu.clientHeight / 2;
  cur.focus({ preventScroll: true });
  const outside = (e) => { if (!menu.contains(e.target)) { close(); if (anchor.contains(e.target)) anchor.dataset.closedAt = String(Date.now()); } };
  // Scrolling the page closes it; scrolling the menu itself doesn't.
  const onScroll = (e) => { if (!menu.contains(e.target)) close(); };
  const key = (e) => {
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(); anchor.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    document.addEventListener('keydown', key, true);
  });
}
export function statusClass(v) {
  if (!v) return '';
  const c = statusColors.get(v) || defaultStatusColor(v);
  return c === 'none' ? '' : `st-${c}`;
}

export function poster(path, size = 'w92', cls = 'poster') {
  return path ? el('img', { class: cls, src: `${IMG}${size}${path}`, alt: '', loading: 'lazy' }) : el('div', { class: `${cls} blank` });
}
export function metaLine(s) {
  const bits = [years(s), s.format, s.network];
  if (!isMovie(s) && s.seasons) bits.push(`${s.seasons} season${s.seasons === 1 ? '' : 's'}`);
  if (s.epLength) bits.push(`${s.epLength} min`);
  const h = totalHours(s);
  if (h && !isMovie(s)) bits.push(`${fmtHours(h)} total`);
  return bits.filter(Boolean).join(' · ');
}
// Makes a whole card open `href` when tapped, except on the controls inside it (links, buttons, menus, fields),
// and not when the tap ends a text selection. Ctrl/Cmd-click opens it in a new tab.
const CONTROLS = 'a, button, select, input, textarea, label, summary, [role="button"]';
export function cardClick(href) {
  return (e) => {
    if (e.target.closest(CONTROLS)) return;
    if (String(window.getSelection && window.getSelection()).trim()) return;
    if (e.metaKey || e.ctrlKey) window.open(href, '_blank'); else go(href);
  };
}
// The favorite actors in a title, as a ♥ line. `t` is a show on the list or a TMDB title ({ type, id }).
// `skip`: a name to leave out (on an actor's own page every credit has them). Nothing when there are none.
export function favLine(t, { skip = null, cls = 'small', budget = 60 } = {}) {
  let names = (!t ? [] : t.tmdb ? favNamesFor(t) : t.type && t.id ? favNamesFor({ tmdb: t }) : []).filter((n) => n !== skip);
  if (!names.length) return null;
  // Each name links to that actor's page (they may not be in the cast list if their part was small).
  const link = (n) => { const a = state.actors.find((x) => x.name === n); return a && a.tmdbId ? el('a', { href: `#/actor/${a.tmdbId}` }, n) : n; };
  const join = (list) => list.flatMap((n, i) => [i ? ', ' : '', link(n)]);
  // Biggest parts first (most episodes, where known), then the line stops at about two lines of text (`budget`
  // characters) and the rest go behind "+N more". One-episode guest spots always go behind it once there are 5+ names.
  const key = t.tmdb ? `${t.tmdb.type}:${t.tmdb.id}` : `${t.type}:${t.id}`;
  const eps = actorEpisodes.get(key);
  if (eps) names = names.map((n, i) => [n, i]).sort((x, y) => (eps.get(y[0]) || 0) - (eps.get(x[0]) || 0) || x[1] - y[1]).map((x) => x[0]);
  const guest = (n) => names.length >= 5 && eps && eps.get(n) === 1;
  const main = [];
  let used = 0;
  for (const n of names) {
    if (guest(n)) continue;
    if (main.length && used + n.length + 2 > budget) break;
    main.push(n); used += n.length + 2;
  }
  const rest = names.filter((n) => !main.includes(n));
  const line = el('div', { class: `${cls} fav-line` }, '♥ ', ...join(main));
  if (rest.length) {
    const more = el('button', { class: 'linklike', type: 'button', title: 'Show the rest', onclick: (e) => {
      e.stopPropagation();
      more.replaceWith(...(main.length ? [', '] : []), ...join(rest));
      gap.remove();
    } }, `+${rest.length} more`);
    const gap = document.createTextNode(main.length ? ' ' : '');
    line.append(gap, more);
  }
  return line;
}
export function showCard(s) {
  const href = `#/show/${encodeURIComponent(s.id)}`;
  // A div, not a link, so the status menu inside it works; tapping anywhere else opens the show.
  return el('div', { class: 'show-card', onclick: cardClick(href) },
    poster(s.tmdb && s.tmdb.poster),
    el('div', { class: 'show-card-body' },
      el('div', { class: 'show-card-title' }, el('a', { href }, s.title), statusSelect(s)),
      el('div', { class: 'muted small' }, metaLine(s)),
      el('div', { class: 'small' }, [...s.genres, ...s.tags.slice(0, 4)].join(' · ')),
      favLine(s)));
}

// Compact version of showCard for scanning long lists: title and status, then year, format, genres and tags on one cut-off line.
export function showRow(s) {
  const href = `#/show/${encodeURIComponent(s.id)}`;
  const meta = [years(s), s.format, ...s.genres, ...s.tags].filter(Boolean).join(' · ');
  return el('div', { class: 'show-row', onclick: cardClick(href) },
    el('a', { class: 'show-row-title', href }, s.title), statusSelect(s),
    el('div', { class: 'show-row-meta muted small' }, meta),
    favLine(s, { cls: 'small show-row-meta', budget: 40 }));
}
export const DENSITY_KEY = 'watchlist:density';
export function getDensity() { try { return localStorage.getItem(DENSITY_KEY) === 'rows' ? 'rows' : 'cards'; } catch { return 'cards'; } }
export function setDensity(v) { try { localStorage.setItem(DENSITY_KEY, v); } catch { /* per-device nicety only */ } }

// ---------- Show page ----------
export const SELECTS = {
  status: () => statusMenuChoices(),
  want: () => uniq(['', ...WANT_ORDER, ...state.shows.map((s) => s.want)]),
  recommend: () => uniq(['', 'Top 50', 'Yes', ...state.shows.map((s) => s.recommend)]),
};

export function personTile(p, sub) {
  const fav = actorByTmdb(p.id);
  return el('div', { class: 'person clickable', onclick: cardClick(`#/actor/${p.id}`) },
    el('a', { href: `#/actor/${p.id}` }, poster(p.profile, 'w185', 'face')),
    el('div', { class: 'person-body' },
      el('a', { href: `#/actor/${p.id}`, class: 'person-name' }, p.name),
      sub ? el('div', { class: 'muted small' }, sub) : null),
    heartBtn(p, fav));
}
// A title's cast as person tiles, with each actor's other seen/famous titles under them ("Also in").
export function castGrid(sec, t) {
  const grid = el('div', { class: 'cast-grid' }, el('p', { class: 'muted' }, 'Loading cast…'));
  sec.append(grid);
  getCast(t).then((cast) => {
    const tiles = cast.map((c) => ({ person: c, tile: personTile(c, c.character + (c.episodes ? ` · ${c.episodes} ep` : '')) }));
    grid.replaceChildren(...tiles.map((x) => x.tile));
    if (!cast.length) grid.append(el('p', { class: 'muted' }, 'No cast listed on TMDB.'));
    else sec.querySelector('h2').after(wireAlsoIn(sec, tiles, t));
  }).catch((e) => grid.replaceChildren(el('p', { class: 'muted' }, e.message)));
}
export function heartBtn(p, fav) {
  return el('button', { class: `heart ${fav ? 'on' : ''}`, 'data-person': String(p.id), title: fav ? 'Remove from favorites' : 'Add to favorites', 'aria-pressed': String(!!fav),
    disabled: readOnly, onclick: (e) => { e.preventDefault(); toggleFavorite(p); } }, fav ? '♥' : '♡');
}

// Search TMDB and pick a match. type: 'tv' | 'movie' | 'multi'
// Options: extras(hit, refresh) returns nodes shown under a result (refresh re-draws that result);
// onQuery(query, type) runs after each new search; autoRun searches for `initial` straight away.
// Searches as you type (after a pause); a newer search wins over a slower older one.
export function tmdbPicker(initial, type, year, onPick, { extras, onQuery, autoRun = false } = {}) {
  const box = el('div', { class: 'tmdb-picker' });
  const input = el('input', { type: 'search', value: initial || '', placeholder: 'Search TMDB', 'aria-label': 'Search TMDB', autocomplete: 'off' });
  const typeSel = el('select', { 'aria-label': 'Type', onchange: () => { if (input.value.trim()) run(); } },
    [['multi', 'TV + movies'], ['tv', 'TV'], ['movie', 'Movies']].map(([v, l]) => el('option', { value: v, selected: v === type }, l)));
  const results = el('div', { class: 'tmdb-results', 'aria-live': 'polite' });
  const more = el('button', { class: 'btn small', type: 'button', hidden: true }, 'Show more');
  // Each result lives in a stable slot, so refresh (from a later Undo too) always redraws what's on screen.
  const renderHit = (h) => {
    const slot = el('div', { class: 'hit-slot' });
    const draw = () => slot.replaceChildren(tmdbHit(h, { onclick: () => onPick(h), extra: extras ? extras(h, draw) : null }));
    draw();
    return slot;
  };
  const { run } = pagedSearch({ results, more, renderItem: renderHit,
    fetchPage: (p) => ({ q: input.value.trim(), t: typeSel.value, p }),
    load: ({ q, t, p }) => searchTmdbPage(q, t, p),
    onFirstPage: ({ q, t }) => { if (onQuery) onQuery(q, t); } });
  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    if (input.value.trim().length >= 2) timer = setTimeout(() => run(), 350);
  });
  box.append(el('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); clearTimeout(timer); run(); } }, input, typeSel, el('button', { class: 'btn' }, 'Search')),
    results, el('div', { class: 'more-row' }, more));
  if (autoRun && input.value.trim()) run();
  return box;
}
// The shared part of a search box: a newer search wins over a slower older one, results replace or append,
// and "Show more" fetches the next page. fetchPage(page) returns the query (or a falsy q to clear);
// load(query) returns { hits, more }; renderItem(hit) draws one; onFirstPage(query) runs after page 1 arrives.
export function pagedSearch({ results, more, renderItem, fetchPage, load, onFirstPage, empty = 'No results.' }) {
  let seq = 0, page = 1;
  more.onclick = () => run(page + 1);
  async function run(p = 1) {
    const query = fetchPage(p);
    const my = ++seq;
    if (!query || !query.q) { results.replaceChildren(); more.hidden = true; return; }
    if (p === 1) { results.replaceChildren(el('p', { class: 'muted' }, 'Searching…')); more.hidden = true; }
    more.disabled = true;
    try {
      const r = await load(query);
      if (my !== seq) return; // a newer search started while this one was out
      page = p;
      const nodes = r.hits.map(renderItem).filter(Boolean);
      if (p === 1) results.replaceChildren(...nodes); else results.append(...nodes);
      if (p === 1 && !nodes.length && empty) results.append(el('p', { class: 'muted' }, empty));
      more.hidden = !r.more;
      if (p === 1 && onFirstPage) onFirstPage(query);
    } catch (e) {
      if (my !== seq) return;
      if (p === 1) results.replaceChildren(el('p', { class: 'muted' }, e.message)); else toast(e.message);
    }
    more.disabled = false;
  }
  return { run, cancel: () => { seq++; } };
}
// One TMDB search result. The card does the page's action (pick / link); "Details" opens the title's own page.
// `extra`: nodes for an actions row under the card (the Add page's + Add / Link / On your list).
export function tmdbHit(h, { onclick, picked = false, extra = null } = {}) {
  const original = h.original && norm(h.original) !== norm(h.title) ? h.original : null;
  const details = el('a', { class: 'hit-details small', href: titleHash(h) }, 'Details');
  return el('div', { class: `tmdb-hit-wrap${picked ? ' picked' : ''}${extra ? ' has-actions' : ''}` },
    el('button', { class: `tmdb-hit${picked ? ' picked' : ''}`, 'aria-pressed': picked ? 'true' : null, onclick },
      poster(h.poster), el('div', {}, el('b', {}, h.title), ` ${h.year || ''} · ${h.type === 'tv' ? 'TV' : 'Movie'}`,
        original ? el('div', { class: 'muted small' }, original) : null,
        favLine(h),
        el('div', { class: 'muted small clamp' }, h.overview))),
    extra ? el('div', { class: 'hit-actions' }, extra, details) : details);
}
export function titleHash(t, src) {
  const mine = listShowFor(t);
  if (mine) return `#/show/${encodeURIComponent(mine.id)}`;
  return `#/title/${t.type}-${t.id}${src ? `?src=${encodeURIComponent(src)}` : ''}`;
}
