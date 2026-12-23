import { useEffect, useId, useRef, useState } from 'react';
import { i18n } from '#i18n';
import { ProviderIcon } from '@/components/ProviderIcon';
import { DEFAULT_OPENAI_BASE_URL } from '@/lib/config/defaults';
import {
  engineFields,
  fieldChange,
  hasEditableBaseURL,
  takesApiKey,
} from '@/lib/config/engine-fields';
import { isExtraBodyValid } from '@/lib/config/extra-body';
import { type ThinkingKind, thinkingRule } from '@/lib/config/thinking-rules';
import {
  type ConfigChange,
  type ConfigV1,
  CUSTOM_PROVIDER_LIMITS,
  type Engine,
  isBuiltinEngine,
} from '@/lib/config/types';
import { useConfig } from '@/lib/config/use-config';
import { normalizeBaseURL, requiredHostPermission } from '@/lib/endpoint';
import {
  builtinName,
  customShort,
  type EngineEntry,
  engineReadiness,
  hostName,
  hostOf,
  permissionPattern,
} from '@/lib/engine-view';
import { describeError } from '@/lib/error-messages';
import { type AppError, appError } from '@/lib/errors';
import { requestHostPermission, useHostPermission } from '@/lib/host-permission';
import type { SecretStatusInfo } from '@/lib/messaging/protocol';
import { providerIconFor } from '@/lib/provider-icons';
import { moveFocus, useConfirmFocus } from './focus';
import { admin } from './hooks';
import { LocalPackList } from './LocalPackList';
import type { LocalPackView } from './local-packs';
import { useNotice } from './notice';
import styles from './options.module.css';
import { KEY_LINKS, testBlockedText } from './providers';
import { TestStrip } from './TestStrip';

interface Props {
  entry: EngineEntry;
  config: ConfigV1;
  isDefault: boolean;
  expanded: boolean;
  /** Just added: highlight once and run a connection test. */
  fresh: boolean;
  secret: SecretStatusInfo | undefined;
  /** The key statuses are not read yet, so no `secret` says nothing about the key. */
  secretUnknown: boolean;
  /** `chrome-local` only: its language packs and the downloads this page started. */
  local?: LocalPackView;
  onToggle(): void;
  onMakeDefault(): void;
  onSecretsChanged(): void;
  onDelete(): Promise<void>;
}

type TextField = 'name' | 'baseURL' | 'model' | 'extraBody';

/** Where each engine with a thinking switch stores it. */
export type ThinkingPath =
  'providers.openai.thinking' | 'providers.deepseek.thinking' | 'providers.gemini.thinking';

/** The end of each text field's element id. */
const FIELD_IDS: Record<TextField, string> = {
  name: 'name',
  baseURL: 'base',
  model: 'model',
  extraBody: 'extra',
};

const THINKING_PATHS: Partial<Record<Engine, ThinkingPath>> = {
  openai: 'providers.openai.thinking',
  deepseek: 'providers.deepseek.thinking',
  gemini: 'providers.gemini.thinking',
};

const THINKING_OPTIONS = [
  { value: true, label: 'options.engine.thinkingOn' },
  { value: false, label: 'options.engine.thinkingOff' },
] as const;

/** A private-use character stands in for the node that goes mid-sentence (the host name). */
export const SPLIT_MARK = '\uE000';

/** Splits copy that was given `SPLIT_MARK` as its one substitution into the text before and after it. */
export function splitAround(text: string): [string, string] {
  const at = text.indexOf(SPLIT_MARK);
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + SPLIT_MARK.length)];
}

export function EngineItem(props: Props) {
  const { entry, config, isDefault, expanded, fresh, secret, local } = props;
  const { patch } = useConfig();
  const notice = useNotice();
  const panelId = useId();
  const { id: engine, custom } = entry;
  const builtin = isBuiltinEngine(engine);
  const hasBase = hasEditableBaseURL(engine);
  const takesKey = takesApiKey(engine);

  const fields = engineFields(config, engine);
  // OpenAI and custom providers only (the field is absent for other engines).
  const hasExtra = fields?.extraBody !== undefined;
  const saved: Record<TextField, string> = {
    name: custom?.name ?? '',
    baseURL: fields?.baseURL ?? '',
    model: fields?.model ?? '',
    extraBody: fields?.extraBody ?? '',
  };
  // The switch follows what is saved: a model typed but not saved yet does not count.
  const thinking = thinkingRule(engine, saved.model, saved.baseURL);
  const thinkingPath = THINKING_PATHS[engine];
  const [draft, setDraft] = useState(saved);
  const [editing, setEditing] = useState<TextField>();
  const [baseError, setBaseError] = useState(false);
  const [extraError, setExtraError] = useState(false);
  /** Per field, the value sent to be saved and not stored yet; `text` once it was refused. */
  const [unsaved, setUnsaved] = useState<
    Partial<Record<TextField, { value: string; text?: string } | undefined>>
  >({});
  const [keyDraft, setKeyDraft] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const baseRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  useConfirmFocus(confirmDelete, cancelRef, deleteRef);

  // Follow changes made elsewhere (another tab, a reset), except in the field being typed in
  // and in a field whose draft is being saved or was refused: that draft is unsaved work, which
  // its error points at, so it stays until it is saved or fixed.
  const savedKey = JSON.stringify(saved);
  /** The draft of `field`, as it stands, while it is being saved or after that was refused. */
  const unstored = (field: TextField) => {
    const last = unsaved[field];
    return last?.value === draft[field] ? last : undefined;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: savedKey captures `saved`; the errors are read as of this render
  useEffect(() => {
    // Stored, whatever the reply says: a later change made elsewhere is no refusal.
    setUnsaved((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([field, last]) => last && last.value !== saved[field as TextField],
        ),
      ),
    );
    const keep = (field: TextField) =>
      editing === field ||
      unstored(field) !== undefined ||
      (field === 'baseURL' && baseError) ||
      (field === 'extraBody' && extraError);
    setDraft((current) => ({
      name: keep('name') ? current.name : saved.name,
      baseURL: keep('baseURL') ? current.baseURL : saved.baseURL,
      model: keep('model') ? current.model : saved.model,
      extraBody: keep('extraBody') ? current.extraBody : saved.extraBody,
    }));
  }, [savedKey]);

  const pattern = hasBase ? permissionPattern(saved.baseURL) : undefined;
  const granted = useHostPermission(pattern);
  const readiness = engineReadiness({ engine, ...saved, secret, granted, packs: local?.packs });

  async function apply(change: ConfigChange, text = i18n.t('options.notice.saved')) {
    const result = await patch([change]);
    if (result.ok) notice.saved(text);
    else notice.failed(result.error);
  }

  /**
   * Saves a field. A refusal stays under it: the line in the header is gone in seconds. The same
   * value tried again keeps its message until the reply: taken away on the press that leaves the
   * field, it would move the button pressed.
   */
  async function save(field: TextField, value: string, change: ConfigChange | undefined) {
    if (value === saved[field] || !change) {
      setUnsaved((current) => ({ ...current, [field]: undefined }));
      return;
    }
    setUnsaved((current) =>
      current[field]?.value === value ? current : { ...current, [field]: { value } },
    );
    const result = await patch([change]);
    if (result.ok) notice.saved();
    else notice.failed(result.error);
    const settled = result.ok ? undefined : { value, text: refusalText(result.error) };
    // Stored, or replaced by another value, before this reply: it says nothing about that one.
    setUnsaved((current) =>
      current[field]?.value === value ? { ...current, [field]: settled } : current,
    );
  }

  async function commit(field: TextField) {
    setEditing(undefined);
    if (field === 'extraBody') {
      // Stored as typed (formatting kept); blank is stored as empty.
      const text = draft.extraBody.trim() === '' ? '' : draft.extraBody;
      const valid = isExtraBodyValid(text);
      setExtraError(!valid);
      if (!valid) return;
      setDraft((current) => ({ ...current, extraBody: text }));
      await save(field, text, fieldChange(engine, 'extraBody', text));
      return;
    }
    const value = draft[field].trim();
    if (field === 'baseURL') {
      const empty = value === '';
      const valid = empty ? engine === 'openai' : requiredHostPermission(value).ok;
      setBaseError(!valid);
      if (!valid) return;
      const next = empty ? DEFAULT_OPENAI_BASE_URL : normalizeBaseURL(value);
      setDraft((current) => ({ ...current, baseURL: next }));
      await save(field, next, fieldChange(engine, 'baseURL', next));
      return;
    }
    if (field === 'name') {
      if (builtin) return;
      const name = value || hostName(saved.baseURL);
      setDraft((current) => ({ ...current, name }));
      await save(field, name, { path: 'customProviders', key: engine, update: { name } });
      return;
    }
    setDraft((current) => ({ ...current, model: value }));
    await save(field, value, fieldChange(engine, 'model', value));
  }

  async function saveKey(keepDraft = false) {
    const value = keyDraft.trim();
    if (!value || !takesApiKey(engine)) return;
    const result = await admin.setSecret(engine, value);
    if (result.ok) {
      if (!keepDraft) {
        // What was typed while it was being saved is a key of its own.
        setKeyDraft((draft) => (draft.trim() === value ? '' : draft));
        setShowKey(false);
      }
      props.onSecretsChanged();
      notice.saved(i18n.t('options.engine.keySaved'));
    } else {
      notice.failed(result.error);
    }
  }

  /** Between the field and "Show" the key is still being entered; it is saved past both. */
  function leaveKey(event: React.FocusEvent) {
    const next = event.relatedTarget;
    if (next instanceof HTMLElement && next.dataset.keepKey) return;
    // "Show" stays the active element when the window or tab is left: the key is saved, but
    // stays in sight, since it may be shown to compare it with the one over there.
    const { currentTarget } = event;
    void saveKey(currentTarget.nodeName === 'BUTTON' && document.activeElement === currentTarget);
  }

  async function clearKey(button: HTMLElement) {
    if (!takesApiKey(engine)) return;
    const result = await admin.setSecret(engine, null);
    if (result.ok) {
      // The button goes with the key.
      moveFocus(button, keyRef.current);
      props.onSecretsChanged();
      notice.saved(i18n.t('options.engine.keyCleared'));
    } else {
      notice.failed(result.error);
    }
  }

  async function grant(button: HTMLElement) {
    if (!pattern) return;
    const ok = await requestHostPermission(pattern);
    if (ok) {
      // The row with the button goes.
      moveFocus(button, baseRef.current);
      notice.saved(i18n.t('options.engine.granted'));
    } else {
      notice.failed(appError('config', 'config/permission-missing', 'Permission was not granted'));
    }
  }

  const keyed = secret?.configured === true;
  // The test runs on what is typed now, so readiness is judged on the drafts. A
  // host typed but not saved yet has no known grant: the background checks it.
  const draftPattern = hasBase ? permissionPattern(draft.baseURL) : undefined;
  const testReadiness = engineReadiness({
    engine,
    baseURL: draft.baseURL,
    model: draft.model,
    secret,
    granted: draftPattern === pattern ? granted : true,
    keyDraft: keyDraft.trim() !== '',
  });
  const extraValid = !hasExtra || isExtraBodyValid(draft.extraBody);
  const keyUnknown = props.secretUnknown && testReadiness.reason === 'needs-key';
  const blocked =
    (keyUnknown ? '' : testBlockedText(testReadiness.reason)) ??
    (extraValid ? undefined : i18n.t('errors.config.invalidExtraBody'));
  // Key saves are not part of it: a key saved mid-test must not discard that result.
  const testedWith = JSON.stringify([
    draft.baseURL.trim(),
    draft.model.trim(),
    fields?.thinking,
    hasExtra ? draft.extraBody : undefined,
  ]);

  const onDevice = engine === 'chrome-local';
  const sub =
    onDevice && readiness.reason === 'unsupported' ? readiness.problem : rowSubtitle(engine, saved);
  // What is said for want of a key is not said before the keys are known.
  const awaitsKey =
    props.secretUnknown &&
    (readiness.reason === undefined ||
      readiness.reason === 'needs-key' ||
      readiness.reason === 'checking-grant');
  const readyStatus = awaitsKey ? '' : readiness.status;
  const status = local?.busy ? i18n.t('engine.status.preparing') : readyStatus;
  const [grantBefore, grantAfter] = splitAround(i18n.t('options.engine.grantNeeded', [SPLIT_MARK]));
  const link = builtin ? KEY_LINKS[engine] : undefined;
  const problem = (name: TextField) => {
    if (name === 'baseURL' && baseError) return i18n.t('options.engine.baseUrlInvalid');
    if (name === 'extraBody' && extraError) return i18n.t('errors.config.invalidExtraBody');
    return unstored(name)?.text;
  };
  const fieldId = (name: TextField) => `${panelId}-${FIELD_IDS[name]}`;
  const fieldError = (name: TextField) => {
    const text = problem(name);
    return (
      text !== undefined && (
        <span id={`${fieldId(name)}-error`} className={`${styles.appear} ${styles.fieldError}`}>
          {text}
        </span>
      )
    );
  };
  const field = (name: TextField) => ({
    id: fieldId(name),
    'aria-invalid': problem(name) !== undefined,
    'aria-describedby': problem(name) !== undefined ? `${fieldId(name)}-error` : undefined,
    value: draft[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setDraft((current) => ({ ...current, [name]: value }));
      if (name === 'baseURL') setBaseError(false);
    },
    onFocus: () => setEditing(name),
    onBlur: () => void commit(name),
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') event.currentTarget.blur();
    },
  });

  return (
    <div
      className={[styles.item, expanded ? styles.itemOpen : '', fresh ? styles.rowFlash : ''].join(
        ' ',
      )}
    >
      <div className={styles.row}>
        <button
          type="button"
          className={styles.radio}
          aria-pressed={isDefault}
          aria-label={i18n.t('options.engine.makeDefaultAria', [entry.name])}
          onClick={props.onMakeDefault}
        >
          <span aria-hidden="true" className={styles.radioMark} />
        </button>
        <button
          type="button"
          className={styles.rowMain}
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={props.onToggle}
        >
          <ProviderIcon
            icon={providerIconFor(engine, saved.baseURL)}
            fallback={customShort(saved.name)}
            size={20}
          />
          <span className={styles.rowText}>
            <span className={styles.rowTitle}>
              <span className={styles.rowName}>{entry.name}</span>
              {isDefault && (
                <span className={styles.defaultTag}>{i18n.t('options.engine.defaultBadge')}</span>
              )}
            </span>
            <span className={styles.rowSub}>{sub}</span>
          </span>
          <span className={styles.rowStatus}>
            {readiness.attention && <span aria-hidden="true" className={styles.warnDot} />}
            <span className={readiness.mono ? styles.mono : undefined}>{status}</span>
          </span>
          <svg
            aria-hidden="true"
            className={styles.chevron}
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
          >
            <path d="M3 4.5l3 3 3-3" />
          </svg>
        </button>
      </div>

      <div className={styles.panel} id={panelId} inert={!expanded}>
        <div className={styles.panelClip}>
          <div className={styles.panelInner}>
            {engine === 'google' && (
              <p className={styles.note}>
                {i18n.t('options.engine.googleNote', [builtinName('google')])}
              </p>
            )}

            {local && readiness.reason !== 'unsupported' && (
              <LocalPackList view={local} target={config.language.target} />
            )}

            {!builtin && (
              <div className={styles.field}>
                <label className={styles.label} htmlFor={fieldId('name')}>
                  {i18n.t('options.engine.name')}
                </label>
                <div className={styles.fieldStack}>
                  <input
                    className={styles.input}
                    maxLength={CUSTOM_PROVIDER_LIMITS.name}
                    placeholder={hostName(saved.baseURL)}
                    {...field('name')}
                  />
                  {fieldError('name')}
                </div>
              </div>
            )}

            {hasBase && (
              <div className={styles.field}>
                <label className={styles.label} htmlFor={fieldId('baseURL')}>
                  {i18n.t('options.engine.baseUrl')}
                </label>
                <div className={styles.fieldStack}>
                  <input
                    ref={baseRef}
                    className={`${styles.input} ${styles.mono}`}
                    spellCheck={false}
                    maxLength={CUSTOM_PROVIDER_LIMITS.baseURL}
                    placeholder={
                      engine === 'openai' ? DEFAULT_OPENAI_BASE_URL : 'https://example.com/v1'
                    }
                    {...field('baseURL')}
                  />
                  {fieldError('baseURL')}
                </div>
              </div>
            )}

            {takesKey && (
              <div className={styles.field}>
                <label className={styles.label} htmlFor={`${panelId}-key`}>
                  {i18n.t('options.engine.apiKey')}
                </label>
                <div className={styles.fieldStack}>
                  <div className={styles.inline}>
                    <input
                      ref={keyRef}
                      id={`${panelId}-key`}
                      className={`${styles.input} ${styles.mono}`}
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={keyDraft}
                      placeholder={keyPlaceholder(builtin, secret)}
                      onChange={(event) => setKeyDraft(event.target.value)}
                      data-keep-key="true"
                      onBlur={leaveKey}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                      }}
                    />
                    {keyDraft !== '' && (
                      <button
                        type="button"
                        className={styles.ghost}
                        data-keep-key="true"
                        onBlur={leaveKey}
                        onClick={() => setShowKey(!showKey)}
                      >
                        {showKey
                          ? i18n.t('options.engine.keyHide')
                          : i18n.t('options.engine.keyShow')}
                      </button>
                    )}
                    {keyed && keyDraft === '' && (
                      <button
                        type="button"
                        className={styles.ghost}
                        onClick={(event) => void clearKey(event.currentTarget)}
                      >
                        {i18n.t('options.engine.keyClear')}
                      </button>
                    )}
                  </div>
                  <span className={styles.hint}>
                    <svg
                      aria-hidden="true"
                      width="11"
                      height="11"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.3"
                    >
                      <rect x="2.5" y="5.2" width="7" height="5" rx="1.2" />
                      <path d="M4 5.2V3.8a2 2 0 0 1 4 0v1.4" />
                    </svg>
                    {i18n.t('options.engine.keyLocalOnly')}
                    {link && (
                      <a className={styles.link} href={link.href} target="_blank" rel="noreferrer">
                        {i18n.t(link.label)}
                      </a>
                    )}
                  </span>
                </div>
              </div>
            )}

            {takesKey && (
              <div className={styles.field}>
                <label className={styles.label} htmlFor={fieldId('model')}>
                  {i18n.t('options.engine.model')}
                </label>
                <div className={styles.fieldStack}>
                  <input
                    className={`${styles.input} ${styles.mono}`}
                    spellCheck={false}
                    maxLength={CUSTOM_PROVIDER_LIMITS.model}
                    placeholder={
                      engine === 'gemini'
                        ? i18n.t('options.engine.modelPlaceholderGemini')
                        : i18n.t('options.engine.modelPlaceholder')
                    }
                    {...field('model')}
                  />
                  {fieldError('model')}
                </div>
              </div>
            )}

            {thinking && thinkingPath && (
              <ThinkingRow
                path={thinkingPath}
                kind={thinking.kind}
                thinking={fields?.thinking === true}
                change={apply}
              />
            )}

            {hasExtra && (
              <div className={styles.field}>
                <label className={styles.label} htmlFor={fieldId('extraBody')}>
                  {i18n.t('options.engine.extraBody')}
                </label>
                <div className={styles.fieldStack}>
                  <textarea
                    id={fieldId('extraBody')}
                    className={`${styles.input} ${styles.mono} ${styles.textarea}`}
                    rows={3}
                    spellCheck={false}
                    maxLength={CUSTOM_PROVIDER_LIMITS.extraBody}
                    aria-invalid={problem('extraBody') !== undefined}
                    aria-describedby={
                      problem('extraBody') !== undefined
                        ? `${panelId}-extra-error ${panelId}-extra-hint`
                        : `${panelId}-extra-hint`
                    }
                    value={draft.extraBody}
                    onChange={(event) => {
                      const { value } = event.target;
                      setDraft((current) => ({ ...current, extraBody: value }));
                      setExtraError(false);
                    }}
                    onFocus={() => setEditing('extraBody')}
                    onBlur={() => void commit('extraBody')}
                  />
                  {fieldError('extraBody')}
                  <span id={`${panelId}-extra-hint`} className={styles.hint}>
                    {i18n.t('options.engine.extraBodyHint')}
                  </span>
                </div>
              </div>
            )}

            {pattern && granted === false && (
              <div className={styles.field}>
                <span className={styles.label}>{i18n.t('options.engine.access')}</span>
                <div className={styles.inline}>
                  <span className={styles.grantText}>
                    {grantBefore}
                    <span className={styles.mono}>{hostOf(saved.baseURL)}</span>
                    {grantAfter}
                  </span>
                  <button
                    type="button"
                    className={styles.ghostStrong}
                    onClick={(event) => void grant(event.currentTarget)}
                  >
                    {i18n.t('options.engine.grantButton')}
                  </button>
                </div>
              </div>
            )}

            {/* The test's sentence is English: with only a Japanese pack it could not pass. */}
            {expanded && !onDevice && (
              <TestStrip
                autoRun={fresh}
                blocked={blocked}
                resetKey={testedWith}
                run={() =>
                  admin.test({
                    engine,
                    baseURL: draft.baseURL,
                    model: draft.model.trim(),
                    apiKey: keyDraft.trim() || undefined,
                    thinking: fields?.thinking,
                    extraBody: hasExtra ? draft.extraBody : undefined,
                  })
                }
              />
            )}

            <div className={styles.itemFooter}>
              {isDefault ? (
                <span className={styles.hint}>{i18n.t('options.engine.isDefaultHint')}</span>
              ) : (
                <button type="button" className={styles.textButton} onClick={props.onMakeDefault}>
                  {i18n.t('options.engine.makeDefault')}
                </button>
              )}
              <span className={styles.spacer} />
              {!builtin && !confirmDelete && (
                <button
                  ref={deleteRef}
                  type="button"
                  className={styles.dangerText}
                  onClick={() => setConfirmDelete(true)}
                >
                  {i18n.t('options.engine.deleteService')}
                </button>
              )}
              {!builtin && confirmDelete && (
                <span className={`${styles.appear} ${styles.inline}`}>
                  <span className={styles.hint}>
                    {isDefault
                      ? i18n.t('options.engine.deleteNoteDefault', [builtinName('google')])
                      : i18n.t('options.engine.deleteNote')}
                  </span>
                  <button
                    ref={cancelRef}
                    type="button"
                    className={styles.ghostSmall}
                    onClick={() => setConfirmDelete(false)}
                  >
                    {i18n.t('options.engine.cancel')}
                  </button>
                  <button
                    type="button"
                    className={styles.danger}
                    onClick={() => void props.onDelete()}
                  >
                    {i18n.t('options.engine.delete')}
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The thinking switch stored at `path`, with what turning it on costs; for a model that can
 * only go down to its lowest level (`minimum`), the hint also says so.
 */
export function ThinkingRow({
  path,
  kind,
  thinking,
  change,
}: {
  path: ThinkingPath;
  kind: ThinkingKind;
  thinking: boolean;
  change: (next: ConfigChange) => unknown;
}) {
  const hint = i18n.t('options.engine.thinkingHint');
  const id = useId();
  return (
    <div className={styles.field}>
      <span id={`${id}-label`} className={styles.label}>
        {i18n.t('options.engine.thinking')}
      </span>
      <div className={styles.fieldStack}>
        <div className={styles.inline}>
          <fieldset
            aria-labelledby={`${id}-label`}
            aria-describedby={`${id}-hint`}
            className={styles.segmented}
            style={{ '--index': thinking ? 0 : 1 } as React.CSSProperties}
          >
            <span aria-hidden="true" className={styles.segmentThumb} />
            {THINKING_OPTIONS.map((item) => (
              <label key={item.label} className={styles.segment} data-label={i18n.t(item.label)}>
                <input
                  type="radio"
                  name={`${id}-thinking`}
                  className={styles.radioInput}
                  checked={thinking === item.value}
                  onChange={() => void change({ path, value: item.value })}
                />
                {i18n.t(item.label)}
              </label>
            ))}
          </fieldset>
        </div>
        <span id={`${id}-hint`} className={styles.hint}>
          {kind === 'minimum' ? i18n.t('options.engine.thinkingHintMinimum', [hint]) : hint}
        </span>
      </div>
    </div>
  );
}

/** The same sentence as the header's line. */
const refusalText = (error: AppError): string =>
  describeError(error, i18n.t('errors.config.writeFailed'));

function keyPlaceholder(builtin: boolean, secret: SecretStatusInfo | undefined): string {
  if (secret?.configured) {
    return secret.last4
      ? i18n.t('options.engine.keyPlaceholderSavedLast4', [secret.last4])
      : i18n.t('options.engine.keyPlaceholderSaved');
  }
  return builtin
    ? i18n.t('options.engine.keyPlaceholderBuiltin')
    : i18n.t('options.engine.keyPlaceholderOptional');
}

function rowSubtitle(engine: EngineEntry['id'], saved: Record<TextField, string>): string {
  if (!isBuiltinEngine(engine)) {
    return `${hostOf(saved.baseURL)} · ${saved.model || i18n.t('options.engine.subNoModel')}`;
  }
  switch (engine) {
    case 'google':
      return i18n.t('options.engine.subFree');
    case 'chrome-local':
      return i18n.t('options.engine.subLocal');
    case 'openai': {
      const host = hostOf(saved.baseURL);
      const model = saved.model || i18n.t('options.engine.subNoModel');
      return host && host !== 'api.openai.com' ? `${host} · ${model}` : model;
    }
    case 'deepseek':
      return saved.model || i18n.t('options.engine.subNoModel');
    case 'gemini':
      return saved.model || i18n.t('options.engine.subNeedsModelId');
  }
}
