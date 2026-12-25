/**
 * Makes the page the clips are judged on. It doesn't say who picked a clip,
 * what they called it, where in the episode it is or how long it lasts.
 *
 *   node mcp/trial/judge.ts best|subject a b c
 *
 * Every stretch is there once, however many methods picked it, in random order.
 * The page works from the disk, keeps its place, and saves the answers as a
 * file for report.ts. What each clip was stays in key.json next to it.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { sameMoment } from '../../../src/shared/suggest.ts';
import { repoRoot } from '../../shared/paths.ts';
import { episodeDir, loadEpisode, loadJson, saveJson, trialDir, type Key, type Run } from './episode.ts';
import { TASKS, type Task } from './rules.ts';
import { keyOf } from './score.ts';

/** Shown before and after the clip, for moving its ends. */
const ROOM = 20;

const [task, ...names] = process.argv.slice(2) as [Task, ...string[]];
if (!TASKS.includes(task) || !names.length) throw new Error('usage: node mcp/trial/judge.ts best|subject <episode>...');
const dir = path.join(trialDir, `judge-${task}-${names.join('-')}`);
if (await access(path.join(dir, 'key.json')).then(() => true, () => false)) throw new Error(`${dir} is there already`);

interface Clip {
  id: string;
  episode: string;
  start: number;
  end: number;
  from: number;
  to: number;
  length: number;
  near: number;
  text: string;
  subject: string | null;
  source: string;
}
const clips: Clip[] = [];
for (const name of names) {
  const episode = await loadEpisode(name);
  const runsDir = path.join(episodeDir(name), 'runs');
  const files = (await readdir(runsDir)).filter((f) => f.startsWith(`${task}.`));
  const runs = await Promise.all(files.map((f) => loadJson<Run>(path.join(runsDir, f))));
  const seen = new Set<string>();
  for (const { start, end } of runs.filter((r) => !r.failed).flatMap((r) => r.picks)) {
    const key = keyOf(name, { start, end });
    if (seen.has(key)) continue;
    seen.add(key);
    const cutFrom = Math.max(0, start - ROOM);
    const near = clips.find((c) => c.episode === name && sameMoment(c, { start, end }))?.near ?? clips.length + 1;
    clips.push({
      id: randomBytes(4).toString('hex'),
      ...{ episode: name, start, end, near, source: episode.source },
      ...{ from: start - cutFrom, to: end - cutFrom, length: Math.min(episode.seconds, end + ROOM) - cutFrom },
      text: episode.words.filter((w) => w.start >= start && w.end <= end).map((w) => w.text).join(' '),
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
      ...['-map', '0:v:0?', '-map', '0:a:0', '-vf', 'scale=-2:480,format=yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac', '-ac', '2'],
      ...['-map_metadata', '-1', '-movflags', '+faststart', path.join(dir, `${c.id}.mp4`)],
    ]);
  }
};
await Promise.all([cut(), cut(), cut()]);

const id = randomBytes(4).toString('hex');
const groups = new Map(names.map((n, i) => [n, i]));
const items = order.map(({ id: clip, from, to, length, near, text, subject, episode }) => ({ id: clip, file: `${clip}.mp4`, from, to, length, near, text, subject, group: groups.get(episode) }));
// "<" could close the script; what people said goes in as data.
const json = JSON.stringify({ id, items }).replaceAll('<', '\\u003c');
const page = await readFile(path.join(import.meta.dirname, 'judge.html'), 'utf8');
await writeFile(path.join(dir, 'index.html'), page.replace('/*DATA*/null', () => json));
await saveJson(path.join(dir, 'key.json'), {
  id,
  task,
  episodes: names,
  clips: Object.fromEntries(clips.map((c) => [c.id, { episode: c.episode, start: c.start, end: c.end }])),
} satisfies Key);
console.log(`${clips.length} clips, ${(clips.reduce((s, c) => s + c.end - c.start, 0) / 60).toFixed(0)} min of them\nOpen ${path.join(dir, 'index.html')}`);
