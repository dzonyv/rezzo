/**
 * Suggested clips for the open episode: the ones in the cache when it opens,
 * and new ones when the user asks. They live in the episode's cache; the
 * project keeps only the ones the user dismissed (and the clips made), so
 * those don't come back.
 */
import { useMemo } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { SuggestRequest, SuggestResult } from '../../../shared/api.ts';
import type { Project } from '../../../shared/project.ts';
import { limitFor, shownSuggestions, type Suggestion } from '../../../shared/suggest.ts';
import { heardVoices } from '../../../shared/voices.ts';
import type { SuggestProgress } from '../../../shared/worker-api.ts';
import { flatOf, type FlatWord } from '../transcript/words.ts';
import { clearSelection, selectionStore, selectWords } from '../transcript/selection.ts';
import { seek } from '../player/playback.ts';
import { createClip } from './clips.ts';
import { projectStore, useProject } from './store.ts';
import { voicesStore } from './voices.ts';

interface Range {
  start: number;
  end: number;
}

export interface SuggestionsState {
  /** The project the rest is about; null with no project or no transcript. */
  projectId: string | null;
  status: 'idle' | 'running' | 'ready' | 'failed';
  progress: SuggestProgress | null;
  /** When the current phase of a run started (performance.now()), for how long is left. */
  phaseSince: number;
  /** All of them, best first; null until there are some. */
  suggestions: Suggestion[] | null;
  /** They were made before the words or voices last changed. */
  stale: boolean;
  error: 'download-failed' | 'failed' | null;
  /** Why it failed, for the error message. */
  detail: string | null;
  /** The suggestion whose words were last selected from its card or mark. */
  focus: Suggestion | null;
  /** The episode just opened and the cache hasn't answered yet. */
  loading: boolean;
  /** Which tab the episode screen's right column shows. */
  tab: 'clips' | 'suggestions';
}

const idle: Omit<SuggestionsState, 'tab'> = {
  projectId: null,
  status: 'idle',
  progress: null,
  phaseSince: 0,
  suggestions: null,
  stale: false,
  error: null,
  detail: null,
  focus: null,
  loading: false,
};
export const suggestionsStore = createStore<SuggestionsState>()(() => ({ ...idle, tab: 'clips' }));

export function useSuggestions<T>(select: (s: SuggestionsState) => T): T {
  return useStore(suggestionsStore, select);
}

export const showTab = (tab: SuggestionsState['tab']) => suggestionsStore.setState({ tab });

window.rezzo.on('suggest:progress', ({ projectId, progress }) => {
  const s = suggestionsStore.getState();
  if (s.projectId !== projectId || s.status !== 'running') return;
  const samePhase = s.progress?.phase === progress.phase;
  suggestionsStore.setState({ progress, phaseSince: samePhase ? s.phaseSince : performance.now() });
});

/** What main needs: the words, and who says them as the user has corrected it. */
function requestOf(project: Project, fresh = false): SuggestRequest | null {
  if (!project.source || !project.transcript) return null;
  const found = voicesStore.getState().voices;
  return {
    projectId: project.id,
    source: project.source,
    transcript: project.transcript,
    turns: found ? heardVoices(found, project.voices.edits).turns : null,
    fresh,
  };
}

/** Each run gets a number, so a late answer to an older one is ignored. */
let runs = 0;
/** Whether the running run has asked main yet; before that, it's only waiting for the voices. */
let asked = false;

/**
 * Resolves once the voices aren't being worked out: they're part of what the
 * suggestions are kept under, so asking before they're in would miss the
 * cache and say fresh suggestions are stale.
 */
function voicesSettled(): Promise<void> {
  return new Promise((resolve) => {
    if (voicesStore.getState().status !== 'running') return resolve();
    const stop = voicesStore.subscribe((s) => {
      if (s.status === 'running') return;
      stop();
      resolve();
    });
  });
}

/**
 * Reads the episode and suggests clips, downloading what's missing first.
 * `fresh` reads it again even when nothing changed, for different ones.
 */
export async function suggestClips(fresh = false): Promise<void> {
  const projectId = projectStore.getState().project?.id;
  if (!projectId) return;
  const id = ++runs;
  asked = false;
  suggestionsStore.setState({ projectId, status: 'running', progress: null, phaseSince: performance.now(), error: null, detail: null, loading: false });
  await voicesSettled();
  const project = projectStore.getState().project;
  const request = project?.id === projectId ? requestOf(project, fresh) : null;
  if (id !== runs) return;
  if (!project || !request) {
    suggestionsStore.setState({ status: suggestionsStore.getState().suggestions ? 'ready' : 'idle' });
    return;
  }
  // What the suggestions will be of; anything changed by the time they're in makes them stale.
  const readWords = project.transcript?.segments;
  const readEdits = project.voices.edits;
  const readVoices = voicesStore.getState().voices;
  let result: SuggestResult;
  try {
    asked = true;
    result = await window.rezzo.invoke('suggest:start', request);
  } catch (e) {
    result = { ok: false, error: 'failed', detail: e instanceof Error ? e.message : String(e) };
  }
  if (id !== runs) return;
  if (result.ok) {
    suggestionsStore.setState({ status: 'ready', progress: null, suggestions: result.suggestions, stale: false });
    const now = projectStore.getState().project;
    if (now?.transcript?.segments !== readWords || now?.voices.edits !== readEdits || voicesStore.getState().voices !== readVoices) checkStale();
  }
  else if (result.error === 'cancelled') suggestionsStore.setState({ status: suggestionsStore.getState().suggestions ? 'ready' : 'idle', progress: null });
  else suggestionsStore.setState({ status: 'failed', progress: null, error: result.error, detail: result.detail });
}

export function cancelSuggestions(): void {
  const s = suggestionsStore.getState();
  // Still waiting for the voices: nothing to stop in main, the run just doesn't go ahead.
  if (s.status === 'running' && !asked) {
    runs++;
    suggestionsStore.setState({ status: s.suggestions ? 'ready' : 'idle', progress: null });
    return;
  }
  void window.rezzo.invoke('suggest:cancel');
}

/** Asks main what the cache has for the open episode: on opening it, and whether it's stale after edits. */
async function readCache(onlyStale: boolean): Promise<void> {
  const id = ++runs;
  await voicesSettled();
  const project = projectStore.getState().project;
  const request = project && requestOf(project);
  if (id !== runs) return;
  if (!request) {
    suggestionsStore.setState({ loading: false });
    return;
  }
  const cached = await window.rezzo.invoke('suggest:cached', request).catch(() => null);
  if (id !== runs) return;
  if (!onlyStale) suggestionsStore.setState({ loading: false });
  if (!cached) return;
  if (onlyStale) suggestionsStore.setState({ stale: cached.stale });
  else suggestionsStore.setState({ status: 'ready', suggestions: cached.suggestions, stale: cached.stale });
}

/** The episode and transcript the suggestions belong to. Edited words or voices only make them stale. */
const inputsOf = (p: Project | null) => (p?.source && p.transcript ? `${p.id}|${p.source.fingerprint}|${p.transcript.createdAt}` : null);

/** Edits wait this long, so a burst of them asks the cache once. */
const EDIT_SETTLE_MS = 1500;
let settle: ReturnType<typeof setTimeout> | undefined;

/** After words or voices change, finds out whether the suggestions shown are stale now (or fresh again, after an undo). */
function checkStale(): void {
  clearTimeout(settle);
  settle = setTimeout(() => {
    const s = suggestionsStore.getState();
    if (s.suggestions && s.status === 'ready') void readCache(true);
  }, EDIT_SETTLE_MS);
}

projectStore.subscribe((s, prev) => {
  const now = inputsOf(s.project);
  if (now !== inputsOf(prev.project)) {
    clearTimeout(settle);
    if (suggestionsStore.getState().status === 'running') cancelSuggestions();
    runs++;
    suggestionsStore.setState(now && s.project ? { ...idle, projectId: s.project.id, loading: true } : idle);
    if (now) void readCache(false);
    return;
  }
  if (s.project?.transcript?.segments !== prev.project?.transcript?.segments || s.project?.voices.edits !== prev.project?.voices.edits) checkStale();
});
voicesStore.subscribe((s, prev) => {
  if (s.voices !== prev.voices) checkStale();
});

/** A selection made elsewhere is no longer the suggestion's. */
selectionStore.subscribe((s) => {
  if (s.anchor === null && suggestionsStore.getState().focus) suggestionsStore.setState({ focus: null });
});

/** All suggestions there are now: the ones found so far while it reads, else the last result. */
const currentSuggestions = (s: SuggestionsState): Suggestion[] | null =>
  s.status === 'running' && s.progress?.phase === 'read' && s.progress.found.length > 0 ? s.progress.found : s.suggestions;

/** The suggestions the list shows, best first: not dismissed, not made into a clip, at most ten per hour. */
export function useShownSuggestions(): Suggestion[] {
  const all = useSuggestions(currentSuggestions);
  const dismissed = useProject((s) => s.project?.suggestions.dismissed);
  const clips = useProject((s) => s.project?.clips);
  const duration = useProject((s) => s.project?.source?.duration ?? 0);
  return useMemo(() => shownSuggestions(all ?? [], [...(dismissed ?? []), ...(clips ?? [])], limitFor(duration)), [all, dismissed, clips, duration]);
}

/** The transcript's words a suggestion covers, as indices into the flat word list; null when its words are gone. */
function wordsOf(suggestion: Range): { first: number; last: number; words: FlatWord[] } | null {
  const transcript = projectStore.getState().project?.transcript;
  if (!transcript) return null;
  const { words } = flatOf(transcript.segments);
  const first = words.findIndex((w) => w.start >= suggestion.start - 1e-6);
  if (first < 0 || words[first]!.end > suggestion.end + 1e-6) return null;
  let last = first;
  while (last + 1 < words.length && words[last + 1]!.end <= suggestion.end + 1e-6) last++;
  return { first, last, words: words.slice(first, last + 1) };
}

/** Whether `s` is the suggestion picked last. */
export const isFocused = (focus: Suggestion | null, s: Range): boolean => focus !== null && focus.start === s.start && focus.end === s.end;

/** Whether the selected words are exactly a suggestion's: the selection bar then offers to dismiss it. */
export function isSuggestionSelection(focus: Suggestion | null, words: readonly FlatWord[]): focus is Suggestion {
  return focus !== null && words.length > 0 && Math.abs(words[0]!.start - focus.start) < 1e-6 && Math.abs(words.at(-1)!.end - focus.end) < 1e-6;
}

/** Selects the suggestion's words in the transcript, shows them, puts the player at its start, and shows its card. */
export function showSuggestion(suggestion: Suggestion): void {
  const found = wordsOf(suggestion);
  if (!found) return;
  const words = found.words;
  suggestionsStore.setState({ focus: suggestion, tab: 'suggestions' });
  selectWords(found.first, found.last);
  seek(words[0]!.start);
}

/** Makes the suggestion a clip, named after its title, and opens it. */
export function makeClip(suggestion: Suggestion): void {
  const found = wordsOf(suggestion);
  if (!found) return;
  suggestionsStore.setState({ focus: null });
  clearSelection();
  createClip(found.words, suggestion.title);
}

/** Dismisses a suggestion (one undo step); it stays dismissed after suggesting again. */
export function dismissSuggestion(range: Range): void {
  const { focus } = suggestionsStore.getState();
  if (isFocused(focus, range)) suggestionsStore.setState({ focus: null });
  projectStore.getState().edit('history.dismissSuggestion', (d) => void d.suggestions.dismissed.push({ start: range.start, end: range.end }));
}
