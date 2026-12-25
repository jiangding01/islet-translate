import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { prepare } from './support';

// One paragraph translated again (docs/plans/paragraph-retranslate.md): what only a real browser
// tells, a pointer resting on real lines, presses in the top layer, two engines behind one page.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
  // A fake key: requests to the mocked endpoint need one, and nothing leaves the browser.
  const options = await h.extPage('options.html');
  expect(
    await options.send('secrets.set', { provider: 'openai', key: 'sk-e2e-test' }),
  ).toMatchObject({ ok: true });
  await options.close();
});

beforeEach(async () => {
  await prepare(h, { clearCache: true });
  h.mockGoogle();
  h.mockLlm();
  h.resetLogs();
});

afterAll(() => h?.close());

const HOST = 'et-redo';
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const move = ({ x, y }: { x: number; y: number }) =>
  h.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
const present = () => h.evaluate<boolean>(`!!document.querySelector('${HOST}')`);
const open = () => h.evaluate<boolean>(`!!document.querySelector('${HOST}[data-open]')`);
/** What a paragraph shows of ours. */
const shown = (selector: string) =>
  h.evaluate<string | undefined>(`document.querySelector('${selector} et-tr')?.textContent`);
/** Every translation in the page but the one in `selector`. */
const others = (selector: string) =>
  h.evaluate<string[]>(
    `[...document.querySelectorAll('et-tr')]
      .filter((tr) => !tr.closest('${selector}'))
      .map((tr) => tr.textContent)`,
  );

/** The centre of an element in our host. */
const centreOf = (part: string) =>
  h.shadow<{ x: number; y: number }>(
    HOST,
    `(root) => {
      const r = root.querySelector(${JSON.stringify(part)}).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }`,
  );
/** The words of the panel's last line. */
const foot = () => h.shadow<string>(HOST, `(root) => root.querySelector('.lf .tx').textContent`);
/** The row marked as the paragraph's engine. */
const current = () =>
  h.shadow<string | undefined>(
    HOST,
    `(root) => root.querySelector('.o[aria-current="true"]')?.dataset.id`,
  );

/** Moves onto the first line of the translation in `selector` and rests there. */
async function rest(selector: string) {
  const at = await h.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector('${selector} et-tr').getClientRects()[0];
    return { x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2) };
  })()`);
  await move({ x: at.x - 6, y: at.y });
  await move(at);
}

async function openPanel(selector: string) {
  await rest(selector);
  await waitFor(present, { message: 'the button' });
  await h.trustedClick(await centreOf('.ag'));
  await waitFor(open, { message: 'the panel' });
}

/** Presses a row, past the time in which it would count as a double click's second press. */
async function pick(engine: string) {
  await sleep(550);
  await h.trustedClick(await centreOf(`.o[data-id="${engine}"]`));
}

async function translate(fixture = 'e2e-article.html') {
  await h.openPage(fixture);
  await h.tell('page.toggle');
  await waitFor(async () => (await shown('#intro'))?.startsWith('【MOCK】'), {
    message: 'the page translation',
  });
  // Written, faded in, and the isle at rest.
  await sleep(500);
}

/** Every answer is another one. */
function countingLlm() {
  let times = 0;
  h.mockLlm(({ texts }) => {
    times += 1;
    return JSON.stringify(texts.map((_, i) => ({ i, t: `第${times}次的译文` })));
  });
}

describe('one paragraph again', () => {
  it.each(['bilingual', 'translation'] as const)(
    'takes another engine, then the same one again, and leaves the rest alone (%s)',
    async (mode) => {
      countingLlm();
      await translate();
      await h.tell('page.setMode', mode);
      await sleep(400);
      const rest = await others('#intro');
      await openPanel('#intro');
      expect(await current()).toBe('google');
      await pick('openai');
      await waitFor(async () => (await shown('#intro')) === '第1次的译文', {
        message: 'the other engine’s translation',
      });
      await waitFor(async () => (await current()) === 'openai', { message: 'its mark' });
      // Never from the cache, though it holds the first one now.
      await pick('openai');
      await waitFor(async () => (await shown('#intro')) === '第2次的译文', {
        message: 'a fresh translation',
      });
      // Google again: its first translation, from the cache.
      const asked = h.google.count;
      await pick('google');
      await waitFor(async () => (await shown('#intro'))?.startsWith('【MOCK】'), {
        message: 'the first translation',
      });
      expect(h.google.count).toBe(asked);
      expect(await others('#intro')).toEqual(rest);
      expect(await open()).toBe(true);
      expect(await h.tell('page.getState')).toMatchObject({
        data: { phase: 'done', engine: 'google', failed: 0, mode },
      });
      h.assertNoErrors();
    },
  );

  it('asks once for a double click, though the first answer is there at once', async () => {
    countingLlm();
    await translate();
    await openPanel('#intro');
    await pick('openai');
    await h.trustedClick(await centreOf('.o[data-id="openai"]'));
    await waitFor(async () => (await shown('#intro')) === '第1次的译文', { message: 'it' });
    await sleep(600);
    expect(h.llm.count).toBe(1);
    expect(await shown('#intro')).toBe('第1次的译文');
    h.assertNoErrors();
  });

  it('says so when the same words come back, and when the engine fails', async () => {
    h.mockLlm(() => 401);
    await translate();
    const before = await shown('#intro');
    await openPanel('#intro');
    await pick('google');
    await waitFor(async () => (await foot()) === 'Same translation as before', {
      message: 'the note that nothing changed',
    });
    await pick('openai');
    await waitFor(async () => /key/i.test(await foot()), { message: 'the reason' });
    expect(await shown('#intro')).toBe(before);
    expect(await h.tell('page.getState')).toMatchObject({ data: { phase: 'done', failed: 0 } });
    h.resetLogs();
  });

  it('keeps the new translation over a reload of the page after “again”', async () => {
    await translate();
    h.mockGoogle(() => '全新的译文');
    await openPanel('#intro');
    await pick('google');
    await waitFor(async () => (await shown('#intro')) === '全新的译文', { message: 'it' });
    h.mockGoogle();
    await h.openPage('e2e-article.html');
    await h.tell('page.toggle');
    await waitFor(async () => (await shown('#intro')) === '全新的译文', {
      message: 'it, from the cache',
    });
    h.assertNoErrors();
  });

  it('comes in while the page’s own requests are still out', async () => {
    countingLlm();
    await translate();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.mockGoogle(async (text) => {
      await held;
      return `晚到：${text}`;
    });
    await h.evaluate(`document.querySelector('#article').insertAdjacentHTML('afterbegin',
      '<p id="late">A late paragraph about the tide tables.</p>')`);
    await waitFor(() => h.evaluate(`!!document.querySelector('#late et-tr')`), {
      message: 'the loading dot of the late paragraph',
    });
    await openPanel('#intro');
    await pick('openai');
    await waitFor(async () => (await shown('#intro')) === '第1次的译文', { message: 'it' });
    expect(await shown('#late')).toBe('');
    release();
    await waitFor(async () => (await shown('#late'))?.startsWith('晚到'), {
      message: 'the late paragraph',
    });
    expect(await shown('#intro')).toBe('第1次的译文');
    h.assertNoErrors();
  });

  it('does not follow the link the translation is in', async () => {
    await h.openPage('e2e-article.html');
    await h.evaluate(`document.querySelector('#article').insertAdjacentHTML('afterbegin',
      '<a href="#gone" style="display:block"><p id="card">A whole card that is one link.</p></a>')`);
    await h.tell('page.toggle');
    await waitFor(async () => (await shown('#card'))?.startsWith('【MOCK】'), {
      message: 'the card’s translation',
    });
    await sleep(500);
    await openPanel('#card');
    await pick('google');
    await waitFor(async () => (await foot()) === 'Same translation as before', {
      message: 'the answer',
    });
    expect(await h.evaluate('location.hash')).toBe('');
    h.assertNoErrors();
  });

  it('works in a modal dialog, and Escape closes one layer at a time', async () => {
    countingLlm();
    await translate();
    await h.evaluate(`(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'd';
      dialog.style.cssText = 'width:700px;height:420px';
      dialog.innerHTML = '<p id="dp">Words of a dialog about the ferry.</p>';
      document.body.append(dialog);
      dialog.showModal();
    })()`);
    await waitFor(async () => (await shown('#dp'))?.startsWith('【MOCK】'), {
      message: 'the dialog’s translation',
    });
    await sleep(400);
    await openPanel('#dp');
    await pick('openai');
    await waitFor(async () => (await shown('#dp')) === '第1次的译文', { message: 'it' });
    const pressEscape = async () => {
      const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
      await h.input('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
      await h.input('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    };
    const dialogOpen = () => h.evaluate<boolean>(`document.querySelector('#d').open`);
    await pressEscape();
    await waitFor(async () => !(await open()), { message: 'the panel to close' });
    expect(await dialogOpen()).toBe(true);
    await pressEscape();
    await waitFor(async () => !(await dialogOpen()), { message: 'the dialog to close' });
    h.assertNoErrors();
  });

  it('goes with a scroll, a press elsewhere, and the end of the translation', async () => {
    await translate();
    await rest('#intro');
    await waitFor(present, { message: 'the button' });
    await h.evaluate('window.scrollBy(0, 40)');
    await waitFor(async () => !(await present()), { message: 'the button to go' });
    // Chrome repeats the last move after a scroll: not a pointer coming to rest.
    await sleep(700);
    expect(await present()).toBe(false);
    await h.evaluate('window.scrollTo(0, 0)');
    await openPanel('#intro');
    await h.trustedClick({ x: 700, y: 780 });
    await waitFor(async () => !(await present()), { message: 'the panel to go' });
    await openPanel('#intro');
    await h.tell('page.toggle');
    await waitFor(async () => !(await present()), { message: 'the panel to go with the page' });
    h.assertNoErrors();
  });

  it('never shows for a pointer on the source text', async () => {
    await translate();
    const at = await h.evaluate<{ x: number; y: number }>(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('#intro').firstChild);
      const r = range.getClientRects()[0];
      return { x: r.x + 60, y: r.y + r.height / 2 };
    })()`);
    await move({ x: at.x - 8, y: at.y });
    await move(at);
    await sleep(900);
    expect(await present()).toBe(false);
  });
});
