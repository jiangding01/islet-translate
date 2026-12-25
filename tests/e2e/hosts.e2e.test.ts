import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { prepare } from './support';

// The hosts of our interface on a page that works against them (docs/plans/
// ui-host-shadow-leak.md): one that defines our element names first, to read or break what is
// inside, and pages whose own style rules happen to match a host.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
  await prepare(h, { clearCache: true });
});

afterAll(() => h?.close());

const TAGS = ['et-isle', 'et-redo', 'et-selection', 'et-palette', 'et-pick'];
const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };

/** The page defines every name of ours, each class with this body. */
const defineAll = (body: string) =>
  h.evaluate(`(() => {
    window.__internals = [];
    for (const tag of ${JSON.stringify(TAGS)}) {
      customElements.define(tag, class extends HTMLElement { ${body} });
    }
  })()`);

const addStyle = (css: string) =>
  h.evaluate(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
  })()`);

/** Whether the host shows with its root and its constructed style sheet (`<style>` is the fallback). */
async function expectShown(tag: string, part: string) {
  await waitFor(
    () =>
      h.shadow<boolean>(
        tag,
        `(root) => !!root.querySelector(${JSON.stringify(part)}) && root.host.checkVisibility()`,
      ),
    { message: `<${tag}> to show` },
  );
  expect(await h.shadow(tag, `(root) => [root.mode, root.adoptedStyleSheets.length]`), tag).toEqual(
    ['closed', 1],
  );
}

/** Opens the isle, the paragraph button, the card, the palette and the region picker in turn: each one shows. */
async function openEverything() {
  await h.tell('page.toggle');
  await expectShown('et-isle', '.r');
  const line = `document.querySelector('#intro et-tr:not([data-et-state])')`;
  await waitFor(() => h.evaluate(`!!${line}`), { message: 'the translation' });
  const at = await h.evaluate<{ x: number; y: number }>(
    `(({ x, y, height }) => ({ x: x + 30, y: y + height / 2 }))(${line}.getClientRects()[0])`,
  );
  for (const x of [at.x - 6, at.x]) {
    await h.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: at.y, button: 'none' });
  }
  await expectShown('et-redo', '.ag');
  await h.tell('selection.open', { selectionText: 'the quiet harbour', frameId: 1 });
  await expectShown('et-selection', '.r[data-view="card"]');
  await h.tell('palette.toggle');
  await expectShown('et-palette', '.o');
  await h.input('Input.insertText', { text: '/area' });
  await waitFor(
    async () =>
      // The page is translated, so the command on offer is the one that leaves an area out.
      (await h.shadow<string>(
        'et-palette',
        `(root) => root.querySelector('#o0 .tt')?.textContent`,
      )) === 'Select an area not to translate',
    { message: 'the region command to be the first match' },
  );
  await h.input('Input.dispatchKeyEvent', { type: 'keyDown', ...ENTER, text: '\r' });
  await h.input('Input.dispatchKeyEvent', { type: 'keyUp', ...ENTER });
  await expectShown('et-pick', '.hn:not([hidden])');
}

describe('interface hosts', () => {
  it('a page that defines our names first gets no shadow root, and everything still opens', async () => {
    await h.openPage('e2e-article.html');
    await defineAll(
      `constructor() { super(); window.__internals.push([this.localName, this.attachInternals()]); }`,
    );
    // Noted as they come: the card and the palette take their hosts away soon after closing.
    await h.evaluate(`(() => {
      window.__names = new Set();
      new MutationObserver((records) => {
        for (const node of records.flatMap((record) => [...record.addedNodes])) {
          if (node.localName?.startsWith('et-')) window.__names.add(node.localName);
        }
      }).observe(document, { childList: true, subtree: true });
    })()`);
    await openEverything();
    // The trap did run on every host, and holds nothing.
    expect(
      await h.evaluate(
        `window.__internals.map(([tag, internals]) => [tag, String(internals.shadowRoot)])`,
      ),
    ).toEqual(TAGS.map((tag) => [tag, 'null']));
    // Any other name is a new host: make it with createHost and add it above.
    expect(
      await h.evaluate<string[]>(`[...window.__names].filter((name) => name !== 'et-tr').sort()`),
    ).toEqual([...TAGS].sort());
    h.assertNoErrors();
  });

  it('a page that forbids our names a shadow root cannot keep the interface from opening', async () => {
    await h.openPage('e2e-article.html');
    await defineAll(`static disabledFeatures = ['shadow'];`);
    await openEverything();
    // The browser reports the page's own failed upgrades; nothing else may go wrong.
    const others = h.errors.filter((error) => !error.includes('disabled by disabledFeatures'));
    expect(others).toEqual([]);
    h.resetLogs();
  });

  it('a page that hides undefined elements does not hide the interface', async () => {
    await h.openPage('e2e-article.html');
    await addStyle(':not(:defined) { display: none }');
    await openEverything();
    h.assertNoErrors();
  });

  it('the text box bubble does not take the page’s rules for a div', async () => {
    await h.openPage('e2e-input.html');
    await addStyle(
      'div { background: rgb(255, 0, 0) !important; opacity: 0.5 !important; direction: rtl !important }',
    );
    await h.evaluate(`document.querySelector('#message').focus()`);
    await h.tell('input.translate', {});
    const host = 'html > div[data-et]';
    await waitFor(() => h.evaluate<boolean>(`!!document.querySelector('${host}')`), {
      message: 'the bubble',
    });
    expect(
      await h.evaluate(`(() => {
        const { backgroundColor, opacity, direction } = getComputedStyle(document.querySelector('${host}'));
        return { backgroundColor, opacity, direction };
      })()`),
    ).toEqual({ backgroundColor: 'rgba(0, 0, 0, 0)', opacity: '1', direction: 'ltr' });
    h.assertNoErrors();
  });
});
