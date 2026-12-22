import { describe, expect, it, vi } from 'vitest';
import {
  createCaptionsHandlers,
  createConfigHandlers,
  createGlossaryHandlers,
  isExtensionPageSender,
} from './sender';

const ROOT = 'chrome-extension://abc/';

describe('isExtensionPageSender', () => {
  it('accepts pages of this extension only', () => {
    expect(isExtensionPageSender({ url: `${ROOT}options.html#/general` }, ROOT)).toBe(true);
    expect(isExtensionPageSender({ url: `${ROOT}popup.html` }, ROOT)).toBe(true);
    expect(isExtensionPageSender({ url: 'https://evil.example.com/page' }, ROOT)).toBe(false);
    expect(isExtensionPageSender({ url: 'chrome-extension://other/options.html' }, ROOT)).toBe(
      false,
    );
    expect(isExtensionPageSender({}, ROOT)).toBe(false);
    expect(isExtensionPageSender(undefined, ROOT)).toBe(false);
  });
});

describe('config handlers', () => {
  function setup() {
    const repo = {
      patch: vi.fn(async () => ({ data: 'patched' })),
      reset: vi.fn(async () => ({ data: 'reset' })),
    };
    const handlers = createConfigHandlers({ repo: repo as never, extensionRoot: ROOT });
    return { repo, handlers };
  }

  it('rejects config.patch and config.reset from a content script', async () => {
    const { repo, handlers } = setup();
    const sender = { url: 'https://evil.example.com/page' };
    for (const result of [
      await handlers['config.patch'](sender, []),
      await handlers['config.reset'](sender, undefined),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'validation/forbidden-sender' } });
    }
    expect(repo.patch).not.toHaveBeenCalled();
    expect(repo.reset).not.toHaveBeenCalled();
  });

  it('runs config.patch and config.reset for extension pages', async () => {
    const { repo, handlers } = setup();
    const sender = { url: `${ROOT}popup.html` };
    expect(await handlers['config.patch'](sender, [])).toEqual({
      ok: true,
      data: { data: 'patched' },
    });
    expect(await handlers['config.reset'](sender, undefined)).toEqual({
      ok: true,
      data: { data: 'reset' },
    });
    expect(repo.patch).toHaveBeenCalledWith([]);
  });
});

describe('captions.setEnabled (M5)', () => {
  const WATCH = { url: 'https://www.youtube.com/watch?v=x', tab: { id: 1 }, frameId: 0 };
  function setup() {
    const patch = vi.fn(async () => ({ data: 'the whole config' }));
    return {
      patch,
      set: createCaptionsHandlers({ repo: { patch } as never })['captions.setEnabled'],
    };
  }

  it('writes that one setting for a YouTube page, and tells it nothing', async () => {
    const { patch, set } = setup();
    expect(await set(WATCH, false)).toEqual({ ok: true, data: null });
    expect(patch.mock.calls).toEqual([[[{ path: 'captions.enabled', value: false }]]]);
  });

  it.each([
    ['another site', { ...WATCH, url: 'https://evil.example.com/' }],
    ['a look-alike host', { ...WATCH, url: 'https://www.youtube.com.evil.example/' }],
    ['another YouTube host', { ...WATCH, url: 'https://m.youtube.com/watch' }],
    ['plain http', { ...WATCH, url: 'http://www.youtube.com/watch' }],
    ['a frame', { ...WATCH, frameId: 3 }],
    ['no tab', { url: WATCH.url, frameId: 0 }],
    ['no sender', undefined],
  ])('refuses %s', async (_, sender) => {
    const { patch, set } = setup();
    expect(await set(sender, true)).toMatchObject({
      ok: false,
      error: { code: 'validation/forbidden-sender' },
    });
    expect(patch).not.toHaveBeenCalled();
  });

  it('refuses anything but a boolean', async () => {
    const { patch, set } = setup();
    for (const value of [undefined, null, 'true', 1, [{ path: 'language.target', value: 'en' }]]) {
      expect(await set(WATCH, value)).toMatchObject({
        ok: false,
        error: { code: 'validation/invalid-payload' },
      });
    }
    expect(patch).not.toHaveBeenCalled();
  });
});

describe('glossary handlers (M4-C)', () => {
  it('accepts glossary.change from extension pages only', async () => {
    const repo = { change: vi.fn(async () => []) };
    const handlers = createGlossaryHandlers({ repo, extensionRoot: ROOT });
    const change = { type: 'remove' as const, id: 'term-aaaaaaaa' };
    expect(
      await handlers['glossary.change']({ url: 'https://evil.example.com/' }, change),
    ).toMatchObject({
      ok: false,
      error: { code: 'validation/forbidden-sender' },
    });
    expect(repo.change).not.toHaveBeenCalled();
    expect(await handlers['glossary.change']({ url: `${ROOT}options.html` }, change)).toEqual({
      ok: true,
      data: [],
    });
    expect(repo.change).toHaveBeenCalledWith(change);
  });
});
