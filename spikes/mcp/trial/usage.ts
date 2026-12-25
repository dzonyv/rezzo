import type { Client } from '../clients.ts';
import type { Event } from '../events.ts';

const n = (usage: Record<string, unknown>, key: string) => (typeof usage[key] === 'number' ? (usage[key] as number) : 0);

/**
 * All the tokens of a run, each counted once: Claude lists what came from the
 * cache and what went into it apart from the input, Codex includes it. Null
 * when the client didn't say, which isn't the same as none.
 */
export function tokensOf(client: Client, events: readonly Event[]): { total: number; output: number } | null {
  const ends = events.filter((e) => e.type === (client === 'claude' ? 'result' : 'turn.completed') && e.usage);
  if (!ends.length) return null;
  let total = 0;
  let output = 0;
  for (const { usage } of ends) {
    const out = n(usage!, 'output_tokens');
    output += out;
    total += out + n(usage!, 'input_tokens');
    if (client === 'claude') total += n(usage!, 'cache_read_input_tokens') + n(usage!, 'cache_creation_input_tokens');
  }
  return { total, output };
}

/**
 * Tools that weren't ours, offered or used: with any of these the run wasn't
 * kept apart. Codex calls every tool from a piece of JavaScript, which shows up
 * as "exec" (and "wait") around the real call; it can't reach files or the
 * network from there.
 */
export function foreignTools(events: readonly Event[], ours: readonly string[]): string[] {
  const names: string[] = [];
  for (const { type, subtype, tools, message, item } of events) {
    if (type === 'system' && subtype === 'init') names.push(...(tools ?? []));
    if (type === 'assistant') for (const block of message?.content ?? []) if (block.type === 'tool_use') names.push(block.name ?? '');
    if (type === 'item.completed' && item && !['agent_message', 'reasoning', 'error'].includes(item.type)) {
      if (item.type === 'tool_call' && ['exec', 'wait'].includes(item.tool ?? '')) continue;
      names.push(item.type === 'mcp_tool_call' ? `mcp__${item.server}__${item.tool}` : item.type);
    }
  }
  return [...new Set(names)].filter((name) => !ours.includes(name));
}
