import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { prepare } from './support';

// M4-E2: text box polishing. The menu click cannot be made through CDP, so `input.polish` is
// sent the way the background sends it. OpenAI is the default engine, its chat endpoint
// mocked (h.mockLlm); the last test switches to Google. Chinese UI: the bubble is matched by
// its zh_CN words (tests/fixtures/e2e-input.html, shared with the translation tests).

const KEY = 'sk-e2e-test';
const HOST = 'div[data-et]';
const MAC = process.platform === 'darwin';
const SOURCE = '这周五之前可以把报告发我吗';
const POLISHED = '这周五之前，可以把报告发给我吗？';

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'zh_CN' });
  // A fake key: requests to the mocked endpoint need one, and nothing leaves the browser.
  const options = await h.extPage('options.html');
  expect(await options.send('secrets.set', { provider: 'openai', key: KEY })).toMatchObject({
    ok: true,
  });
  await options.close();
});

beforeEach(async () => {
  await prepare(h, { clearCache: true });
  await useEngine('openai');
});

afterAll(() => h?.close());

async function useEngine(engine: string) {
  const options = await h.extPage('options.html');
  try {
    expect(
      await options.send('config.patch', [{ path: 'translation.engine', value: engine }]),
    ).toMatchObject({ ok: true });
  } finally {
    await options.close();
  }
}

/** What the bubble says; '' while it is hidden or not there yet. */
async function bubble(): Promise<string> {
  const present = await h.evaluate<boolean>(`!!document.querySelector('${HOST}')`);
  if (!present) return '';
  return h.shadow<string>(
    HOST,
    `(root) => {
      const capsule = root.querySelector('.b');
      return capsule && !capsule.hidden ? capsule.querySelector('.t').textContent : '';
    }`,
  );
}

const waitBubble = (text: string) =>
  waitFor(async () => (await bubble()) === text, { message: `the bubble to say ${text}` });

/** The centre of the bubble's button, for a real click. */
const buttonCentre = () =>
  h.shadow<{ x: number; y: number }>(
    HOST,
    `(root) => {
      const r = root.querySelector('.k').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }`,
  );

const fieldValue = (selector: string) =>
  h.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).value`);

async function polish(selector: string) {
  await h.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await h.tell('input.polish', {});
}

describe('text box polishing', () => {
  it('polishes a textarea in place with the polish prompt, and the undo key brings it back', async () => {
    h.mockLlm(() => POLISHED);
    await h.openPage('e2e-input.html');
    await polish('#message');
    await waitFor(async () => (await fieldValue('#message')) === POLISHED, {
      message: 'the polished text to be written',
    });
    await waitBubble('已润色');
    expect(h.llm.requests).toHaveLength(1);
    const [request] = h.llm.requests;
    expect(request?.format).toBe('text');
    expect(request?.texts).toEqual([SOURCE]);
    expect(request?.system).toMatch(/^You are a careful editor\. Polish the user's text/);
    expect(request?.system).toContain('never translate it');
    expect(h.google.count).toBe(0);
    const key = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: MAC ? 4 : 2 };
    // macOS maps the key to the edit command itself, which CDP input does not do: send it along.
    await h.input('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...key,
      ...(MAC ? { commands: ['undo'] } : {}),
    });
    await h.input('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await waitFor(async () => (await fieldValue('#message')) === SOURCE, {
      message: 'the undo to restore the draft',
    });
    h.assertNoErrors();
  });

  it('a result in another language is not written', async () => {
    h.mockLlm(() => 'Could you send me the report before Friday?');
    await h.openPage('e2e-input.html');
    await polish('#message');
    await waitBubble('润色结果换了语言，没有写入');
    expect(await fieldValue('#message')).toBe(SOURCE);
    expect(h.llm.count).toBe(1);
    h.assertNoErrors();
  });

  it('never stores the draft in the translation cache', async () => {
    h.mockLlm(() => POLISHED);
    await h.openPage('e2e-input.html');
    await polish('#message');
    await waitBubble('已润色');
    // Only now: opening the settings page takes the focus from the test page.
    const options = await h.extPage('options.html');
    const stats = await options.send<{ ok: true; data: { count: number } }>('cache.stats');
    await options.close();
    expect(stats.data.count).toBe(0);
    h.assertNoErrors();
  });

  // Last: the click opens a settings tab in front of the test page.
  it('with Google, sends nothing, and a real click on Settings opens the services page', async () => {
    await useEngine('google');
    await h.openPage('e2e-input.html');
    await polish('#message');
    await waitBubble('润色需要 AI 服务');
    expect(h.llm.count).toBe(0);
    expect(h.google.count).toBe(0);
    expect(await fieldValue('#message')).toBe(SOURCE);
    await h.trustedClick(await buttonCentre());
    const services = await h.waitForExtPage('options.html#services');
    await services.close();
    await waitFor(async () => (await bubble()) === '', { message: 'the bubble to close' });
    h.assertNoErrors();
  });
});
