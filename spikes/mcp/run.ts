/**
 * Asks Claude Code or Codex to look at a few pictures and scores the reply.
 *
 *   node mcp/run.ts claude|codex [--model <name>] [--size small|large|both] [--calls 6] [--withhold]
 *
 * How the assistant is started, and kept away from everything else, is in
 * clients.ts. Every tool it used is printed.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { mcpDir, problems, readAnswers, score } from './answers.ts';
import { runClient } from './clients.ts';
import { replyFrom, type Event } from './events.ts';
import type { Size } from './picture.ts';
import { prompt } from './prompt.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' },
    size: { type: 'string', default: 'both' },
    calls: { type: 'string', default: '6' },
    withhold: { type: 'boolean', default: false },
  },
});
const client = positionals[0];
if (client !== 'claude' && client !== 'codex') throw new Error('usage: node mcp/run.ts claude|codex [options]');
if (!['small', 'large', 'both'].includes(values.size)) throw new Error('--size is small, large or both');
const calls = Number(values.calls);
if (!Number.isInteger(calls) || calls < 1) throw new Error('--calls is a whole number, 1 or more');

const serverPath = path.join(import.meta.dirname, 'server.ts');
const runId = randomUUID();
const serverEnv = { REZZO_MCP: mcpDir, REZZO_MCP_RUN: runId, REZZO_MCP_WITHHOLD: values.withhold ? '1' : '0' };

function report(events: Event[]): void {
  const tools: string[] = [];
  /** Claude Code: how much the model was sent in each request, by message id. */
  const context = new Map<string, number>();
  for (const event of events) {
    if (event.type === 'system' && event.subtype === 'init') console.log(`Claude Code ${event.claude_code_version}, ${event.model}`);
    if (event.type === 'assistant' && event.message) {
      const { id, content, usage } = event.message;
      for (const block of content) if (block.type === 'tool_use') tools.push(block.name ?? '');
      context.set(id, (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0));
    }
    if (event.type === 'item.completed' && event.item && !['agent_message', 'reasoning'].includes(event.item.type)) {
      tools.push(event.item.tool ?? event.item.type);
    }
    if (event.type === 'result' || event.type === 'turn.completed') console.log('usage', JSON.stringify(event.usage));
  }
  if (context.size) console.log('input tokens per request', [...context.values()].join(', '));
  console.log('tools used', tools.join(', '));
}

const sizes = Array.from({ length: calls }, (_, i) => (values.size === 'both' ? (i % 2 ? 'large' : 'small') : values.size) as Size);
const started = Date.now();
const { output, events, ended, ms } = await runClient({
  client,
  model: values.model,
  server: { name: 'pictures', file: serverPath, env: serverEnv, tools: ['get_picture'] },
  prompt: prompt(sizes),
});

// Raw events are kept next to the answers, for when a result needs explaining.
const runsDir = path.join(mcpDir, 'runs');
await mkdir(runsDir, { recursive: true });
const model = (values.model ?? 'default').replace(/[^\w.-]+/g, '_'); // names like provider/model aren't file names
const name = [client, model, values.size, ...(values.withhold ? ['withheld'] : []), started, runId.slice(0, 8)].join('-');
await writeFile(path.join(runsDir, `${name}.jsonl`), output);

const reply = replyFrom(events);
report(events);
console.log(`${(ms / 1000).toFixed(0)} s`);

if (ended) {
  console.error(`${client} ended with ${ended}, so this run isn't scored. Its output is in ${path.join(runsDir, name)}.jsonl`);
  if (reply) console.error(reply);
  process.exitCode = 1;
} else {
  const issued = await readAnswers(runId);
  const rows = score(reply, issued);
  console.table(rows);
  const found = problems(rows, issued, sizes);
  if (found.length) {
    console.error(`This run doesn't count: ${found.join('; ')}. The reply was:\n${reply}`);
    process.exitCode = 1;
  }
}
