import type { AppError } from '@/lib/errors';
import { type DetectedLanguages, type LanguageCode, normalizeLanguage } from '@/lib/languages';
import {
  type LocalTranslator,
  languagePair,
  type TranslatorApi,
  translatorApi,
} from '@/lib/local-translator';
import {
  DETECT_MIN_PERCENTAGE,
  DETECT_TIMEOUT_MS,
  type DetectLanguage,
  detectWithBrowser,
  stripForDetection,
} from '../language';
import type { ProviderAdapter, ProviderContext, ProviderEvent } from '../types';
import {
  abortedError,
  localFailedError,
  localNotReadyError,
  localUnavailableError,
  localUnsupportedSourceError,
} from './errors';
import { fromHtml, hasTags, stripTags, stripTermMarks, toHtml } from './google-html';

// Chrome's on-device translation (M3e, docs/plans/m3e-local-engine.md), run in the background.
// It needs a source language, so each batch is sorted into scripts first; it never downloads
// anything (see lib/local-translator.ts).

const LIMITS = { maxItems: 50, maxChars: 5000 };
/** Plenty for detection, whatever the batch size. */
const DETECT_MAX_CHARS = 2000;

const LETTER = /\p{L}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL = /\p{Script=Hangul}/gu;
/** Chinese, Japanese and Korean characters; by extension, so that "ー" counts as kana. */
const CJK = /(?=\p{L})[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/gu;
/** Words of any other script: a character is compared with a word, as both carry a meaning. */
const WORD = /(?:(?![\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}])\p{L})+/gu;
const LATIN_WORD = /\p{Script=Latin}+/gu;
/** Below one kana in this many characters, it is Chinese with a の in it as likely as Japanese. */
const KANA_SHARE = 10;
/** Letters from which a segment's own language can be told; a shorter one goes by its group. */
const ALONE_LETTERS = 40;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/**
 * What to do with one segment: translate it from `source`, or hand it back as it is.
 * `guessed`: not read off the text itself, so the result must not be cached (the cache key
 * says `auto`, and a wrong guess would keep coming back).
 */
type SourcePick =
  | { source: LanguageCode; guessed: boolean }
  | { source: 'unsupported' }
  /** No words at all: numbers, symbols. */
  | { source: 'none' };

/** The main language of `texts`: a tag when detection is sure, undefined when it is not. */
async function detectMain(
  texts: string[],
  detect: DetectLanguage,
  signal: AbortSignal,
): Promise<string | undefined> {
  const text = texts.join('\n').slice(0, DETECT_MAX_CHARS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), DETECT_TIMEOUT_MS);
  });
  let result: DetectedLanguages | undefined;
  try {
    result = await untilAborted(signal, Promise.race([detect(text), timeout]));
  } catch (error) {
    if (signal.aborted) throw error;
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  if (!result?.isReliable) return undefined;
  const [top] = [...result.languages].sort((a, b) => b.percentage - a.percentage);
  return top && top.language !== 'und' && top.percentage >= DETECT_MIN_PERCENTAGE
    ? top.language
    : undefined;
}

/** Each segment's source language (plan section 2). */
export async function pickSources(
  batch: readonly string[],
  ctx: Pick<ProviderContext, 'source' | 'signal'>,
  detect: DetectLanguage,
): Promise<SourcePick[]> {
  const { source } = ctx;
  if (source !== 'auto') return batch.map(() => ({ source, guessed: false }));
  const picks: (SourcePick | undefined)[] = [];
  const han: number[] = [];
  const rest: number[] = [];
  const texts = batch.map(stripForDetection);
  /** Characters surely Japanese, against those Han alone cannot tell. */
  let japanese = 0;
  let open = 0;
  for (const [index, text] of texts.entries()) {
    const cjk = count(text, CJK);
    if (count(text, LETTER) === 0) picks[index] = { source: 'none' };
    else if (cjk <= count(text, WORD)) rest.push(index);
    else if (count(text, HANGUL) * 2 > cjk) picks[index] = { source: 'ko', guessed: false };
    else if (count(text, KANA) * KANA_SHARE >= cjk) {
      picks[index] = { source: 'ja', guessed: false };
      japanese += cjk;
    } else {
      han.push(index);
      open += cjk;
    }
  }
  const detectGroup = (group: number[]) =>
    detectMain(
      group.map((index) => texts[index] ?? ''),
      detect,
      ctx.signal,
    );
  if (han.length > 0) {
    // Kanji-only lines (titles, mostly) among Japanese ones are Japanese, whatever the detection
    // would make of them; not a Chinese page because one line on it is.
    const main = japanese > 0 && japanese >= open ? undefined : await detectGroup(han);
    const code = main && normalizeLanguage(main);
    const sure = code === 'zh-CN' || code === 'zh-TW' || code === 'ja';
    const pick: SourcePick = {
      source: sure ? code : japanese > 0 ? 'ja' : 'zh-CN',
      guessed: !sure || (japanese > 0 && code !== 'ja'),
    };
    for (const index of han) picks[index] = pick;
  }
  if (rest.length > 0) {
    const main = await detectGroup(rest);
    await Promise.all(
      rest.map(async (index) => {
        const text = texts[index] ?? '';
        // Another alphabet: no language offered is written in it, whatever the group is.
        if (count(text, LATIN_WORD) * 2 < count(text, WORD)) {
          picks[index] = { source: 'unsupported' };
          return;
        }
        // A French paragraph on an English page is told by itself, a menu item only by the rest.
        const long = rest.length > 1 && count(text, LETTER) >= ALONE_LETTERS;
        const own = (long ? await detectGroup([index]) : undefined) ?? main;
        const code = own && normalizeLanguage(own);
        if (code) picks[index] = { source: code, guessed: false };
        // Latin letters nobody could place are English more often than not; a language that was
        // recognized but is not offered is beyond this engine.
        else picks[index] = own ? { source: 'unsupported' } : { source: 'en', guessed: true };
      }),
    );
  }
  return picks.map((pick) => pick ?? { source: 'none' });
}

/**
 * `promise`, or a rejection as soon as `signal` aborts. The scheduler's timeouts live in its
 * fetch, which this engine never uses: without this, a call of Chrome's that never settles
 * would keep its slot, one of the few shared with Google.
 */
function untilAborted<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export interface ChromeLocalDeps {
  api?: () => TranslatorApi | undefined;
  detect?: DetectLanguage;
}

export function createChromeLocalAdapter(deps: ChromeLocalDeps = {}): ProviderAdapter {
  const readApi = deps.api ?? translatorApi;
  const detect = deps.detect ?? detectWithBrowser;
  /** One instance per language pair, shared by every batch; dropped as soon as it fails. */
  const instances = new Map<string, Promise<LocalTranslator>>();

  /** The shared instance; rejects with why there is none. Never starts a download. */
  async function translatorFor(
    api: TranslatorApi,
    source: LanguageCode,
    target: LanguageCode,
    signal: AbortSignal,
  ): Promise<{ key: string; pending: Promise<LocalTranslator>; instance: LocalTranslator }> {
    const pair = languagePair(source, target);
    const key = `${pair.sourceLanguage}>${pair.targetLanguage}`;
    let pending = instances.get(key);
    if (!pending) {
      let state: Awaited<ReturnType<TranslatorApi['availability']>>;
      try {
        state = await untilAborted(signal, api.availability(pair));
      } catch {
        throw signal.aborted ? abortedError() : localFailedError();
      }
      if (state === 'unavailable') throw localUnsupportedSourceError();
      if (state !== 'available') throw localNotReadyError(source);
      // Another batch may have created it while this one asked.
      pending = instances.get(key) ?? api.create(pair);
      instances.set(key, pending);
    }
    try {
      return { key, pending, instance: await untilAborted(signal, pending) };
    } catch (error) {
      // Failed, or still not there when this batch ran out of time: the next one starts over.
      drop(key, pending);
      if (signal.aborted) throw abortedError();
      throw (error as { name?: unknown } | null)?.name === 'NotAllowedError'
        ? localNotReadyError(source)
        : localFailedError();
    }
  }

  function drop(key: string, pending: Promise<LocalTranslator>) {
    if (instances.get(key) === pending) instances.delete(key);
  }

  /**
   * One segment. Plain text goes as it is; tags, line breaks and term marks go as the HTML
   * elements Chrome keeps (google-html.ts). When those do not come back intact, a segment
   * with terms is handed back without marks, as Google's adapter does (the service then asks
   * again without the glossary); any other is translated without its tags.
   */
  async function one(
    text: string,
    terms: boolean,
    run: (text: string) => Promise<string>,
  ): Promise<string> {
    if (!hasTags(text) && !text.includes('\n')) return run(text);
    const html = toHtml(text);
    if (html !== undefined) {
      const restored = fromHtml(await run(html), text);
      if (restored !== undefined) return restored;
    }
    if (terms) return stripTermMarks(text);
    const bare = stripTags(text);
    return bare === text ? run(text) : one(bare, false, run);
  }

  async function* translate(
    batch: string[],
    ctx: ProviderContext,
  ): AsyncGenerator<ProviderEvent, void, undefined> {
    const api = readApi();
    if (!api) throw localUnavailableError();
    const { signal, target } = ctx;
    const picks = await pickSources(batch, ctx, detect);

    /** Languages of this batch that cannot be translated, and why. */
    const refused = new Map<LanguageCode, AppError>();
    let failures = 0;

    // One at a time, each handed over as it is done: the page fills in as it goes, and a
    // selection card waits for a sentence, never for a page.
    for (const [index, text] of batch.entries()) {
      const pick = picks[index] ?? { source: 'none' };
      if (pick.source === 'none' || pick.source === target) {
        yield { type: 'item', index, text: stripTermMarks(text), uncached: true };
        continue;
      }
      if (pick.source === 'unsupported') {
        yield { type: 'refused', index, error: localUnsupportedSourceError() };
        continue;
      }
      const { source, guessed } = pick;
      let ready: Awaited<ReturnType<typeof translatorFor>> | undefined;
      if (!refused.has(source)) {
        try {
          ready = await translatorFor(api, source, target, signal);
        } catch (caught) {
          const error = caught as AppError;
          // Anything but "this language is not there" fails the batch and is retried.
          if (
            error.code !== 'provider/local-not-ready' &&
            error.code !== 'provider/local-unsupported-source'
          ) {
            throw error;
          }
          refused.set(source, error);
        }
      }
      const error = refused.get(source);
      if (error) yield { type: 'refused', index, error };
      if (!ready) continue;
      const { instance } = ready;
      let translated: string;
      try {
        translated = await one(text, ctx.terms === true, (input) =>
          untilAborted(signal, instance.translate(input, { signal })),
        );
      } catch {
        if (signal.aborted) throw abortedError();
        // The next segment gets a fresh instance. One that fails alone does not take the rest
        // of the batch with it; a second failure says it is the engine.
        drop(ready.key, ready.pending);
        failures += 1;
        if (failures > 1 || batch.length === 1) throw localFailedError();
        yield { type: 'refused', index, error: localFailedError() };
        continue;
      }
      yield { type: 'item', index, text: translated, ...(guessed && { uncached: true as const }) };
    }
  }

  return { kind: 'mt', limits: LIMITS, translate };
}
