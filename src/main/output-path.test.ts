import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { assertOutputPath } from './output-path.ts';

vi.mock('./settings.ts', () => ({ getSettings: () => ({ uiLanguage: 'en' }) }));
vi.mock('./media-protocol.ts', () => ({ isKnownSource: () => false, isKnownAsset: () => true }));

it('protects layer files, alternate spellings and hard links, while allowing an unrelated overwrite', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rezzo-output-'));
  try {
    const asset = path.join(dir, 'logo.png');
    const alias = path.join(dir, 'same.png');
    const other = path.join(dir, 'old-cover.png');
    await writeFile(asset, 'input');
    await link(asset, alias);
    await writeFile(other, 'old output');
    for (const out of [asset, asset.toUpperCase(), alias]) {
      await expect(assertOutputPath(out, [asset])).rejects.toThrow('Choose another name');
    }
    await expect(assertOutputPath(other, [asset])).resolves.toBeUndefined();
    await expect(assertOutputPath(path.join(dir, 'new.png'), [asset])).resolves.toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
