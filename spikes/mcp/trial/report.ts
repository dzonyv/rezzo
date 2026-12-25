/**
 * The trial's totals, and its decision when the task is "best". Nothing it
 * prints says what was in an episode.
 *
 *   node mcp/trial/report.ts <folder made by judge.ts> <saved answers.json>
 */
import path from 'node:path';
import { loadJson, type Key } from './episode.ts';
import { EPISODES, REPEATS } from './rules.ts';
import { decide, keyOf, tally, type Verdict } from './score.ts';

type Answer = Omit<Verdict, 'episode' | 'start' | 'end'>;
const [dir, answersFile] = process.argv.slice(2);
if (!dir || !answersFile) throw new Error('usage: node mcp/trial/report.ts <judge folder> <answers.json>');
const key = await loadJson<Key>(path.join(dir, 'key.json'));
const { id, answers } = await loadJson<{ id: string; answers: Record<string, Answer> }>(answersFile);
if (id !== key.id) throw new Error('These answers are from another page');

const verdicts = new Map<string, Verdict>();
for (const [clip, where] of Object.entries(key.clips)) {
  const answer = answers[clip];
  if (!answer?.verdict) throw new Error('Not every clip was judged');
  verdicts.set(keyOf(where.episode, where), { ...answer, ...where });
}

const rows = key.runs.map((run) => {
  const { seconds, onSubject, different, ...counts } = tally(run, verdicts);
  return {
    ...{ episode: run.episode, method: run.method, round: run.round, ...counts },
    ...(key.task === 'subject' ? { clips: run.picks.length, onSubject, different } : {}),
    ...{ 'waiting s': Math.round(run.ms / 1000), 'in all s': Math.round(seconds), tokens: run.tokens?.total ?? '', client: run.client ?? '', failed: run.failed ?? '' },
  };
});
console.table(rows);

if (key.task === 'best') {
  const all = EPISODES.every((e) => key.episodes.includes(e)) && key.episodes.length === EPISODES.length;
  if (!all) console.log(`No decision: it takes the episodes ${EPISODES.join(', ')} and nothing else.`);
  else for (const { method, rounds, passes } of decide(key.runs, verdicts, EPISODES, REPEATS)) console.log(`${method}: ${passes ? `passes, ${passes}` : 'does not pass'}`, JSON.stringify(rounds));
}
