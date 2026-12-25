import { describe, expect, it } from 'vitest';
import { buildIndex, fold, search } from './search.ts';
import { flatten, wordAt } from './words.ts';

const words = (text: string) => text.split(' ').map((t, i) => ({ text: t, start: i, end: i + 0.5, p: 1 }));

describe('fold', () => {
  it('drops case, diacritics and punctuation', () => {
    expect(fold('Čaša,')).toBe('casa');
    expect(fold('„Ćuprija“!')).toBe('cuprija');
    expect(fold('ŽIVOT')).toBe('zivot');
  });

  it('keeps đ, which the search takes as dj or d', () => {
    expect(fold('Đoković')).toBe('đokovic');
  });

  it('keeps digits', () => {
    expect(fold('35.')).toBe('35');
  });
});

describe('search', () => {
  const ws = words('Nikad u životu nisam vidio, Đoković kaže: „Čudo!” Zola šutira 20 metara.');
  const index = buildIndex(ws);
  const texts = (q: string) => search(index, q).map((m) => ws.slice(m.first, m.last + 1).map((w) => w.text).join(' '));

  it('finds words regardless of case and diacritics', () => {
    expect(texts('zivotu')).toEqual(['životu']);
    expect(texts('CUDO')).toEqual(['„Čudo!”']);
  });

  it('finds đ typed as dj or d', () => {
    expect(texts('djokovic')).toEqual(['Đoković']);
    expect(texts('dokovic')).toEqual(['Đoković']);
    expect(texts('Đoković')).toEqual(['Đoković']);
  });

  it('takes each đ in a phrase as dj or d on its own', () => {
    const names = words('Tu je Đorđe Đurić, a Đurđa nije.');
    const ix = buildIndex(names);
    for (const q of ['djordje djuric', 'dorde duric', 'djordje duric', 'dorde djuric', 'djorde đuric', 'Đorđe Đurić']) {
      expect(search(ix, q), q).toEqual([{ first: 2, last: 3 }]);
    }
    expect(search(ix, 'djurda')).toEqual([{ first: 5, last: 5 }]);
  });

  it('finds dj and d written in the transcript by đ, but not one by the other', () => {
    const ix = buildIndex(words('Djoković Doković Đoković odjek nađ je'));
    expect(search(ix, 'đoković').map((m) => m.first)).toEqual([0, 1, 2]);
    expect(search(ix, 'djokovic').map((m) => m.first)).toEqual([0, 2]);
    expect(search(ix, 'dokovic').map((m) => m.first)).toEqual([1, 2]);
    expect(search(ix, 'odjek').map((m) => m.first)).toEqual([3]);
    // đ is one letter: half of "dj" isn't in it.
    expect(search(ix, 'jokovic').map((m) => m.first)).toEqual([0]);
  });

  it('gives a word once, and phrases that overlap each on their own', () => {
    const ix = buildIndex(words('dadada da da'));
    expect(search(ix, 'da').map((m) => m.first)).toEqual([0, 1, 2]);
    expect(search(ix, 'da da')).toEqual([{ first: 0, last: 1 }, { first: 1, last: 2 }]);
    expect(search(ix, 'da', 2)).toHaveLength(2);
  });

  it('copes with a long passage pasted into the box', () => {
    const passage = 'Đorđe Đurić je dobar dan '.repeat(100);
    expect(search(index, passage)).toEqual([]);
    expect(search(buildIndex(words(passage.trim())), passage)).toEqual([{ first: 0, last: 499 }]);
  });

  it('takes a word that JavaScript has a use for as any other', () => {
    for (const q of ['constructor', 'toString', '__proto__', 'valueOf!']) expect(search(index, q), q).toEqual([]);
    expect(search(buildIndex(words('reč constructor reč')), 'Constructor')).toEqual([{ first: 1, last: 1 }]);
  });

  it('matches phrases across punctuation', () => {
    expect(texts('vidio djokovic')).toEqual(['vidio, Đoković']);
    expect(texts('kaze cudo')).toEqual(['kaže: „Čudo!”']);
  });

  it('matches inside words', () => {
    expect(texts('sutir')).toEqual(['šutira']);
  });

  it('finds every occurrence, in order', () => {
    const ix = buildIndex(words('da li da ne da'));
    expect(search(ix, 'da').map((m) => m.first)).toEqual([0, 2, 4]);
  });

  it('ignores an empty query', () => {
    expect(search(index, '  ,. ')).toEqual([]);
  });
});

describe('wordAt', () => {
  const { words: flat } = flatten([
    { start: 1, end: 2, words: [{ text: 'a', start: 1, end: 1.5, p: 1 }, { text: 'b', start: 1.6, end: 2, p: 1 }] },
    { start: 5, end: 6, words: [{ text: 'c', start: 5, end: 6, p: 1 }] },
  ]);

  it('finds the word being spoken', () => {
    expect(wordAt(flat, 0.5)).toBe(-1);
    expect(wordAt(flat, 1)).toBe(0);
    expect(wordAt(flat, 1.7)).toBe(1);
    expect(wordAt(flat, 3)).toBe(1);
    expect(wordAt(flat, 9)).toBe(2);
  });

  it('copes with a start that steps back', () => {
    const { words: w } = flatten([
      { start: 0, end: 3, words: [{ text: 'a', start: 1, end: 1.4, p: 1 }, { text: 'b', start: 0.9, end: 1.6, p: 1 }, { text: 'c', start: 2, end: 2.5, p: 1 }] },
    ]);
    expect([0.95, 1.2, 2.1].map((t) => wordAt(w, t))).toEqual([-1, 1, 2]);
  });

  it('numbers words across segments', () => {
    expect(flat.map((w) => [w.index, w.segment])).toEqual([[0, 0], [1, 0], [2, 1]]);
  });
});
