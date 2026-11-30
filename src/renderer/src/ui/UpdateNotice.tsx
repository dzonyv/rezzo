import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { version as current } from '../../../../package.json';
import { UPDATE_CHECKS, type UpdateCheck } from '../../../shared/settings.ts';
import { RELEASES_PAGE, secondsLeft, type InstallState, type NewVersion } from '../../../shared/updates.ts';
import { formatBytes, formatDuration, localeOf } from '../format.ts';
import { setSettings, useSettings } from '../settings.ts';

/** The ✕ in a card's corner. */
function CloseButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="close" title={t('common.dismiss')} aria-label={t('common.dismiss')} onClick={onClick}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** The version in a card's heading, in yellow figures. */
const VERSION_MARK = { v: <span className="number" /> };

/** A link to a release page; it opens in the browser (setWindowOpenHandler in main). */
function ReleaseLink({ url, className, children }: { url: string; className: string; children: string }) {
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

const releasePage = (version: string): string => (version ? `${RELEASES_PAGE}/tag/v${version}` : `${RELEASES_PAGE}/latest`);

/** Versions whose card was put away this run with Later or ✕; the home screen is mounted again often. */
const putAway = new Set<string>();

/**
 * The card at the top of the home screen's side column: first a question
 * whether to look for new versions at all; then, when the user said yes and
 * GitHub has a newer one, a notice offering to download and install it (a
 * link to its page when run from source); then its download, and the
 * button that installs it.
 */
export function UpdateNotice() {
  const { t, i18n } = useTranslation();
  const check = useSettings((s) => s.updateCheck);
  const [offer, setOffer] = useState<NewVersion | null>(null);
  // Null until main says, so the offer isn't drawn with the wrong buttons first.
  const [install, setInstall] = useState<InstallState | null>(null);
  // Only to draw the card again after something is put away.
  const [, setPutAwayCount] = useState(0);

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

  useEffect(() => {
    let live = true;
    const stop = window.rezzo.on('update:changed', setInstall);
    window.rezzo.invoke('update:state').then(
      (found) => live && setInstall(found),
      () => {},
    );
    return () => {
      live = false;
      stop();
    };
  }, []);

  const putAwayNow = (version: string) => {
    putAway.add(version);
    setPutAwayCount((n) => n + 1);
  };
  const dismiss = (version: string) => {
    putAwayNow(version);
    window.rezzo.invoke('app:dismiss-version', version).catch(() => {});
  };
  const download = () => {
    window.rezzo.invoke('update:download').catch(() => {});
  };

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

  if (install?.phase === 'downloading') {
    const locale = localeOf(i18n.language);
    const left = secondsLeft(install);
    const percent = install.total > 0 ? Math.round((install.transferred / install.total) * 100) : 0;
    return (
      <section className="update-card" aria-labelledby="update-title">
        <h2 id="update-title">
          <Trans i18nKey="updates.downloading" values={{ version: install.version }} components={VERSION_MARK} />
        </h2>
        <div className="bar" role="progressbar" aria-labelledby="update-title" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <i style={{ width: `${percent}%` }} />
        </div>
        <div className="progress">
          <span>{install.total > 0 && t('updates.progress', { done: formatBytes(install.transferred, locale), total: formatBytes(install.total, locale) })}</span>
          <span>{left !== null && t('updates.left', { left: formatDuration(Math.ceil(left)) })}</span>
        </div>
        <p>{t('updates.keepWorking')}</p>
        <div className="buttons">
          <button type="button" onClick={() => void window.rezzo.invoke('update:cancel').catch(() => {})}>
            {t('common.cancel')}
          </button>
        </div>
      </section>
    );
  }

  if (install?.phase === 'ready') {
    if (putAway.has(install.version)) return null;
    return (
      <section className="update-card" aria-labelledby="update-title">
        <h2 id="update-title">
          <Trans i18nKey="updates.ready" values={{ version: install.version }} components={VERSION_MARK} />
        </h2>
        <p>{t('updates.readyText')}</p>
        <div className="buttons">
          <button type="button" className="primary" onClick={() => void window.rezzo.invoke('update:install').catch(() => {})}>
            {t('updates.restart')}
          </button>
          <button type="button" onClick={() => putAwayNow(install.version)}>
            {t('updates.later')}
          </button>
        </div>
      </section>
    );
  }

  if (install?.phase === 'failed' && !putAway.has(install.version)) {
    return (
      <section className="update-card" aria-labelledby="update-title">
        <h2 id="update-title">{t('updates.failed')}</h2>
        <p>{t('updates.failedText')}</p>
        <div className="buttons">
          <button type="button" className="primary" onClick={download}>
            {t('updates.retry')}
          </button>
          <ReleaseLink url={releasePage(install.version)} className="quiet">
            {t('updates.open')}
          </ReleaseLink>
        </div>
        <CloseButton onClick={() => dismiss(install.version)} />
      </section>
    );
  }

  if (check !== 'on' || !offer || !install || putAway.has(offer.version)) return null;
  const installable = install.phase !== 'unavailable';
  return (
    <section className="update-card" aria-labelledby="update-title">
      <h2 id="update-title">
          <Trans i18nKey="updates.title" values={{ version: offer.version }} components={VERSION_MARK} />
        </h2>
      <p>{t(installable ? 'updates.textInstall' : 'updates.text', { current })}</p>
      <div className="buttons">
        {installable ? (
          <>
            <button type="button" className="primary" onClick={download}>
              {t('updates.install')}
            </button>
            <ReleaseLink url={offer.url} className="quiet">
              {t('updates.whatsNew')}
            </ReleaseLink>
          </>
        ) : (
          <ReleaseLink url={offer.url} className="button primary">
            {t('updates.open')}
          </ReleaseLink>
        )}
      </div>
      <CloseButton onClick={() => dismiss(offer.version)} />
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
