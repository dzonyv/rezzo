import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newProject, type Project } from '../../../shared/project.ts';

vi.mock('../export/state.ts', () => ({ isExporting: () => false, cancelExport: async () => {} }));
vi.mock('./transcription.ts', () => ({ cancelTranscription: () => {} }));

const { closeProject, closeWindow, openProject, save, settleUnsaved } = await import('./actions.ts');
const { promptStore } = await import('../ui/prompts.ts');
const { AUTOSAVE_MS, startRecoveryCopies } = await import('./recovery.ts');
const { isDirty, projectStore } = await import('./store.ts');
const { keepRecoveryCopies } = await import('./useProjectChrome.ts');

/** The page's side of the bridge to the main process, with a disk of project files behind it. */
const disk = new Map<string, Project>();
const invoke = vi.fn();
/** A stand-in for the focused field: leaving it applies its value, like the word editor. */
class HTMLElement {
  private readonly onBlur: () => void;
  constructor(onBlur: () => void) {
    this.onBlur = onBlur;
  }
  blur() {
    this.onBlur();
  }
}
const doc: { activeElement: HTMLElement | null } = { activeElement: null };
vi.stubGlobal('window', { rezzo: { invoke } });
vi.stubGlobal('document', doc);
vi.stubGlobal('HTMLElement', HTMLElement);

const A = 'C:\\a.rezzo';
const B = 'C:\\b.rezzo';
const state = () => projectStore.getState();
const rename = (name: string) => state().edit('history.rename', (d) => void (d.name = name));

/** Answers the unsaved-changes question as soon as it's asked. */
function answerUnsaved(answer: 'save' | 'discard' | 'cancel'): void {
  const stop = promptStore.subscribe((s) => {
    if (!s.unsaved) return;
    stop();
    s.unsaved.answer(answer);
  });
}

/** Makes the next call to the main process wait; returns what lets it finish. */
function holdNextCall(): (result: unknown) => void {
  let finish: (result: unknown) => void = () => {};
  invoke.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  return (result) => finish(result);
}

beforeEach(() => {
  disk.clear();
  doc.activeElement = null;
  promptStore.setState({ unsaved: null, confirmation: null, notices: [] });
  state().close();
  invoke.mockReset();
  invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'project:save') {
      disk.set(args[1] as string, args[0] as Project);
      return { ok: true, path: args[1] };
    }
    if (channel === 'project:open') return { ok: true, path: args[0], project: disk.get(args[0] as string) };
    return undefined;
  });
});

describe('recovery copies around a save', () => {
  /** The names in the copies there are, by path. Like the main process, a save that worked removes the copy at the path it had before. */
  const copies = new Map<string, string>();
  let stop = () => {};
  /** Starts a save that stays running; returns what ends it. */
  function holdSave(saveAs = false) {
    let end = (_result: { ok: boolean; path?: string }) => {};
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel !== 'project:save') return answer(channel, ...args);
      return new Promise((resolve) => {
        end = (result) => {
          if (result.ok) copies.delete(args[1] as string);
          resolve(result);
        };
      });
    });
    const saving = save(saveAs);
    return async (result: { ok: boolean; path?: string }) => {
      end(result);
      await saving;
    };
  }
  const round = () => vi.advanceTimersByTimeAsync(AUTOSAVE_MS);

  beforeEach(() => {
    vi.useFakeTimers();
    copies.clear();
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:autosave') copies.set(args[1] as string, (args[0] as Project).name);
      else if (channel === 'project:discard-recovery') copies.delete(args[1] as string);
      else return answer(channel, ...args) as unknown;
    });
    stop = keepRecoveryCopies();
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('writes one again for work done while the version already in the file was saved again', async () => {
    state().load(newProject('a'), A);
    const finish = holdSave();
    await round();
    rename('a2');
    await round();
    expect([...copies]).toEqual([[A, 'a2']]);
    await finish({ ok: true, path: A });
    await round();
    expect([...copies]).toEqual([[A, 'a2']]);
  });

  it('moves it to the new file when that save was a Save As', async () => {
    state().load(newProject('a'), A);
    const finish = holdSave(true);
    await round();
    rename('a2');
    await round();
    await finish({ ok: true, path: B });
    await round();
    expect([...copies]).toEqual([[B, 'a2']]);
  });

  it('leaves it alone when the save failed', async () => {
    state().load(newProject('a'), A);
    const finish = holdSave();
    await round();
    rename('a2');
    await round();
    await finish({ ok: false });
    await round();
    expect([...copies]).toEqual([[A, 'a2']]);
    expect(invoke.mock.calls.filter(([channel]) => channel === 'project:autosave')).toHaveLength(1);
  });

  it('writes one again when the save removed it before the page heard it was written', async () => {
    state().load(newProject('a'), A);
    const finish = holdSave();
    await round();
    rename('a2');
    let heard = () => {};
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      const result = (await answer(channel, ...args)) as unknown;
      if (channel === 'project:autosave') await new Promise<void>((resolve) => (heard = resolve));
      return result;
    });
    await round();
    expect([...copies]).toEqual([[A, 'a2']]);
    await finish({ ok: true, path: A });
    expect([...copies]).toEqual([]);
    heard();
    await vi.advanceTimersByTimeAsync(0);
    expect([...copies]).toEqual([[A, 'a2']]);
    heard();
  });

  it('writes one again when a save from before the project was opened again removed it', async () => {
    const a = newProject('a');
    state().load(a, A);
    rename('a2');
    const finish = holdSave(true);
    await round();
    state().load(a, A);
    rename('a4');
    await round();
    expect([...copies]).toEqual([[A, 'a4']]);
    await finish({ ok: true, path: B });
    await round();
    expect([...copies]).toEqual([[A, 'a4']]);
    expect(state().filePath).toBe(A);
    expect(isDirty(state())).toBe(true);
  });

  it("doesn't touch the copy of a project opened during the save", async () => {
    state().load(newProject('a'), A);
    const finish = holdSave();
    await round();
    state().load(newProject('b'), B);
    rename('b2');
    await round();
    await finish({ ok: true, path: A });
    await round();
    expect([...copies]).toEqual([[B, 'b2']]);
    expect(invoke.mock.calls.filter(([channel]) => channel === 'project:autosave')).toHaveLength(1);
  });
});

describe('save', () => {
  it('leaves a project opened meanwhile with its own file', async () => {
    const b = newProject('b');
    state().load(newProject('a'), A);
    rename('a2');
    const finish = holdNextCall();
    const saving = save(false);
    await Promise.resolve();
    state().load(b, B);
    finish({ ok: true, path: A });
    expect(await saving).toBe(true);
    expect(state().project).toBe(b);
    expect(state().filePath).toBe(B);
    expect(isDirty(state())).toBe(false);
  });

  it('keeps edits made during the save unsaved', async () => {
    state().load(newProject('a'), A);
    rename('a2');
    const finish = holdNextCall();
    const saving = save(false);
    await Promise.resolve();
    rename('a3');
    finish({ ok: true, path: A });
    await saving;
    expect(isDirty(state())).toBe(true);
  });

  it('runs one save at a time, the second with the project as it is by then', async () => {
    state().load(newProject('a'), A);
    rename('a2');
    const finish = holdNextCall();
    const first = save(false);
    const second = save(false);
    await Promise.resolve();
    rename('a3');
    expect(invoke).toHaveBeenCalledTimes(1);
    finish({ ok: true, path: A });
    await Promise.all([first, second]);
    expect(disk.get(A)!.name).toBe('a3');
    expect(isDirty(state())).toBe(false);
  });

  it("doesn't save another project opened while it waited its turn", async () => {
    const b = newProject('b');
    disk.set(B, b);
    state().load(newProject('a'), A);
    rename('a2');
    const finish = holdNextCall();
    const first = save(false);
    const second = save(false);
    await Promise.resolve();
    state().load(b, B);
    rename('not to be saved');
    finish({ ok: true, path: A });
    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect(disk.get(B)).toBe(b);
    expect(isDirty(state())).toBe(true);
  });
});

describe('opening the project that is already open', () => {
  it('keeps edits made while rereading the saved file', async () => {
    const a = newProject('a');
    state().load(a, A);
    rename('first edit');
    answerUnsaved('save');
    invoke.mockResolvedValueOnce({ ok: true, path: A, project: a })
      .mockResolvedValueOnce({ ok: true, path: A })
      .mockImplementationOnce(async () => {
        rename('while rereading');
        return { ok: true, path: A, project: a };
      });
    await openProject(A);
    expect(state().project?.name).toBe('while rereading');
    expect(isDirty(state())).toBe(true);
  });

  it('loads what was just saved, not what was read before the save', async () => {
    const a = newProject('a');
    disk.set(A, a);
    state().load(a, A);
    rename('new work');
    answerUnsaved('save');
    await openProject(A);
    expect(disk.get(A)!.name).toBe('new work');
    expect(state().project!.name).toBe('new work');
    expect(isDirty(state())).toBe(false);
  });

  /** Reads of A answer with what's on the disk when they're asked; the first one arrives when the returned function is called. */
  function holdFirstRead() {
    let arrive = () => {};
    const answer = invoke.getMockImplementation()!;
    let first = true;
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      const result = (await answer(channel, ...args)) as unknown;
      if (channel === 'project:open' && first) {
        first = false;
        await new Promise<void>((resolve) => (arrive = resolve));
      }
      return result;
    });
    return () => arrive();
  }
  const settle = () => new Promise((r) => setTimeout(r));

  it('loads what a save wrote while the file was being read', async () => {
    const a = newProject('a');
    disk.set(A, a);
    state().load(a, A);
    rename('a2');
    const arrive = holdFirstRead();
    const opening = openProject(A);
    await settle();
    await save(false);
    arrive();
    await opening;
    expect(state().project!.name).toBe('a2');
    expect(isDirty(state())).toBe(false);
  });

  it('loads what an unchanged project saved over the file while it was being read', async () => {
    const a = newProject('a');
    disk.set(B, newProject('b'));
    state().load(a, A);
    const arrive = holdFirstRead();
    const opening = openProject(B);
    await settle();
    // Save As, with B picked in the dialog.
    invoke.mockImplementationOnce(async () => {
      disk.set(B, a);
      return { ok: true, path: B };
    });
    await save(true);
    arrive();
    await opening;
    expect(state().project!.name).toBe('a');
    expect(isDirty(state())).toBe(false);
  });

  /**
   * Makes the next save write `file` only once the returned function is
   * called. Like the main process, a read of that file waits for it.
   */
  function holdWrite(file: string) {
    let write = () => {};
    const written = new Promise<void>((resolve) => (write = resolve));
    const answer = invoke.getMockImplementation()!;
    let saves = 0;
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === file && saves > 0) await written;
      if (channel !== 'project:save' || saves++ > 0) return answer(channel, ...args) as unknown;
      await written;
      disk.set(file, args[0] as Project);
      return { ok: true, path: file };
    });
    return () => write();
  }

  it("waits for a save of that file that is still running after Don't save", async () => {
    const a = newProject('a');
    disk.set(A, a);
    state().load(a, A);
    rename('a2');
    const write = holdWrite(A);
    const saving = save(false);
    await settle();
    rename('a3');
    answerUnsaved('discard');
    const opening = openProject(A);
    await settle();
    expect(state().project!.name).toBe('a3');
    write();
    await Promise.all([saving, opening]);
    expect(state().project!.name).toBe('a2');
    expect(isDirty(state())).toBe(false);
  });

  it('waits for a Save As over that file, picked after it was read', async () => {
    disk.set(B, newProject('b'));
    state().load(newProject('a'), A);
    rename('a2');
    const arrive = holdFirstRead();
    const opening = openProject(B);
    await settle();
    const write = holdWrite(B);
    const saving = save(true);
    await settle();
    answerUnsaved('discard');
    arrive();
    await settle();
    expect(state().filePath).toBe(A);
    write();
    await Promise.all([saving, opening]);
    expect(state()).toMatchObject({ filePath: B, project: { name: 'a2' } });
    expect(isDirty(state())).toBe(false);
  });

  it('reads the file once more when it is saved again during the second read', async () => {
    const a = newProject('a');
    disk.set(A, a);
    state().load(a, A);
    rename('a2');
    const write = holdWrite(A);
    const saving = save(false);
    await settle();
    rename('a3');
    answerUnsaved('discard');
    const answer = invoke.getMockImplementation()!;
    let reads = 0;
    let again: Promise<boolean> | undefined;
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      const result = (await answer(channel, ...args)) as unknown;
      // Ctrl+S while the second read is on its way back.
      if (channel === 'project:open' && ++reads === 2) again = save(false);
      return result;
    });
    const opening = openProject(A);
    await settle();
    write();
    await Promise.all([saving, opening]);
    expect(await again).toBe(true);
    expect(disk.get(A)!.name).toBe('a3');
    expect(state().project!.name).toBe('a3');
    expect(isDirty(state())).toBe(false);
  });

  it('keeps a correction still being typed when the file has been read again', async () => {
    const a = newProject('a');
    disk.set(A, a);
    state().load(a, A);
    rename('a2');
    const write = holdWrite(A);
    const saving = save(false);
    await settle();
    rename('a3');
    answerUnsaved('discard');
    const answer = invoke.getMockImplementation()!;
    let reads = 0;
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && ++reads === 2) doc.activeElement = new HTMLElement(() => rename('typed'));
      return answer(channel, ...args) as unknown;
    });
    const opening = openProject(A);
    await settle();
    write();
    await Promise.all([saving, opening]);
    expect(state().project!.name).toBe('typed');
    expect(isDirty(state())).toBe(true);
  });

  it.each(['open', 'close'])('gives way to a newer command that was done while the file was being read (%s)', async (newer) => {
    disk.set(A, newProject('a'));
    disk.set(B, newProject('b'));
    state().load(disk.get(A)!, A);
    rename('a2');
    const arrive = holdFirstRead();
    const opening = openProject(A);
    await settle();
    answerUnsaved('discard');
    await (newer === 'open' ? openProject(B) : closeProject());
    arrive();
    await opening;
    expect(state().filePath).toBe(newer === 'open' ? B : null);
  });

  it("doesn't take the place of a newer command's question", async () => {
    disk.set(A, newProject('a'));
    disk.set(B, newProject('b'));
    state().load(disk.get(A)!, A);
    rename('a2');
    const arrive = holdFirstRead();
    const opening = openProject(A);
    await settle();
    const newer = openProject(B);
    await settle();
    const question = promptStore.getState().unsaved!;
    arrive();
    await opening;
    expect(promptStore.getState().unsaved).toBe(question);
    question.answer('discard');
    await newer;
    expect(state().filePath).toBe(B);
  });

  it('cancels a question when another command asks its own', async () => {
    disk.set(B, newProject('b'));
    state().load(newProject('a'), A);
    rename('a2');
    const closing = closeProject();
    await settle();
    const opening = openProject(B);
    await settle();
    await closing;
    expect(state().filePath).toBe(A);
    promptStore.getState().unsaved!.answer('discard');
    await opening;
    expect(state().filePath).toBe(B);
  });

  it("doesn't wait for a save of another file", async () => {
    disk.set(B, newProject('b'));
    state().load(newProject('a'), A);
    rename('a2');
    const finish = holdNextCall();
    const saving = save(false);
    await settle();
    answerUnsaved('discard');
    await openProject(B);
    expect(state().project!.name).toBe('b');
    finish({ ok: true, path: A });
    await saving;
    expect(state().filePath).toBe(B);
  });

  it.each([
    ['an edit made', () => rename('one more')],
    ['a word still being typed', () => void (doc.activeElement = new HTMLElement(() => rename('typed')))],
  ])('lets a running save finish before the window closes, and asks about %s meanwhile', async (_what, edit) => {
    state().load(newProject('a'), A);
    rename('a2');
    const finish = holdNextCall();
    const saving = save(false);
    await settle();
    rename('dropped');
    answerUnsaved('discard');
    const closing = closeWindow();
    await settle();
    const closes = () => invoke.mock.calls.filter(([channel]) => channel === 'app:close').length;
    expect(closes()).toBe(0);
    edit();
    finish({ ok: true, path: A });
    await saving;
    await settle();
    // Not closed over it: the question is there again.
    expect(closes()).toBe(0);
    promptStore.getState().unsaved!.answer('discard');
    await closing;
    expect(closes()).toBe(1);
  });

  it('loads the file as it is when the changes are dropped', async () => {
    const a = newProject('a');
    disk.set(A, a);
    state().load(a, A);
    rename('dropped');
    answerUnsaved('discard');
    await openProject(A);
    expect(state().project!.name).toBe('a');
    expect(invoke.mock.calls.filter(([channel]) => channel === 'project:open')).toHaveLength(1);
  });
});

describe('settling unsaved work', () => {
  it.each([closeProject, closeWindow, () => openProject(B)])('asks again when an edit lands during the save on exit (%#)', async (leave) => {
    state().load(newProject('a'), A);
    disk.set(B, newProject('b'));
    rename('first edit');
    answerUnsaved('save');
    const normal = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'project:save') {
        rename('later edit');
        answerUnsaved('cancel');
      }
      return normal(channel, ...args);
    });
    await leave();
    expect(disk.get(A)?.name).toBe('first edit');
    expect(state().project?.name).toBe('later edit');
    expect(isDirty(state())).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith('app:close');
  });

  it.each([closeProject, closeWindow, () => openProject(B)])('waits for a running save, and asks when undo went past what it wrote (%#)', async (leave) => {
    state().load(newProject('a'), A);
    disk.set(B, newProject('b'));
    rename('being saved');
    const finish = holdNextCall();
    const saving = save(false);
    await Promise.resolve();
    // Back at what the file had before the save, but the save is about to change that.
    state().undo();
    answerUnsaved('save');
    const leaving = leave();
    await new Promise((r) => setTimeout(r));
    expect(state().project?.name).toBe('a');
    expect(invoke).not.toHaveBeenCalledWith('app:close');
    finish({ ok: true, path: A });
    await Promise.all([saving, leaving]);
    expect(disk.get(A)?.name).toBe('a');
  });

  it('stays when that question is cancelled', async () => {
    state().load(newProject('a'), A);
    rename('being saved');
    const finish = holdNextCall();
    const saving = save(false);
    await Promise.resolve();
    state().undo();
    answerUnsaved('cancel');
    const leaving = closeProject();
    finish({ ok: true, path: A });
    await Promise.all([saving, leaving]);
    expect(state().project?.name).toBe('a');
    expect(isDirty(state())).toBe(true);
    // Redo is the version in the file.
    state().redo();
    expect(isDirty(state())).toBe(false);
  });

  describe('while a recovery copy is being written', () => {
    /** Starts writing a copy of the open project; returns what ends the write. The copies there are, by path, are in `kept`. */
    function holdCopy() {
      const kept = new Set<string | null>();
      let end = (_worked: boolean) => {};
      const write = vi.fn((_project: Project, file: string | null) => new Promise<void>((resolve, reject) => {
        end = (worked) => {
          if (worked) kept.add(file);
          if (worked) resolve();
          else reject(new Error('EBUSY'));
        };
      }));
      const { stop, check } = startRecoveryCopies({
        unsaved: () => (isDirty(state()) ? { project: state().project!, filePath: state().filePath } : null),
        write,
        discard: (_id, file) => window.rezzo.invoke('project:discard-recovery', _id, file),
        onFailing: () => {},
      });
      const answer = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        if (channel !== 'project:discard-recovery') return answer(channel, ...args);
        // Not at once, so that leaving has something to wait for.
        await new Promise((r) => setTimeout(r));
        kept.delete(args[1] as string | null);
      });
      check();
      return { kept, write, stop, check, end: (worked: boolean) => end(worked) };
    }
    const closed = () => invoke.mock.calls.some(([channel]) => channel === 'app:close');

    it.each([true, false])('closes the window only once the copy of undone work is gone (written: %s)', async (worked) => {
      state().load(newProject('a'), A);
      rename('first');
      const { kept, stop, check, end } = holdCopy();
      end(true);
      await new Promise((r) => setTimeout(r));
      expect([...kept]).toEqual([A]);
      rename('second');
      check();
      state().undo();
      state().undo();
      check();
      let atClose: unknown[] | null = null;
      const answer = invoke.getMockImplementation()!;
      invoke.mockImplementation((channel: string, ...args: unknown[]) => {
        if (channel === 'app:close') atClose = [...kept];
        return answer(channel, ...args);
      });
      const leaving = closeWindow();
      await new Promise((r) => setTimeout(r, 5));
      expect(closed()).toBe(false);
      end(worked);
      await leaving;
      expect(atClose).toEqual([]);
      stop();
    });

    it('removes the copy of work that is dropped, although it was still being written', async () => {
      state().load(newProject('a'), A);
      rename('dropped');
      const { kept, stop, end } = holdCopy();
      answerUnsaved('discard');
      const leaving = closeWindow();
      await new Promise((r) => setTimeout(r, 5));
      expect(closed()).toBe(false);
      end(true);
      await leaving;
      expect(closed()).toBe(true);
      expect([...kept]).toEqual([]);
      stop();
    });

    it("asks again about work done after Don't save, and keeps copies of it again", async () => {
      state().load(newProject('a'), A);
      rename('dropped');
      const { kept, stop, check, end } = holdCopy();
      answerUnsaved('discard');
      const leaving = closeWindow();
      await new Promise((r) => setTimeout(r, 5));
      rename('done since');
      answerUnsaved('cancel');
      end(true);
      await leaving;
      expect(closed()).toBe(false);
      expect(state().project!.name).toBe('done since');
      expect([...kept]).toEqual([]);
      check();
      end(true);
      await new Promise((r) => setTimeout(r));
      expect([...kept]).toEqual([A]);
      stop();
    });

    it('writes no new copy of dropped work before the window is gone', async () => {
      state().load(newProject('a'), A);
      rename('first');
      const { kept, write, stop, check, end } = holdCopy();
      end(true);
      await new Promise((r) => setTimeout(r));
      // Newer than the copy, so the next round would write it.
      rename('newer');
      let rounds = 0;
      const answer = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        // Rounds fall while the copy is being removed, right after that, and while the window is closing.
        setTimeout(check);
        const result = (await answer(channel, ...args)) as unknown;
        if (rounds++ < 5) check();
        return result;
      });
      answerUnsaved('discard');
      await closeWindow();
      check();
      expect(closed()).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
      expect([...kept]).toEqual([]);
      stop();
    });

    it("writes copies again when the window couldn't be closed", async () => {
      state().load(newProject('a'), A);
      rename('dropped');
      const { kept, write, stop, check, end } = holdCopy();
      end(true);
      await new Promise((r) => setTimeout(r));
      const answer = invoke.getMockImplementation()!;
      invoke.mockImplementation((channel: string, ...args: unknown[]) => (channel === 'app:close' ? Promise.reject(new Error('no')) : answer(channel, ...args)));
      answerUnsaved('discard');
      await closeWindow();
      expect([...kept]).toEqual([]);
      check();
      expect(write).toHaveBeenCalledTimes(2);
      end(true);
      await new Promise((r) => setTimeout(r));
      expect([...kept]).toEqual([A]);
      stop();
    });

    it('also waits for a save started while waiting for it', async () => {
      state().load(newProject('a'), A);
      rename('a2');
      const { stop, end } = holdCopy();
      state().undo();
      const leaving = closeWindow();
      await new Promise((r) => setTimeout(r, 5));
      // Saved after all, and undone while the file is being written: that looks like nothing is unsaved.
      state().redo();
      const finish = holdNextCall();
      const saving = save(false);
      await new Promise((r) => setTimeout(r));
      state().undo();
      expect(isDirty(state())).toBe(false);
      end(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(closed()).toBe(false);
      answerUnsaved('cancel');
      finish({ ok: true, path: A });
      await Promise.all([saving, leaving]);
      expect(closed()).toBe(false);
      expect(isDirty(state())).toBe(true);
      stop();
    });

    it("lets a save pressed after Don't save finish before the window closes", async () => {
      state().load(newProject('a'), A);
      rename('a2');
      const { stop, end } = holdCopy();
      answerUnsaved('discard');
      const leaving = closeWindow();
      await new Promise((r) => setTimeout(r, 5));
      const finish = holdNextCall();
      const saving = save(false);
      await new Promise((r) => setTimeout(r));
      end(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(closed()).toBe(false);
      finish({ ok: true, path: A });
      await Promise.all([saving, leaving]);
      expect(closed()).toBe(true);
      stop();
    });

    it('asks about work done while waiting for it', async () => {
      state().load(newProject('a'), A);
      rename('undone');
      const { stop, end } = holdCopy();
      state().undo();
      const leaving = closeWindow();
      await new Promise((r) => setTimeout(r, 5));
      rename('done meanwhile');
      answerUnsaved('cancel');
      end(true);
      await leaving;
      expect(closed()).toBe(false);
      expect(state().project!.name).toBe('done meanwhile');
      stop();
    });
  });

  it('takes the value of the field being typed in before deciding nothing changed', async () => {
    state().load(newProject('a'), A);
    doc.activeElement = new HTMLElement(() => rename('typed'));
    answerUnsaved('cancel');
    expect(await settleUnsaved(() => {})).toBe(false);
    expect(state().project!.name).toBe('typed');
  });
});
