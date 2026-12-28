/**
 * Makes a set of clips in the real app and exports them, then compares the
 * app's preview with the exported file.
 *
 *   npm run build                             # at the root: the app that's driven is the one in out/
 *   node mcp/finish/prepare.ts practice|real
 *
 * The app isn't changed. It's started the way the end-to-end tests start it,
 * with a profile of its own, and opens a project written here. Everything lands
 * in <REZZO_MCP>/finish: the video and its transcript in source/, and in the
 * set's folder the exported clips, what the assistant's tools may read
 * (assignment.json) and the comparison (parity.json).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { analysisDone, answerOpenDialog, answerSaveDialog, launchApp, removeDir, saveAndClose, stopApp, until } from '../../../e2e/helpers.ts';
import { DEFAULT_CAPTION_STYLE } from '../../../src/shared/caption-style.ts';
import { newCaptionLayer } from '../../../src/shared/captions.ts';
import { defaultVideoLayer } from '../../../src/shared/framing.ts';
import { fps, snapToFrame, workingFrameRate } from '../../../src/shared/frames.ts';
import { DEFAULT_MOTION } from '../../../src/shared/motion.ts';
import { parseProject, serializeProject, type Clip, type Layer, type Project, type Segment } from '../../../src/shared/project.ts';
import { keptLength, outputTime } from '../../../src/shared/skips.ts';
import { DEFAULT_TEXT_STYLE } from '../../../src/shared/text-style.ts';
import { fingerprint } from '../../../src/workers/media/fingerprint.ts';
import { modelsDir, repoRoot } from '../../shared/paths.ts';
import { ffmpegExe, ffprobeExe, run } from '../../shared/tools.ts';
import { MODELS, whisperCli } from '../../whisper/run-matrix.ts';
import { segmentsOf, type WhisperJson } from '../../../src/workers/media/whisper-json.ts';
import { finishDir, frozenFile, saveJson, setDir, type Assignment, type ParityRow } from './files.ts';
import { ffmpeg } from './frames.ts';
import { sameFrames } from './freeze.ts';
import { MATERIAL, PICTURES, SOURCE, type FinishClip } from './material.ts';
import { SETS, type SetName } from './rules.ts';

const set = process.argv[2] as SetName;
if (!SETS.includes(set)) throw new Error('usage: node mcp/finish/prepare.ts practice|real');
if (set === 'real' && existsSync(frozenFile)) throw new Error('The real set is frozen');
process.chdir(repoRoot); // the end-to-end helpers look for the app and FFmpeg from here
const sourceDir = path.join(finishDir, 'source');
const outDir = setDir(set);
await Promise.all([mkdir(sourceDir, { recursive: true }), mkdir(outDir, { recursive: true })]);

/** The video, downloaded once and checked every time. */
async function video(): Promise<string> {
  const file = path.join(sourceDir, 'mirela.webm');
  if (!existsSync(file)) {
    const response = await fetch(SOURCE.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`downloading the video failed: ${response.status}`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  }
  if (createHash('sha1').update(await readFile(file)).digest('hex') !== SOURCE.sha1) throw new Error(`${file} isn't the video this was made from`);
  return file;
}

/** Its words, read from Whisper by the app's own code. */
async function transcribe(file: string): Promise<Segment[]> {
  const base = path.join(sourceDir, 'whisper');
  if (!existsSync(`${base}.json`)) {
    const model = MODELS['large-v3-turbo-q5_0']!;
    const wav = `${base}.wav`;
    await run(ffmpegExe(), ['-v', 'error', '-y', '-i', file, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    await run(whisperCli, ['-m', path.join(modelsDir, 'whisper', model.file), '-f', wav, '-l', 'sr', '-t', '8', '-np', '-ojf', '-of', base, '-dtw', model.dtw, '-nfa']);
  }
  return segmentsOf(JSON.parse(await readFile(`${base}.json`, 'latin1')) as WhisperJson);
}

/** How many frames can really be decoded; the length in the file says one more. */
const countFrames = async (file: string): Promise<number> =>
  Number((await run(ffprobeExe(), ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file])).stdout.trim());

/** The pictures drawn as PNG files, by Chromium in a window of its own. */
async function drawPictures(app: ElectronApplication): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const [name, svg] of Object.entries(PICTURES)) {
    const png = await app.evaluate(async ({ BrowserWindow }, source) => {
      const win = new BrowserWindow({ show: false });
      try {
        await win.loadURL('data:text/html,<canvas width="900" height="600"></canvas>');
        const url = `data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`;
        return (await win.webContents.executeJavaScript(`new Promise((done, fail) => {
          const image = new Image();
          image.onload = () => { const c = document.querySelector('canvas'); c.getContext('2d').drawImage(image, 0, 0); done(c.toDataURL('image/png')); };
          image.onerror = () => fail(new Error('the picture was not drawn'));
          image.src = '${url}';
        })`)) as string;
      } finally {
        win.destroy();
      }
    }, svg);
    const file = path.join(outDir, `${name}.png`);
    await writeFile(file, Buffer.from(png.split(',')[1]!, 'base64'));
    files.set(name, file);
  }
  return files;
}

/** The clip as a project has it. Inserts go under the captions, where the app puts them; one that hides the captions goes over them. */
function build(made: FinishClip, name: string, project: Project, assets: ReadonlyMap<string, string>): Clip {
  const rate = workingFrameRate(project.source!);
  const at = (t: number) => snapToFrame(t, rate);
  const under: Layer[] = [];
  const over: Layer[] = [];
  for (const insert of made.inserts) {
    const start = at(insert.start);
    const timed = {
      id: crypto.randomUUID(), start, end: at(insert.end), motion: DEFAULT_MOTION,
      transform: [{ t: start, value: { ...insert.place, rotation: 0, opacity: 1 }, ease: 'cut' as const }],
    };
    const layer: Layer = 'title' in insert ? { ...timed, kind: 'text', text: insert.title, style: DEFAULT_TEXT_STYLE } : { ...timed, kind: 'image', assetId: assets.get(insert.picture)!, key: null };
    (insert.problem === 'hides_captions' ? over : under).push(layer);
  }
  const start = at(made.start);
  return {
    id: crypto.randomUUID(), name, start, end: at(made.end), evenLoudness: true,
    skips: made.skips.map((s) => ({ start: at(s.start), end: at(s.end) })),
    layers: [defaultVideoLayer(start), ...under, ...(made.captions ? [newCaptionLayer(start, DEFAULT_CAPTION_STYLE)] : []), ...over],
  };
}

const THUMB = { width: 135, height: 240, shrink: 8 };
type Preview = typeof globalThis & { __rezzoPreview?: { readRow(y: number): number[] } };

/** What the preview shows, small and grey, once a few of its rows have stopped changing. */
async function previewNow(page: Page): Promise<number[]> {
  const glance = () =>
    page.evaluate(() => {
      const { readRow } = (globalThis as Preview).__rezzoPreview!;
      return [200, 600, 700, 1000, 1300, 1380, 1500, 1700].map((y) => readRow(y).join()).join();
    });
  let last = await glance();
  for (let tries = 0, same = 0; same < 2; tries++) {
    if (tries > 60) throw new Error('the preview never settled');
    await page.waitForTimeout(30);
    const next = await glance();
    same = next === last ? same + 1 : 0;
    last = next;
  }
  return page.evaluate(({ width, height, shrink }) => {
      const { readRow } = (globalThis as Preview).__rezzoPreview!;
      const grey = new Array<number>(width * height).fill(0);
      for (let y = 0; y < height * shrink; y++) {
        const row = readRow(y);
        for (let x = 0; x < width * shrink; x++) {
          const i = Math.floor(y / shrink) * width + Math.floor(x / shrink);
          grey[i]! += (0.2126 * row[x * 4]! + 0.7152 * row[x * 4 + 1]! + 0.0722 * row[x * 4 + 2]!) / (shrink * shrink);
        }
      }
      return grey.map(Math.round);
    }, THUMB);
}

const difference = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
};

/**
 * Steps the open clip to both sides of every edge (an insert's start and end,
 * a cut) and finds the exported frame that looks most like it, among the ones
 * around where it should be. At an edge a frame's difference shows.
 */
async function compare(page: Page, clip: Clip, name: string, file: string, rate: number): Promise<ParityRow[]> {
  const raw = await ffmpeg(['-i', file, '-vf', `scale=${THUMB.width}:${THUMB.height}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1']);
  const size = THUMB.width * THUMB.height;
  const first = Math.round(clip.start * rate);
  const last = Math.round(clip.end * rate) - 1;
  const cut = (n: number) => clip.skips.some((s) => n / rate >= s.start - 1e-6 && n / rate < s.end - 1e-6);
  const edges = [...clip.layers.flatMap((l) => ('start' in l ? [l.start, l.end] : [])), ...clip.skips.flatMap((s) => [s.start, s.end])];
  const wanted = [...new Set(edges.flatMap((t) => [Math.round(t * rate) - 1, Math.round(t * rate)]))].filter((n) => n >= first && n <= last && !cut(n)).sort((a, b) => a - b);
  const rows: ParityRow[] = [];
  let at = first;
  for (const n of wanted) {
    for (; at + rate <= n; at += rate) await page.keyboard.press('Shift+ArrowRight');
    for (; at < n; at++) await page.keyboard.press('ArrowRight');
    const seen = await previewNow(page);
    const expected = Math.round(outputTime(clip, n / rate) * rate);
    const near = Array.from({ length: 7 }, (_, i) => expected - 3 + i).filter((i) => i >= 0 && (i + 1) * size <= raw.length);
    const scored = near.map((i) => ({ i, off: difference(seen, raw.subarray(i * size, (i + 1) * size)) })).sort((a, b) => a.off - b.off);
    rows.push({ clip: name, expected, found: scored[0]!.i, difference: Number(scored[0]!.off.toFixed(2)) });
  }
  return rows;
}

const file = await video();
const [segments, sourceFrames] = [await transcribe(file), await countFrames(file)];
const words = segments.flatMap((s) => s.words);
const work = await mkdtemp(path.join(tmpdir(), 'rezzo-finish-'));
let app: ElectronApplication | undefined;
try {
  let page: Page;
  ({ app, page } = await launchApp(work));
  await answerOpenDialog(app, file);
  await page.getByRole('button', { name: 'New project' }).click();
  const projectFile = path.join(work, 'finish.rezzo');
  await saveAndClose(app, page, projectFile);

  const project = JSON.parse(await readFile(projectFile, 'utf8')) as Project;
  const drawn = await drawPictures(app);
  const assetIds = new Map<string, string>();
  for (const [name, picture] of drawn) {
    const id = crypto.randomUUID();
    assetIds.set(name, id);
    project.assets.push({ id, kind: 'image', path: picture, name: path.basename(picture), size: (await stat(picture)).size, fingerprint: await fingerprint(picture), width: 900, height: 600 });
  }
  project.transcript = { language: 'sr', model: 'large-v3-turbo-q5_0', createdAt: new Date().toISOString(), startShift: -0.1, segments };
  // She speaks ijekavian. Otherwise Rezzo writes the words ekavian once it has told the voices apart, some time after the project opens.
  project.speech = 'asSpoken';
  project.clips = MATERIAL[set].map((made, i) => build(made, `Clip ${i + 1}`, project, assetIds));
  const used = new Set(project.clips.flatMap((c) => c.layers.flatMap((l) => ('assetId' in l ? [l.assetId] : []))));
  project.assets = project.assets.filter((a) => used.has(a.id));
  await writeFile(projectFile, serializeProject(parseProject(JSON.stringify(project))));
  await page.getByRole('button', { name: /finish/ }).click();
  await page.locator('.clip-list li').first().waitFor();

  const rate = fps(workingFrameRate(project.source!));
  const source = project.source!;
  const parity: ParityRow[] = [];
  const assignment: Assignment = { clips: [], source: { file, fps: rate, frames: sourceFrames, width: source.video.width, height: source.video.height } };
  for (const [i, clip] of project.clips.entries()) {
    const result = path.join(outDir, `clip-${i + 1}.mp4`);
    await answerSaveDialog(app, result);
    const row = page.locator('.clip-list li', { hasText: clip.name });
    await row.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('heading', { name: 'Clip exported' }).waitFor({ timeout: 60_000 });
    await page.locator('.export-dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await until(async () => (await page.locator('.export-dialog[open]').count()) === 0);
    assignment.clips.push({
      start: clip.start, end: clip.end, skips: clip.skips,
      words: words.filter((w) => w.end >= clip.start && w.start < clip.end).map(({ text, start, end }) => ({ text, start, end })),
      result: { file: result, fps: rate, frames: Math.round(keptLength(clip) * rate), width: 1080, height: 1920 },
      inserts: MATERIAL[set][i]!.inserts.map((insert) => ({
        id: insert.id, kind: 'title' in insert ? 'title' : 'picture',
        start: outputTime(clip, snapToFrame(insert.start, workingFrameRate(source))), end: outputTime(clip, snapToFrame(insert.end, workingFrameRate(source))),
      })),
    });
    await row.getByRole('button', { name: clip.name }).click();
    await analysisDone(page);
    parity.push(...(await compare(page, clip, clip.name, result, rate)));
    await page.keyboard.press('Escape');
  }
  await Promise.all([saveJson(path.join(outDir, 'assignment.json'), assignment), saveJson(path.join(outDir, 'parity.json'), parity)]);
  console.table(parity);
  const apart = Math.max(...parity.map((r) => Math.abs(r.found - r.expected)));
  console.log(`${parity.length} moments, at most ${apart} frames and ${Math.max(...parity.map((r) => r.difference))} levels apart`);
  if (!sameFrames(parity)) process.exitCode = 1;
} finally {
  await stopApp(app);
  await removeDir(work);
}
