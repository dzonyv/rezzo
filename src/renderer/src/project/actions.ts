/**
 * What the menu-level commands do: new, open, save, close. Each one checks
 * for unsaved work where it would otherwise be lost, and only after the
 * user has picked a file, so cancelling a dialog changes nothing.
 */
import i18n from 'i18next';
import { newProject, type Project } from '../../../shared/project.ts';
import { baseName } from '../format.ts';
import { cancelExport, isExporting } from '../export/state.ts';
import { askConfirm, askUnsaved, notify } from '../ui/prompts.ts';
import { copiesDone, pauseCopies } from './recovery.ts';
import { isDirty, projectStore } from './store.ts';
import { cancelTranscription } from './transcription.ts';

const api = () => window.rezzo;

/**
 * Wraps a command so a failure nobody planned for (a crashed worker, a
 * missing tool) shows up as a notice instead of disappearing.
 */
function command<A extends unknown[], R>(fn: (...args: A) => Promise<R>, fallback: R): (...args: A) => Promise<R> {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      notify('error', i18n.t('errors.unexpected', { detail: e instanceof Error ? e.message : String(e) }));
      return fallback;
    }
  };
}

/** A field that applies its value when left (the word being corrected) does so now, before anyone looks at the project. */
function commitActiveField(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/**
 * Stops a running export if the user agrees, makes sure unsaved work is
 * saved or deliberately dropped, then stops anything still running for the
 * project and calls `leave`, which opens another one or closes this one.
 * Returns false if the user cancelled. `quitting` when the app ends with it,
 * which would cut off a save that is still running.
 */
export const settleUnsaved = command(async (leave: () => unknown, quitting = false): Promise<boolean> => {
  commitActiveField();
  if (isExporting()) {
    const stop = await askConfirm({
      title: i18n.t('export.running.title'),
      body: i18n.t('export.running.body'),
      confirm: i18n.t('export.running.stop'),
      cancel: i18n.t('export.running.keep'),
    });
    if (!stop) return false;
    await cancelExport();
  }
  const { opened } = projectStore.getState();
  while (true) {
    let state = projectStore.getState();
    if (state.opened === opened && !isDirty(state)) {
      // Undo can lead back to what the file had before a save that's still being written, and then
      // the file is about to change. With unsaved work there's a question to ask either way.
      // An autosave may be running too, of work that has been undone since: its copy has to go before the window does.
      let last: Promise<unknown>;
      do {
        await savesDone();
        last = saving;
        await copiesDone();
        // Another save may have been started during that wait.
      } while (last !== saving);
      commitActiveField();
      state = projectStore.getState();
    }
    if (state.opened !== opened) return false;
    if (!state.project || !isDirty(state)) break;
    const answer = await askUnsaved(state.project.name);
    if (answer === 'cancel' || projectStore.getState().opened !== opened) return false;
    if (answer === 'discard') {
      // No new copies until the project is gone, or stays after all.
      const resumeCopies = pauseCopies();
      const last = saving;
      try {
        // A copy still being written would turn up after this one is removed.
        await copiesDone();
        await api().invoke('project:discard-recovery', state.project.id, state.filePath);
        // A save that was running before the answer goes on without the project, but not without the app.
        if (quitting) await savesDone();
        // Saved after all while this waited.
        const savedAfterAll = saving !== last;
        if (savedAfterAll) await savesDone();
        // Last, as a word can be typed during any of these waits.
        commitActiveField();
        const now = projectStore.getState();
        if (now.opened !== opened) return false;
        // The answer was about the work there was then. If there's more by now, it's asked again.
        if (savedAfterAll || now.project !== state.project) continue;
        cancelTranscription();
        await leave();
        return true;
      } finally {
        resumeCopies();
      }
    }
    // A transcription or another edit may have landed while the snapshot was being saved.
    if (!(await save(false))) return false;
  }
  cancelTranscription();
  await leave();
  return true;
}, false);

/**
 * Goes up with every command that opens or closes a project. Reading a file
 * can take a while; if there's been a newer command by then, that one counts.
 */
let leaving = 0;

/** Starts a project from a video: `file`, or one the user picks. */
export const createProject = command(async (file: string | null = null): Promise<void> => {
  const chosen = file ?? (await api().invoke('episode:choose'));
  if (!chosen) return;
  const mine = ++leaving;
  const result = await api().invoke('episode:import', chosen);
  if (leaving !== mine) return;
  if (!result.ok) {
    notify('error', i18n.t(`errors.import.${result.error}`, { path: chosen }));
    return;
  }
  await settleUnsaved(() => projectStore.getState().load({ ...newProject(baseName(chosen)), source: result.source }, null));
}, undefined);

/** Points the project at its source video after the file has moved. */
export const locateSource = command(async (): Promise<boolean> => {
  const source = projectStore.getState().project?.source;
  if (!source) return false;
  const result = await api().invoke('episode:locate', source);
  if (!result) return false;
  if (!result.ok) {
    notify(
      'error',
      result.error === 'different-file'
        ? i18n.t('errors.locate.different')
        : i18n.t(`errors.import.${result.error}`, { path: source.path }),
    );
    return false;
  }
  // Moving the file isn't an edit to undo.
  projectStore.getState().replace((d) => void (d.source = result.source));
  return true;
}, false);

/** Opens `path`, or one the user picks. */
export const openProject = command(async (path: string | null = null): Promise<void> => {
  const chosen = path ?? (await api().invoke('project:choose'));
  if (!chosen) return;
  // Read before asking about unsaved work, so a file that can't be opened costs nothing.
  const mine = ++leaving;
  let steps = 0;
  const read = () => {
    steps = saveSteps;
    return api().invoke('project:open', chosen);
  };
  let result = await read();
  if (leaving !== mine) return;
  if (!result.ok) {
    notify('error', i18n.t(`errors.open.${result.error}`, { path: result.path }));
    return;
  }
  await settleUnsaved(async () => {
    const settled = projectStore.getState();
    // Something was saved since the file was read, or, after "Don't save", still is being saved. If that's this
    // very file, what was read is the old version. The main process reads a file only once it's done writing it.
    if (saveSteps !== steps || isSaving()) {
      do result = await read();
      while (saveSteps !== steps);
      // That takes time too. Leave any newer work in the editor.
      if (projectStore.getState().opened !== settled.opened) return;
      commitActiveField();
      if (projectStore.getState().project !== settled.project) return;
    }
    if (result.ok) projectStore.getState().load(result.project, result.path);
    else notify('error', i18n.t(`errors.open.${result.error}`, { path: result.path }));
  });
}, undefined);

/** Continues with work rescued from a crash. It stays unsaved until saved. */
export const restoreProject = command(async (project: Project, filePath: string | null): Promise<void> => {
  leaving++;
  await settleUnsaved(() => {
    projectStore.getState().load(project, null);
    if (filePath) projectStore.setState({ filePath });
  });
}, undefined);

/** Saves; `saveAs` (or a project never saved) asks where. Returns true when saved. */
export const save = command((saveAs: boolean): Promise<boolean> => {
  // One save at a time: the second waits and then saves the project as it is by then.
  const { opened } = projectStore.getState();
  const mine = saving.then(() => saveNow(saveAs, opened));
  saving = mine.catch(() => undefined);
  return mine;
}, false);

let saving: Promise<unknown> = Promise.resolve();
/** Goes up when a save starts and when it ends. Only one runs at a time, so it's odd while one does. */
let saveSteps = 0;
const isSaving = (): boolean => saveSteps % 2 === 1;

/** Resolves once no save is running or waiting its turn. */
async function savesDone(): Promise<void> {
  let last: Promise<unknown>;
  do {
    last = saving;
    await last;
  } while (last !== saving);
}

/** `asked` is the project (its `opened`) the save was asked for. */
async function saveNow(saveAs: boolean, asked: number): Promise<boolean> {
  // Another project was opened while this waited its turn. Nobody asked to save that one.
  if (projectStore.getState().opened !== asked) return false;
  commitActiveField();
  const { project, filePath, opened } = projectStore.getState();
  if (!project) return false;
  projectStore.getState().endGesture();
  saveSteps++;
  const result = await api().invoke('project:save', project, filePath, saveAs).finally(() => saveSteps++);
  if (!result) return false;
  if (!result.ok) {
    notify('error', i18n.t('errors.save', { detail: result.detail }));
    return false;
  }
  // Another project may have been opened while this one was being written; the file isn't that one's.
  if (projectStore.getState().opened === opened) projectStore.getState().markSaved(project, result.path);
  projectStore.getState().noteSave(project, filePath);
  return true;
}

export const closeProject = command(async (): Promise<void> => {
  leaving++;
  await settleUnsaved(() => projectStore.getState().close());
}, undefined);

/** The window's close button: settle unsaved work, then let the window go. */
export const closeWindow = command(async (): Promise<void> => {
  leaving++;
  await settleUnsaved(async () => {
    // Stays paused once the window is on its way out.
    const resumeCopies = pauseCopies();
    try {
      await api().invoke('app:close');
    } catch (e) {
      resumeCopies();
      throw e;
    }
  }, true);
}, undefined);
