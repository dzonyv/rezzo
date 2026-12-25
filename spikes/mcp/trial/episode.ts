/** What the trial keeps about an episode, outside the repo: <REZZO_MCP>/trial/<name>/. */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '../../../src/node/files.ts';
import type { VoicedWord } from '../../../src/shared/suggest.ts';
import { sentencesOf, type Sentence } from '../../../src/shared/suggest.ts';
import { mcpDir } from '../answers.ts';
import type { Method, Task } from './rules.ts';

export const trialDir = path.join(mcpDir, 'trial');

export interface Episode {
  name: string;
  seconds: number;
  words: VoicedWord[];
  /** The video or sound to judge clips from. Only the judging side reads it; no assistant is told. */
  source: string;
  /** What the source has to be when it's judged. */
  fingerprint: string;
  /** For the "subject" task. */
  subject: string | null;
}

/** Only where it is: titles aren't part of this comparison, and one could hold anything. */
export interface ClipPick {
  start: number;
  end: number;
}

/** One finished run: numbers and checked answers, never what the assistant wrote around them. */
export interface Run {
  episode: string;
  task: Task;
  method: Method;
  /** 1 or 2. */
  round: number;
  /** The command-line program's version, null for the local model. */
  client: string | null;
  /** What the method was: the model and its effort, and the client's version. */
  model: string;
  startedAt: string;
  ms: number;
  /** Why it doesn't count, null when it does. */
  failed: string | null;
  tokens: { total: number; output: number } | null;
  calls: Record<string, number>;
  picks: ClipPick[];
}

/** Which clip on the judge's page is which. */
export interface Key {
  id: string;
  task: Task;
  episodes: string[];
  /** Every run as it was when the page was made; the report uses these. */
  runs: Run[];
  clips: Record<string, { episode: string; start: number; end: number }>;
}

const nameOk = /^[a-z0-9-]+$/;

export function episodeDir(name: string): string {
  if (!nameOk.test(name)) throw new Error('An episode is named with small letters, digits and dashes');
  return path.join(trialDir, name);
}

export async function saveJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFileAtomic(file, JSON.stringify(value, null, 1));
}

export async function loadJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

export const saveEpisode = (episode: Episode) => saveJson(path.join(episodeDir(episode.name), 'episode.json'), episode);

export async function loadEpisode(name: string): Promise<Episode & { sentences: Sentence[] }> {
  const episode = await loadJson<Episode>(path.join(episodeDir(name), 'episode.json'));
  return { ...episode, sentences: sentencesOf(episode.words) };
}

export const runFile = (r: Pick<Run, 'episode' | 'task' | 'method' | 'round'>) => path.join(episodeDir(r.episode), 'runs', `${r.task}.${r.method}.${r.round}.json`);
