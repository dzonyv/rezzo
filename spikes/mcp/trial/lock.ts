/** One process at a time works on the real episodes: timed runs mustn't share the computer, and judging waits for them. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { trialDir } from './episode.ts';
import { EPISODES } from './rules.ts';

const file = path.join(trialDir, 'running.lock');

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs `work` with the lock when one of the episodes is real; a lock whose process is gone is taken over. */
export async function alone<T>(episodes: readonly string[], work: () => Promise<T>): Promise<T> {
  if (!episodes.some((name) => (EPISODES as readonly string[]).includes(name))) return work();
  await mkdir(trialDir, { recursive: true });
  const holder = Number(await readFile(file, 'utf8').catch(() => '0'));
  if (holder && alive(holder)) throw new Error(`The trial is running already (process ${holder})`);
  await rm(file, { force: true });
  await writeFile(file, String(process.pid), { flag: 'wx' });
  try {
    return await work();
  } finally {
    await rm(file, { force: true });
  }
}
