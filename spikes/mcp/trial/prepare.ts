/**
 * Freezes an episode for the trial. The project is only read.
 *
 *   node mcp/trial/prepare.ts a <project.rezzo> [--subject "fudbal"]
 *   node mcp/trial/prepare.ts dry --session TQCRdmbRqfU     # the public session from the suggestions spike
 *
 * Voices come from the app's cache, with the user's corrections, as the app's
 * own suggestions get them. Without them every method goes without.
 */
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseProject } from '../../../src/shared/project.ts';
import { voicedWords } from '../../../src/shared/suggest.ts';
import { episodeVoicesSchema, heardVoices, VOICES_VERSION, type VoiceTurn } from '../../../src/shared/voices.ts';
import { suggestDir, transcriptFile, type SpikeTranscript } from '../../suggest/common.ts';
import { episodeDir, saveEpisode, type Episode } from './episode.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { subject: { type: 'string' }, session: { type: 'string' } } });
const [name, projectFile] = positionals;
if (!name || Boolean(projectFile) === Boolean(values.session)) throw new Error('usage: node mcp/trial/prepare.ts <name> <project.rezzo> | --session <id>');
const dir = episodeDir(name);
// A second go would change the material under runs that were already made.
if (await access(path.join(dir, 'episode.json')).then(() => true, () => false)) throw new Error(`${dir} is there already`);

async function fromProject(file: string): Promise<Omit<Episode, 'name' | 'subject'>> {
  const project = parseProject(await readFile(file, 'utf8'));
  if (!project.source || !project.transcript) throw new Error('This project has no transcript');
  await access(project.source.path);
  const cache = path.join(process.env.LOCALAPPDATA ?? '', 'Rezzo', 'cache', project.source.fingerprint, `voices.v${VOICES_VERSION}.json`);
  const found = episodeVoicesSchema.safeParse(await readFile(cache, 'utf8').then((text) => JSON.parse(text) as unknown, () => null));
  const turns: VoiceTurn[] | null = found.success ? heardVoices(found.data, project.voices.edits).turns : null;
  console.log(turns ? 'voices from the app' : 'no voices for this episode: every method runs without them');
  return { seconds: project.source.duration, words: voicedWords(project.transcript.segments.flatMap((s) => s.words), turns), source: project.source.path };
}

async function fromSession(id: string): Promise<Omit<Episode, 'name' | 'subject'>> {
  const { seconds, words } = JSON.parse(await readFile(transcriptFile(id), 'utf8')) as SpikeTranscript;
  return {
    seconds,
    words: words.map((w) => ({ text: w.text, start: w.start, end: w.end, voice: w.voice < 0 ? null : w.voice })),
    source: path.join(suggestDir, id, 'audio-16k.wav'),
  };
}

const episode: Episode = { name, subject: values.subject ?? null, ...(projectFile ? await fromProject(projectFile) : await fromSession(values.session!)) };
await saveEpisode(episode);
console.log(`${dir}: ${(episode.seconds / 60).toFixed(0)} min, ${episode.words.length} words`);
