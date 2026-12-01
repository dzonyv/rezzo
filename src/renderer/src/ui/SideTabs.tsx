import { useTranslation } from 'react-i18next';
import { showTab, useShownSuggestions, useSuggestions } from '../project/suggestions.ts';
import { useProject } from '../project/store.ts';
import { ClipList } from './ClipList.tsx';
import { SuggestionsPanel } from './SuggestionsPanel.tsx';

/** The episode screen's right column: the clips made, and the suggested ones, as two tabs with how many each has. */
export function SideTabs() {
  const { t } = useTranslation();
  const tab = useSuggestions((s) => s.tab);
  const clips = useProject((s) => s.project?.clips.length ?? 0);
  const suggestions = useShownSuggestions().length;
  return (
    <>
      <div className="side-tabs" role="tablist" aria-label={t('editor.sideTabs')}>
        <button type="button" role="tab" id="side-tab-clips" aria-controls="side-panel" aria-selected={tab === 'clips'} onClick={() => showTab('clips')}>
          {t('clips.title')} <span className="count">{clips}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="side-tab-suggestions"
          aria-controls="side-panel"
          aria-selected={tab === 'suggestions'}
          onClick={() => showTab('suggestions')}
        >
          {t('suggest.tab')} {suggestions > 0 && <span className="count new">{suggestions}</span>}
        </button>
      </div>
      <div role="tabpanel" id="side-panel" className="side-panel" aria-labelledby={`side-tab-${tab}`}>
        {tab === 'clips' ? <ClipList titled={false} /> : <SuggestionsPanel />}
      </div>
    </>
  );
}
