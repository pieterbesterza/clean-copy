// Pictures: read the text in them, black out the private parts and save fresh pixels without any camera data.

import exifr from 'exifr';
import { buildLayer } from './lines.js';
import { readCanvas } from './ocr.js';
import { blackOut, canvasBytes, makeCanvas, release } from './canvas.js';
import { boxesOn, suggestInPages } from './pages.js';
import { UserError } from './errors.js';

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export async function openImage(bytes, { ext, onProgress = () => {} }) {
  const mime = MIME[ext];
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: mime }), { imageOrientation: 'from-image' });
  } catch {
    throw new UserError('This picture is damaged or in a format the app can’t open.');
  }
  const { width, height } = bitmap;
  if (width * height > 120e6 || Math.max(width, height) > 16000) throw new UserError('This picture is too large. Make it smaller first.');

  onProgress('Reading the picture', 0.3);
  const longest = Math.max(width, height);
  const scale = longest < 1600 ? Math.min(3, 1600 / longest) : Math.min(1, 3500 / longest);
  const small = makeCanvas(width * scale, height * scale);
  const ctx = small.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, small.width, small.height);
  ctx.drawImage(bitmap, 0, 0, small.width, small.height);
  const chars = (await readCanvas(small)).map((c) => ({
    ...c, u: c.u / scale, v: c.v / scale, len: c.len / scale, size: c.size / scale, box: c.box.map((k) => k / scale),
  }));
  release(small);

  const draw = async (k) => {
    const canvas = makeCanvas(width * k, height * k);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  };
  const pages = [{ width, height, layers: [buildLayer(chars, { loose: true })], draw }];

  const hidden = [];
  const meta = await exifr.parse(bytes, { gps: true, xmp: true, iptc: true, tiff: true, exif: true, mergeOutput: true }).catch(() => null);
  if (meta?.latitude !== undefined) hidden.push('Where the photo was taken (GPS)');
  if (meta?.Make || meta?.Model) hidden.push(`Camera or phone: ${[meta.Make, meta.Model].filter(Boolean).join(' ')}`);
  if (meta?.DateTimeOriginal || meta?.CreateDate || meta?.ModifyDate) hidden.push('Date and time it was taken');
  if (meta?.Artist || meta?.Copyright || meta?.creator) hidden.push('Owner’s name');
  if (!hidden.length) hidden.push('Any hidden camera data');

  return {
    kind: 'pages', pages, hidden, suggestions: suggestInPages(pages),
    notes: ['Reading pictures isn’t perfect. Check it, and drag a box over anything that was missed, like faces, signatures or QR codes.'],
    async save({ items, drawn = {} }) {
      const canvas = await draw(1);
      blackOut(canvas.getContext('2d'), boxesOn(pages[0], items, drawn[0]).map((b) => b.box), 1);
      const out = await canvasBytes(canvas, mime, mime === 'image/png' ? undefined : 0.92);
      release(canvas);
      if (mime !== 'image/png' && (await exifr.parse(out, true).catch(() => null))?.latitude !== undefined) {
        throw new UserError('The clean copy didn’t pass its final check, so it wasn’t saved.');
      }
      return out;
    },
    close: () => bitmap.close(),
  };
}
