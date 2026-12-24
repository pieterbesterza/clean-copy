// Starts the finished program, cleans one file with it and checks the result.
// Usage: node test/packaged.mjs <path to the program>
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const ID = '8001015009087';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clean-copy-packaged-'));
const file = path.join(dir, 'note.csv');
await fs.writeFile(file, `Item,ID number\nTest,${ID}\n`);
const args = ['--remote-debugging-port=9333', `--user-data-dir=${path.join(dir, 'profile')}`, file];
if (process.env.CI && process.platform === 'linux') args.push('--no-sandbox');
const child = spawn(path.resolve(process.argv[2]), args, { stdio: 'ignore' });
try {
  let browser;
  for (let i = 0; !browser; i++) {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => null);
    if (!browser) { if (i > 60) throw new Error('The program did not start'); await new Promise((r) => setTimeout(r, 1000)); }
  }
  const page = browser.contexts()[0].pages()[0];
  await page.locator('#save').click({ timeout: 60000 });
  await page.locator('#foot .saved').waitFor({ timeout: 60000 });
  assert.equal(await fs.readFile(path.join(dir, 'note (clean).csv'), 'utf8'), 'Item,ID number\nTest,██████\n');
  assert.ok((await fs.readFile(file, 'utf8')).includes(ID));
  await browser.close();
  console.log('The packaged program works');
} finally {
  // The portable version is a launcher, so stop what it started as well.
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill();
  await new Promise((r) => setTimeout(r, 1500));
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
