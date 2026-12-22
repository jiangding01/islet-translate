import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// docs/plans/batch-b-fixes.md, PR 2: pages that change under a translation. In a real browser
// for what happy-dom has not: layout, `:has`, the viewport observer and its timing.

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
    message: `${count} paragraphs to be translated`,
  });

async function show(markup: string) {
  await h.openPage('e2e-article.html');
  await h.evaluate(`document.body.innerHTML = ${JSON.stringify(markup)}; 1`);
}

/** How many translations each paragraph has. */
const copies = () =>
  h.evaluate<number[]>(
    `[...document.querySelectorAll('p')].map((p) => p.querySelectorAll('et-tr').length)`,
  );

/** Longer than the page watch waits before it looks at a change. */
const settle = () => new Promise((done) => setTimeout(done, 700));

async function restored() {
  await h.tell('page.toggle');
  await waitFor(async () => (await state()).phase === 'idle', { message: 'the original' });
}

describe('a paragraph the page clones', () => {
  const CARD =
    '<div id="card"><p style="font:16px/28px sans-serif;width:400px">Good tools stay out of the way and let readers keep their attention on the text.</p></div>';
  const clone = `document.body.append(document.querySelector('#card').cloneNode(true)); 1`;

  it('has one translation in either copy, and none after the original is back', async () => {
    await show(CARD);
    await h.tell('page.toggle');
    await translated(1);
    await h.evaluate(clone);
    await translated(2);
    await settle();
    expect(await copies()).toEqual([1, 1]);
    // Cloned and restored before the page watch looks.
    await h.evaluate(clone);
    await restored();
    expect(await copies()).toEqual([0, 0, 0]);
    h.assertNoErrors();
  });

  it('is as tall as the first one in translation only', async () => {
    await show(CARD);
    await h.tell('page.toggle');
    await translated(1);
    await h.tell('page.setMode', 'translation');
    await waitFor(() => h.evaluate<boolean>(`!!document.querySelector('[data-et-only]')`), {
      message: 'translation only',
    });
    await h.evaluate(clone);
    await translated(2);
    await settle();
    expect(await copies()).toEqual([1, 1]);
    const heights = () =>
      h.evaluate<number[]>(
        `[...document.querySelectorAll('p')].map((p) => Math.round(p.getBoundingClientRect().height))`,
      );
    const [first, second] = await heights();
    expect(first).toBeGreaterThan(27);
    expect(second).toBe(first);
    await restored();
    const [before, after] = await heights();
    expect(after).toBe(before);
  });
});

describe('a page behind a dialog at the start', () => {
  it('is translated once the dialog is closed', async () => {
    await show(
      '<main aria-hidden="true" inert><p>Behind the dialog text.</p></main><div role="dialog"><p>The words of the dialog.</p></div>',
    );
    await h.tell('page.toggle');
    await translated(1);
    await h.evaluate(`{ const main = document.querySelector('main');
      main.removeAttribute('aria-hidden'); main.removeAttribute('inert'); } 1`);
    await translated(2);
    expect(await copies()).toEqual([1, 1]);
  });
});

describe('content the page shows later', () => {
  it('is translated when a panel opens, not when a headline changes words', async () => {
    await show(
      `<h1>We build <span>apps</span><span id="word" aria-hidden="true">sites</span> for you.</h1>
       <div id="panel" hidden><p>The words of the panel.</p></div>`,
    );
    await h.tell('page.toggle');
    await translated(1);
    await h.evaluate(`window.first = document.querySelector('h1 et-tr');
      document.querySelector('#word').removeAttribute('aria-hidden'); 1`);
    await settle();
    expect(await h.evaluate(`document.querySelector('h1 et-tr') === window.first`)).toBe(true);
    await h.evaluate(`document.querySelector('#panel').hidden = false; 1`);
    await translated(2);
    expect(await copies()).toEqual([1]);
  });
});

describe('a page that swaps its body', () => {
  const swap = (text: string, clearHead = false) => `{
    const body = document.createElement('body');
    body.innerHTML = '<p>${text}</p>';
    if (${clearHead}) document.head.replaceChildren();
    document.body.replaceWith(body);
  } 1`;

  it('is translated again, styles included, and what comes later too', async () => {
    await show('<p>The first page text.</p>');
    await h.tell('page.toggle');
    await translated(1);
    await h.evaluate(swap('The second page text.', true));
    await waitFor(async () => (await copies())[0] === 1, { message: 'the second page' });
    expect(await h.evaluate(`getComputedStyle(document.querySelector('et-tr')).display`)).toBe(
      'block',
    );
    await h.evaluate(swap('The third page text.'));
    await waitFor(async () => (await copies())[0] === 1, { message: 'the third page' });
    await h.evaluate(`document.body.insertAdjacentHTML('beforeend', '<p>Added later on.</p>'); 1`);
    await translated(2);
    await restored();
    expect(await h.evaluate('document.body.innerHTML')).toBe(
      '<p>The third page text.</p><p>Added later on.</p>',
    );
    h.assertNoErrors();
  });

  it('cleans the snapshot it puts back, as Turbo does going back', async () => {
    await show('<p>The first page text.</p>');
    await h.tell('page.toggle');
    await translated(1);
    await h.evaluate(`window.snapshot = document.body.cloneNode(true); 1`);
    await h.evaluate(swap('The second page text.'));
    await waitFor(async () => (await copies())[0] === 1, { message: 'the second page' });
    await h.evaluate(`document.body.replaceWith(window.snapshot); 1`);
    await settle();
    await translated(1);
    expect(await copies()).toEqual([1]);
    await restored();
    expect(await copies()).toEqual([0]);
  });
});

describe('a refresh that throws every translation away', () => {
  it('gets all of them back, six with the same words', async () => {
    await show('<p>Read more here.</p>'.repeat(6));
    await h.tell('page.toggle');
    await translated(6);
    await h.evaluate(`document.querySelectorAll('et-tr').forEach((el) => el.remove()); 1`);
    await waitFor(async () => (await copies()).every((count) => count === 1), {
      message: 'all six',
    });
  });
});
