import { describe, expect, it } from 'vitest';
import { newProject } from '../../../shared/project.ts';
import { createProjectStore, isDirty } from './store.ts';

describe('project store', () => {
  it('tracks unsaved changes', () => {
    const store = createProjectStore();
    const p = newProject('a');
    store.getState().load(p, 'C:\\a.rezzo');
    expect(isDirty(store.getState())).toBe(false);

    store.getState().edit('history.rename', (d) => void (d.name = 'b'));
    expect(isDirty(store.getState())).toBe(true);
    expect(store.getState().undoLabel).toBe('history.rename');

    store.getState().markSaved(store.getState().project!, 'C:\\a.rezzo');
    expect(isDirty(store.getState())).toBe(false);
  });

  it('treats a new project as unsaved only after an edit', () => {
    const store = createProjectStore();
    store.getState().load(newProject('a'), null);
    // Nothing to lose yet, but there is no file either.
    expect(store.getState().filePath).toBeNull();
    expect(isDirty(store.getState())).toBe(true);
  });

  it('replace() clears undo', () => {
    const store = createProjectStore();
    store.getState().load(newProject('a'), 'C:\\a.rezzo');
    store.getState().edit('history.rename', (d) => void (d.name = 'b'));
    store.getState().replace((d) => void (d.name = 'c'));
    expect(store.getState().project!.name).toBe('c');
    expect(store.getState().undoLabel).toBeUndefined();
    store.getState().undo();
    expect(store.getState().project!.name).toBe('c');
  });

  describe('after a save', () => {
    const A = 'C:\\a.rezzo';
    const open = () => {
      const store = createProjectStore();
      store.getState().load(newProject('a'), A);
      const rename = (name: string) => store.getState().edit('history.rename', (d) => void (d.name = name));
      const dirty = () => isDirty(store.getState());
      return { store, rename, dirty, ...store.getState() };
    };

    it('undo and redo to the saved state leave nothing unsaved', () => {
      const { store, rename, dirty, undo, redo, markSaved } = open();
      rename('b');
      undo();
      expect(dirty()).toBe(false);
      redo();
      expect(dirty()).toBe(true);
      markSaved(store.getState().project!, A);
      rename('c');
      rename('d');
      undo();
      expect(dirty()).toBe(true);
      undo();
      expect(dirty()).toBe(false);
      undo();
      expect(dirty()).toBe(true);
      redo();
      expect(dirty()).toBe(false);
    });

    it("a new edit after undo can't be undone or redone to the saved state", () => {
      const { store, rename, dirty, undo, redo, markSaved } = open();
      rename('b');
      markSaved(store.getState().project!, A);
      undo();
      rename('c');
      expect(dirty()).toBe(true);
      undo();
      expect(dirty()).toBe(true);
      redo();
      expect(dirty()).toBe(true);
    });

    it('a gesture is unsaved from its first change, and undone in one step', () => {
      const { store, rename, dirty, undo, redo, beginGesture, endGesture, markSaved } = open();
      beginGesture('history.rename');
      expect(dirty()).toBe(false);
      rename('b');
      expect(dirty()).toBe(true);
      // Saved halfway through: neither end of the gesture is what's in the file.
      markSaved(store.getState().project!, A);
      expect(dirty()).toBe(false);
      rename('c');
      endGesture();
      expect(dirty()).toBe(true);
      undo();
      expect(dirty()).toBe(true);
      redo();
      markSaved(store.getState().project!, A);
      undo();
      redo();
      expect(dirty()).toBe(false);
    });

    it('a change that clears undo is unsaved, unless it changed nothing', () => {
      const { rename, dirty, undo, replace } = open();
      rename('b');
      undo();
      replace(() => {});
      expect(dirty()).toBe(false);
      replace((d) => void (d.name = 'c'));
      expect(dirty()).toBe(true);
      undo();
      expect(dirty()).toBe(true);
    });

    it('stays unsaved once the saved state is further back than undo goes', () => {
      const { rename, dirty, undo } = open();
      for (let i = 0; i < 201; i++) rename(`${i}`);
      for (let i = 0; i < 250; i++) undo();
      expect(dirty()).toBe(true);
    });

    it('comes back to a save that finished after further edits', () => {
      const { store, rename, dirty, undo, markSaved } = open();
      rename('b');
      const written = store.getState().project!;
      rename('c');
      markSaved(written, A);
      expect(dirty()).toBe(true);
      undo();
      expect(dirty()).toBe(false);
      undo();
      expect(dirty()).toBe(true);
    });

    it('takes a save that finished after undo as the state to redo to', () => {
      const { store, rename, dirty, undo, redo, markSaved } = open();
      rename('b');
      const written = store.getState().project!;
      undo();
      markSaved(written, A);
      expect(dirty()).toBe(true);
      redo();
      expect(dirty()).toBe(false);
    });

    it('a project without a file stays unsaved through undo', () => {
      const { store, rename, dirty, undo } = open();
      store.getState().load(newProject('a'), null);
      rename('b');
      undo();
      expect(dirty()).toBe(true);
    });
  });

  it('closes', () => {
    const store = createProjectStore();
    store.getState().load(newProject('a'), null);
    store.getState().close();
    expect(store.getState().project).toBeNull();
    expect(isDirty(store.getState())).toBe(false);
  });
});
