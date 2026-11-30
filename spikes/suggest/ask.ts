/**
 * Asks a local model, through llama-server, which stretches of a transcript
 * would make good short clips.
 *
 *   node suggest/ask.ts <transcript id> --model <gguf> [--backend vulkan|cuda|cpu]
 *       [--window 8] [--overlap 1] [--ngl 99] [--cpu-moe 0] [--ctx 16384] [--tag name]
 *
 * The transcript is cut into windows of `window` minutes. Each window goes to
 * the model as numbered sentences with a voice letter; the answer is held to
 * a JSON schema (llama.cpp turns it into a grammar), so it always parses.
 * Picks from all windows are joined, overlaps keep the higher score, and the
 * result is written to <suggestDir>/<id>/picks.<tag>.json with timings.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { vendorDir } from '../shared/paths.ts';
import { clock, sentencesOf, suggestDir, transcriptFile, voiceName, type Sentence, type SpikeTranscript } from './common.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' },
    backend: { type: 'string', default: 'vulkan' },
    window: { type: 'string', default: '8' },
    overlap: { type: 'string', default: '1' },
    ngl: { type: 'string', default: 'auto' },
    'cpu-moe': { type: 'string', default: '0' },
    ctx: { type: 'string', default: '16384' },
    tag: { type: 'string' },
    port: { type: 'string', default: '8091' },
    minutes: { type: 'string' },
    think: { type: 'boolean', default: false },
    /** Show each sentence's start time, so the model can judge length. */
    times: { type: 'boolean', default: false },
  },
});
const id = positionals[0];
if (!id || !values.model) throw new Error('usage: node suggest/ask.ts <id> --model <file.gguf>');
const modelPath = path.isAbsolute(values.model) ? values.model : path.join(vendorDir, '..', '..', 'models', 'llm', values.model);
const tag = values.tag ?? `${path.basename(modelPath, '.gguf')}.${values.backend}`;
const WINDOW = Number(values.window) * 60;
const OVERLAP = Number(values.overlap) * 60;

export const MIN_CLIP = 15;
export const MAX_CLIP = 90;

const SYSTEM = `You are an editor who cuts vertical short clips (TikTok, Reels, Shorts) out of long Serbian, Croatian or Bosnian podcasts and talk shows.

You get part of a transcript as numbered sentences. ${values.times ? 'Each line is "[number] minutes:seconds (voice letter) text", where the time is when the sentence starts; a clip lasts from the start of its first sentence to the start of the sentence after its last one.' : 'Each line is "[number] (voice letter) text".'} Whisper wrote the transcript, so expect some wrong words.

Pick the stretches that would work best as a clip on their own, 20 to 90 seconds long. A good clip:
- opens with a hook: a strong or surprising claim, a sharp question, a joke, the start of a story, a clash between two people;
- makes sense without the rest of the episode;
- has a payoff and ends on a finished thought, not in the middle of an argument;
- isn't procedure, greetings, reading out lists or housekeeping.

If nothing in this part is good, return no clips. Never return more than 3.
For each clip give the first and the last sentence number, a title of at most 8 words in the language of the transcript, written in Latin script with correct diacritics (č, ć, š, ž, đ), a one-sentence reason in English, and a score from 1 to 10.`;

const SCHEMA = {
  type: 'object',
  properties: {
    clips: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          first: { type: 'integer' },
          last: { type: 'integer' },
          title: { type: 'string' },
          reason: { type: 'string' },
          score: { type: 'integer', minimum: 1, maximum: 10 },
        },
        required: ['first', 'last', 'title', 'reason', 'score'],
      },
    },
  },
  required: ['clips'],
};

interface Pick {
  first: number;
  last: number;
  start: number;
  end: number;
  title: string;
  reason: string;
  score: number;
  window: number;
}

function server(): Promise<ChildProcess> {
  const exe = path.join(vendorDir, `llama-${values.backend}`, 'llama-server.exe');
  const args = ['-m', modelPath, '--port', values.port!, '-c', values.ctx!, '-fa', 'on', '--no-webui', '-np', '1', '-t', '8', '--jinja'];
  if (values.ngl !== 'auto') args.push('-ngl', values.ngl!);
  if (Number(values['cpu-moe']) > 0) args.push('--n-cpu-moe', values['cpu-moe']!);
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  child.stderr!.on('data', (d: Buffer) => (log = (log + d.toString()).slice(-8000)));
  return new Promise((resolve, reject) => {
    child.on('exit', (code) => reject(new Error(`llama-server exited with ${code}\n${log}`)));
    const poll = async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${values.port}/health`);
        if (r.ok) return resolve(child);
      } catch {
        // not up yet
      }
      setTimeout(poll, 500);
    };
    void poll();
  });
}

async function ask(lines: string): Promise<{ clips: Omit<Pick, 'start' | 'end' | 'window'>[]; timings: Record<string, number> }> {
  const body = {
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: lines },
    ],
    temperature: 0.2,
    max_tokens: 1200,
    response_format: { type: 'json_schema', json_schema: { name: 'clips', schema: SCHEMA } },
    chat_template_kwargs: { enable_thinking: values.think },
  };
  const r = await fetch(`http://127.0.0.1:${values.port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const j = (await r.json()) as { choices: { message: { content: string } }[]; timings: Record<string, number> };
  return { ...(JSON.parse(j.choices[0]!.message.content) as { clips: Omit<Pick, 'start' | 'end' | 'window'>[] }), timings: j.timings };
}

const transcript = JSON.parse(await readFile(transcriptFile(id), 'utf8')) as SpikeTranscript;
const limit = values.minutes ? Number(values.minutes) * 60 : Infinity;
const sentences = sentencesOf(transcript.words).filter((s) => s.start < limit);
const lastTime = sentences.at(-1)!.end;

const t0 = performance.now();
const child = await server();
const loadSeconds = (performance.now() - t0) / 1000;
const picks: Pick[] = [];
const windows: { from: number; to: number; promptTokens: number; outTokens: number; promptPerSec: number; outPerSec: number; seconds: number; clips: number; dropped: number }[] = [];
try {
  for (let from = 0, w = 0; from < lastTime; from += WINDOW - OVERLAP, w++) {
    const inWindow: Sentence[] = sentences.filter((s) => s.start >= from && s.start < from + WINDOW);
    if (inWindow.length < 5) break;
    const lines = inWindow.map((s) => `[${s.n}]${values.times ? ` ${clock(s.start)}` : ''} (${voiceName(s.voice)}) ${s.text}`).join('\n');
    const t = performance.now();
    const answer = await ask(lines);
    let dropped = 0;
    for (const c of answer.clips) {
      const a = sentences[c.first];
      const b = sentences[c.last];
      if (!a || !b || c.last < c.first || a.start < from - 1 || b.start >= from + WINDOW) {
        dropped++;
        continue;
      }
      picks.push({ ...c, start: a.start, end: b.end, window: w });
    }
    const tm = answer.timings;
    windows.push({
      from,
      to: Math.min(lastTime, from + WINDOW),
      promptTokens: tm.prompt_n ?? 0,
      outTokens: tm.predicted_n ?? 0,
      promptPerSec: tm.prompt_per_second ?? 0,
      outPerSec: tm.predicted_per_second ?? 0,
      seconds: (performance.now() - t) / 1000,
      clips: answer.clips.length,
      dropped,
    });
    const last = windows.at(-1)!;
    console.log(`${clock(from)}  ${last.promptTokens} tok in at ${last.promptPerSec.toFixed(0)}/s, ${last.outTokens} out at ${last.outPerSec.toFixed(1)}/s, ${last.seconds.toFixed(1)} s, ${last.clips} clips (${dropped} bad)`);
  }
} finally {
  child.kill();
}

// Overlapping picks from neighbouring windows: keep the higher score.
picks.sort((a, b) => b.score - a.score || a.start - b.start);
const kept: Pick[] = [];
for (const p of picks) {
  if (kept.some((k) => Math.min(k.end, p.end) - Math.max(k.start, p.start) > 0.5 * Math.min(k.end - k.start, p.end - p.start))) continue;
  kept.push(p);
}
kept.sort((a, b) => a.start - b.start);
const total = windows.reduce((s, w) => s + w.seconds, 0);
const out = { id, tag, model: path.basename(modelPath), backend: values.backend, think: values.think, loadSeconds, speechSeconds: lastTime, askSeconds: total, windows, picks: kept, allPicks: picks.length };
await mkdir(path.join(suggestDir, id), { recursive: true });
await writeFile(path.join(suggestDir, id, `picks.${tag}.json`), JSON.stringify(out, null, 1));
const lengths = kept.map((p) => p.end - p.start);
console.log(`\n${tag}: load ${loadSeconds.toFixed(1)} s, asking ${total.toFixed(0)} s for ${(lastTime / 60).toFixed(1)} min (${((total / lastTime) * 3600 / 60).toFixed(1)} min per hour)`);
console.log(`${kept.length} picks kept of ${picks.length}; in ${MIN_CLIP}-${MAX_CLIP} s: ${lengths.filter((l) => l >= MIN_CLIP && l <= MAX_CLIP).length}; median length ${[...lengths].sort((a, b) => a - b)[Math.floor(lengths.length / 2)]?.toFixed(0)} s`);
