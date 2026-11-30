import { describe, expect, it } from 'vitest';
import { WELCOME_SAMPLES, welcomeSample } from '../../src/entrypoints/options/welcome-sample';
import { type ExtPage, type Harness, launch, mockSample, trackTests, waitFor } from './harness';

// M4-F (docs/plans/m4f-onboarding.md section 4): the welcome page a first install opens. Each
// case starts its own browser, keeping the welcome page (`keepWelcome`: reloaded once every
// request is intercepted). Google is mocked; the sample goes to `google.samples`, answered by
// mockSample, and never to `google.count`. English UI: buttons are found by their en copy.

let h: Harness | undefined;
trackTests(() => h, { closeAfterEach: true });

const WELCOME = 'options.html?welcome';

async function start(): Promise<{ harness: Harness; page: ExtPage }> {
  h = undefined;
  const harness = await launch({ ui: 'en', keepWelcome: true });
  h = harness;
  return { harness, page: await harness.waitForExtPage(WELCOME) };
}

type Shown = { text: string; lang: string };

/** The sample card's translation: the element with the target's `lang` in the live region. */
const shown = (page: ExtPage) =>
  page.evaluate<Shown | null>(`(() => {
    const el = document.querySelector('[aria-live="polite"] [lang]');
    return el ? { text: el.textContent, lang: el.getAttribute('lang') } : null;
  })()`);

/** Waits until the card shows a mock sample translation (and `test` holds for it). */
const translated = (page: ExtPage, test: (value: Shown) => boolean = () => true) =>
  waitFor(
    async () => {
      const value = await shown(page);
      return value?.text.startsWith('[') && test(value) ? value : null;
    },
    { message: 'the sample translation' },
  );

const clickButton = (page: ExtPage, text: string) =>
  page.evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(text)}).click()`,
  );

const tabCount = (harness: Harness) =>
  harness.sw<number>('chrome.tabs.query({}).then((tabs) => tabs.length)');

describe('welcome page', () => {
  it('opens on a first install and shows the sample translated, apart from the counters', async () => {
    const { harness, page } = await start();
    const value = await translated(page);
    const last = harness.google.samples.at(-1);
    if (!last) throw new Error('no sample request');
    // The sample fits its target (Chinese only when English is the target).
    expect(last.text).toBe(welcomeSample(last.target).text);
    expect(value).toEqual({ text: mockSample(last.text, last.target), lang: last.target });
    // Never counted as a translation request.
    expect(harness.google.count).toBe(0);
    expect(harness.google.texts).toEqual([]);
    expect(harness.google.targets).toEqual([]);
    harness.assertNoErrors();
  });

  it('saves a new target and translates the sample into it', async () => {
    const { harness, page } = await start();
    const before = await translated(page);
    expect(before.lang).not.toBe('ja');
    await page.evaluate(
      `[...document.querySelectorAll('[role="option"]')].find((o) => o.querySelector('[lang="ja"]')).click()`,
    );
    await waitFor(
      () =>
        harness.sw<boolean>(
          `chrome.storage.local.get('config').then((r) => r.config?.data?.language?.target === 'ja')`,
        ),
      { message: 'the target to be saved' },
    );
    const after = await translated(page, (value) => value.lang === 'ja');
    expect(after.text).toBe(mockSample(WELCOME_SAMPLES.en, 'ja'));
    // Not necessarily the last one: a late retry of a request from before the reload may follow.
    expect(harness.google.samples).toContainEqual({ text: WELCOME_SAMPLES.en, target: 'ja' });
    expect(harness.google.count).toBe(0);
    harness.assertNoErrors();
  });

  it('shows the key Chrome assigned to translate-page', async () => {
    const { harness, page } = await start();
    const assigned = await harness.sw<string>(
      `chrome.commands.getAll().then((all) => all.find((c) => c.name === 'translate-page')?.shortcut ?? '')`,
    );
    const row = await waitFor(
      () =>
        page.evaluate<{ key: string | null; text: string } | null>(`(() => {
          const name = [...document.querySelectorAll('span')]
            .find((s) => s.textContent === 'Translate the page');
          const row = name?.parentElement;
          const button = row?.querySelector('button');
          if (!row || (!row.querySelector('kbd') && !button)) return null;
          return { key: row.querySelector('kbd')?.textContent ?? null, text: row.textContent };
        })()`),
      { message: 'the shortcut rows' },
    );
    if (assigned) expect(row.key).toBe(assigned);
    else expect(row).toMatchObject({ key: null, text: expect.stringContaining('Not set') });
    harness.assertNoErrors();
  });

  it('"Get started" closes its tab through the tabs API', async () => {
    const { harness, page } = await start();
    expect(await tabCount(harness)).toBe(2);
    // The fallback does nothing here: the tab must go through tabs.getCurrent + tabs.remove.
    await page.evaluate('window.close = () => {}');
    await clickButton(page, 'Get started');
    await waitFor(async () => (await tabCount(harness)) === 1, {
      message: 'the welcome page to close',
    });
    harness.assertNoErrors();
  });

  it('"More settings" leaves for the general page without a history entry', async () => {
    const { harness, page } = await start();
    const length = await page.evaluate<number>('history.length');
    await clickButton(page, 'More settings');
    await waitFor(
      () =>
        page.evaluate<boolean>(
          `location.search === '' && location.hash === '#general' && !!document.querySelector('nav') && document.title === 'Islet Translate · Settings'`,
        ),
      { message: 'the general page' },
    );
    expect(await page.evaluate<number>('history.length')).toBe(length);
    harness.assertNoErrors();
  });

  it('"Open settings" while it is open opens the settings page beside it', async () => {
    const { harness } = await start();
    const settings = `chrome-extension://${harness.extensionId}/options.html`;
    const welcome = `${settings}?welcome`;
    await harness.sw('chrome.runtime.openOptionsPage().then(() => true)');
    const urls = await waitFor(
      async () => {
        const all = await harness.pageUrls();
        return all.includes(settings) ? all : null;
      },
      { message: 'a settings page of its own' },
    );
    expect(urls).toContain(welcome);
    harness.assertNoErrors();
  });

  it('does not open again when the extension is reloaded (an update)', async () => {
    h = undefined;
    const harness = await launch({ ui: 'en' });
    h = harness;
    expect(await tabCount(harness)).toBe(1);
    await harness.reloadExtension();
    // A negative check needs a window: onInstalled runs as the new worker starts, and a tab
    // it opened would appear within moments. 1.5 s of polling fails as soon as one shows up,
    // and a later one would be missed (an accepted trade-off: there is no event to wait for).
    const end = Date.now() + 1500;
    while (Date.now() < end) {
      const urls = await harness.pageUrls();
      expect(urls.filter((url) => url.endsWith('options.html?welcome'))).toEqual([]);
      await new Promise((done) => setTimeout(done, 100));
    }
    expect(await tabCount(harness)).toBe(1);
    harness.assertNoErrors();
  });
});
