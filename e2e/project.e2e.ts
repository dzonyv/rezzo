/**
 * Project lifecycle against the built app. Native file dialogs are replaced
 * in the main process so the tests can choose the file.
 */
import { copyFile, mkdtemp, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUTOSAVE_MS } from '../src/renderer/src/project/recovery.ts';
import type { RezzoApi } from '../src/shared/api.ts';
import { PROJECT_FORMAT } from '../src/shared/project.ts';
import { answerOpenDialog, answerSaveDialog, holdSaveDialog, launchApp, type Launched, makeTestVideo, removeDir, stopApp } from './helpers.ts';

type PageGlobal = typeof globalThis & { rezzo: RezzoApi };

let fixtures: string;
let video: string;
let dir: string;
let app: ElectronApplication | undefined;

async function launch(): Promise<Launched> {
  const launched = await launchApp(dir);
  app = launched.app;
  return launched;
}

async function stop(): Promise<void> {
  await stopApp(app);
  app = undefined;
}

const nameField = (page: Page) => page.getByRole('textbox', { name: 'Project name' });

/** New project from `file` through the (stubbed) Open dialog. */
async function newProjectFrom(a: ElectronApplication, page: Page, file: string) {
  await answerOpenDialog(a, file);
  await page.getByRole('button', { name: 'New project' }).click();
}

beforeAll(async () => {
  fixtures = await mkdtemp(path.join(tmpdir(), 'rezzo-fixtures-'));
  video = await makeTestVideo(path.join(fixtures, 'test-episode.mp4'));
  return () => removeDir(fixtures);
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
});

afterEach(async () => {
  await stop();
  await removeDir(dir);
});

describe('projects', () => {
  it('starts from a video, renames with undo, saves and reopens', async () => {
    const { app: a, page } = await launch();
    await newProjectFrom(a, page, video);
    await expect.poll(() => nameField(page).inputValue()).toBe('test-episode');
    await expect.poll(() => page.locator('.source-panel dd').first().textContent()).toBe('0:03');
    expect(await page.locator('.source-panel').textContent()).toContain('640×360, 30 fps, h264');

    await nameField(page).fill('Episode 12');
    await nameField(page).press('Enter');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => nameField(page).inputValue()).toBe('test-episode');
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(() => nameField(page).inputValue()).toBe('Episode 12');

    const file = path.join(dir, 'episode.rezzo');
    await answerSaveDialog(a, file);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => JSON.parse(await readFile(file, 'utf8').catch(() => '{}')).name).toBe('Episode 12');
    await expect.poll(() => page.locator('.dirty').count()).toBe(0);
    await expect.poll(() => page.title()).toBe('Episode 12 — Rezzo');

    await page.getByRole('button', { name: 'Close project' }).click();
    await page.getByRole('button', { name: /Episode 12/ }).click();
    await expect.poll(() => nameField(page).inputValue()).toBe('Episode 12');
  });

  it("stops what's being made for the episode when the project is closed", async () => {
    const { app: a, page } = await launch();
    // Main's handler is swapped for one that only writes down what it was asked.
    await a.evaluate(({ ipcMain }) => {
      const g = globalThis as typeof globalThis & { stopped: unknown[] };
      g.stopped = [];
      ipcMain.removeHandler('episode:stop');
      ipcMain.handle('episode:stop', (_e, fingerprint) => void g.stopped.push(fingerprint));
    });
    const stopped = () => a.evaluate(() => (globalThis as typeof globalThis & { stopped: unknown[] }).stopped);
    await newProjectFrom(a, page, video);
    await expect.poll(() => nameField(page).inputValue()).toBe('test-episode');
    expect(await stopped()).toEqual([]);

    await page.getByRole('button', { name: 'Close project' }).click();
    const dontSave = page.getByRole('button', { name: "Don't save" });
    if (await dontSave.isVisible().catch(() => false)) await dontSave.click();
    await expect.poll(stopped).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
  });

  it('leaves a project opened during a save with its own file', async () => {
    const { app: a, page } = await launch();
    // Project B, saved, to open later.
    await newProjectFrom(a, page, video);
    const fileB = path.join(dir, 'b.rezzo');
    await answerSaveDialog(a, fileB);
    await nameField(page).fill('B');
    await nameField(page).press('Enter');
    await page.keyboard.press('Control+S');
    await expect.poll(() => page.locator('.dirty').count()).toBe(0);
    await page.getByRole('button', { name: 'Close project' }).click();

    // Project A, saved with Save As, whose dialog doesn't answer until the test says so.
    await newProjectFrom(a, page, video);
    await nameField(page).fill('A');
    await nameField(page).press('Enter');
    const fileA = path.join(dir, 'a.rezzo');
    const saveDialog = await holdSaveDialog(a, fileA);
    await page.keyboard.press('Control+Shift+S');
    await saveDialog.opened();

    // While A is being saved, B is opened, dropping A's changes.
    await answerOpenDialog(a, fileB);
    await page.keyboard.press('Control+O');
    await page.locator('dialog[open]').getByRole('button', { name: "Don't save" }).click();
    await expect.poll(() => nameField(page).inputValue()).toBe('B');
    await saveDialog.answer();
    await expect.poll(async () => JSON.parse(await readFile(fileA, 'utf8').catch(() => '{}')).name).toBe('A');

    // B is still B, with its own file: saving it doesn't write over A.
    await nameField(page).fill('B2');
    await nameField(page).press('Enter');
    await page.keyboard.press('Control+S');
    await expect.poll(async () => JSON.parse(await readFile(fileB, 'utf8')).name).toBe('B2');
    expect(JSON.parse(await readFile(fileA, 'utf8')).name).toBe('A');
    await expect.poll(() => page.title()).toBe('B2 — Rezzo');
  });

  it('checks the episode before conversion and before reusing a cached clip', async () => {
    const { page } = await launch();
    const file = path.join(dir, 'replaceable.mp4');
    await copyFile(video, file);
    const imported = await page.evaluate((f) => (globalThis as PageGlobal).rezzo.invoke('episode:import', f), file);
    if (!imported.ok) throw new Error(imported.error);
    const prepare = () => page.evaluate((s) => (globalThis as PageGlobal).rezzo.invoke('clip:prepare', s, { start: 0, end: 1 }), imported.source);
    const changed = { ok: false, error: 'failed', detail: expect.stringContaining('changed since it was imported') };
    await makeTestVideo(file, { seconds: 2 });
    await expect(prepare()).resolves.toMatchObject(changed);
    await copyFile(video, file);
    await expect(prepare()).resolves.toMatchObject({ ok: true });
    const bytes = await readFile(file);
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    await writeFile(file, bytes);
    await expect(prepare()).resolves.toMatchObject(changed);
    await copyFile(video, file);
    await expect(prepare()).resolves.toMatchObject({ ok: true });
  });

  it('refuses files without a picture', async () => {
    const { app: a, page } = await launch();
    const audio = await makeTestVideo(path.join(dir, 'only-sound.m4a'), { audioOnly: true });
    await newProjectFrom(a, page, audio);
    await expect.poll(() => page.locator('.notice.error').textContent()).toContain('has no picture');
  });

  it('keeps edits made while closing, even if the first save succeeds', async () => {
    const { app: a, page } = await launch();
    await newProjectFrom(a, page, video);
    await nameField(page).fill('First');
    const file = path.join(dir, 'first.rezzo');
    const saveDialog = await holdSaveDialog(a, file);
    await page.getByRole('button', { name: 'Close project' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click();
    await saveDialog.opened();
    await nameField(page).fill('Second');
    await saveDialog.answer();
    await page.locator('dialog[open]').getByRole('button', { name: 'Cancel' }).click();
    expect(await nameField(page).inputValue()).toBe('Second');
    expect(JSON.parse(await readFile(file, 'utf8')).name).toBe('First');
    expect(await page.locator('.dirty').count()).toBe(1);
  });

  it('finds the video again after it moved, but only the same video', async () => {
    const moved = path.join(dir, 'moved.mp4');
    await copyFile(video, path.join(dir, 'original.mp4'));
    let { app: a, page } = await launch();
    await newProjectFrom(a, page, path.join(dir, 'original.mp4'));
    await nameField(page).waitFor();
    const file = path.join(dir, 'p.rezzo');
    await answerSaveDialog(a, file);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => page.locator('.dirty').count()).toBe(0);
    await stop();

    await rename(path.join(dir, 'original.mp4'), moved);
    ({ app: a, page } = await launch());
    await page.getByRole('button', { name: /original/ }).click();
    await expect.poll(() => page.locator('.banner.warning').count()).toBe(1);

    const other = await makeTestVideo(path.join(dir, 'other.mp4'), { seconds: 2 });
    await answerOpenDialog(a, other);
    await page.getByRole('button', { name: 'Find it…' }).click();
    await expect.poll(() => page.locator('.notice.error').textContent()).toContain('different video');

    await answerOpenDialog(a, moved);
    await page.getByRole('button', { name: 'Find it…' }).click();
    await expect.poll(() => page.locator('.banner.warning').count()).toBe(0);
    expect(await page.locator('.source-panel h2').textContent()).toBe('moved.mp4');
  });

  it("doesn't make a preview copy of a video that moved, and plays it once it's found", async () => {
    const moved = path.join(dir, 'moved.mp4');
    await copyFile(video, path.join(dir, 'original.mp4'));
    let { app: a, page } = await launch();
    await newProjectFrom(a, page, path.join(dir, 'original.mp4'));
    await nameField(page).waitFor();
    await answerSaveDialog(a, path.join(dir, 'p.rezzo'));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => page.locator('.dirty').count()).toBe(0);
    await stop();

    await rename(path.join(dir, 'original.mp4'), moved);
    ({ app: a, page } = await launch());
    // Counts asks for a preview copy; the real one would start FFmpeg on a file that isn't there.
    await a.evaluate(({ ipcMain }) => {
      const g = globalThis as typeof globalThis & { previewsAsked: number };
      g.previewsAsked = 0;
      ipcMain.removeHandler('episode:preview');
      ipcMain.handle('episode:preview', () => {
        g.previewsAsked++;
        throw new Error('not in this test');
      });
    });
    await page.getByRole('button', { name: /original/ }).click();
    await expect.poll(() => page.locator('.banner.warning').count()).toBe(1);
    await expect.poll(() => page.locator('.player-message').textContent()).toBe("The video can't be found.");
    expect(await a.evaluate(() => (globalThis as typeof globalThis & { previewsAsked: number }).previewsAsked)).toBe(0);
    expect(await page.locator('.player video').count()).toBe(0);

    await answerOpenDialog(a, moved);
    await page.getByRole('button', { name: 'Find it…' }).click();
    await expect.poll(() => page.locator('.banner.warning').count()).toBe(0);
    await expect.poll(() => page.locator('.player-message').count()).toBe(0);
    const player = page.locator('.player video');
    await expect.poll(() => player.evaluate((v: { videoWidth: number }) => v.videoWidth)).toBe(640);
    await player.evaluate((v: { play(): Promise<void> }) => v.play());
    await expect.poll(() => player.evaluate((v: { currentTime: number }) => v.currentTime)).toBeGreaterThan(0.2);
    expect(await a.evaluate(() => (globalThis as typeof globalThis & { previewsAsked: number }).previewsAsked)).toBe(0);
  });

  it('asks about unsaved changes when the window closes', async () => {
    const { app: a, page } = await launch();
    await newProjectFrom(a, page, video);
    await nameField(page).fill('Draft');
    await nameField(page).press('Enter');

    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(await nameField(page).inputValue()).toBe('Draft');

    const closed = a.waitForEvent('close');
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    // The window can be gone before Playwright hears that its click went through.
    const click = page.getByRole('button', { name: "Don't save" }).click();
    await click.catch((e: unknown) => {
      if (!String(e).includes('has been closed')) throw e;
    });
    await closed;
    app = undefined;
  });

  it('has nothing unsaved after undoing back to the saved project, and closes without asking', async () => {
    const { app: a, page } = await launch();
    await newProjectFrom(a, page, video);
    const file = path.join(dir, 'undone.rezzo');
    await answerSaveDialog(a, file);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dirty = page.locator('.dirty');
    await expect.poll(() => dirty.count()).toBe(0);

    await nameField(page).fill('Draft');
    await nameField(page).press('Enter');
    await expect.poll(() => dirty.count()).toBe(1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => dirty.count()).toBe(0);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(() => dirty.count()).toBe(1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.title()).toBe('test-episode — Rezzo');

    const closed = a.waitForEvent('close');
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await closed;
    app = undefined;
  });

  /** A saved project with a recovery copy of one change, and another change whose copy is being written until `letAutosave`. */
  async function duringAutosave() {
    const { app: a, page } = await launch();
    // The page's clock can be moved on to the next autosave.
    await page.clock.install();
    await page.reload();
    await newProjectFrom(a, page, video);
    await answerSaveDialog(a, path.join(dir, 'closing.rezzo'));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dirty = page.locator('.dirty');
    await expect.poll(() => dirty.count()).toBe(0);
    const copies = () => readdir(path.join(dir, 'profile', 'recovery')).catch(() => []);

    await nameField(page).fill('First');
    await nameField(page).press('Enter');
    await expect.poll(() => dirty.count()).toBe(1);
    await page.clock.fastForward(AUTOSAVE_MS);
    await expect.poll(async () => (await copies()).length).toBe(1);

    // From here on, main's own handler only runs when the test says so.
    await a.evaluate(({ ipcMain }) => {
      type Handler = Parameters<typeof ipcMain.handle>[1];
      const g = globalThis as typeof globalThis & { autosaving: boolean; letAutosave: () => void };
      const autosave = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers.get('project:autosave')!;
      const allowed = new Promise<void>((resolve) => (g.letAutosave = resolve));
      g.autosaving = false;
      ipcMain.removeHandler('project:autosave');
      ipcMain.handle('project:autosave', async (...args) => {
        g.autosaving = true;
        await allowed;
        return autosave(...args) as unknown;
      });
    });
    await nameField(page).fill('Second');
    await nameField(page).press('Enter');
    await expect.poll(() => page.title()).toContain('Second');
    await page.clock.fastForward(AUTOSAVE_MS);
    await expect.poll(() => a.evaluate(() => (globalThis as typeof globalThis & { autosaving: boolean }).autosaving)).toBe(true);
    const letAutosave = () => a.evaluate(() => (globalThis as typeof globalThis & { letAutosave: () => void }).letAutosave());
    return { a, page, dirty, copies, letAutosave };
  }

  it.each(['undone', 'dropped'])('leaves no recovery copy of %s work when the window closes while one is being written', async (how) => {
    const { a, page, dirty, copies, letAutosave } = await duringAutosave();
    if (how === 'undone') {
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(() => dirty.count()).toBe(0);
    }
    const closed = a.waitForEvent('close');
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    if (how === 'dropped') await page.getByRole('button', { name: "Don't save" }).click();
    // Time to close too early in.
    await new Promise((r) => setTimeout(r, 500));
    await letAutosave();
    await closed;
    app = undefined;
    expect(await copies()).toEqual([]);
  });

  it("asks again about a change made after Don't save, while the window waits to close", async () => {
    const { a, page, letAutosave } = await duringAutosave();
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await page.getByRole('button', { name: "Don't save" }).click();
    await nameField(page).fill('Third');
    await nameField(page).press('Enter');
    await expect.poll(() => page.title()).toContain('Third');
    await letAutosave();
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(await nameField(page).inputValue()).toBe('Third');
  });

  /** Leaves a crash copy of a project called "Lost work" behind. */
  async function crashWithUnsavedWork(page: Page): Promise<void> {
    await page.evaluate(async (format) => {
      const project = { format: format as typeof PROJECT_FORMAT, id: '0b6f2a52-9d0c-4f39-8f39-7f0e2c9b1a11', name: 'Lost work', source: null, transcript: null, clips: [], assets: [], voices: { count: 'auto' as const, edits: [], picks: [] }, speech: 'ekavian' as const, suggestions: { dismissed: [] } };
      await (globalThis as PageGlobal).rezzo.invoke('project:autosave', project, null);
    }, PROJECT_FORMAT);
    await stop();
  }

  it('offers unsaved work after a crash', async () => {
    let { page } = await launch();
    await crashWithUnsavedWork(page);

    ({ page } = await launch());
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => nameField(page).inputValue()).toBe('Lost work');
    expect(await page.locator('.dirty').count()).toBe(1);
  });

  it('offers unsaved work from before an update', async () => {
    let { page } = await launch();
    await crashWithUnsavedWork(page);

    const recovery = path.join(dir, 'profile', 'recovery');
    const [name] = await readdir(recovery);
    const copy = JSON.parse(await readFile(path.join(recovery, name!), 'utf8')) as { project: { format: number } };
    copy.project.format = 10;
    await writeFile(path.join(recovery, name!), JSON.stringify(copy));

    ({ page } = await launch());
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => nameField(page).inputValue()).toBe('Lost work');
  });

  it('reports a file that is not a project', async () => {
    const { app: a, page } = await launch();
    const bogus = path.join(dir, 'bogus.rezzo');
    await writeFile(bogus, 'hello');
    await answerOpenDialog(a, bogus);
    await page.getByRole('button', { name: 'Open project…' }).click();
    await expect.poll(() => page.locator('.notice.error').textContent()).toContain("isn't a Rezzo project");
  });
});
