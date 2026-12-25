import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, mockTranslate, trackTests, waitFor } from './harness';
import { prepare } from './support';

// M4-E1: text box translation. A real `chrome.commands` key or menu click cannot be made
// through CDP, so `input.translate` is sent the way the background sends it for both. Typing,
// keys and clicks are real CDP input; the bubble lives in a closed shadow root (h.shadow).
// Chinese UI: the bubble is matched by its zh_CN words. Default text box target: English.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'zh_CN' });
});

beforeEach(() => prepare(h, { clearCache: true }));

afterAll(() => h?.close());

const HOST = 'div[data-et]';
const MAC = process.platform === 'darwin';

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

const focus = (selector: string) =>
  h.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);

const fieldValue = (selector: string) =>
  h.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).value`);

const textOf = (selector: string) =>
  h.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).innerText`);

async function translate(selector: string) {
  await focus(selector);
  await h.tell('input.translate', {});
}

describe('text box translation', () => {
  it('translates a textarea in place, and the undo key brings the original back', async () => {
    await h.openPage('e2e-input.html');
    const source = '这周五之前可以把报告发我吗';
    await translate('#message');
    await waitFor(async () => (await fieldValue('#message')) === mockTranslate(source), {
      message: 'the translation to be written',
    });
    await waitBubble('已翻译');
    expect(h.google.targets).toEqual(['en']);
    expect(await h.evaluate('document.querySelector("#message").hasAttribute("aria-busy")')).toBe(
      false,
    );
    const key = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: MAC ? 4 : 2 };
    // macOS maps the key to the edit command itself, which CDP input does not do: send it along.
    await h.input('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...key,
      ...(MAC ? { commands: ['undo'] } : {}),
    });
    await h.input('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await waitFor(async () => (await fieldValue('#message')) === source, {
      message: 'the undo to restore the original',
    });
    h.assertNoErrors();
  });

  it('a controlled input (React-like) takes the translation into its state', async () => {
    await h.openPage('e2e-input.html');
    const source = '今晚一起吃饭吗';
    await translate('#controlled');
    await waitFor(async () => (await fieldValue('#controlled')) === mockTranslate(source), {
      message: 'the translation to be written',
    });
    expect(await h.evaluate<string>('window.__state')).toBe(mockTranslate(source));
    h.assertNoErrors();
  });

  it('a page that undoes browser edits: the setter writes it, the state follows, no ⌘Z hint', async () => {
    await h.openPage('e2e-input.html');
    const source = '明天见';
    await translate('#guarded');
    await waitFor(async () => (await fieldValue('#guarded')) === mockTranslate(source), {
      message: 'the translation to be written',
    });
    await waitBubble('已翻译');
    expect(await h.evaluate<string>('window.__guardedState')).toBe(mockTranslate(source));
    expect(await h.shadow<string>(HOST, `(root) => root.querySelector('.h').textContent`)).toBe('');
    // Chrome sends no beforeinput for execCommand: the page could only undo the edit afterwards.
    expect(await h.evaluate<number>('window.__guardedBeforeinput')).toBe(0);
    h.assertNoErrors();
  });

  it('a maxlength cut: no second way, the original is put back, and it says so', async () => {
    await h.openPage('e2e-input.html');
    const source = '今晚见';
    expect(mockTranslate(source).length).toBeGreaterThan(8);
    await translate('#short');
    await waitBubble('这个输入框不接受写入');
    expect(await fieldValue('#short')).toBe(source);
    // The setter (the second way) would have written the whole translation.
    const seen = await h.evaluate<string[]>('window.__shortValues');
    expect(seen).not.toContain(mockTranslate(source));
    expect(seen.length).toBeGreaterThan(0);
    h.assertNoErrors();
  });

  it('writes a contenteditable, and a real click on Restore brings it back, focus kept', async () => {
    await h.openPage('e2e-input.html');
    const source = '明天上午十点开会，请准时参加';
    await translate('#rich');
    await waitFor(async () => (await textOf('#rich')).trim() === mockTranslate(source), {
      message: 'the translation to be written',
    });
    await waitBubble('已翻译');
    await h.trustedClick(await buttonCentre());
    await waitFor(async () => (await textOf('#rich')).trim() === source, {
      message: 'Restore to bring the original back',
    });
    await waitBubble('');
    expect(await h.evaluate<string>('document.activeElement.id')).toBe('rich');
    h.assertNoErrors();
  });

  it('typing before the result: nothing is written', async () => {
    await h.openPage('e2e-input.html');
    let answer: () => void = () => {};
    h.mockGoogle(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(undefined);
        }),
    );
    const source = '这周五之前可以把报告发我吗';
    await translate('#message');
    await waitBubble('正在翻译…');
    await h.evaluate(
      `(() => { const el = document.querySelector('#message'); el.setSelectionRange(99, 99); })()`,
    );
    await h.input('Input.insertText', { text: '？' });
    await waitBubble('');
    answer();
    await new Promise((done) => setTimeout(done, 500));
    expect(await fieldValue('#message')).toBe(`${source}？`);
    expect(await h.evaluate('document.querySelector("#message").hasAttribute("aria-busy")')).toBe(
      false,
    );
    h.assertNoErrors();
  });

  it('a box that turns read-only before the result: nothing is written (G3)', async () => {
    await h.openPage('e2e-input.html');
    let answer: () => void = () => {};
    h.mockGoogle(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(undefined);
        }),
    );
    const source = '这周五之前可以把报告发我吗';
    await translate('#message');
    await waitBubble('正在翻译…');
    await h.evaluate('void (document.querySelector("#message").readOnly = true)');
    answer();
    await waitBubble('这个输入框不接受写入');
    expect(await fieldValue('#message')).toBe(source);
    h.assertNoErrors();
  });

  it('refuses a password box, an empty box and the page itself with a notice', async () => {
    await h.openPage('e2e-input.html');
    await translate('#password');
    await waitBubble('不处理密码、验证码等输入框');
    await translate('#empty');
    await waitBubble('输入框是空的');
    await h.evaluate('document.activeElement.blur()');
    await h.tell('input.translate', {});
    await waitBubble('请先点进一个输入框');
    expect(h.google.count).toBe(0);
    h.assertNoErrors();
  });

  it('text already in English is left alone', async () => {
    await h.openPage('e2e-input.html');
    const source = 'Could you send me the weekly report before Friday?';
    await translate('#english');
    await waitBubble('已经是 English，不用翻译');
    expect(await fieldValue('#english')).toBe(source);
    expect(h.google.count).toBe(0);
    h.assertNoErrors();
  });

  it('never stores the draft in the translation cache', async () => {
    await h.openPage('e2e-input.html');
    await translate('#message');
    await waitBubble('已翻译');
    // Only now: opening the settings page takes the focus from the test page.
    const options = await h.extPage('options.html');
    const stats = await options.send<{ ok: true; data: { count: number } }>('cache.stats');
    await options.close();
    expect(stats.data.count).toBe(0);
    h.assertNoErrors();
  });

  it('a box that takes nothing: says so, and Copy puts the translation on the clipboard', async () => {
    await h.openPage('e2e-input.html');
    await h.grantClipboard();
    const source = '这个编辑器不接受任何写入';
    await translate('#deaf');
    await waitBubble('这个输入框不接受写入');
    expect((await textOf('#deaf')).trim()).toBe(source);
    await h.trustedClick(await buttonCentre());
    await waitFor(
      async () =>
        (await h.shadow<string>(HOST, `(root) => root.querySelector('.k').textContent`)) ===
        '已复制',
      { message: 'the button to say it copied' },
    );
    expect(await h.evaluate<string>('navigator.clipboard.readText()')).toBe(mockTranslate(source));
    h.assertNoErrors();
  });
});
