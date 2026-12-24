// Plain text files: TXT, CSV, MD, LOG and JSON.

import { detect, detectCell, gridHeadings } from './detect.js';
import { BAR, findAll, redactText } from './match.js';
import { UserError } from './errors.js';

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

export function parseCsv(text) {
  const first = text.slice(0, text.search(/[\r\n]|$/));
  const comma = [',', ';', '\t', '|'].map((c) => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === comma) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export const suggestInGrid = (rows) => rows.flatMap((row, r) => row.flatMap((cell, c) =>
  /^-?\d{0,4}(?:[.,]\d+)?$/.test(cell) ? [] : detectCell(cell, gridHeadings(rows, r, c))));

function suggestInJson(value, key = '', out = []) {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) suggestInJson(v, Array.isArray(value) ? key : k, out);
  } else if (typeof value === 'string' || typeof value === 'number') {
    out.push(...detectCell(String(value), [key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')]));
  }
  return out;
}

export async function openText(bytes, { ext }) {
  if (bytes.length > 20e6) throw new UserError('This text file is over 20 MB. Split it first.');
  const text = decode(bytes);
  if (text.includes('\u0000')) throw new UserError('This doesn’t look like a text file.');
  let blocks, suggestions = detect(text), json = false;
  if (ext === 'csv') {
    const rows = parseCsv(text);
    blocks = [{ kind: 'table', rows }];
    suggestions.push(...suggestInGrid(rows));
  } else {
    blocks = text.split(/\r\n|\r|\n/).map((line) => ({ kind: 'line', text: line }));
    if (ext === 'json') {
      try { suggestions.push(...suggestInJson(JSON.parse(text))); json = true; } catch { /* treat it as plain text */ }
    }
  }
  return {
    kind: 'text', blocks, suggestions, hidden: [], notes: [],
    async save({ items }) {
      let out = redactText(text, items);
      if (json) out = out.replace(new RegExp(`([:[,]\\s*)-?${BAR}(?=\\s*[,}\\]])`, 'g'), `$1"${BAR}"`);
      if (findAll(out, items).length) throw new UserError('Some private text could still be read, so nothing was saved.');
      return new TextEncoder().encode(out);
    },
    close() {},
  };
}
