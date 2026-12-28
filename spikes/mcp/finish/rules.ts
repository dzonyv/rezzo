/**
 * The finishing check's rules, written down before its real set was shown to
 * any assistant. Changing them after that makes the result worthless. What
 * they're for, and what follows from a pass, is in the README.
 */
import type { Client } from '../clients.ts';

/** The exact models and effort, the same as in the trial. */
export const MODELS: Record<Client, { model: string; effort: string }> = {
  claude: { model: 'claude-opus-5-6', effort: 'medium' },
  codex: { model: 'gpt-6.3-astra', effort: 'medium' },
};

/** "practice" is for building the tools and setting the budget. Only "real" counts, and each run of it is made once. */
export const SETS = ['practice', 'real'] as const;
export type SetName = (typeof SETS)[number];

export const RUNS = 3;
/** Each assistant has to get everything right in at least this many of its runs. */
export const RUNS_RIGHT = 2;

/** Over any of these the run failed. Tokens are everything sent and received in every request, the cached part included. */
export const BUDGET = { total: 100_000, output: 5_000, minutes: 5 };

/** The most frames on one sheet. */
export const MAX_FRAMES = 9;
/** The most calls of either tool in a run. */
export const MAX_CALLS = 15;

/** A word counts as cut when less than this share of it plays. */
export const WORD_SHARE = 0.5;

/** The preview and the export may be this many frames apart at the same moment. */
export const PARITY_FRAMES = 1;
/**
 * And look this different, as a mean over the picture in levels of 0 to 255.
 * Compression alone gives under 2 here; one other word in the captions gave
 * about 3, though the frames were still the same ones.
 */
export const PARITY_DIFFERENCE = 2.5;

/** What can be wrong with an insert. The planted mistakes are the first three. */
export const PROBLEMS = ['covers_face', 'hides_captions', 'wrong_moment', 'outside_picture', 'unreadable', 'other'] as const;
export type Problem = (typeof PROBLEMS)[number];
