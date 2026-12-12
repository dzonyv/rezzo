import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_VERSION, analysisFileOf } from '../shared/analysis.ts';
import { WORKING_VERSION, workingFileName } from '../shared/working.ts';
import { prune } from './working-cache.ts';

let lockedFile: string | undefined;
const { log } = vi.hoisted(() => ({ log: vi.fn() }));
vi.mock('./log.ts', () => ({ log }));

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal();
  return {
    ...fs,
    async rm(file, options) {
      if (file === lockedFile) throw Object.assign(new Error('File in use'), { code: 'EBUSY' });
      await fs.rm(file, options);
    },
  };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-work-'));
});

afterEach(async () => {
  lockedFile = undefined;
  log.mockClear();
  await rm(dir, { recursive: true, force: true });
});

describe('prune', () => {
  it('keeps the newest working files, and takes the analysis of the others with them', async () => {
    const names = [0, 1, 2].map((i) => workingFileName({ first: i * 100, end: i * 100 + 50, rate: [30, 1] }));
    for (const [i, name] of names.entries()) {
      const file = path.join(dir, name);
      await writeFile(file, 'mp4');
      await writeFile(analysisFileOf(file), '{}');
      const at = new Date(Date.now() - (3 - i) * 60_000);
      await utimes(file, at, at);
    }
    await prune(dir, WORKING_VERSION, 2);
    expect((await readdir(dir)).sort()).toEqual([names[1], path.basename(analysisFileOf(names[1]!)), names[2], path.basename(analysisFileOf(names[2]!))].sort());
  });

  it('deletes files of other versions with their analysis, but not part files', async () => {
    const span = { first: 0, end: 50, rate: [30, 1] as [number, number] };
    const current = workingFileName(span);
    const old = workingFileName(span, WORKING_VERSION - 1);
    const part = old.replace(/\.mp4$/, '.1a2b3c4d.part.mp4');
    const otherAnalysis = `${old}.analysis.v${ANALYSIS_VERSION + 1}.json`;
    for (const name of [current, old, part, otherAnalysis, analysisFileOf(old), analysisFileOf(current)]) {
      await writeFile(path.join(dir, name), 'x');
    }
    await prune(dir, WORKING_VERSION, 20);
    expect((await readdir(dir)).sort()).toEqual([current, analysisFileOf(current), part].sort());
  });

  it.each([WORKING_VERSION - 1, WORKING_VERSION])('skips a busy v%i file and retries it on the next prune', async (version) => {
    const busy = workingFileName({ first: 0, end: 50, rate: [30, 1] }, version);
    const recent = workingFileName({ first: 100, end: 150, rate: [30, 1] });
    const older = workingFileName({ first: 200, end: 250, rate: [30, 1] });
    for (const [i, name] of [busy, older, recent].entries()) {
      const file = path.join(dir, name);
      await writeFile(file, 'mp4');
      const at = new Date(Date.now() - (3 - i) * 60_000);
      await utimes(file, at, at);
    }
    lockedFile = path.join(dir, busy);
    await prune(dir, WORKING_VERSION, 1);
    expect((await readdir(dir)).sort()).toEqual([busy, recent].sort());
    expect(log).toHaveBeenCalledWith('warn', 'cache', `left ${busy} for the next clean-up: EBUSY`);

    lockedFile = undefined;
    await prune(dir, WORKING_VERSION, 1);
    expect(await readdir(dir)).toEqual([recent]);
  });
});
