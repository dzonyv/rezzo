/** Frames of a video on one sheet, each with its time above it. */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { repoRoot } from '../../shared/paths.ts';
import { ffmpegExe } from '../../shared/tools.ts';

/** FFmpeg runs here, so the font needs no drive letter: a colon means something else in a filter. */
const fonts = path.join(repoRoot, 'src', 'renderer', 'src', 'fonts', 'poppins');
const LABEL = 26;
const COLUMNS = 3;

export interface Video {
  file: string;
  fps: number;
  frames: number;
  width: number;
  height: number;
}

/** The frame on screen `t` seconds into the video. */
export const frameAt = (video: Pick<Video, 'fps' | 'frames'>, t: number): number => Math.min(video.frames - 1, Math.max(0, Math.floor(t * video.fps + 1e-6)));

/** Opens the video so that its first frame is frame `index`. Half a frame early, so rounding can't skip it. */
export const fromFrame = (video: Video, index: number): string[] => [...(index > 0 ? ['-ss', ((index - 0.5) / video.fps).toFixed(5)] : []), '-i', video.file];

export function ffmpeg(args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegExe(), ['-v', 'error', ...args], { cwd: fonts, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    let errors = '';
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => (errors += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg: ${errors.slice(-600)}`))));
  });
}

/** One frame large, several small, in rows of three. Returns a JPEG and the time each frame really has. */
export async function sheet(video: Video, times: readonly number[]): Promise<{ jpeg: Buffer; shown: number[] }> {
  const indexes = times.map((t) => frameAt(video, t));
  const shown = indexes.map((i) => i / video.fps);
  const portrait = video.height > video.width;
  const height = times.length === 1 ? (portrait ? 960 : 540) : portrait ? 360 : 240;
  const width = Math.round((height * video.width) / video.height / 2) * 2;
  const cells = shown.map((t, i) => `[${i}:v]scale=${width}:${height},pad=${width + 4}:${height + LABEL}:2:${LABEL}:white,drawtext=fontfile=Poppins-Bold.ttf:text='${t.toFixed(2)} s':fontsize=18:x=6:y=5[c${i}]`);
  const at = shown.map((_, i) => `${(i % COLUMNS) * (width + 4)}_${Math.floor(i / COLUMNS) * (height + LABEL)}`);
  const joined = shown.length === 1 ? '[c0]null[out]' : `${shown.map((_, i) => `[c${i}]`).join('')}xstack=inputs=${shown.length}:layout=${at.join('|')}:fill=white[out]`;
  const jpeg = await ffmpeg([
    ...indexes.flatMap((i) => fromFrame(video, i)),
    ...['-filter_complex', [...cells, joined].join(';'), '-map', '[out]', '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', 'pipe:1'],
  ]);
  return { jpeg, shown };
}
