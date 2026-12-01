/**
 * Suggested clips: runs llama.cpp's llama-server with the language model on
 * 127.0.0.1, at a free port and behind a random API key, asks it about the
 * episode a window at a time, then once more to put the picks in order. The
 * server is stopped at the end, on a failure and on cancel. What is asked
 * and what is done with the answers is in shared/suggest.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {
  dropOverlaps,
  fitPick,
  picksOf,
  RANK_PROMPT,
  rankedOrder,
  rankSchema,
  rankText,
  sentencesOf,
  suggestionsOf,
  WINDOW_PROMPT,
  WINDOW_SCHEMA,
  windowsOf,
  windowText,
  type Candidate,
  type Suggestion,
} from '../../shared/suggest.ts';
import type { SuggestProgress, SuggestRequest, SuggestWorkerProgress } from '../../shared/worker-api.ts';
import { exec } from './exec.ts';
import type { JobContext } from './index.ts';

/**
 * "llama-wont-start": the server didn't come up, or died before its first
 * answer (an old driver, a card without the memory), so the CPU build may
 * still work. "llama-failed": anything else. `died`: the server went away.
 */
export class LlamaError extends Error {
  readonly code: 'llama-wont-start' | 'llama-failed';
  readonly died: boolean;

  constructor(code: LlamaError['code'], message: string, died = false) {
    super(message);
    this.code = code;
    this.died = died;
  }
}

/** Loading the model takes 3–18 s on the reference machine; a slow disk gets more. */
const LOAD_TIMEOUT_MS = 5 * 60_000;
/** Room for the 8-minute windows (about 2000 tokens each) and the answer. */
const CONTEXT = 16384;
const WINDOW_TOKENS = 1200;

export interface LlamaServer {
  /** The model's answer, held to `schema`, as JSON text. */
  chat(system: string, user: string, schema: object, maxTokens: number, signal: AbortSignal): Promise<string>;
  /** Stops the server and waits until it has gone, so its files can be deleted. */
  stop(): Promise<void>;
}

const exeIn = (llamaDir: string) => path.join(llamaDir, 'llama-server.exe');

/** A port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** A request to the server on 127.0.0.1. Node's own http, so no client time limit cuts off a slow CPU run. */
function request(port: number, key: string, method: 'GET' | 'POST', url: string, body: unknown, signal: AbortSignal): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: url,
        signal,
        headers: { authorization: `Bearer ${key}`, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

const stopped = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });

/**
 * Starts llama-server from `llamaDir` with the model and waits until it has
 * loaded it. Answers are sampled with a fixed seed, so the same episode gets
 * the same suggestions (spikes/suggest/rank.ts varies it). `onSpawn` hears
 * the server's process id as soon as there is one.
 */
export async function startLlama(
  llamaDir: string,
  modelFile: string,
  signal: AbortSignal,
  { seed = 1, onSpawn }: { seed?: number; onSpawn?: (pid: number) => void } = {},
): Promise<LlamaServer> {
  const port = await freePort();
  const key = randomBytes(24).toString('hex');
  const args = ['-m', modelFile, '--host', '127.0.0.1', '--port', String(port), '--api-key', key, '-c', String(CONTEXT), '-fa', 'on', '-np', '1', '--jinja', '--no-webui'];
  const child = spawn(exeIn(llamaDir), args, { cwd: llamaDir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  if (child.pid !== undefined) onSpawn?.(child.pid);
  let log = '';
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (log = (log + d).slice(-4000)));
  const tail = () => log.trim().split('\n').slice(-6).join('\n');

  let exited: string | null = null;
  child.on('error', (e) => (exited = String(e)));
  child.on('exit', (code) => (exited ??= `llama-server exited with ${code}`));
  const stop = () => stopped(child);

  try {
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    for (;;) {
      if (signal.aborted) throw new Error('cancelled');
      if (exited) throw new LlamaError('llama-wont-start', `${exited}\n${tail()}`);
      if (Date.now() > deadline) throw new LlamaError('llama-wont-start', `llama-server didn't load the model in ${LOAD_TIMEOUT_MS / 1000} s\n${tail()}`);
      const health = await request(port, key, 'GET', '/health', undefined, signal).catch(() => null);
      if (health?.status === 200) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  } catch (e) {
    await stop();
    throw e;
  }

  return {
    async chat(system, user, schema, maxTokens, chatSignal) {
      const body = {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.2,
        seed,
        max_tokens: maxTokens,
        response_format: { type: 'json_schema', json_schema: { name: 'answer', schema } },
        chat_template_kwargs: { enable_thinking: false },
      };
      let res: { status: number; text: string };
      try {
        res = await request(port, key, 'POST', '/v1/chat/completions', body, chatSignal);
      } catch (e) {
        if (chatSignal.aborted) throw e;
        // No answer at all: the server went away (its exit may not have been heard yet).
        throw new LlamaError('llama-failed', `${exited ?? String(e)}\n${tail()}`, true);
      }
      if (res.status !== 200) throw new LlamaError('llama-failed', `llama-server answered ${res.status}: ${res.text.slice(0, 500)}`);
      const reply = JSON.parse(res.text) as { choices?: { message?: { content?: string } }[] };
      return reply.choices?.[0]?.message?.content ?? '';
    },
    stop,
  };
}

/** The devices in llama-server's --list-devices output, as "Vulkan0: NVIDIA GeForce GTX 1660 (6180 MiB, 5404 MiB free)". */
export function devicesIn(output: string): string[] {
  const at = output.indexOf('Available devices:');
  if (at < 0) return [];
  return [...output.slice(at).matchAll(/^[ \t]+(\w+\d+): (.+?)\s*$/gm)].map((m) => `${m[1]}: ${m[2]}`);
}

/** The devices the build in `llamaDir` can run on, by name ("Vulkan0: NVIDIA GeForce GTX 1660 (6180 MiB, …)"); none when it won't say. */
export async function llamaDevices(llamaDir: string, signal: AbortSignal): Promise<string[]> {
  const timeout = AbortSignal.timeout(30_000);
  try {
    const { stdout, stderr } = await exec(exeIn(llamaDir), ['--list-devices'], { signal: AbortSignal.any([signal, timeout]), cwd: llamaDir });
    return devicesIn(`${stdout}\n${stderr}`);
  } catch {
    if (signal.aborted) throw new Error('cancelled');
    return [];
  }
}

export async function suggest(ctx: JobContext, req: SuggestRequest): Promise<Suggestion[]> {
  const report = (p: SuggestProgress) => ctx.progress(p);
  const sentences = sentencesOf(req.words);
  const windows = windowsOf(sentences);
  if (windows.length === 0) return [];

  report({ phase: 'load' });
  // Main stops the server itself if this worker is killed before it can (the app quitting).
  const server = await startLlama(req.llamaDir, req.modelFile, ctx.signal, { seed: req.seed, onSpawn: (pid) => ctx.progress({ phase: 'server', pid } satisfies SuggestWorkerProgress) });
  let answered = false;
  try {
    const picks: Candidate[] = [];
    const found = () => {
      const kept = dropOverlaps(picks);
      return suggestionsOf(kept, rankedOrder(null, kept));
    };
    report({ phase: 'read', done: 0, total: windows.length, found: [] });
    for (const [i, w] of windows.entries()) {
      const answer = await server.chat(WINDOW_PROMPT, windowText(w), WINDOW_SCHEMA, WINDOW_TOKENS, ctx.signal);
      answered = true;
      for (const p of picksOf(answer, w, i)) {
        const fitted = fitPick(p, sentences);
        if (fitted) picks.push(fitted);
      }
      report({ phase: 'read', done: i + 1, total: windows.length, found: found() });
    }
    const kept = dropOverlaps(picks);
    let ranking: string | null = null;
    if (kept.length > 1) {
      report({ phase: 'rank' });
      // Ranking only orders what's there: if it fails, the scores do.
      ranking = await server.chat(RANK_PROMPT, rankText(kept), rankSchema(kept.length), 8 * kept.length + 64, ctx.signal).catch((e: unknown) => {
        if (ctx.signal.aborted) throw e;
        return null;
      });
    }
    return suggestionsOf(kept, rankedOrder(ranking, kept));
  } catch (e) {
    // Died on its first piece of work: likely the GPU, which the CPU build doesn't use. An answer it refused isn't.
    if (!answered && e instanceof LlamaError && e.died) throw new LlamaError('llama-wont-start', e.message, true);
    throw e;
  } finally {
    await server.stop();
  }
}
