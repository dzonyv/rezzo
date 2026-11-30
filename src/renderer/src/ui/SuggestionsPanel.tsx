import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SuggestStatus } from '../../../shared/api.ts';
import type { SuggestProgress } from '../../../shared/worker-api.ts';
import { formatDuration } from '../format.ts';
import { cancelSuggestions, showSuggestion, suggestClips, useSuggestions } from '../project/suggestions.ts';

/**
 * Suggested clips, plainly: a button to ask, the progress, and the list,
 * best first. Clicking one selects its words in the transcript, where the
 * selection bar makes the clip.
 */
export function SuggestionsPanel() {
  const { t } = useTranslation();
  const status = useSuggestions((s) => s.status);
  const progress = useSuggestions((s) => s.progress);
  const suggestions = useSuggestions((s) => s.suggestions);
  const error = useSuggestions((s) => s.error);
  const detail = useSuggestions((s) => s.detail);
  const [setup, setSetup] = useState<SuggestStatus | null>(null);

  useEffect(() => {
    if (status !== 'running') void window.rezzo.invoke('suggest:status').then(setSetup, () => setSetup(null));
  }, [status]);

  return (
    <section className="suggestions">
      {status === 'running' ? (
        <div className="suggest-progress" role="status">
          <span>{progressText(t, progress)}</span>
          <button type="button" onClick={cancelSuggestions}>
            {t('suggest.cancel')}
          </button>
        </div>
      ) : (
        <div className="suggest-start">
          {suggestions === null && <p>{t('suggest.help')}</p>}
          {status === 'failed' && (
            <p className="warning" role="alert">
              {t(error === 'download-failed' ? 'suggest.downloadFailed' : 'suggest.failed', { detail })}
            </p>
          )}
          <button type="button" className={suggestions === null ? 'primary' : undefined} onClick={() => void suggestClips()}>
            {t(status === 'failed' ? 'suggest.retry' : suggestions === null ? 'suggest.start' : 'suggest.again')}
          </button>
          {setup && setup.downloadBytes > 0 && <p className="dim">{t('suggest.download', { size: (setup.downloadBytes / 1e9).toFixed(1) })}</p>}
          {setup?.device === 'cpu' && <p className="dim">{t('suggest.cpu')}</p>}
        </div>
      )}
      {suggestions?.length === 0 && status !== 'running' && <p className="dim">{t('suggest.none')}</p>}
      {suggestions && suggestions.length > 0 && (
        <ol className="suggestion-list">
          {suggestions.map((s) => (
            <li key={`${s.start}-${s.end}`}>
              <button type="button" title={t('suggest.show')} onClick={() => showSuggestion(s)}>
                <span className="title">{s.title}</span>
                <span className="meta">
                  {formatDuration(s.start)} · {formatDuration(s.end - s.start)}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function progressText(t: TFunction, p: SuggestProgress | null): string {
  if (!p) return t('suggest.phase.starting');
  switch (p.phase) {
    case 'download':
      return t('suggest.phase.download', { received: Math.round(p.received / 1e6), total: Math.round(p.total / 1e6) });
    case 'read':
      return t('suggest.phase.read', { done: Math.min(p.done + 1, p.total), total: p.total });
    default:
      return t(`suggest.phase.${p.phase}`);
  }
}
