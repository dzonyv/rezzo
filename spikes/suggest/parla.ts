/**
 * Builds a long stretch of openly licensed Serbian speech for the
 * suggestions spike, and transcribes it the way the app does.
 *
 *   node suggest/parla.ts <shard.parquet> [--video <youtube id>] [--minutes 60]
 *
 * Source: ParlaSpeech-RS 1.0 (CC BY 4.0, https://huggingface.co/datasets/classla/ParlaSpeech-RS),
 * sentence-sized pieces of the Serbian parliament's recordings with the
 * speaker's name. Pieces of one recording are put back in their order with
 * 1 s of silence between them, so the result plays like the session
 * (sentences over 30 s are missing from the dataset).
 *
 * Writes into <suggestDir>/<video>/: audio-16k.wav, whisper.json (large-v3-turbo
 * q5_0 with DTW and `sr`, as in the app), truth.json (who spoke when, from
 * the dataset) and transcript.json (words in Latin, with the dataset's speaker
 * as the voice). Nothing from it goes into the repo.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { asyncBufferFromFile, parquetReadObjects } from 'hyparquet';
import { modelsDir } from '../shared/paths.ts';
import { ffmpegExe, run } from '../shared/tools.ts';
import { MODELS, whisperCli } from '../whisper/run-matrix.ts';
import { wordsOf, type WhisperJson } from '../whisper/words.ts';
import { suggestDir, type SpikeTranscript } from './common.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { video: { type: 'string' }, minutes: { type: 'string', default: '60' } },
});
const shard = positionals[0];
if (!shard) throw new Error('usage: node suggest/parla.ts <shard.parquet> [--video id] [--minutes 60]');
const MAX_SECONDS = Number(values.minutes) * 60;
/** Whisper's DTW starts run late; the app shifts them by this much. */
const START_SHIFT = -0.1;
const MAX_GAP = 1;

const file = await asyncBufferFromFile(shard);
const meta = await parquetReadObjects({ file, columns: ['speaker_name', 'text_normalised', 'audio_length'] });
const audio = await parquetReadObjects({ file, columns: ['audio'], utf8: false });

interface Piece {
  video: string;
  from: number;
  to: number;
  speaker: string;
  text: string;
  bytes: Uint8Array;
}
const pieces: Piece[] = [];
for (const [i, row] of meta.entries()) {
  const a = audio[i]!.audio as { path: Uint8Array | string; bytes: Uint8Array };
  const name = typeof a.path === 'string' ? a.path : Buffer.from(a.path).toString('utf8');
  const m = /^(.+)_([\d.]+)-([\d.]+)\.flac$/.exec(name);
  if (!m) continue;
  pieces.push({ video: m[1]!, from: Number(m[2]), to: Number(m[3]), speaker: String(row.speaker_name), text: String(row.text_normalised), bytes: a.bytes });
}

// The recording with the most speech in this shard, unless one is named.
const totals = new Map<string, number>();
for (const p of pieces) totals.set(p.video, (totals.get(p.video) ?? 0) + p.to - p.from);
const video = values.video ?? [...totals].sort((a, b) => b[1] - a[1])[0]![0];
const chosen = pieces.filter((p) => p.video === video).sort((a, b) => a.from - b.from);
console.log(`${totals.size} recordings in the shard; using ${video} (${(totals.get(video)! / 60).toFixed(1)} min of pieces)`);

const dir = path.join(suggestDir, video);
await mkdir(path.join(dir, 'pieces'), { recursive: true });
const wav = path.join(dir, 'audio-16k.wav');

// Each piece's place in the joined audio: the gap before it is the one in
// the recording, capped at MAX_GAP.
const truth: { start: number; end: number; speaker: string; text: string }[] = [];
const list: string[] = [];
let t = 0;
for (const [i, p] of chosen.entries()) {
  const prev = chosen[i - 1];
  // FFmpeg's concat demuxer plays the whole silence file whatever `duration`
  // says, so every pause between pieces is exactly MAX_GAP.
  const gap = prev ? MAX_GAP : 0;
  if (t + gap + (p.to - p.from) > MAX_SECONDS) break;
  if (gap > 0) list.push(`file 'silence.flac'`);
  t += gap;
  const name = `p${String(i).padStart(5, '0')}.flac`;
  if (!existsSync(path.join(dir, 'pieces', name))) await writeFile(path.join(dir, 'pieces', name), p.bytes);
  list.push(`file 'pieces/${name}'`);
  truth.push({ start: t, end: t + p.to - p.from, speaker: p.speaker, text: p.text });
  t += p.to - p.from;
}
await writeFile(path.join(dir, 'truth.json'), JSON.stringify({ video, license: 'CC BY 4.0, ParlaSpeech-RS 1.0', seconds: t, pieces: truth }, null, 1));

if (!existsSync(wav)) {
  await run(ffmpegExe(), ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', String(MAX_GAP), path.join(dir, 'silence.flac')]);
  await writeFile(path.join(dir, 'list.txt'), list.join('\n'));
  await run(ffmpegExe(), ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
}
console.log(`${truth.length} pieces, ${(t / 60).toFixed(1)} min, ${new Set(truth.map((p) => p.speaker)).size} speakers`);

const base = path.join(dir, 'whisper');
if (!existsSync(`${base}.json`)) {
  const m = MODELS['large-v3-turbo-q5_0'];
  const t0 = performance.now();
  await run(whisperCli, ['-m', path.join(modelsDir, 'whisper', m.file), '-f', wav, '-l', 'sr', '-t', '8', '-np', '-ojf', '-of', base, '-dtw', m.dtw, '-nfa']);
  console.log(`transcribed in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}

// Voices: the dataset's speaker under each word's middle, numbered in order of
// appearance, the way the app numbers voices.
const speakers: string[] = [];
const voiceAt = (time: number): number => {
  const piece = truth.find((p) => time >= p.start - 0.3 && time <= p.end + 0.3);
  if (!piece) return -1;
  let v = speakers.indexOf(piece.speaker);
  if (v < 0) v = speakers.push(piece.speaker) - 1;
  return v;
};
const words = wordsOf(JSON.parse(await readFile(`${base}.json`, 'utf8')) as WhisperJson).map((w) => {
  const start = Math.max(0, (w.startDtw ?? w.start) + START_SHIFT);
  const end = Math.max(start, w.end);
  return { text: w.text, start, end, p: w.p, voice: voiceAt((start + end) / 2) };
});
const transcript: SpikeTranscript = { id: video, seconds: t, voices: speakers.length, words };
await writeFile(path.join(dir, 'transcript.json'), JSON.stringify(transcript));
await rm(path.join(dir, 'pieces'), { recursive: true, force: true });
console.log(`${words.length} words, ${speakers.length} voices; words without a voice: ${words.filter((w) => w.voice < 0).length}`);
