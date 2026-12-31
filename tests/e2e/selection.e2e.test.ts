import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { prepare } from './support';

// P0-6: selection translation, and the card's term form (docs/plans/selection-glossary.md). The dot and card live in a closed shadow root, so reads go
// through h.shadow and the dot is clicked at its hit zone's centre with a trusted click.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
  await prepare(h, { clearCache: true });
});

afterAll(() => h?.close());

const HOST = 'et-selection';

/** Selects `phrase` inside the first element matching `selector`, as a script would. */
function select(selector: string, phrase: string) {
  return h.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(${JSON.stringify(phrase)});
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + ${phrase.length});
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return true;
    }
    throw new Error('no text ' + ${JSON.stringify(phrase)});
  })()`);
}

/** The shadow root's `.r` view: gone, dot or card; 'none' before the host exists. */
async function view(): Promise<string> {
  const present = await h.evaluate<boolean>(`!!document.querySelector('${HOST}')`);
  if (!present) return 'none';
  return h.shadow<string>(HOST, `(root) => root.querySelector('.r')?.dataset.view ?? 'none'`);
}

async function showDot(selector: string, phrase: string) {
  await select(selector, phrase);
  await waitFor(async () => (await view()) === 'dot', { message: 'the selection dot' });
}

/** The dot's centre: its hit zone is a circle around it. */
async function dotCentre() {
  return h.shadow<{ x: number; y: number }>(
    HOST,
    `(root) => {
      const r = root.querySelector('.zn').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }`,
  );
}

async function openCard(selector: string, phrase: string) {
  await showDot(selector, phrase);
  await h.trustedClick(await dotCentre());
  await waitFor(async () => (await view()) === 'card', { message: 'the card to open' });
}

const cardText = (part: string) =>
  h.shadow<string>(HOST, `(root) => root.querySelector('${part}')?.textContent ?? ''`);

describe('selection', () => {
  it('shows a dot for a foreign sentence and a translation card after a click', async () => {
    await h.openPage('e2e-article.html');
    const phrase = 'the fishing boats leave before sunrise';
    await openCard('#intro', phrase);
    await waitFor(async () => (await cardText('.bi')).includes('【MOCK】'), {
      message: 'the card to show the mock translation',
    });
    expect(await cardText('.bi')).toContain(phrase.toUpperCase());
    expect(h.google.texts).toContain(phrase);
    h.assertNoErrors();
  });

  it('shows UK and US phonetics for a single English word', async () => {
    await h.openPage('e2e-article.html');
    await openCard('#word', 'serendipity');
    await waitFor(async () => /UK.*US/s.test(await cardText('.ph')), {
      message: 'the phonetic line',
    });
    expect(await cardText('.st')).toBe('serendipity');
    h.assertNoErrors();
  });

  it('lists the dictionary senses under the translation, headword included', async () => {
    await h.openPage('e2e-article.html');
    await h.evaluate(`document.querySelector('#word').textContent = 'The children waited.'`);
    await openCard('#word', 'children');
    await waitFor(async () => (await cardText('.tw')).includes('【MOCK】'), {
      message: 'the translation',
    });
    await waitFor(async () => (await cardText('.sn')) !== '', { message: 'the senses' });
    expect(await cardText('.hw')).toBe('child');
    expect(await cardText('.sn')).toContain('孩子, 产物, 追随者');
    // Drawn below the translation, inside the card, with nothing cut off at its right.
    const box = await h.shadow<{ gap: number; inside: boolean; over: number }>(
      HOST,
      `(root) => {
        const sn = root.querySelector('.sn');
        const s = sn.getBoundingClientRect();
        const c = root.querySelector('.cn').getBoundingClientRect();
        return {
          gap: s.top - root.querySelector('.tw').getBoundingClientRect().bottom,
          inside: s.bottom <= c.bottom && s.right <= c.right,
          over: sn.scrollWidth - sn.clientWidth,
        };
      }`,
    );
    expect(box).toEqual({ gap: 11, inside: true, over: 0 });
    h.assertNoErrors();
  });

  it('keeps the page selection through clicks and drags on the translation and the senses', async () => {
    await h.openPage('e2e-article.html');
    await h.evaluate(`document.querySelector('#word').textContent = 'The children waited.'`);
    await openCard('#word', 'children');
    await waitFor(async () => (await cardText('.tw')).includes('【MOCK】'), {
      message: 'the translation',
    });
    await waitFor(async () => (await cardText('.sn')) !== '', { message: 'the senses' });
    for (const part of ['.tx', '.sn span:last-child']) {
      // The card is still growing at first: a press would go through to the page.
      const box = await waitFor(
        () =>
          h.shadow<{ x: number; y: number; right: number } | null>(
            HOST,
            `(root) => {
              const part = root.querySelector('${part}');
              const range = document.createRange();
              range.selectNodeContents(part);
              const r = range.getClientRects()[0];
              const box = { x: r.left, y: r.top + r.height / 2, right: r.right };
              const hit = (x) => part.contains(root.elementFromPoint(x, box.y));
              return hit(box.x + 2) && hit(box.right - 2) ? box : null;
            }`,
          ),
        { message: `${part} to take the pointer` },
      );
      await h.trustedClick({ x: (box.x + box.right) / 2, y: box.y });
      expect(await h.evaluate('getSelection().toString()')).toBe('children');
      for (const [type, x] of [
        ['mousePressed', box.x + 2],
        ['mouseMoved', box.right - 2],
        ['mouseReleased', box.right - 2],
      ] as const) {
        const buttons = type === 'mouseReleased' ? 0 : 1;
        await h.input('Input.dispatchMouseEvent', {
          type,
          x,
          y: box.y,
          button: 'left',
          buttons,
          clickCount: 1,
        });
      }
      expect(await h.evaluate('getSelection().toString()')).toBe('children');
    }
    expect(await view()).toBe('card');
    h.assertNoErrors();
  });

  it('still lists the senses when the engine fails', async () => {
    h.mockGoogle(() => 500);
    try {
      await h.openPage('e2e-article.html');
      await h.evaluate(`document.querySelector('#word').textContent = 'She went home.'`);
      await openCard('#word', 'went');
      // Ahead of the failure: the request is retried for a few seconds first.
      await waitFor(async () => (await cardText('.hw')) === 'go', { message: 'the senses' });
      await waitFor(async () => (await cardText('.er')) !== '', {
        timeout: 20_000,
        message: 'the error',
      });
      expect(await cardText('.sn')).toContain('去, 走');
    } finally {
      h.mockGoogle();
    }
    h.assertNoErrors();
  });

  it('keeps the dot at the end of the text, and its size, when the window changes', async () => {
    const wide = { width: 1280, height: 600 };
    const place = async () => {
      const end = await h.evaluate<{ x: number; y: number }>(`(() => {
        const last = [...getSelection().getRangeAt(0).getClientRects()].at(-1);
        return { x: last.right, y: last.bottom };
      })()`);
      const dot = await dotCentre();
      return { dx: dot.x - end.x, dy: dot.y - end.y };
    };
    /** The drawn shape's width: what is not cut away takes the page's clicks. */
    const drawn = () =>
      h.shadow<number>(
        HOST,
        `(root) => {
          const [, right, , left] = root.querySelector('.sl').style.clipPath.match(/-?[\\d.]+(?=px)/g);
          return root.querySelector('.sl').getBoundingClientRect().width - right - left;
        }`,
      );
    /** 7px right of the last character, on its line's bottom edge; 10px wide. */
    const inPlace = async () => {
      const { dx, dy } = await place();
      return Math.abs(dx - 7) < 1 && Math.abs(dy) < 1 && Math.abs((await drawn()) - 10) < 1;
    };
    await h.setViewport(wide.width, wide.height);
    try {
      await h.openPage('e2e-article.html');
      await showDot(
        '#intro',
        'the fishing boats leave before sunrise, and the harbour stays silent until',
      );
      await waitFor(inPlace, { message: 'the dot at the end of the text' });
      // The paragraph wraps inside the selection.
      await h.setViewport(520, wide.height);
      await waitFor(inPlace, { message: 'the dot in place in a narrow window' });
      await h.setViewport(wide.width, wide.height);
      await waitFor(inPlace, { message: 'the dot in place in a wide window' });
      expect(await view()).toBe('dot');
      h.assertNoErrors();
    } finally {
      await h.clearViewport();
    }
  });

  it('opens when a drag is let go on the dot and the pointer stays there', async () => {
    await h.openPage('e2e-article.html');
    const phrase = 'the fishing boats';
    // Where the text is, read from a selection made by script, then dropped.
    await select('#intro', phrase);
    const text = await h.evaluate<{ x: number; y: number; right: number; bottom: number }>(
      `(() => {
        const r = getSelection().getRangeAt(0).getBoundingClientRect();
        getSelection().removeAllRanges();
        return { x: r.left, y: r.top + r.height / 2, right: r.right, bottom: r.bottom };
      })()`,
    );
    await waitFor(async () => ['none', 'gone'].includes(await view()), { message: 'no dot' });
    const mouse = (type: string, x: number, y: number) =>
      h.input('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: 1,
      });
    // A little past the last letter, at the bottom of its line: where the dot shows up.
    const end = { x: text.right + 1, y: text.bottom - 2 };
    await mouse('mousePressed', text.x + 1, text.y);
    await mouse('mouseMoved', (text.x + end.x) / 2, text.y);
    await mouse('mouseMoved', end.x, end.y);
    await mouse('mouseReleased', end.x, end.y);
    await waitFor(async () => (await view()) === 'dot', { message: 'the selection dot' });
    // Not one more move of the mouse.
    await waitFor(async () => (await view()) === 'card', { message: 'the card to open' });
    expect(await h.evaluate<string>('getSelection().toString()')).toContain('fishing boat');
    h.assertNoErrors();
  });

  it('shows no dot for target-language text or a text field', async () => {
    await h.openPage('e2e-article.html');
    // A dot that can disappear proves the checks ran: first a selection that gets one.
    await showDot('#intro', 'the fishing boats');
    await select('#chinese', '港口的清晨很安静，渔船在日出之前就已经出海了。');
    await waitFor(async () => (await view()) !== 'dot', {
      message: 'the dot to go away for target-language text',
    });

    // Text inside a text field: the selection must be real, so the editable check is what ran.
    await showDot('#intro', 'the harbour stays silent');
    const inField = await h.evaluate<boolean>(
      `(() => { const f = document.querySelector('#field'); f.focus(); f.setSelectionRange(0, f.value.length); return f.selectionStart !== f.selectionEnd; })()`,
    );
    expect(inField).toBe(true);
    await waitFor(async () => (await view()) !== 'dot', {
      message: 'the dot to go away for a text field',
    });

    // Same for a contenteditable block, whose page selection is non-empty.
    await h.evaluate(`document.activeElement?.blur()`);
    await showDot('#intro', 'the first bakery opens');
    await select('#editable', 'draft note about the quiet harbour');
    expect(await h.evaluate<string>(`getSelection().toString()`)).not.toBe('');
    await waitFor(async () => (await view()) !== 'dot', {
      message: 'the dot to go away for an editable block',
    });
    h.assertNoErrors();
  });
});

describe('term form', () => {
  const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  const ESCAPE = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  const TAB = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
  type Rect = { x: number; y: number; width: number; height: number };

  const key = (type: 'keyDown' | 'keyUp', params: Record<string, unknown>) =>
    h.input('Input.dispatchKeyEvent', { type, ...params });
  async function press(params: Record<string, unknown>, text?: string) {
    await key('keyDown', text ? { ...params, text } : params);
    await key('keyUp', params);
  }
  /** Real key presses, one per character. */
  async function typeKeys(text: string) {
    for (const char of text) await press({ key: char }, char);
  }
  const terms = () =>
    h.sw<Record<string, unknown>[]>(
      `chrome.storage.local.get('glossary').then((all) => all.glossary?.entries ?? [])`,
    );
  /** A part of the card once it stopped moving, undefined while it is not shown. */
  async function rectOf(part: string): Promise<Rect | undefined> {
    const read = () =>
      h.shadow<Rect | null>(
        HOST,
        `(root) => {
          const r = root.querySelector(${JSON.stringify(part)})?.getBoundingClientRect();
          return r?.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
        }`,
      );
    const before = await read();
    await new Promise((done) => setTimeout(done, 100));
    const after = await read();
    return after && JSON.stringify(before) === JSON.stringify(after) ? after : undefined;
  }
  /** A trusted click in the middle of a part of the card. */
  async function clickPart(part: string) {
    const { x, y, width, height } = await waitFor(() => rectOf(part), {
      message: `${part} to be there and at rest`,
    });
    await h.trustedClick({ x: x + width / 2, y: y + height / 2 });
  }
  /** The id of the card's focused element ('g': the translation field); '' without one. */
  const focused = () => h.shadow<string>(HOST, `(root) => root.activeElement?.id ?? ''`);
  const formOpen = () => h.shadow<boolean>(HOST, `(root) => !!root.querySelector('.fo')`);
  const value = (id: string) =>
    h.shadow<string>(HOST, `(root) => root.getElementById('${id}').value`);
  const isAdded = () =>
    h.shadow<boolean>(HOST, `(root) => root.querySelector('.dn')?.hidden === false`);
  async function openForm(selector: string, phrase: string) {
    await openCard(selector, phrase);
    await clickPart('[data-act="term"]');
    await waitFor(async () => (await focused()) === 'g', {
      message: 'the caret in the translation field',
    });
  }

  beforeEach(async () => {
    await h.sw(`chrome.storage.local.remove('glossary')`);
    await h.setViewport(1280, 800);
    await h.openPage('e2e-article.html');
  });
  afterEach(() => h.clearViewport());

  it('saves a term from the keyboard, and translates again with it', async () => {
    await openForm('#intro', 'the fishing boats leave before sunrise');
    // The whole sentence is cut down to the term, then on to its translation.
    await clickPart('#s');
    expect(await focused()).toBe('s');
    await press({ key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await typeKeys('fishing boats');
    await press(TAB);
    expect(await focused()).toBe('g');
    await h.input('Input.insertText', { text: '渔船队' });
    const { count } = h.google;
    await press(ENTER, '\r');
    await waitFor(isAdded, { message: 'the added row' });
    expect(await formOpen()).toBe(false);
    expect(await terms()).toEqual([
      {
        id: expect.stringMatching(/^term-[a-z0-9]{8}$/),
        source: 'fishing boats',
        target: '渔船队',
        lang: 'zh-CN',
        caseSensitive: false,
      },
    ]);
    // Saving translates nothing.
    expect(h.google.count).toBe(count);
    expect(await cardText('.tw')).toContain('FISHING BOATS');
    await clickPart('.dn .bt');
    await waitFor(async () => (await cardText('.tw')).includes('渔船队'), {
      message: 'the translation with the term',
    });
    expect(await isAdded()).toBe(false);
    h.assertNoErrors();
  });

  it('Tab goes round inside it, buttons included', async () => {
    await openForm('#word', 'serendipity');
    const at = () =>
      h.shadow<string>(
        HOST,
        `(root) => root.activeElement?.id || root.activeElement?.textContent || root.activeElement?.type || ''`,
      );
    const seen: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      await press(TAB);
      seen.push(await at());
    }
    expect(seen).toEqual(['checkbox', 'Cancel', 'Save', 's', 'g']);
    await press(ENTER, '\r');
    await waitFor(isAdded, { message: 'the added row' });
    expect(await terms()).toMatchObject([{ source: 'serendipity', target: '', lang: '' }]);
    h.assertNoErrors();
  });

  it('stays with what is typed through a press in the page and scrolling', async () => {
    await openForm('#intro', 'the harbour stays silent');
    await typeKeys('abc');
    const empty = { x: 1200, y: 780 };
    await h.trustedClick(empty);
    expect(await h.evaluate<string>(`document.activeElement.nodeName`)).toBe('BODY');
    await h.input('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      ...empty,
      deltaX: 0,
      deltaY: 1200,
    });
    await waitFor(() => h.evaluate(`scrollY > 1000`), { message: 'the page to scroll' });
    expect(await formOpen()).toBe(true);
    expect(await value('g')).toBe('abc');
    // A click in the field, past its text: the caret goes to the end.
    await clickPart('#g');
    expect(await focused()).toBe('g');
    await typeKeys('de');
    expect(await value('g')).toBe('abcde');
    await press(ESCAPE);
    expect(await formOpen()).toBe(false);
    // The selection is far off the screen: the card is still there all the same.
    expect(await view()).toBe('card');
    await press(ESCAPE);
    await waitFor(async () => (await view()) !== 'card', { message: 'the card to close' });
    expect(await terms()).toEqual([]);
    h.assertNoErrors();
  });

  it('leaves Enter and Esc to an input method in the middle of a word', async () => {
    await openForm('#word', 'serendipity');
    const compose = (text: string) =>
      h.input('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await compose('yiwai');
    expect(await value('g')).toBe('yiwai');
    await press(ENTER, '\r');
    await press(ESCAPE);
    expect(await formOpen()).toBe(true);
    expect(await isAdded()).toBe(false);
    expect(await terms()).toEqual([]);
    // The word is picked: Enter is the form's again.
    await compose('yiwai');
    await h.input('Input.insertText', { text: '意外' });
    expect(await value('g')).toBe('意外');
    await press(ENTER, '\r');
    await waitFor(isAdded, { message: 'the added row' });
    expect(await terms()).toMatchObject([{ source: 'serendipity', target: '意外' }]);
    h.assertNoErrors();
  });

  it('lets the page hear nothing of its keys, nor press the button that had the focus', async () => {
    await h.evaluate(`(() => {
      const button = document.createElement('button');
      button.id = 'e2e-button';
      button.textContent = 'press';
      document.querySelector('#article').prepend(button);
      window.__keys = [];
      window.__presses = 0;
      button.addEventListener('click', () => { window.__presses += 1; });
      for (const type of ['keydown', 'keypress', 'keyup', 'input']) {
        document.addEventListener(type, (event) => window.__keys.push(type + ' ' + event.key));
      }
      button.focus();
    })()`);
    const pageFocus = () => h.evaluate<string>(`document.activeElement.id`);
    const heard = () => h.evaluate<string[]>(`window.__keys`);
    await openForm('#intro', 'the first bakery opens');
    await typeKeys('bak');
    await key('keyDown', { ...ENTER, text: '\r' });
    await waitFor(isAdded, { message: 'the added row' });
    // Still held: the focus is back on the page's button.
    expect(await pageFocus()).toBe('e2e-button');
    for (let i = 0; i < 3; i += 1) {
      await key('keyDown', { ...ENTER, text: '\r', autoRepeat: true });
    }
    await key('keyUp', ENTER);
    expect(await h.evaluate<string>(`getSelection().toString()`)).toBe('the first bakery opens');

    await clickPart('[data-act="term"]');
    await waitFor(async () => (await focused()) === 'g', { message: 'the form again' });
    await press(ESCAPE);
    expect(await formOpen()).toBe(false);
    expect(await pageFocus()).toBe('e2e-button');
    expect(await heard()).toEqual([]);
    expect(await h.evaluate<number>(`window.__presses`)).toBe(0);
    // The page does hear its own keys, and the button does work.
    await press(ENTER, '\r');
    expect(await heard()).toContain('keydown Enter');
    expect(await h.evaluate<number>(`window.__presses`)).toBe(1);
    h.assertNoErrors();
  });

  it('shows all of itself where only the translation had room below the selection', async () => {
    const height = 420;
    await h.setViewport(1280, height);
    // The card opens under the text, 190px above the edge; the form is taller than that.
    await h.evaluate(
      `scrollTo(0, document.querySelector('#word').getBoundingClientRect().bottom + scrollY - ${height - 190})`,
    );
    // Two words: room is kept below for the senses of one.
    await openCard('#word', 'pure serendipity');
    const card = await waitFor(() => rectOf('.cn'), { message: 'the card at rest' });
    expect(card.y).toBeGreaterThan(height - 200);
    await clickPart('[data-act="term"]');
    const save = '.ff .ba';
    // Not merely at rest: on a busy machine it may not have started to move yet.
    await waitFor(
      async () => {
        const rect = await rectOf('.fo');
        return rect && rect.y + rect.height <= height - 8 && rect;
      },
      { message: 'the whole form in the viewport' },
    );
    // It may still be on the last pixels of the way: what is read first has stopped by the second.
    const button = await waitFor(() => rectOf(save), { message: 'the button at rest' });
    const form = await waitFor(() => rectOf('.fo'), { message: 'the form at rest' });
    expect(button.y + button.height).toBeLessThanOrEqual(form.y + form.height);
    expect(form.y).toBeLessThan(card.y);
    expect(form.height).toBeGreaterThan(200);
    await clickPart(save);
    await waitFor(isAdded, { message: 'the added row' });
    expect(await terms()).toHaveLength(1);
    h.assertNoErrors();
  });

  it('says so when the term is already there, and opens the glossary beside it', async () => {
    const options = await h.extPage('options.html');
    try {
      const entry = { source: 'Serendipity', target: '', lang: '', caseSensitive: false };
      expect(await options.send('glossary.change', { type: 'add', entry })).toMatchObject({
        ok: true,
      });
    } finally {
      await options.close();
    }
    await openForm('#word', 'serendipity');
    await typeKeys('luck');
    await clickPart('.ff .ba');
    await waitFor(
      async () =>
        (await cardText('.fm [role="alert"]')).includes(
          'A term with the same source already exists.',
        ),
      { message: 'the refusal' },
    );
    await clickPart('.lk');
    const glossary = await h.waitForExtPage('options.html#glossary');
    await waitFor(() => glossary.evaluate(`document.body.innerText.includes('Serendipity')`), {
      message: 'the glossary page with the term',
    });
    await glossary.close();
    expect(await formOpen()).toBe(true);
    expect(await value('g')).toBe('luck');
    expect(await terms()).toHaveLength(1);
    h.assertNoErrors();
  });
});
