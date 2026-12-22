import assert from 'node:assert/strict';
import { test } from 'node:test';
import { problems, score, type Answer } from './answers.ts';
import type { Size } from './picture.ts';

const answer = (picture: string, number: string, size: Size): [string, Answer] => [
  picture,
  { picture, number, shapes: ['red circle', 'blue square', 'green cross'], time: '', client: '', size, withheld: false },
];
const issued = new Map([answer('aaaaaa', '12345', 'small'), answer('bbbbbb', '54321', 'large')]);
const line = (picture: string, number: string) =>
  JSON.stringify({ picture, seen: true, number, shapes: ['red circle', 'blue square', 'green cross'] });
const check = (...lines: string[]) => {
  const rows = score(lines.join('\n'), issued);
  return { verdicts: rows.map((row) => row.verdict), problems: problems(rows, issued, ['small', 'large']) };
};

test('one answer per picture is a complete run', () => {
  assert.deepEqual(check(line('aaaaaa', '12345'), line('bbbbbb', '54321')), { verdicts: ['right', 'right'], problems: [] });
});

test('a misread number is wrong, but the run is complete', () => {
  assert.deepEqual(check(line('aaaaaa', '12345'), line('bbbbbb', '54320')), { verdicts: ['right', 'wrong'], problems: [] });
});

test('the same answer twice does not stand in for the other picture', () => {
  assert.deepEqual(check(line('aaaaaa', '12345'), line('aaaaaa', '12345')), {
    verdicts: ['right', 'repeated'],
    problems: ['no answer for bbbbbb', 'more than one answer for aaaaaa'],
  });
});

test('an answer for a picture from elsewhere does not count', () => {
  assert.deepEqual(check(line('aaaaaa', '12345'), line('cccccc', '54321')), {
    verdicts: ['right', 'unknown id'],
    problems: ['no answer for bbbbbb', "answers for pictures this run didn't get: cccccc"],
  });
});

test('too few calls make the run incomplete', () => {
  const one = new Map([answer('aaaaaa', '12345', 'small')]);
  assert.deepEqual(problems(score(line('aaaaaa', '12345'), one), one, ['small', 'large']), ['asked for small, large, the tool sent small']);
});

test('pictures of another size, or in another order, make the run incomplete', () => {
  const rows = score([line('aaaaaa', '12345'), line('bbbbbb', '54321')].join('\n'), issued);
  assert.deepEqual(problems(rows, issued, ['large', 'large']), ['asked for large, large, the tool sent small, large']);
  assert.deepEqual(problems(rows, issued, ['large', 'small']), ['asked for large, small, the tool sent small, large']);
});
