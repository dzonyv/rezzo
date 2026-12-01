/**
 * A baseline without a model: scores every stretch of 30-60 s from what the
 * app already knows (voices, word times, loudness) and keeps the best ones
 * that don't overlap.
 *
 *   node suggest/heuristics.ts <transcript id>
 *
 * Features, each as a z-score over the episode: changes of voice, question and
 * exclamation marks, words per second, and loudness against the episode's
 * median. Writes picks.heuristic.json next to the transcript.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readSamples } from '../voices/common.ts';
import { sentencesOf, suggestDir, transcriptFile, type SpikeTranscript } from './common.ts';

const id = process.argv[2];
if (!id) throw new Error('usage: node suggest/heuristics.ts <id>');
const transcript = JSON.parse(await readFile(transcriptFile(id), 'utf8')) as SpikeTranscript;
const sentences = sentencesOf(transcript.words);
const samples = await readSamples(path.join(suggestDir, id, 'audio-16k.wav'));

const rmsDb = (from: number, to: number) => {
  let sum = 0;
  const a = Math.floor(from * 16000);
  const b = Math.min(samples.length, Math.floor(to * 16000));
  for (let i = a; i < b; i++) sum += samples[i]! * samples[i]!;
  return 10 * Math.log10(Math.max(sum / Math.max(1, b - a), 1e-10));
};

interface Candidate {
  start: number;
  end: number;
  f: number[];
  score: number;
}
const candidates: Candidate[] = [];
for (let i = 0; i < sentences.length; i++) {
  let j = i;
  while (j + 1 < sentences.length && sentences[j]!.end - sentences[i]!.start < 30) j++;
  const span = sentences.slice(i, j + 1);
  const start = span[0]!.start;
  const end = span.at(-1)!.end;
  if (end - start < 20 || end - start > 60) continue;
  const turns = span.filter((s, k) => k > 0 && s.voice !== span[k - 1]!.voice).length;
  const marks = span.reduce((n, s) => n + (s.text.match(/[?!]/g)?.length ?? 0), 0);
  const rate = span.reduce((n, s) => n + s.words, 0) / (end - start);
  candidates.push({ start, end, f: [turns, marks, rate, rmsDb(start, end)], score: 0 });
}
const stats = candidates[0]!.f.map((_, k) => {
  const xs = candidates.map((c) => c.f[k]!);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length) || 1;
  return { mean, sd };
});
for (const c of candidates) c.score = c.f.reduce((s, x, k) => s + (x - stats[k]!.mean) / stats[k]!.sd, 0);
candidates.sort((a, b) => b.score - a.score);
const picks: Candidate[] = [];
for (const c of candidates) {
  if (picks.some((p) => Math.min(p.end, c.end) > Math.max(p.start, c.start))) continue;
  picks.push(c);
  if (picks.length >= 30) break;
}
await writeFile(
  path.join(suggestDir, id, 'picks.heuristic.json'),
  JSON.stringify({ id, tag: 'heuristic', picks: picks.map((p) => ({ start: p.start, end: p.end, score: p.score, title: '' })) }, null, 1),
);
console.log(`${candidates.length} candidates, ${picks.length} picks`);
