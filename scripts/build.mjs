// Bundles the page and copies everything it needs offline into dist-app/.
import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';

const out = 'dist-app';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: ['src/ui/app.js'], outfile: `${out}/app.js`, bundle: true, minify: true, format: 'esm',
  platform: 'browser', target: 'chrome140', legalComments: 'none', external: ['fs', 'path', 'url', 'module'],
});

const copy = (from, to) => cp(from, `${out}/${to}`, { recursive: true });
const pdf = 'node_modules/pdfjs-dist';
const ocr = 'node_modules/tesseract.js-core';
await Promise.all([
  copy('src/ui/index.html', 'index.html'),
  copy('src/ui/style.css', 'style.css'),
  copy('src/ui/techlinx.svg', 'techlinx.svg'),
  copy('src/ui/fonts', 'fonts'),
  copy('build/icon.png', 'icon.png'),
  copy(`${pdf}/build/pdf.worker.min.mjs`, 'pdf/pdf.worker.mjs'),
  ...['cmaps', 'standard_fonts', 'wasm', 'iccs'].map((d) => copy(`${pdf}/${d}`, `pdf/${d}`)),
  copy('node_modules/tesseract.js/dist/worker.min.js', 'ocr/worker.min.js'),
  ...['relaxedsimd-lstm', 'simd-lstm', 'lstm'].map((v) => copy(`${ocr}/tesseract-core-${v}.wasm.js`, `ocr/core/tesseract-core-${v}.wasm.js`)),
  copy('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'ocr/lang/eng.traineddata.gz'),
]);

// Licences of everything that ships inside the app.
const parts = [
  ['pdf.js', 'pdfjs-dist'], ['pdf-lib', 'pdf-lib'], ['pdf-lib standard fonts', '@pdf-lib/standard-fonts'], ['UPNG', '@pdf-lib/upng'],
  ['pako', 'pako'], ['tslib', 'tslib'], ['fflate', 'fflate'], ['exifr', 'exifr'], ['Tesseract.js', 'tesseract.js'],
  ['Tesseract.js core (Tesseract OCR and Leptonica)', 'tesseract.js-core'], ['Tesseract English data', '@tesseract.js-data/eng'],
];
const rule = `\n${'='.repeat(78)}\n`;
let notices = 'Techlinx Clean Copy includes the work of others. Their licences follow.\nElectron and Chromium licences are in the LICENSE.electron.txt and LICENSES.chromium.html files.\n';
for (const [name, id] of parts) {
  const info = JSON.parse(await readFile(`node_modules/${id}/package.json`, 'utf8'));
  const file = (await readdir(`node_modules/${id}`)).find((f) => /^licen[cs]e/i.test(f));
  notices += `${rule}${name} ${info.version} (${info.license})${rule}\n${file ? await readFile(`node_modules/${id}/${file}`, 'utf8') : `Licensed under ${info.license}. ${info.homepage ?? ''}`}\n`;
}
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  for (const f of (await readdir(`${pdf}/${d}`)).filter((n) => /^LICENSE/.test(n))) notices += `${rule}pdf.js ${d}: ${f}${rule}\n${await readFile(`${pdf}/${d}/${f}`, 'utf8')}\n`;
}
notices += `${rule}Archivo font (OFL-1.1)${rule}\n${await readFile('src/ui/fonts/OFL.txt', 'utf8')}\n`;
await writeFile(`${out}/THIRD-PARTY.txt`, notices);
console.log('Built dist-app');
