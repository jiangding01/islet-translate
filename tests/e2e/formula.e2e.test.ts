import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// Charts and formulas (docs/plans/batch-a-fixes.md, A1), in a real browser on purpose: happy-dom
// gives `<math>` an HTML tag name, and has neither a layout nor a computed `display: math`.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
});

beforeEach(async () => {
  await prepare(h, { clearCache: true });
  // The engine loses the tag of one sentence, whichever way it is asked.
  h.mockGoogle((text) => (text.startsWith('Keep in mind') ? '记住这句话里的公式。' : undefined));
  await h.openPage('formulas.html');
});

afterAll(() => h?.close());

const state = async () => (await h.tell<Ok<PageState>>('page.getState')).data;
const count = (selector: string) =>
  h.evaluate<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
/** Widths of the matching elements, as laid out. */
const widths = (selector: string) =>
  h.evaluate<number[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => Math.round(el.getBoundingClientRect().width))`,
  );

const SENT = [
  'A short lesson',
  'Sales by region',
  'Source: company report',
  'Read the <t0>full guide<t1/></t0> before you start.',
  'The area is <t0/> for every radius.',
  'Consider the value <t0/> when it is positive.',
  'Let us take <t0/> as the first number.',
  'Consider the number <t0/> when it is even.',
  'Suppose that <t0/> is a natural number.',
  'We then have proven',
  'which completes the proof.',
  'Keep in mind the formula <t0/> in this sentence.',
  'Find a match near you.',
];

async function translate() {
  await h.tell('page.toggle');
  await waitFor(async () => (await state()).translated === SENT.length, {
    message: 'every sentence to be translated',
  });
}

describe('charts and formulas', () => {
  it('sends whole sentences, and none of the text drawn in a chart or a formula', async () => {
    await translate();
    // The lost one is asked again in HTML mode.
    expect(h.google.texts.filter((text) => !text.includes('<code id=')).sort()).toEqual(
      [...SENT].sort(),
    );
    expect(await count('svg et-tr, math et-tr, .katex et-tr, mjx-container et-tr')).toBe(0);
    h.assertNoErrors();
  });

  it('shows the formula inside the translation', async () => {
    await translate();
    const shown = await widths(
      '#mathml > et-tr math, #katex > et-tr .katex, #mathjax3 > et-tr mjx-container, #mathjax2 > et-tr .MathJax_CHTML, #wikipedia > et-tr img',
    );
    expect(shown).toHaveLength(5);
    for (const width of shown) expect(width).toBeGreaterThan(4);
  });

  it('follows a formula the page redraws, without asking again', async () => {
    await translate();
    const asked = h.google.texts.length;
    await h.evaluate(
      `document.querySelector('#katex > .katex .katex-html > span').textContent = 'new'`,
    );
    await waitFor(
      () =>
        h.evaluate<boolean>(
          `document.querySelector('#katex > et-tr .katex-html')?.textContent === 'new'`,
        ),
      { message: 'the translation to show the new formula' },
    );
    expect(h.google.texts).toHaveLength(asked);
  });

  it('keeps charts, and a sentence whose formula got lost, in view in translation only', async () => {
    await translate();
    await h.tell('page.setMode', 'translation');
    await waitFor(async () => (await count('#katex[data-et-only]')) === 1, {
      message: 'translation only',
    });
    expect(await count('#lost[data-et-only]')).toBe(0);
    const [formula, chart] = await widths('#lost > .katex, #chart > svg');
    expect([formula, chart].every((width) => (width ?? 0) > 4)).toBe(true);
  });

  it.each(['#katex .katex', '#mathjax3 mjx-container', '#mathml math', '#icon svg'])(
    'holding Ctrl over a formula translates its sentence: %s',
    async (selector) => {
      const point = await h.evaluate<{ x: number; y: number }>(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      await h.input('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'none' });
      const key = { key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17 };
      await h.input('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, modifiers: 2 });
      try {
        await waitFor(
          async () =>
            (await count(`p:has(${selector.split(' ')[1]}) > et-tr:not([data-et-state])`)) === 1,
          { timeout: 4000, message: 'the held sentence to be translated' },
        );
      } finally {
        await h.input('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      }
    },
  );
});
