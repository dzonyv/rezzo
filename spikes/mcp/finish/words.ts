/** A clip's words with their times in the episode and in the finished clip. */
import { keptPieces, outputTime, type ClipSpan } from '../../../src/shared/skips.ts';
import { WORD_SHARE } from './rules.ts';

export interface SpokenWord {
  text: string;
  start: number;
  end: number;
}

export interface ClipWord extends SpokenWord {
  /** Seconds into the finished clip, null when the word is cut. */
  clip: { start: number; end: number } | null;
}

/**
 * The words said between the clip's ends. outputTime() alone would put a cut
 * word at the join, so what's left of it is looked at first: with less than
 * WORD_SHARE of it playing it's cut, otherwise its time is that of the part
 * that plays. Whisper gives many words no length at all (DTW starts them after
 * their token ends); one of those plays if its start does.
 */
export function clipWords(clip: ClipSpan, words: readonly SpokenWord[]): ClipWord[] {
  const pieces = keptPieces(clip);
  return words
    .filter((w) => (w.end > clip.start || w.start >= clip.start) && w.start < clip.end)
    .map((w) => {
      if (w.end <= w.start) {
        const at = pieces.some((p) => w.start >= p.start && w.start < p.end) ? outputTime(clip, w.start) : null;
        return { ...w, clip: at === null ? null : { start: at, end: at } };
      }
      const parts = pieces.map((p) => ({ start: Math.max(p.start, w.start), end: Math.min(p.end, w.end) })).filter((p) => p.end > p.start);
      const plays = parts.reduce((sum, p) => sum + p.end - p.start, 0);
      if (!parts.length || plays < (w.end - w.start) * WORD_SHARE - 1e-9) return { ...w, clip: null };
      return { ...w, clip: { start: outputTime(clip, parts[0]!.start), end: outputTime(clip, parts.at(-1)!.end) } };
    });
}

const seconds = (t: number) => t.toFixed(2);

/** What get_words returns: one word a line, episode time, then clip time or "cut". */
export const wordLines = (clip: ClipSpan, words: readonly SpokenWord[]): string =>
  clipWords(clip, words)
    .map((w) => `${seconds(w.start)}-${seconds(w.end)}\t${w.clip ? `${seconds(w.clip.start)}-${seconds(w.clip.end)}` : 'cut'}\t${w.text}`)
    .join('\n');
