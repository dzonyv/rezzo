/**
 * The trial's rules, written down before any real episode was used. Changing
 * them after a real run has been seen makes the trial worthless: throw the runs
 * away and start again instead. Why they are what they are is in the README.
 */
export const METHODS = ['local', 'claude', 'codex'] as const;
export type Method = (typeof METHODS)[number];
export type Assistant = Exclude<Method, 'local'>;

/** The exact models and effort; a newer one coming out half way through mustn't slip in. */
export const MODELS: Record<Assistant, { model: string; effort: string }> = {
  claude: { model: 'claude-opus-5-6', effort: 'medium' },
  codex: { model: 'gpt-6.3-astra', effort: 'medium' },
};

export const EPISODES = ['a', 'b', 'c'] as const;
export const REPEATS = 2;
export const CLIPS = 5;

/** Who goes first in each episode's two rounds, so nobody always runs on a warm or a cold machine. */
export const ORDER: Record<(typeof EPISODES)[number], readonly [readonly Method[], readonly Method[]]> = {
  a: [['local', 'claude', 'codex'], ['codex', 'claude', 'local']],
  b: [['claude', 'codex', 'local'], ['local', 'codex', 'claude']],
  c: [['codex', 'local', 'claude'], ['claude', 'local', 'codex']],
};

/** "best" decides. "subject" is only counted: Rezzo has nothing of its own to compare it with. */
export const TASKS = ['best', 'subject'] as const;
export type Task = (typeof TASKS)[number];

export interface Budget {
  /** Everything sent and received in every request, the cached part included. Over it, the run failed. */
  total: number;
  output: number;
  minutes: number;
}
export const BUDGETS: Record<Task, Budget> = {
  best: { total: 250_000, output: 8_000, minutes: 10 },
  subject: { total: 250_000, output: 8_000, minutes: 10 },
};

/** The most text get_transcript returns at once. */
export const PAGE_CHARS = 12_000;
/** The first try and one repair, both within the same budget and clock. */
export const CLIP_TRIES = 2;

/** Seconds of work before a run starts: pressing a button, or opening the assistant and writing the request. */
export const START_SECONDS: Record<Method, number> = { local: 5, claude: 30, codex: 30 };

/**
 * An assistant passes if one of these holds in both rounds, over the three
 * episodes together, and wins at least two episodes the same way each time:
 * more clips in no more time, or this much less time with no fewer clips.
 */
export const FASTER_SHARE = 2 / 3;
export const MORE_CLIPS = 3;
export const EPISODES_AHEAD = 2;
