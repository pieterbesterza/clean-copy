// Word, Excel and PowerPoint files.
// A file is a zip of linked parts. Only parts reachable through the short list of links below are copied to the
// clean file. Everything else (comments, authors, embedded files, macros, caches) is left behind.

import { detect } from './detect.js';
import { BAR, findAll, keyOf, mergeRanges, redactText } from './match.js';
import { readZip, stripPicture, writeZip } from './zip.js';
import { suggestInGrid } from './text.js';
import { UserError } from './errors.js';

const LINKS = new Set(`officeDocument styles stylesWithEffects theme themeOverride settings webSettings fontTable font numbering
  header footer footnotes endnotes image hyperlink chart chartEx chartStyle chartColorStyle chartUserShapes
  diagramData diagramLayout diagramQuickStyle diagramColors diagramDrawing
  worksheet chartsheet sharedStrings drawing table slide slideLayout slideMaster presProps viewProps tableStyles`.split(/\s+/));

const DROPPED = { // worth telling the user about
  comments: 'Comments', commentsExtended: 'Comments', threadedComment: 'Comments', commentAuthors: 'Comments', people: 'Names of people who commented',
  person: 'Names of people who commented', package: 'Embedded files', oleObject: 'Embedded files', aFChunk: 'Embedded files',
  notesSlide: 'Speaker notes', pivotTable: 'Pivot tables (their results stay)', pivotCacheDefinition: 'Copies of data behind pivot tables',
  externalLink: 'Links to other workbooks', connections: 'Database connections', printerSettings: 'Printer details',
  customXml: 'Hidden custom data', attachedTemplate: 'Template location', video: 'Video and sound', audio: 'Video and sound', media: 'Video and sound',
  glossaryDocument: 'Saved text snippets', control: 'Form controls', slicer: 'Slicers', timeline: 'Slicers',
};

const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML = 'http://www.w3.org/XML/1998/namespace';
const isRelNs = (ns) => !!ns && /\/officeDocument\/(?:2006\/)?relationships$/.test(ns);

// ---------- small XML helpers ----------

function parse(bytes) {
  const utf16 = bytes[0] === 0xff || bytes[0] === 0xfe;
  const text = new TextDecoder(utf16 ? (bytes[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8').decode(bytes);
  if (/<!DOCTYPE/i.test(text)) throw new UserError('This file has something unusual inside, so it wasn’t opened.');
  const dom = new DOMParser().parseFromString(text, 'application/xml');
  if (dom.getElementsByTagName('parsererror').length) throw new UserError('Part of this Office file is damaged.');
  return dom;
}
const print = (dom) => new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + new XMLSerializer().serializeToString(dom.documentElement));
const all = (node, ...names) => names.flatMap((n) => [...node.getElementsByTagNameNS('*', n)]);
const kids = (node, name) => [...node.children].filter((c) => !name || c.localName === name);
const kid = (node, name) => node && [...node.children].find((c) => c.localName === name);
const attr = (node, name) => { for (const a of node?.attributes ?? []) if (a.localName === name) return a.value; return null; };
const setAttr = (node, name, value) => { for (const a of node.attributes) if (a.localName === name) { a.value = value; return; } node.setAttribute(name, value); };
const dropAttr = (node, name) => { for (const a of [...node.attributes]) if (a.localName === name) node.removeAttributeNode(a); };
const unwrap = (node) => { while (node.firstChild) node.parentNode.insertBefore(node.firstChild, node); node.remove(); };
const isOn = (node) => !!node && !['0', 'false', 'off'].includes(attr(node, 'val'));
const inside = (node, name) => { for (let p = node.parentElement; p; p = p.parentElement) if (p.localName === name) return p; return null; };
/** Removes an element, and its list if that is now empty. */
function removeEntry(node) {
  const list = node.parentElement;
  node.remove();
  if (!list) return;
  if (!list.children.length && !list.textContent.trim() && /s$|Lst$|^ext$/.test(list.localName) && list.parentElement) removeEntry(list);
  else if (list.hasAttribute('count')) list.setAttribute('count', list.children.length);
}

const relsOf = (path) => path.replace(/([^/]*)$/, '_rels/$1.rels');
function resolve(from, target) {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const p of target.replace(/^\//, '').split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  return parts.join('/');
}

// ---------- opening: follow the links, leave the rest behind ----------

function openPackage(bytes, kind) {
  const files = readZip(bytes);
  const name = (path) => (path in files ? path : Object.keys(files).find((f) => f.toLowerCase() === path.toLowerCase()));
  const report = new Set();
  const parts = new Map(); // path -> { dom | data, type }
  const rels = new Map(); // path -> [{ id, type, target, external, path }]

  if (!files['[Content_Types].xml']) throw new UserError('This file is damaged or isn’t really an Office file.');
  const types = parse(files['[Content_Types].xml']);
  const overrides = new Map(all(types, 'Override').map((o) => [o.getAttribute('PartName').slice(1).toLowerCase(), o.getAttribute('ContentType')]));
  const defaults = new Map(all(types, 'Default').map((d) => [d.getAttribute('Extension').toLowerCase(), d.getAttribute('ContentType')]));
  const typeOf = (path) => overrides.get(path.toLowerCase()) ?? defaults.get(path.split('.').pop().toLowerCase()) ?? 'application/xml';

  const readRels = (path) => {
    const file = name(relsOf(path));
    if (!file) return [];
    return all(parse(files[file]), 'Relationship').map((r) => ({
      id: r.getAttribute('Id'), fullType: r.getAttribute('Type'), type: r.getAttribute('Type').split('/').pop(),
      target: r.getAttribute('Target'), external: r.getAttribute('TargetMode') === 'External',
    }));
  };
  const skip = new Set(); // hidden sheets and slides

  const visit = (path) => {
    if (parts.has(path)) return;
    const data = files[path];
    const type = typeOf(path);
    const xml = /xml$/i.test(type) && !/\.(?:png|jpe?g|gif|emf|wmf|svg)$/i.test(path);
    const part = { type, dom: xml ? parse(data) : null, data: xml ? null : stripPicture(data) };
    parts.set(path, part);
    const links = readRels(path);
    if (part.dom) hideHidden(path, part.dom, links);
    const kept = [];
    for (const link of links) {
      const target = link.external ? null : name(resolve(path, link.target));
      const allowed = LINKS.has(link.type) && (link.external ? link.type === 'hyperlink' && /^(?:https?|mailto|tel):/i.test(link.target)
        : link.type === 'hyperlink' ? link.target.startsWith('#') : target && !skip.has(target));
      if (allowed) { kept.push({ ...link, path: target }); if (target) visit(target); }
      else {
        if (DROPPED[link.type]) report.add(DROPPED[link.type]);
        if (part.dom) forget(part.dom, link.id);
      }
    }
    rels.set(path, kept);
  };

  const hideHidden = (path, dom, links) => {
    const byId = (id) => { const l = links.find((x) => x.id === id); return l && name(resolve(path, l.target)); };
    const relId = (node) => { for (const a of node.attributes) if (isRelNs(a.namespaceURI)) return a.value; return null; };
    if (kind === 'xlsx' && dom.documentElement.localName === 'workbook') {
      const hidden = all(dom, 'sheet').filter((s) => /hidden/i.test(s.getAttribute('state') ?? ''));
      for (const s of hidden) { const p = byId(relId(s)); if (p) skip.add(p); }
      if (hidden.length) report.add(count(hidden.length, 'hidden sheet'));
    }
    if (kind === 'pptx' && dom.documentElement.localName === 'presentation') {
      let n = 0;
      for (const s of all(dom, 'sldId')) {
        const p = isRelIdPresent(s) && byId(relId(s));
        if (p && files[p] && ['0', 'false'].includes(parse(files[p]).documentElement.getAttribute('show'))) { skip.add(p); n++; }
      }
      if (n) report.add(count(n, 'hidden slide'));
    }
  };

  const root = readRels('').find((r) => r.type === 'officeDocument');
  const main = root && name(resolve('', root.target));
  if (!main) throw new UserError('This file is damaged or isn’t really an Office file.');
  if (/macroEnabled/i.test(typeOf(main))) report.add('Macros');

  // Who made it. Read only to tell the user, never copied.
  for (const r of readRels('')) {
    const file = !r.external && name(resolve('', r.target));
    if (!file || !/core-properties|extended-properties|custom-properties/.test(r.type)) continue;
    const dom = parse(files[file]);
    const say = (label, el) => { const v = all(dom, el)[0]?.textContent.trim(); if (v && !/^(?:unknown|un-named)$/i.test(v)) report.add(`${label}: ${v}`); };
    say('Author', 'creator'); say('Last changed by', 'lastModifiedBy'); say('Company', 'Company'); say('Manager', 'Manager');
    if (r.type === 'custom-properties') report.add('Custom file properties');
  }
  visit(main);
  return { kind, main, parts, rels, report, defaults, root };
}

const isRelIdPresent = (node) => [...node.attributes].some((a) => isRelNs(a.namespaceURI));
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Takes out whatever pointed at a part that was left behind. */
function forget(dom, id) {
  for (const el of [...dom.getElementsByTagName('*')]) {
    if (!el.isConnected) continue;
    for (const a of [...el.attributes]) {
      if (a.value !== id || !isRelNs(a.namespaceURI)) continue;
      const name = el.localName;
      if (name === 'pageSetup' || (name === 'blip' && a.localName === 'link')) el.removeAttributeNode(a);
      else if (name === 'hyperlink' && /wordprocessingml/.test(el.namespaceURI)) unwrap(el);
      else if (name === 'oleObj') {
        // Keep the picture that stood in for the embedded file.
        const frame = inside(el, 'graphicFrame'), pic = all(el, 'pic')[0] ?? all(frame ?? el, 'pic')[0];
        if (frame && pic) frame.replaceWith(pic); else (frame ?? el).remove();
      } else if (name === 'media' && inside(el, 'ext')) removeEntry(inside(el, 'ext'));
      else if (name === 'snd' && inside(el, 'sndAc')) inside(el, 'sndAc').remove();
      else removeEntry(el);
      break;
    }
  }
}

// ---------- hidden content inside the parts ----------

function strip(pkg) {
  const { kind, parts, report } = pkg;
  if (kind === 'docx') stripWord(pkg);
  if (kind === 'xlsx') stripExcel(pkg);
  if (kind === 'pptx') stripPowerPoint(pkg);
  let pictures = 0, cropped = false;
  for (const [path, { dom }] of parts) {
    if (!dom) { if (/\.(?:png|jpe?g|gif|emf|wmf|svg|bmp|tiff?|webp)$/i.test(path)) pictures++; continue; }
    for (const el of all(dom, 'srcRect')) if (['l', 't', 'r', 'b'].some((s) => parseFloat(attr(el, s)) > 0)) cropped = true;
    for (const el of all(dom, 'cNvPr', 'docPr')) {
      if (!['1', 'true'].includes(el.getAttribute('hidden'))) continue;
      const shape = ['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor', 'drawing', 'sp', 'pic', 'graphicFrame', 'cxnSp', 'grpSp'].map((n) => inside(el, n)).find(Boolean);
      if (!shape) continue;
      shape.remove();
      all(dom, 'timing').forEach((t) => t.remove());
      report.add('Hidden objects');
    }
  }
  pkg.pictures = pictures; pkg.cropped = cropped;
}

function stripWord({ parts, report }) {
  const hiddenStyles = new Set();
  for (const { dom } of parts.values()) {
    if (dom?.documentElement.localName !== 'styles') continue;
    for (const style of all(dom, 'style')) if (isOn(kid(kid(style, 'rPr'), 'vanish'))) hiddenStyles.add(attr(style, 'styleId'));
  }
  for (const { dom } of parts.values()) {
    if (!dom) continue;
    // Tracked changes: keep the document as it reads now and forget how it got there.
    let changes = 0;
    for (const mark of all(dom, 'del')) {
      const holder = mark.parentElement?.localName;
      if (holder === 'trPr') { inside(mark, 'tr')?.remove(); changes++; }
      else if (holder === 'rPr' && mark.parentElement.parentElement?.localName === 'pPr') {
        const p = inside(mark, 'p'), next = p?.nextElementSibling;
        mark.remove(); changes++;
        if (next?.localName === 'p') {
          const first = kid(next, 'pPr')?.nextSibling ?? (kid(next, 'pPr') ? null : next.firstChild);
          for (const child of [...p.childNodes]) if (child.localName !== 'pPr') next.insertBefore(child, first);
          p.remove();
        }
      }
    }
    for (const el of all(dom, 'del', 'moveFrom')) { el.remove(); changes++; }
    for (const el of all(dom, 'ins', 'moveTo')) { if (/^(?:rPr|trPr|ctrlPr)$/.test(el.parentElement?.localName)) el.remove(); else unwrap(el); changes++; }
    for (const el of all(dom, 'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange', 'tblGridChange', 'trPrChange', 'tcPrChange', 'numberingChange',
      'cellIns', 'cellDel', 'cellMerge', 'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
      'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
      'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd')) { el.remove(); changes++; }
    for (const table of all(dom, 'tbl')) if (!all(table, 'tr').length) table.remove();
    if (changes) report.add('Tracked changes and deleted text');

    for (const el of all(dom, 'commentRangeStart', 'commentRangeEnd', 'commentReference', 'annotationRef', 'dataBinding')) el.remove();
    for (const el of all(dom, 'date')) dropAttr(el, 'fullDate');
    for (const run of all(dom, 'r')) {
      const style = kid(run, 'rPr');
      if (!style) continue;
      const own = kid(style, 'vanish');
      if (own ? !isOn(own) : !hiddenStyles.has(attr(kid(style, 'rStyle'), 'val')) && !hiddenStyles.has(attr(kid(kid(run.parentElement, 'pPr'), 'pStyle'), 'val'))) continue;
      const words = kids(run, 't').some((t) => t.textContent.trim());
      if (kid(run, 'fldChar')) kids(run).filter((c) => /^(?:t|instrText)$/.test(c.localName)).forEach((c) => c.remove());
      else run.remove();
      if (words) report.add('Hidden text');
    }
    if (dom.documentElement.localName === 'settings') {
      for (const el of all(dom, 'rsids', 'docVars', 'attachedTemplate', 'mailMerge', 'trackRevisions', 'docId', 'writeProtection', 'attachedSchema', 'saveThroughXslt')) el.remove();
    }
    for (const el of [dom.documentElement, ...dom.getElementsByTagName('*')]) {
      for (const a of [...el.attributes]) if (/^rsid|^(?:paraId|textId)$/.test(a.localName)) el.removeAttributeNode(a);
    }
  }
}

function stripPowerPoint({ parts, main }) {
  const { dom } = parts.get(main);
  const left = new Set(all(dom, 'sldId').filter(isRelIdPresent).map((s) => s.getAttribute('id')));
  for (const s of all(dom, 'sldId')) if (!isRelIdPresent(s) && !left.has(s.getAttribute('id'))) s.remove();
  for (const { dom: d } of parts.values()) if (d) for (const el of all(d, 'modifyVerifier', 'creationId')) if (el.localName === 'modifyVerifier') el.remove();
}

function stripExcel(pkg) {
  const { parts, rels, main } = pkg;
  const { dom } = parts.get(main);
  const book = dom.documentElement;
  // Excel writes the folder the file was saved in ("C:\Users\name\...") into the workbook.
  for (const el of all(dom, 'absPath')) (inside(el, 'AlternateContent') ?? el).remove();
  for (const el of all(dom, 'revisionPtr', 'fileSharing', 'fileRecoveryPr', 'customWorkbookViews', 'webPublishing', 'webPublishObjects', 'smartTagPr', 'smartTagTypes')) el.remove();

  // Sheets that were left behind are already gone from the list, so work out the new numbering from the original one.
  const original = pkg.originalSheets;
  const sheets = all(dom, 'sheet').filter((s) => s.parentElement.localName === 'sheets');
  pkg.gone = original.filter((n) => !sheets.some((s) => s.getAttribute('name') === n));
  if (pkg.gone.length) {
    for (const d of all(dom, 'definedName')) {
      const local = d.getAttribute('localSheetId');
      if (local === null) continue;
      const now = sheets.findIndex((s) => s.getAttribute('name') === original[+local]);
      if (now < 0) removeEntry(d); else d.setAttribute('localSheetId', now);
    }
    for (const v of all(dom, 'workbookView')) { dropAttr(v, 'activeTab'); dropAttr(v, 'firstSheet'); }
  }
  pkg.sheets = sheets.map((s) => {
    const id = [...s.attributes].find((a) => isRelNs(a.namespaceURI))?.value;
    return { node: s, name: s.getAttribute('name'), path: rels.get(main).find((r) => r.id === id)?.path };
  });
  pkg.strings = [...parts.values()].find((p) => p.dom?.documentElement.localName === 'sst')?.dom ?? null;
  pkg.date1904 = ['1', 'true'].includes(kid(book, 'workbookPr')?.getAttribute('date1904'));
  pkg.dateStyles = dateStyles([...parts.values()].find((p) => p.dom?.documentElement.localName === 'styleSheet')?.dom);
  for (const { dom: d } of parts.values()) {
    if (d?.documentElement.localName !== 'worksheet') continue;
    for (const c of all(d, 'c')) { c.removeAttribute('cm'); c.removeAttribute('vm'); }
    for (const el of all(d, 'customSheetViews', 'phoneticPr', 'webPublishItems', 'smartTags', 'customProperties')) el.remove();
  }
  // One table holds the text of every sheet, including the sheets that are gone. Empty what nothing uses.
  if (pkg.strings) {
    const used = new Set();
    for (const { dom: d } of parts.values()) if (d?.documentElement.localName === 'worksheet') for (const c of all(d, 'c')) if (c.getAttribute('t') === 's') used.add(+kid(c, 'v')?.textContent);
    kids(pkg.strings.documentElement, 'si').forEach((si, i) => {
      if (used.has(i)) return;
      si.replaceChildren(si.ownerDocument.createElementNS(si.namespaceURI, si.prefix ? `${si.prefix}:t` : 't'));
    });
  }
  const linked = [...parts.values()].some((p) => p.dom && all(p.dom, 'f', 'definedName').some((f) => /\[\d+\]/.test(f.textContent)));
  if (pkg.gone.length || linked) freezeFormulas(pkg, linked);
}

/** Formulas that need something no longer in the file become their last result. */
function freezeFormulas(pkg, linked = false) {
  const mentions = (text) => (linked && /\[\d+\]/.test(text)) || pkg.gone.some((n) => text.includes(n) || text.includes(n.replace(/'/g, "''")));
  for (const { dom } of pkg.parts.values()) {
    if (!dom) continue;
    const root = dom.documentElement.localName;
    if (root === 'worksheet') {
      for (const c of all(dom, 'c')) {
        const f = kid(c, 'f');
        if (!f) continue;
        if (!kid(c, 'v') && !kid(c, 'is')) pkg.noResult = true;
        f.remove(); pkg.frozen = true;
      }
      for (const rule of all(dom, 'cfRule', 'dataValidation', 'ext')) if (rule.isConnected && mentions(rule.textContent)) removeEntry(rule);
      for (const link of all(dom, 'hyperlink')) if (mentions(link.getAttribute('location') ?? '')) removeEntry(link);
    } else if (root === 'table') {
      for (const el of all(dom, 'calculatedColumnFormula', 'totalsRowFormula')) el.remove();
      for (const col of all(dom, 'tableColumn')) col.removeAttribute('totalsRowFunction');
    } else if (root === 'workbook') {
      for (const d of all(dom, 'definedName')) if (mentions(d.textContent)) removeEntry(d);
    } else if (root === 'chartSpace') {
      for (const f of all(dom, 'f')) if (mentions(f.textContent)) f.textContent = '#REF!';
    }
  }
}

function dateStyles(dom) {
  const out = new Set();
  if (!dom) return out;
  const custom = new Map(all(dom, 'numFmt').map((n) => [+n.getAttribute('numFmtId'), n.getAttribute('formatCode')]));
  kids(kid(dom.documentElement, 'cellXfs') ?? dom.createElement('x')).forEach((xf, i) => {
    const id = +xf.getAttribute('numFmtId');
    const code = custom.get(id)?.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
    if ((id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58) || (code && /[yd]/i.test(code))) out.add(i);
  });
  return out;
}

// ---------- the text in a part ----------

const LEAVES = new Set(['v', 'f', 'formula', 'formula1', 'formula2', 'definedName', 'oddHeader', 'oddFooter', 'evenHeader', 'evenFooter', 'firstHeader', 'firstFooter', 'sqref', 'pt']);
const LABELS = new Set(['descr', 'title', 'alt', 'tooltip', 'display', 'string', 'prompt', 'promptTitle', 'error', 'errorTitle', 'displayText', 'userName', 'errorTitle', 'tag', 'location', 'action']);
const VALUED = new Set(['alias', 'tag', 'default', 'statusText', 'helpText', 'listEntry', 'result', 'documentProtection']);
const NAMED = new Set(['docPr', 'cNvPr', 'bookmarkStart', 'cSld', 'custShow', 'section']);

const textSegment = (el) => ({ text: el.textContent, set(value) { el.textContent = value; if (/^\s|\s$/.test(value)) el.setAttributeNS(XML, 'xml:space', 'preserve'); } });

/** Groups of text that read as one piece. "0825" and "550100" in two differently styled runs are one group. */
function textGroups(dom, { fallback = true, labels = true } = {}) {
  const groups = [];
  const sheet = dom.documentElement.localName === 'worksheet';
  const walk = (el, group) => {
    const name = el.localName;
    if (!fallback && name === 'Fallback') return;
    if (sheet && name === 'c') return; // cells are handled with their number formats
    if (labels) {
      for (const a of el.attributes) {
        const wanted = LABELS.has(a.localName) || (a.localName === 'val' && VALUED.has(name)) || (a.localName === 'name' && NAMED.has(name))
          || (a.localName === 'value' && name === 'listItem') || (a.localName === 'anchor' && name === 'hyperlink') || (a.localName === 'name' && name === 'sheet');
        if (wanted && a.value) groups.push(Object.assign([{ text: a.value, set(v) { a.value = v; } }], { label: a.localName }));
      }
    }
    if (name === 'p' || name === 'si' || name === 'is' || name === 'rPh') groups.push((group = Object.assign([], { el, codes: [] })));
    const parent = el.parentElement?.localName;
    if (name === 't' || name === 'delText') (group ?? newGroup()).push(textSegment(el));
    else if (name === 'instrText' || name === 'delInstrText') {
      if (group) { if (!group.codes.length) groups.push(group.codes); group.codes.push(textSegment(el)); } else newGroup().push(textSegment(el));
    } else if (group && ((parent === 'r' && /^(?:tab|br|cr|ptab)$/.test(name)) || (parent === 'p' && name === 'br'))) group.push({ text: name === 'br' ? '\n' : '\t', set() {} });
    else if (group && parent === 'r' && name === 'noBreakHyphen') group.push({ text: '-', set: (v) => { if (v !== '-') el.remove(); } });
    else if (!el.children.length && (LEAVES.has(name) || name === 'text') && el.textContent) newGroup().push(textSegment(el));
    for (const child of [...el.children]) walk(child, group);
  };
  const newGroup = () => { const g = Object.assign([], { codes: [] }); groups.push(g); return g; };
  walk(dom.documentElement, null);
  return groups;
}
const joined = (group) => group.map((s) => s.text).join('');

/** Hides matches in a group, however its text is split up. Returns true if anything changed. */
function redactGroup(group, items, bar = BAR) {
  const text = joined(group);
  const ranges = mergeRanges(findAll(text, items));
  if (!ranges.length) return false;
  let at = 0;
  for (const segment of group) {
    const from = at, to = (at += segment.text.length);
    let out = '', i = from;
    for (const [start, end] of ranges) {
      if (end <= from || start >= to) continue;
      out += text.slice(i, Math.max(i, start));
      if (start >= from) out += bar;
      i = Math.min(end, to);
    }
    if (i !== from || out) { out += text.slice(i, to); if (out !== segment.text) segment.set(out); }
  }
  return true;
}

// ---------- Excel cells ----------

const dayText = (serial, date1904) => {
  const days = Math.floor(serial) + (date1904 ? 1462 : 0);
  return new Date(Date.UTC(1899, 11, 30) + days * 864e5).toISOString().slice(0, 10);
};
const numberText = (raw) => {
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n)) return raw;
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return BigInt(n).toString();
  return String(+n.toPrecision(15));
};

function cellText(cell, pkg, strings) {
  const type = cell.getAttribute('t') ?? 'n';
  if (type === 'inlineStr') return kid(cell, 'is') ? stringText(kid(cell, 'is')) : '';
  const raw = kid(cell, 'v')?.textContent ?? '';
  if (type === 's') return strings[+raw] ?? '';
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
  if (type === 'd') return raw.slice(0, 10);
  if (type !== 'n' || !raw) return raw;
  const n = Number(raw);
  if (pkg.dateStyles.has(+cell.getAttribute('s')) && n > 0 && n < 2958466) return dayText(n, pkg.date1904);
  return numberText(raw);
}
const stringText = (si) => all(si, 't').filter((t) => !inside(t, 'rPh')).map((t) => t.textContent).join('');
const column = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function readSheet(pkg, dom, strings) {
  const rows = [], numbers = [], hidden = new Set();
  let last = -1;
  for (const row of all(dom, 'row')) {
    const r = row.hasAttribute('r') ? +row.getAttribute('r') - 1 : last + 1;
    last = r;
    const cells = [];
    let next = 0;
    for (const c of kids(row, 'c')) {
      const at = c.hasAttribute('r') ? column(c.getAttribute('r')) : next;
      next = at + 1;
      if (at < 16384) cells[at] = cellText(c, pkg, strings);
    }
    if (!cells.length) continue;
    for (let i = 0; i < cells.length; i++) cells[i] ??= '';
    if (['1', 'true'].includes(row.getAttribute('hidden'))) hidden.add(rows.length);
    rows.push(cells); numbers.push(r + 1);
  }
  const hiddenCols = all(dom, 'col').some((c) => ['1', 'true'].includes(c.getAttribute('hidden')) && +c.getAttribute('min') <= Math.max(0, ...rows.map((r) => r.length)));
  return { rows, numbers, hidden, hiddenCols };
}

const stringsOf = (pkg) => (pkg.strings ? kids(pkg.strings.documentElement, 'si').map(stringText) : []);

function redactExcel(pkg, items) {
  // Sheet names first, because other parts mention them.
  const taken = new Set(pkg.sheets.map((s) => s.name.toLowerCase()));
  let renamed = false, touched = false;
  for (const sheet of pkg.sheets) {
    if (!findAll(sheet.name, items).length) continue;
    let name = redactText(sheet.name, items, 'Hidden').slice(0, 28), n = 1;
    const plainName = name;
    while (taken.has(name.toLowerCase())) name = `${plainName} ${++n}`;
    taken.add(name.toLowerCase());
    pkg.gone.push(sheet.name);
    sheet.node.setAttribute('name', name); sheet.name = name; renamed = touched = true;
  }
  const strings = stringsOf(pkg);
  const redactedSheets = [];
  for (const sheet of pkg.sheets) {
    const dom = pkg.parts.get(sheet.path)?.dom;
    if (!dom || dom.documentElement.localName !== 'worksheet') continue;
    for (const c of all(dom, 'c')) {
      const type = c.getAttribute('t') ?? 'n';
      const formula = kid(c, 'f');
      if (formula && findAll(formula.textContent, items).length) touched = true;
      const text = cellText(c, pkg, strings);
      if (!text || !findAll(text, items).length) continue;
      touched = true;
      if (type === 's') continue; // the shared text itself is changed below
      const clean = redactText(text, items);
      kids(c).forEach((k) => { if (k.localName !== 'f') k.remove(); });
      c.setAttribute('t', 'str');
      c.appendChild(dom.createElementNS(c.namespaceURI, c.prefix ? `${c.prefix}:v` : 'v')).textContent = clean;
    }
    redactedSheets.push([sheet, dom]);
  }
  // Lookups and sums would give wrong answers once values are hidden, so keep the results instead.
  if (touched) freezeFormulas(pkg);
  if (renamed) for (const d of all(pkg.parts.get(pkg.main).dom, 'definedName')) if (pkg.gone.some((n) => d.textContent.includes(n.replace(/'/g, "''")))) removeEntry(d);
  for (const d of all(pkg.parts.get(pkg.main).dom, 'definedName')) if (findAll(d.getAttribute('name') ?? '', items).length) removeEntry(d);
  return () => matchTableHeadings(pkg, redactedSheets);
}

/** Excel refuses a table whose column names differ from the cells above it, or repeat. */
function matchTableHeadings(pkg, sheets) {
  const strings = stringsOf(pkg);
  for (const [sheet, dom] of sheets) {
    for (const link of pkg.rels.get(sheet.path) ?? []) {
      if (link.type !== 'table') continue;
      const table = pkg.parts.get(link.path).dom;
      if (table.documentElement.getAttribute('headerRowCount') === '0') continue;
      const [from] = table.documentElement.getAttribute('ref').split(':');
      const row = from.replace(/\D/g, ''), first = column(from);
      const cells = new Map(all(dom, 'c').filter((c) => c.getAttribute('r')?.replace(/\D/g, '') === row).map((c) => [column(c.getAttribute('r')), c]));
      const used = new Set();
      all(table, 'tableColumn').forEach((col, i) => {
        const cell = cells.get(first + i);
        const text = cell && cellText(cell, pkg, strings);
        if (!text || !text.includes(BAR)) { used.add(col.getAttribute('name').toLowerCase()); return; }
        let name = text, n = 1;
        while (used.has(name.toLowerCase())) name = `${text} ${++n}`;
        used.add(name.toLowerCase());
        col.setAttribute('name', name.replace(/\n/g, '_x000a_'));
        if (name === text) return;
        kids(cell).forEach((k) => k.remove());
        cell.setAttribute('t', 'str');
        cell.appendChild(dom.createElementNS(cell.namespaceURI, 'v')).textContent = name;
      });
    }
  }
}

// ---------- preview and suggestions ----------

function blocksOf(pkg) {
  const { kind, parts, rels, main } = pkg;
  const blocks = [];
  const paragraphs = (dom) => {
    const table = (tbl) => ({
      kind: 'table',
      rows: kids(tbl, 'tr').map((tr) => all(tr, 'tc').filter((tc) => inside(tc, 'tr') === tr)
        .map((tc) => textGroups({ documentElement: tc }, { fallback: false, labels: false }).filter((g) => g.el?.localName === 'p').map(joined).join('\n'))),
    });
    const walk = (el) => {
      if (el.localName === 'Fallback') return;
      if (el.localName === 'tbl') { blocks.push(table(el)); return; }
      if (el.localName === 'p') {
        const own = textGroups({ documentElement: el }, { fallback: false, labels: false }).filter((g) => g.el?.localName === 'p');
        const style = attr(kid(kid(el, 'pPr'), 'pStyle'), 'val') ?? '';
        const heading = /^(?:heading|kop|title)/i.test(style) || /^(?:ctrTitle|title)$/.test(attr(all(inside(el, 'sp') ?? el, 'ph')[0], 'type') ?? '');
        own.forEach((g, i) => { const text = joined(g); if (text.trim()) blocks.push({ kind: heading && !i ? 'heading' : 'p', text }); });
        return;
      }
      for (const child of el.children) walk(child);
    };
    walk(dom.documentElement);
  };
  const section = (title, fill) => { const at = blocks.length; blocks.push({ kind: 'section', text: title }); fill(); if (blocks.length === at + 1) blocks.pop(); };
  const loose = (dom) => { for (const g of textGroups(dom, { fallback: false, labels: false })) { const text = joined(g); if (/\p{L}|\d{4}/u.test(text)) blocks.push({ kind: 'p', text }); } };
  const done = new Set([main]);
  const extras = () => {
    section('Charts, labels and other text', () => {
      for (const [path, { dom }] of parts) {
        if (!dom) continue;
        const root = dom.documentElement.localName;
        if (!done.has(path) && !/^(?:styles|styleSheet|theme|themeOverride|fonts|settings|webSettings|numbering|sst|sldLayout|sldMaster|presentationPr|viewPr|tblStyleLst|colorsDef|styleDef|layoutDef|chartStyle|colorStyle|table|workbook|worksheet)$/.test(root)) loose(dom);
        if (/^(?:styles|styleSheet|theme|themeOverride|fonts|sst|sldLayout|sldMaster|styleDef|colorsDef|layoutDef)$/.test(root)) continue;
        for (const g of textGroups(dom, { fallback: false })) if (g.label && /^(?:descr|title|tooltip|alt|tag|val|value|displayText|prompt|error)$/.test(g.label) && /\p{L}{3}/u.test(joined(g))) blocks.push({ kind: 'p', text: joined(g) });
        for (const r of rels.get(path) ?? []) if (r.external && !/^https?:\/\/(?:schemas|www\.w3)/.test(r.target)) blocks.push({ kind: 'p', text: r.target });
      }
    });
  };

  if (kind === 'docx') {
    const named = (root, title) => {
      for (const [path, { dom }] of parts) if (dom?.documentElement.localName === root) { done.add(path); section(title, () => paragraphs(dom)); }
    };
    named('hdr', 'Header');
    paragraphs(parts.get(main).dom);
    named('footnotes', 'Footnotes'); named('endnotes', 'Endnotes'); named('ftr', 'Footer');
  } else if (kind === 'pptx') {
    const ids = all(parts.get(main).dom, 'sldId').filter(isRelIdPresent).map((s) => [...s.attributes].find((a) => isRelNs(a.namespaceURI)).value);
    ids.forEach((id, i) => {
      const path = rels.get(main).find((r) => r.id === id)?.path;
      if (!path) return;
      done.add(path);
      section(`Slide ${i + 1}`, () => paragraphs(parts.get(path).dom));
    });
    for (const [path, { dom }] of parts) if (/^sld(?:Layout|Master)$/.test(dom?.documentElement.localName)) done.add(path);
  } else {
    const strings = stringsOf(pkg);
    for (const sheet of pkg.sheets) {
      const dom = parts.get(sheet.path)?.dom;
      if (dom?.documentElement.localName !== 'worksheet') continue;
      done.add(sheet.path);
      const data = readSheet(pkg, dom, strings);
      if (data.hidden.size || data.hiddenCols) pkg.hiddenRows = true;
      blocks.push({ kind: 'section', text: sheet.name, sheet: true });
      if (data.rows.length) blocks.push({ kind: 'table', rows: data.rows, numbers: data.numbers, hidden: data.hidden });
      for (const g of textGroups(dom, { labels: false })) if (g[0] && /&/.test(joined(g))) blocks.push({ kind: 'p', text: joined(g).replace(/&(?:[LCRPNDTAFZG]|"[^"]*"|\d+)/g, ' ').trim() });
    }
  }
  extras();
  return blocks;
}

// ---------- saving ----------

function build(pkg) {
  const files = {};
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const relXml = (links) => new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${RELS}">${links.map((l) =>
    `<Relationship Id="${esc(l.id)}" Type="${esc(l.fullType)}" Target="${esc(l.target)}"${l.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`);
  const extensions = new Set(['rels', 'xml', ...[...pkg.parts.keys()].map((p) => p.split('.').pop().toLowerCase())]);
  const defaults = new Map([['rels', 'application/vnd.openxmlformats-package.relationships+xml'], ['xml', 'application/xml'], ...pkg.defaults]);
  files['[Content_Types].xml'] = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + [...defaults].filter(([e]) => extensions.has(e)).map(([e, t]) => `<Default Extension="${esc(e)}" ContentType="${esc(t)}"/>`).join('')
    + [...pkg.parts].filter(([p, { type }]) => defaults.get(p.split('.').pop().toLowerCase()) !== type)
      .map(([p, { type }]) => `<Override PartName="/${esc(p)}" ContentType="${esc(type.replace(/vnd\.ms-(word|excel|powerpoint)\.(document|sheet|presentation)\.macroEnabled\.main/, (_, app, what) =>
        `vnd.openxmlformats-officedocument.${{ word: 'wordprocessingml', excel: 'spreadsheetml', powerpoint: 'presentationml' }[app]}.${what}.main`))}"/>`).join('') + '</Types>');
  files['_rels/.rels'] = relXml([{ ...pkg.root, id: 'rId1' }]);
  for (const [path, { dom, data }] of pkg.parts) {
    files[path] = dom ? print(dom) : data;
    const links = pkg.rels.get(path);
    if (links?.length) files[relsOf(path)] = relXml(links);
  }
  return writeZip(files);
}

function prepare(bytes, kind) {
  const pkg = openPackage(bytes, kind);
  if (kind === 'xlsx') {
    // openPackage has already dropped hidden sheets, so read the full list again for the numbering.
    const files = readZip(bytes);
    pkg.originalSheets = all(parse(files[pkg.main]), 'sheet').map((s) => s.getAttribute('name'));
  }
  strip(pkg);
  return pkg;
}

const targetText = (target) => { try { return decodeURIComponent(target); } catch { return target; } };

function redactPackage(pkg, items) {
  const finish = pkg.kind === 'xlsx' ? redactExcel(pkg, items) : null;
  for (const [path, { dom }] of pkg.parts) {
    const links = pkg.rels.get(path) ?? [];
    for (const link of links.filter((l) => l.external && findAll(targetText(l.target), items).length)) {
      links.splice(links.indexOf(link), 1);
      if (dom) forget(dom, link.id);
    }
    if (dom) for (const g of textGroups(dom)) redactGroup(g, items, g.label === 'name' || g.label === 'anchor' ? 'Hidden' : BAR);
  }
  finish?.();
}

/** Reads the finished file from scratch. Returns true when none of the values can be found in it. */
function isClean(bytes, kind, items) {
  const pkg = prepare(bytes, kind);
  const found = (text) => findAll(text, items).length > 0;
  // Second opinion that knows nothing about Office: the raw text of every part.
  const long = items.filter((i) => keyOf(i).replace(/^\w+:/, '').length >= 7);
  for (const [name, data] of Object.entries(readZip(bytes))) {
    if (/\.(?:xml|rels|svg|vml)$/i.test(name)) {
      const raw = new TextDecoder().decode(data).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&quot;/g, '"');
      if (long.length && (findAll(raw, long).length || findAll(raw.replace(/<[^>]*>/g, ''), long.filter((i) => i.value.length >= 9 && /\D/.test(i.value))).length)) return false;
    }
  }
  if (kind === 'xlsx') {
    const strings = stringsOf(pkg);
    if (strings.some(found)) return false;
    for (const { path } of pkg.sheets) {
      const dom = pkg.parts.get(path)?.dom;
      if (dom && all(dom, 'c').some((c) => found(cellText(c, pkg, strings)) || found(kid(c, 'f')?.textContent ?? ''))) return false;
    }
  }
  return ![...pkg.parts.values()].some(({ dom }) => dom && textGroups(dom).some((g) => found(joined(g))));
}

export async function openOffice(bytes, { ext }) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new UserError('This file is locked with a password. Open it in Office, remove the password, save it and try again.');
  const pkg = prepare(bytes, ext);
  const blocks = blocksOf(pkg);
  const text = blocks.map((b) => (b.kind === 'table' ? b.rows.map((r) => r.join('   ')).join('\n') : b.text)).join('\n');
  const suggestions = [...detect(text), ...blocks.filter((b) => b.kind === 'table').flatMap((b) => suggestInGrid(b.rows))];

  const notes = [];
  if (pkg.pictures) notes.push(`${count(pkg.pictures, 'picture')} in this file ${pkg.pictures === 1 ? 'wasn’t' : 'weren’t'} checked. If a picture shows something private, save the file as a PDF and clean that instead.`);
  if (pkg.cropped) notes.push('A cropped picture still holds the part that was cropped away.');
  if (pkg.hiddenRows) notes.push('There are hidden rows or columns. They’re shown here and stay in the clean copy.');
  if (pkg.frozen) notes.push('Formulas become their results, because hidden sheets or other workbooks they used are gone.');
  else if (ext === 'xlsx' && [...pkg.parts.values()].some((p) => p.dom?.documentElement.localName === 'worksheet' && all(p.dom, 'f').length)) {
    notes.push('If anything in the cells is hidden, formulas become their results.');
  }
  if (pkg.noResult) notes.push('Some formulas had no saved result and will be empty.');
  const hidden = [...pkg.report];
  hidden.push('File history and program details');

  return {
    kind: 'text', blocks, suggestions, hidden, notes, simplified: true,
    async save({ items }) {
      const fresh = prepare(bytes, ext);
      redactPackage(fresh, items);
      const out = build(fresh);
      if (!isClean(out, ext, items)) throw new UserError('Some private text could still be found in the clean copy, so it wasn’t saved. Save the file as a PDF and clean that instead.');
      return out;
    },
    close() {},
  };
}
