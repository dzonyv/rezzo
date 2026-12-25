/**
 * How much transcript can one tool call return before the assistant cuts it?
 *
 *   node mcp/trial/limits.ts claude|codex <prepared episode, from public material>
 *
 * Text of each size has a sentence that doesn't belong at its start, quarters
 * and end. A size is fine when the model names all five in all three tries. The
 * tries run at once. The prompt doesn't say what the sentences are like, because
 * Codex can go through a result with JavaScript: with marks like <<1a2b>> it
 * picked them out that way, and nothing showed what the model itself had read.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runClient, type Client } from '../clients.ts';
import { replyFrom } from '../events.ts';
import { partsOf } from './assignment.ts';
import { loadEpisode } from './episode.ts';
import { MODELS } from './rules.ts';
import { tokensOf } from './usage.ts';

const SIZES = [12_000, 16_000, 32_000, 64_000];
const [client, name] = process.argv.slice(2) as [Client, string];
if (!['claude', 'codex'].includes(client) || !name) throw new Error('usage: node mcp/trial/limits.ts claude|codex <episode>');
const text = partsOf((await loadEpisode(name)).sentences).join('');
const prompt = `Call get_text once for each of these sizes, one call at a time: ${SIZES.join(', ')}. Each text is a transcript with up to five short sentences slipped in that have nothing to do with it. Read each text yourself, all of it; searching it with code won't find them. Then reply with one line per call and nothing else: the size, a colon, and what each slipped-in sentence is about, in one word taken from it, in order. Don't guess: if part of a text was missing, give only what you saw.`;

const dir = await mkdtemp(path.join(tmpdir(), 'rezzo-limits-'));
try {
  const textFile = path.join(dir, 'text.txt');
  await writeFile(textFile, text);
  const tries = await Promise.all(
    [1, 2, 3].map(async (i) => {
      const marksFile = path.join(dir, `marks-${i}.jsonl`);
      const { events, ended } = await runClient({
        client,
        ...MODELS[client],
        server: { name: 'text', file: path.join(import.meta.dirname, 'limits-server.ts'), env: { REZZO_LIMITS_TEXT: textFile, REZZO_LIMITS_MARKS: marksFile }, tools: ['get_text'] },
        prompt,
        timeoutMs: 120_000,
        showErrors: false,
        bareEnv: true,
      });
      if (ended) throw new Error(`${client} ended with ${ended}`);
      const lines = replyFrom(events).toLowerCase().split('\n');
      const sent = (await readFile(marksFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { chars: number; marks: string[] });
      const row: Record<string, string | number> = { tokens: tokensOf(client, events)?.total ?? 'unknown' };
      for (const { chars, marks } of sent) {
        const answers = lines.map((line) => /^\D*(\d[\d.,]*)\s*:(.*)$/.exec(line)).filter((m) => m?.[1]!.replace(/\D/g, '') === String(chars));
        const words: string[] = answers.length === 1 ? answers[0]![2]!.match(/\p{L}+/gu) ?? [] : [];
        row[`${chars / 1000}k`] = words.join() === marks.join() ? 'all' : `${marks.filter((m) => words.includes(m)).length} of ${marks.length}`;
      }
      return row;
    }),
  );
  console.table(tries);
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
