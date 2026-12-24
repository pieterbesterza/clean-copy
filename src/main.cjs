// The window, and the only code that touches the disk. Files are opened and understood in the locked-down page,
// never here, and nothing in the app is allowed to use the network.

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'dist-app');
const MAX_BYTES = 200e6;
const FORMATS = ['pdf', 'docx', 'xlsx', 'pptx', 'jpg', 'jpeg', 'png', 'webp', 'txt', 'csv', 'md', 'log', 'json'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};
const LINKS = { site: 'https://techlinx.co.za', source: 'https://github.com/pieterbesterza/clean-copy' };
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' data:; "
  + "img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.enableSandbox();

const opened = new Map(); // id -> original path. The page only ever handles ids.
const saved = new Map(); // id -> clean copy path
let nextId = 1;
let window = null;

const filesIn = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && FORMATS.includes(path.extname(a).slice(1).toLowerCase()));

async function read(file) {
  const name = path.basename(file);
  try {
    const stat = await fs.stat(file);
    if (stat.isDirectory()) return { name, error: 'That’s a folder. Add the files inside it.' };
    if (stat.size > MAX_BYTES) return { name, error: 'This file is over 200 MB, which is too large.' };
    const data = await fs.readFile(file);
    const id = nextId++;
    opened.set(id, file);
    return { id, name, data: new Uint8Array(data) };
  } catch {
    return { name, error: 'This file couldn’t be read. It may have been moved, or be open in another program.' };
  }
}

/** Writes next to the original without ever replacing a file that is already there. */
async function writeNew(folder, base, ext, data) {
  for (let n = 1; n < 1000; n++) {
    const file = path.join(folder, `${base} (clean${n > 1 ? ` ${n}` : ''})${ext}`);
    try {
      await fs.writeFile(file, data, { flag: 'wx' });
      return file;
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      await (error.code === 'ENOSPC' ? fs.rm(file, { force: true }) : null);
      throw error;
    }
  }
  throw new Error('Too many copies');
}

const trusted = (event) => event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url.startsWith('app://clean-copy/');
const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => { if (!trusted(event)) throw new Error('Not allowed'); return fn(...args); });

handle('pick', async () => {
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: 'Choose files to clean', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Documents and pictures', extensions: FORMATS }, { name: 'All files', extensions: ['*'] }],
  });
  return filePaths;
});
handle('read', (file) => (typeof file === 'string' && path.isAbsolute(file) && FORMATS.includes(path.extname(file).slice(1).toLowerCase()) ? read(file) : { name: 'File', error: 'This file couldn’t be read.' }));
handle('save', async (id, wanted, data) => {
  const original = opened.get(id);
  if (!original || !(data instanceof Uint8Array)) throw new Error('Unknown file');
  const ext = path.extname(original);
  const base = String(wanted).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 150) || 'File';
  let file;
  try {
    file = await writeNew(path.dirname(original), base, ext, data);
  } catch {
    // Read-only folder, or a disk that was unplugged: ask where to put it.
    const { filePath } = await dialog.showSaveDialog(window, { title: 'Save clean copy', defaultPath: path.join(app.getPath('documents'), `${base} (clean)${ext}`) });
    if (!filePath) return null;
    if (path.resolve(filePath) === path.resolve(original)) return { error: 'Choose a different name, so your original stays as it is.' };
    try { await fs.writeFile(filePath, data); } catch { return { error: 'The clean copy couldn’t be saved there. Try another folder.' }; }
    file = filePath;
  }
  saved.set(id, file);
  return { name: path.basename(file) };
});
handle('show', (id) => { if (saved.has(id)) shell.showItemInFolder(saved.get(id)); });
handle('forget', (id) => { opened.delete(id); saved.delete(id); });
handle('link', (name) => { if (Object.hasOwn(LINKS, name)) shell.openExternal(LINKS[name]); });
handle('started', () => filesIn(process.argv).map((f) => path.resolve(f)));

function createWindow() {
  window = new BrowserWindow({
    width: 1240, height: 800, minWidth: 720, minHeight: 520, show: false,
    title: 'Techlinx Clean Copy', backgroundColor: '#05060B', icon: path.join(ROOT, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged },
  });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { window = null; });
  window.loadURL('app://clean-copy/index.html');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv, cwd) => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
    const files = filesIn(argv).map((f) => path.resolve(cwd, f));
    if (files.length) window.webContents.send('add', files);
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  app.whenReady().then(() => {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(?:app:\/\/clean-copy\/|blob:|data:|devtools:)/.test(details.url) }));
    protocol.handle('app', async (request) => {
      const url = new URL(request.url);
      const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
      if (url.host !== 'clean-copy' || !file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
      const body = await fs.readFile(file).catch(() => null);
      if (!body) return new Response('Not found', { status: 404 });
      const headers = {
        'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
      };
      return new Response(body, { headers });
    });
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
    createWindow();
    app.on('activate', () => { if (!window) createWindow(); });
  });
  app.on('window-all-closed', () => app.quit());
}
