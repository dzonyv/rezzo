/** Shared pieces of the suggestions spike: the transcript it reads and the sentences it shows a model. */
import path from 'node:path';

/** Everything made from speech lives here, outside the repo. Override with REZZO_SUGGEST. */
export const suggestDir = process.env.REZZO_SUGGEST ?? 'D:\\RezzoMedia\\suggest';

export interface SpikeWord {
  text: string;
  start: number;
  end: number;
  p: number;
  /** Voice number as the app would have it, -1 when nobody. */
  voice: number;
}

export interface SpikeTranscript {
  id: string;
  seconds: number;
  voices: number;
  words: SpikeWord[];
}

export interface Sentence {
  /** Index in the episode's sentence list. */
  n: number;
  start: number;
  end: number;
  voice: number;
  text: string;
  words: number;
}

/** A sentence ends at . ? ! …, at a change of voice, at a pause this long, or at this many words. */
const PAUSE = 1.5;
const MAX_WORDS = 45;

export function sentencesOf(words: readonly SpikeWord[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: SpikeWord[] = [];
  const flush = () => {
    if (!cur.length) return;
    const voices = new Map<number, number>();
    for (const w of cur) voices.set(w.voice, (voices.get(w.voice) ?? 0) + 1);
    const voice = [...voices].sort((a, b) => b[1] - a[1])[0]![0];
    out.push({ n: out.length, start: cur[0]!.start, end: cur.at(-1)!.end, voice, text: cur.map((w) => w.text).join(' '), words: cur.length });
    cur = [];
  };
  for (const [i, w] of words.entries()) {
    const prev = words[i - 1];
    if (prev && cur.length && (w.voice !== prev.voice || w.start - prev.end >= PAUSE)) flush();
    cur.push(w);
    if (/[.?!…]["”»)]?$/.test(w.text) || cur.length >= MAX_WORDS) flush();
  }
  flush();
  return out;
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Voices as letters, the way a reader would tell them apart. */
export const voiceName = (v: number) => (v < 0 ? '?' : String.fromCharCode(65 + (v % 26)));

export const transcriptFile = (id: string) => path.join(suggestDir, id, 'transcript.json');
