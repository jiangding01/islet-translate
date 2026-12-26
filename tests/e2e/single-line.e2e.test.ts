import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// docs/plans/single-line-titles.md: titles the page pins to one line get a translation below
// them, whole, while their own line and what is beside it stay put. Needs real layout.

let h: Harness;
trackTests(() => h);

/** Much longer than any title here: what widens a box or gets cut shows. */
const LONG = '比原文长很多的译文，'.repeat(6);
/** Inside the first tag, if there is one: the copy of a link has to wrap as well. */
const translate = (text: string) =>
  /<\w/.test(text) ? text.replace('>', `>${LONG}`) : LONG + text;

beforeAll(async () => {
  h = await launch({ ui: 'en' });
});

beforeEach(async () => {
  await prepare(h, { clearCache: true });
  h.mockGoogle(translate);
});

afterAll(() => h?.close());

const state = async () => (await h.tell<Ok<PageState>>('page.getState')).data;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const CSS = `
body{margin:0;padding:0;max-width:none;font:16px/24px Arial,sans-serif}
main{width:700px}
.t{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.toc{width:220px}.toc a{display:block}
.row{display:flex;gap:16px;align-items:baseline}
.grid{display:grid;grid-template-columns:120px 1fr 80px;align-items:baseline}
.button{display:flex;align-items:center;height:32px}
.strip{display:flex;gap:12px;width:200px;height:40px;overflow-x:auto}
`;

async function show(markup: string, css = '') {
  await h.openPage('e2e-article.html');
  await h.evaluate(
    `document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(`<style>${CSS}${css}</style>`)});
     document.body.innerHTML = ${JSON.stringify(`<main>${markup}</main>`)}; 1`,
  );
}

async function translated(count: number) {
  await waitFor(async () => (await state()).translated === count, {
    message: `${count} units to be translated`,
  });
  // Past the fade in.
  await sleep(300);
}

async function setMode(mode: 'bilingual' | 'translation') {
  await h.tell('page.setMode', mode);
  await waitFor(async () => (await state()).mode === mode, { message: mode });
  await sleep(250);
}

/** Left edge and width of every title and of everything beside one, and where its words start. */
const places = () =>
  h.evaluate<
    number[][]
  >(`[...document.querySelectorAll('.t,.beside')].filter((el) => !el.closest('et-tr')).map((el) => {
    const { left, width } = el.getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(el);
    const inner = document.evaluate('.//text()[not(ancestor::et-tr)]', el, null, 9).singleNodeValue;
    words.selectNode(inner);
    const line = words.getBoundingClientRect();
    return [left, width, line.left, line.height].map((value) => Math.round(value * 10) / 10);
  })`);

/** Translations that do not fit their own box, or are cut by a box around them. */
const cut = () =>
  h.evaluate<string[]>(`[...document.querySelectorAll('et-tr')].filter((tr) => {
    const inline = getComputedStyle(tr).display === 'inline';
    const box = inline ? tr.parentElement : tr;
    if (box.scrollWidth > box.clientWidth) return true;
    const own = tr.getBoundingClientRect();
    for (let el = tr.parentElement; el; el = el.parentElement) {
      if (getComputedStyle(el).overflowY === 'visible') continue;
      const { bottom, right } = el.getBoundingClientRect();
      if (own.bottom > bottom + 1 || own.right > right + 1) return true;
    }
    return false;
  }).map((tr) => tr.parentElement.outerHTML)`);

const pageWidth = () => h.evaluate<number>('document.documentElement.scrollWidth');

const TITLES = `
<div class="toc">
  <a class="t" href="#1">Set deny rules for what you cannot undo</a>
  <a class="t" href="#2">Start a session</a>
</div>
<div class="grid"><span class="beside">Dec 08, 2026</span><span class="t">Our requests doubled, and here is how code review kept up with all of them</span><span class="beside">13 m</span></div>
<div class="row"><div class="t">Short title here</div><span class="beside">Dec 21</span></div>
<table><tr><td class="t">A title in a cell</td><td class="beside">12</td></tr></table>
<div style="width:200px"><h3 class="t"><a class="t" href="#3">Release notes for the harbour</a></h3></div>
<div style="width:200px"><h3 class="t"><a style="white-space:nowrap" href="#4">Notes on the lighthouse tour</a></h3></div>
`;
const COUNT = 7;

describe('titles pinned to one line', () => {
  it('get a whole translation below them; the line and its neighbours stay put', async () => {
    await show(TITLES);
    const original = await h.evaluate<string>('document.body.innerHTML');
    const before = await places();
    const width = await pageWidth();
    await h.tell('page.toggle');
    await translated(COUNT);
    expect(await places()).toEqual(before);
    expect(await cut()).toEqual([]);
    expect(await pageWidth()).toBe(width);

    await setMode('translation');
    expect(await cut()).toEqual([]);
    expect(await pageWidth()).toBe(width);
    await setMode('bilingual');
    expect(await places()).toEqual(before);

    await h.tell('page.toggle');
    await waitFor(async () => (await state()).phase === 'idle', { message: 'the original' });
    expect(await h.evaluate('document.body.innerHTML')).toBe(original);
    h.assertNoErrors();
  });

  it.each(['faded', 'underline', 'highlight'])('stay put in the %s style', async (style) => {
    const options = await h.extPage('options.html');
    const set = (value: string) => options.send('config.patch', [{ path: 'page.style', value }]);
    try {
      expect(await set(style)).toMatchObject({ ok: true });
      await show(TITLES);
      const before = await places();
      await h.tell('page.toggle');
      await translated(COUNT);
      expect(await h.evaluate(`document.querySelector('et-tr').getAttribute('data-et-s')`)).toBe(
        style,
      );
      expect(await places()).toEqual(before);
      expect(await cut()).toEqual([]);
    } finally {
      await set('faded');
      await options.close();
    }
  });

  it('line up with the date beside them in translation-only', async () => {
    h.mockGoogle((text) => `译${text.length}`);
    await show(
      '<div class="grid"><span>Dec 08, 2026</span><span class="t">How code review kept up</span><span>13 m</span></div>' +
        '<div class="grid"><span>Dec 08, 2026</span><div><div class="t">How code review kept up</div></div><span>13 m</span></div>',
    );
    await h.tell('page.toggle');
    await translated(2);
    await setMode('translation');
    const gaps = await h.evaluate<number[]>(`[...document.querySelectorAll('.grid')].map((row) => {
      const bottom = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().bottom;
      };
      return Math.abs(bottom(row.querySelector('et-tr')) - bottom(row.firstElementChild));
    })`);
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(2);
    h.assertNoErrors();
  });

  it('keep code on one line, and fit an upright title', async () => {
    h.mockGoogle(translate);
    await show(
      `<div style="width:300px"><div class="t">Run <code class="c">npm i</code> before you start</div></div>
       <div><div><div><div><div style="height:200px;writing-mode:vertical-rl;float:left"><div><div><div><div class="t" id="up">An upright title of a book</div></div></div></div></div></div></div></div></div>`,
      '.c{white-space:nowrap}',
    );
    await h.tell('page.toggle');
    await translated(2);
    expect(
      await h.evaluate(`getComputedStyle(document.querySelector('et-tr code')).textWrapMode`),
    ).toBe('nowrap');
    // Every line of it is inside its own box.
    expect(
      await h.evaluate(`(() => {
        const tr = document.querySelector('#up > et-tr');
        const box = tr.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(tr);
        return [...words.getClientRects()].filter((line) => line.left < box.left - 1 || line.right > box.right + 1).length;
      })()`),
    ).toBe(0);
  });

  it('show the dot of a retry below the title, not cut off', async () => {
    let fail = true;
    h.mockGoogle(async (text) => {
      if (fail) return 400;
      await sleep(1500);
      return translate(text);
    });
    await show('<div style="width:120px"><div class="t">How code review kept up</div></div>');
    await h.tell('page.toggle');
    const retry = `document.querySelector('.t et-tr[data-et-state="error"] button')`;
    await waitFor(() => h.evaluate<boolean>(`!!${retry}`), { message: 'the failure note' });
    fail = false;
    await h.evaluate(`${retry}.click(); 1`);
    const dot = `document.querySelector('.t et-tr[data-et-state="loading"]')`;
    await waitFor(() => h.evaluate<boolean>(`!!${dot}`), { message: 'the dot' });
    expect(
      await h.evaluate(`(() => {
        const dot = ${dot}.getBoundingClientRect();
        const title = document.querySelector('.t').getBoundingClientRect();
        return dot.width > 0 && dot.right <= title.right && dot.bottom <= title.bottom;
      })()`),
    ).toBe(true);
    await translated(1);
  });

  it('break a word that is wider than the title', async () => {
    h.mockGoogle(() => 'Donaudampfschifffahrtsgesellschaft');
    await show('<div class="row"><h3 class="t">Übersicht</h3><span class="beside">12</span></div>');
    const before = await places();
    await h.tell('page.toggle');
    await translated(1);
    expect(await places()).toEqual(before);
    expect(await cut()).toEqual([]);
  });

  it.each([
    [
      // As accordions do it: up to the height measured beforehand, then `auto`.
      'shown',
      '#panel{display:none}#panel.on{display:block;animation:down .6s linear}@keyframes down{from{height:0}to{height:144px}}',
    ],
    [
      // The first title touches the edge of the closed panel: in range before it opens.
      'grown from nothing',
      '#panel{height:0;transition:height .6s linear;interpolate-size:allow-keywords}#panel.on{height:auto}',
    ],
  ])('are translated in a panel that opens later (%s)', async (_name, css) => {
    const titles = Array.from(
      { length: 6 },
      (_, index) => `<div class="t">Panel title number ${index}</div>`,
    );
    await show(
      `<button id="open">Open</button><div id="panel">${titles.join('')}</div>`,
      `#panel{overflow:hidden}${css}`,
    );
    await h.tell('page.toggle');
    await sleep(500);
    await h.evaluate(`document.querySelector('#panel').classList.add('on'); 1`);
    await translated(6);
    await sleep(500);
    expect(await cut()).toEqual([]);
  });
});

describe('one line without room', () => {
  it('leaves the folded and the capped alone: the page grows no taller', async () => {
    await show(
      `<p>An ordinary paragraph.</p>
      <div style="width:56px">${'<a style="display:flex"><svg width="24" height="24" style="flex:none"></svg><span class="t">Set up team billing</span></a>'.repeat(6)}</div>
      <div style="width:0;overflow:hidden">${'<div class="t">A title in a folded sidebar</div>'.repeat(6)}</div>
      <div id="panel" style="max-height:0;overflow:hidden;transition:max-height .2s">${'<div class="t">A title in a capped panel</div>'.repeat(6)}</div>`,
    );
    const height = () => h.evaluate<number>(`document.querySelector('main').offsetHeight`);
    await h.tell('page.toggle');
    await waitFor(async () => (await state()).translated > 0, { message: 'the paragraph' });
    await sleep(300);
    const before = await height();
    await h.evaluate(
      `(() => { const panel = document.querySelector('#panel'); panel.style.maxHeight = panel.scrollHeight + 'px'; })()`,
    );
    await sleep(700);
    expect(h.google.texts).toEqual(['An ordinary paragraph.']);
    expect(await height()).toBe(before + 6 * 24);
  });

  it('stays as it is, and is never sent', async () => {
    await show(
      `<p id="plain">An ordinary paragraph.</p>
      <a class="button" href="#"><span class="t">Show more blog posts</span></a>
      <a class="button fade" href="#"><span class="t">Get a product demo</span></a>
      <div class="strip"><a class="t" href="#">Everything about harbours</a><a class="t" href="#">Nothing about harbours</a></div>
      <div class="t" style="display:-webkit-box;width:220px">Clamped without a direction</div>
      <div style="position:relative;height:200px"><div class="t" style="position:absolute;top:0">Row of a virtual list</div></div>`,
      '@keyframes in{from{opacity:0}}.fade{animation:in .1s both}',
    );
    await sleep(200);
    await h.tell('page.toggle');
    await waitFor(async () => (await state()).translated > 0, { message: 'the paragraph' });
    await sleep(500);
    expect(h.google.texts).toEqual(['An ordinary paragraph.']);
    expect(await h.evaluate<number>(`document.querySelectorAll('et-tr').length`)).toBe(1);
    h.assertNoErrors();
  });
});
