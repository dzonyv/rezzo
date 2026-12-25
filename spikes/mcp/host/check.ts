/**
 * Can the packaged Rezzo.exe run an MCP server itself, so nobody needs Node?
 *
 *   node mcp/host/check.ts <path to an unpacked Rezzo.exe> [--runs 5]
 *
 * With ELECTRON_RUN_AS_NODE the program is plain Node: no window, no profile,
 * no single-copy lock. If that were switched off in the build, the real app
 * would start instead, so it's checked in the file first, and the profile
 * points at a temporary folder anyway. Use a build from release/win-unpacked,
 * not the installed app.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { runsAsNode } from './fuses.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '5' } } });
const exe = positionals[0] && path.resolve(positionals[0]);
if (!exe) throw new Error('usage: node mcp/host/check.ts <path to Rezzo.exe>');
if (!(await runsAsNode(exe))) throw new Error('This build has ELECTRON_RUN_AS_NODE switched off');

interface Reply {
  id?: number;
  result?: { content?: { text: string }[]; serverInfo?: { name: string } };
  error?: { message: string };
}

const dir = await mkdtemp(path.join(tmpdir(), 'rezzo-host-'));
const bundle = path.join(dir, 'server.mjs');
await build({ entryPoints: [path.join(import.meta.dirname, 'server.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm', logLevel: 'error' });

async function once(program: string) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', REZZO_USER_DATA: path.join(dir, 'profile') };
  const started = performance.now();
  const child = spawn(program, [bundle], { cwd: dir, env, stdio: 'pipe', windowsHide: true });
  const giveUp = setTimeout(() => child.kill(), 15_000);
  const closed = new Promise<number | null>((resolve, reject) => child.on('close', resolve).on('error', reject));
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (errors += text));
  let stray = 0;
  const waiting = new Map<number, (reply: Reply) => void>();
  createInterface({ input: child.stdout.setEncoding('utf8') }).on('line', (line) => {
    try {
      const reply = JSON.parse(line) as Reply;
      waiting.get(reply.id ?? -1)?.(reply);
    } catch {
      stray++;
    }
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let id = 0;
  const ask = (method: string, params: object) =>
    Promise.race([
      new Promise<Reply>((resolve) => {
        waiting.set(++id, resolve);
        send({ id, method, params });
      }),
      closed.then((code): Reply => { throw new Error(`the server ended with ${code}: ${errors}`); }),
    ]);
  const call = async (name: string, args: object) => (await ask('tools/call', { name, arguments: args })).result?.content?.[0]?.text ?? '';

  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } });
  const ready = performance.now() - started;
  send({ method: 'notifications/initialized' });
  const about = JSON.parse(await call('about', {})) as { node: string; electron: string | null };
  const chars = 1_000_000;
  const text = await call('text', { chars });
  const whole = text.length === chars && text.startsWith('čćžšđ ČĆŽŠĐ ') && !text.includes('\ufffd');
  const ending = performance.now();
  child.stdin.end();
  const code = await closed;
  clearTimeout(giveUp);
  return { ...about, 'ready ms': Math.round(ready), '1M characters whole': whole, 'stray lines': stray, 'stderr bytes': errors.length, 'exit code': code, 'exit ms': Math.round(performance.now() - ending) };
}

try {
  const rows = [];
  for (let i = 0; i < Number(values.runs); i++) rows.push({ host: 'Rezzo.exe', ...(await once(exe)) }, { host: 'node', ...(await once(process.execPath)) });
  console.table(rows);
} finally {
  await rm(dir, { recursive: true, force: true });
}
