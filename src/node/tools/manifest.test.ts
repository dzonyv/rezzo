import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { ffmpegBuild } from './manifest.ts';

it('names the FFmpeg build after its zip', () => {
  expect(ffmpegBuild()).toMatch(/^ffmpeg-n[\w.-]+-win64-gpl-shared-[\d.]+$/);
});

it('has the installer pack the pinned FFmpeg build and no other', async () => {
  const config = await readFile('electron-builder.yml', 'utf8');
  const filter = /from: vendor\/tools\/ffmpeg\r?\n[^]*?filter:\r?\n((?: +- .*\r?\n)+)/.exec(config)![1]!;
  const packed = filter.split(/\r?\n/).map((line) => line.replace(/^ +- /, '').replace(/'/g, '')).filter(Boolean);
  expect(packed).toEqual([`${ffmpegBuild()}/bin/*.exe`, `${ffmpegBuild()}/bin/*.dll`, '!*/bin/ffplay.exe', `${ffmpegBuild()}/LICENSE.txt`]);
});
