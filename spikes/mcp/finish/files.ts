/** Where the finishing check keeps things, outside the repo, and what's in them. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ClipSpan } from '../../../src/shared/skips.ts';
import { mcpDir } from '../answers.ts';
import type { Client } from '../clients.ts';
import type { Video } from './frames.ts';
import type { Problem, SetName } from './rules.ts';
import type { SpokenWord } from './words.ts';

export const finishDir = path.join(mcpDir, 'finish');
export const setDir = (set: SetName): string => path.join(finishDir, set);

/** An insert as the assistant is told about it: when it is in the finished clip, not what it shows. */
export interface Listed {
  id: string;
  kind: 'title' | 'picture';
  start: number;
  end: number;
}

/** What the tools read. It says nothing about what's right or wrong. */
export interface Assignment {
  source: Video;
  clips: (ClipSpan & { words: SpokenWord[]; result: Video; inserts: Listed[] })[];
}

/** One moment in the preview, and the exported frame that looks most like it. */
export interface ParityRow {
  clip: string;
  expected: number;
  found: number;
  /** Mean difference in brightness, 0 to 255. */
  difference: number;
}

export interface Verdict {
  id: string;
  /** Null: nothing is wrong with it. */
  problem: Problem | null;
}

export interface FinishRun {
  set: SetName;
  client: Client;
  run: number;
  /** Which tools it had. Only "both" counts. */
  tools: 'both' | 'frames' | 'words';
  startedAt: string;
  version: string;
  model: string;
  ms: number;
  failed: string | null;
  tokens: { total: number; output: number } | null;
  /** What was asked of each tool, in order. */
  calls: { tool: string; clip: number; view?: string; times?: number[] }[];
  verdicts: Verdict[];
}

export async function saveJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 1));
}
export const loadJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8')) as T;
