/**
 * Transcript search that forgives what people leave out when typing fast:
 * case, diacritics (c finds č and ć) and punctuation. "đ" is found by
 * "dj" or by "d", since people write it both ways.
 */
import type { Word } from '../../../shared/project.ts';

/** A match covers words first..last (inclusive). */
export interface Match {
  first: number;
  last: number;
}

/** Lowercase, no diacritics, letters and digits only. đ stays: whether it's "dj" or "d" is up to the search. */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export interface SearchIndex {
  /** All words folded and joined with single spaces. */
  text: string;
  /** For each character of `text`, the word it belongs to. */
  wordOf: Int32Array;
}

export function buildIndex(words: readonly Word[]): SearchIndex {
  const parts: string[] = [];
  const owners: number[] = [];
  words.forEach((w, i) => {
    const f = fold(w.text);
    if (!f) return;
    if (parts.length > 0) {
      parts.push(' ');
      owners.push(i);
    }
    parts.push(f);
    for (let k = 0; k < f.length; k++) owners.push(i);
  });
  return { text: parts.join(''), wordOf: Int32Array.from(owners) };
}

/** What each spelling of đ in a query finds: a đ typed finds all three, "dj" and "d" find themselves and đ. */
const SPELLINGS = new Map<string, readonly string[]>([
  ['đ', ['đ', 'dj', 'd']],
  ['dj', ['đ', 'dj', 'đj']],
  ['d', ['đ', 'd']],
]);

/** The longest query the search box takes. Every place in the transcript is tried, so a page pasted in could hold up the window. */
export const MAX_QUERY_CHARS = 200;

/**
 * The query folded as the words are, single spaces between its own, in
 * pieces: each đ, dj and d with all it may be written as, so one doesn't
 * decide for the next, and the text between them as it is.
 */
function piecesOf(query: string): (readonly string[])[] {
  const folded = query.split(/\s+/).map(fold).filter(Boolean).join(' ');
  return folded.split(/(đ|dj|d)/).filter(Boolean).map((piece) => SPELLINGS.get(piece) ?? [piece]);
}

/** Where a match of `pieces` that starts at `at` ends, or -1 when there is none. */
function matchEnd(text: string, at: number, pieces: (readonly string[])[]): number {
  let ends = [at];
  for (const spellings of pieces) {
    const next: number[] = [];
    for (const end of ends) {
      for (const s of spellings) if (text.startsWith(s, end) && !next.includes(end + s.length)) next.push(end + s.length);
    }
    if (next.length === 0) return -1;
    ends = next;
  }
  return Math.max(...ends);
}

/** Every place the query occurs, in transcript order. Matches may start or end inside a word. */
export function search({ text, wordOf }: SearchIndex, query: string, limit = 5000): Match[] {
  const pieces = piecesOf(query);
  if (pieces.length === 0) return [];
  const found: Match[] = [];
  for (let at = 0; at < text.length && found.length < limit; at++) {
    const first = wordOf[at]!;
    // One result for a word, however many times the query is in it.
    if (found.at(-1)?.first === first) continue;
    const end = matchEnd(text, at, pieces);
    if (end !== -1) found.push({ first, last: wordOf[end - 1]! });
  }
  return found;
}
