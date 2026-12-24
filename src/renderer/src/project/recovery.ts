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

/**
 * The main process keeps one copy per project and file. Windows doesn't
 * tell capitals apart, so two spellings of a path are one file, as in
 * `fileKey` there; the paths it hands the page are already full ones.
 */
const slot = (copy: Copy): string => JSON.stringify([copy.project.id, copy.filePath?.toLowerCase() ?? null]);

export interface RecoveryCopies {
  /** The project to copy and where it was last saved, or null when there is nothing unsaved. */
  unsaved(): Copy | null;
  write(project: Project, filePath: string | null): Promise<unknown>;
  /** Removes a project's copy. */
  discard(projectId: string, filePath: string | null): Promise<unknown>;
  /** Called when a project's copy couldn't be written, once until one is written again. */
  onFailing(detail: string): void;
}

/** Copies being written or removed right now. None of these promises rejects. */
const running = new Set<Promise<void>>();
function track(work: Promise<void>): void {
  running.add(work);
  void work.then(() => running.delete(work));
}

/**
 * Resolves once no copy is being written or removed. The window waits for
 * it before closing: a copy finished after that would have nobody left to
 * remove it. A removal that fails is not waited for again.
 */
export async function copiesDone(): Promise<void> {
  while (running.size > 0) await Promise.all(running);
}

/** Pauses what startRecoveryCopies() has started, each until the function it returns is called. */
const pausing = new Set<() => () => void>();

/**
 * For dropping unsaved work: until the returned function is called, it
 * counts as nothing unsaved. Its copy goes, and no round writes a new one.
 */
export function pauseCopies(): () => void {
  const resume = [...pausing].map((pause) => pause());
  return () => resume.forEach((f) => f());
}

/**
 * Starts writing recovery copies; `stop` ends it. A copy that couldn't be
 * written is tried again on the next round, without waiting for another
 * edit. `check` starts a round right away: for when nothing is unsaved any
 * more (undo went back to the saved project), so the copy goes before the
 * window can be closed and isn't offered as lost work next time. `saved`
 * says that a save has replaced a copy: the main process removes it too,
 * but only tries once.
 */
export function startRecoveryCopies({ unsaved: open, write, discard, onFailing }: RecoveryCopies, everyMs = AUTOSAVE_MS): { stop(): void; check(): void; saved(copy: Copy): void } {
  /** Closing can pause twice: for the work being dropped and for the window. */
  let pauses = 0;
  const unsaved = () => (pauses > 0 ? null : open());
  let written: Copy | null = null;
  /** Copies to be removed that are still there, by the file they're kept as. */
  const unwanted = new Map<string, Copy>();
  /** The file being written, and those being removed. One file never has both at once: whichever ended last would win. */
  let writing: string | null = null;
  const removing = new Set<string>();
  /** A save has removed the copy being written, maybe after it was written: its answer doesn't tell whether it's there. */
  let overtaken = false;
  /** A write is waiting for a removal to end. */
  let waiting = false;
  /** The project whose user has been told its copies fail. */
  let toldAbout: string | null = null;
  /** Removes a copy. If another program holds it open, each round tries again. */
  const remove = (copy: Copy) => {
    const file = slot(copy);
    unwanted.set(file, copy);
    if (removing.has(file)) return;
    removing.add(file);
    track(
      discard(copy.project.id, copy.filePath)
        .then(
          () => void unwanted.delete(file),
          () => undefined,
        )
        .then(() => {
          removing.delete(file);
          if (!waiting) return;
          waiting = false;
          check();
        }),
    );
  };
  const check = () => {
    const now = unsaved();
    if (!now && written && !writing) {
      // Only what this run wrote: a copy left by a crash is still to be offered.
      unwanted.set(slot(written), written);
      written = null;
    }
    // Unsaved work for the same file again: its copy is to be written over, not removed. Until that has worked, the old one stays on the list.
    for (const copy of [...unwanted.values()]) if (slot(copy) !== writing && (!now || slot(copy) !== slot(now))) remove(copy);
    if (!now || (written && now.project === written.project && slot(now) === slot(written)) || writing) return;
    if (removing.has(slot(now))) {
      waiting = true;
      return;
    }
    const { id } = now.project;
    writing = slot(now);
    overtaken = false;
    const work = write(now.project, now.filePath)
      .then(() => {
        written = overtaken ? null : now;
        // Overtaken, it may still be there: it stays on the list until it's written again or removed.
        if (!overtaken) unwanted.delete(slot(now));
        if (toldAbout === id) toldAbout = null;
        // Saved, undone or closed while the copy was being written: the copy came after its clean-up, and would be offered as lost work.
        const current = unsaved();
        if (current && slot(current) === slot(now)) return;
        written = null;
        remove(now);
      })
      .finally(() => (writing = null))
      .catch((e: unknown) => {
        if (toldAbout !== id) onFailing(e instanceof Error ? e.message : String(e));
        toldAbout = id;
        // Undone while this was being written: the copy before it is still there, and the window may be closed before the next round.
        if (!unsaved()) check();
      })
      .then(() => {
        if (overtaken) check();
      });
    track(work);
  };
  const saved = (copy: Copy) => {
    unwanted.set(slot(copy), copy);
    // Edits made during the save need a copy of their own again.
    if (written && slot(written) === slot(copy)) written = null;
    if (writing === slot(copy)) overtaken = true;
    check();
  };
  const timer = setInterval(check, everyMs);
  const pause = () => {
    pauses += 1;
    check();
    return () => void (pauses -= 1);
  };
  pausing.add(pause);
  const stop = () => {
    clearInterval(timer);
    pausing.delete(pause);
  };
  return { stop, check, saved };
}
