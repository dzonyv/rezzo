/**
 * For limits.ts: returns text of a given size with five sentences in it that
 * don't belong there, each about a random animal, and writes down which.
 */
import { randomInt } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

const ANIMALS = ['žirafa', 'kornjača', 'ajkula', 'lasica', 'kamila', 'vidra', 'papagaj', 'hobotnica', 'krtica', 'pingvin', 'noj', 'jazavac', 'delfin', 'zebra', 'puž', 'roda', 'dabar', 'iguana', 'foka', 'gepard'];
const filler = readFileSync(process.env.REZZO_LIMITS_TEXT!, 'utf8');
const server = new McpServer({ name: 'text', version: '1.0.0' });
server.registerTool(
  'get_text',
  { description: 'Text of about this many characters, with five sentences that don\'t belong.', inputSchema: z.object({ chars: z.number().int().min(100).max(200_000) }), annotations: { readOnlyHint: true, openWorldHint: false } },
  ({ chars }) => {
    const left = [...ANIMALS];
    const marks = Array.from({ length: 5 }, () => left.splice(randomInt(left.length), 1)[0]!);
    const quarter = Math.floor(chars / 4);
    const text = marks.map((mark, i) => ` Prolazila je tuda i jedna životinja, ${mark}. ${i < 4 ? filler.slice(i * quarter, (i + 1) * quarter - 60) : ''}`).join('');
    appendFileSync(process.env.REZZO_LIMITS_MARKS!, `${JSON.stringify({ chars, marks })}\n`);
    return { content: [{ type: 'text', text }] };
  },
);
await server.connect(new StdioServerTransport());
