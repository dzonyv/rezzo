/**
 * Suggested clips for the renderer: finds them in the episode's cache, or
 * installs what's missing (the CPU build of llama.cpp when there's no usable
 * GPU, and the model) and has the media worker read the transcript. The
 * result goes to suggestions.v1.json in the episode's cache folder, keyed by
 * a hash of the words, their voices, the model and the prompt version, the
 * way voices.v1.json is. One job at a time: a new one cancels the old.
 */
import type { WebContents } from 'electron';
import { createHash, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CachedSuggestionsResult, SuggestResult, SuggestStatus } from '../shared/api.ts';
import { sourceSchema, transcriptSchema } from '../shared/project.ts';
import { cachedSuggestionsSchema, keySource, SUGGESTIONS_VERSION, voicedWords, type CachedSuggestions } from '../shared/suggest.ts';
import { voiceTurnSchema } from '../shared/voices.ts';
import { WorkerError, type SuggestProgress, type SuggestWorkerProgress } from '../shared/worker-api.ts';
import { writeFileAtomic } from '../node/files.ts';
import { isInstalled } from '../node/tools/download.ts';
import { tool } from '../node/tools/manifest.ts';
import { bundledToolDir, cacheDir, downloadedToolDir } from './paths.ts';
import { callWorker } from './worker-host.ts';
import { errorText, log, logFailure } from './log.ts';

const MODEL_ID = 'qwen3.5-4b-q4_k_m';
type Build = 'llama-vulkan' | 'llama-cpu';

/**
 * A GGUF file to use instead of the pinned model, for the end-to-end test,
 * which can't download 2.7 GB. Not a setting: the app pins one model.
 */
const modelOverride = (): string | undefined => process.env['REZZO_SUGGEST_MODEL'] || undefined;

const fileOf = (id: string) => path.join(downloadedToolDir(id), path.basename(new URL(tool(id).url).pathname));
const modelFile = () => modelOverride() ?? fileOf(MODEL_ID);
/** What goes into the cache key for the model. */
const modelKey = () => modelOverride() ?? `${MODEL_ID}:${tool(MODEL_ID).sha256}`;

/** The bundled Vulkan build ships with the app; the CPU build is downloaded when it's needed. */
const llamaDir = (build: Build) => (build === 'llama-vulkan' ? bundledToolDir(build) : downloadedToolDir(build));

/** Software renderers count as no GPU: they'd be slower than the CPU build. */
const SOFTWARE = /llvmpipe|lavapipe|swiftshader|basic render/i;

let decided: Promise<Build> | undefined;

/**
 * The Vulkan build where it finds a GPU, the CPU build where it finds none
 * or doesn't start at all. Asked once per run of the app.
 */
function llamaBuild(): Promise<Build> {
  decided ??= callWorker('llamaDevices', [llamaDir('llama-vulkan')], { timeoutMs: 60_000 })
    .then((devices) => {
      const gpus = devices.filter((d) => !SOFTWARE.test(d));
      log('info', 'suggest', gpus.length > 0 ? `llama.cpp devices: ${gpus.join('; ')}` : 'llama.cpp found no GPU, using the CPU build');
      return gpus.length > 0 ? ('llama-vulkan' as const) : ('llama-cpu' as const);
    })
    .catch((e: unknown) => {
      log('warn', 'suggest', `couldn't list llama.cpp's devices, using the CPU build: ${errorText(e)}`);
      return 'llama-cpu' as const;
    });
  return decided;
}

/** Downloaded tools the build needs that aren't installed yet. */
async function missingTools(build: Build): Promise<string[]> {
  const ids = [...(build === 'llama-cpu' ? [build] : []), ...(modelOverride() ? [] : [MODEL_ID])];
  const missing: string[] = [];
  for (const id of ids) if (!(await isInstalled(tool(id), downloadedToolDir(id)))) missing.push(id);
  return missing;
}

export async function suggestStatus(): Promise<SuggestStatus> {
  const build = await llamaBuild();
  const missing = await missingTools(build);
  return { device: build === 'llama-vulkan' ? 'gpu' : 'cpu', downloadBytes: missing.reduce((sum, id) => sum + tool(id).size, 0) };
}

const requestSchema = z.object({
  projectId: z.uuid(),
  source: sourceSchema,
  transcript: transcriptSchema,
  /** The voices' turns with the user's corrections, or null before they're known. */
  turns: z.array(voiceTurnSchema).nullable(),
  /** Read the episode again even if the cache has suggestions for it, for different ones. */
  fresh: z.boolean().optional(),
});

/** The request's words with their voices, and the key their suggestions are kept under. */
function inputsOf(request: unknown) {
  const { projectId, source, transcript, turns, fresh = false } = requestSchema.parse(request);
  const words = voicedWords(
    transcript.segments.flatMap((s) => s.words),
    turns,
  );
  const key = createHash('sha256').update(keySource(words, modelKey())).digest('hex');
  const file = path.join(cacheDir(), source.fingerprint, `suggestions.v${SUGGESTIONS_VERSION}.json`);
  return { projectId, words, key, file, fresh };
}

async function readCache(file: string): Promise<CachedSuggestions | null> {
  try {
    return cachedSuggestionsSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return null;
  }
}

/** The suggestions made last time for this episode, if any, and whether the words or voices changed since. Runs nothing. */
export async function cachedSuggestions(request: unknown): Promise<CachedSuggestionsResult> {
  const { key, file } = inputsOf(request);
  const cached = await readCache(file);
  return cached ? { suggestions: cached.suggestions, stale: cached.key !== key } : null;
}

let running: AbortController | undefined;
/** Settles when the last job has ended, its server stopped. */
let lastJob: Promise<unknown> = Promise.resolve();

export function cancelSuggest(): void {
  running?.abort();
}

/**
 * The llama-servers of the jobs running now. The worker stops each when its
 * job ends; if the worker is killed first (the app quitting) or crashes, a
 * server would stay behind holding the GPU's memory, so main stops it.
 */
const servers = new Set<number>();

export function stopSuggestServer(): void {
  for (const pid of servers) {
    try {
      process.kill(pid);
    } catch {
      // gone already
    }
  }
  servers.clear();
}

export async function startSuggest(sender: WebContents, request: unknown): Promise<SuggestResult> {
  const { projectId, words, key, file, fresh } = inputsOf(request);
  const cached = await readCache(file);
  if (cached?.key === key && !fresh) return { ok: true, suggestions: cached.suggestions };
  // The same seed gives the same answers; asking again on purpose is asking for others.
  const seed = fresh ? 1 + randomInt(1 << 30) : 1;

  running?.abort();
  const abort = new AbortController();
  running = abort;
  // The job it replaces stops its server first: two copies of the model may not fit on the card together.
  const before = lastJob;
  let ended!: () => void;
  lastJob = new Promise<void>((resolve) => (ended = resolve));
  const send = (progress: SuggestProgress) => {
    if (!sender.isDestroyed()) sender.send('suggest:progress', { projectId, progress });
  };

  const run = async (build: Build) => {
    await installTools(await missingTools(build), send, abort.signal);
    let pid: number | undefined;
    try {
      return await callWorker('suggest', [{ llamaDir: llamaDir(build), modelFile: modelFile(), words, seed }], {
        signal: abort.signal,
        onProgress: (p) => {
          const progress = p as SuggestWorkerProgress;
          if (progress.phase === 'server') servers.add((pid = progress.pid));
          else send(progress);
        },
      });
    } catch (e) {
      if (pid !== undefined && e instanceof WorkerError && e.code === 'worker-exited') {
        try {
          process.kill(pid);
        } catch {
          // gone already
        }
      }
      throw e;
    } finally {
      // Any answer from the worker, a failure too, comes after it stopped the server.
      if (pid !== undefined) servers.delete(pid);
    }
  };

  try {
    await before;
    if (abort.signal.aborted) return { ok: false, error: 'cancelled' };
    const build = await llamaBuild();
    let suggestions;
    try {
      suggestions = await run(build);
    } catch (e) {
      // A GPU the Vulkan build saw but couldn't use (an old driver, too
      // little memory): the CPU build is slower but works everywhere.
      if (build !== 'llama-vulkan' || !(e instanceof WorkerError) || e.code !== 'llama-wont-start') throw e;
      log('warn', 'suggest', `the Vulkan build didn't start, using the CPU one: ${errorText(e)}`);
      decided = Promise.resolve('llama-cpu');
      suggestions = await run('llama-cpu');
    }
    // A job that was replaced has nothing to add, and would write over the new one's result.
    if (abort.signal.aborted) return { ok: false, error: 'cancelled' };
    const result: CachedSuggestions = { version: SUGGESTIONS_VERSION, key, createdAt: new Date().toISOString(), suggestions };
    await writeFileAtomic(file, JSON.stringify(result));
    return { ok: true, suggestions };
  } catch (e) {
    if (abort.signal.aborted) return { ok: false, error: 'cancelled' };
    logFailure('suggest', e);
    const code = e instanceof WorkerError ? e.code : undefined;
    const detail = e instanceof Error ? e.message : String(e);
    if (code === 'network' || code === 'http' || code === 'checksum' || code === 'extract') return { ok: false, error: 'download-failed', detail };
    return { ok: false, error: 'failed', detail };
  } finally {
    if (running === abort) running = undefined;
    ended();
  }
}

/** Downloads whatever is missing, reporting progress over all of it. */
async function installTools(missing: string[], send: (p: SuggestProgress) => void, signal: AbortSignal): Promise<void> {
  const total = missing.reduce((sum, id) => sum + tool(id).size, 0);
  let done = 0;
  for (const id of missing) {
    await callWorker('installTool', [id, downloadedToolDir(id)], {
      signal,
      onProgress: (p) => send({ phase: 'download', received: done + (p as { received: number }).received, total }),
    });
    done += tool(id).size;
  }
}
