import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ExtPage, type Harness, launch, trackTests, waitFor } from './harness';

// The settings page where happy-dom cannot tell (batch E): what fits in the window, and what
// the browser does with the focus when the button that has it goes.

let h: Harness;
trackTests(() => h);
beforeAll(async () => {
  h = await launch({ ui: 'en' });
});
afterAll(async () => {
  await h?.close();
});

/** The last button shown with this text (a dialog and an open row come after the page's own). */
const button = (text: string) =>
  `[...document.querySelectorAll('button')].filter((b) => b.textContent === ${JSON.stringify(text)} && b.checkVisibility() && !b.closest('[inert]')).at(-1)`;
const row = (name: string) =>
  `[...document.querySelectorAll('button[aria-expanded]')].find((b) => b.textContent.includes(${JSON.stringify(name)}))`;
/** Pressed as a pointer does: the button has the focus when it acts. */
const press = async (page: ExtPage, target: string) => {
  await waitFor(() => page.evaluate<boolean>(`${target}?.disabled === false`), { message: target });
  await page.evaluate(`(() => { const b = ${target}; b.focus(); b.click(); })()`);
};
const focused = (page: ExtPage) =>
  page.evaluate<string>(
    `document.activeElement === document.body ? '(body)' : document.activeElement.textContent`,
  );

interface Layout {
  viewport: number;
  dialog: number;
  footer: number;
  bodyTop: number;
  bodyBottom: number;
  bodyHeight: number;
  scrollTop: number;
}
/** Where the open dialog and its parts end, once it has stopped growing. */
const measure = async (page: ExtPage) => {
  await waitFor(
    () =>
      page.evaluate<boolean>(
        `!!document.querySelector('dialog[open]') && document.querySelector('dialog[open]').getAnimations().length === 0`,
      ),
    { message: 'the dialog to open' },
  );
  return page.evaluate<Layout>(`(() => {
    const dialog = document.querySelector('dialog[open]');
    const footer = dialog.querySelector('footer');
    const body = footer.previousElementSibling;
    const box = body.getBoundingClientRect();
    return {
      viewport: innerHeight,
      dialog: dialog.getBoundingClientRect().bottom,
      footer: footer.getBoundingClientRect().bottom,
      bodyTop: box.top,
      bodyBottom: box.bottom,
      bodyHeight: box.height,
      scrollTop: body.scrollTop,
    };
  })()`);
};
const inDialog = (selector: string) =>
  `document.querySelector('dialog[open]').querySelector(${JSON.stringify(selector)})`;
const box = (page: ExtPage, target: string) =>
  page.evaluate<{ top: number; bottom: number }>(
    `(() => { const { top, bottom } = (${target}).getBoundingClientRect(); return { top, bottom }; })()`,
  );

async function pickCsv(page: ExtPage, csv: string) {
  await page.evaluate(`(() => {
    const input = document.querySelector('dialog[open] input[type="file"]');
    const data = new DataTransfer();
    data.items.add(new File([${JSON.stringify(csv)}], 'terms.csv', { type: 'text/csv' }));
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

describe('settings dialogs', () => {
  it('keeps the buttons of a long import in the window, and opens at the top again', async () => {
    const page = await h.extPage('options.html#glossary');
    await press(page, button('Import'));
    await measure(page);
    const bad = Array.from({ length: 60 }, (_, index) => `,bad ${index}`);
    await pickCsv(page, ['source,target', 'harbour,港口', ...bad].join('\n'));
    const submit = button('Import 1 term');
    await waitFor(() => page.evaluate<boolean>(`!!${submit}`), { message: 'the preview' });
    const long = await measure(page);
    expect(long.footer).toBeLessThanOrEqual(long.viewport);
    expect(long.dialog).toBeLessThanOrEqual(long.viewport);
    // Pressed where it is drawn: nothing covers it, nothing cuts it off.
    const hit = await page.evaluate<boolean>(`(() => {
      const button = ${submit};
      const { x, y, width, height } = button.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === button;
    })()`);
    expect(hit).toBe(true);

    const body = `document.querySelector('dialog[open] footer').previousElementSibling`;
    await page.evaluate(`${body}.scrollTop = 9999`);
    expect((await measure(page)).scrollTop).toBeGreaterThan(0);
    await page.evaluate(`${submit}.click()`);
    await waitFor(() => page.evaluate<boolean>(`!document.querySelector('dialog[open]')`), {
      message: 'the dialog to close after the import',
    });
    await press(page, button('Import'));
    expect((await measure(page)).scrollTop).toBe(0);
    await page.close();
    h.assertNoErrors();
  });

  it('shows the whole focus ring of the last field, and leaves room to type in a low window', async () => {
    const page = await h.extPage('options.html#services');
    await press(page, button('Add service'));
    const normal = await measure(page);
    // The model field has the focus; its ring is 3px wide.
    const model = `document.activeElement`;
    expect((await box(page, model)).bottom + 3).toBeLessThanOrEqual(normal.bodyBottom);
    await press(page, button('Cancel'));

    await page.evaluate(
      `chrome.windows.getCurrent().then((w) => chrome.windows.update(w.id, { height: 560 })).then(() => true)`,
    );
    await waitFor(() => page.evaluate<boolean>('innerHeight < 480'), { message: 'a low window' });
    await press(page, button('Add service'));
    const low = await measure(page);
    expect(low.footer).toBeLessThanOrEqual(low.viewport);
    expect(low.bodyHeight).toBeGreaterThan(200);
    const field = await box(page, model);
    expect(field.top).toBeGreaterThanOrEqual(low.bodyTop);
    expect(field.bottom).toBeLessThanOrEqual(low.bodyBottom);

    // The page keeps the closed dialog: no key stays in it.
    const key = inDialog('input[type="password"]');
    await page.evaluate(`(() => {
      const input = ${key};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'sk-e2e');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await press(page, button('Cancel'));
    await waitFor(
      () => page.evaluate<boolean>(`document.querySelector('input[type="password"]').value === ''`),
      { message: 'the key to be forgotten' },
    );
    await page.close();
    h.assertNoErrors();
  });
});

describe('settings page', () => {
  it('shows a key saved in another tab once this one is back', async () => {
    const page = await h.extPage('options.html#services');
    const status = () => page.evaluate<string>(`${row('OpenAI')}?.textContent ?? ''`);
    await waitFor(async () => (await status()).includes('Not set up'), { message: 'no key yet' });
    const other = await h.extPage('options.html#services');
    // Another tab of its window comes to the front, and goes once the key is saved.
    const front = await page.evaluate<number>(
      `chrome.tabs.create({ url: 'about:blank' }).then((tab) => tab.id)`,
    );
    await waitFor(() => page.evaluate<boolean>(`document.visibilityState === 'hidden'`), {
      message: 'the page to be hidden',
    });
    expect(
      await other.send('secrets.set', { provider: 'openai', key: 'sk-e2e-WXYZ' }),
    ).toMatchObject({ ok: true });
    await other.close();
    expect(await status()).toContain('Not set up');
    await page.evaluate(`chrome.tabs.remove(${front}).then(() => true)`);
    await waitFor(async () => (await status()).includes('WXYZ'), { message: 'the new key' });
    await page.send('secrets.set', { provider: 'openai', key: null });
    await page.close();
    h.assertNoErrors();
  });

  it('keeps the focus on the page through the deletion of a service', async () => {
    const page = await h.extPage('options.html#services');
    expect(
      await page.send('config.patch', [
        {
          path: 'customProviders',
          key: 'custom-aaaaaaaa',
          add: { name: 'Probe', baseURL: 'http://localhost:11434/v1', model: 'm' },
        },
      ]),
    ).toMatchObject({ ok: true });
    await press(page, row('Probe'));
    await press(page, button('Delete this service'));
    await waitFor(async () => (await focused(page)) === 'Cancel', { message: 'Cancel focused' });
    await press(page, button('Cancel'));
    await waitFor(async () => (await focused(page)) === 'Delete this service', {
      message: 'the delete button focused',
    });
    await press(page, button('Delete this service'));
    await press(page, button('Delete'));
    await waitFor(() => page.evaluate<boolean>(`!${row('Probe')}`), { message: 'the row to go' });
    await waitFor(async () => (await focused(page)) === 'Add service', {
      message: 'the add button focused',
    });
    await page.close();
    h.assertNoErrors();
  });
});
