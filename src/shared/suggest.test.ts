import { describe, expect, it } from 'vitest';
import {
  cleanTitle,
  dropOverlaps,
  fitPick,
  keySource,
  limitFor,
  OVERLAP_SECONDS,
  picksOf,
  rankedOrder,
  rankSchema,
  sameMoment,
  shownSuggestions,
  sentencesOf,
  suggestionsOf,
  voicedWords,
  voicesIn,
  WINDOW_SCHEMA,
  WINDOW_SECONDS,
  windowsOf,
  windowText,
  type Candidate,
  type Sentence,
  type VoicedWord,
} from './suggest.ts';

/** Words of 0.4 s with 0.1 s between them, from `start`, all said by `voice`; the last one ends the sentence. */
function said(text: string, start: number, voice: number | null = 0): VoicedWord[] {
  return text.split(' ').map((t, i) => ({ text: t, start: start + i * 0.5, end: start + i * 0.5 + 0.4, voice }));
}

/** One sentence of ten words every `every` seconds, from 0 to `seconds`, voices taking turns. */
function talk(seconds: number, every = 6): Sentence[] {
  const words: VoicedWord[] = [];
  for (let t = 0, i = 0; t < seconds; t += every, i++) words.push(...said('jedan dva tri četiri pet šest sedam osam devet kraj.', t, i % 2));
  return sentencesOf(words);
}

const candidate = (over: Partial<Candidate>): Candidate => ({ first: 0, last: 0, start: 0, end: 30, title: 't', reason: '', score: 8, window: 0, ...over });

describe('sentences', () => {
  it('end at punctuation, a change of voice, a long pause and 45 words', () => {
    const words = [
      ...said('Dobro veče svima.', 0),
      ...said('Danas pričamo o', 2),
      ...said('fudbalu', 3.5, 1), // another voice
      ...said('i košarci', 6), // after a pause of 2 s
      ...said(Array.from({ length: 50 }, (_, i) => `r${i}`).join(' '), 8, 1),
    ];
    const s = sentencesOf(words);
    expect(s.map((x) => x.text)).toEqual(['Dobro veče svima.', 'Danas pričamo o', 'fudbalu', 'i košarci', expect.stringMatching(/^r0 .* r44$/), expect.stringMatching(/^r45 .* r49$/)]);
    expect(s.map((x) => x.n)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s[2]).toMatchObject({ voice: 1, start: 3.5, end: 3.9 });
  });

  it('take the voice of most of their words', () => {
    const words = [...said('a b', 0, 2), { text: 'c.', start: 1, end: 1.2, voice: 2 }];
    expect(sentencesOf(words)[0]!.voice).toBe(2);
    expect(sentencesOf(said('nema glasa.', 0, null))[0]!.voice).toBeNull();
  });

  it('get voices from the turns', () => {
    const turns = [
      { start: 0, end: 5, voice: 0 },
      { start: 5, end: 9, voice: 3 },
    ];
    const v = voicedWords([{ text: 'a', start: 1, end: 2 }, { text: 'b', start: 6, end: 7 }, { text: 'c', start: 20, end: 21 }], turns);
    expect(v.map((w) => w.voice)).toEqual([0, 3, null]);
    expect(voicedWords([{ text: 'a', start: 1, end: 2 }], null)[0]!.voice).toBeNull();
  });
});

describe('windows', () => {
  it('cover the episode in 8 minutes with a minute of overlap', () => {
    const sentences = talk(30 * 60);
    const windows = windowsOf(sentences);
    expect(windows.map((w) => w.from)).toEqual([0, 7, 14, 21, 28].map((m) => m * 60));
    for (const w of windows) {
      expect(w.sentences[0]!.start).toBeGreaterThanOrEqual(w.from);
      expect(w.sentences.at(-1)!.start).toBeLessThan(w.from + WINDOW_SECONDS);
    }
    // Every sentence is read at least once.
    const read = new Set(windows.flatMap((w) => w.sentences.map((s) => s.n)));
    expect(read.size).toBe(sentences.length);
  });

  it('leave out a last window that would only repeat the overlap', () => {
    // The first window reads what starts before 8:00; the second, from 7:00, would hold nothing new.
    expect(windowsOf(talk(WINDOW_SECONDS - 5)).map((w) => w.from)).toEqual([0]);
    // A sentence starting after 8:00 is new.
    expect(windowsOf(talk(WINDOW_SECONDS + 5)).map((w) => w.from)).toEqual([0, WINDOW_SECONDS - OVERLAP_SECONDS]);
  });

  it('skip stretches with too little speech for a clip', () => {
    expect(windowsOf(talk(10))).toEqual([]);
    expect(windowsOf([])).toEqual([]);
  });

  it('show each sentence with its number, start and voice letter', () => {
    const sentences = sentencesOf([...said('Prva rečenica.', 65), ...said('Druga.', 70, null)]);
    expect(windowText({ from: 0, sentences })).toBe('[0] 1:05 (A) Prva rečenica.\n[1] 1:10 (?) Druga.');
  });
});

describe('answers', () => {
  const sentences = talk(16 * 60);
  const window = windowsOf(sentences)[1]!;
  const inside = window.sentences;

  it('keep picks inside the window, in order', () => {
    const a = inside[2]!;
    const b = inside[6]!;
    const answer = JSON.stringify({
      clips: [
        { first: a.n, last: b.n, title: ' „Naslov” ', reason: 'Good.', score: 9 },
        { first: 0, last: 3, title: 'Outside', reason: '', score: 9 },
        { first: b.n, last: a.n, title: 'Backwards', reason: '', score: 9 },
        { first: a.n, last: a.n, title: '   ', reason: '', score: 9 },
        { first: 'x', title: 'Broken' },
      ],
    });
    expect(picksOf(answer, window, 1)).toEqual([{ first: a.n, last: b.n, start: a.start, end: b.end, title: 'Naslov', reason: 'Good.', score: 9, window: 1 }]);
  });

  it('have none when the answer was cut off', () => {
    expect(picksOf('{"clips":[{"first":1,', window, 0)).toEqual([]);
    expect(picksOf('{}', window, 0)).toEqual([]);
  });

  it('get Latin titles', () => {
    expect(cleanTitle('Љубав и Њиве')).toBe('Ljubav i Njive');
    expect(cleanTitle('x'.repeat(100))).toHaveLength(80);
  });

  it('are held to a schema of at most three clips', () => {
    expect(WINDOW_SCHEMA.properties.clips.maxItems).toBe(3);
    expect(rankSchema(5).properties.order).toMatchObject({ minItems: 5, maxItems: 5 });
  });
});

describe('fitting', () => {
  // Sentences of 4.9 s starting every 6 s.
  const sentences = talk(10 * 60);

  it('keeps a pick that fits', () => {
    const p = candidate({ first: 2, last: 6, start: sentences[2]!.start, end: sentences[6]!.end });
    expect(fitPick(p, sentences)).toEqual(p);
  });

  it('keeps the opening of a long pick, on a sentence end', () => {
    const p = candidate({ first: 10, last: 40, start: sentences[10]!.start, end: sentences[40]!.end });
    const fitted = fitPick(p, sentences)!;
    expect(fitted.first).toBe(10);
    expect(fitted.start).toBe(sentences[10]!.start);
    expect(fitted.end).toBe(sentences[fitted.last]!.end);
    expect(fitted.end - fitted.start).toBeLessThanOrEqual(90);
    expect(sentences[fitted.last + 1]!.end - fitted.start).toBeGreaterThan(90);
  });

  it('drops a short pick', () => {
    expect(fitPick(candidate({ first: 3, last: 4, start: sentences[3]!.start, end: sentences[4]!.end }), sentences)).toBeNull();
  });

  it('drops a pick whose first sentence alone is too long', () => {
    const long: Sentence[] = [{ n: 0, start: 0, end: 100, voice: 0, text: 'a' }];
    expect(fitPick(candidate({ first: 0, last: 0, start: 0, end: 100 }), long)).toBeNull();
  });
});

describe('overlaps', () => {
  it('keep the higher score, then the earlier window, in episode order', () => {
    const picks = [
      candidate({ start: 100, end: 160, score: 7, title: 'a', window: 0 }),
      candidate({ start: 150, end: 200, score: 9, title: 'b', window: 1 }),
      candidate({ start: 10, end: 40, score: 8, title: 'c', window: 0 }),
      candidate({ start: 20, end: 50, score: 8, title: 'd', window: 1 }),
      candidate({ start: 200, end: 230, score: 6, title: 'e', window: 1 }), // touches b, doesn't overlap
    ];
    expect(dropOverlaps(picks).map((p) => p.title)).toEqual(['c', 'b', 'e']);
  });
});

describe('ranking', () => {
  const picks = [candidate({ start: 0, score: 7 }), candidate({ start: 100, score: 9 }), candidate({ start: 200, score: 9 }), candidate({ start: 300, score: 5 })];

  it('follows the answer, each pick once', () => {
    expect(rankedOrder('{"order":[3,0,3,1,2]}', picks)).toEqual([3, 0, 1, 2]);
  });

  it('puts what the answer leaves out after it, by score', () => {
    expect(rankedOrder('{"order":[3,7,-1,1.5]}', picks)).toEqual([3, 1, 2, 0]);
  });

  it('goes by score without an answer', () => {
    expect(rankedOrder(null, picks)).toEqual([1, 2, 0, 3]);
    expect(rankedOrder('not json', picks)).toEqual([1, 2, 0, 3]);
  });

  it('keeps ten per hour of episode, at least one', () => {
    expect(limitFor(3600)).toBe(10);
    expect(limitFor(62 * 60)).toBe(10);
    expect(limitFor(30 * 60)).toBe(5);
    expect(limitFor(2.5 * 3600)).toBe(25);
    expect(limitFor(60)).toBe(1);
  });

  it('numbers every pick, the best first', () => {
    const titled = picks.map((p, i) => ({ ...p, end: p.start + 30, title: `p${i}` }));
    expect(suggestionsOf(titled, [2, 0, 1, 3])).toEqual([
      { start: 200, end: 230, title: 'p2', rank: 1 },
      { start: 0, end: 30, title: 'p0', rank: 2 },
      { start: 100, end: 130, title: 'p1', rank: 3 },
      { start: 300, end: 330, title: 'p3', rank: 4 },
    ]);
  });
});

describe('the list', () => {
  const s = (start: number, end: number, rank: number) => ({ start, end, title: `s${rank}`, rank });
  const all = [s(100, 160, 1), s(0, 40, 2), s(300, 330, 3), s(500, 560, 4)];

  it('counts a moment found again at other edges as the same', () => {
    expect(sameMoment({ start: 100, end: 160 }, { start: 110, end: 170 })).toBe(true);
    expect(sameMoment({ start: 100, end: 160 }, { start: 150, end: 200 })).toBe(false);
    expect(sameMoment({ start: 100, end: 160 }, { start: 160, end: 200 })).toBe(false);
    // A short clip made from inside a long suggestion is that moment.
    expect(sameMoment({ start: 100, end: 190 }, { start: 120, end: 140 })).toBe(true);
  });

  it('leaves out what was dismissed or made, and brings up the next', () => {
    const hidden = [{ start: 105, end: 165 }, { start: 300, end: 320 }];
    expect(shownSuggestions(all, hidden, 2).map((x) => x.title)).toEqual(['s2', 's4']);
    expect(shownSuggestions(all, [], 3).map((x) => x.title)).toEqual(['s1', 's2', 's3']);
  });

  it('names who talks in a suggestion, most first', () => {
    const turns = [
      { start: 0, end: 50, voice: 0 },
      { start: 50, end: 51.5, voice: 2 },
      { start: 51.5, end: 70, voice: 1 },
    ];
    // Voice 2 talks 1.5 s of 30: under 2 s and under a tenth.
    expect(voicesIn({ start: 40, end: 70 }, turns)).toEqual([1, 0]);
    // In a 10 s stretch, a second is a tenth.
    expect(voicesIn({ start: 45, end: 55 }, turns)).toEqual([0, 1, 2]);
    expect(voicesIn({ start: 80, end: 90 }, turns)).toEqual([]);
  });
});

describe('cache key', () => {
  const words = said('Dobro veče svima.', 0);

  it('changes with a word, a voice, a time or the model', () => {
    const key = keySource(words, 'm');
    expect(keySource(said('Dobro veče svima.', 0), 'm')).toBe(key);
    expect(keySource(said('Dobro jutro svima.', 0), 'm')).not.toBe(key);
    expect(keySource(said('Dobro veče svima.', 0, 1), 'm')).not.toBe(key);
    expect(keySource(said('Dobro veče svima.', 0.1), 'm')).not.toBe(key);
    expect(keySource(words, 'n')).not.toBe(key);
  });
});
