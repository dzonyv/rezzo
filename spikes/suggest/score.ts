/**
 * Compares every picks.*.json of a transcript with a reference list of good
 * moments, and prints aggregate numbers only.
 *
 *   node suggest/score.ts <transcript id> [--reference reference.json] [--top 10]
 *
 * The reference is <suggestDir>/<id>/reference.json: { "moments": [{ "start", "end" }] }
 * in seconds, chosen by reading the whole transcript. A pick "hits" a moment
 * when at least half of the shorter of the two overlaps the other. A model's
 * picks are ranked by score and only the top N count, since that's what the
 * app would show.
 *
 * Also scores a no-model baseline (heuristics.ts) the same way.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { suggestDir } from './common.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { reference: { type: 'string', default: 'reference.json' }, top: { type: 'string', default: '10' } } });
const id = positionals[0];
if (!id) throw new Error('usage: node suggest/score.ts <id>');
const dir = path.join(suggestDir, id);
const TOP = Number(values.top);

interface Span {
  start: number;
  end: number;
  score?: number;
  title?: string;
}
const ref = (JSON.parse(await readFile(path.join(dir, values.reference!), 'utf8')) as { moments: Span[] }).moments;
const overlaps = (a: Span, b: Span) => Math.min(a.end, b.end) - Math.max(a.start, b.start) >= 0.5 * Math.min(a.end - a.start, b.end - b.start);

const rows: string[][] = [['picks', 'kept', 'top', 'hits in top', 'reference found', 'median s', 'in 15-90 s', 'titles w/ Cyrillic', 'min per hour']];
for (const f of (await readdir(dir)).filter((f) => /^picks\..+\.json$/.test(f)).sort()) {
  const p = JSON.parse(await readFile(path.join(dir, f), 'utf8')) as { picks: Span[]; askSeconds?: number; speechSeconds?: number };
  const top = [...p.picks].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, TOP);
  const hits = top.filter((t) => ref.some((r) => overlaps(t, r))).length;
  const found = ref.filter((r) => top.some((t) => overlaps(t, r))).length;
  const lengths = top.map((t) => t.end - t.start).sort((a, b) => a - b);
  const cyr = top.filter((t) => /[Ѐ-ӿ]/.test(t.title ?? '')).length;
  const perHour = p.askSeconds && p.speechSeconds ? ((p.askSeconds / p.speechSeconds) * 60).toFixed(1) : '';
  rows.push([f.replace(/^picks\.|\.json$/g, ''), String(p.picks.length), String(top.length), `${hits}/${top.length}`, `${found}/${ref.length}`, (lengths[Math.floor(lengths.length / 2)] ?? 0).toFixed(0), String(lengths.filter((l) => l >= 15 && l <= 90).length), String(cyr), perHour]);
}
const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
for (const r of rows) console.log(r.map((c, i) => c.padEnd(widths[i]!)).join('  '));
