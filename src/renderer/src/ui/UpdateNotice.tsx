import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { version as current } from '../../../../package.json';
import { UPDATE_CHECKS, type UpdateCheck } from '../../../shared/settings.ts';
import type { NewVersion } from '../../../shared/updates.ts';
import { setSettings, useSettings } from '../settings.ts';

/**
 * The card at the top of the home screen's side column: first a question
 * whether to look for new versions at all, then, when the user said yes and
 * GitHub has a newer one, a notice linking to its release page.
 */
export function UpdateNotice() {
  const { t } = useTranslation();
  const check = useSettings((s) => s.updateCheck);
  const [offer, setOffer] = useState<NewVersion | null>(null);

  useEffect(() => {
    if (check !== 'on') return;
    let live = true;
    // A failure is already in the log (main/ipc.ts); the notice just doesn't show.
    window.rezzo.invoke('app:new-version').then(
      (found) => live && setOffer(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [check]);

  if (check === 'ask') {
    return (
      <section className="update-card" aria-labelledby="update-question">
        <h2 id="update-question">{t('updates.question')}</h2>
        <p>{t('updates.questionText')}</p>
        <div className="buttons">
          <button type="button" className="primary" onClick={() => void setSettings({ updateCheck: 'on' })}>
            {t('updates.yes')}
          </button>
          <button type="button" onClick={() => void setSettings({ updateCheck: 'off' })}>
            {t('updates.no')}
          </button>
        </div>
      </section>
    );
  }

  if (check !== 'on' || !offer) return null;
  const dismiss = () => {
    setOffer(null);
    window.rezzo.invoke('app:dismiss-version', offer.version).catch(() => {});
  };
  return (
    <section className="update-card" aria-labelledby="update-title">
      <h2 id="update-title">
        <Trans i18nKey="updates.title" values={{ version: offer.version }} components={{ v: <span className="number" /> }} />
      </h2>
      <p>{t('updates.text', { current })}</p>
      <div className="buttons">
        {/* Opens in the browser (setWindowOpenHandler in main). */}
        <a className="button primary" href={offer.url} target="_blank" rel="noreferrer">
          {t('updates.open')}
        </a>
      </div>
      <button type="button" className="close" title={t('common.dismiss')} aria-label={t('common.dismiss')} onClick={dismiss}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
    </section>
  );
}

const SETTING_VALUES: readonly UpdateCheck[] = UPDATE_CHECKS.filter((c) => c !== 'ask');

/** Turning the check on or off, under the lists on the home screen; once the question in the card is answered. */
export function UpdateCheckSetting() {
  const { t } = useTranslation();
  const check = useSettings((s) => s.updateCheck);
  if (check !== 'on' && check !== 'off') return null;
  return (
    <div className="update-setting">
      <span id="update-check">{t('updates.setting')}</span>
      <div className="segmented" role="group" aria-labelledby="update-check">
        {SETTING_VALUES.map((value) => (
          <button key={value} type="button" aria-pressed={check === value} onClick={() => void setSettings({ updateCheck: value })}>
            {t(value === 'on' ? 'updates.on' : 'updates.off')}
          </button>
        ))}
      </div>
    </div>
  );
}
