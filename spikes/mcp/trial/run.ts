/**
 * Runs the methods on a prepared episode, one after another, in the order from rules.ts.
 *
 *   node mcp/trial/run.ts <episode> best|subject [--llm <Qwen3.5-4B-Q4_K_M.gguf>]
 *   ... [--round 1|2] [--method local|claude|codex]     # dry runs only
 *
 * Each round of each method is run once and kept, a failed or interrupted one
 * too; asking again skips it, so nobody can pick the best of several. Only two
 * kinds of failure can be tried again: an assistant that never got to its
 * model, and the local model, which gives the same answer for the same seed.
 *
 * Claude and Codex get the episode's transcript, which leaves this computer:
 * only use episodes that may be sent to them. Nothing they write is kept, only
 * where the clips are, and numbers.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { sentencesOf, type Sentence } from '../../../src/shared/suggest.ts';
import { suggest } from '../../../src/workers/media/suggest.ts';
import { modelsDir, repoRoot } from '../../shared/paths.ts';
import { runClient } from '../clients.ts';
import { bestPrompt, partsOf, subjectPrompt, type Assignment, type Result } from './assignment.ts';
import { loadEpisode, runFile, saveJson, type Run } from './episode.ts';
import { alone } from './lock.ts';
import { BUDGETS, CLIP_TRIES, CLIPS, EPISODES, METHODS, MODELS, ORDER, TASKS, type Assistant, type Method, type Task } from './rules.ts';
import { began, foreignTools, timesAsked, tokensOf } from './usage.ts';
import { checkedVersion } from './versions.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { round: { type: 'string' }, method: { type: 'string' }, llm: { type: 'string', default: path.join(modelsDir, 'llm', 'Qwen3.5-4B-Q4_K_M.gguf') } },
});
const [name, task] = positionals as [string?, Task?];
if (!name || !task || !TASKS.includes(task)) throw new Error('usage: node mcp/trial/run.ts <episode> best|subject [options]');
if (values.method && !METHODS.includes(values.method as Method)) throw new Error(`--method is one of ${METHODS.join(', ')}`);
if (values.round && !['1', '2'].includes(values.round)) throw new Error('--round is 1 or 2');
if ((values.method || values.round) && (EPISODES as readonly string[]).includes(name)) throw new Error('The real episodes run whole and in order');
const episode = await loadEpisode(name);
if (task === 'subject' && !episode.subject) throw new Error('This episode was prepared without --subject');

/** The assistant never got to its model, so this wasn't a run. */
class NotStarted extends Error {}

type Outcome = Pick<Run, 'model' | 'client' | 'ms' | 'failed' | 'tokens' | 'calls' | 'picks'>;

/** The first five suggestions the app would show. */
async function local(round: number): Promise<Outcome> {
  const started = performance.now();
  const signal = AbortSignal.timeout(BUDGETS[task!].minutes * 60_000);
  const outcome = (failed: string | null, picks: Outcome['picks']): Outcome => ({ model: path.basename(values.llm), client: null, ms: performance.now() - started, failed, tokens: null, calls: {}, picks });
  try {
    const found = await suggest(
      { signal, progress: () => {}, ports: [] },
      { llamaDir: path.join(repoRoot, 'vendor', 'tools', 'llama-vulkan'), modelFile: values.llm, words: episode.words, seed: round },
    );
    return outcome(null, found.slice(0, CLIPS).map(({ start, end }) => ({ start, end })));
  } catch (e) {
    if (signal.aborted) return outcome('ended with a timeout', []);
    throw e;
  }
}

async function assistant(client: Assistant, version: string, sentences: readonly Sentence[]): Promise<Outcome> {
  const { model, effort } = MODELS[client];
  const budget = BUDGETS[task!];
  const parts = partsOf(sentences);
  const dir = await mkdtemp(path.join(tmpdir(), 'rezzo-trial-'));
  try {
    const assignment: Assignment = { parts, sentences: sentences.map(({ n, start, end }) => ({ n, start, end })), fewer: task === 'subject', resultFile: path.join(dir, 'result.json') };
    const assignmentFile = path.join(dir, 'assignment.json');
    await writeFile(assignmentFile, JSON.stringify(assignment));
    const { events, ended, ms } = await runClient({
      client,
      model,
      effort,
      server: { name: 'rezzo', file: path.join(import.meta.dirname, 'server.ts'), env: { REZZO_TRIAL_ASSIGNMENT: assignmentFile }, tools: ['get_transcript', 'create_clips'] },
      prompt: task === 'best' ? bestPrompt(parts.length) : subjectPrompt(parts.length, episode.subject!),
      timeoutMs: budget.minutes * 60_000,
      showErrors: false,
      bareEnv: true,
    });
    const result = await readFile(assignment.resultFile, 'utf8').then((text) => JSON.parse(text) as Result).catch(() => null);
    // Signed out, no network, a used-up plan: it says nothing about the method, so it isn't a run. Running out of time is one.
    if (ended && ended !== 'a timeout' && !result && !began(events)) throw new NotStarted(`${client} ended with ${ended} before it did anything. Nothing was kept, try again`);
    const tokens = tokensOf(client, events);
    const foreign = foreignTools(events, ['mcp__rezzo__get_transcript', 'mcp__rezzo__create_clips']);
    let failed: string | null = null;
    if (ended) failed = `ended with ${ended}`;
    else if (foreign.length) failed = `had other tools: ${foreign.join(', ')}`;
    else if (!result?.picks) failed = 'made no clips';
    else if (timesAsked(events, 'rezzo', 'create_clips') > CLIP_TRIES) failed = 'too many tries';
    else if (!tokens) failed = 'token use unknown';
    else if (tokens.total > budget.total || tokens.output > budget.output) failed = 'over budget';
    return { model: `${model} ${effort}`, client: version, ms, failed, tokens, calls: result?.calls ?? {}, picks: result?.picks ?? [] };
  } finally {
    // The run is over by now and counts, whatever happens to the folder.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => console.error(`Delete this folder yourself, the transcript is in it: ${dir}`));
  }
}

const sentences = sentencesOf(episode.words);
const order = ORDER[name as keyof typeof ORDER] ?? ORDER.a;
const rows: Record<string, unknown>[] = [];

async function runAll(): Promise<void> {
  const wanted = [1, 2]
    .filter((round) => !values.round || Number(values.round) === round)
    .flatMap((round) => order[round - 1]!.map((method) => ({ method, round })))
    .filter(({ method }) => (!values.method || values.method === method) && !(task === 'subject' && method === 'local'));
  const versions = new Map<Method, string>();
  for (const { method } of wanted) if (method !== 'local' && !versions.has(method)) versions.set(method, await checkedVersion(method));

  for (const { method, round } of wanted) {
    const key = { episode: name!, task: task!, method, round };
    const file = runFile(key);
    const startedAt = new Date().toISOString();
    const reserved: Run = { ...key, startedAt, model: '', client: null, ms: 0, failed: 'interrupted', tokens: null, calls: {}, picks: [] };
    await mkdir(path.dirname(file), { recursive: true });
    const taken = await writeFile(file, JSON.stringify(reserved), { flag: 'wx' }).then(() => false, (e: NodeJS.ErrnoException) => {
      if (e.code === 'EEXIST') return true;
      throw e;
    });
    if (taken) {
      console.log(`${method} ${round}: done before`);
      continue;
    }
    let outcome: Outcome;
    try {
      outcome = method === 'local' ? await local(round) : await assistant(method, versions.get(method)!, sentences);
    } catch (e) {
      // Anything else keeps the reservation, and stays "interrupted".
      if (method === 'local' || e instanceof NotStarted) await rm(file);
      throw e;
    }
    await saveJson(file, { ...key, startedAt, ...outcome } satisfies Run);
    rows.push({ method, round, seconds: Math.round(outcome.ms / 1000), clips: outcome.picks.length, failed: outcome.failed, ...outcome.tokens, ...outcome.calls });
  }
}

try {
  await alone([name], runAll);
} finally {
  if (rows.length) console.table(rows);
}
