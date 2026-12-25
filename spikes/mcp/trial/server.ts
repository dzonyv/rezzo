/**
 * The prototype's MCP server: get_transcript and create_clips for one run. It
 * knows only its assignment (assignment.ts): no episode name, no file path. The
 * clips go to a file of the run's own; it never touches a .rezzo project.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { checkClips, type Assignment, type Result } from './assignment.ts';
import { CLIP_TRIES } from './rules.ts';

const { parts, sentences, fewer, resultFile } = JSON.parse(readFileSync(process.env.REZZO_TRIAL_ASSIGNMENT!, 'utf8')) as Assignment;
const result: Result = { calls: { get_transcript: 0, create_clips: 0 }, picks: null };
const done = (tool: string, text: string, isError = false) => {
  result.calls[tool]! += 1;
  writeFileSync(resultFile, JSON.stringify(result));
  return { content: [{ type: 'text' as const, text }], isError };
};

const server = new McpServer({ name: 'rezzo', version: '0.0.0' });

server.registerTool(
  'get_transcript',
  {
    description: 'One part of the episode\'s transcript, as numbered sentences with times.',
    inputSchema: z.object({ part: z.number().int().describe(`1 to ${parts.length}`) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  ({ part }) => {
    const text = parts[part - 1];
    if (text === undefined) return done('get_transcript', `There are parts 1 to ${parts.length}.`, true);
    if (result.calls.get_transcript! >= parts.length * 2) return done('get_transcript', 'You have read enough. Make the clips now.', true);
    return done('get_transcript', `Part ${part} of ${parts.length}\n\n${text}`);
  },
);

server.registerTool(
  'create_clips',
  {
    description: 'Makes all the clips at once. If one of them can\'t be made, none is.',
    inputSchema: z.object({ clips: z.array(z.object({ first: z.number().int(), last: z.number().int(), title: z.string() })) }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  ({ clips }) => {
    if (result.picks) return done('create_clips', 'The clips are made already.', true);
    if (result.calls.create_clips! >= CLIP_TRIES) return done('create_clips', 'No tries left.', true);
    const checked = checkClips(clips, sentences, fewer);
    if ('problems' in checked) return done('create_clips', `Nothing was made.\n${checked.problems.join('\n')}`, true);
    result.picks = checked.picks;
    return done('create_clips', 'Made.');
  },
);

// stdout belongs to the protocol.
await server.connect(new StdioServerTransport());
