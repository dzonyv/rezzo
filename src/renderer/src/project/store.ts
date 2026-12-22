/**
 * The open project, for React. Wraps History in a Zustand store so
 * components re-render when the document or the undo state changes.
 */
import type { Draft } from 'immer';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type en from '../../../shared/locales/en.json';
import type { Project } from '../../../shared/project.ts';
import { History } from './history.ts';

/** Undo step labels are translation keys under "history". */
export type EditLabel = `history.${keyof typeof en.history}`;

export interface ProjectState {
  project: Project | null;
  /** Where the project was last saved or opened from; null until first saved. */
  filePath: string | null;
  /** The document as last saved. After undo the open one can be equal to it without being the same object; see `unsaved`. */
  saved: Project | null;
  /** The open document isn't the one in the file, or has no file yet. */
  unsaved: boolean;
  /** Goes up each time a project is opened or closed, so work that was started for one can tell it has been replaced. */
  opened: number;
  /** Goes up each time a save finishes. `saved` can't tell: saving the version already in the file leaves it as it was. */
  saves: number;
  undoLabel: EditLabel | undefined;
  redoLabel: EditLabel | undefined;
}

export interface ProjectActions {
  /** Starts working on a project; `filePath` is null for a new, unsaved one. */
  load(project: Project, filePath: string | null): void;
  close(): void;
  edit(label: EditLabel, recipe: (draft: Draft<Project>) => void): void;
  /** A change that can't be undone (e.g. a finished transcription); clears undo. */
  replace(recipe: (draft: Draft<Project>) => void): void;
  beginGesture(label: EditLabel): void;
  endGesture(): void;
  undo(): void;
  redo(): void;
  markSaved(project: Project, filePath: string): void;
}

export type ProjectStore = ReturnType<typeof createProjectStore>;

export function createProjectStore() {
  let history: History<Project> | undefined;

  return createStore<ProjectState & ProjectActions>()((set, get) => {
    const sync = (more: Partial<ProjectState> = {}) =>
      set({
        ...more,
        project: history?.state ?? null,
        unsaved: history !== undefined && !history.isSaved,
        undoLabel: history?.undoLabel as EditLabel | undefined,
        redoLabel: history?.redoLabel as EditLabel | undefined,
      });

    return {
      project: null,
      filePath: null,
      saved: null,
      unsaved: false,
      opened: 0,
      saves: 0,
      undoLabel: undefined,
      redoLabel: undefined,

      load(project, filePath) {
        history = new History(project);
        if (filePath) history.markSaved(project);
        sync({ filePath, saved: filePath ? project : null, opened: get().opened + 1 });
      },
      close() {
        history = undefined;
        sync({ filePath: null, saved: null, opened: get().opened + 1 });
      },
      edit(label, recipe) {
        history?.edit(label, recipe);
        sync();
      },
      replace(recipe) {
        if (!history) return;
        history.edit('replace', recipe);
        history.reset(history.state);
        sync();
      },
      beginGesture(label) {
        history?.beginGesture(label);
        sync();
      },
      endGesture() {
        history?.endGesture();
        sync();
      },
      undo() {
        history?.undo();
        sync();
      },
      redo() {
        history?.redo();
        sync();
      },
      markSaved(project, filePath) {
        history?.markSaved(project);
        sync({ saved: project, filePath, saves: get().saves + 1 });
      },
    };
  });
}

/** The app's one project store. */
export const projectStore = createProjectStore();

export function useProject<T>(select: (state: ProjectState & ProjectActions) => T): T {
  return useStore(projectStore, select);
}

export const isDirty = (s: ProjectState): boolean => s.unsaved;
