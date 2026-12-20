import { useId, useRef } from 'react';
import { i18n } from '#i18n';
import type { LanguageCode } from '@/lib/languages';
import { localizedLanguageName } from '@/lib/ui-locale';
import type { LocalPackView, PackState } from './local-packs';
import { useNotice } from './notice';
import styles from './options.module.css';

/** What Chrome's on-device engine is, and the language packs it needs (M3e). */
export function LocalPackList({ view, target }: { view: LocalPackView; target: LanguageCode }) {
  const titleId = useId();
  const targetName = localizedLanguageName(target);
  return (
    <>
      <p className={styles.note}>{i18n.t('options.local.note')}</p>
      <div className={styles.packs}>
        <h3 id={titleId} className={styles.packsTitle}>
          {i18n.t('options.local.title', [targetName])}
        </h3>
        <ul aria-labelledby={titleId} className={styles.packList}>
          {view.rows.map(({ source, state }) => (
            <PackRow
              key={source}
              name={localizedLanguageName(source)}
              targetName={targetName}
              state={state}
              prepare={() => view.prepare(source)}
            />
          ))}
        </ul>
        <p className={styles.hint}>{i18n.t('options.local.footnote')}</p>
      </div>
    </>
  );
}

function PackRow({
  name,
  targetName,
  state,
  prepare,
}: {
  name: string;
  targetName: string;
  state: PackState;
  prepare(): Promise<boolean>;
}) {
  const notice = useNotice();
  const row = useRef<HTMLLIElement>(null);
  const { kind } = state;
  const failed = kind === 'failed';

  function start() {
    // First of all: the click is what allows the download, and it is spent by any await.
    const done = prepare();
    // The button goes away; the focus stays on its row.
    row.current?.focus();
    void done.then((ready) => {
      if (ready) notice.saved(i18n.t('options.local.ready', [name]));
    });
  }

  return (
    <li ref={row} tabIndex={-1} className={`${styles.pack} ${styles.quietFocus}`}>
      <span className={styles.packText}>
        <span className={styles.packName}>{name}</span>
        {kind === 'loading' ? (
          // The bar below says it to screen readers, without a message per percent.
          <span aria-hidden="true" className={styles.packSub}>
            {i18n.t('options.local.downloading', [String(state.percent)])}
          </span>
        ) : (
          <span
            role="status"
            className={failed ? `${styles.packSub} ${styles.packFailed}` : styles.packSub}
          >
            {subText(state, name, targetName)}
          </span>
        )}
      </span>
      {kind === 'ready' && (
        <span className={styles.packReady}>
          <span aria-hidden="true" className={styles.okDot} />
          {i18n.t('engine.status.ready')}
        </span>
      )}
      {(kind === 'checking' || kind === 'missing' || failed) && (
        <button
          type="button"
          className={styles.ghostStrong}
          disabled={kind === 'checking'}
          aria-label={
            failed
              ? i18n.t('options.local.retryAria', [name])
              : i18n.t('options.local.prepareAria', [name])
          }
          onClick={start}
        >
          {failed ? i18n.t('options.local.retry') : i18n.t('options.local.prepare')}
        </button>
      )}
      {kind === 'waiting' && (
        <span aria-hidden="true" className={styles.stripTrack}>
          <span className={styles.sweep} />
        </span>
      )}
      {kind === 'loading' && (
        <span
          role="progressbar"
          aria-label={name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={state.percent}
          className={styles.stripTrack}
        >
          <span className={styles.packFill} style={{ width: `${state.percent}%` }} />
        </span>
      )}
    </li>
  );
}

function subText(
  state: Exclude<PackState, { kind: 'loading' }>,
  name: string,
  targetName: string,
): string {
  switch (state.kind) {
    case 'checking':
    case 'missing':
      return i18n.t('options.local.size');
    case 'waiting':
      return state.slow ? i18n.t('options.local.waitingSlow') : i18n.t('options.local.waiting');
    case 'failed':
      return i18n.t('options.local.failed');
    case 'ready':
      return i18n.t('options.local.pair', [name, targetName]);
  }
}
