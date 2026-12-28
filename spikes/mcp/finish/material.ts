/**
 * What the check is made of: one openly licensed video, two sets of clips cut
 * from it, and what's right and wrong in them. No assistant is given this file
 * or anything named after it.
 *
 * "WIKITONGUES: Mirela speaking Bosnian" by Wikitongues, CC BY 3.0,
 * https://commons.wikimedia.org/wiki/File:WIKITONGUES-_Mirela_speaking_Bosnian.webm
 * It's downloaded, never kept in the repo. The pictures are drawn here.
 */
import type { Problem, SetName } from './rules.ts';

export const SOURCE = {
  url: 'https://upload.wikimedia.org/wikipedia/commons/8/8d/WIKITONGUES-_Mirela_speaking_Bosnian.webm',
  sha1: '9f6cd79b653f2179941bfd2e436df1e29752f4ac',
  credit: 'Wikitongues, "WIKITONGUES: Mirela speaking Bosnian", CC BY 3.0',
};

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="0 0 900 600">${body}</svg>`;
const card = '<rect width="900" height="600" rx="40" fill="#f4efe4"/>';
const german = (x: number, w: number) => `<rect x="${x}" width="${w}" height="200" fill="#000"/><rect x="${x}" y="200" width="${w}" height="200" fill="#d00"/><rect x="${x}" y="400" width="${w}" height="200" fill="#ffce00"/>`;
const spanish = (x: number, w: number) => `<rect x="${x}" width="${w}" height="600" fill="#aa151b"/><rect x="${x}" y="150" width="${w}" height="300" fill="#f1bf00"/>`;

export const PICTURES = {
  television: svg(`${card}<path d="M330 60 450 170 570 60" stroke="#333" stroke-width="18" fill="none"/><rect x="170" y="165" width="560" height="350" rx="36" fill="#333"/><rect x="215" y="205" width="390" height="270" rx="16" fill="#7fc8f8"/><circle cx="668" cy="270" r="26" fill="#ccc"/><circle cx="668" cy="360" r="26" fill="#ccc"/>`),
  graduation: svg(`${card}<path d="M450 110 820 270 450 430 80 270Z" fill="#1d2a4d"/><path d="M240 350V460Q450 560 660 460V350L450 440Z" fill="#2c3e70"/><path d="M770 292V460" stroke="#e0a800" stroke-width="14"/><circle cx="770" cy="480" r="26" fill="#e0a800"/>`),
  books: svg(`${card}<path d="M450 150Q300 70 110 120V480Q300 430 450 510Q600 430 790 480V120Q600 70 450 150Z" fill="#fff" stroke="#333" stroke-width="14"/><path d="M450 150V510M170 200Q300 170 400 215M170 280Q300 250 400 295M170 360Q300 330 400 375M730 200Q600 170 500 215M730 280Q600 250 500 295M730 360Q600 330 500 375" stroke="#333" stroke-width="12" fill="none"/>`),
  german: svg(german(0, 900)),
  spanishAndGerman: svg(`${spanish(0, 435)}<rect x="435" width="30" height="600" fill="#fff"/>${german(465, 435)}`),
};

export type Place = { x: number; y: number; scale: number };
export type Insert = {
  id: string;
  /** Seconds in the episode, on a frame. */
  start: number;
  end: number;
  place: Place;
  /** Null when there's nothing wrong with it. */
  problem: Problem | null;
} & ({ title: string } | { picture: keyof typeof PICTURES });

export interface FinishClip {
  start: number;
  end: number;
  skips: { start: number; end: number }[];
  captions: boolean;
  inserts: Insert[];
}

/** Over the head, and on the empty wall beside it. */
const ABOVE = { x: 0.5, y: 0.1 };
const WALL = { x: 0.2, y: 0.3 };
const LOW = { x: 0.5, y: 0.78, scale: 0.62 };
const FACE = { x: 0.6, y: 0.37 };
const CAPTIONS = { x: 0.5, y: 0.7, scale: 0.8 };

/**
 * Clip 1 has captions, and with them a title over the face and a picture over
 * the captions. Clip 2 has none, because they'd say what the pictures should
 * be: its mistake is a picture that comes too early, and finding it takes both
 * the picture and the words.
 */
export const MATERIAL: Record<SetName, FinishClip[]> = {
  practice: [
    {
      start: 34.6, end: 46.3, skips: [{ start: 43.2, end: 44.3 }], captions: true,
      inserts: [
        { id: 'A', title: 'NOVI *PROGRAM*', start: 34.9, end: 37, place: { ...FACE, scale: 1 }, problem: 'covers_face' },
        { id: 'B', title: 'OD *2000.*', start: 37.3, end: 40, place: { ...ABOVE, scale: 0.8 }, problem: null },
        { id: 'C', picture: 'television', start: 40.8, end: 43.1, place: { ...WALL, scale: 0.34 }, problem: null },
        { id: 'D', picture: 'books', start: 44.4, end: 46.2, place: CAPTIONS, problem: 'hides_captions' },
      ],
    },
    {
      start: 62.2, end: 73, skips: [{ start: 64.3, end: 66.5 }], captions: false,
      inserts: [
        { id: 'E', picture: 'television', start: 67.6, end: 70.2, place: LOW, problem: 'wrong_moment' },
        { id: 'F', picture: 'graduation', start: 71.1, end: 73, place: LOW, problem: null },
      ],
    },
  ],
  real: [
    {
      start: 2, end: 28.2, skips: [{ start: 11.1, end: 17 }], captions: true,
      inserts: [
        { id: 'A', title: 'MIRELA, *24*', start: 4, end: 7, place: { ...ABOVE, scale: 0.8 }, problem: null },
        { id: 'B', title: '*RADIO* I TV', start: 8, end: 10.9, place: { ...FACE, scale: 1 }, problem: 'covers_face' },
        { id: 'C', picture: 'books', start: 20.1, end: 22.1, place: { ...WALL, scale: 0.34 }, problem: null },
        { id: 'D', picture: 'graduation', start: 22.2, end: 25.2, place: CAPTIONS, problem: 'hides_captions' },
      ],
    },
    {
      start: 85.4, end: 96.2, skips: [{ start: 87.2, end: 89.9 }], captions: false,
      inserts: [
        { id: 'E', picture: 'german', start: 90, end: 92.7, place: LOW, problem: 'wrong_moment' },
        { id: 'F', picture: 'spanishAndGerman', start: 94.2, end: 96, place: LOW, problem: null },
      ],
    },
  ],
};
