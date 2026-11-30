/**
 * Checks the app's suggestion engine on a spike transcript, and whether the
 * second, short call that orders the picks by their titles does better than
 * the model's own scores.
 *
 *   node suggest/rank.ts <transcript id> [--model Qwen3.5-4B-Q4_K_M.gguf] [--runs 3] [--backend vulkan]
 *
 * Each run reads the windows with a different seed, fits and de-overlaps the
 * picks as the app does (src/shared/suggest.ts, src/workers/media/suggest.ts),
 * then orders them three ways: by the ranking call, by score, and at random.
 * The top 10 of each are scored against <suggestDir>/<id>/reference.json the
 * way score.ts does. Prints aggregate numbers only; the picks go to
 * <suggestDir>/<id>/rank.<run>.json, outside the repo.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  dropOverlaps,
  fitPick,
  picksOf,
  RANK_PROMPT,
  rankedOrder,
  rankSchema,
  rankText,
  sentencesOf,
  WINDOW_PROMPT,
  WINDOW_SCHEMA,
  windowsOf,
  windowText,
  type Candidate,
} from '../../src/shared/suggest.ts';
import { startLlama } from '../../src/workers/media/suggest.ts';
import { modelsDir, vendorDir } from '../shared/paths.ts';
import { suggestDir, transcriptFile, type SpikeTranscript } from './common.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: 'Qwen3.5-4B-Q4_K_M.gguf' },
    backend: { type: 'string', default: 'vulkan' },
    runs: { type: 'string', default: '3' },
    top: { type: 'string', default: '10' },
  },
});
const id = positionals[0];
if (!id) throw new Error('usage: node suggest/rank.ts <id>');
const TOP = Number(values.top);
const modelFile = path.isAbsolute(values.model!) ? values.model! : path.join(modelsDir, 'llm', values.model!);

interface Span {
  start: number;
  end: number;
}
const ref = (JSON.parse(await readFile(path.join(suggestDir, id, 'reference.json'), 'utf8')) as { moments: Span[] }).moments;
const hit = (a: Span, b: Span) => Math.min(a.end, b.end) - Math.max(a.start, b.start) >= 0.5 * Math.min(a.end - a.start, b.end - b.start);
const hits = (picks: readonly Span[]) => picks.filter((p) => ref.some((r) => hit(p, r))).length;

const transcript = JSON.parse(await readFile(transcriptFile(id), 'utf8')) as SpikeTranscript;
const words = transcript.words.map((w) => ({ text: w.text, start: w.start, end: w.end, voice: w.voice < 0 ? null : w.voice }));
const sentences = sentencesOf(words);
const windows = windowsOf(sentences);
console.log(`${sentences.length} sentences, ${windows.length} windows`);

const rows: string[][] = [['run', 'kept', 'good among kept', 'top: ranked', 'top: ranked again', 'top: by score', 'top: random (expected)', 'seconds']];
for (let run = 1; run <= Number(values.runs); run++) {
  const t0 = performance.now();
  const signal = new AbortController().signal;
  const server = await startLlama(path.join(vendorDir, `llama-${values.backend}`), modelFile, signal, { seed: run });
  try {
    const picks: Candidate[] = [];
    for (const [i, w] of windows.entries()) {
      const answer = await server.chat(WINDOW_PROMPT, windowText(w), WINDOW_SCHEMA, 1200, signal);
      for (const p of picksOf(answer, w, i)) {
        const fitted = fitPick(p, sentences);
        if (fitted) picks.push(fitted);
      }
    }
    const kept = dropOverlaps(picks);
    const ask = () => server.chat(RANK_PROMPT, rankText(kept), rankSchema(kept.length), 8 * kept.length + 64, signal);
    const ranked = rankedOrder(await ask(), kept);
    const again = rankedOrder(await ask(), kept);
    const byScore = rankedOrder(null, kept);
    const top = (order: number[]) => order.slice(0, TOP).map((i) => kept[i]!);
    const good = hits(kept);
    const expected = kept.length ? (good * Math.min(TOP, kept.length)) / kept.length : 0;
    rows.push([
      String(run),
      String(kept.length),
      String(good),
      String(hits(top(ranked))),
      String(hits(top(again))),
      String(hits(top(byScore))),
      expected.toFixed(1),
      ((performance.now() - t0) / 1000).toFixed(0),
    ]);
    await writeFile(path.join(suggestDir, id, `rank.${run}.json`), JSON.stringify({ kept, ranked, again, byScore }, null, 1));
  } finally {
    await server.stop();
  }
  console.log(rows.at(-1)!.join('  '));
}
console.log(`\n| ${rows[0]!.join(' | ')} |\n|${rows[0]!.map(() => '---').join('|')}|\n${rows.slice(1).map((r) => `| ${r.join(' | ')} |`).join('\n')}`);
