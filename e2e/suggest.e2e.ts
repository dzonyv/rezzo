/**
 * Suggested clips: llama.cpp's server with a language model, started and
 * stopped by the media worker. The model here is stories260K (Andrej
 * Karpathy's TinyStories model from llama2.c, MIT, 1.2 MB, in the GGUF that
 * ggml-org converted for llama.cpp's own tests), passed in with
 * REZZO_SUGGEST_MODEL so CI downloads no gigabytes. It can't tell a good clip
 * from a bad one, so the first test checks the run (the server starts,
 * answers into the schema, stops, the result is cached) and the second the
 * list, from a cache file written by hand.
 *
 * On a machine without a GPU (CI) the app downloads llama.cpp's CPU build,
 * 25 MB, as it would for a user.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { install } from '../src/node/tools/download.ts';
import type { SuggestStatus } from '../src/shared/api.ts';
import type { Project } from '../src/shared/project.ts';
import { SUGGESTIONS_VERSION, type CachedSuggestions } from '../src/shared/suggest.ts';
import { answerOpenDialog, launchApp, makeTestVideo, removeDir, saveAndClose, stopApp } from './helpers.ts';

const run = promisify(execFile);

/** Pinned like a tools.json entry; kept in vendor/ between runs. */
const TINY_MODEL = {
  id: 'stories260K',
  kind: 'download',
  name: 'stories260K (llama2.c TinyStories), GGUF f32',
  url: 'https://huggingface.co/ggml-org/test-model-stories260K/resolve/479896ec924af6d40fd419ab8f4d1eb2101de00d/stories260K-f32.gguf',
  size: 1185376,
  sha256: '270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d',
  license: 'MIT',
  source: 'https://huggingface.co/karpathy/tinyllamas',
} as const;
const modelDir = path.resolve('vendor', 'e2e', TINY_MODEL.id);
const modelFile = path.join(modelDir, 'stories260K-f32.gguf');

let dir: string;
let app: ElectronApplication | undefined;
let page: Page;
let project: Project;

const projectButton = () => page.getByRole('button', { name: /sixty-seconds/ });
const suggestionsTab = () => page.getByRole('tab', { name: 'Suggestions' });
const cacheFile = () => path.join(dir, 'local', 'cache', project.source!.fingerprint, `suggestions.v${SUGGESTIONS_VERSION}.json`);

/** llama-server processes running this test's model. */
async function serversRunning(): Promise<number> {
  const { stdout } = await run('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='llama-server.exe'\" | ForEach-Object { $_.CommandLine }",
  ]);
  return stdout.split('\n').filter((line) => line.includes(modelFile)).length;
}

beforeAll(async () => {
  await install(TINY_MODEL, modelDir);
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
  const video = await makeTestVideo(path.join(dir, 'sixty-seconds.mp4'), { seconds: 60 });

  ({ app, page } = await launchApp(dir, '', { REZZO_SUGGEST_MODEL: modelFile }));
  await answerOpenDialog(app, video);
  await page.getByRole('button', { name: 'New project' }).click();
  const file = path.join(dir, 'sixty-seconds.rezzo');
  await saveAndClose(app, page, file);

  project = JSON.parse(await readFile(file, 'utf8')) as Project;
  // 118 words over a minute, a sentence of ten words every five seconds.
  const words = Array.from({ length: 118 }, (_, i) => ({ text: `reč${i}${i % 10 === 9 ? '.' : ''}`, start: 0.2 + i * 0.5, end: 0.6 + i * 0.5, p: 0.9 }));
  project.transcript = {
    language: 'sr',
    model: 'test',
    createdAt: new Date().toISOString(),
    startShift: -0.1,
    segments: [0, 1, 2, 3, 4, 5].map((s) => {
      const part = words.slice(s * 20, s * 20 + 20);
      return { start: part[0]!.start, end: part.at(-1)!.end, words: part };
    }),
  };
  await writeFile(file, JSON.stringify(project));
  await projectButton().click();
  await page.locator('.transcript .w').first().waitFor();
}, 5 * 60_000);

afterAll(async () => {
  await stopApp(app);
  await removeDir(dir);
});

describe('suggested clips', () => {
  it('runs the model on the transcript, stops it and keeps the result', { timeout: 5 * 60_000 }, async () => {
    // The voices are part of what the suggestions are kept under; with them found, asking twice is asking the same.
    await expect.poll(() => page.locator('.voice-list li').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await suggestionsTab().click();
    await page.getByRole('button', { name: 'Suggest clips' }).click();
    // This model finds nothing worth a clip; what matters is that the run ends well.
    await page.getByText('Nothing in this episode stood out as a clip.').waitFor({ timeout: 4 * 60_000 });
    await page.getByRole('button', { name: 'Suggest again' }).waitFor();

    const cached = JSON.parse(await readFile(cacheFile(), 'utf8')) as CachedSuggestions;
    expect(cached).toMatchObject({ version: SUGGESTIONS_VERSION, suggestions: [] });
    expect(cached.key).toMatch(/^[0-9a-f]{64}$/);
    await expect.poll(serversRunning).toBe(0);
    // Without a GPU it was the CPU build, downloaded just now; with one, the build that ships with the app.
    type Rezzo = { rezzo: { invoke(channel: 'suggest:status'): Promise<SuggestStatus> } };
    const { device } = await page.evaluate(() => (globalThis as unknown as Rezzo).rezzo.invoke('suggest:status'));
    expect(existsSync(path.join(dir, 'local', 'tools', 'llama-cpu', '.installed'))).toBe(device === 'cpu');

    // Asked again with nothing changed, the cache answers without starting the model.
    await page.getByRole('button', { name: 'Suggest again' }).click();
    await page.getByText('Nothing in this episode stood out as a clip.').waitFor();
    expect(await serversRunning()).toBe(0);
  });

  it('lists the cached suggestions when the episode opens, and selects one\'s words', async () => {
    const cached: CachedSuggestions = {
      version: SUGGESTIONS_VERSION,
      key: '0'.repeat(64),
      createdAt: new Date().toISOString(),
      suggestions: [
        { start: 20.2, end: 40.1, title: 'Druga trećina', rank: 1 },
        { start: 0.2, end: 20.1, title: 'Početak', rank: 2 },
      ],
    };
    await writeFile(cacheFile(), JSON.stringify(cached));
    await page.getByRole('button', { name: 'Close project' }).click();
    await projectButton().click();
    await page.locator('.transcript .w').first().waitFor();

    await suggestionsTab().click();
    const items = page.locator('.suggestion-list li');
    await expect.poll(() => items.allTextContents()).toEqual(['Druga trećina0:20 · 0:19 long', 'Početak0:00 · 0:19 long']);

    await items.first().getByRole('button').click();
    const selected = page.locator('.transcript .w.selected');
    await expect.poll(() => selected.count()).toBe(40);
    expect((await selected.first().textContent())?.trim()).toBe('reč40');
    expect((await selected.last().textContent())?.trim()).toBe('reč79.');
    await page.locator('.selection-bar').getByRole('button', { name: 'Make clip' }).waitFor();
  });
});
