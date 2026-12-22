import { type LanguageCode, normalizeLanguage } from '@/lib/languages';

// Chrome's built-in on-device translation (the Translator API, desktop Chrome 138 and later):
// the parts the background engine (translate/providers/chrome-local.ts) and the settings page
// share. Pure: no extension APIs, no copy.
//
// Two rules measured on real Chrome (docs/reviews/2026-12-20-m3e-local-engine-spike.md):
// - in the background, `create()` starts a download without any click, so it is only ever
//   called after `availability()` said `available`;
// - on a page, the click that starts a download is consumed by the first `await`.

export interface LanguagePair {
  sourceLanguage: string;
  targetLanguage: string;
}

export type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

export interface LocalTranslator {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy?(): void;
}

export interface DownloadMonitor {
  addEventListener(type: 'downloadprogress', listener: (event: { loaded: number }) => void): void;
}

export interface TranslatorApi {
  availability(pair: LanguagePair): Promise<Availability>;
  create(
    options: LanguagePair & { monitor?: (monitor: DownloadMonitor) => void },
  ): Promise<LocalTranslator>;
}

/** Looked up on every call: undefined in an older Chrome, or where a policy turned it off. */
export function translatorApi(): TranslatorApi | undefined {
  const api = (globalThis as { Translator?: Partial<TranslatorApi> }).Translator;
  return typeof api?.availability === 'function' && typeof api.create === 'function'
    ? (api as TranslatorApi)
    : undefined;
}

/** The API's own names for the two Chinese scripts. */
export function languagePair(source: LanguageCode, target: LanguageCode): LanguagePair {
  const tag = (code: LanguageCode) =>
    code === 'zh-CN' ? 'zh' : code === 'zh-TW' ? 'zh-Hant' : code;
  return { sourceLanguage: tag(source), targetLanguage: tag(target) };
}

/** The source languages offered, in the order the settings page lists them. */
const SOURCES: readonly LanguageCode[] = ['en', 'ja', 'ko', 'zh-CN', 'zh-TW'];

export function packSources(target: LanguageCode): LanguageCode[] {
  return SOURCES.filter((code) => code !== target);
}

/** Every source language's pack for one target, as the background sees them. */
export interface LocalPacks {
  /** Whether the background can translate into `target` from any language at all. */
  supported: boolean;
  target: LanguageCode;
  /** A language without an entry has had no answer yet. */
  packs: Partial<Record<LanguageCode, Availability>>;
}

/** An answer that never comes must not hold up the engine lists, which wait for it. */
const AVAILABILITY_TIMEOUT_MS = 3000;

function answered(state: Promise<Availability>): Promise<Availability | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), AVAILABILITY_TIMEOUT_MS);
    state
      .catch((): Availability => 'unavailable')
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      });
  });
}

export async function readLocalPacks(
  target: LanguageCode,
  api = translatorApi(),
): Promise<LocalPacks> {
  if (!api) return { supported: false, target, packs: {} };
  const entries = await Promise.all(
    packSources(target).map(async (source) => {
      return [source, await answered(api.availability(languagePair(source, target)))] as const;
    }),
  );
  // A policy can also leave the API in place and refuse every pair.
  const supported = entries.some(([, state]) => state !== 'unavailable');
  return {
    supported,
    target,
    packs: Object.fromEntries(entries.filter(([, state]) => state !== undefined)),
  };
}

/** What an engine list needs to know: one ready pack is enough to offer the engine. */
export type LocalReadiness = 'checking' | 'unsupported' | 'needs-pack' | 'ready';

/**
 * `source`: the page's language when it is known. Only a pack that can still be downloaded
 * holds the engine back for it; one Chrome does not offer is for the translation itself to say.
 */
export function localReadiness(
  packs: LocalPacks | undefined,
  source?: LanguageCode,
): LocalReadiness {
  if (!packs) return 'checking';
  if (!packs.supported) return 'unsupported';
  const own = source && packs.packs[source];
  if (own && own !== 'unavailable') return own === 'available' ? 'ready' : 'needs-pack';
  const states = Object.values(packs.packs);
  if (states.includes('available')) return 'ready';
  return states.length === 0 ? 'checking' : 'needs-pack';
}

/** The languages whose pack is there: what can be translated right now. */
export function readySources(packs: LocalPacks | undefined): LanguageCode[] {
  return packSources(packs?.target ?? 'en').filter((code) => packs?.packs[code] === 'available');
}

/**
 * Whether to offer this engine in place of a failed one. Stricter than `localReadiness`: a way
 * out must not end in another error, so a known language (`source`, any tag) needs its own pack.
 */
export function canStandIn(ready: readonly LanguageCode[], source: string | undefined): boolean {
  if (!source) return ready.length > 0;
  const code = normalizeLanguage(source);
  return code !== undefined && ready.includes(code);
}
