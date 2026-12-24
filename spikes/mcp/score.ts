/**
 * Scores a reply copied from an app into a text file. The run id is the one
 * prompt.ts printed with the prompt: node mcp/score.ts <file> <run id>
 */
import { readFile } from 'node:fs/promises';
import { problems, readAnswers, score } from './answers.ts';
import { pastedSizes } from './prompt.ts';

const [file, run] = process.argv.slice(2);
if (!file || !run) throw new Error('usage: node mcp/score.ts <file with the reply> <run id>');
const issued = await readAnswers(run);
const rows = score(await readFile(file, 'utf8'), issued);
console.log([...new Set([...issued.values()].map((answer) => answer.client))].join(', '));
console.table(rows);
const found = problems(rows, issued, pastedSizes);
if (found.length) {
  console.error(`This run doesn't count: ${found.join('; ')}`);
  process.exitCode = 1;
}
