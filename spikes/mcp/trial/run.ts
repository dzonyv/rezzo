/**
 * Runs the methods on a prepared episode, one after another, in the order from rules.ts.
 *
 *   node mcp/trial/run.ts <episode> best|subject [--round 1|2] [--method local|claude|codex] [--llm <Qwen3.5-4B-Q4_K_M.gguf>]
 *
 * Each round of each method is run once and kept, a failed one too; asking
 * again skips it, so nobody can pick the best of several. Claude and Codex get
 * the episode's transcript, which leaves this computer: only use episodes that
 * may be sent to them. Nothing they write is kept, only clips and numbers.
 */
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { sentencesOf, type Sentence } from '../../../src/shared/suggest.ts';
import { suggest } from '../../../src/workers/media/suggest.ts';
import { modelsDir, repoRoot } from '../../shared/paths.ts';
import { runClient } from '../clients.ts';
import { bestPrompt, partsOf, subjectPrompt, type Assignment, type Result } from './assignment.ts';
import { loadEpisode, runFile, saveJson, type Run } from './episode.ts';
import { BUDGETS, CLIPS, METHODS, MODELS, ORDER, TASKS, type Assistant, type Method, type Task } from './rules.ts';
import { foreignTools, tokensOf } from './usage.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { round: { type: 'string' }, method: { type: 'string' }, llm: { type: 'string', default: path.join(modelsDir, 'llm', 'Qwen3.5-4B-Q4_K_M.gguf') } },
});
const [name, task] = positionals as [string?, Task?];
if (!name || !task || !TASKS.includes(task)) throw new Error('usage: node mcp/trial/run.ts <episode> best|subject [options]');
if (values.method && !METHODS.includes(values.method as Method)) throw new Error(`--method is one of ${METHODS.join(', ')}`);
if (values.round && !['1', '2'].includes(values.round)) throw new Error('--round is 1 or 2');
const episode = await loadEpisode(name);
if (task === 'subject' && !episode.subject) throw new Error('This episode was prepared without --subject');

type Outcome = Pick<Run, 'model' | 'ms' | 'failed' | 'tokens' | 'calls' | 'picks'>;

/** The first five suggestions the app would show. */
async function local(round: number, sentences: readonly Sentence[]): Promise<Outcome> {
  const started = performance.now();
  const found = await suggest(
    { signal: new AbortController().signal, progress: () => {}, ports: [] },
    { llamaDir: path.join(repoRoot, 'vendor', 'tools', 'llama-vulkan'), modelFile: values.llm, words: episode.words, seed: round },
  );
  const picks = found.slice(0, CLIPS).map(({ start, end, title }) => ({
    first: sentences.findIndex((s) => s.start === start),
    last: sentences.findIndex((s) => s.end === end),
    start,
    end,
    title,
  }));
  return { model: path.basename(values.llm), ms: performance.now() - started, failed: null, tokens: null, calls: {}, picks };
}

async function assistant(client: Assistant, sentences: readonly Sentence[]): Promise<Outcome> {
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
    });
    const result = await readFile(assignment.resultFile, 'utf8').then((text) => JSON.parse(text) as Result, () => null);
    // Signed out, no network, a used-up plan: it says nothing about the method, so it isn't a run.
    if (ended && !result) throw new Error(`${client} ended with ${ended} before it did anything. Nothing was kept, try again`);
    const tokens = tokensOf(client, events);
    const foreign = foreignTools(events, ['mcp__rezzo__get_transcript', 'mcp__rezzo__create_clips']);
    const failed = ended
      ? `ended with ${ended}`
      : foreign.length
        ? `had other tools: ${foreign.join(', ')}`
        : !result?.picks
          ? 'made no clips'
          : !tokens
            ? 'token use unknown'
            : tokens.total > budget.total || tokens.output > budget.output
              ? 'over budget'
              : null;
    return { model: `${model} ${effort}`, ms, failed, tokens, calls: result?.calls ?? {}, picks: result?.picks ?? [] };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const sentences = sentencesOf(episode.words);
const order = ORDER[name as keyof typeof ORDER] ?? ORDER.a;
const rows = [];
for (const round of [1, 2]) {
  if (values.round && Number(values.round) !== round) continue;
  for (const method of order[round - 1]!) {
    if (values.method && values.method !== method) continue;
    if (task === 'subject' && method === 'local') continue;
    const key = { episode: name, task, method, round };
    const file = runFile(key);
    if (await access(file).then(() => true, () => false)) {
      console.log(`${method} ${round}: done before`);
      continue;
    }
    const startedAt = new Date().toISOString();
    const outcome = method === 'local' ? await local(round, sentences) : await assistant(method, sentences);
    await saveJson(file, { ...key, startedAt, ...outcome } satisfies Run);
    rows.push({ method, round, seconds: Math.round(outcome.ms / 1000), clips: outcome.picks.length, failed: outcome.failed, ...outcome.tokens, ...outcome.calls });
  }
}
console.table(rows);
