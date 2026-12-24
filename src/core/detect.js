// Suggests private information in plain text. Suggestions are never perfect: the user reviews them before saving.

import { plain } from './match.js';

export const TYPES = {
  id: 'ID and passport numbers',
  bank: 'Bank accounts and cards',
  tax: 'Tax numbers',
  secret: 'Passwords and keys',
  phone: 'Phone numbers',
  email: 'Email addresses',
  address: 'Addresses',
  birth: 'Dates of birth',
  name: 'Names',
  custom: 'Added by you',
};

const digitsOf = (s) => s.replace(/\D/g, '');

export function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = +digits[digits.length - 1 - i];
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

function saId(raw, loose) {
  const d = digitsOf(raw);
  if (d.length !== 13) return false;
  const month = +d.slice(2, 4), day = +d.slice(4, 6);
  if (month < 1 || month > 12 || day < 1 || day > 31 || +d[10] > 2) return false;
  return loose || luhn(d);
}

function card(raw, loose) {
  const d = digitsOf(raw);
  const shape =
    (d.length === 16 && /^(?:4|5[0-8]|6|2[2-7]|35)/.test(d)) ||
    (d.length === 15 && /^3[47]/.test(d)) ||
    (d.length === 14 && /^3[068]/.test(d)) ||
    (d.length === 19 && /^(?:4|6)/.test(d));
  return shape && !/^(\d)\1+$/.test(d) && (loose || luhn(d));
}

function iban(raw) {
  const s = raw.replace(/\s/g, '').toUpperCase();
  if (s.length < 15 || s.length > 34) return false;
  const moved = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55);
  let rest = 0;
  for (const c of moved) rest = (rest * 10 + +c) % 97;
  return rest === 1;
}

const between = (min, max) => (s) => { const n = digitsOf(s).length; return n >= min && n <= max; };
const isDate = (s) => /^(?:19|20)\d\d[-/. ]\d{1,2}[-/. ]\d{1,2}$/.test(s) || /^\d{1,2}[-/. ]\d{1,2}[-/. ](?:19|20)\d\d$/.test(s);

const DATE = String.raw`(?:\d{4}[-/. ]\d{1,2}[-/. ]\d{1,2}|\d{1,2}[-/. ]\d{1,2}[-/. ]\d{2,4}|\d{1,2} \p{L}{3,9}\.?,? \d{4}|\p{L}{3,9} \d{1,2},? \d{4})`;
const STREET = 'Street|St|Road|Rd|Avenue|Ave|Drive|Dr|Lane|Ln|Crescent|Cres|Close|Way|Boulevard|Blvd|Place|Court|Terrace|Straat|Weg|Laan|Rylaan|Singel';
const TOWN = String.raw`(?:,[ \t]*\p{Lu}[\p{L}' -]{2,28}){0,3}(?:,?[ \t]+\d{4,5}(?!\d))?`;
const PERSON = String.raw`\p{Lu}[\p{L}'’-]+(?:[ \t]+\p{Lu}[\p{L}'’.-]*){0,3}`;

// Order matters: an earlier rule claims its text first. Group 1, when present, is the private part.
const RULES = [
  ['secret', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['secret', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_\w{50,}|\bsk[-_][A-Za-z0-9_-]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAIza[\w-]{35}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g],
  ['email', /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu],
  ['bank', /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, iban],
  ['id', /(?<!\d)\d{6}[ -]?\d{4}[ -]?\d{2}[ -]?\d(?!\d)|(?<!\d)\d{6}[ -]?\d{4}[ -]?\d{3}(?!\d)/g, saId],
  ['bank', /(?<!\d)\d(?:[ -]?\d){13,18}(?!\d)/g, card],
  ['bank', /(?:\b(?:account|acct?|a\/c|rekening|rek)\b)\.?[ \t]*(?:\b(?:number|num|nommer|no|nr)\b|#)?\.?[ \t]*(?:\([^)\n]{0,24}\))?[ \t]*[:#-]?\s{0,24}(\d(?:[ -]?\d){5,15})(?!\d)/gi, (s) => !isDate(s)],
  ['tax', /\b(?:income[ \t]+tax|tax|tin|inkomstebelasting|belasting)\b[ \t]*(?:\b(?:reference|ref|verwysings?)\b)?\.?[ \t]*(?:\b(?:number|nommer|no|nr)\b|#)?\.?[ \t]*[:#-]?\s{0,24}(\d(?:[ -]?\d){8,10})(?!\d)/gi, between(9, 11)],
  ['id', /\b(?:passport|paspoort)\b[^\d\n]{0,24}?[:#\s]\s{0,12}([A-Z]{0,2}\d{6,9})\b/gi],
  ['id', /\b(?:identity|id|identiteits?)\b[ \t]*(?:\b(?:number|nommer|no|nr)\b|#)\.?[ \t]*[:#-]?\s{0,24}(\d(?:[ -]?\d){5,14})(?!\d)/gi],
  ['id', /(?<![\d-])(?!000|666|9)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/g],
  ['id', /\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g],
  ['birth', new RegExp(String.raw`\b(?:date[ \t]+of[ \t]+birth|birth[ \t]*date|d\.?o\.?b|born(?:[ \t]+on)?|geboortedatum)\b\.?[ \t]*[:#-]?\s{0,24}(${DATE})`, 'giu')],
  ['secret', /\b(?:password|passwd|passcode|pwd|wagwoord|pin(?:[ \t]*(?:code|number))?|otp|secret|api[ _-]?key|access[ _-]?token)\b[ \t]*(?:is\b[ \t]*|[:=][ \t]*)["']?([^\s"',;]{4,})/gi],
  ['phone', /(?<![\d+])\(?(?:\+27|0027|27(?=[ -]?[1-8]\d)|0(?=[1-8]))\)?[ .-]?(?:\(0\))?[ .-]?\d{2}\)?[ .-]?\d{3}[ .-]?\d{4}(?!\d)/g, (s) => /^\D*27/.test(s) && !/\+/.test(s) ? digitsOf(s).length === 11 : true],
  ['phone', /(?<!\d)(?:\+|\b00(?=[1-9]))\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,5}(?!\d)/g, between(9, 15)],
  ['phone', /(?<!\d)\(\d{3}\) ?\d{3}-\d{4}(?!\d)|(?<![\d-])\d{3}-\d{3}-\d{4}(?![\d-])/g],
  ['address', new RegExp(String.raw`(?<![\p{L}\p{N}])\d{1,5}[A-Za-z]?[ \t]+(?:\p{Lu}[\p{L}'’.-]*[ \t]+){1,4}(?:${STREET})\b\.?${TOWN}`, 'gu')],
  ['address', new RegExp(String.raw`(?<!\p{L})\p{Lu}\p{Ll}+(?:straat|weg|laan|singel)[ \t]+\d{1,5}[A-Za-z]?\b${TOWN}`, 'gu')],
  ['address', new RegExp(String.raw`\b(?:P\.?[ \t]?O\.?[ \t]?Box|Private[ \t]+Bag|Posbus|Privaatsak)[ \t]+[A-Z]?\d{1,6}\b${TOWN}`, 'gu')],
  ['name', new RegExp(String.raw`(?:^|[^\p{L}])(?:[Ff]ull [Nn]ames?|[Ff]irst [Nn]ames?|[Ll]ast [Nn]ame|[Ss]urname|SURNAME|[Ff]orenames?|[Aa]ccount [Hh]older|[Cc]ardholder|[Nn]aam|[Vv]an|[Nn]ames?|NAMES?)[ \t]*:[ \t]*(${PERSON})`, 'gu')],
  ['name', new RegExp(String.raw`(?<![\p{L}\d])(?:Mr|Mrs|Ms|Miss|Dr|Prof|Adv|Mnr|Mev|Mej|(?:MR|MRS|MS|MISS|DR|PROF|MNR|MEV|MEJ)(?=\.?[ \t]+\p{Lu}[\p{Lu} \t.'’-]+(?!\p{Ll}))(?!\.?[ \t]+(?:WORD|EXCEL|OFFICE|TEAMS|ACCESS|DOS)))\.?[ \t]+((?:\p{Lu}\.?[ \t]?){0,4}[ \t]*${PERSON})`, 'gu')],
  // Labels above the value, as printed on ID cards and forms.
  ['name', new RegExp(String.raw`(?:^|\n)[ \t]*(?:Surname|SURNAME|Names|NAMES|Forenames|FORENAMES|First [Nn]ames?|Full [Nn]ames?)[ \t]*:?[ \t]*\n[ \t]*(${PERSON})(?=[ \t]*(?:\n|$))`, 'gu')],
];

/**
 * @param {string} source
 * @param {{ loose?: boolean }} [options] loose: skip checksums, for text read from pictures where a digit may be wrong
 * @returns {{ type: string, value: string, start: number, end: number }[]}
 */
export function detect(source, { loose = false } = {}) {
  const text = plain(source);
  const found = [];
  const taken = new Uint8Array(text.length);
  for (const [type, regex, valid] of RULES) {
    regex.lastIndex = 0;
    for (let m; (m = regex.exec(text)); ) {
      if (!m[0]) { regex.lastIndex++; continue; }
      const value = m[1] ?? m[0];
      const start = m[1] ? m.index + m[0].lastIndexOf(m[1]) : m.index;
      const end = start + value.length;
      if (valid && !valid(value, loose)) continue;
      if (type === 'name' && LABEL.test(value)) continue;
      if (taken.subarray(start, end).includes(1)) continue;
      taken.fill(1, start, end);
      found.push({ type, value: value.trim(), start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Words that are headings themselves, so never someone's name. */
const LABEL = /^(?:id|no|nr|number|nommer|date|address|email|e-?mail|cell|phone|tel|mobile|surname|first|last|full|name|names|title|gender|account|bank|branch|type|amount|total|status|role|company|city|country)(?![\p{L}\p{N}])/iu;
const PHONE_HEADER = /\b(?:cell|cellphone|phone|telephone|tel|mobile|whatsapp|selfoon|sel|foon|contact (?:no|nr|number))\b/i;
const NAME_HEADER = /^(?:first|last|full|middle|client|customer|employee|contact|patient|student|learner|member|tenant|account holder)[ _-]*(?:names?|person|holder)?$|^(?:names?|naam|surname|forenames?|names? (?:and|&) surname|name[ _]surname|van|voornaam)$/i;

/** A table cell, judged with the headings around it ("Account number" above "62000000000"). */
export function detectCell(text, headings = [], options) {
  if (!text.trim()) return [];
  const found = detect(text, options);
  const whole = (type) => found.push({ type, value: text.trim(), start: 0, end: text.length });
  for (const heading of headings) {
    const h = heading?.trim();
    if (!h || h.length > 60) continue;
    if (!found.length && NAME_HEADER.test(h)) {
      if (/^\p{L}[\p{L}\p{N}\s'’.,&-]{1,60}$/u.test(text.trim()) && !LABEL.test(text.trim())) whole('name');
      continue;
    }
    // Spreadsheets drop the first 0 of a phone number that was typed as a number.
    if (!found.length && PHONE_HEADER.test(h) && /^[1-8]\d{8}$/.test(text.trim())) whole('phone');
    const prefix = h.replace(/[\s:]+$/, '') + ': ';
    for (const f of detect(prefix + text, options)) {
      const start = f.start - prefix.length, end = f.end - prefix.length;
      if (start >= 0 && !found.some((g) => start < g.end && end > g.start)) found.push({ ...f, start, end });
    }
  }
  return found;
}

/** Heading candidates for a cell in a grid of strings: the text to its left and the first row of its column. */
export function gridHeadings(rows, r, c) {
  const wordy = (s) => s && /\p{L}{2}/u.test(s) && !/\d{4}/.test(s);
  const out = [];
  if (c > 0 && wordy(rows[r][c - 1])) out.push(rows[r][c - 1]);
  for (let i = 0; i < Math.min(r, 12); i++) if (wordy(rows[i]?.[c])) out.push(rows[i][c]);
  return out;
}
