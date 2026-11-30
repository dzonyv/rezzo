import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallState } from '../shared/updates.ts';

let dir: string;
let packaged = true;
const sent: InstallState[] = [];

vi.mock('electron', () => ({
  app: {
    getPath: () => dir,
    get isPackaged() {
      return packaged;
    },
  },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: (_c: string, state: InstallState) => sent.push(state) } }] },
  ipcMain: { handle: () => {} },
}));

/** What the fake updater does when asked: the version the feed has, and how the download goes. */
const feed = {
  version: '0.2.0',
  available: true,
  download: (_updater: FakeUpdater, _token: FakeToken): Promise<string[]> => Promise.resolve(['file']),
};
/** The updaters install.ts made; it makes one at most. */
const made: FakeUpdater[] = [];

class FakeToken {
  cancelled = false;
  cancel() {
    this.cancelled = true;
  }
}

class FakeUpdater {
  listeners = new Map<string, (p: unknown) => void>();
  autoInstallOnAppQuit = false;
  installed: [boolean, boolean] | null = null;
  constructor() {
    made.push(this);
  }
  on(event: string, listener: (p: unknown) => void) {
    this.listeners.set(event, listener);
  }
  checkForUpdates() {
    return Promise.resolve({ isUpdateAvailable: feed.available, updateInfo: { version: feed.version } });
  }
  downloadUpdate(token: FakeToken) {
    return feed.download(this, token);
  }
  quitAndInstall(silent: boolean, runAfter: boolean) {
    this.installed = [silent, runAfter];
  }
}

vi.mock('electron-updater', () => ({ NsisUpdater: FakeUpdater, CancellationToken: FakeToken }));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-install-'));
  vi.resetModules();
  packaged = true;
  sent.length = 0;
  made.length = 0;
  Object.assign(feed, { version: '0.2.0', available: true, download: () => Promise.resolve(['file']) });
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe('installing a newer version', () => {
  it('downloads, then installs silently and starts the new version', async () => {
    const install = await import('./install.ts');
    expect(install.installState()).toEqual({ phase: 'idle' });
    await install.startDownload();
    expect(sent.map((s) => s.phase)).toEqual(['downloading', 'ready']);
    expect(install.installState()).toEqual({ phase: 'ready', version: '0.2.0' });
    // Not installed yet: it waits for the button, or for the app to quit.
    expect(made[0]!.installed).toBeNull();
    expect(made[0]!.autoInstallOnAppQuit).toBe(true);
    let approved = 0;
    await install.installNow(() => approved++);
    expect(made[0]!.installed).toEqual([true, true]);
    expect(approved).toBe(1);
  });

  it('passes progress on, a few times a second at most', async () => {
    feed.download = (updater) => {
      const progress = updater.listeners.get('download-progress')!;
      for (let i = 1; i <= 50; i++) progress({ transferred: i * 1000, total: 50_000, bytesPerSecond: 10_000 });
      return Promise.resolve(['file']);
    };
    const install = await import('./install.ts');
    await install.startDownload();
    const progress = sent.filter((s) => s.phase === 'downloading');
    expect(progress.length).toBeLessThanOrEqual(2);
    expect(progress.at(-1)).toMatchObject({ transferred: 1000, total: 50_000 });
  });

  it('goes back to the offer when cancelled', async () => {
    feed.download = (_u, token) =>
      new Promise((_resolve, reject) => {
        const wait = setInterval(() => {
          if (!token.cancelled) return;
          clearInterval(wait);
          reject(Object.assign(new Error('cancelled'), { name: 'CancellationError' }));
        }, 5);
      });
    const install = await import('./install.ts');
    const running = install.startDownload();
    await vi.waitFor(() => expect(install.installState().phase).toBe('downloading'));
    install.cancelDownload();
    await running;
    expect(install.installState()).toEqual({ phase: 'idle' });
    await expect(readFile(path.join(dir, 'logs', 'rezzo.log'), 'utf8')).rejects.toThrow();
  });

  it('reports a failed download and logs it, and can try again', async () => {
    feed.download = () => Promise.reject(new Error('net::ERR_CONNECTION_RESET'));
    const install = await import('./install.ts');
    await install.startDownload();
    expect(install.installState()).toEqual({ phase: 'failed', version: '0.2.0' });
    expect(await readFile(path.join(dir, 'logs', 'rezzo.log'), 'utf8')).toContain('ERR_CONNECTION_RESET');
    feed.download = () => Promise.resolve(['file']);
    await install.startDownload();
    expect(install.installState()).toEqual({ phase: 'ready', version: '0.2.0' });
  });

  it('fails when the feed has nothing newer', async () => {
    feed.available = false;
    const install = await import('./install.ts');
    await install.startDownload();
    expect(install.installState().phase).toBe('failed');
    expect(await readFile(path.join(dir, 'logs', 'rezzo.log'), 'utf8')).toContain('no newer version');
  });

  it('downloads once when pressed twice', async () => {
    let downloads = 0;
    feed.download = () => {
      downloads++;
      return Promise.resolve(['file']);
    };
    const install = await import('./install.ts');
    await Promise.all([install.startDownload(), install.startDownload()]);
    expect(downloads).toBe(1);
    expect(install.installState().phase).toBe('ready');
  });

  it("doesn't quit, or let the window close unasked, with nothing downloaded", async () => {
    const install = await import('./install.ts');
    let approved = 0;
    await install.installNow(() => approved++);
    expect(approved).toBe(0);
  });

  it('does nothing run from source', async () => {
    packaged = false;
    const install = await import('./install.ts');
    expect(install.installState()).toEqual({ phase: 'unavailable' });
    await install.startDownload();
    expect(made).toEqual([]);
  });
});
