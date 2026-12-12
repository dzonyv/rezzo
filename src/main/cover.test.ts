/**
 * Saving a cover: a file the project reads is refused with an answer the
 * page can show, instead of an error thrown across IPC.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dir: string;
/** What the save dialog answers. */
let picked: string;
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: picked }) },
  shell: {},
}));
vi.mock('./settings.ts', () => ({ getSettings: async () => ({ uiLanguage: 'en', exportDir: dir }) }));
vi.mock('./media-protocol.ts', () => ({ isKnownSource: () => false, isKnownAsset: () => true }));

const { saveCover } = await import('./cover.ts');
const win = {} as Parameters<typeof saveCover>[0];
const png = new Uint8Array([1, 2, 3]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-cover-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('refuses a layer file of the project and leaves it as it was', async () => {
  const logo = path.join(dir, 'logo.png');
  await writeFile(logo, 'logo');
  picked = logo;
  await expect(saveCover(win, 'Clip', 'png', png, [logo])).resolves.toEqual({ ok: false, error: 'input-conflict' });
  expect(await readFile(logo, 'utf8')).toBe('logo');
});

it('writes anywhere else and says where', async () => {
  picked = path.join(dir, 'cover.png');
  await expect(saveCover(win, 'Clip', 'png', png, [path.join(dir, 'logo.png')])).resolves.toEqual({ ok: true, path: picked });
  expect(new Uint8Array(await readFile(picked))).toEqual(png);
});
