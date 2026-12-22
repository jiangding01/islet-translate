import { describe, expect, it, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { inspectActivePage } from './inspect-page';

vi.mock('@/lib/messaging/protocol', () => ({
  sendMessage: vi.fn(() => Promise.reject(new Error('Receiving end does not exist'))),
}));

describe('inspectActivePage', () => {
  it('reports an unreachable content script as non-retryable (the user must reload the page)', async () => {
    const tab = { id: 1, url: 'https://example.com/' } as Browser.tabs.Tab;
    vi.spyOn(fakeBrowser.tabs, 'query').mockImplementation((() => Promise.resolve([tab])) as never);
    const result = await inspectActivePage();
    expect(result).toEqual({
      host: 'example.com',
      tabId: 1,
      origin: 'https://example.com',
      info: {
        ok: false,
        error: expect.objectContaining({ code: 'network/page-unreachable', retryable: false }),
      },
    });
  });

  it.each([
    ['https://chromewebstore.google.com/detail/x', true],
    ['https://chrome.google.com/webstore/category/extensions', true],
    ['https://chrome.google.com/intl/zh-CN/chrome/', false],
    ['https://chromewebstore.google.com.example.com/', false],
  ])('knows the pages no extension may touch: %s', async (url, blocked) => {
    const tab = { id: 3, url } as Browser.tabs.Tab;
    vi.spyOn(fakeBrowser.tabs, 'query').mockImplementation((() => Promise.resolve([tab])) as never);
    const { info } = await inspectActivePage();
    expect(info).toMatchObject({
      ok: false,
      error: { code: blocked ? 'validation/unsupported-page' : 'network/page-unreachable' },
    });
  });

  it('fails fast on browser pages without messaging them', async () => {
    const tab = { id: 2, url: 'chrome://extensions/' } as Browser.tabs.Tab;
    vi.spyOn(fakeBrowser.tabs, 'query').mockImplementation((() => Promise.resolve([tab])) as never);
    const result = await inspectActivePage();
    expect(result.host).toBe('extensions');
    expect(result.info).toMatchObject({
      ok: false,
      error: { code: 'validation/unsupported-page' },
    });
  });
});
