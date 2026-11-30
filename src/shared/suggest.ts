/**
 * Suggested clips: what a local language model is shown and asked, and what
 * plain code does with its answers. The model reads the episode in windows
 * of numbered sentences and names up to three stretches per window that
 * would stand alone as a clip; code fits each to 15–90 s on sentence edges,
 * drops overlaps, has the model put the survivors in order in a second short
 * call on their titles, and keeps at most ten per hour of episode.
 * How this was settled is in spikes/REPORT.md, "Suggesting clips".
 */
import { z } from 'zod';
import type { Word } from './project.ts';
import { toLatin } from './transliterate.ts';
import { voiceAt, type VoiceTurn } from './voices.ts';

/** The cache file's version: suggestions.v1.json. */
export const SUGGESTIONS_VERSION = 1;
/** Part of the cache key: a change to the prompts or the rules below makes old suggestions stale. */
export const PROMPT_VERSION = 1;

/** A suggestion lasts this long, from its first word's start to its last word's end. */
export const MIN_SECONDS = 15;
export const MAX_SECONDS = 90;
/** At most this many suggestions per hour of episode (at least one). */
export const PER_HOUR = 10;

/** The model reads this much at a time, each window starting a minute before the last one ended. */
export const WINDOW_SECONDS = 8 * 60;
export const OVERLAP_SECONDS = 60;
export const MAX_PER_WINDOW = 3;

/** A sentence ends at . ? ! …, at a change of voice, at a pause this long, or at this many words. */
const PAUSE = 1.5;
const MAX_WORDS = 45;
const MAX_TITLE_CHARS = 80;

export interface VoicedWord {
  text: string;
  start: number;
  end: number;
  /** The voice talking, or null where nobody's voice was found. */
  voice: number | null;
}

/** Each word with the voice talking in its middle. */
export function voicedWords(words: readonly Pick<Word, 'text' | 'start' | 'end'>[], turns: readonly VoiceTurn[] | null): VoicedWord[] {
  return words.map((w) => ({ text: w.text, start: w.start, end: w.end, voice: turns ? voiceAt(turns, (w.start + w.end) / 2) : null }));
}

export interface Sentence {
  /** Position in the episode's sentence list; the model names sentences by it. */
  n: number;
  start: number;
  end: number;
  /** Whoever says most of its words. */
  voice: number | null;
  text: string;
}

export function sentencesOf(words: readonly VoicedWord[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: VoicedWord[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    const counts = new Map<number | null, number>();
    for (const w of cur) counts.set(w.voice, (counts.get(w.voice) ?? 0) + 1);
    const voice = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    out.push({ n: out.length, start: cur[0]!.start, end: cur.at(-1)!.end, voice, text: cur.map((w) => w.text).join(' ') });
    cur = [];
  };
  for (const [i, w] of words.entries()) {
    const prev = words[i - 1];
    if (prev && cur.length > 0 && (w.voice !== prev.voice || w.start - prev.end >= PAUSE)) flush();
    cur.push(w);
    if (/[.?!…]["”»)]?$/.test(w.text) || cur.length >= MAX_WORDS) flush();
  }
  flush();
  return out;
}

export interface SuggestWindow {
  /** Seconds where it starts; it holds the sentences starting before from + WINDOW_SECONDS. */
  from: number;
  sentences: Sentence[];
}

/**
 * The windows the model reads, by when sentences start. A window that would
 * only repeat what the one before it read is left out, and so is one with
 * too little speech for a clip.
 */
export function windowsOf(sentences: readonly Sentence[]): SuggestWindow[] {
  const out: SuggestWindow[] = [];
  const last = sentences.at(-1);
  if (!last) return out;
  for (let from = 0; from === 0 || from + OVERLAP_SECONDS <= last.start; from += WINDOW_SECONDS - OVERLAP_SECONDS) {
    const inside = sentences.filter((s) => s.start >= from && s.start < from + WINDOW_SECONDS);
    if (inside.length === 0 || inside.at(-1)!.end - inside[0]!.start < MIN_SECONDS) continue;
    out.push({ from, sentences: inside });
  }
  return out;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Voices as letters, the way a reader would tell them apart. */
const voiceLetter = (v: number | null) => (v === null ? '?' : String.fromCharCode(65 + (v % 26)));

/** One line per sentence: "[n] m:ss (voice letter) text". */
export const windowText = (w: SuggestWindow): string => w.sentences.map((s) => `[${s.n}] ${clock(s.start)} (${voiceLetter(s.voice)}) ${s.text}`).join('\n');

export const WINDOW_PROMPT = `You are an editor who cuts vertical short clips (TikTok, Reels, Shorts) out of long Serbian, Croatian or Bosnian podcasts and talk shows.

You get part of a transcript as numbered sentences. Each line is "[number] minutes:seconds (voice letter) text", where the time is when the sentence starts; a clip lasts from the start of its first sentence to the start of the sentence after its last one. Whisper wrote the transcript, so expect some wrong words.

Pick the stretches that would work best as a clip on their own, 20 to 90 seconds long. A good clip:
- opens with a hook: a strong or surprising claim, a sharp question, a joke, the start of a story, a clash between two people;
- makes sense without the rest of the episode;
- has a payoff and ends on a finished thought, not in the middle of an argument;
- isn't procedure, greetings, reading out lists or housekeeping.

If nothing in this part is good, return no clips. Never return more than ${MAX_PER_WINDOW}.
For each clip give the first and the last sentence number, a title of at most 8 words in the language of the transcript, written in Latin script with correct diacritics (č, ć, š, ž, đ), a one-sentence reason in English, and a score from 1 to 10.`;

/** The answer's JSON schema; llama-server turns it into a grammar, so the answer always has this shape. */
export const WINDOW_SCHEMA = {
  type: 'object',
  properties: {
    clips: {
      type: 'array',
      maxItems: MAX_PER_WINDOW,
      items: {
        type: 'object',
        properties: {
          first: { type: 'integer' },
          last: { type: 'integer' },
          title: { type: 'string', maxLength: MAX_TITLE_CHARS },
          reason: { type: 'string', maxLength: 300 },
          score: { type: 'integer', minimum: 1, maximum: 10 },
        },
        required: ['first', 'last', 'title', 'reason', 'score'],
      },
    },
  },
  required: ['clips'],
} as const;

/** One clip of a window's answer; anything that doesn't read as one is left out. */
const answerClipSchema = z.object({
  first: z.number().int(),
  last: z.number().int(),
  title: z.string(),
  reason: z.string().catch(''),
  score: z.number().catch(5),
});

export interface Candidate {
  /** First and last sentence. */
  first: number;
  last: number;
  /** The first sentence's start and the last one's end. */
  start: number;
  end: number;
  title: string;
  reason: string;
  score: number;
  /** Which window it came from, by position. */
  window: number;
}

/** A title as the clip's name: trimmed, Latin, without quotes around it, not too long. */
export function cleanTitle(title: string): string {
  let t = toLatin(title).replace(/\s+/g, ' ').trim();
  t = t.replace(/^["'„“”«»]+|["'„“”«»]+$/g, '').trim();
  if (t.length > MAX_TITLE_CHARS) t = `${t.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
  return t;
}

/**
 * The picks in a window's answer (the model's JSON text). A pick whose
 * sentences aren't in the window, or come in the wrong order, is dropped;
 * an answer that doesn't parse (cut off at the token limit) has none.
 */
export function picksOf(answer: string, window: SuggestWindow, index: number): Candidate[] {
  let clips: unknown;
  try {
    clips = (JSON.parse(answer) as { clips?: unknown }).clips;
  } catch {
    return [];
  }
  if (!Array.isArray(clips)) return [];
  const byN = new Map(window.sentences.map((s) => [s.n, s]));
  const out: Candidate[] = [];
  for (const raw of clips.slice(0, MAX_PER_WINDOW)) {
    const c = answerClipSchema.safeParse(raw);
    if (!c.success) continue;
    const a = byN.get(c.data.first);
    const b = byN.get(c.data.last);
    const title = cleanTitle(c.data.title);
    if (!a || !b || b.n < a.n || !title) continue;
    out.push({ first: a.n, last: b.n, start: a.start, end: b.end, title, reason: c.data.reason.trim(), score: c.data.score, window: index });
  }
  return out;
}

/**
 * The pick at 15–90 s on sentence edges: a long one keeps its opening,
 * where the hook is, and loses sentences from its end; a short one, or one
 * whose first sentence alone is too long, is dropped (null).
 */
export function fitPick(pick: Candidate, sentences: readonly Sentence[]): Candidate | null {
  const first = sentences[pick.first];
  if (!first) return null;
  let last = pick.last;
  while (last > pick.first && sentences[last]!.end - first.start > MAX_SECONDS) last--;
  const end = sentences[last]!.end;
  const length = end - first.start;
  if (length > MAX_SECONDS || length < MIN_SECONDS) return null;
  return { ...pick, last, end };
}

/**
 * Picks that share no time with each other: where two overlap (the same
 * moment from two windows, often), the higher score stays, then the one
 * from the earlier window. In the order they come in the episode.
 */
export function dropOverlaps(picks: readonly Candidate[]): Candidate[] {
  const kept: Candidate[] = [];
  const best = [...picks].sort((a, b) => b.score - a.score || a.window - b.window || a.start - b.start);
  for (const p of best) if (!kept.some((k) => Math.min(k.end, p.end) > Math.max(k.start, p.start))) kept.push(p);
  return kept.sort((a, b) => a.start - b.start);
}

export const RANK_PROMPT = `You are an editor who cuts vertical short clips (TikTok, Reels, Shorts) out of long Serbian, Croatian or Bosnian podcasts and talk shows.

You get candidate clips from one episode, one per line: "[number] title: why it was picked". Put them in order, from the clip most likely to hold a viewer who has never seen the episode to the least likely. Prefer a strong hook, a surprise, a joke, a story or a clash; put dry, procedural or vague ones last.
Return the numbers in that order, each number exactly once.`;

export const rankText = (picks: readonly Candidate[]): string => picks.map((p, i) => `[${i}] ${p.title}: ${p.reason}`).join('\n');

export function rankSchema(count: number) {
  return {
    type: 'object',
    properties: { order: { type: 'array', items: { type: 'integer', minimum: 0, maximum: Math.max(0, count - 1) }, minItems: count, maxItems: count } },
    required: ['order'],
  } as const;
}

/**
 * Every pick's position, best first, from the ranking answer: the numbers
 * it gives in its order (each once), then whatever it left out by score.
 * With no usable answer (null), by score alone.
 */
export function rankedOrder(answer: string | null, picks: readonly Candidate[]): number[] {
  const order: number[] = [];
  let given: unknown = null;
  try {
    if (answer !== null) given = (JSON.parse(answer) as { order?: unknown }).order;
  } catch {
    given = null;
  }
  if (Array.isArray(given)) {
    for (const v of given) if (Number.isInteger(v) && v >= 0 && v < picks.length && !order.includes(v as number)) order.push(v as number);
  }
  const rest = picks.map((_, i) => i).filter((i) => !order.includes(i));
  rest.sort((a, b) => picks[b]!.score - picks[a]!.score || picks[a]!.start - picks[b]!.start);
  return [...order, ...rest];
}

/** How many suggestions an episode this long gets. */
export const limitFor = (seconds: number): number => Math.max(1, Math.round((PER_HOUR * seconds) / 3600));

export const suggestionSchema = z.object({
  /** The first word's start and the last word's end, in source seconds. */
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  title: z.string().min(1),
  /** 1 for the best. */
  rank: z.number().int().positive(),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

/**
 * Every pick as a suggestion, best first. All of them are kept: the list
 * shows the best `limitFor()` of those the user hasn't dismissed or made a
 * clip of, so dismissing one brings up the next.
 */
export function suggestionsOf(picks: readonly Candidate[], order: readonly number[]): Suggestion[] {
  return order.map((i, r) => ({ start: picks[i]!.start, end: picks[i]!.end, title: picks[i]!.title, rank: r + 1 }));
}

interface Range {
  start: number;
  end: number;
}

/** Whether two stretches are the same moment: at least half of the shorter one is in the other. */
export function sameMoment(a: Range, b: Range): boolean {
  const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return shared > 0 && shared >= 0.5 * Math.min(a.end - a.start, b.end - b.start);
}

/**
 * The suggestions to show, best first: at most `limit`, leaving out the
 * moments in `hidden` (dismissed ones, and clips already made). A new run
 * finds a moment at slightly different edges, so it's matched by overlap.
 */
export function shownSuggestions(all: readonly Suggestion[], hidden: readonly Range[], limit: number): Suggestion[] {
  return all.filter((s) => !hidden.some((h) => sameMoment(s, h))).slice(0, limit);
}

/** Who talks in a suggestion, most first: anyone with at least 2 s, or a tenth of it. */
export function voicesIn(range: Range, turns: readonly VoiceTurn[]): number[] {
  const time = new Map<number, number>();
  for (const t of turns) {
    const inside = Math.min(t.end, range.end) - Math.max(t.start, range.start);
    if (inside > 0) time.set(t.voice, (time.get(t.voice) ?? 0) + inside);
  }
  const enough = Math.min(2, 0.1 * (range.end - range.start));
  return [...time].filter(([, s]) => s >= enough).sort((a, b) => b[1] - a[1]).map(([v]) => v);
}

/**
 * What the suggestions depend on, as text to hash: the words with their
 * voices, the model and the prompt version. Any edit to a word, a voice or
 * the model makes the suggestions stale.
 */
export function keySource(words: readonly VoicedWord[], model: string): string {
  return JSON.stringify({ prompt: PROMPT_VERSION, model, words: words.map((w) => [w.text, w.start, w.end, w.voice]) });
}

/** suggestions.v1.json in the episode's cache folder. */
export const cachedSuggestionsSchema = z.object({
  version: z.literal(SUGGESTIONS_VERSION),
  /** sha256 of keySource(). */
  key: z.string(),
  createdAt: z.iso.datetime(),
  suggestions: z.array(suggestionSchema),
});
export type CachedSuggestions = z.infer<typeof cachedSuggestionsSchema>;
