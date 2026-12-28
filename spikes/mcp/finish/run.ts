/**
 * Has Claude or Codex check a set of clips, and scores what it says.
 *
 *   node mcp/finish/run.ts claude|codex practice [--runs 1] [--tools both|frames|words]
 *   node mcp/finish/run.ts claude|codex real [--tools frames|words]
 *
 * On the real set the runs are made once: a failed or interrupted one stays,
 * unless the assistant never got to its model. With --tools it has only one of
 * the two, once, to see whether it takes both; that doesn't count. The runs go
 * side by side, since nothing here is timed for the result.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { runClient, type Client } from '../clients.ts';
import { replyFrom } from '../events.ts';
import { began, foreignTools, tokensOf } from '../trial/usage.ts';
import { checkedVersion } from '../trial/versions.ts';
import { prompt, readVerdicts, score } from './check.ts';
import { finishDir, loadJson, saveJson, setDir, type Assignment, type FinishRun, type ParityRow } from './files.ts';
import { MATERIAL } from './material.ts';
import { BUDGET, MODELS, PARITY_FRAMES, RUNS, SETS, type SetName } from './rules.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string' }, tools: { type: 'string', default: 'both' } } });
const [client, set] = positionals as [Client, SetName];
const tools = values.tools as FinishRun['tools'];
if (!['claude', 'codex'].includes(client) || !SETS.includes(set) || !['both', 'frames', 'words'].includes(tools)) throw new Error('usage: node mcp/finish/run.ts claude|codex practice|real [options]');
if (set === 'real' && values.runs) throw new Error('How many runs the real set gets is in rules.ts');
const count = set === 'real' ? (tools === 'both' ? RUNS : 1) : Number(values.runs ?? 1);

const assignmentFile = path.join(setDir(set), 'assignment.json');
const assignment = await loadJson<Assignment>(assignmentFile);
const parity = await loadJson<ParityRow[]>(path.join(setDir(set), 'parity.json'));
if (!parity.length || parity.some((row) => Math.abs(row.found - row.expected) > PARITY_FRAMES)) throw new Error('The preview and the export aren\'t the same here, so frames of one say nothing about the other');
if (set === 'real') {
  // What was asked and how it's scored has to be written down for good before anyone answers.
  const { stdout } = await promisify(execFile)('git', ['status', '--porcelain', '--', '.'], { cwd: import.meta.dirname });
  if (stdout.trim()) throw new Error('Commit mcp/finish first: the real set is only run with the rules as they were written down');
}
const version = await checkedVersion(client);
const ids = assignment.clips.flatMap((c) => c.inserts.map((i) => i.id));
const ours = [...(tools === 'words' ? [] : ['get_frames']), ...(tools === 'frames' ? [] : ['get_words'])];

async function once(run: number): Promise<FinishRun | null> {
  const { model, effort } = MODELS[client];
  const startedAt = new Date().toISOString();
  const name = [client, tools, set === 'real' ? run : `${startedAt.replace(/\W/g, '')}-${run}`].join('-');
  const file = path.join(finishDir, 'runs', set, `${name}.json`);
  const base = { set, client, run, tools, startedAt, version, model: `${model} ${effort}` };
  await mkdir(path.dirname(file), { recursive: true });
  const reserved: FinishRun = { ...base, ms: 0, failed: 'interrupted', tokens: null, calls: [], verdicts: [] };
  try {
    await writeFile(file, JSON.stringify(reserved), { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return loadJson<FinishRun>(file);
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'rezzo-finish-'));
  try {
    const callsFile = path.join(dir, 'calls.jsonl');
    const { events, output, ended, ms } = await runClient({
      client,
      model,
      effort,
      server: { name: 'rezzo', file: path.join(import.meta.dirname, 'server.ts'), env: { REZZO_FINISH_ASSIGNMENT: assignmentFile, REZZO_FINISH_CALLS: callsFile, REZZO_FINISH_TOOLS: tools }, tools: ours },
      prompt: prompt(assignment, tools, MATERIAL[set].map((c) => c.captions)),
      timeoutMs: BUDGET.minutes * 60_000,
      showErrors: false,
      bareEnv: true,
    });
    if (ended && ended !== 'a timeout' && !began(events)) {
      await rm(file);
      console.error(`${client} ended with ${ended} before it did anything, so that wasn't a run. Try again`);
      return null;
    }
    const calls = await readFile(callsFile, 'utf8').then((s) => s.trim().split('\n').map((line) => JSON.parse(line) as FinishRun['calls'][number])).catch(() => []);
    const tokens = tokensOf(client, events);
    const foreign = foreignTools(events, ours.map((tool) => `mcp__rezzo__${tool}`));
    const answer = readVerdicts(replyFrom(events), ids);
    let failed: string | null = null;
    if (ended) failed = `ended with ${ended}`;
    else if (foreign.length) failed = `had other tools: ${foreign.join(', ')}`;
    else if ('bad' in answer) failed = answer.bad;
    else if (!tokens) failed = 'token use unknown';
    else if (tokens.total > BUDGET.total || tokens.output > BUDGET.output) failed = 'over budget';
    const result: FinishRun = { ...base, ms, failed, tokens, calls, verdicts: 'verdicts' in answer ? answer.verdicts : [] };
    // The material is openly licensed, so everything the assistant did can stay, for when a result needs explaining.
    await Promise.all([saveJson(file, result), writeFile(file.replace(/json$/, 'jsonl'), output)]);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

const results = (await Promise.all(Array.from({ length: count }, (_, i) => once(i + 1)))).filter((r) => r !== null);
console.table(
  results.map((r) => {
    const { found, missed, falseAlarms, right } = score(r.verdicts, MATERIAL[set]);
    const row = { run: r.run, tools: r.tools, failed: r.failed, found: found.join(''), missed: missed.join(''), falseAlarms: falseAlarms.join(''), right: right && !r.failed };
    return { ...row, seconds: Math.round(r.ms / 1000), ...r.tokens, frames: r.calls.filter((c) => c.tool === 'get_frames').length, words: r.calls.filter((c) => c.tool === 'get_words').length };
  }),
);
if (results.length < count) process.exitCode = 1;
