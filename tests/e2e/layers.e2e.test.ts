import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { prepare } from './support';

// Batch D, PR 1 (docs/plans/batch-d-overlays.md): our floating interface where the page has a
// top layer of its own (modal dialogs, popovers), and what the page sees of presses on it.
// Only a real browser has a top layer: hit tests and clicks here are real.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
});

beforeEach(() => prepare(h, { clearCache: true }));

afterAll(() => h?.close());

const CARD = 'et-selection';
const PALETTE = 'et-palette';
const PICK = 'et-pick';
const TEXT = 'The quiet harbour wakes before the sun and the boats leave.';
const ESCAPE = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function press(key: Record<string, unknown>) {
  await h.input('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await h.input('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

/** Opens a modal dialog holding `TEXT` in `#dp`; `style` is added to the dialog's own. */
const openDialog = (style = '') =>
  h.evaluate(`(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'd';
    dialog.style.cssText = 'width:700px;height:420px;' + ${JSON.stringify(style)};
    dialog.innerHTML = '<button>first</button><p id="dp">${TEXT}</p><textarea id="df">你好</textarea>';
    document.body.append(dialog);
    dialog.showModal();
  })()`);

/** Selects the first `length` characters of the element, as a script would. */
const select = (selector: string, length = 23) =>
  h.evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)}).firstChild;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, ${length});
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  })()`);

/** Selects by dragging over the start of the element: the user's own gesture. */
async function drag(selector: string) {
  const r = await h.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.x + 1, y: r.y + r.height / 2 };
  })()`);
  const send = (type: string, x: number, button = 'left') =>
    h.input('Input.dispatchMouseEvent', { type, x, y: r.y, button, buttons: 1, clickCount: 1 });
  await send('mousePressed', r.x);
  for (const dx of [40, 90, 140]) await send('mouseMoved', r.x + dx);
  await send('mouseReleased', r.x + 140);
}

const view = async (): Promise<string> =>
  (await h.evaluate<boolean>(`!!document.querySelector('${CARD}')`))
    ? h.shadow<string>(CARD, `(root) => root.querySelector('.r')?.dataset.view ?? 'none'`)
    : 'none';
const waitView = (wanted: string) =>
  waitFor(async () => (await view()) === wanted, { message: `the selection view "${wanted}"` });

/** The centre of a part of one of our shadow roots. */
const centre = (tag: string, part: string) =>
  h.shadow<{ x: number; y: number }>(
    tag,
    `(root) => {
      const r = root.querySelector('${part}').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }`,
  );

/** What a press there would land on. */
const hit = ({ x, y }: { x: number; y: number }) =>
  h.evaluate<string>(`document.elementFromPoint(${x}, ${y})?.localName`);

async function openCard(selector: string) {
  await select(selector);
  await waitView('dot');
  await h.trustedClick(await centre(CARD, '.zn'));
  await waitView('card');
  // The card grows out of the dot: its middle is judged at rest.
  await sleep(700);
}

const dialogOpen = () => h.evaluate<boolean>(`!!document.querySelector('#d')?.open`);

describe('a modal dialog', () => {
  it('shows the dot and the card above it, and Escape closes one layer at a time', async () => {
    await h.openPage('e2e-article.html');
    await openDialog();
    await openCard('#dp');
    expect(await hit(await centre(CARD, '.cn'))).toBe(CARD);

    await press(ESCAPE);
    await waitFor(async () => (await view()) !== 'card', { message: 'the card to close' });
    expect(await dialogOpen()).toBe(true);
    await waitFor(async () => ['gone', 'none'].includes(await view()), { message: 'no dot left' });
    await press(ESCAPE);
    await waitFor(async () => !(await dialogOpen()), { message: 'the dialog to close' });
    h.assertNoErrors();
  });

  it('puts the dot and the text box bubble in place in a dialog with a transform', async () => {
    await h.openPage('e2e-article.html');
    await openDialog('transform:translate(60px,30px);overflow:hidden');
    await select('#dp');
    await waitView('dot');
    const end = await h.evaluate<{ x: number; y: number }>(
      `(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: r.right, y: r.bottom }; })()`,
    );
    const dot = await centre(CARD, '.zn');
    expect(Math.abs(dot.x - end.x)).toBeLessThan(12);
    expect(Math.abs(dot.y - end.y)).toBeLessThan(12);

    await h.evaluate(`document.querySelector('#df').focus()`);
    await h.tell('input.translate', {});
    await waitFor(
      () => h.shadow<boolean>('div[data-et]', `(root) => !root.querySelector('.b').hidden`),
      { message: 'the bubble' },
    );
    const [box, field] = [
      await h.shadow<{ x: number }>(
        'div[data-et]',
        `(root) => ({ x: root.querySelector('.b').getBoundingClientRect().x })`,
      ),
      await h.evaluate<{ x: number }>(
        `({ x: document.querySelector('#df').getBoundingClientRect().x })`,
      ),
    ];
    expect(Math.abs(box.x - field.x)).toBeLessThan(3);
    // A press on it does not reach the page either.
    await h.evaluate(
      `window.__clicks = 0; document.addEventListener('click', () => window.__clicks++)`,
    );
    const bubble = await centre('div[data-et]', '.b');
    expect(await hit(bubble)).toBe('div');
    await h.trustedClick(bubble);
    expect(await h.evaluate('window.__clicks')).toBe(0);
    // Out of the top layer once hidden: a page looking for an open popover finds none.
    const open = `document.querySelectorAll('[data-et]:popover-open').length`;
    expect(await h.evaluate(open)).toBe(1);
    // It stays as long as the pointer rests on it.
    await h.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' });
    await waitFor(async () => (await h.evaluate(open)) === 0, { message: 'the bubble to hide' });
    h.assertNoErrors();
  });

  it('takes a pinned card along when the next selection is in the dialog', async () => {
    await h.openPage('e2e-article.html');
    await openCard('#intro');
    await h.trustedClick(await centre(CARD, '[data-act="pin"]'));
    await openDialog();
    h.resetLogs();
    await drag('#dp');
    await waitFor(() => h.google.count > 0, { message: 'the pinned card to translate' });
    expect(await view()).toBe('card');
    expect(await hit(await centre(CARD, '.cn'))).toBe(CARD);
    h.assertNoErrors();
  });

  it('shows the dot for a triple click on the last paragraph, right before a pinned card', async () => {
    await h.openPage('e2e-article.html');
    await openDialog();
    await h.evaluate(`document.querySelector('#df').remove()`);
    await openCard('#dp');
    await h.trustedClick(await centre(CARD, '[data-act="pin"]'));
    h.resetLogs();
    const at = await h.evaluate<{ x: number; y: number }>(`(() => {
      const r = document.querySelector('#dp').getBoundingClientRect();
      return { x: r.x + 20, y: r.y + r.height / 2 };
    })()`);
    for (const clickCount of [1, 2, 3]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await h.input('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount });
      }
    }
    await waitFor(() => h.google.texts.includes(TEXT), { message: 'the paragraph to be sent' });
    h.assertNoErrors();
  });

  it('gives Escape to a second dialog covering a pinned card', async () => {
    await h.openPage('e2e-article.html');
    await openDialog();
    await openCard('#dp');
    await h.trustedClick(await centre(CARD, '[data-act="pin"]'));
    await h.evaluate(`(() => {
      const top = document.createElement('dialog');
      top.id = 'top';
      top.style.cssText = 'width:800px;height:500px';
      document.body.prepend(top);
      top.showModal();
    })()`);
    await press(ESCAPE);
    await waitFor(() => h.evaluate(`!document.querySelector('#top').open`), {
      message: 'the dialog on top to close first',
    });
    expect(await dialogOpen()).toBe(true);
    h.assertNoErrors();
  });

  it('gives Escape back to the page once the dialog was removed with the card', async () => {
    await h.openPage('e2e-article.html');
    await openDialog();
    await openCard('#dp');
    await h.evaluate(`(() => {
      window.__prevented = [];
      addEventListener('keydown', (event) => window.__prevented.push(event.defaultPrevented));
      document.querySelector('#d').remove();
    })()`);
    await press(ESCAPE);
    expect(await h.evaluate('window.__prevented')).toEqual([false]);
    h.assertNoErrors();
  });

  it('opens the palette in a dialog inside a shadow root', async () => {
    await h.openPage('e2e-article.html');
    await h.evaluate(`(() => {
      const widget = document.createElement('x-widget');
      document.body.append(widget);
      const root = widget.attachShadow({ mode: 'open' });
      root.innerHTML = '<dialog style="width:600px;height:300px"><input></dialog>';
      root.querySelector('dialog').showModal();
    })()`);
    await h.tell('palette.toggle');
    const focused = `document.querySelector('x-widget').shadowRoot.activeElement?.localName`;
    await waitFor(async () => (await h.evaluate(focused)) === PALETTE, {
      message: 'the palette to hold the focus',
    });
    h.assertNoErrors();
  });
});

describe('a popover of the page', () => {
  const openPopover = (css = '') =>
    h.evaluate(`(() => {
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(css)};
      document.head.append(style);
      const box = document.createElement('div');
      box.id = 'pop';
      box.popover = 'auto';
      box.style.cssText = 'width:600px;height:300px;opacity:1;transform:none';
      box.innerHTML = '<p id="pp">${TEXT}</p>';
      document.body.append(box);
      box.showPopover();
    })()`);
  const popoverOpen = () =>
    h.evaluate<boolean>(`document.querySelector('#pop').matches(':popover-open')`);

  it('keeps it open while the card opens over it, and while Escape closes the card', async () => {
    await h.openPage('e2e-article.html');
    await openPopover();
    await openCard('#pp');
    expect(await popoverOpen()).toBe(true);
    expect(await hit(await centre(CARD, '.cn'))).toBe(CARD);
    await press(ESCAPE);
    await waitFor(async () => (await view()) !== 'card', { message: 'the card to close' });
    expect(await popoverOpen()).toBe(true);
    h.assertNoErrors();
  });

  it('does not bring back a pinned card that went away with it, nor translate unasked', async () => {
    await h.openPage('e2e-article.html');
    await openPopover();
    await openCard('#pp');
    await h.trustedClick(await centre(CARD, '[data-act="pin"]'));
    await h.evaluate(`document.querySelector('#pop').hidePopover()`);
    await sleep(500);
    h.resetLogs();
    await drag('#intro');
    await waitView('dot');
    expect(h.google.count).toBe(0);
    h.assertNoErrors();
  });

  it('is not dimmed or moved by the page’s rules for every popover and backdrop', async () => {
    await h.openPage('e2e-article.html');
    await openPopover(
      '::backdrop{background:rgba(0,0,0,.5)} [popover]{opacity:0;transform:translateX(50px);padding:9px}',
    );
    await select('#pp');
    await waitView('dot');
    const host = await h.evaluate<Record<string, string>>(`(() => {
      const host = document.querySelector('${CARD}');
      const { opacity, transform, width } = getComputedStyle(host);
      const backdrop = getComputedStyle(host, '::backdrop').display;
      return { opacity, transform, backdrop, full: String(parseFloat(width) === innerWidth) };
    })()`);
    expect(host).toEqual({ opacity: '1', transform: 'none', backdrop: 'none', full: 'true' });
    h.assertNoErrors();
  });
});

describe('what the page sees of our interface', () => {
  /** Records, in the bubble phase, the presses the page gets. */
  const record = () =>
    h.evaluate(`(() => {
      window.__seen = [];
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'wheel'])
        document.addEventListener(type, (event) => window.__seen.push(type));
    })()`);
  const seen = () => h.evaluate<string[]>(`window.__seen.splice(0)`);
  const PRESSES = ['pointerdown', 'mousedown', 'click', 'wheel'];
  const wheel = (at: { x: number; y: number }) =>
    h.input('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: 40 });

  it('sees no press, click or wheel made on the isle, the card or the palette', async () => {
    await h.openPage('e2e-article.html');
    await record();
    // The recorder works: a click on the page itself is seen.
    await h.trustedClick('#intro');
    expect(await seen()).toContain('click');

    await openCard('#intro');
    const card = await centre(CARD, '.hd');
    await h.trustedClick(card);
    await wheel(card);
    await sleep(100);
    expect((await seen()).filter((type) => PRESSES.includes(type))).toEqual([]);
    await press(ESCAPE);

    await h.tell('page.toggle');
    await waitFor(() => h.evaluate(`!!document.querySelector('et-isle[data-et-rect]')`), {
      message: 'the isle',
    });
    await sleep(500);
    const isle = await centre('et-isle', '.hit');
    expect(await hit(isle)).toBe('et-isle');
    await h.trustedClick(isle);
    await wheel(isle);
    await sleep(100);
    expect((await seen()).filter((type) => PRESSES.includes(type))).toEqual([]);

    await h.tell('palette.toggle');
    await waitFor(() => h.shadow<number>(PALETTE, `(root) => root.querySelectorAll('.o').length`), {
      message: 'the commands',
    });
    await sleep(500);
    const list = await centre(PALETTE, '.hd');
    await h.trustedClick(list);
    await wheel(list);
    await sleep(100);
    expect((await seen()).filter((type) => PRESSES.includes(type))).toEqual([]);
    h.assertNoErrors();
  });

  it('still sees the release of a drag of its own that ends on the isle', async () => {
    await h.openPage('e2e-article.html');
    await record();
    await h.tell('page.toggle');
    await waitFor(() => h.evaluate(`!!document.querySelector('et-isle[data-et-rect]')`), {
      message: 'the isle',
    });
    await sleep(500);
    const isle = await centre('et-isle', '.hit');
    const send = (type: string, at: { x: number; y: number }) =>
      h.input('Input.dispatchMouseEvent', {
        type,
        ...at,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
    await send('mousePressed', { x: 300, y: isle.y });
    await send('mouseMoved', isle);
    await send('mouseReleased', isle);
    expect(await seen()).toEqual(expect.arrayContaining(['pointerdown', 'pointerup', 'mouseup']));
    h.assertNoErrors();
  });
});

describe('a press into a frame', () => {
  const addFrame = () =>
    h.evaluate(`new Promise((done) => {
      const frame = document.createElement('iframe');
      frame.id = 'f';
      frame.srcdoc = '<input style="position:fixed;inset:0;width:100%;height:100%">';
      frame.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:120px';
      frame.onload = () => done();
      document.body.append(frame);
    })`);
  const inFrame = () => h.evaluate<string>(`document.activeElement?.localName`);

  it('closes the palette and leaves the focus in the frame', async () => {
    await h.openPage('e2e-article.html');
    await addFrame();
    await h.tell('palette.toggle');
    await waitFor(() => h.shadow<number>(PALETTE, `(root) => root.querySelectorAll('.o').length`), {
      message: 'the commands',
    });
    await h.trustedClick({ x: 100, y: 60 });
    await waitFor(async () => !(await h.evaluate(`!!document.querySelector('${PALETTE}')`)), {
      message: 'the palette to close',
    });
    expect(await inFrame()).toBe('iframe');
    h.assertNoErrors();
  });

  it('ends the region pick and leaves the focus in the frame', async () => {
    await h.openPage('e2e-article.html');
    await addFrame();
    await h.evaluate(`document.querySelector('#field').focus()`);
    await h.tell('palette.toggle');
    await waitFor(() => h.shadow<number>(PALETTE, `(root) => root.querySelectorAll('.o').length`), {
      message: 'the commands',
    });
    await h.input('Input.insertText', { text: '/area' });
    await waitFor(
      () =>
        h.shadow<boolean>(
          PALETTE,
          `(root) => /area/i.test(root.querySelector('#o0 .tt')?.textContent)`,
        ),
      { message: 'the area command' },
    );
    await h.input('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      text: '\r',
    });
    await h.input('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    });
    const picking = () =>
      h.shadow<boolean>(PICK, `(root) => !root.querySelector('.hn').hidden`).catch(() => false);
    await waitFor(picking, { message: 'the pick to start' });
    await h.trustedClick({ x: 100, y: 60 });
    await waitFor(async () => !(await picking()), { message: 'the pick to end' });
    expect(await inFrame()).toBe('iframe');
    h.assertNoErrors();
  });
});
