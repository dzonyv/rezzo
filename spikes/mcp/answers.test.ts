import assert from 'node:assert/strict';
import { test } from 'node:test';
import { problems, score, type Answer } from './answers.ts';

const answer = (picture: string, number: string): [string, Answer] => [
  picture,
  { picture, number, shapes: ['red circle', 'blue square', 'green cross'], time: '', client: '', size: 'small', withheld: false },
];
const issued = new Map([answer('aaaaaa', '12345'), answer('bbbbbb', '54321')]);
const line = (picture: string, number: string) =>
  JSON.stringify({ picture, seen: true, number, shapes: ['red circle', 'blue square', 'green cross'] });
const check = (...lines: string[]) => {
  const rows = score(lines.join('\n'), issued);
  return { verdicts: rows.map((row) => row.verdict), problems: problems(rows, issued, 2) };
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
  const one = new Map([answer('aaaaaa', '12345')]);
  assert.deepEqual(problems(score(line('aaaaaa', '12345'), one), one, 2), ['asked for 2 pictures, the tool was called 1 times']);
});
