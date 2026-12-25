/** A stdio MCP server that says what it runs on and returns text of a given size. host/check.ts bundles it into one file. */
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

const server = new McpServer({ name: 'host', version: '1.0.0' });

server.registerTool('about', { description: 'What this server runs on.', inputSchema: z.object({}) }, () => ({
  content: [{ type: 'text', text: JSON.stringify({ node: process.versions.node, electron: process.versions.electron ?? null, type: process.type ?? null }) }],
}));

server.registerTool('text', { description: 'Text with our letters.', inputSchema: z.object({ chars: z.number().int().positive() }) }, ({ chars }) => ({
  content: [{ type: 'text', text: 'čćžšđ ČĆŽŠĐ '.repeat(Math.ceil(chars / 12)).slice(0, chars) }],
}));

await server.connect(new StdioServerTransport());
