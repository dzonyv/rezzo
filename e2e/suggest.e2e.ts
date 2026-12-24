/**
 * Suggested clips: llama.cpp's server with a language model, started and
 * stopped by the media worker, and the Suggestions tab. The model here is
 * stories260K (Andrej Karpathy's TinyStories model from llama2.c, MIT,
 * 1.2 MB, in the GGUF that ggml-org converted for llama.cpp's own tests),
 * passed in with REZZO_SUGGEST_MODEL so CI downloads no gigabytes. It can't
 * tell a good clip from a bad one, so the first test checks the run (the
 * server starts, answers into the schema, stops, the result is cached) and
 * the others the cards, from a cache file written by hand.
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
import type { SuggestWorkerProgress, WorkerReply } from '../src/shared/worker-api.ts';
import { answerOpenDialog, ffmpegExe, launchApp, removeDir, running, saveAndClose, stopApp } from './helpers.ts';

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
let file: string;
/** What the cache keeps the first run's suggestions under: these words with these voices. */
let key = '0'.repeat(64);

const projectButton = () => page.getByRole('button', { name: /twenty-minutes/ });
const suggestionsTab = () => page.getByRole('tab', { name: /Suggestions/ });
const cards = () => page.locator('.suggestion-list .suggestion');
const titles = () => page.locator('.suggestion-list .suggestion .title').allTextContents();
const cacheFile = () => path.join(dir, 'local', 'cache', project.source!.fingerprint, `suggestions.v${SUGGESTIONS_VERSION}.json`);

type Main = typeof globalThis & { llamaPids: number[] };

/**
 * Notes the process id of every llama-server the app starts: the media
 * worker tells main as soon as it has one. Asking Windows for the process
 * list instead (Get-CimInstance in PowerShell) can stall: on CI it once gave
 * no answer in ten seconds. Call this before anything starts the worker.
 */
async function watchServers(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ utilityProcess }) => {
    const pids: number[] = ((globalThis as Main).llamaPids = []);
    const fork = utilityProcess.fork.bind(utilityProcess);
    utilityProcess.fork = (...args) => {
      const worker = fork(...args);
      worker.on('message', (reply: WorkerReply) => {
        const progress = reply.type === 'progress' ? (reply.progress as Partial<SuggestWorkerProgress> | undefined) : undefined;
        if (progress?.phase === 'server') pids.push(progress.pid!);
      });
      return worker;
    };
  });
}

/** The process ids of the llama-servers started so far, stopped ones too. */
const serversStarted = (): Promise<number[]> => app!.evaluate(() => (globalThis as Main).llamaPids);

async function saved(): Promise<Project> {
  await page.keyboard.press('Control+S');
  await expect.poll(() => page.locator('.topbar .dirty').count()).toBe(0);
  return JSON.parse(await readFile(file, 'utf8')) as Project;
}

/** Closes the project and opens it again, which reads the suggestions from the cache. */
async function reopen(): Promise<void> {
  await page.getByRole('button', { name: 'Close project' }).click();
  await projectButton().click();
  await page.locator('.transcript .w').first().waitFor();
  await suggestionsTab().click();
}

/**
 * Four suggestions in the cache, best first, kept under the key of the
 * words as they are. The episode lasts 20 minutes, so three show at a time
 * (ten per hour).
 */
async function cacheSuggestions(): Promise<void> {
  const cached: CachedSuggestions = {
    version: SUGGESTIONS_VERSION,
    key,
    createdAt: new Date().toISOString(),
    suggestions: [
      { start: 20.2, end: 40.1, title: 'Druga trećina', rank: 1 },
      { start: 0.2, end: 20.1, title: 'Početak', rank: 2 },
      { start: 40.2, end: 59.1, title: 'Kraj', rank: 3 },
      { start: 5.2, end: 25.1, title: 'Preklapa se sa početkom', rank: 4 },
    ],
  };
  await writeFile(cacheFile(), JSON.stringify(cached));
}

beforeAll(async () => {
  await install(TINY_MODEL, modelDir);
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
  // Twenty minutes of a grey picture and a tone, small and quick to make; the words are in the first minute.
  const video = path.join(dir, 'twenty-minutes.mp4');
  await run(ffmpegExe(), [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=gray:size=160x90:rate=10:duration=1200',
    '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=16000:duration=1200',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video,
  ]);

  ({ app, page } = await launchApp(dir, '', { REZZO_SUGGEST_MODEL: modelFile }));
  await watchServers(app);
  await answerOpenDialog(app, video);
  await page.getByRole('button', { name: 'New project' }).click();
  file = path.join(dir, 'twenty-minutes.rezzo');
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
    await suggestionsTab().click();
    // The first-run card says what it does. The test's model needs no download, but without a GPU (CI) the CPU build does.
    type Rezzo = { rezzo: { invoke(channel: 'suggest:status'): Promise<SuggestStatus> } };
    const { device, downloadBytes } = await page.evaluate(() => (globalThis as unknown as Rezzo).rezzo.invoke('suggest:status'));
    expect(downloadBytes > 0).toBe(device === 'cpu');
    await page.getByRole('heading', { name: 'Suggested clips' }).waitFor();
    await page.getByRole('button', { name: downloadBytes > 0 ? 'Download and suggest' : 'Suggest clips' }).click();
    // This model finds nothing worth a clip; what matters is that the run ends well.
    await page.getByText('Nothing in this episode stood out as a clip.').waitFor({ timeout: 4 * 60_000 });

    const cached = JSON.parse(await readFile(cacheFile(), 'utf8')) as CachedSuggestions;
    expect(cached).toMatchObject({ version: SUGGESTIONS_VERSION, suggestions: [] });
    expect(cached.key).toMatch(/^[0-9a-f]{64}$/);
    key = cached.key;
    const servers = await serversStarted();
    expect(servers).not.toEqual([]);
    // Without a real id, `running` would say it's stopped.
    expect(servers.every((pid) => Number.isInteger(pid) && pid > 0)).toBe(true);
    await expect.poll(() => servers.filter(running)).toEqual([]);
    // Without a GPU it was the CPU build, downloaded just now; with one, the build that ships with the app.
    expect(existsSync(path.join(dir, 'local', 'tools', 'llama-cpu', '.installed'))).toBe(device === 'cpu');

    // Opened again, the episode shows what the cache has, without the model.
    await reopen();
    await page.getByText('Nothing in this episode stood out as a clip.').waitFor();
    expect(await serversStarted()).toEqual(servers);
  });

  it('shows the cached suggestions as cards and marks, and a card selects its words', async () => {
    await cacheSuggestions();
    await reopen();
    await page.getByText('From the transcript, best first').waitFor();
    expect(await page.locator('.suggest-stale').count()).toBe(0);

    await expect.poll(titles).toEqual(['Druga trećina', 'Početak', 'Kraj']);
    expect(await cards().first().locator('.meta').textContent()).toBe('0:20 · 0:19');
    expect(await suggestionsTab().textContent()).toBe('Suggestions 3');
    expect(await page.locator('.strip-suggestions button').count()).toBe(3);

    await cards().first().getByRole('button', { name: /Druga trećina/ }).click();
    const selected = page.locator('.transcript .w.selected');
    await expect.poll(() => selected.count()).toBe(40);
    expect((await selected.first().textContent())?.trim()).toBe('reč40');
    expect((await selected.last().textContent())?.trim()).toBe('reč79.');
    await expect.poll(() => page.locator('.selection-bar').textContent()).toMatch(/^Suggestion: 0:20/);
    expect(await cards().first().getAttribute('class')).toContain('on');

    // The mark on the strip does the same for its suggestion.
    await page.getByRole('button', { name: 'Suggestion: Kraj' }).click();
    await expect.poll(() => selected.first().textContent()).toMatch(/reč80/);
    expect(await cards().nth(2).getAttribute('class')).toContain('on');
    await page.locator('.selection-bar').getByRole('button', { name: 'Clear' }).click();
  });

  it('dismisses a suggestion for good, as one undo step', async () => {
    await cards().nth(1).getByRole('button', { name: 'Dismiss suggestion' }).click();
    // The next one comes up, except the one that is the same moment as a dismissed one.
    await expect.poll(titles).toEqual(['Druga trećina', 'Kraj']);
    expect((await saved()).suggestions.dismissed).toEqual([{ start: 0.2, end: 20.1 }]);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(titles).toEqual(['Druga trećina', 'Početak', 'Kraj']);

    // Dismissed from the selection bar, and still dismissed after opening the episode again.
    await cards().first().getByRole('button', { name: /Druga trećina/ }).click();
    await page.locator('.selection-bar').getByRole('button', { name: 'Dismiss' }).click();
    await expect.poll(titles).toEqual(['Početak', 'Kraj', 'Preklapa se sa početkom']);
    expect((await saved()).suggestions.dismissed).toEqual([{ start: 20.2, end: 40.1 }]);
    await reopen();
    await expect.poll(titles).toEqual(['Početak', 'Kraj', 'Preklapa se sa početkom']);
  });

  it('makes a clip from a suggestion, named after its title', async () => {
    await cards().nth(1).getByRole('button', { name: 'Make clip' }).click();
    await page.locator('.clip-stage button.back').click();

    const made = (await saved()).clips;
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ name: 'Kraj' });
    expect(made[0]!.start).toBeLessThanOrEqual(40.2);
    expect(made[0]!.end).toBeGreaterThanOrEqual(59.1);

    // A suggestion made into a clip leaves the list.
    await suggestionsTab().click();
    await expect.poll(titles).toEqual(['Početak', 'Preklapa se sa početkom']);
    expect(await page.getByRole('tab', { name: /Clips/ }).textContent()).toBe('Clips 1');
  });

  it('says the suggestions are stale once a word changes, and back after undo', async () => {
    await page.locator('.transcript .w').first().dblclick();
    await page.keyboard.type('promenjeno');
    await page.keyboard.press('Enter');
    await page.getByText(/changed after these were suggested/).waitFor();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.getByText(/changed after these were suggested/).count()).toBe(0);
  });
});
