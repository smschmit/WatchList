// Images from TMDB: a backdrop strip for every linked title, and the full-size viewer (also used for episode stills).
import { el } from './util.js';
import { getBackdrops, getAllImages } from './tmdb.js';
import { IMG } from './ui.js';

// Full-size view of one image, with arrows (buttons or keys) to move through the set it came from.
export function openViewer(list, i, caption) {
  const dlg = el('dialog', { class: 'image-viewer', 'aria-label': 'Image' });
  const img = el('img', { alt: '' });
  const cap = el('p', { class: 'small image-caption' });
  const show = (j) => {
    i = (j + list.length) % list.length;
    img.src = `${IMG}w1280${list[i].path}`;
    cap.textContent = [caption ? caption(list[i]) : '', list.length > 1 ? `${i + 1} of ${list.length}` : ''].filter(Boolean).join(' · ');
  };
  const nav = list.length > 1 ? [
    el('button', { class: 'viewer-nav prev', type: 'button', 'aria-label': 'Previous', onclick: (e) => { e.stopPropagation(); show(i - 1); } }, '‹'),
    el('button', { class: 'viewer-nav next', type: 'button', 'aria-label': 'Next', onclick: (e) => { e.stopPropagation(); show(i + 1); } }, '›'),
  ] : [];
  dlg.append(img, cap, ...nav, el('button', { class: 'viewer-close', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, '✕'));
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target === img) dlg.close(); });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(i - 1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); show(i + 1); }
  });
  dlg.addEventListener('close', () => dlg.remove());
  show(i);
  document.body.append(dlg);
  dlg.showModal();
}
export function thumb(list, i, size, cls, caption) {
  return el('button', { type: 'button', class: `thumb ${cls}`, 'aria-label': caption ? caption(list[i]) : 'Open image', onclick: () => openViewer(list, i, caption) },
    el('img', { src: `${IMG}${size}${list[i].path}`, alt: '', loading: 'lazy' }));
}

// A row of the title's main key art (backdrops with no text). Hidden if TMDB has none; onShow runs when it appears.
export function backdropStrip(t, onShow) {
  const strip = el('div', { class: 'backdrop-strip', hidden: true });
  getBackdrops(t).then((list) => {
    if (!list.length) return;
    strip.replaceChildren(...list.map((_, i) => thumb(list, i, 'w500', 'backdrop')));
    strip.hidden = false;
    if (onShow) onShow();
  }).catch(() => {});
  return strip;
}
// An Images card: the backdrop strip, then "More images" for every backdrop and poster TMDB has, loaded on request.
// warn: TV shows with spoilers off, where later-season art may show up.
export function backdropCard(t, { warn = false } = {}) {
  const sec = el('section', { class: 'card images' }, el('h2', {}, 'Images'));
  const more = el('div', { class: 'more-images' });
  const btn = el('button', { class: 'btn small', type: 'button', onclick: () => loadMore(t, more, btn) },
    warn ? 'More images (may show later seasons)' : 'More images');
  sec.append(backdropStrip(t), el('div', { class: 'more-row' }, btn), more);
  return sec;
}
function loadMore(t, box, btn) {
  btn.disabled = true;
  btn.textContent = 'Loading…';
  getAllImages(t).then((all) => {
    btn.parentElement.remove();
    const group = (label, list, size, cls) => {
      if (!list.length) return null;
      const grid = el('div', { class: `image-grid ${cls}` });
      const STEP = 24;
      let shown = 0;
      const rest = el('button', { class: 'btn small', type: 'button' });
      const draw = () => {
        const next = Math.min(list.length, shown + STEP);
        for (let i = shown; i < next; i++) grid.append(thumb(list, i, size, cls));
        shown = next;
        rest.hidden = shown >= list.length;
        rest.textContent = `Show ${Math.min(STEP, list.length - shown)} more of ${list.length - shown}`;
      };
      rest.onclick = draw;
      draw();
      return el('div', { class: 'image-group' }, el('h3', {}, `${label} · ${list.length}`), grid, rest);
    };
    const parts = [group('Backdrops', all.backdrops, 'w500', 'backdrop'), group('Posters', all.posters, 'w342', 'poster-thumb'),
      group('Logos', all.logos, 'w300', 'logo-thumb')].filter(Boolean);
    box.replaceChildren(...(parts.length ? parts : [el('p', { class: 'muted small' }, 'TMDB has no other images.')]));
  }).catch((e) => { btn.disabled = false; btn.textContent = 'More images'; box.replaceChildren(el('p', { class: 'muted small' }, e.message)); });
}

// The Images card on a show page: the backdrop strip. Episode stills live in the Episodes card (episodes.js).
export function imagesSection(s) {
  if (!s.tmdb || !s.tmdb.id) return null;
  return backdropCard(s.tmdb, { warn: s.tmdb.type === 'tv' && !s.spoilers });
}
