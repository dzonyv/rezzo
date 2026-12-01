/**
 * The new version notice on the home screen, against a local server that
 * answers like GitHub's latest release API: nothing is asked before the
 * user says yes, a newer release shows a card, and closing it is kept.
 * The same server is the feed electron-updater downloads from (latest.yml
 * and a file standing in for the installer), for the download's states.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchApp, stopApp, until } from './helpers.ts';

let dir: string;
let app: ElectronApplication | undefined;
let server: Server;
/** Requests the server answered. */
let asked = 0;
/** What it answers with: a release, or a status code for a failure. */
let release: object | number;
/** The file the feed offers as the installer, and the sha512 latest.yml gives for it. */
const installer = randomBytes(2_000_000);
let installerSha512: string;
/** Milliseconds between the installer's 100 kB pieces, so the download can be watched. */
let pieceDelay = 0;

function answerFeed(url: string, res: import('node:http').ServerResponse): void {
  if (url.endsWith('/latest.yml')) {
    const yml = [
      'version: 99.0.0',
      'files:',
      '  - url: Rezzo-Setup-99.0.0.exe',
      `    sha512: ${installerSha512}`,
      `    size: ${installer.length}`,
      'path: Rezzo-Setup-99.0.0.exe',
      `sha512: ${installerSha512}`,
      "releaseDate: '2026-11-30T00:00:00.000Z'",
    ].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/yaml' }).end(yml);
  } else if (url.endsWith('/Rezzo-Setup-99.0.0.exe')) {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': installer.length });
    let at = 0;
    const next = () => {
      if (res.destroyed) return;
      if (at >= installer.length) return void res.end();
      res.write(installer.subarray(at, (at += 100_000)));
      setTimeout(next, pieceDelay);
    };
    next();
  } else {
    // No .blockmap: the updater falls back to the whole file.
    res.writeHead(404).end();
  }
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
  asked = 0;
  release = { tag_name: 'v99.0.0', draft: false, prerelease: false };
  installerSha512 = createHash('sha512').update(installer).digest('base64');
  pieceDelay = 0;
  server = createServer((req, res) => {
    // The updater adds ?noCache=… to what it asks for.
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname.startsWith('/feed/')) return answerFeed(pathname, res);
    asked++;
    if (typeof release === 'number') res.writeHead(release).end();
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(release));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  await stopApp(app);
  app = undefined;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
  // Where electron-updater keeps what it downloaded (updaterCacheDirName in main/install.ts).
  if (process.env['LOCALAPPDATA']) await rm(path.join(process.env['LOCALAPPDATA'], 'rezzo-updater-test'), { recursive: true, force: true });
});

const origin = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function start(env: Record<string, string> = {}) {
  await stopApp(app);
  const launched = await launchApp(dir, '', { REZZO_RELEASES_URL: `${origin()}/latest`, ...env });
  app = launched.app;
  return launched.page;
}

describe('new version notice', () => {
  it('asks first, then shows a newer release until it is closed', async () => {
    let page = await start();
    const side = page.locator('.home-side');
    await side.getByRole('heading', { name: 'Tell you when a new version is out?' }).waitFor();
    expect(asked).toBe(0);

    await side.getByRole('button', { name: 'Yes, tell me' }).click();
    const card = side.locator('.update-card');
    await card.getByRole('heading', { name: 'Rezzo 99.0.0 is out' }).waitFor();
    // "Open on GitHub" run from the build; "What's new" beside Download and install in the packaged app.
    expect(await card.getByRole('link').getAttribute('href')).toBe('https://github.com/dzonyv/rezzo/releases/tag/v99.0.0');
    expect(await side.getByRole('group', { name: 'Tell me about new versions' }).getByRole('button', { name: 'Yes' }).getAttribute('aria-pressed')).toBe('true');
    expect(asked).toBe(1);

    await card.getByRole('button', { name: 'Dismiss' }).click();
    await card.waitFor({ state: 'detached' });

    // Started again the same day: GitHub isn't asked again, and the closed notice stays closed.
    page = await start();
    await page.locator('.home-side .update-setting').waitFor();
    await page.waitForTimeout(500);
    expect(await page.locator('.update-card').count()).toBe(0);
    expect(asked).toBe(1);
  });

  it('asks nobody after a no', async () => {
    const page = await start();
    await page.locator('.update-card').getByRole('button', { name: 'No' }).click();
    const setting = page.getByRole('group', { name: 'Tell me about new versions' });
    expect(await setting.getByRole('button', { name: 'No' }).getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('.update-card').count()).toBe(0);
    const again = await start();
    await again.locator('.home-side .update-setting').waitFor();
    await again.waitForTimeout(500);
    expect(asked).toBe(0);
  });

  it('says nothing when the check fails, and logs it', async () => {
    release = 503;
    const page = await start();
    await page.getByRole('button', { name: 'Yes, tell me' }).click();
    await until(async () => asked > 0);
    await page.locator('.home-side .update-setting').waitFor();
    const log = path.join(dir, 'profile', 'logs', 'rezzo.log');
    await until(async () => (await readFile(log, 'utf8').catch(() => '')).includes('HTTP 503'));
    expect(await page.locator('.update-card').count()).toBe(0);
  });
});

describe('downloading a new version', () => {
  /** Says yes to the question with the feed set, and waits for the offer. */
  async function offered() {
    const page = await start({ REZZO_UPDATE_FEED: `${origin()}/feed/` });
    await page.getByRole('button', { name: 'Yes, tell me' }).click();
    const card = page.locator('.update-card');
    await card.getByRole('heading', { name: 'Rezzo 99.0.0 is out' }).waitFor();
    return card;
  }

  it('downloads with progress, then offers to restart', async () => {
    pieceDelay = 60;
    const card = await offered();
    expect(await card.getByRole('link', { name: "What's new" }).getAttribute('href')).toBe('https://github.com/dzonyv/rezzo/releases/tag/v99.0.0');
    await card.getByRole('button', { name: 'Download and install' }).click();
    await card.getByRole('heading', { name: 'Downloading Rezzo 99.0.0' }).waitFor();
    await card.getByRole('progressbar').waitFor();
    await card.getByRole('heading', { name: 'Rezzo 99.0.0 is ready' }).waitFor({ timeout: 20_000 });
    await card.getByRole('button', { name: 'Restart and install' }).waitFor();
    await card.getByRole('button', { name: 'Later' }).click();
    await card.waitFor({ state: 'detached' });
  });

  it('goes back to the offer when cancelled', async () => {
    pieceDelay = 200;
    const card = await offered();
    await card.getByRole('button', { name: 'Download and install' }).click();
    await card.getByRole('button', { name: 'Cancel' }).click();
    await card.getByRole('button', { name: 'Download and install' }).waitFor();
  });

  it('says so when the download is broken, and offers to try again', async () => {
    installerSha512 = createHash('sha512').update('something else').digest('base64');
    const card = await offered();
    await card.getByRole('button', { name: 'Download and install' }).click();
    await card.getByRole('heading', { name: "The download didn't work" }).waitFor({ timeout: 20_000 });
    await card.getByRole('button', { name: 'Try again' }).waitFor();
    const log = await readFile(path.join(dir, 'profile', 'logs', 'rezzo.log'), 'utf8');
    expect(log).toContain("couldn't download version 99.0.0");
  });
});
