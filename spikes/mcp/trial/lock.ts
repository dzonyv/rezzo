/** One process at a time works on the real episodes: timed runs mustn't share the computer, and judging waits for them. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { trialDir } from './episode.ts';
import { EPISODES } from './rules.ts';

const file = path.join(trialDir, 'running.lock');

/**
 * Runs `work` with the lock when one of the episodes is real. A lock left by a
 * process that was killed isn't taken over: two could do that at once.
 */
export async function alone<T>(episodes: readonly string[], work: () => Promise<T>): Promise<T> {
  if (!episodes.some((name) => (EPISODES as readonly string[]).includes(name))) return work();
  await mkdir(trialDir, { recursive: true });
  try {
    await writeFile(file, String(process.pid), { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    throw new Error(`The trial is running already, as process ${await readFile(file, 'utf8').catch(() => '?')}. If that process is gone, delete ${file}`);
  }
  try {
    return await work();
  } finally {
    await rm(file, { force: true });
  }
}
