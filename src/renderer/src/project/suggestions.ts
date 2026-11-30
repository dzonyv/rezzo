/**
 * Suggested clips for the open episode: the ones in the cache when it opens,
 * and new ones when the user asks. They live in the episode's cache, not in
 * the project, so nothing here is undone or saved.
 */
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { SuggestRequest, SuggestResult } from '../../../shared/api.ts';
import type { Project } from '../../../shared/project.ts';
import type { Suggestion } from '../../../shared/suggest.ts';
import { heardVoices } from '../../../shared/voices.ts';
import type { SuggestProgress } from '../../../shared/worker-api.ts';
import { flatOf } from '../transcript/words.ts';
import { selectWords } from '../transcript/selection.ts';
import { seek } from '../player/playback.ts';
import { projectStore } from './store.ts';
import { voicesStore } from './voices.ts';

export interface SuggestionsState {
  /** The project the rest is about; null with no project or no transcript. */
  projectId: string | null;
  status: 'idle' | 'running' | 'ready' | 'failed';
  progress: SuggestProgress | null;
  /** Best first; null until there are some. */
  suggestions: Suggestion[] | null;
  /** The cached suggestions were made before the words or voices last changed. */
  stale: boolean;
  error: 'download-failed' | 'failed' | null;
  /** Why it failed, for the error message. */
  detail: string | null;
}

const idle: SuggestionsState = { projectId: null, status: 'idle', progress: null, suggestions: null, stale: false, error: null, detail: null };
export const suggestionsStore = createStore<SuggestionsState>()(() => idle);

export function useSuggestions<T>(select: (s: SuggestionsState) => T): T {
  return useStore(suggestionsStore, select);
}

window.rezzo.on('suggest:progress', ({ projectId, progress }) => {
  const s = suggestionsStore.getState();
  if (s.projectId === projectId && s.status === 'running') suggestionsStore.setState({ progress });
});

/** What main needs: the words, and who says them as the user has corrected it. */
function requestOf(project: Project): SuggestRequest | null {
  if (!project.source || !project.transcript) return null;
  const found = voicesStore.getState().voices;
  return {
    projectId: project.id,
    source: project.source,
    transcript: project.transcript,
    turns: found ? heardVoices(found, project.voices.edits).turns : null,
  };
}

/** Each run gets a number, so a late answer to an older one is ignored. */
let runs = 0;

/** Reads the episode and suggests clips, downloading what's missing first. */
export async function suggestClips(): Promise<void> {
  const project = projectStore.getState().project;
  const request = project && requestOf(project);
  if (!request) return;
  const id = ++runs;
  suggestionsStore.setState({ projectId: request.projectId, status: 'running', progress: null, error: null, detail: null });
  let result: SuggestResult;
  try {
    result = await window.rezzo.invoke('suggest:start', request);
  } catch (e) {
    result = { ok: false, error: 'failed', detail: e instanceof Error ? e.message : String(e) };
  }
  if (id !== runs) return;
  if (result.ok) suggestionsStore.setState({ status: 'ready', progress: null, suggestions: result.suggestions, stale: false });
  else if (result.error === 'cancelled') suggestionsStore.setState({ status: suggestionsStore.getState().suggestions ? 'ready' : 'idle', progress: null });
  else suggestionsStore.setState({ status: 'failed', progress: null, error: result.error, detail: result.detail });
}

export function cancelSuggestions(): void {
  void window.rezzo.invoke('suggest:cancel');
}

/** Shows what the cache has for the episode that just opened. */
async function loadCached(project: Project): Promise<void> {
  const request = requestOf(project);
  if (!request) return;
  const id = ++runs;
  const cached = await window.rezzo.invoke('suggest:cached', request).catch(() => null);
  if (id !== runs || !cached) return;
  suggestionsStore.setState({ status: 'ready', suggestions: cached.suggestions, stale: cached.stale });
}

/** The episode and transcript the suggestions belong to. Edited words keep them (marked stale in the cache). */
const inputsOf = (p: Project | null) => (p?.source && p.transcript ? `${p.id}|${p.source.fingerprint}|${p.transcript.createdAt}` : null);

projectStore.subscribe((s, prev) => {
  const now = inputsOf(s.project);
  if (now === inputsOf(prev.project)) return;
  if (suggestionsStore.getState().status === 'running') cancelSuggestions();
  runs++;
  suggestionsStore.setState(now && s.project ? { ...idle, projectId: s.project.id } : idle);
  if (now && s.project) void loadCached(s.project);
});

/** Selects the suggestion's words in the transcript, shows them and puts the player at its start. */
export function showSuggestion(suggestion: Suggestion): void {
  const transcript = projectStore.getState().project?.transcript;
  if (!transcript) return;
  const { words } = flatOf(transcript.segments);
  const first = words.findIndex((w) => w.start >= suggestion.start - 1e-6);
  let last = first;
  while (last + 1 < words.length && words[last + 1]!.end <= suggestion.end + 1e-6) last++;
  if (first < 0 || words[first]!.end > suggestion.end + 1e-6) return;
  selectWords(first, last);
  seek(words[first]!.start);
}
