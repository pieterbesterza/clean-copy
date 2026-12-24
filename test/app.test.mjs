// Runs the real app on invented files and looks for private values in what it saves.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';

const ID = '8001015009087', ACCOUNT = '62012345678', CELL = '082 555 0143', EMAIL = 'sam@example.co.za';
const root = path.join(import.meta.dirname, '..');
let dir, app, page;
const problems = [];

// ---------- invented files ----------

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xml = (body) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`);
const rels = (...list) => xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([type, target, external], i) =>
  `<Relationship Id="rId${i + 1}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`);
const types = (list) => xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${Object.entries(list).map(([p, t]) => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-${t}+xml"/>`).join('')}</Types>`);
const core = xml('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>SECRETAUTHOR</dc:creator></cp:coreProperties>');
const CORE = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';

function docx() {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="' + REL + '"';
  const p = (inner) => `<w:p>${inner}</w:p>`, t = (text, style = '') => `<w:r>${style && `<w:rPr>${style}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const row = (...cells) => `<w:tr>${cells.map((c) => `<w:tc>${p(t(c))}</w:tc>`).join('')}</w:tr>`;
  return zipSync({
    '[Content_Types].xml': types({ 'word/document.xml': 'officedocument.wordprocessingml.document.main', 'word/comments.xml': 'officedocument.wordprocessingml.comments', 'word/header1.xml': 'officedocument.wordprocessingml.header', 'docProps/core.xml': 'package.core-properties' }),
    '_rels/.rels': rels(['officeDocument', 'word/document.xml'], [CORE, 'docProps/core.xml']),
    'docProps/core.xml': core,
    'word/_rels/document.xml.rels': rels(['comments', 'comments.xml'], ['header', 'header1.xml'], ['hyperlink', `mailto:${EMAIL}`, true], ['hyperlink', 'https://example.com/', true]),
    'word/comments.xml': xml(`<w:comments ${w}><w:comment w:id="0" w:author="SECRETAUTHOR">${p(t('SECRETCOMMENT'))}</w:comment></w:comments>`),
    'word/header1.xml': xml(`<w:hdr ${w}>${p(t('File ' + ID))}</w:hdr>`),
    'word/document.xml': xml(`<w:document ${w}><w:body>`
      + p(t('ID number ') + t(ID.slice(0, 6), '<w:b/>') + t(ID.slice(6)))
      + p(t('Cell: 082 ') + t('555', '<w:i/>') + t(' 0143 today'))
      + p(`<w:commentRangeStart w:id="0"/>${t('Kept words')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>`)
      + p(`<w:ins w:id="1" w:author="SECRETAUTHOR">${t('Added words')}</w:ins><w:del w:id="2" w:author="SECRETAUTHOR"><w:r><w:delText>SECRETDELETED</w:delText></w:r></w:del>`)
      + p(t('SECRETHIDDEN', '<w:vanish/>') + t('Shown'))
      + p(`<w:hyperlink r:id="rId3">${t(EMAIL)}</w:hyperlink>${t(' ')}<w:hyperlink r:id="rId4">${t('Public link')}</w:hyperlink>`)
      + `<w:tbl>${row('Account number', ACCOUNT)}${row('Account holder', 'Sam Example')}</w:tbl>${p('')}`
      + '<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr></w:body></w:document>'),
  });
}

function xlsx() {
  const s = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"`;
  const sheet = (rows) => xml(`<worksheet ${s}><sheetData>${rows}</sheetData></worksheet>`);
  const strings = ['Name', 'ID number', 'Sam Example', 'SECRETSALARY'];
  return zipSync({
    '[Content_Types].xml': types({ 'xl/workbook.xml': 'officedocument.spreadsheetml.sheet.main', 'xl/worksheets/sheet1.xml': 'officedocument.spreadsheetml.worksheet', 'xl/worksheets/sheet2.xml': 'officedocument.spreadsheetml.worksheet', 'xl/sharedStrings.xml': 'officedocument.spreadsheetml.sharedStrings' }),
    '_rels/.rels': rels(['officeDocument', 'xl/workbook.xml']),
    'xl/_rels/workbook.xml.rels': rels(['worksheet', 'worksheets/sheet1.xml'], ['worksheet', 'worksheets/sheet2.xml'], ['sharedStrings', 'sharedStrings.xml']),
    'xl/workbook.xml': xml(`<workbook ${s}><sheets><sheet name="Hidden pay" sheetId="1" state="hidden" r:id="rId2"/><sheet name="People" sheetId="2" r:id="rId1"/></sheets><definedNames><definedName name="pay">'Hidden pay'!$A$1</definedName></definedNames></workbook>`),
    'xl/sharedStrings.xml': xml(`<sst ${s}>${strings.map((v) => `<si><t>${v}</t></si>`).join('')}</sst>`),
    'xl/worksheets/sheet1.xml': sheet(`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="str"><f>'Hidden pay'!A1</f><v>result</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>${ID}</v></c><c r="C2"><f>1+1</f><v>2</v></c></row>`),
    'xl/worksheets/sheet2.xml': sheet('<row r="1"><c r="A1" t="s"><v>3</v></c></row>'),
  });
}

function pptx() {
  const ns = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${REL}"`;
  const slide = (text, extra = '') => xml(`<p:sld ${ns} ${extra}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p>${text}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  const r = (t) => `<a:r><a:t>${t}</a:t></a:r>`;
  return zipSync({
    '[Content_Types].xml': types({ 'ppt/presentation.xml': 'officedocument.presentationml.presentation.main', 'ppt/slides/slide1.xml': 'officedocument.presentationml.slide', 'ppt/slides/slide2.xml': 'officedocument.presentationml.slide', 'ppt/notesSlides/notesSlide1.xml': 'officedocument.presentationml.notesSlide' }),
    '_rels/.rels': rels(['officeDocument', 'ppt/presentation.xml']),
    'ppt/_rels/presentation.xml.rels': rels(['slide', 'slides/slide1.xml'], ['slide', 'slides/slide2.xml']),
    'ppt/presentation.xml': xml(`<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:notesSz cx="1" cy="1"/></p:presentation>`),
    'ppt/slides/_rels/slide1.xml.rels': rels(['notesSlide', '../notesSlides/notesSlide1.xml']),
    'ppt/slides/slide1.xml': slide(r('Acc no: 6201') + r('2345678')),
    'ppt/slides/slide2.xml': slide(r('SECRETSLIDE'), 'show="0"'),
    'ppt/notesSlides/notesSlide1.xml': slide(r('SECRETNOTES')),
  });
}

async function pdf() {
  const doc = await PDFDocument.create();
  doc.setAuthor('SECRETAUTHOR');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const turn of [0, 90]) {
    const p = doc.addPage([400, 300]);
    p.setRotation(degrees(turn));
    p.drawText(`ID number: ${ID}`, { x: 30, y: 240, size: 14, font });
    p.drawText('Public words', { x: 30, y: 200, size: 14, font });
    p.drawText(ACCOUNT, { x: 200, y: 60, size: 14, font, rotate: degrees(30) });
    p.drawText(`Account number: ${ACCOUNT}`, { x: 30, y: 160, size: 14, font });
  }
  return doc.save();
}

// ---------- helpers ----------

const file = (name) => path.join(dir, name);
/** Adds a file, waits until it has been checked, and returns its row. */
async function open(name, data) {
  if (data) await fs.writeFile(file(name), data);
  await app.evaluate(({ BrowserWindow }, p) => BrowserWindow.getAllWindows()[0].webContents.send('add', [p]), file(name));
  await page.locator('#files .file', { hasText: name }).click();
  await page.waitForFunction(() => document.querySelector('#save, .state form, .state .btn'), null, { timeout: 120000 });
}
async function save() {
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#foot .saved, #foot .bad'), null, { timeout: 120000 });
  const text = await page.locator('#foot p').innerText();
  assert.match(text, /^Saved as /);
  return fs.readFile(file(text.replace('Saved as ', '')));
}
const textOf = (zip) => Object.entries(unzipSync(zip)).map(([name, data]) => { const t = strFromU8(data); return `${name}\n${t}\n${t.replace(/<[^>]+>/g, '')}`; }).join('\n');
function without(text, ...values) {
  for (const v of [...values, 'SECRET', 'Hidden pay']) assert.ok(!text.includes(v), `${v} is still in the clean copy`);
}
const found = () => page.locator('#found').innerText();

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clean-copy-'));
  app = await _electron.launch({ cwd: root, args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : [])] });
  page = await app.firstWindow();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await page.locator('#choose').waitFor();
});
after(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// ---------- tests ----------

test('Word: hides values across formatting, comments, changes, headers and links', async () => {
  await open('letter.docx', docx());
  const text = textOf(await save());
  without(text, ID, ID.slice(6), '555', EMAIL, ACCOUNT, 'Sam Example');
  for (const kept of ['Kept words', 'Added words', 'Shown', 'Public link', 'https://example.com/', 'Account number', ' today']) assert.ok(text.includes(kept), `${kept} is missing`);
});

test('Excel: drops hidden sheets with their text and keeps results', async () => {
  await open('people.xlsx', xlsx());
  const text = textOf(await save());
  without(text, ID, 'Sam Example', '<f>');
  assert.ok(text.includes('result') && text.includes('ID number'));
});

test('PowerPoint: drops hidden slides and notes', async () => {
  await open('deck.pptx', pptx());
  const text = textOf(await save());
  without(text, ACCOUNT, '2345678');
  assert.ok(text.includes('Acc no: '));
});

test('PDF: no text layer or details left, and nothing readable under the bars', async () => {
  await open('statement.pdf', await pdf());
  assert.match(await found(), /8001015009087\s*2 places/);
  assert.match(await found(), /62012345678\s*4 places/);
  const clean = await save();
  without(clean.toString('latin1'), ID, ACCOUNT);
  // Read the pictures in the clean copy the way a stranger would.
  await open('statement (clean).pdf');
  const text = await found();
  without(text, ID, ACCOUNT);
  assert.match(text, /Nothing to hide/);
});

test('Pictures: text is read, hidden, and gone from the clean copy', async () => {
  const data = await page.evaluate(async ([a, b]) => {
    const c = new OffscreenCanvas(1000, 400), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 1000, 400); g.fillStyle = '#000'; g.font = '36px Archivo';
    g.fillText(`ID number: ${a}`, 60, 120); g.fillText(`Cell ${b}`, 60, 220);
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  }, [ID, CELL]);
  await open('photo.png', new Uint8Array(data));
  assert.match(await found(), new RegExp(`${ID}[\\s\\S]*${CELL}`));
  await save();
  await open('photo (clean).png');
  without(await found(), ID, CELL);
});

test('Locked PDF: asks for the password', async () => {
  await fs.copyFile(path.join(root, 'test/fixtures/locked.pdf'), file('locked.pdf'));
  await open('locked.pdf');
  await page.locator('.state input').fill('wrong');
  await page.locator('.state button').click();
  await page.waitForTimeout(800);
  await page.locator('.state input').fill('open-me');
  await page.locator('.state button').click();
  await page.locator('#save').waitFor();
  assert.match(await found(), new RegExp(ACCOUNT));
});

test('CSV: unticked values stay, typed words go, and the original is untouched', async () => {
  const original = `Name,ID number,Note\nSam Example,${ID},Meet Jordan\n`;
  await open('list.csv', strToU8(original));
  await page.locator('.item', { hasText: ID }).locator('input').click();
  await page.locator('#also').fill('jordan');
  await page.locator('#also').press('Enter');
  assert.equal((await save()).toString(), `Name,ID number,Note\n██████,${ID},Meet ██████\n`);
  assert.equal(await fs.readFile(file('list.csv'), 'utf8'), original);
});

test('Private values are hidden in the file name, and earlier copies are kept', async () => {
  await open(`ID ${ID}.txt`, strToU8(`ID number ${ID}\n`));
  await save();
  await fs.access(file('ID hidden (clean).txt'));
  await fs.writeFile(file('note (clean).txt'), 'mine');
  await open('note.txt', strToU8(`Cell ${CELL}\n`));
  assert.equal((await save()).toString(), 'Cell ██████\n');
  assert.equal(await fs.readFile(file('note (clean).txt'), 'utf8'), 'mine');
});

test('Drawn boxes cover a PDF', async () => {
  await page.locator('#files .file', { hasText: /^statement\.pdf/ }).click();
  const area = await page.locator('.page').first().boundingBox();
  await page.mouse.move(area.x + 20, area.y + 20);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.4, { steps: 4 });
  await page.mouse.up();
  assert.match(await found(), /Box 1, page 1/);
  await save();
  await page.locator('[aria-label="Remove box 1"]').click();
  assert.doesNotMatch(await found(), /Box 1/);
});

test('Files that can’t be cleaned say why', async () => {
  await open('old.txt', new Uint8Array([0, 1, 2, 0]));
  assert.match(await page.locator('.state').innerText(), /text file/);
  await open('broken.docx', strToU8('not a zip'));
  assert.match(await page.locator('.state').innerText(), /damaged/);
});

test('The page can’t reach the network or the system', async () => {
  const result = await page.evaluate(async () => ({
    web: await fetch('https://example.com/').then(() => 'open', () => 'blocked'),
    file: await fetch('file:///etc/hosts').then(() => 'open', () => 'blocked'),
    node: typeof require + typeof process,
    read: (await window.cleanCopy.read('/etc/hosts')).error ? 'blocked' : 'open',
  }));
  assert.deepEqual(result, { web: 'blocked', file: 'blocked', node: 'undefinedundefined', read: 'blocked' });
  assert.deepEqual(problems.filter((p) => !/example\.com|etc\/hosts|Content Security Policy|Not allowed to load/.test(p)), []);
});
