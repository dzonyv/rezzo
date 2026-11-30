/**
 * The new version notice on the home screen, against a local server that
 * answers like GitHub's latest release API: nothing is asked before the
 * user says yes, a newer release shows a card, and closing it is kept.
 */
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

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
  asked = 0;
  release = { tag_name: 'v99.0.0', draft: false, prerelease: false };
  server = createServer((_req, res) => {
    asked++;
    if (typeof release === 'number') res.writeHead(release).end();
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(release));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  await stopApp(app);
  app = undefined;
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function start() {
  await stopApp(app);
  const launched = await launchApp(dir, '', { REZZO_RELEASES_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/latest` });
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
    expect(await card.getByRole('link', { name: 'Open on GitHub' }).getAttribute('href')).toBe('https://github.com/dzonyv/rezzo/releases/tag/v99.0.0');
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
