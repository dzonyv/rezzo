/**
 * Undo/redo over an immutable document.
 *
 * Every edit runs through Immer, which hands back the new document plus two
 * patch lists: what changed and how to change it back. Undo applies the
 * second list, redo the first. A gesture (dragging a slider, typing a name)
 * collects all its edits into one undo step.
 *
 * Every version of the document has a number, and undo and redo bring back
 * the version's number along with its contents. That's how the history
 * knows the saved version when it comes back to it: applying patches makes
 * a new object, so the objects themselves can't be compared.
 */
import { applyPatches, enablePatches, produceWithPatches, type Draft, type Patch } from 'immer';

enablePatches();

export interface HistoryEntry {
  label: string;
  patches: Patch[];
  inverse: Patch[];
  /** The version's number before the step and after it. */
  from: number;
  to: number;
}

const LIMIT = 200;

export class History<T extends object> {
  private current: T;
  private version = 0;
  /** The highest number given out; one is never used twice. */
  private lastVersion = 0;
  /** The number of each document handed out, for a save that finishes when the document has already moved on. */
  private readonly versions = new WeakMap<T, number>();
  private savedVersion: number | undefined;
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private gesture: HistoryEntry | undefined;

  constructor(state: T) {
    this.current = state;
    this.versions.set(state, this.version);
  }

  get state(): T {
    return this.current;
  }

  get undoLabel(): string | undefined {
    return this.gesture?.patches.length ? this.gesture.label : this.past.at(-1)?.label;
  }

  get redoLabel(): string | undefined {
    return this.future.at(-1)?.label;
  }

  /** Whether the document is the one that was last saved. */
  get isSaved(): boolean {
    return this.version === this.savedVersion;
  }

  /** `state` has been written to disk; it's a document this history had, not necessarily the current one. */
  markSaved(state: T): void {
    this.savedVersion = this.versions.get(state);
  }

  /** Applies an edit that undo can take back. Edits that change nothing leave no step. */
  edit(label: string, recipe: (draft: Draft<T>) => void): void {
    const [next, patches, inverse] = produceWithPatches(this.current, recipe);
    if (patches.length === 0) return;
    const from = this.version;
    this.moveTo(next as T, ++this.lastVersion);
    this.future = [];
    if (this.gesture) {
      this.gesture.patches.push(...patches);
      // Undoing a gesture reverts its last edit first.
      this.gesture.inverse.unshift(...inverse);
      this.gesture.to = this.version;
    } else {
      this.push({ label, patches, inverse, from, to: this.version });
    }
  }

  /** Edits until endGesture() become a single undo step. */
  beginGesture(label: string): void {
    this.endGesture();
    this.gesture = { label, patches: [], inverse: [], from: this.version, to: this.version };
  }

  endGesture(): void {
    const g = this.gesture;
    this.gesture = undefined;
    if (g && g.patches.length > 0) this.push(g);
  }

  undo(): boolean {
    this.endGesture();
    const entry = this.past.pop();
    if (!entry) return false;
    this.moveTo(applyPatches(this.current, entry.inverse), entry.from);
    this.future.push(entry);
    return true;
  }

  redo(): boolean {
    this.endGesture();
    const entry = this.future.pop();
    if (!entry) return false;
    this.moveTo(applyPatches(this.current, entry.patches), entry.to);
    this.past.push(entry);
    return true;
  }

  /**
   * Replaces the document without an undo step and forgets the history:
   * opening a file, or a result from a long job such as transcription.
   */
  reset(state: T): void {
    if (state !== this.current) this.moveTo(state, ++this.lastVersion);
    this.past = [];
    this.future = [];
    this.gesture = undefined;
  }

  private moveTo(state: T, version: number): void {
    this.current = state;
    this.version = version;
    this.versions.set(state, version);
  }

  private push(entry: HistoryEntry): void {
    this.past.push(entry);
    if (this.past.length > LIMIT) this.past.shift();
  }
}
