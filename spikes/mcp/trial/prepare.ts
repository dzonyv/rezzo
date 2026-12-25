/**
 * Freezes an episode for the trial. The project is only read.
 *
 *   node mcp/trial/prepare.ts a <project.rezzo> [--subject "fudbal"] [--no-voices]
 *   node mcp/trial/prepare.ts dry --session TQCRdmbRqfU     # the public session from the suggestions spike
 *
 * Voices come from the app's cache, with the user's corrections, as the app's
 * own suggestions get them, and only if they were made from this transcript.
 */
import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tool } from '../../../src/node/tools/manifest.ts';
import { parseProject } from '../../../src/shared/project.ts';
import { voicedWords } from '../../../src/shared/suggest.ts';
import { episodeVoicesSchema, heardVoices, piecesOf, VOICES_VERSION } from '../../../src/shared/voices.ts';
import { fingerprint } from '../../../src/workers/media/fingerprint.ts';
import { suggestDir, transcriptFile, type SpikeTranscript } from '../../suggest/common.ts';
import { episodeDir, loadEpisode, saveEpisode, type Episode } from './episode.ts';
import { alone } from './lock.ts';
import { EPISODES } from './rules.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { subject: { type: 'string' }, session: { type: 'string' }, 'no-voices': { type: 'boolean', default: false } },
});
const [name, projectFile] = positionals;
if (!name || Boolean(projectFile) === Boolean(values.session)) throw new Error('usage: node mcp/trial/prepare.ts <name> <project.rezzo> | --session <id>');
const dir = episodeDir(name);

type Material = Omit<Episode, 'name' | 'subject'>;

async function fromProject(file: string): Promise<Material> {
  const project = parseProject(await readFile(file, 'utf8'));
  const { source, transcript } = project;
  if (!source || !transcript) throw new Error('This project has no transcript');
  if ((await fingerprint(source.path)) !== source.fingerprint) throw new Error('The video at that path isn\'t the one the project was made from');
  const words = transcript.segments.flatMap((s) => s.words);
  if (values['no-voices']) return { seconds: source.duration, words: voicedWords(words, null), source: source.path, fingerprint: source.fingerprint };

  const cache = path.join(process.env.LOCALAPPDATA ?? '', 'Rezzo', 'cache', source.fingerprint, `voices.v${VOICES_VERSION}.json`);
  const found = episodeVoicesSchema.safeParse(await readFile(cache, 'utf8').then((text) => JSON.parse(text) as unknown, () => null));
  // The key src/workers/media/voices.ts gives them: the pieces, the model and the number of people.
  const model = path.basename(new URL(tool('voice-embeddings').url).pathname);
  const key = createHash('sha256').update(JSON.stringify(piecesOf(words))).update(model).update(String(project.voices.count)).digest('hex');
  if (!found.success || found.data.key !== key) throw new Error('The voices aren\'t there or are out of date. Open the project in Rezzo and let it find them, or pass --no-voices');
  return { seconds: source.duration, words: voicedWords(words, heardVoices(found.data, project.voices.edits).turns), source: source.path, fingerprint: source.fingerprint };
}

async function fromSession(id: string): Promise<Material> {
  const { seconds, words } = JSON.parse(await readFile(transcriptFile(id), 'utf8')) as SpikeTranscript;
  const source = path.join(suggestDir, id, 'audio-16k.wav');
  return {
    seconds,
    words: words.map((w) => ({ text: w.text, start: w.start, end: w.end, voice: w.voice < 0 ? null : w.voice })),
    source,
    fingerprint: await fingerprint(source),
  };
}

await alone([name], async () => {
  // A second go would change the material under runs that were already made.
  if (await access(path.join(dir, 'episode.json')).then(() => true, () => false)) throw new Error(`${dir} is there already`);
  const episode: Episode = { name, subject: values.subject ?? null, ...(projectFile ? await fromProject(projectFile) : await fromSession(values.session!)) };
  // One episode under two names would count twice.
  for (const other of (EPISODES as readonly string[]).includes(name) ? EPISODES : []) {
    const same = await loadEpisode(other).then((e) => e.fingerprint === episode.fingerprint, () => false);
    if (same) throw new Error(`That's the same video as "${other}"`);
  }
  // Whisper can end the last word a little after the file does.
  episode.words = episode.words.filter((w) => w.start < episode.seconds).map((w) => ({ ...w, end: Math.min(w.end, episode.seconds) }));
  await saveEpisode(episode);
  console.log(`${dir}: ${(episode.seconds / 60).toFixed(0)} min, ${episode.words.length} words, ${new Set(episode.words.map((w) => w.voice)).size} voices`);
});
