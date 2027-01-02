import { defineExtensionMessaging } from '@webext-core/messaging';
import type { KeyedEngine } from '@/lib/config/engine-fields';
import type {
  ConfigChange,
  ConfigPath,
  ConfigSnapshot,
  Engine,
  PageMode,
} from '@/lib/config/types';
import type { AppError, Result } from '@/lib/errors';
import type { GlossaryChange, GlossaryDraft, GlossaryEntry } from '@/lib/glossary/types';
import type { LanguageCode } from '@/lib/languages';
import type { LocalPacks } from '@/lib/local-translator';
import type { ProviderIcon } from '@/lib/provider-icons';
import type { SiteMemory } from '@/lib/site-memory';

export interface PageInfo {
  title: string;
  /** `<html lang>`; empty when the page does not declare one. */
  language: string;
}

/** Whose API key it is: a built-in engine that takes one, or a custom provider. */
export type SecretProviderId = KeyedEngine;

/** Never carries the key itself: `last4` is empty for short keys. */
export interface SecretStatusInfo {
  configured: boolean;
  last4: string;
}

/**
 * Unsaved settings-page values; `apiKey` falls back to the key saved for `engine`
 * when omitted or blank. A custom id need not exist in the config yet.
 */
export interface ProviderTestDraft {
  engine: Engine;
  baseURL: string;
  model: string;
  apiKey?: string;
  /** Thinking switch (OpenAI, DeepSeek, Gemini); off when omitted, as in the config default. */
  thinking?: boolean;
  /** Extra request body text (OpenAI and custom providers), checked like a config write. */
  extraBody?: string;
  /** Text to translate instead of `Hello, world.` (the welcome page's sample, M4-F). */
  sample?: string;
}

export interface ProviderTestResult {
  latencyMs: number;
  text: string;
}

/** A page-translation session as the toolbar panel sees it (content script → popup). */
export interface PageState {
  phase: 'idle' | 'running' | 'done';
  mode: PageMode;
  /** Units with a rendered translation. */
  translated: number;
  /** Units whose last attempt failed and can be retried. */
  failed: number;
  /** Paragraphs too long to translate, marked in the page and never sent; only present above zero. */
  skipped?: number;
  /** Engine-level problem that paused the session; it is shown once, not per paragraph. */
  engineError?: AppError;
  /** Engine this session actually uses: fixed at start, "这次先用" can change it. */
  engine?: Engine;
  /** Set once the session stopped for good (extension context invalidated); absent otherwise. */
  halted?: true;
  /**
   * Only paragraphs the reader held Ctrl over are translated: no isle, no status dot, the
   * panel still offers to translate the page. Absent for a whole-page session and when idle.
   */
  scope?: 'units';
}

/** One row of the page isle's engine list. A whitelist: no key material, URL or model. */
export interface EngineOption {
  id: Engine;
  name: string;
  /** Short label shown in a small square where the engine has no vendor icon. */
  short: string;
  /** Vendor icon (path data, never markup); absent for unrecognized custom providers. */
  icon?: ProviderIcon;
  ready: boolean;
  /** Why the engine is not ready, in the settings page's wording. */
  note?: string;
  /** `chrome-local` only: the languages whose pack is there. */
  sources?: LanguageCode[];
}

export interface EngineOptions {
  /** The default engine set in the config (a running session keeps the one it started with). */
  configured: Engine;
  options: EngineOption[];
}

/** The keys the palette shows, as `commands.getAll()` reports them; empty when unassigned. */
export interface PaletteShortcuts {
  'translate-page': string;
  'translate-selection': string;
  'open-palette': string;
}

/** Status the content script reports so the toolbar icon can show its dot. */
export type PageStatus = 'idle' | 'running' | 'done' | 'error';

export interface CacheStatsInfo {
  count: number;
  totalBytes: number;
}

/**
 * One-shot messages between contexts. Every reply is a `Result`: handlers are
 * wrapped with `handle()` and senders go through `call()`, so nothing throws
 * across a context boundary. Payloads are not validated: every sender is this
 * extension's own code (config and glossary writes are validated by their repositories, and
 * accepted from extension pages only, but for the one switch of `captions.setEnabled` and the
 * one new entry of `glossary.add`).
 */
export interface ProtocolMap {
  'app.getStatus'(): Result<{ version: string }>;
  'config.patch'(changes: ConfigChange[]): Result<ConfigSnapshot>;
  'config.reset'(paths?: ConfigPath[]): Result<ConfigSnapshot>;
  /**
   * Settings page only (`validation/forbidden-sender` otherwise): one glossary entry (M4-C),
   * or a whole imported list (M4-D).
   */
  'glossary.change'(change: GlossaryChange): Result<GlossaryEntry[]>;
  /**
   * content → background (top frame of a web page): the selection card adds one entry. It can
   * change or remove nothing, and the reply never carries the glossary. Errors come with
   * `userMessage`.
   */
  'glossary.add'(entry: GlossaryDraft): Result<null>;
  /** Settings page only (`validation/forbidden-sender` otherwise). */
  'secrets.set'(args: { provider: SecretProviderId; key: string | null }): Result<SecretStatusInfo>;
  /** Every built-in provider, plus each custom provider that has a key. */
  'secrets.status'(): Result<Partial<Record<SecretProviderId, SecretStatusInfo>>>;
  /** extension pages → background: the on-device engine's packs, as the background sees them. */
  'local.packs'(args: { target: LanguageCode }): Result<LocalPacks>;
  'provider.test'(draft: ProviderTestDraft): Result<ProviderTestResult>;
  'cache.stats'(): Result<CacheStatsInfo>;
  'cache.clear'(): Result<null>;
  /** popup → top frame (frameId 0) of a given tab. */
  'page.getInfo'(): Result<PageInfo>;
  /** popup → content (frameId 0): page-translation session control. */
  'page.getState'(): Result<PageState>;
  'page.start'(args: { engine?: Engine }): Result<PageState>;
  'page.stop'(): Result<PageState>;
  'page.setMode'(mode: PageMode): Result<PageState>;
  'page.retryFailed'(): Result<PageState>;
  /** background → content: the translate-page shortcut. */
  'page.toggle'(): Result<PageState>;
  /** content → background: engines the isle can offer; read-only, never carries keys or URLs. */
  'engine.options'(): Result<EngineOptions>;
  /** content → background: drives the toolbar icon's status dot for the sender tab. */
  'page.status'(status: PageStatus): Result<null>;
  /**
   * content → background (top frame): opens the settings page. Navigation only. `page`
   * (one of these two): a new tab on that settings page (the text box's "Settings", M4-E2;
   * the selection card's, when a term is already there).
   */
  'options.open'(args?: { page?: 'services' | 'glossary' }): Result<null>;
  /** YouTube's top frame → background: the switch in the player. Writes that one setting. */
  'captions.setEnabled'(enabled: boolean): Result<null>;
  /** content → background (top frame): the keys actually in effect for the palette's rows. */
  'shortcuts.get'(): Result<PaletteShortcuts>;
  /** extension pages → background: "总是翻译此站". */
  'site.setAlways'(args: { origin: string; always: boolean }): Result<SiteMemory>;
  /**
   * background → content (frameId 0): open the selection card. From the context menu
   * `selectionText` and the menu's `frameId` are set; from the shortcut both are absent.
   */
  'selection.open'(args: { selectionText?: string; frameId?: number }): Result<null>;
  /** background → content (frameId 0): the open-palette shortcut opens or closes the palette. */
  'palette.toggle'(): Result<null>;
  /**
   * background → content (frameId 0): translate the focused text box (M4-E1), or cancel the
   * one in flight. From the context menu `frameId` is the menu's frame (not 0: an iframe).
   */
  'input.translate'(args: { frameId?: number }): Result<null>;
  /** background → content (frameId 0): polish the focused text box (M4-E2); as above. */
  'input.polish'(args: { frameId?: number }): Result<null>;
}

export const { sendMessage, onMessage } = defineExtensionMessaging<ProtocolMap>();

// ---------------------------------------------------------------- Port et-translate

export { TRANSLATE_PORT_NAME } from './port-name';

/** Larger payloads are rejected with `validation/payload-too-large`. */
export const TRANSLATE_PAYLOAD_LIMITS = { maxItems: 200, maxChars: 50_000 } as const;

export interface TranslateItem {
  id: string;
  text: string;
}

export interface TranslateRequest {
  items: TranslateItem[];
  /** Defaults to the configured source / target language. */
  source?: LanguageCode | 'auto';
  target?: LanguageCode;
  /** Engine this session uses (fixed at start, "这次先用 Google" can change it); never written to the config. */
  engine?: Engine;
  /**
   * Stream the translation as `delta` / `reset` chunks before the final chunk.
   * Single item only (`validation/invalid-payload` otherwise).
   */
  stream?: true;
  /** Skip the same-language check: the user explicitly asked (menu, shortcut). */
  force?: true;
  /**
   * Also send the item's British and American IPA, and into Simplified Chinese its dictionary
   * senses, in a `phonetic` chunk when it is a single English word the bundled tables know.
   * Single item only (ignored otherwise); never part of the cache key. The caller decides
   * whether the text is English.
   */
  phonetic?: true;
  /**
   * Text box drafts (M4-E1): never read from or written to the cache, never joined with
   * another request's segment, and kept out of the HTTP cache.
   */
  noCache?: true;
  /**
   * Only wanted now (captions): counts its time limit from the request and fails at once on a
   * long rate limit, as a `stream` request does; the caller asks again itself.
   */
  live?: true;
  /**
   * One page paragraph the reader asks for again: alone, ahead of the page's own requests, and
   * failing at once on a long rate limit. `cached`: another engine, from the cache when it
   * holds the text. `fresh`: never from the cache, but written to it. Single item only; not
   * with `stream`, `noCache`, `live` or `task`.
   */
  redo?: 'cached' | 'fresh';
  /**
   * `polish` (M4-E2): rewrite the item in its own language with the polish prompt; AI engines
   * only (`config/polish-needs-ai`). Needs `stream`, `noCache` and a single item; no
   * same-language skip, glossary or style.
   * `article` (docs/plans/subtitle-article-pr2.md): the items are sentences of one talk, in a
   * row, translated together by an AI engine; a translation may start with `¶` (a new paragraph).
   * Each is delivered once its whole batch has been checked, so none is ever revoked. Not with
   * `stream`, `noCache`, `redo` or `phonetic`.
   */
  task?: 'polish' | 'article';
  /** `article` only: what was said just before the items, for reference; never a cache key. */
  context?: string[];
  /**
   * `article` only: asked for once more, as the first answer looked one sentence off. This one
   * is taken and cached as it is: some sentences do have the same translation.
   */
  accept?: true;
}

/**
 * - `translated`: `text` is the translation.
 * - `unchanged`: nothing to translate (blank input) or the translation equals the source.
 * - `same-language`: detected as already in the target language; `text` is the source.
 */
export type TranslateDisposition = 'translated' | 'unchanged' | 'same-language';

/**
 * One final chunk per item, in completion order. Stream requests may send `reset`
 * (drop the increments received so far: a new attempt starts) and `delta`
 * (append) chunks before it; the final chunk replaces whatever was accumulated.
 * A `phonetic` request may also get one `phonetic` chunk (the word's readings, and into
 * Simplified Chinese its dictionary senses; either may be missing), before or after the final
 * chunk but always before the request ends; it is not a result, so consumers must test
 * for it (like `delta` / `reset`) before treating a chunk as final.
 * A page (non-stream) request may get one `revoked` chunk after an item's translated
 * final chunk, before the request ends: that translation (`revoked`) came early from an
 * AI batch that then failed its check as a whole, and must be taken back and asked for again.
 */
export type TranslateChunk =
  | { id: string; text: string; disposition: TranslateDisposition; cached: boolean }
  | { id: string; error: AppError }
  | { id: string; delta: string }
  | { id: string; reset: true }
  | { id: string; revoked: string }
  /**
   * British and American IPA without slashes, and the senses: at least one of the three.
   * `lemma` is set only when the readings are the headword's (the form's own could not be
   * derived). `senses`: Simplified Chinese, the word's own and its headword's.
   */
  | {
      id: string;
      phonetic: { uk?: string; us?: string };
      lemma?: string;
      senses?: { own?: string[]; base?: { word: string; lines: string[] } };
    };

export interface TranslateDone {
  total: number;
  failed: number;
}
