import { useRef, useState } from 'react';
import { i18n } from '#i18n';
import { takesApiKey } from '@/lib/config/engine-fields';
import {
  type ConfigV1,
  type CustomProviderId,
  type Engine,
  MAX_CUSTOM_PROVIDERS,
} from '@/lib/config/types';
import { useConfig } from '@/lib/config/use-config';
import { builtinName, engineEntries } from '@/lib/engine-view';
import { AddServiceDialog } from './AddServiceDialog';
import { CacheSection } from './CacheSection';
import { EngineItem } from './EngineItem';
import { useRefocus, useSecretStatuses } from './hooks';
import { PlusIcon } from './icons';
import { useLocalPacks } from './local-packs';
import { useNotice } from './notice';
import styles from './options.module.css';

export function ServicesPage({ config }: { config: ConfigV1 }) {
  const { patch } = useConfig();
  const notice = useNotice();
  const { statuses, refresh } = useSecretStatuses();
  const [expanded, setExpanded] = useState<Engine | undefined>(config.translation.engine);
  const [fresh, setFresh] = useState<CustomProviderId>();
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const sectionRef = useRef<HTMLElement>(null);

  const local = useLocalPacks(config.language.target);
  // Shown until the browser is known not to have it: then only when it is the default, so the
  // row can say why nothing is translated.
  const entries = engineEntries(config).filter(
    ({ id }) =>
      id !== 'chrome-local' || local.packs?.supported !== false || id === config.translation.engine,
  );
  const customIds = Object.keys(config.customProviders);
  const full = customIds.length >= MAX_CUSTOM_PROVIDERS;
  const refocus = useRefocus(sectionRef, addButton, full);
  const firstCustom = entries.find((entry) => entry.custom)?.id;

  async function makeDefault(engine: Engine) {
    if (engine === config.translation.engine) return;
    const result = await patch([{ path: 'translation.engine', value: engine }]);
    if (result.ok) notice.saved(i18n.t('options.services.madeDefault'));
    else notice.failed(result.error);
  }

  async function remove(id: CustomProviderId) {
    const wasDefault = config.translation.engine === id;
    const result = await patch([{ path: 'customProviders', key: id, remove: true }]);
    if (!result.ok) {
      notice.failed(result.error, i18n.t('errors.action.deleteFailed'));
      return;
    }
    // The background deletes the provider's key. The host grant stays: Chrome does not let an
    // extension with content scripts on every site remove one (docs/known-issues.md, 4).
    setExpanded(undefined);
    refocus(addButton.current);
    notice.saved(
      wasDefault
        ? i18n.t('options.services.deletedFallback', [builtinName('google')])
        : i18n.t('options.services.deleted'),
    );
  }

  return (
    <>
      <section
        ref={sectionRef}
        tabIndex={-1}
        aria-labelledby="engines-title"
        className={`${styles.section} ${styles.quietFocus}`}
      >
        <div className={styles.sectionHead}>
          <div className={styles.sectionTitleRow}>
            <h2 id="engines-title" className={styles.sectionTitle}>
              {i18n.t('options.services.engines')}
            </h2>
            <span className={styles.headHint}>{i18n.t('options.services.enginesHint')}</span>
          </div>
          <button
            ref={addButton}
            type="button"
            className={styles.addButton}
            onClick={() => setAdding(true)}
            disabled={full}
            title={
              full
                ? i18n.t('options.services.limitReached', [String(MAX_CUSTOM_PROVIDERS)])
                : i18n.t('options.services.addTooltip')
            }
          >
            <PlusIcon />
            {i18n.t('options.services.addService')}
          </button>
        </div>

        <div className={styles.card}>
          {entries.map((entry) => (
            <div key={entry.id}>
              {entry.id === firstCustom && (
                <div className={styles.groupHead}>
                  <span>{i18n.t('options.services.customGroup')}</span>
                  <span>
                    {customIds.length} / {MAX_CUSTOM_PROVIDERS}
                  </span>
                </div>
              )}
              <EngineItem
                entry={entry}
                config={config}
                isDefault={config.translation.engine === entry.id}
                expanded={expanded === entry.id}
                fresh={fresh === entry.id}
                secret={takesApiKey(entry.id) ? statuses?.[entry.id] : undefined}
                secretUnknown={takesApiKey(entry.id) && statuses === undefined}
                local={entry.id === 'chrome-local' ? local : undefined}
                onToggle={() => {
                  setExpanded(expanded === entry.id ? undefined : entry.id);
                  // The highlight and the automatic test happen once, right after adding.
                  setFresh(undefined);
                }}
                onMakeDefault={() => void makeDefault(entry.id)}
                onSecretsChanged={refresh}
                onDelete={() => remove(entry.id as CustomProviderId)}
              />
            </div>
          ))}
        </div>
      </section>

      <CacheSection />

      <AddServiceDialog
        open={adding}
        origin={addButton.current}
        existingIds={customIds}
        onClose={() => {
          setAdding(false);
          refocus(addButton.current);
        }}
        onAdded={(id, granted) => {
          setAdding(false);
          refocus(addButton.current);
          setExpanded(id);
          setFresh(id);
          refresh();
          notice.saved(
            granted ? i18n.t('options.services.added') : i18n.t('options.services.addedPending'),
          );
        }}
      />
    </>
  );
}
