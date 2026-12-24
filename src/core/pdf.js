// PDF: finds the exact place of every letter, then rebuilds each page as a picture with the private parts blacked out.
// Nothing from the original file is copied across, so hidden text, comments, attachments and metadata can't survive.

import * as pdfjs from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import { buildLayer } from './lines.js';
import { readCanvas } from './ocr.js';
import { blackOut, canvasBytes, makeCanvas, release } from './canvas.js';
import { boxesOn, suggestInPages } from './pages.js';
import { UserError } from './errors.js';

const { OPS, Util } = pdfjs;
const at = (path) => new URL(path, document.baseURI).href;
pdfjs.GlobalWorkerOptions.workerSrc = at('./pdf/pdf.worker.mjs');

const MAX_PAGES = 500;
const DPI = 200;

function load(bytes, password) {
  return pdfjs.getDocument({
    data: bytes.slice(), // pdf.js takes ownership of the buffer
    password,
    cMapUrl: at('./pdf/cmaps/'),
    standardFontDataUrl: at('./pdf/standard_fonts/'),
    wasmUrl: at('./pdf/wasm/'),
    iccUrl: at('./pdf/iccs/'),
    enableXfa: false,
    verbosity: 0,
  });
}

const fontOf = (page, id) => new Promise((resolve) => {
  try { page.commonObjs.get(id, resolve); } catch { resolve(null); }
  setTimeout(resolve, 5000, null);
});

/** Follows the page's drawing instructions and notes where each letter lands. */
async function readLetters(page, viewport) {
  const { fnArray, argsArray } = await page.getOperatorList();
  const fonts = new Map();
  for (let i = 0; i < fnArray.length; i++) {
    const id = fnArray[i] === OPS.setFont ? argsArray[i][0]
      : fnArray[i] === OPS.setGState ? argsArray[i][0].find(([k]) => k === 'Font')?.[1]?.[0] : null;
    if (id && !fonts.has(id)) fonts.set(id, await fontOf(page, id));
  }

  const chars = [];
  let imageArea = 0;
  const pageArea = viewport.width * viewport.height;
  const fresh = () => ({
    ctm: viewport.transform, font: null, size: 0, dir: 1, charSpace: 0, wordSpace: 0, hscale: 1, leading: 0, rise: 0, mode: 0,
    tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0,
  });
  let s = fresh();
  const stack = [];
  const save = () => stack.push({ ...s });
  const restore = () => { if (stack.length) s = stack.pop(); };
  const move = (x, y) => { s.x = s.lineX += x; s.y = s.lineY += y; };
  const setFont = (id, size) => { s.font = fonts.get(id); s.size = Math.abs(size); s.dir = size < 0 ? -1 : 1; };

  const show = (glyphs) => {
    const { font, size, dir } = s;
    if (!font || !size) return;
    const unit = (font.fontMatrix?.[0] || 0.001) * size;
    const vertical = !!font.vertical;
    const hscale = s.hscale * dir;
    const m = Util.transform(Util.transform(s.ctm, s.tm), [hscale, 0, 0, dir, s.x, s.y + s.rise]);
    let em = size;
    if (font.isType3Font) for (const g of glyphs) if (g?.width) em = Math.max(em, 1.6 * Math.abs(g.width * unit));
    const point = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const along = vertical ? [-m[2], -m[3]] : [m[0], m[1]];
    const stretch = Math.hypot(...along) || 1;
    const dx = along[0] / stretch, dy = along[1] / stretch;
    const angle = (Math.round((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 360;
    const height = em * (vertical ? Math.hypot(m[0], m[1]) : Math.hypot(m[2], m[3]));
    let pos = 0;
    for (const g of glyphs) {
      if (typeof g === 'number') { pos += ((vertical ? 1 : -1) * g * size) / 1000; continue; }
      if (!g) continue;
      const spacing = (g.isSpace ? s.wordSpace : 0) + s.charSpace;
      const w = vertical ? Math.abs(g.vmetric?.[0] ?? 1000) * unit : g.width * unit;
      const text = (g.unicode || '').normalize('NFKC');
      if (text) {
        const corners = vertical
          ? [[-em * 0.55, -pos], [em * 0.55, -pos], [-em * 0.55, -pos - w], [em * 0.55, -pos - w]]
          : [[pos, -em * 0.27], [pos + w, -em * 0.27], [pos, em * 0.93], [pos + w, em * 0.93]];
        const pts = corners.map(([x, y]) => point(x, y));
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const [px, py] = vertical ? point(0, -pos) : point(pos, 0);
        const pad = height * 0.03;
        chars.push({
          s: text === '\u00ad' ? '-' : text,
          u: px * dx + py * dy, v: -px * dy + py * dx, len: w * stretch, size: height, angle, hidden: s.mode === 3,
          box: [Math.min(...xs) - pad, Math.min(...ys), Math.max(...xs) + pad, Math.max(...ys)],
        });
      }
      pos += vertical ? w + spacing * dir : w + spacing * dir;
    }
    if (vertical) s.y -= pos; else s.x += pos * hscale;
  };

  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: save(); break;
      case OPS.restore: restore(); break;
      case OPS.transform: s.ctm = Util.transform(s.ctm, a); break;
      case OPS.paintFormXObjectBegin: save(); if (a[0]) s.ctm = Util.transform(s.ctm, a[0]); break;
      case OPS.beginGroup: save(); break; // the group's own matrix arrives with its form object
      case OPS.paintFormXObjectEnd: case OPS.endGroup: restore(); break;
      case OPS.beginAnnotation:
        stack.length = 0; s = fresh(); save();
        s.ctm = Util.transform(Util.transform(s.ctm, a[2]), a[3]);
        break;
      case OPS.endAnnotation: s = fresh(); break;
      case OPS.beginText: s.tm = [1, 0, 0, 1, 0, 0]; s.x = s.y = s.lineX = s.lineY = 0; break;
      case OPS.setCharSpacing: s.charSpace = a[0]; break;
      case OPS.setWordSpacing: s.wordSpace = a[0]; break;
      case OPS.setHScale: s.hscale = a[0] / 100; break;
      case OPS.setLeading: s.leading = -a[0]; break;
      case OPS.setFont: setFont(a[0], a[1]); break;
      case OPS.setGState: { const f = a[0].find(([k]) => k === 'Font'); if (f) setFont(...f[1]); break; }
      case OPS.setTextRenderingMode: s.mode = a[0]; break;
      case OPS.setTextRise: s.rise = a[0]; break;
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: s.leading = a[1]; move(a[0], a[1]); break;
      case OPS.setTextMatrix: s.tm = a.length === 6 ? a : a[0]; s.x = s.y = s.lineX = s.lineY = 0; break;
      case OPS.nextLine: move(0, s.leading); break;
      case OPS.showText: case OPS.showSpacedText: show(a[0]); break;
      case OPS.nextLineShowText: move(0, s.leading); show(a[0]); break;
      case OPS.nextLineSetSpacingShowText: s.wordSpace = a[0]; s.charSpace = a[1]; move(0, s.leading); show(a[2]); break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat: case OPS.paintInlineImageXObjectGroup: case OPS.paintImageMaskXObjectGroup:
      case OPS.paintImageMaskXObjectRepeat:
        imageArea += Math.min(1, Math.abs(s.ctm[0] * s.ctm[3] - s.ctm[1] * s.ctm[2]) / pageArea); break;
    }
  }
  return { chars, imageArea };
}

async function draw(page, scale) {
  const viewport = page.getViewport({ scale });
  const canvas = makeCanvas(viewport.width, viewport.height);
  await page.render({ canvas, viewport, background: '#fff' }).promise;
  return canvas;
}

const scaleFor = (viewport, dpi) => Math.min(dpi / 72, 7000 / Math.max(viewport.width, viewport.height), Math.sqrt(30e6 / (viewport.width * viewport.height)));

export async function openPdf(bytes, { password, onProgress = () => {} } = {}) {
  let pdf;
  try {
    pdf = await load(bytes, password).promise;
  } catch (error) {
    if (error?.name === 'PasswordException') throw new UserError(password ? 'That password didn’t work.' : 'This PDF is locked with a password.', 'password');
    throw new UserError('This PDF is damaged or isn’t really a PDF.');
  }
  if (pdf.numPages > MAX_PAGES) throw new UserError(`This PDF has ${pdf.numPages} pages. The most this app can clean is ${MAX_PAGES}. Split it first.`);

  const pages = [];
  let read = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    onProgress(pdf.numPages > 1 ? `Checking page ${n} of ${pdf.numPages}` : 'Checking the page', (n - 1) / pdf.numPages);
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const { chars, imageArea } = await readLetters(page, viewport);
    const layers = [buildLayer(chars.map((c) => ({ ...c, box: [...c.box] })))];
    const visible = chars.filter((c) => !c.hidden && c.s.trim());
    if (visible.length < 30 || imageArea > 0.2) {
      const scale = scaleFor(viewport, 220);
      const canvas = await draw(page, scale);
      const inside = (x, y) => visible.some(({ box }) => x > box[0] && x < box[2] && y > box[1] && y < box[3]);
      const words = await readCanvas(canvas);
      release(canvas);
      const extra = words.map((c) => ({ ...c, u: c.u / scale, v: c.v / scale, len: c.len / scale, size: c.size / scale, box: c.box.map((k) => k / scale) }))
        .filter((c) => !inside((c.box[0] + c.box[2]) / 2, (c.box[1] + c.box[3]) / 2));
      if (extra.length) { layers.push(buildLayer(extra, { loose: true })); read++; }
    }
    pages.push({ width: viewport.width, height: viewport.height, layers, draw: (scale) => draw(page, scale) });
    page.cleanup();
  }

  const hidden = [];
  const { info = {} } = await pdf.getMetadata().catch(() => ({}));
  if (info.Author) hidden.push(`Author: ${info.Author}`);
  if (info.Title) hidden.push(`Title: ${info.Title}`);
  if (info.Creator || info.Producer) hidden.push('The program that made it');
  if (info.CreationDate || info.ModDate) hidden.push('Dates it was made and changed');
  const attachments = await pdf.getAttachments().catch(() => null);
  if (attachments) hidden.push('Attached files');
  hidden.push('Text and comments behind the page');

  const notes = ['Each page becomes a picture, so text in the clean copy can’t be selected or searched.'];
  if (read) notes.push('Some of this PDF is a scan. Reading scans isn’t perfect, so check each page.');
  if (password) notes.push('The clean copy won’t have a password.');

  return {
    kind: 'pages', pages, hidden, notes, suggestions: suggestInPages(pages),
    async save({ items, drawn = {}, onProgress: tell = () => {} }) {
      const out = await PDFDocument.create({ updateMetadata: false });
      for (let i = 0; i < pages.length; i++) {
        tell(pages.length > 1 ? `Saving page ${i + 1} of ${pages.length}` : 'Saving', i / pages.length);
        const page = pages[i];
        const scale = scaleFor(page, DPI);
        const canvas = await page.draw(scale);
        blackOut(canvas.getContext('2d'), boxesOn(page, items, drawn[i]).map((b) => b.box), scale);
        const image = await out.embedJpg(await canvasBytes(canvas, 'image/jpeg', 0.88));
        release(canvas);
        out.addPage([page.width, page.height]).drawImage(image, { x: 0, y: 0, width: page.width, height: page.height });
      }
      const result = await out.save();
      await verify(result, pages.length);
      return result;
    },
    close: () => pdf.loadingTask.destroy(),
  };
}

/** Opens the finished file again and makes sure only pictures are in it. */
async function verify(bytes, count) {
  const pdf = await load(bytes).promise;
  try {
    let clean = pdf.numPages === count && !(await pdf.getAttachments());
    for (let n = 1; clean && n <= count; n++) {
      const page = await pdf.getPage(n);
      clean = !(await page.getTextContent()).items.length && !(await page.getAnnotations()).length;
    }
    if (!clean) throw new UserError('The clean copy didn’t pass its final check, so it wasn’t saved.');
  } finally {
    pdf.loadingTask.destroy();
  }
}
