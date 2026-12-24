import { unzipSync, zipSync } from 'fflate';
import { UserError } from './errors.js';

const MAX_TOTAL = 500e6;

export function readZip(bytes) {
  let total = 0, count = 0;
  try {
    return unzipSync(bytes, {
      filter(file) {
        total += file.originalSize;
        if (++count > 20000 || total > MAX_TOTAL) throw new UserError('This file unpacks to something far too large, so it wasn’t opened.');
        return !file.name.endsWith('/');
      },
    });
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError('This file is damaged or isn’t really an Office file.');
  }
}

/** Fixed dates, so the zip doesn't record when each part was made. */
export function writeZip(parts) {
  const mtime = new Date(1980, 0, 1, 12);
  const packed = /\.(?:png|jpe?g|gif|webp)$/i;
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, data]) => [name, [data, { level: packed.test(name) ? 0 : 6, mtime }]])));
}

const join = (...chunks) => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
};
const ascii = (bytes, from, n) => String.fromCharCode(...bytes.subarray(from, from + n));

/** Removes camera data and notes from a JPEG or PNG without touching its pixels. */
export function stripPicture(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes);
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return stripPng(bytes);
  return bytes;
}

function stripJpeg(bytes) {
  const keep = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda) break;
    const size = 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
    const segment = bytes.subarray(i, i + size);
    const app = marker >= 0xe0 && marker <= 0xef;
    // Colour information stays: JFIF, ICC profile and Adobe's colour flag.
    if (!(app && ![0xe0, 0xe2, 0xee].includes(marker)) && marker !== 0xfe) keep.push(segment);
    else if (marker === 0xe1 && ascii(segment, 4, 4) === 'Exif') {
      const turn = orientation(segment.subarray(10));
      if (turn > 1) {
        // Only the "which way up" number survives, otherwise the picture would turn on its side.
        keep.push(new Uint8Array([0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]));
      }
    }
    i += size;
  }
  return join(...keep, bytes.subarray(i));
}

function orientation(tiff) {
  if (tiff.length < 14) return 1;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = tiff[0] === 0x49;
  try {
    const ifd = view.getUint32(4, little);
    for (let i = 0, n = view.getUint16(ifd, little); i < n; i++) {
      const entry = ifd + 2 + i * 12;
      if (view.getUint16(entry, little) === 0x112) { const v = view.getUint16(entry + 8, little); return v <= 8 ? v : 1; }
    }
  } catch { /* broken camera data: ignore it */ }
  return 1;
}

function stripPng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const keep = [bytes.subarray(0, 8)];
  for (let i = 8; i + 12 <= bytes.length; ) {
    const size = view.getUint32(i) + 12, type = ascii(bytes, i + 4, 4);
    if (!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(type)) keep.push(bytes.subarray(i, i + size));
    i += size;
    if (type === 'IEND') break; // drops anything hidden after the end of the picture
  }
  return join(...keep);
}
