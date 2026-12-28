import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { Sentence } from '../../../src/shared/suggest.ts';
import type { Event } from '../events.ts';
import { checkClips, partsOf } from './assignment.ts';
import type { Run } from './episode.ts';
import type { Method } from './rules.ts';
import { compare, decide, keyOf, tally, type Tally, type Verdict } from './score.ts';
import { began, foreignTools, timesAsked, tokensOf } from './usage.ts';

/** Ten seconds each, one after another. */
const sentences: Sentence[] = Array.from({ length: 60 }, (_, n) => ({ n, start: n * 10, end: n * 10 + 9.5, voice: n % 2, text: `Rečenica ${n}.` }));
const five = [0, 10, 20, 30, 40].map((first) => ({ first, last: first + 3, title: 'Naslov' }));

test('parts hold whole sentences, each once', () => {
  const parts = partsOf(sentences, 200);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 200));
  assert.equal(parts.join('').trimEnd().split('\n').length, sentences.length);
  assert.match(parts[0]!, /^\[0\] 0:00\.0-0:09\.5 \(A\) Rečenica 0\.\n/);
  assert.equal(partsOf([sentences[0]!], 5).length, 1); // longer than a part, still there
});

test('clips are made all together or not at all', () => {
  const ok = checkClips(five, sentences);
  assert.ok('picks' in ok);
  assert.deepEqual(ok.picks[1], { start: 100, end: 139.5 });
  const problems = (change: object, i = 4) => {
    const result = checkClips(five.map((c, k) => (k === i ? { ...c, ...change } : c)), sentences);
    return 'problems' in result ? result.problems : [];
  };
  assert.match(problems({ last: 40 })[0]!, /Clip 5: it lasts 9\.5 s/);
  assert.match(problems({ last: 50 })[0]!, /lasts 109\.5 s/);
  assert.match(problems({ last: 39 })[0]!, /comes before the first/);
  assert.match(problems({ last: 60 })[0]!, /from 0 to 59/);
  assert.match(problems({ first: 33, last: 36 })[0]!, /shares time with clip 4/);
  assert.match(problems({ title: ' ' })[0]!, /no title/);
  assert.ok('problems' in checkClips(five.slice(1), sentences));
  assert.ok('picks' in checkClips(five.slice(1), sentences, true));
  assert.ok('problems' in checkClips([], sentences, true));
});

test('tokens are counted once for either client', () => {
  const claude: Event[] = [{ type: 'result', usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, output_tokens: 7 } }];
  const codex: Event[] = [{ type: 'turn.completed', usage: { input_tokens: 130, cached_input_tokens: 100, output_tokens: 7 } }];
  assert.deepEqual(tokensOf('claude', claude), { total: 139, output: 7 });
  assert.deepEqual(tokensOf('codex', codex), { total: 137, output: 7 });
  assert.equal(tokensOf('codex', []), null);
  assert.equal(tokensOf('codex', [{ type: 'turn.completed', usage: {} }]), null);
  assert.equal(tokensOf('codex', [{ type: 'turn.completed', usage: { input_tokens: 5 } }]), null);
  assert.equal(tokensOf('claude', [{ type: 'result', usage: { input_tokens: 2, output_tokens: 7 } }]), null);
});

test('a tool that isn\'t ours is noticed, offered or used', () => {
  const ours = ['mcp__rezzo__get_transcript'];
  const used = (item: Event['item']): Event[] => [{ type: 'item.completed', item }];
  assert.deepEqual(foreignTools([{ type: 'system', subtype: 'init', tools: [...ours, 'Bash'] }], ours), ['Bash']);
  assert.deepEqual(foreignTools(used({ type: 'tool_call', tool: 'exec' }), ours), []);
  assert.deepEqual(foreignTools(used({ type: 'mcp_tool_call', server: 'rezzo', tool: 'get_transcript' }), ours), []);
  assert.deepEqual(foreignTools(used({ type: 'mcp_tool_call', server: 'codex_apps', tool: 'send' }), ours), ['mcp__codex_apps__send']);
  assert.deepEqual(foreignTools(used({ type: 'command_execution' }), ours), ['command_execution']);
  assert.deepEqual(foreignTools([{ type: 'item.started', item: { type: 'web_search' } }], ours), ['web_search']); // never finished
});

test('a call refused for its arguments is a try too', () => {
  const call = (name: string) => ({ type: 'tool_use', name });
  const claude: Event[] = [{ type: 'assistant', message: { id: '1', usage: {}, content: [call('mcp__rezzo__create_clips'), call('mcp__rezzo__get_transcript'), call('mcp__rezzo__create_clips')] } }];
  const codex: Event[] = ['item.started', 'item.completed'].map((type) => ({ type, item: { type: 'mcp_tool_call', server: 'rezzo', tool: 'create_clips' } }));
  assert.equal(timesAsked(claude, 'rezzo', 'create_clips'), 2);
  assert.equal(timesAsked(codex, 'rezzo', 'create_clips'), 1);
  assert.equal(began(codex), true);
  assert.equal(began([{ type: 'thread.started' }, { type: 'turn.started' }]), false);
  const signedOut: Event = { type: 'assistant', message: { id: '2', model: '<synthetic>', usage: {}, content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } };
  assert.equal(began([{ type: 'system', subtype: 'init' }, signedOut]), false);
  assert.equal(began([...claude, signedOut]), true); // stopped halfway: that was a run
});

const run = (method: Method, episode: string, round: number, ms = 60_000, failed: string | null = null): Run => ({
  episode, task: 'best', method, round, model: '', client: null, startedAt: '', ms, failed, tokens: null, calls: {},
  picks: [0, 1, 2, 3, 4].map((i) => ({ start: i * 100 + (method === 'local' ? 0 : 50), end: i * 100 + (method === 'local' ? 30 : 80) })),
});

/** The judge's answers where the first `good` clips of each method are worth publishing. */
function judged(runs: readonly Run[], good: Record<string, number>, seconds = 60): Map<string, Verdict> {
  const out = new Map<string, Verdict>();
  for (const r of runs) for (const [i, p] of r.picks.entries()) {
    out.set(keyOf(r.episode, p), { episode: r.episode, ...p, verdict: i < good[r.method === 'local' ? 'local' : 'assistant']! ? 'as-is' : 'no', alone: true, onSubject: null, seconds, point: p.start });
  }
  return out;
}

test('clips making the same point count once, and a failed run has none', () => {
  const r = run('claude', 'a', 1);
  const verdicts = judged([r], { assistant: 5 });
  assert.deepEqual({ ...tally(r, verdicts) }, { publishable: 5, asIs: 5, alone: 5, onSubject: 0, different: 5, seconds: 30 + 60 + 300 });
  for (const v of verdicts.values()) v.point = 1;
  assert.equal(tally(r, verdicts).publishable, 1);
  assert.equal(tally({ ...r, failed: 'over budget' }, verdicts).publishable, 0);
  assert.throws(() => tally(r, new Map()), /wasn't judged/);
});

const t = (publishable: number, seconds: number): Tally => ({ publishable, seconds, asIs: 0, alone: 0, onSubject: 0, different: 0 });

test('the two ways to win a round, at their edges', () => {
  const local = [t(2, 300), t(2, 300), t(2, 300)];
  assert.deepEqual(compare([t(3, 300), t(3, 300), t(3, 300)], local), { faster: false, better: true });
  assert.equal(compare([t(3, 300), t(3, 300), t(2, 300)], local).better, false); // two more, not three
  assert.equal(compare([t(5, 300), t(2, 300), t(2, 300)], local).better, false); // all from one episode
  assert.equal(compare([t(3, 301), t(3, 300), t(3, 300)], local).better, false); // took longer
  assert.equal(compare([t(4, 310), t(4, 310), t(2, 270)], local).better, false); // the better episodes took longer
  assert.equal(compare([t(2, 250), t(2, 250), t(2, 100)], local).faster, false); // one episode did it alone
  assert.equal(compare([t(2, 200), t(2, 200), t(2, 200)], local).faster, true);
  assert.equal(compare([t(2, 200), t(2, 200), t(2, 201)], local).faster, false);
  assert.equal(compare([t(2, 200), t(2, 200), t(1, 200)], local).faster, false); // faster, but fewer
});

test('an assistant has to win the same way in both rounds, with no failed run', () => {
  const runs = ['a', 'b', 'c'].flatMap((e) => [1, 2].flatMap((r) => (['local', 'claude', 'codex'] as const).map((m) => run(m, e, r, m === 'local' ? 100_000 : 20_000))));
  const verdicts = judged(runs, { local: 2, assistant: 4 });
  assert.deepEqual(decide(runs, verdicts, ['a', 'b', 'c'], 2).map((d) => d.passes), ['better', 'better']);
  const oneFailed = runs.map((r) => (r.method === 'codex' && r.episode === 'b' && r.round === 2 ? { ...r, failed: 'over budget' } : r));
  assert.deepEqual(decide(oneFailed, verdicts, ['a', 'b', 'c'], 2).map((d) => d.passes), ['better', null]);
  const noBaseline = runs.map((r) => (r.method === 'local' && r.episode === 'b' && r.round === 2 ? { ...r, failed: 'interrupted' } : r));
  assert.deepEqual(decide(noBaseline, verdicts, ['a', 'b', 'c'], 2).map((d) => d.passes), [null, null]);
  assert.deepEqual(decide(runs, judged(runs, { local: 4, assistant: 4 }), ['a', 'b', 'c'], 2).map((d) => d.passes), [null, null]);
  assert.throws(() => decide(runs.slice(1), verdicts, ['a', 'b', 'c'], 2), /hasn't run/);
});

test('the real episodes are worked on by one process at a time', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rezzo-lock-'));
  try {
    const script = `import { alone } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'lock.ts')).href)};
      const second = (names) => alone(names, async () => 'ran').catch((e) => e.message);
      console.log(JSON.stringify([await alone(['a'], () => second(['b'])), await alone(['a'], () => second(['dry'])), await second(['a'])]));`;
    const ask = async (code = script) => JSON.parse((await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, REZZO_MCP: dir } })).stdout) as string[];
    const free = await ask();
    assert.match(free[0]!, /running already/);
    assert.deepEqual(free.slice(1), ['ran', 'ran']);
    // Ten at once, each holding it for a moment: exactly one gets it.
    const race = script.slice(0, script.indexOf('const second')) + `console.log(JSON.stringify(await alone(['a'], () => new Promise((r) => setTimeout(r, 3000, 'ran'))).catch((e) => e.message)));`;
    const all = await Promise.all(Array.from({ length: 10 }, () => ask(race)));
    assert.equal(all.filter((s) => String(s) === 'ran').length, 1);
    await writeFile(path.join(dir, 'trial', 'running.lock'), '999999999'); // left behind
    assert.match(String(await ask(race)), /delete .*running\.lock/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
