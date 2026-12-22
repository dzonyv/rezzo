/**
 * Recovery copies: while the open project has unsaved changes, a copy of it
 * is written every so often, so a crash doesn't lose the work.
 */
import type { Project } from '../../../shared/project.ts';

export const AUTOSAVE_MS = 30_000;

interface Copy {
  project: Project;
  filePath: string | null;
}

/** The main process keeps one copy per project and path. */
const slot = (copy: Copy): string => JSON.stringify([copy.project.id, copy.filePath]);

export interface RecoveryCopies {
  /** The project to copy and where it was last saved, or null when there is nothing unsaved. */
  unsaved(): Copy | null;
  write(project: Project, filePath: string | null): Promise<unknown>;
  /** Removes a project's copy. */
  discard(projectId: string, filePath: string | null): Promise<unknown>;
  /** Called when a project's copy couldn't be written, once until one is written again. */
  onFailing(detail: string): void;
}

/**
 * Starts writing recovery copies; `stop` ends it. A copy that couldn't be
 * written is tried again on the next round, without waiting for another
 * edit. `check` starts a round right away: for when nothing is unsaved any
 * more (undo went back to the saved project), so the copy goes before the
 * window can be closed and isn't offered as lost work next time.
 */
export function startRecoveryCopies({ unsaved, write, discard, onFailing }: RecoveryCopies, everyMs = AUTOSAVE_MS): { stop(): void; check(): void } {
  let written: Copy | null = null;
  /** Copies to be removed that are still there, by the file they're kept as. */
  const unwanted = new Map<string, Copy>();
  let writing = false;
  /** The project whose user has been told its copies fail. */
  let toldAbout: string | null = null;
  /** Removes a copy this run wrote (one left by a crash is still to be offered). If another program holds it open, each round tries again. */
  const remove = (copy: Copy) => {
    unwanted.set(slot(copy), copy);
    discard(copy.project.id, copy.filePath).then(
      () => {
        if (unwanted.get(slot(copy)) === copy) unwanted.delete(slot(copy));
      },
      () => undefined,
    );
  };
  const check = () => {
    const now = unsaved();
    if (!now && written && !writing) {
      unwanted.set(slot(written), written);
      written = null;
    }
    // Unsaved work for the same file again: its copy is about to be written over, not removed.
    if (now) unwanted.delete(slot(now));
    for (const copy of [...unwanted.values()]) remove(copy);
    if (!now || (now.project === written?.project && now.filePath === written.filePath) || writing) return;
    const { id } = now.project;
    writing = true;
    write(now.project, now.filePath)
      .then(() => {
        written = now;
        if (toldAbout === id) toldAbout = null;
        // Saved, undone or closed while the copy was being written: the copy came after its clean-up, and would be offered as lost work.
        const current = unsaved();
        if (current?.project.id === id && current.filePath === now.filePath) return;
        written = null;
        remove(now);
      })
      .catch((e: unknown) => {
        if (toldAbout !== id) onFailing(e instanceof Error ? e.message : String(e));
        toldAbout = id;
      })
      .finally(() => (writing = false));
  };
  const timer = setInterval(check, everyMs);
  return { stop: () => clearInterval(timer), check };
}
