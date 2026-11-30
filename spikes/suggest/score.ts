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

const { values, positionals } = parseArgs({ allowPositionals: true, options: { reference: { type: 'string', default: 'reference.json' }, top: { type: 'string', default: '10' }, fit: { type: 'boolean', default: false } } });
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
  // --fit: what the app would do with the model's picks: drop the ones under
  // 15 s and keep the first 90 s of longer ones, where the hook is.
  const fitted = values.fit ? p.picks.filter((t) => t.end - t.start >= 15).map((t) => (t.end - t.start > 90 ? { ...t, end: t.start + 90 } : t)) : p.picks;
  const top = [...fitted].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, TOP);
  const hits = top.filter((t) => ref.some((r) => overlaps(t, r))).length;
  const found = ref.filter((r) => top.some((t) => overlaps(t, r))).length;
  const lengths = top.map((t) => t.end - t.start).sort((a, b) => a - b);
  const cyr = top.filter((t) => /[Ѐ-ӿ]/.test(t.title ?? '')).length;
  const perHour = p.askSeconds && p.speechSeconds ? ((p.askSeconds / p.speechSeconds) * 60).toFixed(1) : '';
  rows.push([f.replace(/^picks\.|\.json$/g, ''), String(p.picks.length), String(top.length), `${hits}/${top.length}`, `${found}/${ref.length}`, (lengths[Math.floor(lengths.length / 2)] ?? 0).toFixed(0), String(lengths.filter((l) => l >= 15 && l <= 90).length), String(cyr), perHour]);
}
// Chance: TOP random 45 s stretches that don't overlap, averaged over many draws.
{
  const last = Math.max(...ref.map((r) => r.end)) + 60;
  let hits = 0;
  let found = 0;
  const DRAWS = 2000;
  for (let d = 0; d < DRAWS; d++) {
    const picks: Span[] = [];
    while (picks.length < TOP) {
      const start = Math.random() * (last - 45);
      const p = { start, end: start + 45 };
      if (!picks.some((q) => Math.min(q.end, p.end) > Math.max(q.start, p.start))) picks.push(p);
    }
    hits += picks.filter((t) => ref.some((r) => overlaps(t, r))).length;
    found += ref.filter((r) => picks.some((t) => overlaps(t, r))).length;
  }
  rows.push(['chance', '', String(TOP), `${(hits / DRAWS).toFixed(1)}/${TOP}`, `${(found / DRAWS).toFixed(1)}/${ref.length}`, '45', '', '', '']);
}
const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
for (const r of rows) console.log(r.map((c, i) => c.padEnd(widths[i]!)).join('  '));
