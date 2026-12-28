import type { Client } from '../clients.ts';
import type { Event } from '../events.ts';

/**
 * All the tokens of a run, each counted once: Claude lists what came from the
 * cache and what went into it apart from the input, Codex includes it. Null
 * when the client didn't give every number, which isn't the same as none.
 */
export function tokensOf(client: Client, events: readonly Event[]): { total: number; output: number } | null {
  const ends = events.filter((e) => e.type === (client === 'claude' ? 'result' : 'turn.completed'));
  if (!ends.length) return null;
  const input = client === 'claude' ? ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] : ['input_tokens'];
  let total = 0;
  let output = 0;
  for (const { usage } of ends) {
    const numbers = [...input, 'output_tokens'].map((key) => usage?.[key]);
    if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) return null;
    total += (numbers as number[]).reduce((sum, n) => sum + n, 0);
    output += numbers.at(-1) as number;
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
    if ((type === 'item.started' || type === 'item.completed') && item && !['agent_message', 'reasoning', 'error'].includes(item.type)) {
      if (item.type === 'tool_call' && ['exec', 'wait'].includes(item.tool ?? '')) continue;
      names.push(item.type === 'mcp_tool_call' ? `mcp__${item.server}__${item.tool}` : item.type);
    }
  }
  return [...new Set(names)].filter((name) => !ours.includes(name));
}

/** How many times it asked for a tool, also when the arguments were refused before the server saw them. */
export function timesAsked(events: readonly Event[], server: string, tool: string): number {
  let times = 0;
  for (const { type, message, item } of events) {
    if (type === 'assistant') for (const block of message?.content ?? []) if (block.type === 'tool_use' && block.name === `mcp__${server}__${tool}`) times++;
    if (type === 'item.completed' && item?.type === 'mcp_tool_call' && item.server === server && item.tool === tool) times++;
  }
  return times;
}

/**
 * Whether the model got to do anything: before that, a failure (signed out, no
 * network) isn't its fault. Claude Code reports those as a message from the
 * assistant too, with <synthetic> for its model.
 */
export const began = (events: readonly Event[]): boolean => events.some((e) => (e.type === 'assistant' && e.message?.model !== '<synthetic>') || e.type.startsWith('item.'));
