/**
 * The two tools of the finishing check, both read-only: the words of a clip
 * with their times, and a sheet of its frames. It knows only the assignment
 * (files.ts), which says nothing about what's right or wrong, and no file name
 * leaves it.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import type { Assignment, FinishRun } from './files.ts';
import { sheet } from './frames.ts';
import { MAX_CALLS, MAX_FRAMES } from './rules.ts';
import { wordLines } from './words.ts';

const { source, clips } = JSON.parse(readFileSync(process.env.REZZO_FINISH_ASSIGNMENT!, 'utf8')) as Assignment;
const tools = process.env.REZZO_FINISH_TOOLS as FinishRun['tools'];
let calls = 0;

const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], isError });
/** Notes the call, and refuses it when there have been too many. */
const refused = (call: FinishRun['calls'][number]) => {
  appendFileSync(process.env.REZZO_FINISH_CALLS!, `${JSON.stringify(call)}\n`);
  return ++calls > MAX_CALLS ? text('You have looked enough. Answer now.', true) : null;
};

const server = new McpServer({ name: 'rezzo', version: '0.0.0' });
const clip = z.number().int().min(1).max(clips.length).describe('Which clip, from 1');
const annotations = { readOnlyHint: true, openWorldHint: false };

if (tools !== 'frames') {
  server.registerTool(
    'get_words',
    {
      description: 'The words said in a clip, one a line: time in the episode, time in the finished clip ("cut" when the word was cut out of it), the word. Times are seconds, start-end.',
      inputSchema: z.object({ clip }),
      annotations,
    },
    (args) => {
      const made = clips[args.clip - 1]!;
      return refused({ tool: 'get_words', clip: args.clip }) ?? text(wordLines(made, made.words));
    },
  );
}

if (tools !== 'words') {
  server.registerTool(
    'get_frames',
    {
      description: `Up to ${MAX_FRAMES} frames on one picture, each with its time above it. "result" is the finished clip, with times in the finished clip. "source" is the episode it was cut from, with times in the episode. Ask for a single time to see it large.`,
      inputSchema: z.object({ clip, view: z.enum(['result', 'source']), times: z.array(z.number().nonnegative()).min(1).max(MAX_FRAMES).describe('Seconds') }),
      annotations,
    },
    async ({ clip: n, view, times }) => {
      const no = refused({ tool: 'get_frames', clip: n, view, times });
      if (no) return no;
      const { jpeg, shown } = await sheet(view === 'result' ? clips[n - 1]!.result : source, times);
      return {
        content: [
          { type: 'text' as const, text: `Clip ${n}, ${view}, at ${shown.map((t) => t.toFixed(2)).join(', ')} s, in rows from the top left` },
          { type: 'image' as const, data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
        ],
      };
    },
  );
}

// stdout belongs to the protocol.
await server.connect(new StdioServerTransport());
