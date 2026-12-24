/**
 * End-to-end checks against the built app (`npm run build` first).
 * Each test gets a fresh user data folder.
 */
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RezzoApi } from '../src/shared/api.ts';
import { appToLaunch, removeDir, stopApp, until } from './helpers.ts';

/** `window` inside page.evaluate(); this config has no DOM types. */
type PageGlobal = typeof globalThis & { rezzo: RezzoApi; require?: unknown };

let userData: string;
let app: ElectronApplication | undefined;

async function launch(rendererUrl = ''): Promise<ElectronApplication> {
  app = await electron.launch({
    ...appToLaunch(),
    env: { ...process.env, REZZO_USER_DATA: userData, ELECTRON_RENDERER_URL: rendererUrl },
  });
  return app;
}

/** Closes the window from the main process and waits for the app to end, which it must do without the renderer's help. */
async function closesOnItsOwn(launched: ElectronApplication): Promise<void> {
  // No time limit of its own: after its code is done, the process can take tens of seconds to end on a busy machine.
  const closed = launched.waitForEvent('close', { timeout: 0 });
  await launched.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await closed;
  app = undefined;
}

beforeEach(async () => {
  userData = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
});

afterEach(async () => {
  await stopApp(app);
  app = undefined;
  await removeDir(userData);
});

describe('app', () => {
  it('starts with a sandboxed renderer', async () => {
    const page = await (await launch()).firstWindow();
    await page.locator('h1').waitFor();
    expect(await page.locator('.wordmark').textContent()).toBe('Rezzo');
    expect(await page.evaluate(() => typeof (globalThis as PageGlobal).require)).toBe('undefined');
    expect(await page.evaluate(() => typeof (globalThis as PageGlobal).rezzo.invoke)).toBe('function');
  });

  it('shows the changelog from the version, and opens links in the browser', async () => {
    const launched = await launch();
    const page = await launched.firstWindow();
    const { version } = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
    await page.getByRole('button', { name: version }).click();
    const dialog = page.getByRole('dialog', { name: 'Changelog' });
    await dialog.waitFor();
    expect(await dialog.locator('h3').first().textContent()).toBe(version);
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog.isVisible()).toBe(false);

    // The browser gets the link; the app's page stays where it is.
    await launched.evaluate(({ shell }) => {
      (globalThis as { opened?: string[] }).opened = [];
      shell.openExternal = async (url: string) => void (globalThis as { opened?: string[] }).opened!.push(url);
    });
    await page.getByRole('link', { name: 'Nikola' }).click();
    await expect.poll(() => launched.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(['https://github.com/dzonyv']);
    // The licenses are the copy next to the app, not a web page.
    await launched.evaluate(({ shell }) => {
      (globalThis as { paths?: string[] }).paths = [];
      shell.openPath = async (file: string) => ((globalThis as { paths?: string[] }).paths!.push(file), '');
    });
    await page.getByRole('button', { name: 'Licenses' }).click();
    await expect.poll(() => launched.evaluate(() => (globalThis as { paths?: string[] }).paths?.[0] ?? '')).toMatch(/THIRD_PARTY_NOTICES.md$/);
    await expect.poll(() => launched.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(['https://github.com/dzonyv']);
    expect(page.url()).not.toContain('github.com');
  });

  // Playwright doesn't finish launching an installed app until its page has loaded.
  it.skipIf(process.env['REZZO_E2E_EXECUTABLE'])('closes straight away while the page is still loading', async () => {
    // A page that never arrives, so the renderer can't be listening yet.
    const server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const launched = await launch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      await until(() => launched.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length > 0));
      await closesOnItsOwn(launched);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('closes after the page crashed', async () => {
    const launched = await launch();
    await (await launched.firstWindow()).locator('h1').waitFor();
    await launched.evaluate(
      ({ BrowserWindow }) =>
        new Promise<void>((done) => {
          const { webContents } = BrowserWindow.getAllWindows()[0]!;
          webContents.once('render-process-gone', () => done());
          webContents.forcefullyCrashRenderer();
        }),
    );
    await closesOnItsOwn(launched);
    expect(await readFile(path.join(userData, 'logs', 'rezzo.log'), 'utf8')).toMatch(/error \[page\] gone: crashed/);
  });

  it('writes what went wrong to a log, and the Log button opens its folder', async () => {
    const launched = await launch();
    const page = await launched.firstWindow();
    await page.locator('h1').waitFor();
    const { version } = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
    const logged = () => readFile(path.join(userData, 'logs', 'rezzo.log'), 'utf8').catch(() => '');
    expect(await logged()).toContain(`info  [app] Rezzo ${version}, Electron`);
    await expect.poll(logged).toMatch(/info {2}\[gpu\] .+/);

    // The page's errors, a message of two lines indented under its first, and a handler that fails.
    await page.evaluate(() => console.error('Something broke\non two lines'));
    await expect.poll(logged).toMatch(/error \[page\] Something broke\n {4}on two lines/);
    await page.evaluate(() => (globalThis as PageGlobal).rezzo.invoke('fonts:read', 'missing.ttf').catch(() => undefined));
    await expect.poll(logged).toMatch(/error \[fonts:read\]/);

    await launched.evaluate(({ shell }) => {
      (globalThis as { paths?: string[] }).paths = [];
      shell.openPath = async (file: string) => ((globalThis as { paths?: string[] }).paths!.push(file), '');
    });
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await expect.poll(() => launched.evaluate(() => (globalThis as { paths?: string[] }).paths?.[0] ?? '')).toBe(path.join(userData, 'logs'));
  });

  it('leaves file paths out of the log, also out of one an older version wrote', async () => {
    const file = path.join(userData, 'logs', 'rezzo.log');
    await mkdir(path.dirname(file));
    await writeFile(file, '2026-11-18T10:00:00.000Z error [export] ffmpeg.exe exited with 1: D:\\Tajni gost\\a.mp4: No such file or directory\n');
    const page = await (await launch()).firstWindow();
    await page.locator('h1').waitFor();
    await page.evaluate(() => console.error("can't read C:\\Tajni gost\\Šećer 1.mp4: gone"));
    const logged = () => readFile(file, 'utf8');
    await expect.poll(logged).toContain("can't read [path].mp4: gone");
    expect(await logged()).toContain('exited with 1: [path].mp4: No such file or directory');
    expect(await logged()).not.toMatch(/Tajni|Šećer/);
  });

  it('closes while the page reloads', async () => {
    const launched = await launch();
    await (await launched.firstWindow()).locator('h1').waitFor();
    // No time limit of its own: after its code is done, the process can take tens of seconds to end on a busy machine.
    const closed = launched.waitForEvent('close', { timeout: 0 });
    // As the new page takes over, before it has had a chance to listen.
    await launched.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.webContents.once('did-navigate', () => win.close());
      win.webContents.reload();
    });
    await closed;
    app = undefined;
  });

  it('switches the UI language and remembers it', async () => {
    let page = await (await launch()).firstWindow();
    await page.getByRole('group', { name: 'Interface language' }).getByRole('button', { name: 'Srpski' }).click();
    await expect.poll(() => page.locator('.tagline').textContent()).toBe('Od cele epizode do vertikalnih klipova za Reels, TikTok i Shorts');

    const stored = JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8'));
    expect(stored.uiLanguage).toBe('sh');

    await app!.close();
    page = await (await launch()).firstWindow();
    await page.locator('h1').waitFor();
    await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('sr-Latn');
  });

  it('refuses channels outside the API', async () => {
    const page = await (await launch()).firstWindow();
    await page.locator('h1').waitFor();
    const error = await page.evaluate(() => {
      try {
        void ((globalThis as PageGlobal).rezzo.invoke as (c: string) => Promise<unknown>)('fs:read');
        return 'no error';
      } catch (e) {
        return String(e);
      }
    });
    expect(error).toMatch(/Unknown channel/);
  });
});
