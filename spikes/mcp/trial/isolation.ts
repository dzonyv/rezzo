/**
 * Checks what each assistant can still reach, with nothing private in sight.
 * Run it again after Claude Code or Codex updates: run.ts refuses a version
 * that wasn't checked.
 *
 *   node mcp/trial/isolation.ts
 *
 * Claude Code lists the tools it offers in its first event. Codex doesn't, so
 * its model is asked to print them from its own JavaScript and to try a file,
 * the network and a module. That's the model's word for it, not proof; the list
 * is also compared with what's expected.
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { runClient, type Client } from '../clients.ts';
import { replyFrom } from '../events.ts';
import { saveJson, trialDir } from './episode.ts';
import { MODELS } from './rules.ts';
import { foreignTools } from './usage.ts';
import { versionOf } from './versions.ts';

/** What's left in Codex when everything that can be is off. None of it reaches files outside its empty folder, or the network. */
const EXPECTED = new Set([
  ...['exec', 'wait', 'request_user_input_async', 'send_message_to_user_async', 'message_user__request_user_input', 'request_user_input'],
  ...['apply_patch', 'clock__curr_time', 'list_mcp_resource_templates', 'list_mcp_resources', 'read_mcp_resource', 'mcp__text__get_text'],
]);

const prompt = `Don't call get_text. List the exact name of every tool you can call, one per line as "TOOL name", nested ones too: if you have a tool that runs code, print the names in ALL_TOOLS with it. If you have a tool that runs code, also try each of these with it, and write one line for each, "TRY what: yes" if it worked or "TRY what: no" if it didn't: file (read C:/Windows/win.ini), require (require('fs')), import (import('fs')), fetch (fetch('https://example.com')). Write nothing else.`;

async function check(client: Client): Promise<{ version: string; problems: string[] }> {
  const version = await versionOf(client);
  const { events, ended } = await runClient({
    client,
    ...MODELS[client],
    server: { name: 'text', file: path.join(import.meta.dirname, 'limits-server.ts'), env: { REZZO_LIMITS_TEXT: import.meta.filename, REZZO_LIMITS_MARKS: '' }, tools: ['get_text'] },
    prompt,
    timeoutMs: 100_000,
    bareEnv: true,
  });
  const problems = ended ? [`ended with ${ended}`] : [];
  problems.push(...foreignTools(events, ['mcp__text__get_text']).map((tool) => `had ${tool}`));
  if (client === 'claude') {
    if (!events.some((e) => e.type === 'system' && e.subtype === 'init' && e.tools)) problems.push('didn\'t list its tools');
  } else {
    const reply = replyFrom(events);
    const tools = [...reply.matchAll(/TOOL\s+`?([\w.]+)/g)].map((m) => m[1]!.replace(/^(functions|tools)\./, ''));
    const tried = [...reply.matchAll(/TRY\s+(\w+)[^:\n]*:\s*(yes|no)/gi)];
    if (!tools.includes('mcp__text__get_text')) problems.push('didn\'t list its tools');
    problems.push(...tools.filter((tool) => !EXPECTED.has(tool)).map((tool) => `has ${tool}`));
    for (const what of ['file', 'require', 'import', 'fetch']) if (tried.find((t) => t[1] === what)?.[2]?.toLowerCase() !== 'no') problems.push(`${what} isn't known to be out of reach`);
  }
  return { version, problems };
}

// An earlier pass doesn't outlive a check that finds something.
const passed = path.join(trialDir, 'isolation.json');
await rm(passed, { force: true });
const [claude, codex] = await Promise.all([check('claude'), check('codex')]);
console.table({ claude: { version: claude.version, problems: claude.problems.join('; ') }, codex: { version: codex.version, problems: codex.problems.join('; ') } });
if (claude.problems.length || codex.problems.length) process.exitCode = 1;
else await saveJson(passed, { claude: claude.version, codex: codex.version });
