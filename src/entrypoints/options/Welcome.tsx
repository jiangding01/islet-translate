import { useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { i18n } from '#i18n';
import { Select } from '@/components/Select';
import { useConfig } from '@/lib/config/use-config';
import { describeError } from '@/lib/error-messages';
import type { AppError } from '@/lib/errors';
import type { LanguageCode } from '@/lib/languages';
import { TARGET_OPTIONS } from './GeneralPage';
import { admin } from './hooks';
import styles from './options.module.css';
import local from './welcome.module.css';
import { welcomeSample } from './welcome-sample';

// The welcome page after a first install (M4-F, docs/plans/m4f-onboarding.md): pick the
// target language, see the sample translated, learn the three shortcuts.

/**
 * The sample always goes to Google, whatever the default engine: `provider.test` reads only
 * the draft, and another engine could be an AI service without a key, a custom one without
 * access, or a paid one.
 */
export const SAMPLE_DRAFT = { engine: 'google', baseURL: '', model: '' } as const;

// Key table only: the copy is looked up at render.
const TIPS = [
  { command: 'translate-page', label: 'options.welcome.tipPage' },
  { command: 'translate-selection', label: 'options.welcome.tipSelection' },
  { command: 'open-palette', label: 'options.welcome.tipPalette' },
] as const;

type Sample =
  | { status: 'loading'; target: LanguageCode }
  | { status: 'ok'; target: LanguageCode; text: string }
  | { status: 'fail'; target: LanguageCode; error: AppError };

/** The sample translation; only the latest request's reply is shown. */
function useSample() {
  const [sample, setSample] = useState<Sample>();
  const latest = useRef(0);
  // Unmounted: a reply still on its way is dropped.
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );
  const run = useCallback(async (target: LanguageCode) => {
    const current = ++latest.current;
    setSample({ status: 'loading', target });
    const result = await admin.test({ ...SAMPLE_DRAFT, sample: welcomeSample(target).text });
    // provider.test has no cancel or queue: a request for an earlier language may come back
    // after the latest one, and must not put the card back on that language.
    if (current !== latest.current) return;
    setSample(
      result.ok
        ? { status: 'ok', target, text: result.data.text }
        : { status: 'fail', target, error: result.error },
    );
  }, []);
  return { sample, run };
}

/**
 * The keys Chrome assigned, by command name ('' when none); undefined while loading or when
 * Chrome cannot tell (then the rows show no key at all, rather than a false "未设置").
 */
function useShortcuts(): Record<string, string> | undefined {
  const [keys, setKeys] = useState<Record<string, string>>();
  useEffect(() => {
    let live = true;
    browser.commands
      .getAll()
      .then((commands) => {
        if (live)
          setKeys(Object.fromEntries(commands.map((c) => [c.name ?? '', c.shortcut ?? ''])));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return keys;
}

/**
 * Whether the button is pinned to the toolbar (`action.getUserSettings`, kept current by
 * `onUserSettingsChanged`); undefined while unknown or when Chrome cannot tell.
 */
function useOnToolbar(): boolean | undefined {
  const [onToolbar, setOnToolbar] = useState<boolean>();
  useEffect(() => {
    let live = true;
    // Any part may be missing (no action API, an older Chrome without the event).
    const action = browser.action as typeof browser.action | undefined;
    const read = (settings: { isOnToolbar?: boolean }) => {
      if (live && typeof settings.isOnToolbar === 'boolean') setOnToolbar(settings.isOnToolbar);
    };
    try {
      action?.getUserSettings().then(read, () => {});
      action?.onUserSettingsChanged?.addListener(read);
    } catch {}
    return () => {
      live = false;
      try {
        action?.onUserSettingsChanged?.removeListener(read);
      } catch {}
    };
  }, []);
  return onToolbar;
}

/** "开始使用": closes this tab, or the window when the tab cannot be found. */
async function closeWelcome() {
  try {
    const tab = await browser.tabs.getCurrent();
    if (tab?.id !== undefined) {
      await browser.tabs.remove(tab.id);
      return;
    }
  } catch {}
  window.close();
}

export function Welcome() {
  const { state, patch } = useConfig();
  const target = state.status === 'ready' ? state.snapshot.data.language.target : undefined;
  const { sample, run } = useSample();
  const keys = useShortcuts();
  const onToolbar = useOnToolbar();
  const [saveError, setSaveError] = useState<AppError>();
  const saving = useRef(0);

  // The sample follows the saved target language: once it is known, then on every change
  // that reaches storage (the background translates into the saved one). A failed save never
  // changes it, and whichever save lands last decides, in whatever order replies come back.
  useEffect(() => {
    if (target) void run(target);
  }, [target, run]);

  async function changeTarget(value: LanguageCode) {
    const current = ++saving.current;
    setSaveError(undefined);
    const result = await patch([{ path: 'language.target', value }]);
    // Only the latest change counts: an earlier save coming back late says nothing about it.
    if (current !== saving.current) return;
    if (result.ok) setSaveError(undefined);
    else setSaveError(result.error);
  }

  const source = welcomeSample(sample?.target ?? target ?? 'en');
  return (
    <div className={local.page}>
      <main className={local.column}>
        <div className={local.brand}>
          <span aria-hidden="true" className={local.brandDot} />
          <span>{i18n.t('manifest.name')}</span>
        </div>
        <h1 className={local.headline}>{i18n.t('options.welcome.headline')}</h1>

        {state.status === 'error' && (
          <p className={local.error} role="alert">
            {describeError(state.error, i18n.t('errors.config.readFailed'))}
          </p>
        )}
        {target && (
          <section className={styles.card}>
            <div className={styles.settingRow}>
              <label
                id="welcome-target-label"
                htmlFor="welcome-target"
                className={styles.settingName}
              >
                {i18n.t('options.welcome.target')}
              </label>
              <Select
                id="welcome-target"
                labelledBy="welcome-target-label"
                align="end"
                minWidth={200}
                value={target}
                options={TARGET_OPTIONS}
                onChange={(value) => void changeTarget(value)}
              />
            </div>
            {saveError && (
              <p className={local.saveError} role="alert">
                {describeError(saveError, i18n.t('errors.config.writeFailed'))}
              </p>
            )}
          </section>
        )}
        {sample && (
          <section className={`${styles.card} ${local.sample}`}>
            <span className={local.tag}>{i18n.t('options.welcome.sampleLabel')}</span>
            <div className={local.sampleText}>
              <span lang={source.lang} className={local.source}>
                {source.text}
              </span>
              {/* The live region reads the progress and the translation; a failure is an
                  alert of its own next to it, never nested in it. */}
              <span className={local.result} aria-live="polite">
                {sample.status === 'loading' && (
                  <span className={local.pending}>
                    <Spinner />
                    {i18n.t('options.welcome.translating')}
                  </span>
                )}
                {sample.status === 'ok' && (
                  <span lang={sample.target} className={local.translation}>
                    <span className={styles.appear}>{sample.text}</span>
                  </span>
                )}
              </span>
              {sample.status === 'fail' && (
                <span className={local.fail}>
                  <span className={local.failText} role="alert">
                    {describeError(sample.error, i18n.t('errors.action.connectFailed'))}
                  </span>
                  <button
                    type="button"
                    className={styles.ghostSmall}
                    onClick={() => void run(sample.target)}
                  >
                    {i18n.t('options.welcome.retry')}
                  </button>
                </span>
              )}
            </div>
            {sample.status === 'loading' && (
              <span aria-hidden="true" className={local.track}>
                <span className={styles.sweep} />
              </span>
            )}
          </section>
        )}

        <section className={styles.card}>
          {TIPS.map(({ command, label }) => {
            const key = keys?.[command];
            return (
              <div key={command} className={local.tip}>
                <span className={styles.settingName}>{i18n.t(label)}</span>
                {key ? (
                  <kbd className={local.kbd}>{key}</kbd>
                ) : (
                  keys && (
                    <button
                      type="button"
                      className={`${styles.textButton} ${local.setKey}`}
                      onClick={() =>
                        void browser.tabs.create({ url: 'chrome://extensions/shortcuts' })
                      }
                    >
                      {`${i18n.t('options.welcome.noShortcut')} · ${i18n.t('options.welcome.setShortcut')}`}
                    </button>
                  )
                )}
              </div>
            );
          })}
        </section>

        {onToolbar === false && (
          <p className={local.pin}>
            <InfoIcon />
            <span>{i18n.t('options.welcome.pin')}</span>
          </p>
        )}

        <div className={local.actions}>
          <button
            type="button"
            className={`${styles.primary} ${local.start}`}
            onClick={() => void closeWelcome()}
          >
            {i18n.t('options.welcome.start')}
          </button>
          <button
            type="button"
            className={`${styles.textButton} ${local.more}`}
            // The settings page proper: a new load without `?welcome`, which openOptionsPage can
            // reuse later; no history entry, so Back never returns to the welcome page.
            onClick={() => location.replace('options.html#general')}
          >
            {i18n.t('options.welcome.more')}
          </button>
        </div>
      </main>
    </div>
  );
}

function Spinner() {
  return (
    <svg
      aria-hidden="true"
      className={local.spinner}
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <path d="M7 1.5a5.5 5.5 0 1 1-5.5 5.5" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 7.2v3.8" />
      <circle cx="8" cy="5" r=".5" fill="currentColor" />
    </svg>
  );
}
