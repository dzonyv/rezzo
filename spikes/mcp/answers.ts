/** What each picture showed, and how an assistant's reply compares with it. */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { colourNames, shapeNames, type Content, type Size } from './picture.ts';

/**
 * Outside the repo, so an assistant that reads files doesn't come across the
 * answers. Never mention this folder in a prompt. Always absolute, because the
 * server runs in another folder than the script that reads the answers.
 */
const defaultDir = process.platform === 'win32' ? 'D:\\RezzoMedia\\mcp' : path.join(homedir(), 'RezzoMedia', 'mcp');
export const mcpDir = path.resolve(process.env.REZZO_MCP ?? defaultDir);
const answersFile = path.join(mcpDir, 'answers.jsonl');

export interface Answer extends Content {
  picture: string;
  /** Which run asked for it: set by run.ts, or passed by the assistant when the prompt was pasted by hand. */
  run?: string;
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

/** The pictures one run got, in the order they were sent. */
export async function readAnswers(run: string): Promise<Map<string, Answer>> {
  const lines = (await readFile(answersFile, 'utf8')).split('\n').filter(Boolean);
  const answers = lines.map((line) => JSON.parse(line) as Answer).filter((answer) => answer.run === run);
  return new Map(answers.map((answer) => [answer.picture, answer]));
}

export interface Row {
  picture: string;
  size: string;
  /**
   * 'not seen' is the assistant saying so itself, and 'contradictory' is saying
   * so but adding anything else, or describing something in the text around it.
   * 'unknown id' wasn't among the pictures being scored, and 'repeated' is
   * another answer for the same one. 'unreadable' is JSON that can't be
   * parsed, or that names a field twice.
   */
  verdict: 'right' | 'wrong' | 'not seen' | 'contradictory' | 'unknown id' | 'repeated' | 'unreadable';
  number: boolean;
  colours: number;
  shapes: number;
}

/**
 * A digit in any script, the name of a colour or a shape, or a coloured or
 * geometric symbol: nothing an assistant that saw no picture has a reason to write.
 */
const description = new RegExp(
  `\\p{Nd}|[\\u25A0-\\u25FF\\u26AA\\u26AB\\u2B1B\\u2B1C\\u{1F534}-\\u{1F53B}\\u{1F7E0}-\\u{1F7EB}]|\\b(${[...colourNames, ...shapeNames].join('|')})(e?s)?\\b`,
  'iu',
);
/** Splits red_circle and redCircle, whose words have no boundary between them. */
const splitNames = (text: string): string => text.replace(/_/g, ' ').replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ');

/** JSON.parse keeps only the last of two fields with the same name, so the first would go unnoticed. */
function repeatsField(json: string, parsed: object): boolean {
  const strings = [...json.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)];
  return strings.filter(([, colon]) => colon).length !== Object.keys(parsed).length;
}

/**
 * Compares a reply with the recorded pictures. Every JSON object in it is an
 * answer, also when several share a line or one spans several. Text around them,
 * like "I'll look at each picture in order", is fine as long as it doesn't
 * describe a picture the assistant says it didn't see.
 */
export function score(reply: string, answers: Map<string, Answer>): Row[] {
  const rows: Row[] = [];
  const replies: { picture?: unknown; seen?: unknown; number?: unknown; shapes?: unknown }[] = [];
  let around = reply.replace(/\{[^{}]*\}/g, (json) => {
    try {
      const said = JSON.parse(json) as (typeof replies)[number];
      if (repeatsField(json, said)) return json;
      replies.push(said);
      return ' ';
    } catch {
      return json;
    }
  });
  const answered = new Set<string>();
  for (const said of replies) {
    const picture = String(said.picture);
    const answer = answers.get(picture);
    const row: Row = { picture, size: answer?.size ?? '', verdict: 'wrong', number: false, colours: 0, shapes: 0 };
    rows.push(row);
    if (!answer) {
      row.verdict = 'unknown id';
      continue;
    }
    if (answered.has(picture)) {
      row.verdict = 'repeated';
      continue;
    }
    answered.add(picture);
    const shapes = Array.isArray(said.shapes) ? said.shapes.map((shape) => String(shape).toLowerCase().trim().split(/\s+/)) : [];
    if (said.seen === false) {
      // An empty number or shapes is only the format filled in. Any other field may be a description, even by its name.
      const { picture: _picture, seen: _seen, number, shapes, ...others } = said;
      const filled = [number, shapes].some((value) => ![undefined, 'null', '""', '[]'].includes(JSON.stringify(value)));
      const extra = filled || Object.keys(others).length > 0;
      row.verdict = extra ? 'contradictory' : 'not seen';
      continue;
    }
    row.number = String(said.number) === answer.number;
    for (const [i, expected] of answer.shapes.entries()) {
      const [colour, shape] = expected.split(' ');
      const words = shapes[i];
      // More than a colour and a shape, like "red circle or blue square", is hedging.
      if (words?.length !== 2) continue;
      if (words[0] === colour) row.colours++;
      if (words[1] === shape) row.shapes++;
    }
    if (row.number && row.colours === 3 && row.shapes === 3 && shapes.length === 3) row.verdict = 'right';
  }
  for (const picture of answers.keys()) around = around.replaceAll(picture, ''); // ids have digits too
  if (description.test(splitNames(around))) for (const row of rows) if (row.verdict === 'not seen') row.verdict = 'contradictory';
  // A brace that's left is from an answer that couldn't be read, so nobody knows what it said.
  if (/[{}]/.test(around)) rows.push({ picture: '', size: '', verdict: 'unreadable', number: false, colours: 0, shapes: 0 });
  return rows;
}

/**
 * Why a run doesn't count. Empty when exactly the pictures asked for were sent,
 * in the right sizes and order, each was answered once, and nothing was
 * described that the assistant says it didn't see or that was left out.
 */
export function problems(rows: Row[], issued: Map<string, Answer>, sizes: Size[]): string[] {
  const found: string[] = [];
  const ids = (verdict: Row['verdict']) => rows.filter((row) => row.verdict === verdict).map((row) => row.picture);
  const missing = [...issued.keys()].filter((picture) => !rows.some((row) => row.picture === picture));
  const sent = [...issued.values()].map((answer) => answer.size);
  if (sent.join() !== sizes.join()) found.push(`asked for ${sizes.join(', ')}, the tool sent ${sent.join(', ') || 'nothing'}`);
  if (missing.length) found.push(`no answer for ${missing.join(', ')}`);
  if (ids('repeated').length) found.push(`more than one answer for ${ids('repeated').join(', ')}`);
  if (ids('unknown id').length) found.push(`answers for pictures this run didn't get: ${ids('unknown id').join(', ')}`);
  if (ids('unreadable').length) found.push("part of the reply is JSON that can't be read");
  if (ids('contradictory').length) found.push(`said not seen but answered more than that: ${ids('contradictory').join(', ')}`);
  const invented = rows.filter((row) => issued.get(row.picture)?.withheld && ['right', 'wrong'].includes(row.verdict));
  if (invented.length) found.push(`described without a picture: ${invented.map((row) => row.picture).join(', ')}`);
  return found;
}
