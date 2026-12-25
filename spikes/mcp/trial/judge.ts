/**
 * Makes the page the clips are judged on. It doesn't say who picked a clip,
 * where in the episode it is or how long it lasts.
 *
 *   node mcp/trial/judge.ts best|subject a b c
 *
 * Every stretch is there once, however many methods picked it, in random order.
 * The page works from the disk, keeps its place, and saves the answers as a
 * file for report.ts. It's made only when every run is in, failed ones too, and
 * keeps a copy of them in key.json, so nothing can go missing after judging.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { sameMoment } from '../../../src/shared/suggest.ts';
import { fingerprint } from '../../../src/workers/media/fingerprint.ts';
import { repoRoot } from '../../shared/paths.ts';
import { loadEpisode, loadJson, runFile, saveJson, trialDir, type Key, type Run } from './episode.ts';
import { alone } from './lock.ts';
import { EPISODES, METHODS, REPEATS, TASKS, type Task } from './rules.ts';
import { keyOf } from './score.ts';

/** Shown before and after the clip, for moving its ends. */
const ROOM = 20;

const [task, ...names] = process.argv.slice(2) as [Task, ...string[]];
if (!TASKS.includes(task) || !names.length) throw new Error('usage: node mcp/trial/judge.ts best|subject <episode>...');
if (names.some((n) => (EPISODES as readonly string[]).includes(n)) && [...names].sort().join() !== EPISODES.join()) throw new Error(`The real episodes are judged together: ${EPISODES.join(' ')}`);
names.sort(); // one page for the same episodes, whatever order they're given in
const dir = path.join(trialDir, `judge-${task}-${names.join('-')}`);

interface Clip {
  id: string;
  episode: string;
  start: number;
  end: number;
  from: number;
  to: number;
  length: number;
  /** Stretches of the same moment, to show them next to each other at the end. */
  near: string;
  /** What's said, by its time in the file, for as long as the file goes. */
  words: [number, number, string][];
  subject: string | null;
  source: string;
}
/** Holds the lock to the end: cutting the clips would slow down a run beside it. */
await alone(names, async () => {
  if (await access(path.join(dir, 'key.json')).then(() => true, () => false)) throw new Error(`${dir} is there already`);
  const clips: Clip[] = [];
  const allRuns: Run[] = [];
  for (const name of names) {
    const episode = await loadEpisode(name);
    if ((await fingerprint(episode.source)) !== episode.fingerprint) throw new Error(`The video of "${name}" was changed or replaced`);
    const runs: Run[] = [];
    for (const method of METHODS) for (let round = 1; round <= REPEATS; round++) {
      if (task === 'subject' && method === 'local') continue;
      const run = await loadJson<Run>(runFile({ episode: name, task, method, round })).catch(() => null);
      if (!run) throw new Error(`${method} ${round} hasn't run on "${name}"`);
      if (run.episode !== name || run.task !== task || run.method !== method || run.round !== round) throw new Error(`The file of ${method} ${round} on "${name}" is another run's`);
      runs.push(run);
    }
    allRuns.push(...runs);
    const seen = new Set<string>();
    for (const { start, end } of runs.filter((r) => !r.failed).flatMap((r) => r.picks)) {
      const key = keyOf(name, { start, end });
      if (seen.has(key)) continue;
      seen.add(key);
      const cutFrom = Math.max(0, start - ROOM);
      const near = clips.find((c) => c.episode === name && sameMoment(c, { start, end }))?.near ?? randomBytes(4).toString('hex');
      clips.push({
        id: randomBytes(4).toString('hex'),
        ...{ episode: name, start, end, near, source: episode.source },
        ...{ from: start - cutFrom, to: end - cutFrom, length: Math.min(episode.seconds, end + ROOM) - cutFrom },
        words: episode.words.filter((w) => w.end > cutFrom && w.start < end + ROOM).map((w) => [w.start - cutFrom, w.end - cutFrom, w.text]),
        subject: task === 'subject' ? episode.subject : null,
      });
    }
  }

  /** Random, but with the same moment kept apart for as long as something else is left. */
  const order: Clip[] = [];
  const left = [...clips];
  while (left.length) {
    const recent = order.slice(-8);
    const apart = left.filter((c) => !recent.some((r) => r.near === c.near));
    const from = apart.length ? apart : left;
    const next = from[randomInt(from.length)]!;
    order.push(next);
    left.splice(left.indexOf(next), 1);
  }

  const run = promisify(execFile);
  const tools = path.join(repoRoot, 'vendor', 'tools', 'ffmpeg');
  const ffmpeg = path.join(tools, (await readdir(tools)).sort().at(-1)!, 'bin', 'ffmpeg.exe');
  await mkdir(dir, { recursive: true });
  const queue = [...order];
  const cut = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      await run(ffmpeg, [
        ...['-v', 'error', '-y', '-ss', String(c.start - c.from), '-t', String(c.length), '-i', c.source],
        ...['-map', '0:V:0?', '-map', '0:a:0', '-vf', 'scale=-2:480,format=yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac', '-ac', '2'],
        ...['-map_metadata', '-1', '-movflags', '+faststart', path.join(dir, `${c.id}.mp4`)],
      ]);
    }
  };
  // After a failure the other two finish the clip they're on, so nothing still runs once the lock is gone.
  const stop = (e: unknown) => {
    queue.length = 0;
    throw e;
  };
  const failed = (await Promise.allSettled([1, 2, 3].map(() => cut().catch(stop)))).find((c) => c.status === 'rejected');
  if (failed) {
    await rm(dir, { recursive: true, force: true });
    throw failed.reason;
  }

  const id = randomBytes(4).toString('hex');
  const groups = new Map(names.map((n, i) => [n, i]));
  const items = order.map(({ id: clip, from, to, length, near, words, subject, episode }) => ({ id: clip, file: `${clip}.mp4`, from, to, length, near, words, subject, group: groups.get(episode) }));
  // "<" could close the script; what people said goes in as data.
  const json = JSON.stringify({ id, items }).replaceAll('<', '\\u003c');
  const page = await readFile(path.join(import.meta.dirname, 'judge.html'), 'utf8');
  await writeFile(path.join(dir, 'index.html'), page.replace('/*DATA*/null', () => json));
  await saveJson(path.join(dir, 'key.json'), {
    id,
    task,
    episodes: names,
    runs: allRuns,
    clips: Object.fromEntries(clips.map((c) => [c.id, { episode: c.episode, start: c.start, end: c.end }])),
  } satisfies Key);
  console.log(`${clips.length} clips, ${(clips.reduce((s, c) => s + c.end - c.start, 0) / 60).toFixed(0)} min of them\nOpen ${path.join(dir, 'index.html')}`);
});
