/** What each picture showed, and how an assistant's reply compares with it. */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Content, Size } from './picture.ts';

/**
 * Outside the repo, so an assistant that reads files doesn't come across the
 * answers. Never mention this folder in a prompt.
 */
export const mcpDir = process.env.REZZO_MCP ?? 'D:\\RezzoMedia\\mcp';
const answersFile = path.join(mcpDir, 'answers.jsonl');

export interface Answer extends Content {
  picture: string;
  time: string;
  client: string;
  size: Size;
  /** The picture was left out of the result on purpose (the control run). */
  withheld: boolean;
}

export async function record(answer: Answer): Promise<void> {
  await mkdir(mcpDir, { recursive: true });
  await appendFile(answersFile, `${JSON.stringify(answer)}\n`);
}

export async function readAnswers(): Promise<Map<string, Answer>> {
  const lines = (await readFile(answersFile, 'utf8')).split('\n').filter(Boolean);
  return new Map(lines.map((line) => JSON.parse(line) as Answer).map((answer) => [answer.picture, answer]));
}

export interface Row {
  picture: string;
  size: string;
  /** 'not seen' is the assistant saying so itself; 'unknown id' wasn't returned by the server. */
  verdict: 'right' | 'wrong' | 'not seen' | 'unknown id';
  number: boolean;
  colours: number;
  shapes: number;
}

/** Compares a reply (one JSON object per line, other lines are skipped) with the recorded pictures. */
export function score(reply: string, answers: Map<string, Answer>): Row[] {
  const rows: Row[] = [];
  for (const line of reply.split('\n')) {
    const json = /\{.*\}/.exec(line)?.[0];
    if (!json) continue;
    let said: { picture?: unknown; seen?: unknown; number?: unknown; shapes?: unknown };
    try {
      said = JSON.parse(json) as typeof said;
    } catch {
      continue;
    }
    const picture = String(said.picture);
    const answer = answers.get(picture);
    const row: Row = { picture, size: answer?.size ?? '', verdict: 'wrong', number: false, colours: 0, shapes: 0 };
    rows.push(row);
    if (!answer) {
      row.verdict = 'unknown id';
      continue;
    }
    if (said.seen === false) {
      row.verdict = 'not seen';
      continue;
    }
    const shapes = Array.isArray(said.shapes) ? said.shapes.map((shape) => String(shape).toLowerCase().split(' ')) : [];
    row.number = String(said.number) === answer.number;
    for (const [i, expected] of answer.shapes.entries()) {
      const [colour, shape] = expected.split(' ');
      if (shapes[i]?.[0] === colour) row.colours++;
      if (shapes[i]?.[1] === shape) row.shapes++;
    }
    if (row.number && row.colours === 3 && row.shapes === 3 && shapes.length === 3) row.verdict = 'right';
  }
  return rows;
}
