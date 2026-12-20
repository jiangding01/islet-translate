import { describe, expect, it, vi } from 'vitest';
import type { DetectedLanguages, LanguageCode } from '@/lib/languages';
import type { Availability, LanguagePair, TranslatorApi } from '@/lib/local-translator';
import type { DetectLanguage } from '../language';
import { collect, makeCtx } from '../test-utils';
import type { ProviderContext } from '../types';
import { createChromeLocalAdapter } from './chrome-local';

const name = (pair: LanguagePair) => `${pair.sourceLanguage}>${pair.targetLanguage}`;

/** A fake Translator: `translate` answers `[source>target] text` unless told otherwise. */
function fakeApi(
  states: Record<string, Availability> = {},
  translate: (text: string, pair: string) => Promise<string> = async (text, pair) =>
    `[${pair}] ${text}`,
) {
  const api = {
    availability: vi.fn(
      async (pair: LanguagePair): Promise<Availability> => states[name(pair)] ?? 'available',
    ),
    create: vi.fn(async (pair: LanguagePair) => ({
      translate: (text: string) => translate(text, name(pair)),
    })),
  };
  return api satisfies TranslatorApi;
}

const sure = (language: string, percentage = 100): DetectedLanguages => ({
  isReliable: true,
  languages: [{ language, percentage }],
});
const unsure: DetectedLanguages = { isReliable: false, languages: [] };

function setup(
  api: TranslatorApi | undefined = fakeApi(),
  detect: DetectLanguage = async () => sure('en'),
) {
  const detectLanguage = vi.fn(detect);
  const adapter = createChromeLocalAdapter({ api: () => api, detect: detectLanguage });
  const run = async (batch: string[], ctx: Partial<ProviderContext> = {}) =>
    (await collect(adapter.translate(batch, makeCtx({ prompt: undefined, ...ctx })))).map(
      (event) => {
        if (event.type === 'refused') return { refused: event.error.code };
        if (event.type !== 'item') throw new Error(`unexpected ${event.type}`);
        return event.uncached ? { uncached: event.text } : event.text;
      },
    );
  return { adapter, detectLanguage, run };
}

const UNSUPPORTED = { refused: 'provider/local-unsupported-source' };
const NOT_READY = { refused: 'provider/local-not-ready' };
const code = (value: string) => expect.objectContaining({ code: value });

describe('source language of each segment', () => {
  it('uses the given source language without detecting', async () => {
    const { run, detectLanguage } = setup();
    expect(await run(['東京', 'x 1'], { source: 'ja' })).toEqual(['[ja>zh] 東京', '[ja>zh] x 1']);
    expect(detectLanguage).not.toHaveBeenCalled();
  });

  it('sorts a mixed batch by script and detects the rest once', async () => {
    const { run, detectLanguage } = setup();
    expect(await run(['Hello', 'こんにちは', '안녕하세요', 'World'])).toEqual([
      '[en>zh] Hello',
      '[ja>zh] こんにちは',
      '[ko>zh] 안녕하세요',
      '[en>zh] World',
    ]);
    expect(detectLanguage).toHaveBeenCalledTimes(1);
    expect(detectLanguage).toHaveBeenCalledWith('Hello\nWorld');
  });

  it('takes kanji-only lines among Japanese ones as Japanese, uncached', async () => {
    const { run, detectLanguage } = setup();
    expect(await run(['東京大学', '東京へ行きます'])).toEqual([
      { uncached: '[ja>zh] 東京大学' },
      '[ja>zh] 東京へ行きます',
    ]);
    expect(detectLanguage).not.toHaveBeenCalled();
  });

  it('does not read a Chinese page as Japanese for one の in it', async () => {
    const { run } = setup(undefined, async () => sure('zh'));
    const batch = ['这家店的招牌菜叫做鲜の味，很多人专程来吃，周末要排队', '营业时间', '鲜の味'];
    expect(await run(batch, { target: 'en' })).toEqual([
      { uncached: `[zh>en] ${batch[0]}` },
      { uncached: '[zh>en] 营业时间' },
      '[ja>en] 鲜の味',
    ]);
  });

  it.each([
    ['zh-TW', 'zh-Hant', false],
    ['zh', 'zh', false],
    ['ja', 'ja', false],
    ['fr', 'zh', true],
  ])('reads a Han group detected as %s as %s', async (detected, tag, guessed) => {
    const { run } = setup(undefined, async () => sure(detected));
    const text = `[${tag}>en] 國際`;
    expect(await run(['國際'], { target: 'en' })).toEqual([guessed ? { uncached: text } : text]);
  });

  it('takes Latin text nobody could place as English, uncached', async () => {
    for (const result of [unsure, sure('en', 60), sure('und')]) {
      const { run } = setup(undefined, async () => result);
      expect(await run(['OK'])).toEqual([{ uncached: '[en>zh] OK' }]);
    }
  });

  it('does the same when detection fails or never answers', async () => {
    const broken = setup(undefined, async () => {
      throw new Error('gone');
    });
    expect(await broken.run(['OK'])).toEqual([{ uncached: '[en>zh] OK' }]);
    vi.useFakeTimers();
    try {
      const silent = setup(undefined, () => new Promise(() => {}));
      const result = silent.run(['OK']);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toEqual([{ uncached: '[en>zh] OK' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a language it does not offer', async () => {
    const api = fakeApi();
    const french = setup(api, async () => sure('fr'));
    expect(await french.run(['Bonjour'])).toEqual([UNSUPPORTED]);
    const cyrillic = setup(api, async () => unsure);
    expect(await cyrillic.run(['Привет'])).toEqual([UNSUPPORTED]);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('does not take a segment in another alphabet or language for the rest of its batch', async () => {
    const french = 'Les bateaux de pêche partent avant le lever du soleil chaque matin.';
    const { run } = setup(undefined, async (text) => sure(text === french ? 'fr' : 'en'));
    expect(await run(['Hello', 'Привет, мир', french])).toEqual([
      '[en>zh] Hello',
      UNSUPPORTED,
      UNSUPPORTED,
    ]);
  });

  it('goes by what a segment is mostly written in', async () => {
    const { run } = setup(undefined, async () => unsure);
    const shrug = 'Nobody knows why it broke ¯\\_(ツ)_/¯';
    expect(await run([shrug, 'TypeScriptでReactを書く', 'カラオケー'])).toEqual([
      { uncached: `[en>zh] ${shrug}` },
      '[ja>zh] TypeScriptでReactを書く',
      '[ja>zh] カラオケー',
    ]);
    // A text box: Chinese with English terms in it, and the other way round.
    expect(await run(['修复 useEffect 的 bug'], { target: 'en' })).toEqual([
      { uncached: '[zh>en] 修复 useEffect 的 bug' },
    ]);
    expect(await run(['Visit 東京 now'])).toEqual([{ uncached: '[en>zh] Visit 東京 now' }]);
  });

  it('keeps tags out of the detection', async () => {
    const { run, detectLanguage } = setup();
    await run(['<t0>Hello</t0> <z1/>there']);
    expect(detectLanguage.mock.calls[0]?.[0]).not.toContain('<');
  });

  it('hands back numbers and text already in the target language', async () => {
    const { run } = setup(undefined, async () => sure('zh'));
    expect(await run(['1,234.5', '你好世界', 'こんにちは'])).toEqual([
      { uncached: '1,234.5' },
      { uncached: expect.stringContaining('你好世界') },
      '[ja>zh] こんにちは',
    ]);
  });
});

describe('language packs', () => {
  it.each(['downloadable', 'downloading'] as const)(
    'never creates a translator while the pack is %s',
    async (state) => {
      const api = fakeApi({ 'en>zh': state });
      const { run, adapter } = setup(api);
      expect(await run(['Hello'])).toEqual([NOT_READY]);
      const [event] = await collect(adapter.translate(['Hello'], makeCtx()));
      expect(event).toMatchObject({
        error: { language: 'en' satisfies LanguageCode, retryable: false },
      });
      expect(api.create).not.toHaveBeenCalled();
    },
  );

  it('translates what it can and says why not for the rest', async () => {
    const api = fakeApi({ 'ja>zh': 'downloadable' });
    const { run } = setup(api);
    expect(await run(['こんにちは', 'Hello', 'さようなら'])).toEqual([
      NOT_READY,
      '[en>zh] Hello',
      NOT_READY,
    ]);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('says a pair Chrome does not have is unsupported', async () => {
    const { run } = setup(fakeApi({ 'zh-Hant>zh': 'unavailable' }));
    expect(await run(['國際'], { source: 'zh-TW' })).toEqual([UNSUPPORTED]);
  });

  it('says so when Chrome has no Translator', async () => {
    const adapter = createChromeLocalAdapter({ api: () => undefined });
    await expect(collect(adapter.translate(['Hello'], makeCtx()))).rejects.toEqual(
      code('provider/local-unavailable'),
    );
  });
});

describe('instances', () => {
  it('shares one instance across batches running at once', async () => {
    const api = fakeApi();
    const { run } = setup(api);
    await Promise.all([run(['Hello']), run(['World'])]);
    await run(['Again']);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('drops an instance that failed, so the next try gets a new one', async () => {
    let broken = true;
    const api = fakeApi({}, async (text) => {
      if (broken) throw new DOMException('crashed', 'UnknownError');
      return `ok ${text}`;
    });
    const { run } = setup(api);
    await expect(run(['Hello'])).rejects.toEqual(
      expect.objectContaining({ code: 'provider/server-error', retryable: true }),
    );
    broken = false;
    expect(await run(['Hello'])).toEqual(['ok Hello']);
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it('goes on past one segment that fails, and gives up on the second', async () => {
    const api = fakeApi({}, async (text) => {
      if (text.startsWith('bad')) throw new DOMException('no', 'UnknownError');
      return `ok ${text}`;
    });
    const { run } = setup(api);
    expect(await run(['one', 'bad', 'two'])).toEqual([
      'ok one',
      { refused: 'provider/server-error' },
      'ok two',
    ]);
    await expect(run(['bad', 'bad too', 'two'])).rejects.toEqual(code('provider/server-error'));
  });

  it('reads a refused creation as a missing pack and tries again later', async () => {
    const api = fakeApi();
    api.create.mockRejectedValueOnce(new DOMException('no gesture', 'NotAllowedError'));
    const { run } = setup(api);
    expect(await run(['Hello'])).toEqual([NOT_READY]);
    expect(await run(['Hello'])).toEqual(['[en>zh] Hello']);
  });

  it.each(['availability', 'create', 'translate'] as const)(
    'gives up on a %s that never settles as soon as the batch is aborted',
    async (stuck) => {
      const never = () => new Promise<never>(() => {});
      const api = fakeApi({}, stuck === 'translate' ? never : undefined);
      if (stuck !== 'translate') api[stuck].mockImplementationOnce(never);
      const { run } = setup(api);
      const controller = new AbortController();
      const result = run(['Hello'], { signal: controller.signal });
      setTimeout(() => controller.abort(), 5);
      await expect(result).rejects.toEqual(code('network/aborted'));
      // A creation that hung is not handed to the next batch.
      if (stuck === 'create') expect(await run(['Hello'])).toEqual(['[en>zh] Hello']);
    },
  );
});

describe('tags, line breaks and terms', () => {
  it('sends plain text as it is, special characters included', async () => {
    const seen: string[] = [];
    const { run } = setup(
      fakeApi({}, async (text) => {
        seen.push(text);
        return text;
      }),
    );
    await run(['a < b & c']);
    expect(seen).toEqual(['a < b & c']);
  });

  it('sends tags and line breaks as HTML and reads them back', async () => {
    const seen: string[] = [];
    const { run } = setup(
      fakeApi({}, async (text) => {
        seen.push(text);
        return text;
      }),
    );
    expect(await run(['See <t0>this</t0> & that\nnow'])).toEqual(['See <t0>this</t0> & that\nnow']);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('<br>');
    expect(seen[0]).not.toContain('<t0>');
  });

  it('translates without tags when they did not survive', async () => {
    const { run } = setup(
      fakeApi({}, async (text) => (text.includes('<') ? 'lost' : `clean ${text}`)),
    );
    expect(await run(['See <t0>this</t0>'])).toEqual(['clean See this']);
  });

  it('hands a segment with terms back without marks when they did not survive', async () => {
    const { run } = setup(fakeApi({}, async () => 'lost'));
    expect(await run(['Use <g0>React</g0> here'], { terms: true })).toEqual(['Use React here']);
  });
});
