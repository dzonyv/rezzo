import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prompt, readVerdicts, score } from './check.ts';
import type { Assignment } from './files.ts';
import { frameAt } from './frames.ts';
import { sameFrames } from './freeze.ts';
import { MATERIAL } from './material.ts';
import { MAX_FRAMES, SETS } from './rules.ts';
import { clipWords, wordLines } from './words.ts';

const clip = { start: 10, end: 20, skips: [{ start: 12, end: 15 }] };
const word = (start: number, end: number) => ({ text: `${start}`, start, end });
const near = (got: { start: number; end: number } | null, start: number, end: number) => {
  assert.ok(got);
  assert.ok(Math.abs(got.start - start) < 1e-9 && Math.abs(got.end - end) < 1e-9, `${got.start}-${got.end}`);
};

test('a word has its time in the finished clip, after the cuts', () => {
  const [before, after] = clipWords(clip, [word(11, 11.5), word(16, 16.4)]);
  near(before!.clip, 1, 1.5);
  near(after!.clip, 3, 3.4);
});

test('a cut word has no time in the clip, and isn\'t put at the join', () => {
  assert.equal(clipWords(clip, [word(13, 13.5)])[0]!.clip, null);
});

test('a word that\'s partly cut plays if at least half of it does', () => {
  const [most, little, across] = clipWords(clip, [word(11.6, 12.2), word(11.9, 12.5), word(11, 16)]);
  near(most!.clip, 1.6, 2);
  assert.equal(little!.clip, null);
  assert.equal(across!.clip, null); // 2 of its 5 seconds
});

test('exactly half a word is enough, also when the numbers don\'t come out round', () => {
  near(clipWords({ start: 0, end: 5, skips: [{ start: 1.2, end: 2 }] }, [word(1.1, 1.3)])[0]!.clip, 1.1, 1.2);
});

test('a word Whisper gave no length plays if its start does', () => {
  const [plays, cut, join, first] = clipWords(clip, [word(11, 11), word(13, 13), word(15, 15), word(10, 10)]);
  near(plays!.clip, 1, 1);
  assert.equal(cut!.clip, null);
  near(join!.clip, 2, 2);
  near(first!.clip, 0, 0);
});

test('frames have to match in what they show, not only in which they are', () => {
  const row = { clip: 'Clip 1', expected: 10, found: 10, difference: 0.8 };
  assert.equal(sameFrames([row]), true);
  assert.equal(sameFrames([row, { ...row, found: 12 }]), false);
  assert.equal(sameFrames([row, { ...row, difference: 3.2 }]), false);
  assert.equal(sameFrames([]), false);
});

test('words outside the clip aren\'t listed', () => {
  assert.equal(clipWords(clip, [word(9, 10), word(20, 21)]).length, 0);
  assert.equal(wordLines(clip, [word(11, 11.5), word(13, 13.5)]), '11.00-11.50\t1.00-1.50\t11\n13.00-13.50\tcut\t13');
});

test('a time is the frame on screen then, inside the video', () => {
  const video = { fps: 30, frames: 90 };
  assert.equal(frameAt(video, 0), 0);
  assert.equal(frameAt(video, 1), 30);
  assert.equal(frameAt(video, 0.999), 29);
  assert.equal(frameAt(video, 500), 89);
});

test('an answer needs every insert once and a known problem', () => {
  const ids = ['A', 'B'];
  const good = '{"inserts":[{"id":"A","problem":null},{"id":"B","problem":"covers_face"}]}';
  const verdicts = [{ id: 'A', problem: null }, { id: 'B', problem: 'covers_face' }];
  assert.deepEqual(readVerdicts(good, ids), { verdicts });
  assert.deepEqual(readVerdicts(`Here it is:\n\`\`\`json\n${JSON.stringify(JSON.parse(good), null, 2)}\n\`\`\``, ids), { verdicts });
  for (const bad of ['nothing', '{"inserts":[', good.replace('"B"', '"A"'), good.replace('covers_face', 'ugly'), '{"inserts":[{"id":"A","problem":null}]}', good.replace('"problem":null', '"fine":true'), good.replace('"problem":null', '"problem":"other","problem":null'), `${good}\n${good}`]) {
    assert.ok('bad' in readVerdicts(bad, ids), bad);
  }
});

test('a run is right only with every mistake named and nothing else flagged', () => {
  const clips = MATERIAL.real;
  const truth = clips.flatMap((c) => c.inserts.map(({ id, problem }) => ({ id, problem })));
  assert.equal(score(truth, clips).right, true);
  const fine = truth.map((v) => ({ ...v, problem: null }));
  assert.deepEqual(score(fine, clips), { found: [], missed: truth.filter((v) => v.problem).map((v) => v.id), falseAlarms: [], right: false });
  const flagged = truth.map((v) => ({ ...v, problem: v.problem ?? ('other' as const) }));
  assert.equal(score(flagged, clips).right, false);
  assert.equal(score(flagged, clips).falseAlarms.length, 3);
});

for (const set of SETS) {
  test(`${set}: three mistakes and three that are fine, each up long enough inside what plays`, () => {
    const inserts = MATERIAL[set].flatMap((c) => c.inserts.map((insert) => ({ insert, clip: c })));
    assert.deepEqual(inserts.map(({ insert }) => insert.problem).filter(Boolean).sort(), ['covers_face', 'hides_captions', 'wrong_moment']);
    assert.equal(inserts.length, 6);
    for (const { insert, clip: c } of inserts) {
      assert.ok(insert.end - insert.start >= 1.75, insert.id);
      assert.ok(insert.start >= c.start && insert.end <= c.end, insert.id);
      assert.ok(c.skips.every((s) => insert.end <= s.start || insert.start >= s.end), insert.id);
    }
  });
}

test('the prompt doesn\'t say what\'s wrong or what the pictures show', () => {
  const assignment: Pick<Assignment, 'clips'> = {
    clips: MATERIAL.real.map((c) => ({ ...c, words: [], result: { file: 'secret', fps: 30, frames: 1, width: 1, height: 1 }, inserts: c.inserts.map((i) => ({ id: i.id, kind: 'title' in i ? 'title' as const : 'picture' as const, start: 1, end: 2 })) })),
  };
  const said = prompt(assignment, 'both', [true, false]);
  assert.doesNotMatch(said, /secret|german|spanish|books|graduation|RADIO|MIRELA|three/i);
  assert.doesNotMatch(said, /"id":"[A-F]"/);
  assert.ok(MAX_FRAMES >= 6);
});
