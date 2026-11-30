import type { TFunction } from 'i18next';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SuggestStatus } from '../../../shared/api.ts';
import { voicesIn, type Suggestion } from '../../../shared/suggest.ts';
import type { SuggestProgress } from '../../../shared/worker-api.ts';
import { formatBytes, formatDuration, localeOf } from '../format.ts';
import { cancelSuggestions, dismissSuggestion, isFocused, makeClip, showSuggestion, suggestClips, useShownSuggestions, useSuggestions } from '../project/suggestions.ts';
import { useHeardVoices } from '../project/voices.ts';
import { voiceColor } from '../voice-colors.ts';

/**
 * The Suggestions tab: the first-run card until there are suggestions, the
 * download and reading with Cancel while it runs (suggestions show up as
 * each part is read), then a card per suggestion, best first. Clicking a
 * card selects its words in the transcript.
 */
export function SuggestionsPanel() {
  const { t } = useTranslation();
  const status = useSuggestions((s) => s.status);
  const all = useSuggestions((s) => s.suggestions);
  const stale = useSuggestions((s) => s.stale);
  const error = useSuggestions((s) => s.error);
  const detail = useSuggestions((s) => s.detail);
  const shown = useShownSuggestions();
  const loading = useSuggestions((s) => s.loading);
  const [setup, setSetup] = useState<SuggestStatus | null>(null);

  useEffect(() => {
    if (status !== 'running') void window.rezzo.invoke('suggest:status').then(setSetup, () => setSetup(null));
  }, [status]);

  const running = status === 'running';
  return (
    <section className="suggestions">
      {running ? (
        <Running />
      ) : status === 'failed' ? (
        <div className="suggest-box" role="alert">
          <p className="warning">{t(error === 'download-failed' ? 'suggest.downloadFailed' : 'suggest.failed', { detail })}</p>
          <button type="button" className="primary" onClick={() => void suggestClips()}>
            {t('suggest.retry')}
          </button>
        </div>
      ) : all === null ? (
        // Until the cache has answered, nothing: it may have suggestions already.
        !loading && <FirstRun setup={setup} />
      ) : (
        <div className="suggest-head">
          <span>{t('suggest.fromTranscript')}</span>
          <button type="button" className="small" title={t('suggest.againHelp')} onClick={() => void suggestClips(true)}>
            {t('suggest.again')}
          </button>
        </div>
      )}
      {stale && !running && all !== null && (
        <div className="suggest-stale" role="status">
          <span>{t('suggest.stale')}</span>
          <button type="button" className="small" onClick={() => void suggestClips()}>
            {t('suggest.again')}
          </button>
        </div>
      )}
      {shown.length > 0 && (
        <ol className="suggestion-list" aria-label={t('suggest.tab')}>
          {shown.map((s, i) => (
            <SuggestionCard key={`${s.start}-${s.end}`} suggestion={s} rank={i + 1} />
          ))}
        </ol>
      )}
      {!running && all !== null && shown.length === 0 && <p className="dim">{t(all.length === 0 ? 'suggest.none' : 'suggest.noMore')}</p>}
      {!running && !loading && all === null && setup?.device === 'cpu' && (
        <div className="suggest-box">
          <h3>{t('suggest.cpuTitle')}</h3>
          <p>{t('suggest.cpu')}</p>
        </div>
      )}
    </section>
  );
}

/** What it does, what it downloads, and that nothing leaves the computer. */
function FirstRun({ setup }: { setup: SuggestStatus | null }) {
  const { t, i18n } = useTranslation();
  const download = setup !== null && setup.downloadBytes > 0;
  return (
    <div className="suggest-box">
      <h3>{t('suggest.title')}</h3>
      <p>{t('suggest.help')}</p>
      <p className="dim">
        {download && `${t('suggest.download', { size: formatBytes(setup.downloadBytes, localeOf(i18n.language)) })} `}
        {t('suggest.private')}
      </p>
      <button type="button" className="primary" onClick={() => void suggestClips()}>
        {t(download ? 'suggest.downloadAndStart' : 'suggest.start')}
      </button>
    </div>
  );
}

/** The phase it's in, a bar, how far and how long is left, and Cancel. */
function Running() {
  const { t, i18n } = useTranslation();
  const progress = useSuggestions((s) => s.progress);
  const since = useSuggestions((s) => s.phaseSince);
  // Once a second, so how long is left counts down between reports.
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { title, fraction, line } = describe(t, localeOf(i18n.language), progress, (now - since) / 1000);
  return (
    <div className="suggest-box" role="status">
      <h3>{title}</h3>
      <div className={fraction === null ? 'bar busy' : 'bar'}>
        <i style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }} />
      </div>
      {line && <span className="dim mono">{line}</span>}
      <button type="button" onClick={cancelSuggestions}>
        {t('suggest.cancel')}
      </button>
    </div>
  );
}

/** "40 s" or "3 min", rounded the way a person would say it. */
function about(t: TFunction, seconds: number): string {
  return seconds < 60 ? t('suggest.seconds', { n: Math.max(10, Math.round(seconds / 10) * 10) }) : t('suggest.minutes', { n: Math.round(seconds / 60) });
}

/** How long is left, from how fast it went so far; nothing until there's enough to go on. */
function left(t: TFunction, done: number, total: number, elapsed: number): string | null {
  if (done <= 0 || done >= total || elapsed < 3) return null;
  return t('suggest.left', { time: about(t, (elapsed / done) * (total - done)) });
}

function describe(t: TFunction, locale: string, p: SuggestProgress | null, elapsed: number): { title: string; fraction: number | null; line: string | null } {
  if (!p) return { title: t('suggest.phase.starting'), fraction: null, line: null };
  switch (p.phase) {
    case 'download': {
      const amount = t('suggest.amount', { done: formatBytes(p.received, locale), total: formatBytes(p.total, locale) });
      const rest = left(t, p.received, p.total, elapsed);
      return { title: t('suggest.phase.download'), fraction: p.received / p.total, line: rest ? t('suggest.progressLine', { what: amount, left: rest }) : amount };
    }
    case 'read': {
      const parts = t('suggest.parts', { done: p.done, total: p.total });
      const rest = left(t, p.done, p.total, elapsed);
      return { title: t('suggest.phase.read'), fraction: p.done / p.total, line: rest ? t('suggest.progressLine', { what: parts, left: rest }) : parts };
    }
    case 'load':
      return { title: t('suggest.phase.load'), fraction: null, line: null };
    case 'rank':
      return { title: t('suggest.phase.rank'), fraction: null, line: null };
  }
}

function SuggestionCard({ suggestion: s, rank }: { suggestion: Suggestion; rank: number }) {
  const { t } = useTranslation();
  const heard = useHeardVoices();
  const focus = useSuggestions((x) => x.focus);
  const on = isFocused(focus, s);
  const card = useRef<HTMLLIElement>(null);
  // Picked on the episode strip: the card comes into view.
  useEffect(() => {
    if (on) card.current?.scrollIntoView({ block: 'nearest' });
  }, [on]);
  const voices = heard ? voicesIn(s, heard.turns) : [];
  return (
    <li ref={card} className={on ? 'suggestion on' : 'suggestion'}>
      <button type="button" className="open" title={t('suggest.show')} onClick={() => showSuggestion(s)}>
        <span className="rank">{rank}</span>
        <span className="title">{s.title}</span>
        <span className="meta">
          <span className="mono">{t('suggest.at', { start: formatDuration(s.start), length: formatDuration(s.end - s.start) })}</span>
          {voices.map((v) => (
            <i key={v} className="voice-dot" style={{ background: voiceColor(v) }} />
          ))}
        </span>
      </button>
      <div className="actions">
        <button type="button" className="primary small" onClick={() => makeClip(s)}>
          {t('clips.create')}
        </button>
        <div className="spacer" />
        <button type="button" className="icon" aria-label={t('suggest.dismiss')} title={t('suggest.dismiss')} onClick={() => dismissSuggestion(s)}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>
      </div>
    </li>
  );
}
