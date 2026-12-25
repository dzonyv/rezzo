import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ffmpegBuild } from '../node/tools/manifest.ts';
import { ffmpegBinDir } from './paths.ts';

vi.mock('electron', () => ({ app: { isPackaged: true } }));

let resources: string;
const before = process.resourcesPath;

beforeEach(async () => {
  resources = await mkdtemp(path.join(tmpdir(), 'rezzo-paths-'));
  Object.assign(process, { resourcesPath: resources });
});
afterEach(async () => {
  Object.assign(process, { resourcesPath: before });
  await rm(resources, { recursive: true, force: true });
});

const addBuild = (name: string) => mkdir(path.join(resources, 'tools', 'ffmpeg', name, 'bin'), { recursive: true });

it('takes the pinned FFmpeg build, not the first folder', async () => {
  await addBuild('ffmpeg-n1.0.0-older');
  await addBuild(ffmpegBuild());
  expect(ffmpegBinDir()).toBe(path.join(resources, 'tools', 'ffmpeg', ffmpegBuild(), 'bin'));
});

it('says so when only another build is there', async () => {
  await addBuild('ffmpeg-n1.0.0-older');
  expect(() => ffmpegBinDir()).toThrow(/FFmpeg not found/);
});
