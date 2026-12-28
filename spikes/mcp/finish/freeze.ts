/**
 * Freezes the real set, once: from here on it's only run with this code, these
 * clips and this answer key.
 *
 *   node mcp/finish/freeze.ts
 */
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { finishDir, frozenFile, hashOf, loadJson, setDir, type Assignment, type Frozen, type ParityRow } from './files.ts';
import { PARITY_DIFFERENCE, PARITY_FRAMES } from './rules.ts';

/** The code a run goes through: this folder and what it takes from the rest of the repo. */
const CODE = ['spikes/mcp', 'spikes/shared', 'src'];
const repoRoot = path.join(import.meta.dirname, '..', '..', '..');
const git = async (...args: string[]) => (await promisify(execFile)('git', args, { cwd: repoRoot })).stdout.trim();

export const sameFrames = (parity: readonly ParityRow[]): boolean => parity.length > 0 && parity.every((r) => Math.abs(r.found - r.expected) <= PARITY_FRAMES && r.difference <= PARITY_DIFFERENCE);

/** Everything a real run depends on, as it is now. Throws when the code isn't what's committed. */
export async function current(): Promise<Omit<Frozen, 'at'>> {
  if (await git('status', '--porcelain', '--', ...CODE)) throw new Error(`Commit ${CODE.join(', ')} first: the real set is only run with the rules as they were written down`);
  const assignment = path.join(setDir('real'), 'assignment.json');
  const { source, clips } = await loadJson<Assignment>(assignment);
  const files = [assignment, path.join(setDir('real'), 'parity.json'), source.file, ...clips.map((c) => c.result.file)];
  const hashes = await Promise.all(files.map(async (file) => [path.relative(finishDir, file), await hashOf(file)]));
  return { code: await git('rev-parse', ...CODE.map((dir) => `HEAD:${dir}`)), files: Object.fromEntries(hashes) as Record<string, string> };
}

/** Throws unless the real set is frozen and nothing has changed since. */
export async function assertFrozen(): Promise<void> {
  const frozen = await loadJson<Frozen>(frozenFile).catch(() => null);
  if (!frozen) throw new Error('The real set isn\'t frozen yet: node mcp/finish/freeze.ts');
  const now = await current();
  if (now.code !== frozen.code) throw new Error('The code has changed since the real set was frozen');
  if (JSON.stringify(now.files) !== JSON.stringify(frozen.files)) throw new Error('The clips or what goes with them have changed since the real set was frozen');
}

if (import.meta.main) {
  if (!sameFrames(await loadJson<ParityRow[]>(path.join(setDir('real'), 'parity.json')))) throw new Error('The preview and the export aren\'t the same here');
  const frozen: Frozen = { at: new Date().toISOString(), ...(await current()) };
  await writeFile(frozenFile, JSON.stringify(frozen, null, 1), { flag: 'wx' });
  console.log(frozen);
}
