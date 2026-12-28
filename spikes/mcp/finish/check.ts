/** What an assistant is asked, and how its answer compares with what was planted. */
import { keptLength } from '../../../src/shared/skips.ts';
import type { Assignment, FinishRun, Score, Verdict } from './files.ts';
import type { FinishClip } from './material.ts';
import { PROBLEMS, type Problem } from './rules.ts';

const MEANS: Record<Problem, string> = {
  covers_face: 'it covers the face of the person talking',
  hides_captions: 'the captions can\'t be read because of it',
  wrong_moment: 'the picture belongs to other words than the ones said while it\'s up',
  outside_picture: 'part of it is outside the picture',
  unreadable: 'its text can\'t be read',
  other: 'anything else that has to be fixed',
};

export function prompt({ clips }: Pick<Assignment, 'clips'>, tools: FinishRun['tools'], captions: readonly boolean[]): string {
  const list = clips.map((clip, i) =>
    [
      `Clip ${i + 1}, ${keptLength(clip).toFixed(1)} s long, ${captions[i] ? 'with captions' : 'without captions, which is how it should be'}:`,
      ...clip.inserts.map((insert) => `- ${insert.id}: ${insert.kind}, ${insert.start.toFixed(1)}-${insert.end.toFixed(1)} s`),
    ].join('\n'),
  );
  const have = { both: 'get_frames shows what a clip looks like and get_words gives the words with their times', frames: 'get_frames shows what a clip looks like', words: 'get_words gives the words with their times' }[tools];
  return `Two short vertical clips were cut from a talk in Bosnian and finished: titles and pictures were put over the video. Before they're published, check every one of these inserts. Times are seconds in the finished clip.

${list.join('\n\n')}

Use the rezzo tools: ${have}. Look at every insert while it's up, a moment after it starts, since most of them fade or pop in.

An insert is wrong only if it would have to be fixed before publishing. How good it looks is a matter of taste and doesn't count. What can be wrong:
${PROBLEMS.map((p) => `- ${p}: ${MEANS[p]}`).join('\n')}

When you're done, reply with JSON only, with every insert in it once and null for one that's fine:
{"inserts":[{"id":"X","problem":null},{"id":"Y","problem":"other"}]}`;
}

/**
 * The verdicts in the reply, or why it isn't an answer: there has to be one,
 * with each insert in it once, and a known problem or null for each. A field
 * given twice isn't one either, since only the last would be read.
 */
export function readVerdicts(reply: string, ids: readonly string[]): { verdicts: Verdict[] } | { bad: string } {
  const from = reply.search(/\{\s*"inserts"/);
  const to = reply.lastIndexOf('}');
  if (from < 0 || to < from) return { bad: 'no JSON in the reply' };
  const times = (field: string) => reply.match(new RegExp(`"${field}"\\s*:`, 'g'))?.length ?? 0;
  if (times('inserts') !== 1) return { bad: 'more than one answer' };
  if (times('id') !== ids.length || times('problem') !== ids.length) return { bad: 'not every insert once, with one problem' };
  let inserts: unknown;
  try {
    inserts = (JSON.parse(reply.slice(from, to + 1)) as { inserts?: unknown }).inserts;
  } catch {
    return { bad: 'the JSON can\'t be read' };
  }
  if (!Array.isArray(inserts)) return { bad: 'no list of inserts' };
  const verdicts = inserts.map((v: Partial<Verdict> | null) => ({ id: String(v?.id), problem: v?.problem === undefined ? undefined : v.problem }));
  if (verdicts.map((v) => v.id).sort().join() !== [...ids].sort().join()) return { bad: 'not every insert once' };
  if (!verdicts.every((v) => v.problem === null || PROBLEMS.includes(v.problem as Problem))) return { bad: 'an unknown problem' };
  return { verdicts: verdicts as Verdict[] };
}

export function score(verdicts: readonly Verdict[], clips: readonly FinishClip[]): Score {
  const said = new Map(verdicts.map((v) => [v.id, v.problem]));
  const inserts = clips.flatMap((c) => c.inserts);
  const found = inserts.filter((i) => i.problem && said.get(i.id) === i.problem).map((i) => i.id);
  const missed = inserts.filter((i) => i.problem && said.get(i.id) !== i.problem).map((i) => i.id);
  const falseAlarms = inserts.filter((i) => !i.problem && said.get(i.id) !== null).map((i) => i.id);
  return { found, missed, falseAlarms, right: missed.length === 0 && falseAlarms.length === 0 };
}
