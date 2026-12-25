/** The transcript's search in the clip editor's narrow drawer, at the smallest window, in both languages. */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openThreeShots, openTool, removeDir, saveAndClose, stopApp } from './helpers.ts';

let dir: string;
let app: ElectronApplication | undefined;
let page: Page;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
  ({ app, page } = await openThreeShots(dir));
});

afterAll(async () => {
  await stopApp(app);
  await removeDir(dir);
});

/** Types `query` and checks there's room to read it beside the counter, with every button still in the drawer. */
async function roomFor(query: string, counter: string): Promise<void> {
  await page.getByRole('searchbox').fill(query);
  await expect.poll(() => page.locator('.transcript-search .count').textContent()).toBe(counter);
  expect((await page.getByRole('searchbox').boundingBox())!.width).toBeGreaterThan(90);
  const drawer = (await page.locator('.transcript').boundingBox())!;
  const buttons = await page.locator('.transcript-search button').all();
  expect(buttons).toHaveLength(3);
  for (const button of buttons) {
    const box = (await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(drawer.x);
    expect(box.x + box.width).toBeLessThanOrEqual(drawer.x + drawer.width);
  }
}

it('keeps the query visible beside the counter in English', async () => {
  await openTool(page, 'Text');
  await roomFor('rec', '1 of 11');
  await roomFor('nema je', 'No matches');
});

it('and in Serbian', async () => {
  await saveAndClose(app!, page, path.join(dir, 'three-shots.rezzo'));
  await page.getByRole('group', { name: 'Interface language' }).getByRole('button', { name: 'Srpski' }).click();
  await page.getByRole('button', { name: /three-shots/ }).click();
  await page.locator('.clip-list li button').first().click();
  await openTool(page, 'Tekst');
  await roomFor('rec', '1 od 11');
  await roomFor('nema je', 'Nema rezultata');
});
