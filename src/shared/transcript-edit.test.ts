import { describe, expect, it } from 'vitest';
import type { Segment } from './project.ts';
import { mergeWithNext, MIN_WORD_SECONDS, setWordText, setWordTiming, splitTime } from './transcript-edit.ts';

const w = (text: string, start: number, end: number, p = 0.5) => ({ text, start, end, p });
const seg = (...words: ReturnType<typeof w>[]): Segment => ({ start: words[0]!.start, end: words.at(-1)!.end, words });

/** Two sentences: "Dobroveče svima." | "Igrali futbal ski." */
const sample = (): Segment[] => [
  seg(w('Dobroveče', 1, 2), w('svima.', 2, 2.5)),
  seg(w('Igrali', 3, 3.4), w('futbal', 3.4, 3.8), w('ski.', 3.8, 4)),
];
const texts = (segments: Segment[]) => segments.map((s) => s.words.map((x) => x.text));

describe('setWordText', () => {
  it('replaces the text and marks the word certain, and typed', () => {
    const s = sample();
    expect(setWordText(s, { segment: 1, word: 1 }, 'fudbal')).toBe(1);
    expect(s[1]!.words[1]).toEqual({ ...w('fudbal', 3.4, 3.8, 1), typed: true });
  });

  it('splits at spaces and shares the time by length', () => {
    const s = sample();
    expect(setWordText(s, { segment: 0, word: 0 }, ' Dobro  veče ')).toBe(2);
    expect(s[0]!.words.slice(0, 2)).toEqual([
      { ...w('Dobro', 1, 1.556, 1), typed: true },
      { ...w('veče', 1.556, 2, 1), typed: true },
    ]);
    expect(s[0]).toMatchObject({ start: 1, end: 2.5 });
  });

  it('writes Cyrillic as Latin', () => {
    const s = sample();
    setWordText(s, { segment: 0, word: 1 }, 'свима.');
    expect(s[0]!.words[1]!.text).toBe('svima.');
  });

  it('deletes the word when the text is empty, and an emptied segment with it', () => {
    const s = sample();
    expect(setWordText(s, { segment: 0, word: 0 }, '  ')).toBe(0);
    expect(s[0]).toMatchObject({ start: 2, end: 2.5 });
    setWordText(s, { segment: 0, word: 0 }, '');
    expect(texts(s)).toEqual([['Igrali', 'futbal', 'ski.']]);
  });

  it('keeps a caption page starting at the word', () => {
    const s = sample();
    s[0]!.words[0]!.pageBreak = true;
    setWordText(s, { segment: 0, word: 0 }, 'Dobro veče');
    expect(s[0]!.words.map((x) => x.pageBreak)).toEqual([true, undefined, undefined]);
  });

  it('moves a caption page start to the next word when the word is deleted, across segments too', () => {
    const s = sample();
    s[0]!.words[1]!.pageBreak = true;
    setWordText(s, { segment: 0, word: 1 }, '');
    expect(s[1]!.words[0]!.pageBreak).toBe(true);
  });

  it('leaves an unchanged word alone, confidence included', () => {
    const s = sample();
    setWordText(s, { segment: 1, word: 0 }, 'Igrali');
    expect(s[1]!.words[0]!.p).toBe(0.5);
  });
});

describe('splitTime', () => {
  it('keeps a word without length in one place', () => {
    expect(splitTime({ start: 2, end: 2 }, ['a', 'b'])).toEqual([{ start: 2, end: 2 }, { start: 2, end: 2 }]);
  });
});

describe('mergeWithNext', () => {
  it('joins two words into one spanning both', () => {
    const s = sample();
    expect(mergeWithNext(s, { segment: 1, word: 1 })).toBe(true);
    expect(s[1]!.words).toEqual([w('Igrali', 3, 3.4), { ...w('futbalski.', 3.4, 4, 1), typed: true }]);
  });

  it('forgets how Whisper wrote the first half of a joined word', () => {
    const s = sample();
    s[1]!.words[1]!.spoken = 'futbaal';
    mergeWithNext(s, { segment: 1, word: 1 });
    expect(s[1]!.words[1]!.spoken).toBeUndefined();
  });

  it('pulls the next segment\'s first word across the break', () => {
    const s = sample();
    mergeWithNext(s, { segment: 0, word: 1 });
    expect(texts(s)).toEqual([['Dobroveče', 'svima.Igrali'], ['futbal', 'ski.']]);
    expect(s[0]!.end).toBe(3.4);
    expect(s[1]!.start).toBe(3.4);
  });

  it('does nothing at the last word', () => {
    expect(mergeWithNext(sample(), { segment: 1, word: 2 })).toBe(false);
  });
});

describe('setWordTiming', () => {
  it('moves a word inside the gap around it', () => {
    const s = sample();
    setWordTiming(s, { segment: 0, word: 1 }, 2.1, 2.7);
    expect(s[0]!.words[1]).toMatchObject({ start: 2.1, end: 2.7 });
    expect(s[0]!.end).toBe(2.7);
  });

  it('pushes the neighbours back where they touch', () => {
    const s = sample();
    setWordTiming(s, { segment: 1, word: 1 }, 3.3, 3.9);
    expect(s[1]!.words.map((x) => [x.start, x.end])).toEqual([[3, 3.3], [3.3, 3.9], [3.9, 4]]);
  });

  it('works across a segment break', () => {
    const s = sample();
    setWordTiming(s, { segment: 1, word: 0 }, 2.4, 3.4);
    expect(s[0]!.words[1]!.end).toBe(2.4);
    expect(s[0]!.end).toBe(2.4);
    expect(s[1]!.start).toBe(2.4);
  });

  it('never squeezes a neighbour below the minimum or swaps words', () => {
    const s = sample();
    setWordTiming(s, { segment: 1, word: 1 }, 2, 5);
    const [igrali, futbal, ski] = s[1]!.words;
    expect(futbal!.start).toBeCloseTo(igrali!.start + MIN_WORD_SECONDS);
    expect(futbal!.end).toBeCloseTo(ski!.end - MIN_WORD_SECONDS);
    expect(ski!.start).toBe(futbal!.end);
  });

  it('keeps a word at least the minimum long', () => {
    const s = sample();
    setWordTiming(s, { segment: 0, word: 0 }, 1.5, 1.2);
    expect(s[0]!.words[0]).toMatchObject({ start: 1.5, end: 1.54 });
  });

  /** An 80 ms word split into four: 20 ms each, under the minimum. */
  const short = (): Segment[] => {
    const s = [seg(w('aiai', 0, 0.08))];
    setWordText(s, { segment: 0, word: 0 }, 'a i a i');
    return s;
  };
  const times = (segments: Segment[]) => segments.flatMap((x) => x.words.map((y) => [y.start, y.end]));

  it('leaves words too short to give way where they are', () => {
    const s = short();
    setWordTiming(s, { segment: 0, word: 1 }, 0.04, 0.04);
    expect(times(s)).toEqual([[0, 0.02], [0.02, 0.04], [0.04, 0.06], [0.06, 0.08]]);
  });

  it('gives a word what room there is when that is less than the minimum', () => {
    // 50 ms from the previous word's start to the next one's end, whose own 10 ms stay theirs.
    const s = [seg(w('a', 1, 1.01), w('i', 1.015, 1.03), w('a', 1.04, 1.05))];
    setWordTiming(s, { segment: 0, word: 1 }, 1.02, 1.021);
    expect(times(s)).toEqual([[1, 1.01], [1.01, 1.04], [1.04, 1.05]]);
  });

  it('keeps the first and the last word in order where there is no room', () => {
    const first = short();
    setWordTiming(first, { segment: 0, word: 0 }, 0.01, 0.07);
    expect(times(first)).toEqual(times(short()));
    // Nothing comes after the last word, so it can still grow.
    const last = short();
    setWordTiming(last, { segment: 0, word: 3 }, 0.01, 0.07);
    expect(times(last)).toEqual([[0, 0.02], [0.02, 0.04], [0.04, 0.06], [0.06, 0.1]]);
  });

  it('keeps short words in order across a segment break', () => {
    const s = [seg(w('a', 1, 1.02)), seg(w('i', 1.02, 1.04)), seg(w('a', 1.04, 1.06), w('i', 1.06, 1.08))];
    setWordTiming(s, { segment: 1, word: 0 }, 1.04, 1.08);
    expect(times(s)).toEqual([[1, 1.02], [1.02, 1.04], [1.04, 1.06], [1.06, 1.08]]);
    expect(s.map((x) => [x.start, x.end])).toEqual([[1, 1.02], [1.02, 1.04], [1.04, 1.08]]);
  });

  it('changes nothing when the neighbours leave no room at all', () => {
    // Whisper's timings can step back; there is no order to keep here.
    const s = [seg(w('a', 1.05, 1.1), w('i', 1.05, 1.05), w('a', 1.04, 1.05))];
    const before = times(s);
    setWordTiming(s, { segment: 0, word: 1 }, 1.06, 1.2);
    expect(times(s)).toEqual(before);
  });

  it('never makes a reversed or empty word, wherever a word is moved', () => {
    const lengths = [0.001, 0.02, 0.04, 0.3];
    for (const a of lengths) for (const b of lengths) for (const c of lengths) for (const gap of [0, 0.0304]) {
      const make = () => {
        const at = [1, 1 + a + gap, 1 + a + b + 2 * gap];
        return [seg(w('a', at[0]!, at[0]! + a)), seg(w('b', at[1]!, at[1]! + b), w('c', at[2]!, at[2]! + c), w('d', at[2]! + c, at[2]! + c + 0.02))];
      };
      const refs = [{ segment: 0, word: 0 }, { segment: 1, word: 0 }, { segment: 1, word: 1 }, { segment: 1, word: 2 }];
      for (const at of refs) for (const start of [0, 1.01, 1.05, 1.3, 9]) for (const end of [0, 1.01, 1.05, 1.3, 9]) {
        const s = make();
        setWordTiming(s, at, start, end);
        const flat = times(s).flat();
        for (let i = 1; i < flat.length; i++) {
          // Inside a word the end comes after the start; between words touching is fine.
          if (i % 2 === 1) expect(flat[i]!).toBeGreaterThan(flat[i - 1]!);
          else expect(flat[i]! - flat[i - 1]!).toBeGreaterThan(-1e-9);
        }
        for (const x of s) expect([x.start, x.end]).toEqual([x.words[0]!.start, x.words.at(-1)!.end]);
      }
    }
  });
});
