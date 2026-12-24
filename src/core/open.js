import { openPdf } from './pdf.js';
import { openImage } from './image.js';
import { openOffice } from './office.js';
import { openText } from './text.js';
import { UserError } from './errors.js';

const OPENERS = {
  pdf: openPdf, jpg: openImage, jpeg: openImage, png: openImage, webp: openImage,
  docx: openOffice, xlsx: openOffice, pptx: openOffice,
  txt: openText, csv: openText, md: openText, log: openText, json: openText,
};
const ADVICE = {
  doc: 'Old Word files aren’t supported. Save it as .docx first.',
  xls: 'Old Excel files aren’t supported. Save it as .xlsx first.',
  ppt: 'Old PowerPoint files aren’t supported. Save it as .pptx first.',
  docm: 'Files with macros aren’t supported. Save it as .docx first.',
  xlsm: 'Files with macros aren’t supported. Save it as .xlsx first.',
  heic: 'iPhone HEIC photos aren’t supported yet. Save it as JPG first.',
  zip: 'Unpack the zip first, then add the files inside it.',
};

export const isSupported = (name) => extOf(name) in OPENERS;
const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');

export async function openFile(bytes, name, options) {
  const ext = extOf(name);
  const open = OPENERS[ext];
  if (!open) throw new UserError(ADVICE[ext] ?? 'This kind of file isn’t supported.');
  if (!bytes.length) throw new UserError('This file is empty.');
  return open(bytes, { ...options, ext });
}
