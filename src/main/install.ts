/**
 * Getting a newer version from inside the app, when the user presses
 * Download and install on the home screen's notice (main/updates.ts finds
 * it). electron-updater reads latest.yml from the GitHub release, downloads
 * the installer (only the changed blocks when both releases have a
 * .blockmap), checks its sha512 and runs it silently, now or when the app
 * quits. Until the installer is code-signed there's no signature to check;
 * with signing, `publisherName` in electron-builder.yml makes it required.
 *
 * Nothing happens on its own: there's no download before the click.
 */
import { app } from 'electron';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CancellationToken, NsisUpdater } from 'electron-updater';
import type { InstallState } from '../shared/updates.ts';
import { broadcast } from './ipc.ts';
import { errorText, isCancel, log } from './log.ts';

/** Progress reaches the page at most this often. */
const PROGRESS_EVERY_MS = 250;

/**
 * Tests serve a feed of their own (latest.yml and a file) from here, with
 * the app run from the build. Run that way the updater compares against
 * Electron's version, not Rezzo's, so the feed's version must be above both.
 */
const testFeed = (): string | undefined => process.env['REZZO_UPDATE_FEED'] || undefined;

/** A packaged app has resources/app-update.yml, written by electron-builder; run from source there's nothing to update. */
const installable = (): boolean => app.isPackaged || testFeed() !== undefined;

let state: InstallState = { phase: 'idle' };
let updater: Promise<NsisUpdater> | undefined;
let cancelToken: CancellationToken | undefined;
let lastProgress = 0;

function setState(next: InstallState): void {
  state = next;
  broadcast('update:changed', next);
}

export function installState(): InstallState {
  return installable() ? state : { phase: 'unavailable' };
}

function getUpdater(): Promise<NsisUpdater> {
  // Loaded on first use: it reads the app's version when it's made, and nothing needs it before the click.
  updater ??= (async () => {
    const { NsisUpdater } = await import('electron-updater');
    const made = new NsisUpdater();
    made.autoDownload = false;
    made.allowPrerelease = false;
    made.allowDowngrade = false;
    // The release has the full installer, not a web installer.
    made.disableWebInstaller = true;
    // Downloaded and not installed yet: it goes in when the app quits, as the notice says.
    made.autoInstallOnAppQuit = true;
    // Its own chatter stays out of the log; failures are written once, below.
    made.logger = { info: () => {}, warn: (m: unknown) => log('warn', 'install', String(m)), error: () => {} };
    const feed = testFeed();
    if (feed) {
      const config = path.join(app.getPath('userData'), 'test-app-update.yml');
      await writeFile(config, `provider: generic\nurl: ${JSON.stringify(feed)}\nupdaterCacheDirName: rezzo-updater-test\n`);
      made.forceDevUpdateConfig = true;
      made.updateConfigPath = config;
      // What a test downloads isn't an installer; quitting must not run it.
      made.autoInstallOnAppQuit = false;
    }
    made.on('download-progress', (p: { transferred: number; total: number; bytesPerSecond: number }) => {
      const now = Date.now();
      if (state.phase !== 'downloading' || now - lastProgress < PROGRESS_EVERY_MS) return;
      lastProgress = now;
      setState({ ...state, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond });
    });
    return made;
  })();
  return updater;
}

/** The download being started or running; a second press joins it. */
let running: Promise<void> | undefined;

/** Finds the newest release in its feed and downloads it; the page follows along through 'update:changed'. */
export function startDownload(): Promise<void> {
  if (!installable() || state.phase === 'ready') return Promise.resolve();
  running ??= download().finally(() => {
    running = undefined;
  });
  return running;
}

async function download(): Promise<void> {
  let version = state.phase === 'failed' ? state.version : '';
  try {
    const made = await getUpdater();
    const found = await made.checkForUpdates();
    if (!found?.isUpdateAvailable) throw new Error(`no newer version to download (the feed has ${found?.updateInfo.version ?? 'nothing'})`);
    version = found.updateInfo.version;
    const { CancellationToken } = await import('electron-updater');
    cancelToken = new CancellationToken();
    lastProgress = 0;
    setState({ phase: 'downloading', version, transferred: 0, total: 0, bytesPerSecond: 0 });
    await made.downloadUpdate(cancelToken);
    setState({ phase: 'ready', version });
  } catch (e) {
    if (cancelToken?.cancelled || isCancel(e)) {
      setState({ phase: 'idle' });
    } else {
      log('error', 'install', `couldn't download version ${version || '(unknown)'}: ${errorText(e)}`);
      setState({ phase: 'failed', version });
    }
  } finally {
    cancelToken = undefined;
  }
}

export function cancelDownload(): void {
  cancelToken?.cancel();
}

/**
 * Quits and runs the installer silently; it starts the new version when
 * it's done. Only from the home screen, where nothing is left unsaved:
 * `beforeQuit` lets the window close without asking, and is called only
 * when it really quits.
 */
export async function installNow(beforeQuit: () => void): Promise<void> {
  if (state.phase !== 'ready' || !updater) return;
  const ready = await updater;
  beforeQuit();
  ready.quitAndInstall(true, true);
}
