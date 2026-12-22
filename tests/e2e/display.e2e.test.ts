import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// docs/plans/batch-b-fixes.md, PR 1. In a real browser on purpose: happy-dom has no layout, no
// pseudo-elements, no `:has` in effect, and runs no custom element code on a clone.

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

async function translate(count: number) {
  await h.tell('page.toggle');
  await waitFor(async () => (await state()).translated === count, {
    message: `${count} paragraphs to be translated`,
  });
}

async function showOnly() {
  await h.tell('page.setMode', 'translation');
  await waitFor(() => h.evaluate<boolean>(`!!document.querySelector('[data-et-only]')`), {
    message: 'translation only',
  });
  // Past the fades of the switch.
  await new Promise((done) => setTimeout(done, 250));
}

/** Replaces the page's content; `script` runs first, in the page. */
async function show(markup: string, script = '') {
  await h.openPage('e2e-article.html');
  await h.evaluate(`{ ${script} }; document.body.innerHTML = ${JSON.stringify(markup)}; 1`);
}

describe('translation only: list markers and generated content', () => {
  const COUNT = 21;
  const heights = () =>
    h.evaluate<number[]>(
      `[...document.querySelectorAll('section')].map((el) => Math.round(el.getBoundingClientRect().height))`,
    );
  /** Where the first letter on show starts, in every paragraph. */
  const starts = () =>
    h.evaluate<number[]>(`[...document.querySelectorAll('li, h3, p, td + td')].map((root) => {
      const range = document.createRange();
      range.setStart((root.querySelector('et-tr') ?? root).firstChild, 0);
      range.setEnd(range.startContainer, 1);
      return Math.round(range.getBoundingClientRect().left);
    })`);
  const sizes = () =>
    h.evaluate<Record<string, string>>(`Object.fromEntries([
      ['disc', '::marker'], ['decimal', '::marker'], ['inside', '::marker'], ['marked', '::marker'],
      ['dot', '::before'], ['check', '::before'], ['numbered', '::before'], ['external', '::after'],
      ['quote', '::before'], ['drop', '::before'],
    ].map(([id, pseudo]) => [id, getComputedStyle(document.getElementById(id), pseudo).fontSize]))`);

  it('keeps them, and every paragraph as tall as its original', async () => {
    // The same words, so that both take the same lines whatever font the machine has.
    h.mockGoogle((text) => text.replace('Good tools', 'tools Good'));
    await h.setViewport(1000, 2400);
    await h.openPage('display.html');
    const look = async () => ({
      heights: await heights(),
      starts: await starts(),
      sizes: await sizes(),
    });
    const before = await look();
    const markup = await h.evaluate<string>('document.body.innerHTML');
    await translate(COUNT);
    await showOnly();
    expect(await look()).toEqual(before);
    await h.saveArtifacts('display-only');
    await h.tell('page.toggle');
    await waitFor(async () => (await state()).phase === 'idle', { message: 'the original' });
    expect(await h.evaluate<string>('document.body.innerHTML')).toBe(markup);
    h.assertNoErrors();
  });
});

describe('translation only: a drop cap', () => {
  it('stays beside the translation, not under it', async () => {
    // A known limitation keeps the letter of the original in view; it must take its place.
    await show(
      '<style>#p::first-letter{float:left;font-size:60px}</style><p id="p">Good tools stay out of the way.</p>',
    );
    await translate(1);
    await showOnly();
    const left = await h.evaluate<number>(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('#p > et-tr'));
      return range.getClientRects()[0].left - document.querySelector('#p').getBoundingClientRect().left;
    })()`);
    expect(left).toBeGreaterThan(30);
  });
});

describe('a picture in a paragraph', () => {
  it('shows once in either mode, and is not requested again for the copy', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.setHeader('cache-control', 'no-store');
      response.setHeader('content-type', 'image/svg+xml');
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"/>');
    }).listen(0, '127.0.0.1');
    try {
      await new Promise((done) => server.once('listening', done));
      const { port } = server.address() as AddressInfo;
      await show(
        `<p id="p"><img src="http://127.0.0.1:${port}/a.svg"><br>The caption under a picture.</p>`,
      );
      await waitFor(
        () => h.evaluate<boolean>(`document.querySelector('#p img').naturalWidth === 300`),
        { message: 'the picture' },
      );
      const shown = () =>
        h.evaluate<number[]>(
          `[...document.querySelectorAll('#p img')].map((el) => el.getBoundingClientRect().height)`,
        );
      await translate(1);
      await new Promise((done) => setTimeout(done, 300));
      expect(await shown()).toEqual([200, 0]);
      expect(requests).toEqual(['/a.svg']);
      await showOnly();
      await waitFor(async () => (await shown())[1] === 200, { message: 'the copy' });
      expect(await shown()).toEqual([0, 200]);
    } finally {
      server.close();
    }
  });
});

describe('custom elements in a paragraph', () => {
  it('are not run again for the translation, defined early or late', async () => {
    await show(
      '<p id="p">Updated <x-early>three days ago</x-early> by <x-late>the author</x-late> here.</p>',
      `window.runs = 0;
       window.Rewriter = class extends HTMLElement {
         connectedCallback() { window.runs += 1; this.textContent = 'words ' + window.runs; }
       };
       customElements.define('x-early', window.Rewriter);`,
    );
    await translate(1);
    await h.evaluate(
      `customElements.define('x-late', class extends window.Rewriter {}); window.runs`,
    );
    expect(await h.evaluate('window.runs')).toBe(2);
    expect(await h.evaluate(`document.querySelector('#p et-tr').textContent`)).toBe(
      '【MOCK】UPDATED WORDS 1 BY THE AUTHOR HERE.',
    );
  });
});

describe('a clamped card', () => {
  it('stays open while one of its translations is left', async () => {
    await show(`<div id="card" style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;width:300px">
      <p id="x">The first sentence in the card.</p><p>The second sentence in the card.</p></div>`);
    await translate(2);
    await h.evaluate(`document.querySelector('#x').remove(); 1`);
    await waitFor(async () => (await state()).translated === 1, { message: 'the removal' });
    const [box, content] = await h.evaluate<[number, number]>(
      `[document.querySelector('#card').clientHeight, document.querySelector('#card').scrollHeight]`,
    );
    expect(content).toBe(box);
  });
});

describe('after the extension went away', () => {
  it('shows the original of a paragraph whose translation the page throws away', async () => {
    await show('<p id="a">The first sentence here.</p><p id="b">The second sentence here.</p>');
    await translate(2);
    await showOnly();
    await h.reloadExtension();
    // The first one tells the page script that it is cut off, the second one comes after.
    for (const id of ['a', 'b']) {
      await h.evaluate(`document.querySelector('#${id} > et-tr').remove(); 1`);
      await new Promise((done) => setTimeout(done, 600));
    }
    expect(
      await h.evaluate(
        `['a', 'b'].map((id) => getComputedStyle(document.getElementById(id)).fontSize)`,
      ),
    ).not.toContain('0px');
  });
});
