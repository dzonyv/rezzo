/**
 * A stdio MCP server with one tool, get_picture. Every call draws a new random
 * picture. The text next to it has only a random id, so the content can't be
 * known without seeing the picture.
 *
 * REZZO_MCP_RUN is the run's id. In an app, where one server serves many chats,
 * the prompt has the assistant pass it as `run` instead.
 *
 * REZZO_MCP_WITHHOLD=1 leaves the picture out. That's the control: an assistant
 * that still "sees" something is guessing.
 */
import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { record } from './answers.ts';
import { draw, randomContent } from './picture.ts';

const withheld = process.env.REZZO_MCP_WITHHOLD === '1';
const server = new McpServer({ name: 'pictures', version: '1.0.0' });

server.registerTool(
  'get_picture',
  {
    description: 'Returns a new picture with a number and three coloured shapes.',
    inputSchema: z.object({
      size: z.enum(['small', 'large']),
      run: z.string().optional().describe('Only when the user gives one.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ size, run }) => {
    const picture = randomBytes(3).toString('hex');
    const content = randomContent();
    const client = server.server.getClientVersion();
    await record({
      picture,
      run: process.env.REZZO_MCP_RUN ?? run,
      time: new Date().toISOString(),
      client: client ? `${client.name} ${client.version}` : 'unknown',
      size,
      withheld,
      ...content,
    });
    const text = { type: 'text' as const, text: `Picture ${picture}` };
    if (withheld) return { content: [text] };
    return { content: [text, { type: 'image' as const, data: draw(content, size).toString('base64'), mimeType: 'image/png' }] };
  },
);

// stdout belongs to the protocol; anything to log goes to stderr.
await server.connect(new StdioServerTransport());
