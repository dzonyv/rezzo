/**
 * Things that follow the open project around: the window title, keyboard
 * shortcuts, recovery copies of unsaved work, and the window's close button.
 */
import i18n from 'i18next';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isTypingTarget } from '../ui/focus.ts';
import { notify } from '../ui/prompts.ts';
import { closeWindow, createProject, openProject, save } from './actions.ts';
import { startRecoveryCopies } from './recovery.ts';
import { isDirty, projectStore, useProject } from './store.ts';

export function useProjectChrome(): void {
  const { t } = useTranslation();
  const name = useProject((s) => s.project?.name);
  const dirty = useProject(isDirty);

  useEffect(() => {
    document.title = name === undefined ? t('app.name') : `${dirty ? '• ' : ''}${name} — ${t('app.name')}`;
  }, [name, dirty, t]);

  useEffect(() => {
    const stop = window.rezzo.on('app:close-requested', () => void closeWindow());
    void window.rezzo.invoke('app:listening');
    return stop;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const store = projectStore.getState();
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (key === 's') run(() => void save(e.shiftKey));
      else if (key === 'o') run(() => void openProject());
      else if (key === 'n') run(() => void createProject());
      // Typing in a field keeps the field's own undo.
      else if (isTypingTarget(e.target)) return;
      else if (key === 'z' && !e.shiftKey) run(() => store.undo());
      else if (key === 'y' || (key === 'z' && e.shiftKey)) run(() => store.redo());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(keepRecoveryCopies, []);
}

/** Writes recovery copies of the open project's unsaved work until the function it returns is called. */
export function keepRecoveryCopies(): () => void {
  const copies = startRecoveryCopies({
    unsaved() {
      const state = projectStore.getState();
      return state.project && isDirty(state) ? { project: state.project, filePath: state.filePath } : null;
    },
    write: (project, filePath) => window.rezzo.invoke('project:autosave', project, filePath),
    discard: (projectId, filePath) => window.rezzo.invoke('project:discard-recovery', projectId, filePath),
    onFailing: (detail) => notify('error', i18n.t('errors.recovery', { detail })),
  });
  const unsubscribe = projectStore.subscribe((state, before) => {
    // Every finished save has removed the copy, also of work done while it ran, or since the same file was opened again.
    if (state.lastSave && state.lastSave !== before.lastSave) copies.saved(state.lastSave);
    else if (isDirty(before) && !isDirty(state)) copies.check();
  });
  return () => {
    unsubscribe();
    copies.stop();
  };
}
