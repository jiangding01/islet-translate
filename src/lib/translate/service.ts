import { ARTICLE_CONTEXT_LIMITS, hasRepeats, withoutMark } from '@/lib/article-text';
import { takesApiKey } from '@/lib/config/engine-fields';
import { type ConfigV1, type Engine, engineFamily, isEngineId } from '@/lib/config/types';
import { type AppError, appError, type Result } from '@/lib/errors';
import { findTerms, type TermHit } from '@/lib/glossary/match';
import type { GlossaryEntry } from '@/lib/glossary/types';
import { isLanguageCode, type LanguageCode } from '@/lib/languages';
import {
  TRANSLATE_PAYLOAD_LIMITS,
  type TranslateChunk,
  type TranslateDisposition,
  type TranslateDone,
  type TranslateItem,
  type TranslateRequest,
} from '@/lib/messaging/protocol';
import type { LookupPhonetic } from '@/lib/phonetic/lookup';
import type { LookupSenses } from '@/lib/phonetic/senses';
import { phoneticKey } from '@/lib/phonetic/word';
import type { TranslationCache } from './cache';
import { makeCacheKey, sha256Hex, stableStringify } from './cache-key';
import type { ItemOutcome } from './codec';
import { createSameLanguageCheck, type DetectLanguage, detectWithBrowser } from './language';
import { checkEngineEndpoint } from './permissions';
import { buildPrompt, promptDigest } from './prompt';
import { resolveProviderSettings } from './provider-settings';
import { abortedError, emptyTranslationError } from './providers/errors';
import { getAdapter as registryAdapter } from './providers/registry';
import { createScheduler, type Scheduler } from './scheduler';
import type { SecretStore } from './secrets';
import { resolveStyle } from './styles';
import {
  glossaryDigest,
  glossaryPairs,
  hasTermLikeText,
  isOnlyTerms,
  localTerms,
  markTerms,
  restoreTerms,
  termsIntact,
} from './terms';
import type { ProviderAdapter } from './types';

export interface TranslateServiceDeps {
  /** Current configuration (the background passes the repository's snapshot data). */
  getConfig(): Promise<ConfigV1>;
  secrets: Pick<SecretStore, 'get'>;
  cache: TranslationCache;
  getAdapter?: (engine: Engine) => ProviderAdapter;
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  /** `null` disables detection; omitted uses chrome.i18n.detectLanguage. */
  detectLanguage?: DetectLanguage | null;
  /** Endpoint gate (built-in origin, or https/localhost with the host permission). */
  checkPermission?: (engine: Engine, baseURL: string) => Promise<Result<unknown>>;
  /** Shared scheduler; by default the service creates its own. */
  scheduler?: Scheduler;
  /** British / American IPA for `phonetic` requests; without it they get none. */
  lookupPhonetic?: LookupPhonetic;
  /** Dictionary senses for `phonetic` requests into Simplified Chinese. */
  lookupSenses?: LookupSenses;
  /**
   * The glossary entries (M4-C): the background passes the repository's snapshot, the same
   * array until the glossary changes (terms are compiled per array). Omitted: no glossary.
   */
  getGlossary?: () => Promise<readonly GlossaryEntry[]>;
}

export interface TranslateContext {
  /** Aborted on cancel or disconnect. */
  signal: AbortSignal;
  emit(chunk: TranslateChunk): void;
  /** Fairness group (one per Port). Defaults to a group per request. */
  caller?: string;
}

export interface TranslateService {
  translate(payload: TranslateRequest, ctx: TranslateContext): Promise<TranslateDone>;
  readonly scheduler: Scheduler;
}

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
/** Never part of a word or an emoji. */
const INVISIBLE = /[\u200B\uFEFF]/g;
/** Joiners (U+200C, U+200D) with nothing before them to join: padding, as mail previews use. */
const PADDING = /(^|\s)[\u200C\u200D]+/g;

/**
 * Replaces lone surrogates with U+FFFD (they break encodeURIComponent and hashing), drops
 * zero-width spaces and BOMs (U+200B, U+FEFF), then trims. Joiners stay after a character: they
 * hold emoji together and shape words in Persian, Hindi and others.
 */
export function preprocessText(text: string): string {
  return text.toWellFormed().replace(INVISIBLE, '').replace(PADDING, '$1').trim();
}

/** For comparing: no zero-width character at all, whitespace trimmed and folded. */
function readable(text: string): string {
  return text.toWellFormed().replace(ZERO_WIDTH, '').trim().replace(/\s+/g, ' ');
}

/** `unchanged` when the translation equals the source after trim, whitespace folding and case folding. */
export function classifyTranslation(
  source: string,
  translation: string,
): Extract<TranslateDisposition, 'translated' | 'unchanged'> {
  return readable(source).toLowerCase() === readable(translation).toLowerCase()
    ? 'unchanged'
    : 'translated';
}

/**
 * The same for a segment with the terms found in it. A term may ask for nothing but another
 * case (`github` as `GitHub`): once the translation has it, the case counts.
 */
function dispositionOf(
  { text, terms }: { text: string; terms?: readonly TermHit[] },
  translation: string,
): ReturnType<typeof classifyTranslation> {
  const recased = terms?.some(({ start, end, entry }) => {
    const written = readable(text.slice(start, end));
    return (
      entry.target !== written &&
      entry.target.toLowerCase() === written.toLowerCase() &&
      translation.includes(entry.target)
    );
  });
  return recased && readable(text) !== readable(translation)
    ? 'translated'
    : classifyTranslation(text, translation);
}

function invalidPayloadError(): AppError {
  return appError('validation', 'validation/invalid-payload', 'Malformed translate request');
}

/** In-flight translate requests allowed per caller (one Port). */
export const MAX_REQUESTS_PER_CALLER = 8;

export function portBusyError(): AppError {
  return appError(
    'rate-limit',
    'rate-limit/port-busy',
    'Too many requests in flight on this port',
    {
      retryable: true,
    },
  );
}

/**
 * Cooldown scope: one per engine family and endpoint origin (custom providers on
 * the same server share it); Google and Chrome's own engine have no endpoint of their own.
 */
export function cooldownKeyFor(engine: Engine, baseURL: string): string {
  if (baseURL === '') return engine;
  let origin = baseURL;
  try {
    origin = new URL(baseURL).origin;
  } catch {
    // Unparsable endpoints were already rejected by the endpoint gate.
  }
  return `${engineFamily(engine)}|${origin}`;
}

export function payloadTooLargeError(): AppError {
  return appError('validation', 'validation/payload-too-large', 'Too many items or characters');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validates the untrusted payload shape and size. Throws AppError. */
export function parseTranslateRequest(payload: unknown): TranslateRequest {
  if (!isRecord(payload) || !Array.isArray(payload.items)) throw invalidPayloadError();
  const items: TranslateItem[] = [];
  const ids = new Set<string>();
  let chars = 0;
  for (const item of payload.items) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.text !== 'string') {
      throw invalidPayloadError();
    }
    // Chunks are matched to items by id: duplicates would be ambiguous.
    if (ids.has(item.id)) throw invalidPayloadError();
    ids.add(item.id);
    chars += item.text.length;
    items.push({ id: item.id, text: item.text });
  }
  if (
    items.length > TRANSLATE_PAYLOAD_LIMITS.maxItems ||
    chars > TRANSLATE_PAYLOAD_LIMITS.maxChars
  ) {
    throw payloadTooLargeError();
  }
  const { source, target } = payload;
  if (source !== undefined && source !== 'auto' && !isLanguageCode(source)) {
    throw invalidPayloadError();
  }
  if (target !== undefined && !isLanguageCode(target)) throw invalidPayloadError();
  const { engine } = payload;
  if (engine !== undefined && !isEngineId(engine)) throw invalidPayloadError();
  const request: TranslateRequest = { items, source, target, engine };
  const { stream, force } = payload;
  if (stream !== undefined) {
    // Stream chunks carry no batch semantics: one item per request.
    if (stream !== true || items.length !== 1) throw invalidPayloadError();
    request.stream = true;
  }
  if (force !== undefined) {
    if (force !== true) throw invalidPayloadError();
    request.force = true;
  }
  const { phonetic, noCache } = payload;
  if (phonetic !== undefined) {
    if (phonetic !== true) throw invalidPayloadError();
    // A per-word extra: a batch simply does not get it.
    if (items.length === 1) request.phonetic = true;
  }
  if (noCache !== undefined) {
    if (noCache !== true) throw invalidPayloadError();
    request.noCache = true;
  }
  if (payload.live !== undefined) {
    if (payload.live !== true) throw invalidPayloadError();
    request.live = true;
  }
  if (payload.redo !== undefined) {
    const { redo } = payload;
    if (
      (redo !== 'cached' && redo !== 'fresh') ||
      items.length !== 1 ||
      request.stream ||
      request.noCache ||
      request.live ||
      payload.task !== undefined
    ) {
      throw invalidPayloadError();
    }
    request.redo = redo;
  }
  if (payload.task === 'article') {
    if (request.stream || request.noCache || phonetic !== undefined) throw invalidPayloadError();
    request.task = 'article';
    request.context = parseContext(payload.context);
    if (payload.accept !== undefined && payload.accept !== true) throw invalidPayloadError();
    if (payload.accept) request.accept = true;
  } else if (payload.context !== undefined || payload.accept !== undefined) {
    throw invalidPayloadError();
  } else if (payload.task !== undefined) {
    // A polish is a text box draft: one streamed item, never cached (M4-E2).
    if (payload.task !== 'polish' || !request.stream || !request.noCache) {
      throw invalidPayloadError();
    }
    request.task = 'polish';
  }
  return request;
}

function parseContext(context: unknown): string[] {
  if (context === undefined) return [];
  if (!Array.isArray(context) || !context.every((text) => typeof text === 'string')) {
    throw invalidPayloadError();
  }
  const { maxItems, maxChars } = ARTICLE_CONTEXT_LIMITS;
  const chars = context.reduce((sum, text) => sum + text.length, 0);
  if (context.length > maxItems || chars > maxChars) throw payloadTooLargeError();
  return context.map(preprocessText).filter((text) => text !== '');
}

/** A label a polish reply may start with ("Polished:", "润色后："). */
const POLISH_LABEL = /^(?:polished|revised|润色后|潤飾後|潤色後|修改后|修改後)\s*[:：]\s*/i;

/**
 * Drops a leading polish label the source does not start with (cleanTextOutput keeps it).
 * Throws `validation/empty-translation` when the label was all there was.
 */
export function stripPolishLabel(source: string, text: string): string {
  if (POLISH_LABEL.test(source)) return text;
  const rest = text.replace(POLISH_LABEL, '');
  if (rest === '') throw emptyTranslationError();
  return rest;
}

/**
 * `provider/local-not-ready` names the source language, but the settings page lists the packs
 * by the configured target language, and one pack covers both directions: a text box translated
 * from that language needs the pack of its own target. Between two other languages no single
 * row stands for the pair, so none is named.
 */
export function nameMissingPack(
  error: AppError,
  config: Pick<ConfigV1, 'language'>,
  target: LanguageCode,
): AppError {
  const home = config.language.target;
  if (error.code !== 'provider/local-not-ready' || target === home) return error;
  return { ...error, language: error.language === home ? target : undefined };
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw abortedError();
}

interface Pending {
  id: string;
  raw: string;
  text: string;
}

/** A pending item with the glossary terms found in it. */
interface Termed extends Pending {
  terms: TermHit[];
}

/**
 * Port `et-translate` handler logic: preprocess, same-language skip (unless
 * `force`), cache lookup, then one scheduler submission; emits one final chunk
 * per item (preceded by reset / delta chunks for a `stream` request that reaches
 * the provider, followed by a `revoked` chunk when an AI batch takes back what it
 * delivered early) and resolves with `{ total, failed }`. Results reach the cache through the scheduler, so
 * they are stored even when this caller has gone away.
 */
export function createTranslateService(deps: TranslateServiceDeps): TranslateService {
  const scheduler =
    deps.scheduler ?? createScheduler({ fetch: deps.fetch, now: deps.now, random: deps.random });
  const getAdapter = deps.getAdapter ?? registryAdapter;
  const isSameLanguage = createSameLanguageCheck(
    deps.detectLanguage === undefined ? detectWithBrowser : (deps.detectLanguage ?? undefined),
  );
  const checkPermission = deps.checkPermission ?? checkEngineEndpoint;
  const { cache } = deps;
  let sequence = 0;

  /** The word's senses, when the request is into Simplified Chinese (the only ones packaged). */
  async function lookupSensesFor(request: TranslateRequest, text: string) {
    if (!deps.lookupSenses) return undefined;
    const target = request.target ?? (await deps.getConfig()).language.target;
    return target === 'zh-CN' ? deps.lookupSenses(text) : undefined;
  }

  /** Emits the phonetic chunk of a `phonetic` request, if any; never rejects. */
  async function lookupPhoneticFor(
    request: TranslateRequest,
    emit: (chunk: TranslateChunk) => void,
  ): Promise<void> {
    const item = request.items[0];
    if (!request.phonetic || !item || request.items.length !== 1) return;
    // The background's own word check: the flag alone is not trusted.
    if (phoneticKey(item.text) === undefined) return;
    // Both are extras: neither fails the translation, nor the other.
    const missing = () => undefined;
    const [hit, senses] = await Promise.all([
      deps.lookupPhonetic?.(item.text).catch(missing),
      lookupSensesFor(request, item.text).catch(missing),
    ]);
    const phonetic: { uk?: string; us?: string } = {};
    if (hit?.uk) phonetic.uk = hit.uk;
    if (hit?.us) phonetic.us = hit.us;
    const read = phonetic.uk !== undefined || phonetic.us !== undefined;
    if (!read && !senses) return;
    emit({
      id: item.id,
      phonetic,
      ...(read && hit?.lemma && { lemma: hit.lemma }),
      ...(senses && { senses }),
    });
  }

  /** In-flight requests per caller; an entry is removed when it drops to zero. */
  const inflight = new Map<string, number>();

  async function translate(payload: TranslateRequest, ctx: TranslateContext) {
    const caller = ctx.caller ?? `request-${++sequence}`;
    const count = inflight.get(caller) ?? 0;
    if (count >= MAX_REQUESTS_PER_CALLER) throw portBusyError();
    inflight.set(caller, count + 1);
    try {
      return await run(payload, ctx, caller);
    } finally {
      const left = (inflight.get(caller) ?? 1) - 1;
      if (left > 0) inflight.set(caller, left);
      else inflight.delete(caller);
    }
  }

  async function run(payload: TranslateRequest, ctx: TranslateContext, caller: string) {
    const request = parseTranslateRequest(payload);
    const { signal } = ctx;
    throwIfAborted(signal);

    let failed = 0;
    const emit = (chunk: TranslateChunk) => {
      if (signal.aborted) return;
      if ('error' in chunk) failed += 1;
      ctx.emit(chunk);
    };
    // Looked up alongside the translation, never before it; awaited before the request
    // ends, so the chunk always precedes `done`.
    const phonetic = lookupPhoneticFor(request, emit);
    const done = async (): Promise<TranslateDone> => {
      await phonetic;
      return { total: request.items.length, failed };
    };
    try {
      return await translateItems(request, signal, caller, emit, done);
    } catch (error) {
      // The word's senses still show beside the error; a cancelled request frees its slot now.
      if (!signal.aborted) await phonetic;
      throw error;
    }
  }

  async function translateItems(
    request: TranslateRequest,
    signal: AbortSignal,
    caller: string,
    emit: (chunk: TranslateChunk) => void,
    done: () => Promise<TranslateDone>,
  ): Promise<TranslateDone> {
    // 1. Preprocess: blank items are returned as they are, without a request.
    const pending: Pending[] = [];
    for (const item of request.items) {
      const text = preprocessText(item.text);
      if (text === '') {
        emit({ id: item.id, text: item.text, disposition: 'unchanged', cached: false });
      } else {
        pending.push({ id: item.id, raw: item.text, text });
      }
    }
    if (pending.length === 0) return done();

    const config = await deps.getConfig();
    throwIfAborted(signal);
    const source: LanguageCode | 'auto' = request.source ?? config.language.source;
    const target: LanguageCode = request.target ?? config.language.target;
    // The session's engine (fixed at start, "这次先用 Google" can change it) wins over the default.
    const engine = request.engine ?? config.translation.engine;
    const adapter = getAdapter(engine);
    const settings = resolveProviderSettings(engine, config);
    // A polish (M4-E2) is an AI rewrite in the text's own language: no skip, terms or style.
    const polish = request.task === 'polish';
    if (polish && adapter.kind === 'mt') {
      throw appError('config', 'config/polish-needs-ai', 'Polishing needs an AI engine');
    }
    const article = request.task === 'article';
    // The page offers AI engines only.
    if (article && adapter.kind === 'mt') throw invalidPayloadError();

    // 2. Same-language skip (only when the source is detected, and not when forced).
    let candidates = pending;
    if (source === 'auto' && !request.force && !polish) {
      const same = await Promise.all(pending.map((item) => isSameLanguage(item.text, target)));
      throwIfAborted(signal);
      candidates = [];
      pending.forEach((item, index) => {
        if (same[index]) {
          emit({ id: item.id, text: item.raw, disposition: 'same-language', cached: false });
        } else {
          candidates.push(item);
        }
      });
      if (candidates.length === 0) return done();
    }

    // 3. Glossary terms (M4-C): segments with terms go in their own submission, so a request
    // without terms (and its cache key) stays exactly as before; a segment that is nothing but
    // terms is answered here. Machine translation never marks a segment that already reads like
    // a mark.
    const glossary = deps.getGlossary && !polish ? await deps.getGlossary() : [];
    throwIfAborted(signal);
    const mt = adapter.kind === 'mt';
    const plain: Pending[] = [];
    const termed: Termed[] = [];
    for (const item of candidates) {
      const terms =
        glossary.length > 0 && !(mt && hasTermLikeText(item.text))
          ? findTerms(glossary, target, item.text)
          : [];
      const local = isOnlyTerms(item.text, terms)
        ? localTerms(item.text, terms, target)
        : undefined;
      if (local !== undefined) {
        emit({
          id: item.id,
          text: local,
          disposition: dispositionOf({ text: item.text, terms }, local),
          cached: false,
        });
      } else if (terms.length === 0) {
        plain.push(item);
      } else {
        termed.push({ ...item, terms });
      }
    }
    if (plain.length === 0 && termed.length === 0) return done();

    // 4. Cache lookup.
    // Stream requests use the plain-text prompt; its digest keeps their cache apart. The
    // style is read per request and only by AI engines; its line is part of the digest.
    const format = request.stream ? 'text' : 'batch';
    const style = adapter.kind === 'llm' && !polish ? resolveStyle(config) : undefined;
    const prompt =
      adapter.kind === 'llm'
        ? buildPrompt({ source, target, format, style, task: request.task })
        : undefined;
    const digest = prompt ? await promptDigest(prompt) : '';
    // '' by default, as before M4-A: only params that change the request key it apart.
    const params = settings.cacheParams
      ? await sha256Hex(stableStringify(settings.cacheParams))
      : '';
    // A draft (`noCache`) keys its segments apart with a suffix of its own: it never joins
    // another request's segment in the scheduler, nor takes that segment's `persist`.
    const { noCache } = request;
    // One paragraph again (`redo: 'fresh'`): the page's own key, read from nowhere, written over.
    const fresh = request.redo === 'fresh';
    const own = noCache ? `#${++sequence}` : '';
    const keyOf = async (text: string, glossaryKey?: string) =>
      (await makeCacheKey({
        // Family, not id: re-adding the same endpoint and model reuses the cache.
        engine: engineFamily(engine),
        endpoint: settings.baseURL,
        model: settings.model,
        source,
        target,
        promptDigest: digest,
        paramsDigest: params,
        text,
        glossary: glossaryKey,
      })) + own;
    /** Cached translations for `keys`; none for a draft or a fresh redo. */
    const lookup = async (keys: string[]) =>
      noCache || fresh ? new Map<string, string>() : cache.getMany([...new Set(keys)]);
    const keyed = await Promise.all(
      plain.map(async (item) => ({ ...item, key: await keyOf(item.text) })),
    );
    // The key holds the text without marks and the terms found in it.
    const keyedTerms = await Promise.all(
      termed.map(async (item) => ({
        ...item,
        key: await keyOf(item.text, await glossaryDigest(item.terms)),
      })),
    );
    const hits = await lookup([...keyed, ...keyedTerms].map((item) => item.key));
    throwIfAborted(signal);
    const touched = new Set(hits.keys());
    /** A machine reply with its terms filled in; undefined when its marks did not survive. */
    const restore = (item: (typeof keyedTerms)[number], text: string) =>
      mt ? restoreTerms(text, item.text, item.terms, target) : text;
    const misses: typeof keyed = [];
    for (const item of keyed) {
      const hit = hits.get(item.key);
      if (hit === undefined) misses.push(item);
      else {
        emit({
          id: item.id,
          text: hit,
          disposition: classifyTranslation(item.text, hit),
          cached: true,
        });
      }
    }
    const termMisses: typeof keyedTerms = [];
    for (const item of keyedTerms) {
      const hit = hits.get(item.key);
      const text = hit === undefined ? undefined : restore(item, hit);
      if (text === undefined) termMisses.push(item);
      else {
        emit({
          id: item.id,
          text,
          disposition: dispositionOf(item, text),
          cached: true,
        });
      }
    }

    try {
      if (misses.length === 0 && termMisses.length === 0) return done();

      // 5. Preconditions shared by every remaining item.
      const permission = await checkPermission(engine, settings.baseURL);
      throwIfAborted(signal);
      if (!permission.ok) {
        for (const item of [...misses, ...termMisses]) {
          emit({ id: item.id, error: permission.error });
        }
        return done();
      }
      const apiKey = takesApiKey(engine) ? await deps.secrets.get(engine) : undefined;
      throwIfAborted(signal);

      // 6. Schedule; chunks are emitted as segments finish. Stream requests also get
      // reset / delta chunks (Google never produces deltas).
      const idOf = new Map([...misses, ...termMisses].map((item) => [item.key, item.id]));
      const streamCallbacks = request.stream
        ? {
            onReset: (key: string) => {
              const id = idOf.get(key);
              if (id !== undefined) emit({ id, reset: true });
            },
            onDelta: (key: string, delta: string) => {
              const id = idOf.get(key);
              if (id !== undefined) emit({ id, delta });
            },
          }
        : request.redo
          ? // Someone waits for this one paragraph: interactive, with nothing to tell on the way.
            { onReset: () => undefined }
          : {};
      // A verdict still pending when the request is cancelled or the port goes no longer matters.
      const left = new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => resolve(true), { once: true });
      });
      const shared = {
        caller,
        signal,
        engine,
        cooldownKey: cooldownKeyFor(engine, settings.baseURL),
        adapter,
        awaited: request.live,
        renew: fresh,
      };
      const context = {
        source,
        target,
        settings,
        apiKey,
        prompt,
        ...((noCache || fresh) && { noStore: true }),
      };

      /**
       * Emits each outcome as it settles. `fill` turns a translation into what is shown;
       * the items it refuses (undefined) are returned instead of being emitted.
       */
      const deliver = async <T extends { id: string; text: string; terms?: readonly TermHit[] }>(
        items: readonly T[],
        outcomes: Promise<ItemOutcome>[],
        fill: (item: T, text: string) => string | undefined = (_item, text) => text,
      ): Promise<T[]> => {
        const refused: T[] = [];
        await Promise.all(
          outcomes.map(async (pendingOutcome, index) => {
            const outcome = await pendingOutcome;
            const item = items[index];
            if (!item) return;
            if (outcome.ok) {
              const text = fill(item, outcome.text);
              if (text === undefined) {
                refused.push(item);
                return;
              }
              const disposition = dispositionOf(item, text);
              emit({ id: item.id, text, disposition, cached: false });
              // Delivered before its AI batch was checked: the item ends only once the batch
              // has, so a revocation always comes before `done`.
              if (
                outcome.verdict &&
                disposition === 'translated' &&
                !(await Promise.race([outcome.verdict, left]))
              ) {
                emit({ id: item.id, revoked: text });
              }
            } else {
              emit({ id: item.id, error: nameMissingPack(outcome.error, config, target) });
            }
          }),
        );
        return refused;
      };

      /** Segments without terms: exactly the submission there was before the glossary. */
      const submitPlain = (items: readonly { key: string; text: string }[]) =>
        scheduler.submit({
          ...shared,
          context,
          segments: items.map((item) => ({ key: item.key, text: item.text })),
          // A draft's results are never stored.
          persist: noCache ? undefined : (entries) => cache.put(entries),
          ...streamCallbacks,
        });

      /**
       * Machine segments whose marks did not come back: their cache without terms first, then
       * one submission without terms for the rest. The terms are lost this time, never the words.
       */
      const fallBack = async (items: readonly Termed[]) => {
        if (items.length === 0) return;
        const plainKeyed = await Promise.all(
          items.map(async (item) => ({ ...item, key: await keyOf(item.text) })),
        );
        const found = await lookup(plainKeyed.map((item) => item.key));
        throwIfAborted(signal);
        const rest: typeof plainKeyed = [];
        for (const item of plainKeyed) {
          const hit = found.get(item.key);
          if (hit === undefined) rest.push(item);
          else {
            touched.add(item.key);
            emit({
              id: item.id,
              text: hit,
              disposition: dispositionOf(item, hit),
              cached: true,
            });
          }
        }
        if (rest.length > 0) await deliver(rest, submitPlain(rest));
      };

      /**
       * The sentences of an article in one submission, with and without terms: apart, they would
       * lose each other as context. What may be one sentence off is not cached, or asking again
       * would only bring it back; the answer to that is.
       */
      const submitArticle = (items: readonly { id: string; key: string; text: string }[]) => {
        const keys = new Map(items.map((item) => [item.id, item.key]));
        const sources = request.items.map((item) => item.text);
        return scheduler.submit({
          ...shared,
          whole: true,
          context: {
            ...context,
            prompt: buildPrompt({
              source,
              target,
              style,
              task: 'article',
              glossary: glossaryPairs(termMisses.map((item) => item.terms)),
              context: request.context,
            }),
          },
          segments: items.map((item) => ({ key: item.key, text: item.text })),
          persist: (entries) => {
            const texts = new Map(entries.map((entry) => [entry.key, entry.text]));
            const inOrder = request.items.map(({ id }) => texts.get(keys.get(id) ?? ''));
            if (!request.accept && hasRepeats(sources, inOrder)) return undefined;
            const kept = entries.filter((entry) => withoutMark(entry.text) !== '');
            return kept.length > 0 ? cache.put(kept) : undefined;
          },
        });
      };

      const runs: Promise<unknown>[] = [];
      if (article) {
        const place = new Map(request.items.map((item, index) => [item.id, index]));
        const all: (Pending & { key: string; terms?: TermHit[] })[] = [...misses, ...termMisses];
        all.sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0));
        await deliver(all, submitArticle(all));
        throwIfAborted(signal);
        return done();
      }
      if (misses.length > 0) {
        runs.push(
          deliver(
            misses,
            submitPlain(misses),
            polish ? (item, text) => stripPolishLabel(item.text, text) : undefined,
          ),
        );
      }
      if (termMisses.length > 0) {
        const byKey = new Map(termMisses.map((item) => [item.key, item]));
        const termPrompt =
          adapter.kind === 'llm'
            ? buildPrompt({
                source,
                target,
                format,
                style,
                // Only the terms of this submission's own segments are sent.
                glossary: glossaryPairs(termMisses.map((item) => item.terms)),
              })
            : undefined;
        const outcomes = scheduler.submit({
          ...shared,
          context: mt ? { ...context, terms: true } : { ...context, prompt: termPrompt },
          segments: termMisses.map((item) => ({
            key: item.key,
            text: mt ? markTerms(item.text, item.terms) : item.text,
          })),
          // A machine reply whose marks were lost is never cached under the key with terms.
          persist: noCache
            ? undefined
            : (entries) => {
                const kept = mt
                  ? entries.filter((entry) => {
                      const item = byKey.get(entry.key);
                      return item !== undefined && termsIntact(entry.text, item.text, item.terms);
                    })
                  : entries;
                return kept.length > 0 ? cache.put(kept) : undefined;
              },
          ...streamCallbacks,
        });
        runs.push(deliver(termMisses, outcomes, restore).then(fallBack));
      }
      await Promise.all(runs);
      throwIfAborted(signal);
      return done();
    } finally {
      // One batched lastUsedAt refresh per request; best effort.
      if (touched.size > 0) void cache.touch([...touched]);
    }
  }

  return { translate, scheduler };
}
