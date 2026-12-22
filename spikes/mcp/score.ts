/** Scores a reply copied from an app into a text file: node mcp/score.ts <file> */
import { readFile } from 'node:fs/promises';
import { readAnswers, score } from './answers.ts';

const file = process.argv[2];
if (!file) throw new Error('usage: node mcp/score.ts <file with the reply>');
const answers = await readAnswers();
const rows = score(await readFile(file, 'utf8'), answers);
console.log([...new Set(rows.map((row) => answers.get(row.picture)?.client))].join(', '));
console.table(rows);
