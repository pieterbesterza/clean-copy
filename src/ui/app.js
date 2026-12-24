import { openFile, isSupported } from '../core/open.js';
import { boxesOn } from '../core/pages.js';
import { findAll, keyOf, redactText } from '../core/match.js';
import { TYPES } from '../core/detect.js';
import { UserError } from '../core/errors.js';

const api = window.cleanCopy;
const $ = (id) => document.getElementById(id);
const files = [];
const custom = new Map(); // words the user typed. They apply to every open file and are forgotten when the app closes.
let current = null;
let zoom = 1;
let nextKey = 1;

// ---------- small helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'style') node[k] = v;
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const say = (text) => { $('live').textContent = text; };
const messageOf = (error) => {
  if (error instanceof UserError) return error.message;
  console.error(error);
  return 'Something went wrong with this file, so nothing was saved.';
};
const extOf = (name) => name.split('.').pop().toLowerCase();
const iconFor = (name) => (/^(?:xlsx|csv)$/.test(extOf(name)) ? 'sheet' : /^(?:jpe?g|png|webp)$/.test(extOf(name)) ? 'image' : 'page');

// ---------- files ----------

function addFiles(list) {
  let first = null;
  for (const { name, load } of list) {
    const file = { key: nextKey++, name, load, status: 'waiting', items: [], drawn: {}, change: 0 };
    files.push(file);
    first ??= file;
  }
  if (first && (!current || current.status === 'error')) select(first); else renderFiles();
  work();
}
const fromPath = (path) => ({ name: path.split(/[\\/]/).pop(), load: () => api.read(path) });

let working = false;
async function work() {
  if (working) return;
  working = true;
  for (let file; (file = files.find((f) => f.status === 'waiting')); ) await check(file);
  working = false;
}

async function check(file, password) {
  Object.assign(file, { status: 'checking', progress: 'Opening', portion: 0, error: null });
  render(file);
  try {
    if (!isSupported(file.name)) await openFile(new Uint8Array(), file.name); // throws the right advice
    if (!file.bytes) {
      const result = await file.load();
      if (result.error) throw new UserError(result.error);
      file.id = result.id;
      file.bytes = result.data;
    }
    const doc = await openFile(file.bytes, file.name, {
      password,
      onProgress: (text, portion) => { file.progress = text; file.portion = portion; if (file === current) renderProgress(file); },
    });
    file.bytes = null; // the opened document keeps what it needs
    if (!files.includes(file)) { doc.close(); return; }
    file.doc = doc;
    const seen = new Map();
    for (const s of doc.suggestions) {
      const key = keyOf(s);
      if (!seen.has(key)) seen.set(key, { key, type: s.type, value: s.value, on: true });
    }
    file.items = [...seen.values()];
    for (const c of custom.values()) addItem(file, c);
    tally(file);
    file.status = 'ready';
    file.fresh = true;
    if (file === current) say(`${file.name} checked. ${summary(file)}.`);
  } catch (error) {
    file.status = error.code === 'password' ? 'locked' : 'error';
    file.error = messageOf(error);
  }
  render(file);
}

function removeFile(file) {
  const at = files.indexOf(file);
  files.splice(at, 1);
  file.doc?.close();
  if (file.id) api.forget(file.id);
  if (current === file) select(files[at] ?? files[at - 1] ?? null);
  else renderFiles();
}

// ---------- what to hide ----------

function addItem(file, { key, value }) {
  const known = file.items.find((i) => i.key === key);
  if (known) { known.on = true; return known; }
  const item = { key, type: 'custom', value, on: true };
  file.items = [...file.items, item];
  return item;
}

/** Counts where each item is, and drops suggestions that can't be placed. */
function tally(file) {
  for (const item of file.items) item.places = 0;
  if (file.doc.kind === 'pages') {
    for (const page of file.doc.pages) for (const layer of page.layers) for (const hit of findAll(layer.text, file.items)) hit.item.places++;
  } else {
    for (const block of file.doc.blocks) {
      for (const text of block.kind === 'table' ? block.rows.flat() : [block.text]) for (const hit of findAll(text, file.items)) hit.item.places++;
    }
  }
}

const active = (file) => file.items.filter((i) => i.on);
const boxCount = (file) => Object.values(file.drawn).reduce((n, b) => n + b.length, 0);
function summary(file) {
  const n = active(file).filter((i) => i.places).length + boxCount(file);
  return n ? `${plural(n, 'thing')} to hide` : 'Nothing to hide';
}

function changed(file) {
  file.change++;
  file.savedAs = null; file.saveError = null;
  renderFiles();
  if (file !== current) return;
  renderFound();
  paint();
}

function hideText(value) {
  const text = value.replace(/\s*[\r\n]+\s*/g, '\n').trim();
  if (text.replace(/\s/g, '').length < 2) return;
  const key = keyOf({ type: 'custom', value: text });
  custom.set(key, { key, value: text });
  for (const file of files) {
    if (file.status !== 'ready') continue;
    addItem(file, { key, value: text });
    tally(file);
    if (file !== current) { file.savedAs = null; file.change++; }
  }
  if (current?.status === 'ready') {
    changed(current);
    const { places } = current.items.find((i) => i.key === key);
    say(places ? `Hidden in ${plural(places, 'place')}.` : 'That isn’t in this file.');
  }
}

// ---------- saving ----------

async function save(file) {
  if (file.status !== 'ready' || file.saving) return;
  file.saving = 'Saving';
  file.saveError = null;
  const change = file.change;
  if (file === current) renderFoot();
  try {
    const items = active(file);
    const data = await file.doc.save({
      items, drawn: file.drawn,
      onProgress: (text) => { file.saving = text; if (file === current) renderFoot(); },
    });
    const base = redactText(file.name.replace(/\.[^.]+$/, ''), items, 'hidden');
    const result = await api.save(file.id, base, data);
    if (result?.error) file.saveError = result.error;
    else if (result && change === file.change) { file.savedAs = result.name; say(`Saved as ${result.name}`); }
  } catch (error) {
    file.saveError = messageOf(error);
    say(file.saveError);
  }
  file.saving = null;
  renderFiles();
  if (file === current) renderFoot();
}

// ---------- drawing the screen ----------

function select(file) {
  current = file;
  zoom = 1;
  document.body.dataset.view = file ? 'work' : 'empty';
  render(file);
  $('preview').scrollTop = 0;
}

function render(file) {
  renderFiles();
  if (file !== current || !file) return;
  renderPreview();
  renderFound();
}

function renderFiles() {
  $('files').replaceChildren(...files.map((file) => {
    const [text, tone] = file.savedAs ? ['Saved', 'ok'] : file.saveError ? ['Not saved', 'bad']
      : { waiting: ['Waiting'], checking: ['Checking'], locked: ['Needs a password'], error: ['Can’t be cleaned', 'bad'], ready: [file.doc && summary(file)] }[file.status];
    return el('li', {},
      el('button', { class: 'file', type: 'button', 'aria-current': String(file === current), title: file.name, onclick: () => select(file) },
        icon(iconFor(file.name)), el('span', {}, el('b', {}, file.name), el('small', { class: tone ?? '' }, text))),
      el('button', { class: 'icon', type: 'button', 'aria-label': `Remove ${file.name} from the list`, onclick: () => removeFile(file) }, icon('x')));
  }));
  const unsaved = files.filter((f) => f.status === 'ready' && !f.savedAs);
  $('save-all').hidden = files.length < 2 || !unsaved.length;
  $('save-all').textContent = `Save all ${unsaved.length > 1 ? unsaved.length : ''}`.trim();
}

function renderProgress(file) {
  const box = $('preview').querySelector('.state');
  if (!box?.querySelector('progress')) return;
  box.querySelector('p').textContent = file.progress;
  box.querySelector('progress').value = file.portion || 0;
}

let watcher = null;
function renderPreview() {
  const file = current, preview = $('preview');
  watcher?.disconnect();
  $('tools').hidden = file.status !== 'ready';
  if (file.status === 'waiting' || file.status === 'checking') {
    preview.replaceChildren(el('div', { class: 'state' }, el('h2', {}, 'Looking for private details'), el('p', {}, file.progress ?? 'Waiting'),
      el('progress', { max: 1, value: file.portion || 0, 'aria-label': 'Progress' })));
  } else if (file.status === 'locked') {
    const input = el('input', { type: 'password', 'aria-label': 'Password', autocomplete: 'off', required: true });
    preview.replaceChildren(el('div', { class: 'state' }, el('h2', {}, file.error),
      el('p', {}, 'Type the password to open it. Bank statements often use your ID number.'),
      el('form', { onsubmit: (e) => { e.preventDefault(); check(file, input.value); } }, input, el('button', { class: 'btn main', type: 'submit', style: 'min-height:38px;padding-block:4px' }, 'Open'))));
    input.focus();
  } else if (file.status === 'error') {
    preview.replaceChildren(el('div', { class: 'state' }, el('h2', {}, 'This file can’t be cleaned'), el('p', {}, file.error),
      el('button', { class: 'btn quiet', type: 'button', onclick: () => removeFile(file) }, 'Remove from list')));
  } else if (file.doc.kind === 'pages') renderPages(file);
  else renderText(file);
}

function renderPages(file) {
  $('hint').textContent = 'Click a bar to show or hide it. Drag to cover anything else.';
  $('zoom').hidden = false;
  watcher = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) if (isIntersecting) drawPage(file, target); else target.querySelector('canvas')?.remove();
  }, { root: $('preview'), rootMargin: '600px' });
  const pages = file.doc.pages.map((page, i) => {
    const node = el('div', { class: 'page', 'data-page': i });
    node.addEventListener('pointerdown', (e) => startBox(e, file, node, i));
    return node;
  });
  $('preview').replaceChildren(...pages);
  sizePages();
  paint();
  pages.forEach((p) => watcher.observe(p));
}

function sizePages() {
  const preview = $('preview');
  if (current?.doc?.kind !== 'pages') return;
  const room = Math.max(200, preview.clientWidth - 2 * parseFloat(getComputedStyle(preview).paddingLeft));
  for (const node of preview.querySelectorAll('.page')) {
    const { width, height } = current.doc.pages[node.dataset.page];
    const w = Math.min(room, 900, Math.max(width * 1.6, 480)) * zoom;
    node.style.width = `${w}px`;
    node.style.height = `${(w * height) / width}px`;
  }
}

async function drawPage(file, node) {
  const page = file.doc.pages[node.dataset.page];
  const scale = (node.clientWidth * devicePixelRatio) / page.width;
  if (Math.abs((node.scale ?? 0) - scale) < 0.01 && node.querySelector('canvas')) return;
  node.scale = scale;
  const canvas = await page.draw(Math.min(scale, 6000 / Math.max(page.width, page.height)));
  if (node.scale !== scale || !node.isConnected) return;
  canvas.setAttribute('aria-hidden', 'true');
  node.querySelector('canvas')?.remove();
  node.prepend(canvas);
}

/** Puts the bars on the preview. */
function paint() {
  const file = current;
  if (file?.status !== 'ready') return;
  if (file.doc.kind === 'text') { renderText(file); return; }
  $('preview').querySelectorAll('.page').forEach((node, i) => {
    const page = file.doc.pages[i];
    node.querySelectorAll('.box').forEach((b) => b.remove());
    node.classList.toggle('fresh', !!file.fresh);
    boxesOn(page, file.items, file.drawn[i]).forEach(({ box, item }, n) => {
      const [x0, y0, x1, y1] = box;
      const bar = el('div', { class: `box${item && !item.on ? ' off' : ''}`, title: item ? (item.on ? 'Click to show' : 'Click to hide') : 'Click to remove' });
      bar.style.cssText = `left:${(x0 / page.width) * 100}%;top:${(y0 / page.height) * 100}%;width:${((x1 - x0) / page.width) * 100}%;height:${((y1 - y0) / page.height) * 100}%`;
      if (file.fresh) bar.style.animationDelay = `${Math.min(n, 12) * 40}ms`;
      bar.item = item; bar.drawn = box;
      node.append(bar);
    });
  });
  settle(file);
}
const settle = (file) => { if (file.fresh) setTimeout(() => { file.fresh = false; document.querySelectorAll('.fresh').forEach((n) => n.classList.remove('fresh')); }, 1000); };

function toggle(file, items, on) {
  for (const item of items) item.on = on;
  file.items = [...file.items];
  changed(file);
}

function startBox(event, file, node, index) {
  if (event.button) return;
  const page = file.doc.pages[index];
  const area = node.getBoundingClientRect();
  const place = (e) => [Math.min(Math.max(e.clientX - area.left, 0), area.width), Math.min(Math.max(e.clientY - area.top, 0), area.height)];
  const [x0, y0] = place(event);
  const pressed = event.target.closest('.box');
  const box = el('div', { class: 'box new' });
  let moved = false;
  node.setPointerCapture(event.pointerId);
  const rect = (e) => { const [x, y] = place(e); return [Math.min(x, x0), Math.min(y, y0), Math.max(x, x0), Math.max(y, y0)]; };
  const move = (e) => {
    const [a, b, c, d] = rect(e);
    if (!moved && c - a < 5 && d - b < 5) return;
    if (!moved) { moved = true; node.append(box); }
    box.style.cssText = `left:${a}px;top:${b}px;width:${c - a}px;height:${d - b}px`;
  };
  const end = (e) => {
    for (const [type, fn] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]]) node.removeEventListener(type, fn);
    box.remove();
    if (e.type === 'pointercancel') return;
    const [a, b, c, d] = rect(e);
    if (moved && c - a > 4 && d - b > 4) {
      const k = page.width / area.width;
      (file.drawn[index] ??= []).push([a * k, b * k, c * k, d * k]);
      changed(file);
    } else if (!moved && pressed?.item) toggle(file, [pressed.item], !pressed.item.on);
    else if (!moved && pressed) removeBox(file, index, pressed.drawn);
  };
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
}
function removeBox(file, index, box) {
  file.drawn[index] = file.drawn[index].filter((b) => b !== box);
  changed(file);
}

/** Text with its private parts wrapped, so each can be clicked. */
function marked(file, text) {
  const hits = findAll(text, file.items);
  if (!hits.length) return [text];
  const out = [];
  let at = 0;
  for (const cut of [...new Set(hits.flatMap((h) => [h.start, h.end]))].sort((a, b) => a - b)) {
    if (cut <= at) continue;
    const covering = hits.filter((h) => h.start <= at && h.end >= cut);
    const piece = text.slice(at, cut);
    if (!covering.length) out.push(piece);
    else {
      const on = covering.some((h) => h.item.on);
      const mark = el('span', { class: `mark${on ? '' : ' off'}`, title: on ? 'Click to show' : 'Click to hide' }, piece);
      mark.items = covering.map((h) => h.item);
      out.push(mark);
    }
    at = cut;
  }
  out.push(text.slice(at));
  return out;
}

function renderText(file) {
  $('hint').textContent = file.doc.simplified ? 'This is a simple view. The clean copy keeps its layout. Select text to hide it.' : 'Click a bar to show or hide it. Select text to hide it.';
  $('zoom').hidden = true;
  const limit = (file.limit ??= 600);
  let used = 0;
  const nodes = [];
  for (const block of file.doc.blocks) {
    if (used >= limit) break;
    if (block.kind === 'table') {
      const rows = block.rows.slice(0, limit - used);
      used += rows.length;
      nodes.push(el('table', {}, el('tbody', {}, rows.map((row, r) => el('tr', { class: block.hidden?.has(r) ? 'tucked' : '' },
        block.numbers && el('th', { scope: 'row' }, String(block.numbers[r])), row.slice(0, 200).map((cell) => el('td', {}, marked(file, cell))))))));
    } else {
      used++;
      nodes.push(el({ heading: 'h3', section: 'h4' }[block.kind] ?? 'p', { class: block.kind === 'line' ? 'line' : '' }, marked(file, block.text)));
    }
  }
  const total = file.doc.blocks.reduce((n, b) => n + (b.rows?.length ?? 1), 0);
  if (total > used) {
    nodes.push(el('button', { class: 'btn', type: 'button', onclick: () => { file.limit += 2000; renderText(file); } }, `Show more (${(total - used).toLocaleString('en-ZA')} lines left)`));
  }
  const wide = file.doc.blocks.some((b) => b.rows?.some((r) => r.length > 5));
  const paper = el('div', { class: `paper${wide ? ' wide-paper' : ''}${file.fresh ? ' fresh' : ''}` }, nodes);
  $('preview').replaceChildren(paper);
  settle(file);
}

function jumpTo(item) {
  const file = current;
  if (file.doc.kind === 'text' && !([...document.querySelectorAll('.mark')].some((m) => m.items.includes(item)))) { file.limit = Infinity; renderText(file); }
  const all = [...$('preview').querySelectorAll('.box, .mark')].filter((n) => n.item === item || n.items?.includes(item));
  if (!all.length) return;
  item.at = ((item.at ?? -1) + 1) % all.length;
  document.querySelectorAll('.look').forEach((n) => n.classList.remove('look'));
  all[item.at].classList.add('look');
  all[item.at].scrollIntoView({ block: 'center', inline: 'nearest' });
  setTimeout(() => all[item.at]?.classList.remove('look'), 1600);
}

function checkbox(label, on, mixed, onchange) {
  const input = el('input', { type: 'checkbox', checked: on, onchange: () => onchange(input.checked) });
  input.indeterminate = mixed;
  return el('label', {}, input, label);
}

function renderFound() {
  const file = current, panel = $('found');
  if (file.status !== 'ready') { panel.replaceChildren(); $('foot').replaceChildren(); return; }
  const focus = document.activeElement?.closest?.('[data-focus]')?.dataset.focus;
  const typed = $('also')?.value ?? '';
  const scroll = panel.scrollTop;
  const shown = file.items.filter((i) => i.places || i.type === 'custom');
  const anyFound = shown.length || boxCount(file);

  const parts = [el('h2', {}, summary(file)),
    el('p', {}, anyFound ? 'Untick anything that can stay.' : 'Nothing private was spotted. Look through it yourself before you share it.')];

  for (const [type, title] of Object.entries(TYPES)) {
    const items = shown.filter((i) => i.type === type);
    if (!items.length) continue;
    const on = items.filter((i) => i.on).length;
    const open = file.open?.has(type) ? items : items.slice(0, 8);
    parts.push(el('section', { class: 'group' },
      Object.assign(checkbox(el('span', {}, title), on === items.length, on > 0 && on < items.length, (v) => toggle(file, items, v)), { }),
      el('ul', {}, open.map((item) => el('li', { class: 'item', 'data-focus': `i${item.key}` },
        checkbox(el('span', {}, item.value, item.places === 1 ? null : el('small', {}, item.places ? `${item.places} places` : 'not in this file')), item.on, false, (v) => toggle(file, [item], v)),
        item.places > 0 && el('button', { class: 'icon', type: 'button', 'aria-label': `Find ${item.value} in the preview`, title: 'Find in preview', onclick: () => jumpTo(item) }, icon('find')))),
      ),
      items.length > open.length && el('button', { class: 'link more', type: 'button', onclick: () => { (file.open ??= new Set()).add(type); renderFound(); } }, `Show ${items.length - open.length} more`)));
  }

  const boxes = Object.entries(file.drawn).flatMap(([page, list]) => list.map((box) => ({ page: +page, box })));
  if (boxes.length) {
    parts.push(el('section', {}, el('h3', {}, 'Boxes you drew'), el('ul', {}, boxes.map(({ page, box }, i) => el('li', { class: 'item' },
      el('label', {}, el('span', {}, `Box ${i + 1}${file.doc.pages.length > 1 ? `, page ${page + 1}` : ''}`)),
      el('button', { class: 'icon', type: 'button', style: 'opacity:1', 'aria-label': `Remove box ${i + 1}`, onclick: () => removeBox(file, page, box) }, icon('x')))))));
  }

  const input = el('input', { type: 'text', id: 'also', value: typed, placeholder: 'A name or word', autocomplete: 'off', 'aria-describedby': 'also-help' });
  parts.push(el('section', { 'data-focus': 'also' }, el('h3', {}, el('label', { htmlFor: 'also' }, 'Also hide')),
    el('form', { class: 'also', onsubmit: (e) => { e.preventDefault(); const v = input.value; input.value = ''; hideText(v); } }, input, el('button', { class: 'btn quiet', type: 'submit' }, 'Hide')),
    el('p', { class: 'dim', id: 'also-help' }, 'Most names aren’t found automatically, so add them here.')));

  if (file.doc.hidden.length) {
    parts.push(el('section', {}, el('h3', {}, 'Always left out'), el('ul', { class: 'plainlist' }, file.doc.hidden.map((h) => el('li', {}, icon('check'), h)))));
  }
  if (file.doc.notes.length) parts.push(el('section', {}, el('h3', {}, 'Good to know'), el('ul', { class: 'notes' }, file.doc.notes.map((n) => el('li', {}, n)))));

  panel.replaceChildren(...parts);
  panel.scrollTop = scroll;
  if (focus) panel.querySelector(`[data-focus="${CSS.escape(focus)}"] input`)?.focus({ preventScroll: true });
  renderFoot();
}

function renderFoot() {
  const file = current, foot = $('foot');
  if (file?.status !== 'ready') { foot.replaceChildren(); return; }
  if (file.savedAs) {
    foot.replaceChildren(el('p', { class: 'saved' }, icon('check'), el('span', {}, `Saved as ${file.savedAs}`)),
      el('button', { class: 'btn main wide', type: 'button', onclick: () => api.show(file.id) }, 'Show in folder'));
    return;
  }
  foot.replaceChildren(...[file.saveError && el('p', { class: 'bad' }, file.saveError),
    el('button', { class: 'btn main wide', id: 'save', type: 'button', disabled: !!file.saving, onclick: () => save(file) }, file.saving ?? 'Save clean copy')].filter(Boolean));
}

// ---------- wiring ----------

const choose = async () => addFiles((await api.pick()).map(fromPath));
$('choose').addEventListener('click', choose);
$('add').addEventListener('click', choose);
$('save-all').addEventListener('click', async () => {
  $('save-all').disabled = true;
  for (const file of files.filter((f) => f.status === 'ready' && !f.savedAs)) await save(file);
  $('save-all').disabled = false;
});
document.querySelectorAll('[data-link]').forEach((b) => b.addEventListener('click', () => api.link(b.dataset.link)));

const setZoom = (value) => {
  const preview = $('preview'), was = zoom;
  zoom = Math.min(4, Math.max(0.5, value));
  if (zoom === was || current?.doc?.kind !== 'pages') return;
  const middle = (preview.scrollTop + preview.clientHeight / 2) * (zoom / was);
  sizePages();
  preview.scrollTop = middle - preview.clientHeight / 2;
  redrawVisible();
};
let redraw = 0;
const redrawVisible = () => {
  clearTimeout(redraw);
  redraw = setTimeout(() => { for (const node of $('preview').querySelectorAll('.page')) if (node.querySelector('canvas')) drawPage(current, node); }, 150);
};
$('zoom-in').addEventListener('click', () => setZoom(zoom * 1.25));
$('zoom-out').addEventListener('click', () => setZoom(zoom / 1.25));
$('preview').addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); } }, { passive: false });
new ResizeObserver(() => { if (current?.status === 'ready') { sizePages(); redrawVisible(); } }).observe($('preview'));

$('preview').addEventListener('click', (e) => {
  const mark = e.target.closest('.mark');
  if (mark && getSelection().isCollapsed) toggle(current, mark.items, mark.classList.contains('off'));
});

const picked = () => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && $('preview').querySelector('.paper')?.contains(s.anchorNode) ? s : null; };
document.addEventListener('selectionchange', () => { if (!picked()) $('hide-selection').hidden = true; });
document.addEventListener('pointerup', () => setTimeout(() => {
  const s = picked(), button = $('hide-selection');
  if (!s || s.toString().trim().length < 2) return;
  const r = s.getRangeAt(0).getBoundingClientRect();
  button.hidden = false;
  button.style.left = `${Math.min(innerWidth - 110, Math.max(8, r.left + r.width / 2 - 45))}px`;
  button.style.top = `${r.top > 110 ? r.top - 44 : Math.min(innerHeight - 50, r.bottom + 8)}px`;
}));
$('preview').addEventListener('scroll', () => { $('hide-selection').hidden = true; });
$('hide-selection').addEventListener('pointerdown', (e) => e.preventDefault());
$('hide-selection').addEventListener('click', () => {
  // Cells are separated by tabs when text is copied, and each cell is its own piece of the file.
  const text = getSelection().toString().replace(/\t+/g, '\n');
  getSelection().removeAllRanges();
  $('hide-selection').hidden = true;
  hideText(text);
});

let depth = 0;
const hasFiles = (e) => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; $('drop').hidden = false; } });
addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'none'; });
addEventListener('drop', (e) => {
  e.preventDefault();
  depth = 0;
  $('drop').hidden = true;
  addFiles([...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean).map(fromPath));
});
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const key = e.key.toLowerCase();
  if (key === 'o') { e.preventDefault(); choose(); }
  if (key === 's' && current) { e.preventDefault(); save(current); }
  if ((key === '+' || key === '=') && current) { e.preventDefault(); setZoom(zoom * 1.25); }
  if (key === '-' && current) { e.preventDefault(); setZoom(zoom / 1.25); }
});
api.onAdd((paths) => addFiles(paths.map(fromPath)));
api.started().then((paths) => { if (paths.length) addFiles(paths.map(fromPath)); });
