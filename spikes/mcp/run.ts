/**
 * Asks Claude Code or Codex to look at a few pictures and scores the reply.
 *
 *   node mcp/run.ts claude|codex [--model <name>] [--size small|large|both] [--calls 6] [--withhold]
 *
 * The server is passed on the command line, for this run only: the user's
 * configuration isn't changed, and it isn't loaded either, so other MCP servers
 * and instructions stay out. The assistant starts in a new empty folder
 * without tools for running commands, and every tool it used is printed.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { mcpDir, problems, readAnswers, score } from './answers.ts';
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

function claudeCommand(): string[] {
  const config = { mcpServers: { pictures: { command: process.execPath, args: [serverPath], env: serverEnv } } };
  return [
    'claude',
    '--print',
    ...['--output-format', 'stream-json', '--verbose'],
    ...['--mcp-config', JSON.stringify(config), '--strict-mcp-config'],
    ...['--tools', ''], // no built-in tools
    ...['--allowedTools', 'mcp__pictures__get_picture'],
    '--restricted', // no user or project settings
    '--no-session-persistence', // otherwise Claude Code also saves each picture to a file and tells the model where
    ...(values.model ? ['--model', values.model] : []),
  ];
}

/**
 * How to start the `codex` that's on PATH. On Windows, npm installs it as
 * codex.cmd, which can't be started without a shell, so the script behind it is
 * run directly. It sits next to the .cmd, wherever npm's prefix is.
 */
function findCodex(): string[] {
  if (process.platform !== 'win32') return ['codex'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const program = path.join(dir, 'codex.exe');
    if (existsSync(program)) return [program];
    const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(path.join(dir, 'codex.cmd')) && existsSync(script)) return [process.execPath, script];
  }
  throw new Error('codex is not on PATH');
}

function codexCommand(): string[] {
  // Values are TOML; JSON strings and arrays of strings are valid TOML too.
  const set = (key: string, value: unknown) => ['-c', `mcp_servers.pictures.${key}=${JSON.stringify(value)}`];
  return [
    ...findCodex(),
    'exec',
    ...['--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config'],
    ...['--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'unified_exec'],
    ...set('command', process.execPath),
    ...set('args', [serverPath]),
    ...Object.entries(serverEnv).flatMap(([key, value]) => set(`env.${key}`, value)),
    ...set('default_tools_approval_mode', 'approve'),
    ...(values.model ? ['--model', values.model] : []),
    '-', // the prompt comes from stdin
  ];
}

function run([command, ...args]: string[], cwd: string, input: string): Promise<{ output: string; ended: string | null }> {
  // When this runs inside a Claude Code session, the inner one shouldn't pick up its settings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC)/.test(key)));
  return new Promise((resolve, reject) => {
    const child = spawn(command!, args, { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.on('error', reject);
    // `ended` says how a run failed, null when it didn't.
    child.on('close', (code, signal) => resolve({ output, ended: code === 0 ? null : signal ? `signal ${signal}` : `code ${code}` }));
    child.stdin.end(input);
  });
}

// The two clients' event streams, only the fields used here.
interface Event {
  type: string;
  subtype?: string;
  model?: string;
  claude_code_version?: string;
  result?: string;
  usage?: Record<string, unknown>;
  message?: { id: string; content: { type: string; name?: string }[]; usage: Record<string, number> };
  item?: { type: string; text?: string; tool?: string };
}

function report(events: Event[]): string {
  let reply = '';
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
    if (event.type === 'result') {
      reply = event.result ?? '';
      console.log('usage', JSON.stringify(event.usage));
    }
    if (event.type === 'item.completed' && event.item) {
      if (event.item.type === 'agent_message') reply = event.item.text ?? '';
      else if (event.item.type !== 'reasoning') tools.push(event.item.tool ?? event.item.type);
    }
    if (event.type === 'turn.completed') console.log('usage', JSON.stringify(event.usage));
  }
  if (context.size) console.log('input tokens per request', [...context.values()].join(', '));
  console.log('tools used', tools.join(', '));
  return reply;
}

const sizes = Array.from({ length: calls }, (_, i) => (values.size === 'both' ? (i % 2 ? 'large' : 'small') : values.size) as Size);
const command = client === 'claude' ? claudeCommand() : codexCommand();
const emptyDir = await mkdtemp(path.join(tmpdir(), 'pictures-'));
const started = Date.now();
const { output, ended } = await run(command, emptyDir, prompt(sizes));
await rm(emptyDir, { recursive: true, force: true });

// Raw events are kept next to the answers, for when a result needs explaining.
const runsDir = path.join(mcpDir, 'runs');
await mkdir(runsDir, { recursive: true });
const model = (values.model ?? 'default').replace(/[^\w.-]+/g, '_'); // names like provider/model aren't file names
const name = [client, model, values.size, ...(values.withhold ? ['withheld'] : []), started, runId.slice(0, 8)].join('-');
await writeFile(path.join(runsDir, `${name}.jsonl`), output);

const events = output.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Event);
const reply = report(events);
console.log(`${((Date.now() - started) / 1000).toFixed(0)} s`);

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
