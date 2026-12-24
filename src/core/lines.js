// Turns positioned characters (from a PDF or from reading a picture) into text,
// and remembers which character came from where so matches can be covered exactly.

import { detect, detectCell } from './detect.js';
import { findAll } from './match.js';

/**
 * chars: [{ s, u, v, len, size, angle, box: [x0, y0, x1, y1] }]
 *   u / v: start of the character along and across its writing direction; box: page position, y down.
 */
export function buildLayer(chars, { loose = false } = {}) {
  const byAngle = new Map();
  for (const c of chars) {
    const list = byAngle.get(c.angle);
    if (list) list.push(c); else byAngle.set(c.angle, [c]);
  }
  let text = '';
  const map = [];
  const lines = [];
  const put = (s, c = null) => { for (const unit of s.split('')) { text += unit; map.push(c); } };

  for (const group of byAngle.values()) {
    group.sort((a, b) => a.v - b.v || a.u - b.u);
    const rows = [];
    for (const c of group) {
      // Only recent rows can match, because the characters arrive sorted by v.
      let row = null;
      for (let i = rows.length - 1; i >= 0 && i >= rows.length - 4; i--) {
        if (Math.abs(rows[i].v - c.v) < 0.4 * Math.min(rows[i].size, c.size)) { row = rows[i]; break; }
      }
      if (!row) rows.push((row = { v: c.v, size: c.size, chars: [] }));
      row.chars.push(c);
    }
    for (const row of rows) {
      row.chars.sort((a, b) => a.u - b.u);
      const cells = [];
      let prev = null, spaced = false, cell = null;
      for (const c of row.chars) {
        if (!c.s.trim()) { spaced = true; continue; }
        // The same letter drawn twice to look bold.
        if (prev && prev.s === c.s && Math.abs(prev.u - c.u) < 0.25 * c.len) { grow(prev.box, c.box); continue; }
        const gap = prev ? c.u - (prev.u + prev.len) : 0;
        if (!cell || gap > 1.3 * c.size) {
          if (cell) { cell.end = text.length; put('   '); }
          cells.push((cell = { start: text.length, end: 0, u0: c.u, u1: 0 }));
        } else if (gap > 0.22 * c.size || (spaced && gap > 0.05 * c.size)) put(' ');
        put(c.s, c);
        cell.u1 = c.u + c.len;
        prev = c; spaced = false;
      }
      if (cell) { cell.end = text.length; lines.push(cells); put('\n'); }
    }
  }
  return { text, map, lines, loose };
}

const grow = (a, b) => {
  a[0] = Math.min(a[0], b[0]); a[1] = Math.min(a[1], b[1]);
  a[2] = Math.max(a[2], b[2]); a[3] = Math.max(a[3], b[3]);
};

export function suggestInLayer({ text, lines, loose }) {
  const found = detect(text, { loose });
  // Tables: use the nearest wordy cell above that overlaps the column.
  lines.forEach((cells, i) => {
    for (const cell of cells) {
      const value = text.slice(cell.start, cell.end);
      if (!/\d{4}|^\p{Lu}/u.test(value)) continue;
      const headings = [];
      for (let j = i - 1; j >= 0 && j >= i - 25 && headings.length < 2; j--) {
        const above = lines[j].find((o) => o.u0 < cell.u1 && o.u1 > cell.u0);
        const label = above && text.slice(above.start, above.end);
        if (label && lines[j].length > 1 && /\p{L}{2}/u.test(label) && !/\d{3}/.test(label)) headings.push(label);
      }
      if (headings.length) found.push(...detectCell(value, headings, { loose }));
    }
  });
  return found;
}

/** Page rectangles covering every match: [{ box, item }] */
export function rectsInLayer(layer, items) {
  const rects = [];
  for (const { start, end, item } of findAll(layer.text, items)) {
    let current = null;
    const seen = new Set();
    for (let i = start; i < end; i++) {
      const c = layer.map[i];
      if (!c || seen.has(c.box)) continue;
      seen.add(c.box);
      const straight = c.angle % 90 === 0;
      if (current && straight && current.angle === c.angle && Math.abs(current.v - c.v) < 0.5 * c.size) grow(current.box, c.box);
      else rects.push((current = { box: [...c.box], item, angle: c.angle, v: c.v }));
    }
  }
  return rects;
}
