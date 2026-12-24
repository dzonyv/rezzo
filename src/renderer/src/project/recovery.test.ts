import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newProject, type Project } from '../../../shared/project.ts';
import { startRecoveryCopies, type RecoveryCopies } from './recovery.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Recovery copies of `open()`, the unsaved project (null: nothing unsaved), every second. */
function start(open: () => Project | null, write: RecoveryCopies['write']) {
  const discard = vi.fn((_id: string, _file: string | null) => Promise.resolve());
  const onFailing = vi.fn();
  const { stop, check, saved } = startRecoveryCopies(
    {
      unsaved() {
        const project = open();
        return project && { project, filePath: null };
      },
      write,
      discard,
      onFailing,
    },
    1000,
  );
  return { discard, onFailing, stop, check, saved };
}

describe('recovery copies', () => {
  it('retires only the old path when Save As finishes during an autosave', async () => {
    const project = newProject('a');
    let filePath = 'a.rezzo';
    let finish = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const discard = vi.fn(async () => {});
    const { stop } = startRecoveryCopies({ unsaved: () => ({ project, filePath }), write, discard, onFailing: vi.fn() }, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    filePath = 'b.rezzo';
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(discard).toHaveBeenCalledExactlyOnceWith(project.id, 'a.rezzo');
    expect(write).toHaveBeenLastCalledWith(project, 'b.rezzo');
    finish();
    stop();
  });

  it('writes unsaved work once, and again only after it changes', async () => {
    let project = newProject('a');
    const write = vi.fn(() => Promise.resolve());
    const { stop, discard } = start(() => project, write);
    await vi.advanceTimersByTimeAsync(3000);
    expect(write).toHaveBeenCalledTimes(1);
    project = { ...project, name: 'b' };
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(discard).not.toHaveBeenCalled();
    stop();
  });

  it('tries again when a copy could not be written, and says so once', async () => {
    const project = newProject('a');
    const write = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full')).mockResolvedValue();
    const { stop, onFailing } = start(() => project, write);
    await vi.advanceTimersByTimeAsync(2000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(onFailing).toHaveBeenCalledExactlyOnceWith('disk full');
    await vi.advanceTimersByTimeAsync(2000);
    // The third try worked; nothing more to write.
    expect(write).toHaveBeenCalledTimes(3);
    stop();
  });

  it('says so again for another project', async () => {
    let project = newProject('a');
    const { stop, onFailing } = start(() => project, vi.fn(() => Promise.reject(new Error('disk full'))));
    await vi.advanceTimersByTimeAsync(2000);
    expect(onFailing).toHaveBeenCalledTimes(1);
    project = newProject('b');
    await vi.advanceTimersByTimeAsync(2000);
    expect(onFailing).toHaveBeenCalledTimes(2);
    stop();
  });

  it('removes its copy when undo leaves nothing unsaved, and writes one again after redo', async () => {
    const project = newProject('a');
    let open: Project | null = project;
    const write = vi.fn(() => Promise.resolve());
    const { stop, check, discard } = start(() => open, write);
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    // Right away: the window may be closed before the next round.
    check();
    expect(discard).toHaveBeenCalledExactlyOnceWith(project.id, null);
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard).toHaveBeenCalledTimes(1);
    open = project;
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
    stop();
  });

  it("tries again when its copy couldn't be removed", async () => {
    let open: Project | null = newProject('a');
    const { stop, check, discard } = start(() => open, vi.fn(() => Promise.resolve()));
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    discard.mockRejectedValueOnce(new Error('EBUSY'));
    check();
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('tries again when a copy that was still being written at an undo could not be removed', async () => {
    const project = newProject('a');
    let open: Project | null = project;
    let finish = () => {};
    const { stop, check, discard, onFailing } = start(() => open, () => new Promise<void>((resolve) => (finish = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    check();
    expect(discard).not.toHaveBeenCalled();
    discard.mockRejectedValueOnce(new Error('EBUSY'));
    finish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard.mock.calls).toEqual([[project.id, null], [project.id, null]]);
    // The copy was written; nothing to warn about.
    expect(onFailing).not.toHaveBeenCalled();
    stop();
  });

  it('tries again at the old path after Save As, but not at one written again since', async () => {
    const project = newProject('a');
    let filePath = 'a.rezzo';
    let finish = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const discard = vi.fn((_id: string, _file: string | null) => Promise.reject(new Error('EBUSY')));
    const { stop } = startRecoveryCopies({ unsaved: () => ({ project, filePath }), write, discard, onFailing: vi.fn() }, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    filePath = 'b.rezzo';
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(discard.mock.calls).toEqual([[project.id, 'a.rezzo'], [project.id, 'a.rezzo']]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    // Back at the old path with unsaved work: that copy is wanted again.
    filePath = 'a.rezzo';
    discard.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    finish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard.mock.calls.filter(([, file]) => file === 'a.rezzo')).toEqual([]);
    stop();
  });

  it("still removes an old copy after a new one couldn't be written over it", async () => {
    const project = newProject('a');
    let open: Project | null = project;
    const write = vi.fn(() => Promise.resolve());
    const { stop, check, discard } = start(() => open, write);
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    discard.mockRejectedValueOnce(new Error('EBUSY'));
    check();
    await vi.advanceTimersByTimeAsync(0);
    // Changed again, but that copy isn't written; then undone.
    open = { ...project, name: 'b' };
    write.mockRejectedValueOnce(new Error('EBUSY'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(discard).toHaveBeenCalledTimes(1);
    open = null;
    check();
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard).toHaveBeenCalledTimes(2);
    stop();
  });

  it("removes the copy a save made useless, also one it didn't write, until it's gone", async () => {
    const project = newProject('restored');
    const { stop, saved, discard } = start(() => null, vi.fn(() => Promise.resolve()));
    discard.mockRejectedValueOnce(new Error('EBUSY'));
    saved({ project, filePath: 'a.rezzo' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard.mock.calls).toEqual([[project.id, 'a.rezzo'], [project.id, 'a.rezzo']]);
    stop();
  });

  it('writes a copy again for work done during a save, and leaves it there', async () => {
    const project = newProject('a');
    const write = vi.fn(() => Promise.resolve());
    const { stop, saved, discard } = start(() => project, write);
    await vi.advanceTimersByTimeAsync(1000);
    saved({ project, filePath: null });
    await vi.advanceTimersByTimeAsync(3000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(discard).not.toHaveBeenCalled();
    stop();
  });

  it('takes a path spelled with other capitals for the same file, as the main process does', async () => {
    const first = newProject('a');
    let open: { project: Project; filePath: string } | null = { project: first, filePath: 'C:\\Work\\a.rezzo' };
    let finish = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const discard = vi.fn((_id: string, _file: string | null) => Promise.resolve());
    const { stop, check } = startRecoveryCopies({ unsaved: () => open, write, discard, onFailing: vi.fn() }, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    open = null;
    discard.mockRejectedValueOnce(new Error('EBUSY'));
    check();
    await vi.advanceTimersByTimeAsync(0);
    expect(discard).toHaveBeenCalledTimes(1);
    // Opened again under the other spelling and changed: the copy that's still there is the one to write over.
    open = { project: { ...first, name: 'b' }, filePath: 'C:\\work\\a.rezzo' };
    await vi.advanceTimersByTimeAsync(1000);
    // The spelling changes once more while the copy is being written.
    open = { ...open, filePath: 'C:\\WORK\\a.rezzo' };
    finish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(discard).toHaveBeenCalledTimes(1);
    stop();
  });

  it("removes the older copy right away when undo came during a write that then failed", async () => {
    const project = newProject('a');
    let open: Project | null = project;
    let fail = (_e: Error) => {};
    const write = vi.fn(() => Promise.resolve());
    const { stop, check, discard } = start(() => open, write);
    await vi.advanceTimersByTimeAsync(1000);
    open = { ...project, name: 'b' };
    write.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (fail = reject)));
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    check();
    expect(discard).not.toHaveBeenCalled();
    fail(new Error('EBUSY'));
    // No round in between: the window may be closed before the next one.
    await vi.advanceTimersByTimeAsync(0);
    expect(discard).toHaveBeenCalledExactlyOnceWith(project.id, null);
    stop();
  });

  it('writes a new copy only once the old one has been removed, and then right away', async () => {
    const project = newProject('a');
    let open: Project | null = project;
    let removed = () => {};
    const write = vi.fn(() => Promise.resolve());
    const { stop, check, discard } = start(() => open, write);
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    discard.mockImplementationOnce(() => new Promise<void>((resolve) => (removed = resolve)));
    check();
    // Redone while the copy is still being removed: written now, the new one could be what's removed.
    open = { ...project };
    await vi.advanceTimersByTimeAsync(2000);
    expect(write).toHaveBeenCalledTimes(1);
    removed();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
    stop();
  });

  it("doesn't remove an old copy while a new one is being written over it", async () => {
    const project = newProject('a');
    let open: Project | null = project;
    let finish = () => {};
    const write = vi.fn(() => Promise.resolve());
    const { stop, check, discard } = start(() => open, write);
    await vi.advanceTimersByTimeAsync(1000);
    open = null;
    discard.mockRejectedValueOnce(new Error('EBUSY'));
    check();
    await vi.advanceTimersByTimeAsync(0);
    open = { ...project };
    write.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
    // Undone during the write: removed after it, or the new copy would stay.
    open = null;
    check();
    await vi.advanceTimersByTimeAsync(1000);
    expect(discard).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard).toHaveBeenCalledTimes(2);
    stop();
  });

  it("leaves a copy alone that it didn't write", async () => {
    const { stop, check, discard } = start(() => null, vi.fn(() => Promise.resolve()));
    check();
    await vi.advanceTimersByTimeAsync(3000);
    expect(discard).not.toHaveBeenCalled();
    stop();
  });

  it('does not start a second write while one is still running', async () => {
    let project = newProject('a');
    let finish = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { stop } = start(() => project, write);
    await vi.advanceTimersByTimeAsync(1000);
    project = { ...project, name: 'b' };
    await vi.advanceTimersByTimeAsync(2000);
    expect(write).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
    stop();
  });

  it("removes a copy a save may have missed, also when it couldn't be written again", async () => {
    let open: Project | null = newProject('a2');
    const project = open;
    let end = () => {};
    const write = vi.fn(() => Promise.reject(new Error('ENOSPC')));
    write.mockImplementationOnce((() => new Promise<void>((resolve) => (end = resolve))) as never);
    const { discard, saved, check, stop } = start(() => open, write);
    check();
    saved({ project, filePath: null });
    end();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(2);
    expect(discard).not.toHaveBeenCalled();
    open = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(discard).toHaveBeenCalledWith(project.id, null);
    stop();
  });

  it('removes a copy that was still being written when the project was saved', async () => {
    const project = newProject('a');
    let open: Project | null = project;
    let finish = () => {};
    const { stop, discard } = start(() => open, () => new Promise<void>((resolve) => (finish = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    // Saved: nothing unsaved any more, and the save has already cleaned up.
    open = null;
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(discard).toHaveBeenCalledExactlyOnceWith(project.id, null);
    stop();
  });
});
