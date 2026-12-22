/**
 * Which word is being corrected, as an index into the flat word list. Not
 * part of the document; the corrections themselves are (project/transcript.ts).
 */
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

interface Editing {
  index: number | null;
  /**
   * Goes up with every start. The word's number alone can't tell one
   * correction from the next: after a join or a deletion the editor often
   * goes on at the same number, on a different word.
   */
  session: number;
}

export const editingStore = createStore<Editing>()(() => ({ index: null, session: 0 }));

export function useEditing(): Editing {
  return useStore(editingStore);
}

export function startEditing(index: number): void {
  editingStore.setState((s) => ({ index, session: s.session + 1 }));
}

export function stopEditing(): void {
  editingStore.setState({ index: null });
}

/** How a correction ends, and where the editor goes next. */
export type Finish =
  | { kind: 'cancel' }
  | { kind: 'done' | 'next' | 'previous' | 'nextUnsure' | 'previousUnsure' | 'joinPrevious' | 'joinNext'; text: string };
