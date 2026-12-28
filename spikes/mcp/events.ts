/** The two assistants' event streams (one JSON object per line), only the fields used here. */
export interface Event {
  type: string;
  subtype?: string;
  model?: string;
  claude_code_version?: string;
  /** Claude Code's first event: every tool the model is offered. */
  tools?: string[];
  result?: string;
  usage?: Record<string, unknown>;
  message?: { id: string; model?: string; content: { type: string; name?: string; text?: string }[]; usage: Record<string, number> };
  item?: { type: string; text?: string; tool?: string; server?: string };
}

/**
 * Everything the assistant wrote during a run, not only its last message: an
 * answer given earlier has to count as a leak or a repeat too.
 */
export function replyFrom(events: Event[]): string {
  const texts: string[] = [];
  for (const { type, message, item, result } of events) {
    if (type === 'assistant') for (const block of message?.content ?? []) if (block.type === 'text') texts.push(block.text ?? '');
    if (type === 'item.completed' && item?.type === 'agent_message') texts.push(item.text ?? '');
    // Claude Code repeats its last message here.
    if (type === 'result' && result && !texts.includes(result)) texts.push(result);
  }
  return texts.join('\n');
}
