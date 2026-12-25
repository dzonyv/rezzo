/**
 * Starts Claude Code or Codex for one prompt with one MCP server.
 *
 * The server is passed on the command line, for this run only: the user's
 * configuration isn't changed, and it isn't loaded either, so other MCP servers
 * and instructions stay out. The assistant starts in a new empty folder
 * without tools for running commands.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Event } from './events.ts';

export type Client = 'claude' | 'codex';

export interface Job {
  client: Client;
  model?: string;
  effort?: string;
  server: { name: string; file: string; env: Record<string, string>; tools: string[] };
  prompt: string;
  /** Stops the assistant after this long. */
  timeoutMs?: number;
  /** Passes on only the environment a program needs to start and to find its sign-in. */
  bareEnv?: boolean;
  /** Whether to show what the assistant writes to stderr; it can quote what it was sent. */
  showErrors?: boolean;
}

export interface Ran {
  /** Everything it printed, one JSON event per line. */
  output: string;
  /** The lines that could be read; the last one can be cut off when it's stopped. */
  events: Event[];
  /** How it failed, null when it didn't. */
  ended: string | null;
  ms: number;
}

function claudeCommand({ model, effort, server }: Job): string[] {
  const config = { mcpServers: { [server.name]: { command: process.execPath, args: [server.file], env: server.env } } };
  return [
    'claude',
    '--print',
    ...['--output-format', 'stream-json', '--verbose'],
    ...['--mcp-config', JSON.stringify(config), '--strict-mcp-config'],
    ...['--tools', ''], // no built-in tools
    ...['--allowedTools', server.tools.map((tool) => `mcp__${server.name}__${tool}`).join(',')],
    '--restricted', // no user or project settings
    '--no-session-persistence', // otherwise Claude Code also saves each picture to a file and tells the model where
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
  ];
}

/**
 * How to start the `codex` that's on PATH. On Windows, npm installs it as
 * codex.cmd, which can't be started without a shell, so the script behind it is
 * run directly. It sits next to the .cmd, wherever npm's prefix is.
 */
export function findCodex(): string[] {
  if (process.platform !== 'win32') return ['codex'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const program = path.join(dir, 'codex.exe');
    if (existsSync(program)) return [program];
    const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(path.join(dir, 'codex.cmd')) && existsSync(script)) return [process.execPath, script];
  }
  throw new Error('codex is not on PATH');
}

/**
 * Codex has many tools of its own, and leaving out the user's configuration
 * doesn't take them away: `apps` are the services connected to the user's
 * account, their mail or calendar for example. Something said in a transcript
 * mustn't get near those.
 */
const CODEX_OFF = [
  ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'remote_plugin', 'hooks', 'multi_agent', 'goals', 'sleep_tool', 'tool_suggest'],
  ...['computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'image_generation', 'view_image'],
];

function codexCommand({ model, effort, server }: Job): string[] {
  // Values are TOML; JSON strings and arrays of strings are valid TOML too.
  const set = (key: string, value: unknown) => ['-c', `mcp_servers.${server.name}.${key}=${JSON.stringify(value)}`];
  return [
    ...findCodex(),
    'exec',
    ...['--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config'],
    ...['--sandbox', 'read-only', '--web-search', 'disabled', '--no-subagents', '--no-read-memories'],
    ...CODEX_OFF.flatMap((feature) => ['--disable', feature]),
    ...['-c', 'approval_policy="never"'],
    ...set('command', process.execPath),
    ...set('args', [server.file]),
    ...Object.entries(server.env).flatMap(([key, value]) => set(`env.${key}`, value)),
    ...set('default_tools_approval_mode', 'approve'),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '-', // the prompt comes from stdin
  ];
}

const NEEDED = /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp|userprofile|homedrive|homepath|home|username|user|appdata|localappdata|programdata|programfiles.*|commonprogramfiles.*|codex_home|lang)$/i;

/** On Windows, killing codex.js would leave the codex.exe it started, still holding the pipe. */
function stopTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid !== undefined) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
  else child.kill();
}

export async function runClient(job: Job): Promise<Ran> {
  const [command, ...args] = job.client === 'claude' ? claudeCommand(job) : codexCommand(job);
  // When this runs inside a Claude Code session, the inner one shouldn't pick up its settings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => (job.bareEnv ? NEEDED.test(key) : !/^(CLAUDE|ANTHROPIC)/.test(key))));
  const cwd = await mkdtemp(path.join(tmpdir(), 'assistant-'));
  const started = performance.now();
  try {
    const { output, ended } = await new Promise<Pick<Ran, 'output' | 'ended'>>((resolve, reject) => {
      const child = spawn(command!, args, { cwd, env, stdio: ['pipe', 'pipe', job.showErrors === false ? 'ignore' : 'inherit'] });
      let output = '';
      let late = false;
      const timer = job.timeoutMs
        ? setTimeout(() => {
            late = true;
            stopTree(child);
          }, job.timeoutMs)
        : undefined;
      child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
      child.on('error', reject);
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ output, ended: late ? 'a timeout' : code === 0 ? null : signal ? `signal ${signal}` : `code ${code}` });
      });
      child.stdin.end(job.prompt);
    });
    const events = output.split('\n').flatMap((line) => {
      try {
        return line.startsWith('{') ? [JSON.parse(line) as Event] : [];
      } catch {
        return [];
      }
    });
    return { output, events, ended, ms: performance.now() - started };
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); // it's empty; not worth losing a run over
  }
}
