import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Availability,
  type LanguagePair,
  type LocalPacks,
  languagePair,
  localReadiness,
  packSources,
  readLocalPacks,
  type TranslatorApi,
  translatorApi,
} from './local-translator';

afterEach(() => vi.unstubAllGlobals());

const apiWith = (availability: (pair: LanguagePair) => Promise<Availability>): TranslatorApi => ({
  availability,
  create: () => Promise.reject(new Error('not here')),
});

describe('translatorApi', () => {
  it('is read on every call, and only when complete', () => {
    expect(translatorApi()).toBeUndefined();
    vi.stubGlobal('Translator', { availability: () => {} });
    expect(translatorApi()).toBeUndefined();
    const api = { availability: () => {}, create: () => {} };
    vi.stubGlobal('Translator', api);
    expect(translatorApi()).toBe(api);
  });
});

describe('language packs', () => {
  it("names the Chinese scripts Chrome's way", () => {
    expect(languagePair('zh-TW', 'zh-CN')).toEqual({
      sourceLanguage: 'zh-Hant',
      targetLanguage: 'zh',
    });
  });

  it('offers every other language, English first', () => {
    expect(packSources('zh-CN')).toEqual(['en', 'ja', 'ko', 'zh-TW']);
    expect(packSources('en')).toEqual(['ja', 'ko', 'zh-CN', 'zh-TW']);
  });

  it('asks Chrome for each of them; a pair it refuses is unavailable', async () => {
    const api = apiWith(async ({ sourceLanguage }) => {
      if (sourceLanguage === 'ko') throw new Error('no');
      return sourceLanguage === 'en' ? 'available' : 'downloadable';
    });
    expect(await readLocalPacks('zh-CN', api)).toEqual({
      supported: true,
      target: 'zh-CN',
      packs: { en: 'available', ja: 'downloadable', ko: 'unavailable', 'zh-TW': 'downloadable' },
    });
  });

  it('is unsupported when every pair is refused', async () => {
    const api = apiWith(async () => 'unavailable');
    expect((await readLocalPacks('en', api)).supported).toBe(false);
  });

  it('is still being checked when no answer comes, and does not wait for one', async () => {
    vi.useFakeTimers();
    try {
      const silent = readLocalPacks(
        'en',
        apiWith(() => new Promise(() => {})),
      );
      await vi.advanceTimersByTimeAsync(3000);
      const packs = await silent;
      expect(packs).toEqual({ supported: true, target: 'en', packs: {} });
      expect(localReadiness(packs)).toBe('checking');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when there is no API', async () => {
    expect(await readLocalPacks('en')).toEqual({ supported: false, target: 'en', packs: {} });
  });
});

describe('localReadiness', () => {
  const packs: LocalPacks = {
    supported: true,
    target: 'zh-CN',
    packs: { en: 'available', ja: 'downloadable', ko: 'unavailable' },
  };
  it.each([
    [undefined, undefined, 'checking'],
    [{ ...packs, supported: false }, undefined, 'unsupported'],
    [packs, undefined, 'ready'],
    [packs, 'ja', 'needs-pack'],
    [packs, 'ko', 'ready'],
    [packs, 'zh-CN', 'ready'],
    [{ ...packs, packs: { en: 'downloading' } }, undefined, 'needs-pack'],
  ] as const)('%#', (value, source, expected) => {
    expect(localReadiness(value, source)).toBe(expected);
  });
});
