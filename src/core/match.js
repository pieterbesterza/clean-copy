// Finds and replaces known private values in text.
// Every value the user agrees to hide is hidden everywhere it occurs, whatever spacing it is written with.

export const BAR = '██████'; // fixed length, so the bar doesn't reveal how long the value was

const GAP = String.raw`[\s\-.()/]{0,3}`;
const DIGIT_RUN = new RegExp(String.raw`[+(]{0,2}\d(?:${GAP}\d)*`, 'g');
const WORD = /[\p{L}\p{N}]+/gu;

/** Odd spaces and hyphens become plain ones. Length never changes, so positions stay valid. */
export const plain = (text) => text.replace(/[\u00a0\u2000-\u200a\u202f\u3000]/g, ' ').replace(/[\u2010-\u2015\u2212]/g, '-');

const digitsOf = (s) => s.replace(/\D/g, '');
const isNumeric = (value) => /^[\d\s\-.()/+]+$/.test(value) && digitsOf(value).length >= 4;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Two spellings of the same value ("082 555 0100", "+27825550100") share one key. */
export function keyOf({ type, value }) {
  const digits = digitsOf(value);
  if (type === 'phone' && digits.length >= 9) return 'phone:' + digits.slice(-9);
  if (isNumeric(value)) return 'n:' + digits;
  return 't:' + plain(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

function wordRegex(value) {
  const text = plain(value).trim();
  const word = String.raw`[\p{L}\p{N}]`;
  const before = new RegExp(`^${word}`, 'u').test(text) ? `(?<!${word})` : '';
  const after = new RegExp(`${word}$`, 'u').test(text) ? `(?!${word})` : '';
  return new RegExp(before + text.split(/\s+/).map(escape).join(String.raw`\s+`) + after, 'giuy');
}

// Lists can hold thousands of values, so look words and numbers up instead of trying every value everywhere.
const compiled = new WeakMap();
function compile(items) {
  if (compiled.has(items)) return compiled.get(items);
  const index = { numbers: new Map(), lengths: new Set(), phones: new Map(), words: new Map(), other: [] };
  for (const item of items) {
    // A value over several lines is hidden line by line, because each line is its own piece of the file.
    for (const part of item.value.split(/[\r\n]+/)) {
      const value = part.trim();
      if (!value || (part !== item.value && value.length < 2)) continue;
      const key = keyOf({ type: item.type, value });
      if (key.startsWith('phone:')) index.phones.set(key.slice(6), item);
      else if (key.startsWith('n:')) { index.numbers.set(key.slice(2), item); index.lengths.add(key.length - 2); }
      else {
        const entry = { item, regex: wordRegex(value) };
        const first = /^[\p{L}\p{N}]+/u.exec(plain(value))?.[0].toLowerCase();
        if (!first) index.other.push({ ...entry, regex: new RegExp(entry.regex.source, 'giu') });
        else if (index.words.has(first)) index.words.get(first).push(entry);
        else index.words.set(first, [entry]);
      }
    }
  }
  index.lengthList = [...index.lengths].sort((a, b) => b - a);
  compiled.set(items, index);
  return index;
}

/** All places in `text` where any of `items` occurs: [{ start, end, item }] sorted by start. */
export function findAll(text, items) {
  const hits = [];
  if (!text || !items.length) return hits;
  const source = plain(text);
  const index = compile(items);

  if (index.numbers.size || index.phones.size) {
    for (const run of source.matchAll(DIGIT_RUN)) {
      const at = [];
      let digits = '';
      for (let i = 0; i < run[0].length; i++) {
        const c = run[0][i];
        if (c >= '0' && c <= '9') { digits += c; at.push(run.index + i); }
      }
      for (let i = 0; i < at.length; i++) {
        if (i && at[i] === at[i - 1] + 1) continue; // inside a number
        const ends = (n) => i + n <= at.length && !(i + n < at.length && at[i + n] === at[i + n - 1] + 1);
        for (const n of index.lengthList) {
          const item = ends(n) && index.numbers.get(digits.slice(i, i + n));
          if (item) { hits.push({ start: at[i], end: at[i + n - 1] + 1, item }); break; }
        }
        if (!index.phones.size) continue;
        for (let n = 14; n >= 9; n--) {
          const item = ends(n) && index.phones.get(digits.slice(i + n - 9, i + n));
          if (!item) continue;
          let start = at[i];
          while (start > 0 && /[+(]/.test(source[start - 1])) start--;
          hits.push({ start, end: at[i + n - 1] + 1, item });
          break;
        }
      }
    }
  }
  if (index.words.size) {
    for (const word of source.matchAll(WORD)) {
      for (const { item, regex } of index.words.get(word[0].toLowerCase()) ?? []) {
        regex.lastIndex = word.index;
        const m = regex.exec(source);
        if (m) hits.push({ start: m.index, end: m.index + m[0].length, item });
      }
    }
  }
  for (const { item, regex } of index.other) {
    for (const m of source.matchAll(regex)) hits.push({ start: m.index, end: m.index + m[0].length, item });
  }
  return hits.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** Overlapping hits joined into plain [start, end] ranges. */
export function mergeRanges(hits) {
  const out = [];
  for (const { start, end } of hits) {
    const prev = out[out.length - 1];
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else out.push([start, end]);
  }
  return out;
}

export function redactText(text, items, bar = BAR) {
  let out = '', at = 0;
  for (const [start, end] of mergeRanges(findAll(text, items))) {
    out += text.slice(at, start) + bar;
    at = end;
  }
  return at ? out + text.slice(at) : text;
}
