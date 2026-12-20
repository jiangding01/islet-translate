import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ExtPage, type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// M3e: Chrome's on-device engine (docs/plans/m3e-local-engine.md). The browser's own
// `Translator` is replaced, in the worker and in the settings page: the real one downloads
// 80 MB per language pack, and the browsers these tests run on may not have it at all.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
  await prepare(h, { clearCache: true });
});

afterAll(() => h?.close());

/** In the worker: packs listed in `ready` are there, any other can be downloaded. */
function mockWorker(ready: string[]) {
  return h.sw(`(() => {
    // One object for the worker's whole life: the engine keeps its translators.
    const log = (globalThis.__local ??= {});
    Object.assign(log, { ready: ${JSON.stringify(ready)}, created: [], texts: [] });
    const has = (p) => log.ready.includes(p.sourceLanguage + '>' + p.targetLanguage);
    Object.defineProperty(globalThis, 'Translator', { configurable: true, value: {
      availability: async (p) => (has(p) ? 'available' : 'downloadable'),
      create: async (p) => {
        log.created.push(p.sourceLanguage + '>' + p.targetLanguage);
        // What real Chrome does not do: it would start the download without asking.
        if (!has(p)) throw new Error('a download nobody asked for');
        return { translate: async (text) => {
          log.texts.push(text);
          return '【LOCAL】' + text;
        } };
      },
    } });
    return true;
  })()`);
}

const local = <T>(key: 'created' | 'texts') => h.sw<T>(`globalThis.__local.${key}`);

/** In the settings page: a download that moves when the test says so. */
const PAGE_MOCK = `Object.defineProperty(globalThis, 'Translator', { configurable: true, value: {
  availability: async () => 'downloadable',
  create: (options) => new Promise((resolve, reject) => {
    const listeners = [];
    options.monitor?.({ addEventListener: (_type, listener) => listeners.push(listener) });
    globalThis.__download = {
      pair: options.sourceLanguage + '>' + options.targetLanguage,
      active: navigator.userActivation.isActive,
      progress: (loaded) => listeners.forEach((listener) => listener({ loaded })),
      resolve: () => resolve({ translate: async (text) => text, destroy() {} }),
      reject: () => reject(new DOMException('offline', 'NetworkError')),
    };
  }),
} });`;

async function chooseEngine(engine: string) {
  const page = await h.extPage('options.html');
  expect(
    await page.send('config.patch', [{ path: 'translation.engine', value: engine }]),
  ).toMatchObject({ ok: true });
  await page.close();
}

const BUTTON = (label: string) =>
  `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === ${JSON.stringify(label)})`;

/** A real click: only that lets Chrome start a download. */
async function press(page: ExtPage, label: string) {
  const at = await waitFor(
    () =>
      page.evaluate<{ x: number; y: number } | null>(`(() => {
        const button = ${BUTTON(label)};
        if (!button || button.disabled) return null;
        button.scrollIntoView({ block: 'center' });
        const r = button.getBoundingClientRect();
        // The panel is still opening: wait until the button rests.
        const rests = globalThis.__lastY === r.y;
        globalThis.__lastY = r.y;
        return !rests ? null : { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`),
    { message: `the button "${label}"` },
  );
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.input('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  }
}

const shows = (page: ExtPage, text: string) =>
  waitFor(async () => (await page.evaluate<string>('document.body.innerText')).includes(text), {
    message: `"${text}" on the settings page`,
  });

const state = async () => (await h.tell<Ok<PageState>>('page.getState')).data;

describe('on-device engine', () => {
  it('sets up a language pack from a click: waiting, percentage, failure, ready', async () => {
    await mockWorker([]);
    const page = await h.extPage('options.html#services', { preload: PAGE_MOCK });
    await shows(page, 'Chrome on-device');
    await page.evaluate(
      `[...document.querySelectorAll('button[aria-expanded]')].find((b) => b.textContent.includes('Chrome on-device')).click()`,
    );
    await shows(page, 'Language packs · to Simplified Chinese');
    expect(await page.evaluate(`!!${BUTTON('Test connection')}`)).toBe(false);

    await press(page, 'Set up the English language pack');
    await shows(page, 'Waiting for Chrome to download…');
    expect(await page.evaluate('({ ...__download })')).toMatchObject({
      pair: 'en>zh',
      active: true,
    });
    await page.evaluate('__download.progress(0.42)');
    await shows(page, 'Downloading 42%');
    await page.evaluate('__download.reject()');
    await shows(page, 'Download failed.');

    await press(page, 'Try again: English language pack');
    await h.sw(`globalThis.__local.ready.push('en>zh')`);
    await page.evaluate('__download.resolve()');
    await shows(page, 'English ↔ Simplified Chinese');
    // Ready is what the background says, not what the page believes.
    expect(await page.send('local.packs', { target: 'zh-CN' })).toMatchObject({
      ok: true,
      data: { packs: { en: 'available', ja: 'downloadable' } },
    });
    await page.close();
    h.assertNoErrors();
  });

  it('pauses a page it has no pack for and says which, without starting a download', async () => {
    await mockWorker([]);
    await chooseEngine('chrome-local');
    await h.openPage('e2e-article.html');
    await h.tell('page.toggle');
    const error = await waitFor(async () => (await state()).engineError, {
      message: 'the page to be paused',
    });
    expect(error).toMatchObject({ code: 'provider/local-not-ready', language: 'en' });
    expect(await local('created')).toEqual([]);
    expect(h.google.count).toBe(0);

    // The pack arrives (set up in the settings): trying again translates the page.
    await h.sw(`globalThis.__local.ready.push('en>zh')`);
    await h.tell('page.retryFailed');
    await waitFor(
      () =>
        h.evaluate<boolean>(
          `document.querySelector('#intro et-tr')?.textContent.includes('【LOCAL】') ?? false`,
        ),
      { message: 'the page to be translated after a retry' },
    );
    expect(await local('created')).toEqual(['en>zh']);
    h.assertNoErrors();
  });

  it('translates a page on the device, leaves what it cannot read alone, sends nothing', async () => {
    await mockWorker(['en>zh']);
    await chooseEngine('chrome-local');
    const options = await h.extPage('options.html');
    expect(await options.send('cache.clear')).toMatchObject({ ok: true });
    await options.close();
    await h.openPage('e2e-article.html');
    await h.evaluate(`(() => {
      const p = document.createElement('p');
      p.id = 'japanese';
      p.textContent = '港の朝はとても静かで、漁船は日の出前に出ていきます。';
      document.querySelector('#intro').after(p);
    })()`);
    h.resetLogs();
    await h.tell('page.toggle');
    await waitFor(
      () =>
        h.evaluate<boolean>(`['#title', '#intro', '#linked', '#coded', '#list li', '#quote']
          .flatMap((s) => [...document.querySelectorAll(s)])
          .every((el) => el.querySelector('et-tr')?.textContent.includes('【LOCAL】'))`),
      { message: 'the first screen to be translated on the device' },
    );
    expect(
      await h.evaluate(
        `!!document.querySelector('#linked et-tr a[href="https://example.com/harbour-weather"]')`,
      ),
    ).toBe(true);
    // The Japanese line has no pack: no marker, no error, and the page is not paused for it.
    await waitFor(async () => (await state()).phase === 'done', { message: 'the page to be done' });
    expect(await state()).not.toHaveProperty('engineError');
    expect(await h.evaluate(`document.querySelector('#japanese et-tr')`)).toBeNull();
    expect((await local<string[]>('texts')).length).toBeGreaterThan(0);
    expect(h.google.count).toBe(0);
    h.assertNoErrors();
  });
});
