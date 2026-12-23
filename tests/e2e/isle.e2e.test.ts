import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { prepare } from './support';

// Batch D, PR 2 (docs/plans/batch-d-overlays.md): what only a real browser tells about the isle,
// a real pointer going into a frame and a page dropping what it did not put under <html>.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
});

beforeEach(() => prepare(h, { clearCache: true }));

afterAll(() => h?.close());

const ISLE = 'et-isle';
const view = () => h.shadow<string>(ISLE, `(root) => root.querySelector('.r')?.dataset.view`);
const present = () => h.evaluate<boolean>(`!!document.querySelector('${ISLE}')`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const move = ({ x, y }: { x: number; y: number }) =>
  h.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });

const dotCentre = () =>
  h.shadow<{ x: number; y: number }>(
    ISLE,
    `(root) => {
      const r = root.querySelector('.hit').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }`,
  );

/** Translates the page and waits for the isle's dot to hold still. */
async function translate() {
  await h.openPage('e2e-article.html');
  await h.tell('page.toggle');
  await waitFor(() => h.evaluate(`!!document.querySelector('${ISLE}[data-et-rect]')`), {
    message: 'the isle',
  });
  await sleep(500);
}

describe('the isle', () => {
  it('folds once the pointer went into a frame', async () => {
    await translate();
    // Over the page's middle, clear of the isle at the right edge.
    await h.evaluate(`new Promise((done) => {
      const frame = document.createElement('iframe');
      frame.srcdoc = '<p>frame</p>';
      frame.style.cssText = 'position:fixed;left:0;top:0;width:calc(100vw - 90px);height:100vh';
      frame.onload = () => done();
      document.body.append(frame);
    })`);
    const dot = await dotCentre();
    await h.trustedClick(dot);
    await waitFor(async () => (await view()) === 'isle', { message: 'the isle to open' });
    await sleep(400);
    await move({ x: 300, y: dot.y });
    await waitFor(async () => (await view()) === 'dot', { message: 'the isle to fold' });
    h.assertNoErrors();
  });

  it('stays open under a still pointer on a page that is one large frame', async () => {
    await translate();
    await h.evaluate(`new Promise((done) => {
      const frame = document.createElement('iframe');
      frame.srcdoc = '<p>frame</p>';
      frame.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh';
      frame.onload = () => done();
      document.body.append(frame);
    })`);
    const dot = await dotCentre();
    // The rim of the dot's 26px target: off the shape until it has grown.
    const at = { x: dot.x - 11, y: dot.y };
    await move(at);
    await sleep(60);
    await move({ x: at.x, y: at.y + 1 });
    await waitFor(async () => (await view()) === 'isle', { message: 'the isle to open' });
    await sleep(1500);
    expect(await view()).toBe('isle');
    // Just outside the shape, over the frame.
    const left = await h.shadow<number>(
      ISLE,
      `(root) => Number(root.host.dataset.etRect.split(',')[0])`,
    );
    await move({ x: left - 2, y: dot.y });
    await waitFor(async () => (await view()) === 'dot', { message: 'the isle to fold' });
    h.assertNoErrors();
  });

  it('comes back when the page removes it, and gives up on a page that insists', async () => {
    await translate();
    const paragraphs = await h.evaluate<number>(`document.querySelectorAll('et-tr').length`);
    await h.evaluate(`document.querySelector('${ISLE}').remove()`);
    await waitFor(present, { message: 'the isle to come back' });
    expect(await view()).toBe('dot');
    expect(await h.evaluate(`document.querySelectorAll('et-tr').length`)).toBe(paragraphs);

    await h.evaluate(`(() => {
      window.__removed = 0;
      const drop = () => {
        const isle = document.querySelector('${ISLE}');
        if (isle) {
          window.__removed += 1;
          isle.remove();
        }
      };
      new MutationObserver(drop).observe(document.documentElement, { childList: true });
      drop();
    })()`);
    await sleep(800);
    expect(await present()).toBe(false);
    // Three times in all, the one above included.
    expect(await h.evaluate('window.__removed')).toBe(3);
    h.assertNoErrors();
  });
});
