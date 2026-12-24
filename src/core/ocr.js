// Reads text in pictures, on this computer, with the bundled Tesseract engine.

import Tesseract from 'tesseract.js';
import { makeCanvas } from './canvas.js';

const base = () => new URL('./ocr/', document.baseURI).href;
let engine = null;
let queue = Promise.resolve();

function start() {
  engine ??= Tesseract.createWorker('eng', 1, {
    workerPath: base() + 'worker.min.js',
    corePath: base() + 'core',
    langPath: base() + 'lang',
    workerBlobURL: false,
    cacheMethod: 'none',
    errorHandler: () => {},
  }).catch((error) => { engine = null; throw error; });
  return engine;
}

function turned(canvas, turns) {
  if (!turns) return canvas;
  const side = turns % 2;
  const out = makeCanvas(side ? canvas.height : canvas.width, side ? canvas.width : canvas.height);
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((turns * Math.PI) / 2);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/** A box on the turned picture, back on the original one. */
function unturn([x0, y0, x1, y1], turns, w, h) {
  if (turns === 1) return [y0, h - x1, y1, h - x0];
  if (turns === 2) return [w - x1, h - y1, w - x0, h - y0];
  if (turns === 3) return [w - y1, x0, w - y0, x1];
  return [x0, y0, x1, y1];
}

async function pass(canvas, turns) {
  const worker = await start();
  const { data } = await worker.recognize(turned(canvas, turns), {}, { text: false, blocks: true });
  const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  const words = lines.flatMap((l) => l.words);
  const good = words.filter((w) => w.confidence > 70 && w.text.length > 2).length;
  return { lines, turns, good, total: words.length };
}

async function read(canvas) {
  let best = await pass(canvas, 0);
  // Mostly nonsense usually means the page lies on its side or upside down.
  if (best.total >= 8 && best.good < best.total * 0.3) {
    for (const turns of [1, 3, 2]) {
      const other = await pass(canvas, turns);
      if (other.good > best.good) best = other;
      if (best.good > best.total * 0.5) break;
    }
  }
  const chars = [];
  for (const line of best.lines) {
    const heights = line.words.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
    const size = heights[heights.length >> 1] || 10;
    for (const word of line.words) {
      if (word.confidence < 15 || !word.text.trim()) continue;
      const { x0, y0, x1, y1 } = word.bbox;
      const pad = size * 0.12;
      // The engine places whole words more reliably than letters, so a match always covers the whole word.
      const box = unturn([x0 - pad, y0 - pad, x1 + pad, y1 + pad], best.turns, canvas.width, canvas.height);
      const letters = [...word.text], step = (x1 - x0) / letters.length;
      letters.forEach((s, i) => chars.push({
        s, u: x0 + i * step, v: (line.bbox.y0 + line.bbox.y1) / 2, len: step, size, angle: 0, box,
      }));
    }
  }
  return chars;
}

/** Characters found in the canvas, positioned in its pixels. Pages are read one at a time. */
export function readCanvas(canvas) {
  const job = queue.then(() => read(canvas));
  queue = job.catch(() => {});
  return job;
}
