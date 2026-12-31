import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// docs/plans/out-of-flow-text.md: hidden links and badges that take no room in the page must
// not take any once translated, nor be covered by their translation. Needs real layout.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
});

beforeEach(async () => {
  await prepare(h, { clearCache: true });
  h.mockGoogle();
});

afterAll(() => h?.close());

const state = async () => (await h.tell<Ok<PageState>>('page.getState')).data;

const translated = (count: number) =>
  waitFor(async () => (await state()).translated === count, {
    message: `${count} units to be translated`,
  });

async function show(css: string, markup: string) {
  await h.openPage('e2e-article.html');
  await h.evaluate(
    `document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(
      `<style>body{margin:0;padding:0;max-width:none;font:16px/24px sans-serif}${css}</style>`,
    )}); document.body.innerHTML = ${JSON.stringify(markup)}; 1`,
  );
}

const rect = (selector: string) =>
  h.evaluate<{ left: number; right: number; top: number; bottom: number; width: number }>(
    `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`,
  );

describe('a skip link at the top of the page', () => {
  const PAGE =
    '<a class="skip" href="#main">Skip to content</a><main id="main"><p>Main text here.</p></main>';
  const CLIPPED =
    '.skip{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(1px,1px,1px,1px);white-space:nowrap}';
  const ABOVE = '.skip{position:absolute;top:-40px;left:0;padding:8px}';

  it.each([
    ['clipped', CLIPPED],
    ['above the page', ABOVE],
  ])('%s: moves nothing, adds no link, leaves nothing behind', async (_name, css) => {
    await show(css, PAGE);
    const links = () => h.evaluate<number>(`document.querySelectorAll('a').length`);
    const before = await h.evaluate<string>('document.body.innerHTML');
    const top = (await rect('main')).top;
    const { bottom } = await rect('.skip');
    await h.tell('page.toggle');
    await translated(2);
    expect((await rect('main')).top).toBe(top);
    expect((await rect('.skip')).bottom).toBe(bottom);
    expect(await links()).toBe(1);
    for (const mode of ['translation', 'bilingual']) {
      await h.tell('page.setMode', mode);
      await waitFor(async () => (await state()).mode === mode, { message: mode });
      expect((await rect('main')).top).toBe(top);
    }
    await h.tell('page.toggle');
    await waitFor(async () => (await state()).phase === 'idle', { message: 'the original' });
    expect(await h.evaluate('document.body.innerHTML')).toBe(before);
    h.assertNoErrors();
  });

  it.each(['bilingual', 'translation'])('can be read once focused (%s)', async (mode) => {
    // Bootstrap's and Tailwind's: in the corner it is out of the observer's sight until focused.
    await show(
      `.skip:not(:focus){position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
       .skip:focus{position:absolute}`,
      PAGE,
    );
    await h.tell('page.toggle');
    await translated(1);
    await h.tell('page.setMode', mode);
    await h.evaluate(`document.querySelector('.skip').focus(); 1`);
    await translated(2);
    const link = await rect('.skip');
    const text = await rect('.skip et-tr');
    expect(text.width).toBeGreaterThan(1);
    expect(link.width).toBeGreaterThan(text.width);
    await h.tell('page.setMode', 'bilingual');
  });
});

describe('a badge in the corner of a card', () => {
  it('is not covered by its translation', async () => {
    await show(
      '.card{position:relative;width:360px;padding:40px 16px}.badge{position:absolute;top:8px;right:8px}',
      '<div class="card"><span class="badge">Limited offer</span><p>Our shoes are light.</p></div>',
    );
    await h.tell('page.toggle');
    await translated(2);
    const source = await h.evaluate<{ right: number; top: number }>(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('.badge').firstChild);
      return range.getBoundingClientRect().toJSON();
    })()`);
    const text = await rect('et-tr');
    expect(text.top).toBe(source.top);
    expect(text.left).toBeGreaterThanOrEqual(source.right);
    expect(await h.evaluate(`document.querySelectorAll('.badge').length`)).toBe(1);
  });
});

describe('a number whose unit is only for screen readers', () => {
  // As on claude.dev: "min" is drawn by CSS, "minutes" is hidden.
  it('stays as it is, without a second number', async () => {
    await show(
      `.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
       .unit::before{content:"min"}`,
      `<p>Main text here.</p>
       <div id="time">38&nbsp;<span class="unit" aria-hidden="true"></span><span class="sr">minutes</span></div>`,
    );
    const height = (await rect('#time')).bottom - (await rect('#time')).top;
    const before = await h.evaluate<string>('document.body.innerHTML');
    await h.tell('page.toggle');
    await translated(2);
    for (const mode of ['bilingual', 'translation']) {
      await h.tell('page.setMode', mode);
      await waitFor(async () => (await state()).mode === mode, { message: mode });
      const time = await rect('#time');
      expect(time.bottom - time.top).toBe(height);
      expect((await rect('.unit')).width).toBeGreaterThan(0);
      // The only translation is with the hidden word.
      expect(
        await h.evaluate(
          `[...document.querySelectorAll('#time et-tr')].map((tr) => tr.parentElement.className)`,
        ),
      ).toEqual(['sr']);
    }
    await h.tell('page.setMode', 'bilingual');
    await h.tell('page.toggle');
    await waitFor(async () => (await state()).phase === 'idle', { message: 'the original' });
    expect(await h.evaluate('document.body.innerHTML')).toBe(before);
    h.assertNoErrors();
  });
});

describe('a hidden tooltip near the edge', () => {
  it('does not make the page scroll sideways', async () => {
    await show(
      '.box{position:absolute;top:100px;right:165px}.tip{position:absolute;left:0;white-space:nowrap;visibility:hidden}',
      '<p>Main text here.</p><div class="box"><span class="tip">Copy link address</span></div>',
    );
    h.mockGoogle(() => '复制这个链接的完整地址到剪贴板');
    const overflow = () =>
      h.evaluate<number>(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth',
      );
    expect(await overflow()).toBe(0);
    await h.tell('page.toggle');
    await translated(2);
    expect(await overflow()).toBe(0);
  });
});
