/** The trial's decision, from the runs and the judge's answers. Rules in rules.ts; judged by judge.ts. */
import { EPISODES_AHEAD, FASTER_SHARE, MORE_CLIPS, START_SECONDS, type Assistant, type Method } from './rules.ts';
import type { ClipPick, Run } from './episode.ts';

/** What the judge said about one stretch, whoever picked it. */
export interface Verdict {
  episode: string;
  start: number;
  end: number;
  verdict: 'as-is' | 'fixed' | 'no';
  /** Makes sense to somebody who hasn't seen the episode. */
  alone: boolean;
  /** For the subject task. */
  onSubject: boolean | null;
  /** Watching, deciding and moving the ends, pauses left out. */
  seconds: number;
  /** Stretches making the same point have the same number. */
  point: number;
}

export interface Tally {
  /** Different points among the clips worth publishing, moved ends included. */
  publishable: number;
  asIs: number;
  alone: number;
  onSubject: number;
  /** Different points among all its clips. Only the subject task asks about all of them. */
  different: number;
  /** Starting it, waiting for it and going through its clips. */
  seconds: number;
}

/** The same stretch only when both ends are exactly the same. */
export const keyOf = (episode: string, p: ClipPick) => `${episode} ${p.start} ${p.end}`;

export function tally(run: Run, verdicts: ReadonlyMap<string, Verdict>): Tally {
  const own = run.failed
    ? []
    : run.picks.map((p) => {
        const v = verdicts.get(keyOf(run.episode, p));
        if (!v) throw new Error(`A clip of ${run.method} ${run.round} in "${run.episode}" wasn't judged`);
        return v;
      });
  const good = own.filter((v) => v.verdict !== 'no');
  return {
    publishable: new Set(good.map((v) => v.point)).size,
    asIs: own.filter((v) => v.verdict === 'as-is').length,
    alone: own.filter((v) => v.alone).length,
    onSubject: own.filter((v) => v.onSubject).length,
    different: new Set(own.map((v) => v.point)).size,
    seconds: START_SECONDS[run.method] + run.ms / 1000 + own.reduce((sum, v) => sum + v.seconds, 0),
  };
}

export interface Round {
  faster: boolean;
  better: boolean;
}

/** One round of an assistant against the same round of the local model, episode by episode in the same order. */
export function compare(assistant: readonly Tally[], local: readonly Tally[]): Round {
  const sum = (all: readonly Tally[], key: 'seconds' | 'publishable') => all.reduce((s, t) => s + t[key], 0);
  const time = sum(assistant, 'seconds');
  const localTime = sum(local, 'seconds');
  const clips = sum(assistant, 'publishable');
  const localClips = sum(local, 'publishable');
  const ahead = (better: (a: Tally, l: Tally) => boolean) => assistant.filter((a, i) => better(a, local[i]!)).length >= EPISODES_AHEAD;
  return {
    faster: time <= localTime * FASTER_SHARE && clips >= localClips && ahead((a, l) => a.seconds <= l.seconds * FASTER_SHARE && a.publishable >= l.publishable),
    better: clips >= localClips + MORE_CLIPS && time <= localTime && ahead((a, l) => a.publishable > l.publishable && a.seconds <= l.seconds),
  };
}

/** Passes when the same condition holds in every round, with no failed run among them, the local model's included. */
export function passes(rounds: readonly Round[], runs: readonly Run[]): 'faster' | 'better' | null {
  if (!rounds.length || runs.some((r) => r.failed)) return null;
  if (rounds.every((r) => r.better)) return 'better';
  if (rounds.every((r) => r.faster)) return 'faster';
  return null;
}

export function decide(runs: readonly Run[], verdicts: ReadonlyMap<string, Verdict>, episodes: readonly string[], repeats: number) {
  const find = (method: Method, episode: string, round: number) => {
    const run = runs.find((r) => r.task === 'best' && r.method === method && r.episode === episode && r.round === round);
    if (!run) throw new Error(`${method} ${round} hasn't run on "${episode}"`);
    return run;
  };
  const rounds = Array.from({ length: repeats }, (_, i) => i + 1);
  return (['claude', 'codex'] satisfies Assistant[]).map((method) => {
    const own = rounds.map((round) => episodes.map((e) => find(method, e, round)));
    const base = rounds.map((round) => episodes.map((e) => find('local', e, round)));
    const compared = own.map((set, i) => compare(set.map((r) => tally(r, verdicts)), base[i]!.map((r) => tally(r, verdicts))));
    return { method, rounds: compared, passes: passes(compared, [...own, ...base].flat()) };
  });
}
