/**
 * Reading and writing .rezzo files, the recent-projects list, and recovery
 * copies of unsaved work.
 */
import { app, dialog, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { OpenResult, RecentProject, RecoveredProject, SaveResult } from '../shared/api.ts';
import { parseProject, PROJECT_EXTENSION, ProjectFormatError, projectSchema, serializeProject, type Project } from '../shared/project.ts';
import { translate } from '../shared/translate.ts';
import { safeFileName, writeFileAtomic } from '../node/files.ts';
import { hasExtensionOf } from '../shared/assets.ts';
import { errorText, log } from './log.ts';
import { isKnownAsset, isKnownSource, rememberAsset, rememberSource } from './media-protocol.ts';
import { getSettings } from './settings.ts';

const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
const recoveryDir = () => path.join(app.getPath('userData'), 'recovery');
const RECENT_LIMIT = 10;

async function filters() {
  const { uiLanguage } = await getSettings();
  return [{ name: translate(uiLanguage, 'files.project'), extensions: [PROJECT_EXTENSION] }];
}

/** One key per file, however its path is spelled. The page compares the full paths it gets from here the same way (recovery.ts). */
const fileKey = (file: string) => path.resolve(file).toLowerCase();

/**
 * The project files the page may open or save over: the ones the user
 * picked in a dialog, and the ones the app itself wrote or lists (recent
 * projects, the file a recovery copy belongs to). The page is sandboxed so
 * that it can't read or write files of its own choosing; without this list
 * "open this path" and "save to that path" would let it.
 */
const granted = new Set<string>();

function grant(file: string): void {
  granted.add(fileKey(file));
}

async function isGranted(file: string): Promise<boolean> {
  return granted.has(fileKey(file)) || (await readRecent()).some((r) => fileKey(r.path) === fileKey(file));
}

/** Files named in a project the main process read itself. They may be saved again, whether or not they can be read. */
const listed = new Set<string>();

/**
 * Lets the page play the source and read the layers' files of a project
 * the main process read itself. A layer's file has to be named like one of
 * its kind, as every file added through the app is.
 */
function rememberFiles(project: Project): void {
  if (project.source) {
    rememberSource(project.source.path);
    listed.add(fileKey(project.source.path));
  }
  for (const asset of project.assets) {
    if (hasExtensionOf(asset.kind, asset.path)) rememberAsset(asset.path);
    listed.add(fileKey(asset.path));
  }
}

/**
 * A project the page hands over to be written may only name files the app
 * gave it: picked in a dialog, imported, or named in a project the main
 * process opened. Otherwise the page could write a project naming any file
 * on the disk, open it again and be let to read that file.
 */
function assertOwnFiles(project: Project): void {
  const strange = [
    ...(project.source && !isKnownSource(project.source.path) ? [project.source.path] : []),
    ...project.assets.filter((a) => !isKnownAsset(a.path)).map((a) => a.path),
  ].filter((file) => !listed.has(fileKey(file)));
  if (strange.length > 0) throw new Error(`The project names files the app never opened: ${strange.join(', ')}`);
}

export async function chooseProjectToOpen(win: BrowserWindow): Promise<string | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: await filters(),
  });
  const file = canceled ? null : (filePaths[0] ?? null);
  if (file) grant(file);
  return file;
}

export async function chooseWhereToSave(win: BrowserWindow, suggestedName: string, nextTo?: string): Promise<string | null> {
  const name = safeFileName(suggestedName, PROJECT_EXTENSION, 'project');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: nextTo ? path.join(path.dirname(nextTo), name) : name,
    filters: await filters(),
  });
  if (canceled || !filePath) return null;
  grant(filePath);
  return filePath;
}

/** Projects being written now, by file. */
const saving = new Map<string, Promise<unknown>>();

export async function openProject(file: string): Promise<OpenResult> {
  if (!(await isGranted(file))) throw new Error('Not a project file the user chose');
  // Being saved, it's about to change, and what's there now would be shown as what's saved.
  for (let write; (write = saving.get(fileKey(file))); ) await write.catch(() => undefined);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    const error = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable';
    return { ok: false, path: file, error };
  }
  try {
    const project = parseProject(text);
    rememberFiles(project);
    await remember(file, project.name);
    return { ok: true, path: path.resolve(file), project };
  } catch (e) {
    if (e instanceof ProjectFormatError) return { ok: false, path: file, error: e.code };
    throw e;
  }
}

export async function saveProject(project: unknown, file: string, previous: string | null = file): Promise<SaveResult> {
  const key = fileKey(file);
  const work = writeProject(project, file, previous);
  saving.set(key, work);
  try {
    return await work;
  } finally {
    if (saving.get(key) === work) saving.delete(key);
  }
}

/** Resolves once no project is being written, whether or not that went well. */
export async function savesWritten(): Promise<void> {
  while (saving.size > 0) await Promise.allSettled(saving.values());
}

async function writeProject(project: unknown, file: string, previous: string | null): Promise<SaveResult> {
  if (path.extname(file).toLowerCase() !== `.${PROJECT_EXTENSION}`) {
    return { ok: false, error: 'write-failed', detail: `not a .${PROJECT_EXTENSION} file` };
  }
  if (!(await isGranted(file))) throw new Error('Not a project file the user chose');
  const valid = projectSchema.parse(project);
  assertOwnFiles(valid);
  try {
    await writeFileAtomic(file, serializeProject(valid));
  } catch (e) {
    return { ok: false, error: 'write-failed', detail: String(e) };
  }
  await remember(file, valid.name);
  try {
    await discardRecovery(valid.id, previous);
  } catch (e) {
    // The project is in its file all the same, and the page has to know that. It asks for the copy to go until it does (recovery.ts).
    log('warn', 'recovery', `couldn't remove the copy of a saved project: ${errorText(e)}`);
  }
  return { ok: true, path: path.resolve(file) };
}

const recentSchema = z.array(z.object({ path: z.string(), name: z.string(), openedAt: z.string() }));

async function readRecent(): Promise<z.infer<typeof recentSchema>> {
  try {
    return recentSchema.parse(JSON.parse(await readFile(recentFile(), 'utf8')));
  } catch {
    return [];
  }
}

/**
 * Puts a project at the top of the recent list. It has been opened or saved
 * by now, so a list that can't be written goes to the log and doesn't make
 * that look failed.
 */
async function remember(file: string, name: string): Promise<void> {
  const others = (await readRecent()).filter((r) => path.resolve(r.path) !== path.resolve(file));
  const list = [{ path: file, name, openedAt: new Date().toISOString() }, ...others].slice(0, RECENT_LIMIT);
  try {
    await writeFileAtomic(recentFile(), JSON.stringify(list, null, 2));
  } catch (e) {
    log('warn', 'recent projects', `couldn't save the list: ${errorText(e)}`);
  }
}

export async function recentProjects(): Promise<RecentProject[]> {
  return readRecent();
}

const recoverySchema = z.object({
  filePath: z.string().nullable(),
  /** Set by versions that only write a copy for a file the user chose. */
  pathChecked: z.boolean().optional(),
  savedAt: z.string(),
  project: z.unknown(),
});

// Save As and copies made outside Rezzo can share a project id. Keep their recovery slots separate.
function recoveryFile(id: string, filePath: string | null): string {
  const slot = filePath === null ? 'unsaved' : createHash('sha256').update(fileKey(filePath)).digest('hex');
  return path.join(recoveryDir(), `${id}.${slot}.json`);
}

// Copies from before paths were checked still restore as never saved.
const checkedPath = (copy: z.infer<typeof recoverySchema>) => copy.pathChecked ? copy.filePath : null;

/** Keeps a copy of unsaved work so a crash doesn't lose it. */
export async function autosave(project: unknown, filePath: string | null): Promise<void> {
  const valid = projectSchema.parse(project);
  // A recovery copy is opened again like a project, and is later saved to the file it names.
  assertOwnFiles(valid);
  if (filePath !== null && !(await isGranted(filePath))) throw new Error('Not a project file the user chose');
  await mkdir(recoveryDir(), { recursive: true });
  const copy: z.infer<typeof recoverySchema> = { filePath, pathChecked: true, savedAt: new Date().toISOString(), project: valid };
  await writeFileAtomic(recoveryFile(valid.id, filePath), JSON.stringify(copy));
}

export async function discardRecovery(id: string, filePath: string | null): Promise<void> {
  if (!z.uuid().safeParse(id).success || (filePath !== null && typeof filePath !== 'string')) return;
  const file = recoveryFile(id, filePath);
  await rm(file, { force: true });
  // Older versions used just the id. Only remove an old copy if it belongs to this file.
  const legacy = path.join(recoveryDir(), `${id}.json`);
  let copy: z.infer<typeof recoverySchema>;
  try {
    copy = recoverySchema.parse(JSON.parse(await readFile(legacy, 'utf8')));
  } catch {
    return;
  }
  if (recoveryFile(id, checkedPath(copy)) === file) await rm(legacy, { force: true });
}

/** Unsaved work left behind by a crash. Damaged copies are skipped. */
export async function recoveredProjects(): Promise<RecoveredProject[]> {
  let names: string[];
  try {
    names = await readdir(recoveryDir());
  } catch {
    return [];
  }
  const found = new Map<string, RecoveredProject>();
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    try {
      const copy = recoverySchema.parse(JSON.parse(await readFile(path.join(recoveryDir(), name), 'utf8')));
      // Through the upgrades: a copy from before an update is still someone's work.
      const project = parseProject(JSON.stringify(copy.project));
      rememberFiles(project);
      const checked = checkedPath(copy);
      const filePath = checked && path.resolve(checked);
      if (filePath) grant(filePath);
      // A restored legacy copy may since have been autosaved under its new name.
      const key = recoveryFile(project.id, filePath);
      const previous = found.get(key);
      if (!previous || previous.savedAt < copy.savedAt) found.set(key, { filePath, savedAt: copy.savedAt, project });
    } catch {
      // A half-written copy, or one from a newer version; nothing to offer.
    }
  }
  return [...found.values()].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

