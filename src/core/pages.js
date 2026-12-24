// Shared by everything shown as pages (PDFs and pictures).

import { rectsInLayer, suggestInLayer } from './lines.js';

export const suggestInPages = (pages) => pages.flatMap((page) => page.layers.flatMap(suggestInLayer));

/** Boxes to cover on a page: every match of the chosen values, plus the ones the user drew. */
export function boxesOn(page, items, drawn = []) {
  const found = page.layers.flatMap((layer) => rectsInLayer(layer, items));
  return [...found, ...drawn.map((box) => ({ box, item: null }))];
}
