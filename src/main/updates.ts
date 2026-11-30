/**
 * Asks GitHub whether a newer Rezzo is out, once a day at most and only
 * when the user said yes to it on the home screen. Nothing is downloaded
 * here: the home screen offers to (main/install.ts). A check that fails
 * (offline, GitHub down, rate limit) only leaves a line in the log.
 */
import { app, net } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
// Not app.getVersion(): run from source, that's Electron's own version.
import { version } from '../../package.json';
import {
  checkDue, EMPTY_UPDATE_STATE, LATEST_RELEASE_API, updateStateSchema, versionOfRelease, versionToOffer, type NewVersion, type UpdateState,
} from '../shared/updates.ts';
import { writeFileAtomic } from '../node/files.ts';
import { errorText, log } from './log.ts';
import { getSettings } from './settings.ts';

/** Long enough for a slow connection, short enough not to hang around. */
const TIMEOUT_MS = 15_000;

const stateFile = () => path.join(app.getPath('userData'), 'update-check.json');

/** Tests point this at a server of their own. */
const releaseUrl = (): string => process.env['REZZO_RELEASES_URL'] || LATEST_RELEASE_API;

/** What's kept between runs, as last read or written. */
let state: Promise<UpdateState> | undefined;
/** The last change still being written; the next one waits for it, so two can't undo each other. */
let saving: Promise<unknown> = Promise.resolve();
/** This run's check, however often the home screen asks; cleared when it fails, so a later visit tries again. */
let checked: Promise<void> | undefined;

function loadState(): Promise<UpdateState> {
  state ??= readFile(stateFile(), 'utf8').then(
    (text) => updateStateSchema.parse(JSON.parse(text)),
    () => EMPTY_UPDATE_STATE,
  ).catch(() => EMPTY_UPDATE_STATE);
  return state;
}

function saveState(patch: Partial<UpdateState>): Promise<void> {
  const mine = saving.then(async () => {
    const next = { ...(await loadState()), ...patch };
    state = Promise.resolve(next);
    try {
      await writeFileAtomic(stateFile(), JSON.stringify(next, null, 2));
    } catch (e) {
      log('warn', 'updates', `couldn't save the update check: ${errorText(e)}`);
    }
  });
  saving = mine;
  return mine;
}

/** GitHub's latest release, or null when it isn't one to offer. Throws when there's no usable answer. */
async function fetchLatest(): Promise<NewVersion | null> {
  const response = await net.fetch(releaseUrl(), {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Rezzo/${version}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // Never a cached answer from yesterday: once a day is already the limit.
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  return versionOfRelease(await response.json());
}

async function check(): Promise<void> {
  if (!checkDue((await loadState()).checkedAt, Date.now())) return;
  try {
    const latest = await fetchLatest();
    await saveState({ checkedAt: new Date().toISOString(), latest });
  } catch (e) {
    // Offline is ordinary: the user hears nothing, and the next visit to the home screen tries again.
    log('warn', 'updates', `couldn't check for a new version: ${errorText(e)}`);
    checked = undefined;
  }
}

/**
 * The newer version to tell the user about, or null. Asks GitHub when the
 * user agreed to it and the last answer is a day old; otherwise uses that
 * answer.
 */
export async function newVersion(): Promise<NewVersion | null> {
  if ((await getSettings()).updateCheck !== 'on') return null;
  checked ??= check();
  await checked;
  const { latest, dismissed } = await loadState();
  return versionToOffer(latest, version, dismissed);
}

/** The user closed the notice for this version; a later one is shown again. */
export async function dismissVersion(dismissed: unknown): Promise<void> {
  if (typeof dismissed !== 'string' || dismissed.length > 40) throw new Error('not a version');
  await saveState({ dismissed });
}
