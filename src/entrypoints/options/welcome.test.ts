// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { i18n } from '#i18n';
import { createDefaultConfig } from '@/lib/config/defaults';
import type { ConfigState } from '@/lib/config/store';
import type { ConfigV1 } from '@/lib/config/types';
import { describeError } from '@/lib/error-messages';
import { type AppError, appError, type Result } from '@/lib/errors';
import type { ProviderTestDraft, ProviderTestResult } from '@/lib/messaging/protocol';
import { SAMPLE_DRAFT, Welcome } from './Welcome';
import { WELCOME_SAMPLES } from './welcome-sample';

// The welcome page (M4-F), with config writes (`patch`), the sample request (`admin.test`)
// and the browser APIs it reads (commands, action, tabs) stubbed.

type Reply = Result<ProviderTestResult>;
const { patch, test, config } = vi.hoisted(() => ({
  patch: vi.fn(async (_changes: unknown[]): Promise<Result<null>> => ({ ok: true, data: null })),
  test: vi.fn(
    async (_draft: unknown): Promise<Result<ProviderTestResult>> => ({
      ok: true,
      data: { latencyMs: 5, text: 'T' },
    }),
  ),
  // The config as storage has it: `set` is a storage change reaching the page.
  config: {
    state: { status: 'loading' } as unknown,
    listeners: new Set<() => void>(),
    set(next: unknown) {
      this.state = next;
      for (const listener of this.listeners) listener();
    },
  },
}));
const SHORTCUTS = [
  { name: 'translate-page', shortcut: '⌃⇧A' },
  { name: 'translate-selection', shortcut: 'Alt+Shift+S' },
  { name: 'open-palette', shortcut: '⌃⇧K' },
];

vi.mock('@/lib/config/use-config', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    config.listeners.add(listener);
    return () => config.listeners.delete(listener);
  };
  return {
    useConfig: () => ({
      patch,
      reset: vi.fn(),
      state: useSyncExternalStore(subscribe, () => config.state),
    }),
  };
});
vi.mock('./hooks', () => ({ admin: { test } }));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement;

function ready(edit: (data: ConfigV1) => void = () => undefined): ConfigState {
  const data = createDefaultConfig('zh-CN');
  edit(data);
  return { status: 'ready', snapshot: { schemaVersion: 1, data } } as ConfigState;
}

async function render(state: ConfigState = ready()) {
  config.state = state;
  await act(async () => root?.render(createElement(Welcome)));
}

const withTarget = (target: string) =>
  ready((data) => {
    data.language.target = target as ConfigV1['language']['target'];
  });

/** A target the background saved, arriving as a storage change. */
async function saved(target: string) {
  await act(async () => config.set(withTarget(target)));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

async function click(element: Element | null | undefined) {
  if (!element) throw new Error('nothing to click');
  await act(async () => {
    (element as HTMLElement).click();
  });
}

const drafts = () => test.mock.calls.map(([draft]) => draft as ProviderTestDraft);
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((item) => item.textContent === text);
const trigger = () => host.querySelector<HTMLButtonElement>('#welcome-target');
const option = (label: string) =>
  [...host.querySelectorAll('[role="option"]')].find(
    (item) => item.querySelector('span[lang]')?.textContent === label,
  );
const source = () => host.querySelector('[aria-live="polite"]')?.previousElementSibling;
const live = () => host.querySelector('[aria-live="polite"]');
const translation = () => live()?.querySelector('[lang]');
const retry = () => button(i18n.t('options.welcome.retry'));
const pinHint = () =>
  [...host.querySelectorAll('p')].find((p) => p.textContent === i18n.t('options.welcome.pin'));

type SettingsListener = (change: { isOnToolbar?: boolean }) => void;
let settingsListeners: SettingsListener[];
const onUserSettingsChanged = {
  addListener: vi.fn((listener: SettingsListener) => void settingsListeners.push(listener)),
  removeListener: vi.fn((listener: SettingsListener) => {
    settingsListeners = settingsListeners.filter((item) => item !== listener);
  }),
};
const getAll = vi.fn<() => Promise<{ name: string; shortcut: string }[]>>();
const getUserSettings = vi.fn<() => Promise<{ isOnToolbar: boolean }>>();
const create = vi.fn(async (_props: unknown) => ({}));
const getCurrent = vi.fn<() => Promise<{ id?: number } | undefined>>();
const remove = vi.fn(async (_id: number) => {});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Reset, not clear: a once-implementation a failed test left behind must not leak. By
  // default a save works and reaches storage, as the background's would.
  patch.mockReset().mockImplementation(async (changes) => {
    const [change] = changes as { value: string }[];
    if (change) config.set(withTarget(change.value));
    return { ok: true, data: null };
  });
  test
    .mockReset()
    .mockImplementation(async () => ({ ok: true, data: { latencyMs: 5, text: 'T' } }));
  getAll.mockReset().mockImplementation(async () => SHORTCUTS);
  getUserSettings.mockReset().mockImplementation(async () => ({ isOnToolbar: true }));
  getCurrent.mockReset().mockImplementation(async () => ({ id: 7 }));
  create.mockClear();
  remove.mockClear();
  onUserSettingsChanged.addListener.mockClear();
  onUserSettingsChanged.removeListener.mockClear();
  settingsListeners = [];
  const stubs = fakeBrowser as unknown as Record<string, Record<string, unknown>>;
  Object.assign(stubs.commands ?? {}, { getAll });
  stubs.action = { ...stubs.action, getUserSettings, onUserSettingsChanged };
  Object.assign(stubs.tabs ?? {}, { create, getCurrent, remove });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Welcome: target language and sample', () => {
  it('starts on the saved target and translates the sample into it, with Google', async () => {
    await render(
      ready((data) => {
        data.language.target = 'ja';
        data.translation.engine = 'deepseek';
      }),
    );
    await flush();
    expect(trigger()?.textContent).toContain('日本語');
    // Google whatever the default engine: no key, no access request, no paid quota.
    expect(drafts()).toEqual([{ ...SAMPLE_DRAFT, sample: WELCOME_SAMPLES.en }]);
    expect(SAMPLE_DRAFT).toEqual({ engine: 'google', baseURL: '', model: '' });
    expect(source()?.textContent).toBe(WELCOME_SAMPLES.en);
    expect(source()?.getAttribute('lang')).toBe('en');
    // The translation carries the target's lang (Japanese glyph forms, not Chinese ones).
    expect(translation()?.textContent).toBe('T');
    expect(translation()?.getAttribute('lang')).toBe('ja');
  });

  it('sends the Chinese sample when English is the target', async () => {
    await render(
      ready((data) => {
        data.language.target = 'en';
      }),
    );
    await flush();
    expect(drafts().map((draft) => draft.sample)).toEqual([WELCOME_SAMPLES['zh-CN']]);
    expect(source()?.getAttribute('lang')).toBe('zh-CN');
  });

  it('saves a new target first and translates again only once it is saved', async () => {
    await render();
    await flush();
    const saving = deferred<Result<null>>();
    patch.mockImplementationOnce(() => saving.promise);
    await click(option('日本語'));
    expect(patch).toHaveBeenCalledWith([{ path: 'language.target', value: 'ja' }]);
    expect(test).toHaveBeenCalledTimes(1);
    await act(async () => saving.resolve({ ok: true, data: null }));
    await flush();
    // Translated into the saved target: once the change is in storage.
    expect(test).toHaveBeenCalledTimes(1);
    await saved('ja');
    await flush();
    expect(test).toHaveBeenCalledTimes(2);
    expect(drafts()[1]).toEqual({ ...SAMPLE_DRAFT, sample: WELCOME_SAMPLES.en });
    expect(translation()?.getAttribute('lang')).toBe('ja');
  });

  it('does not translate again when the save fails, and says so', async () => {
    await render();
    await flush();
    const error = appError('internal', 'internal/unexpected', 'write failed');
    patch.mockResolvedValueOnce({ ok: false, error });
    await click(option('日本語'));
    await flush();
    expect(test).toHaveBeenCalledTimes(1);
    const alert = [...host.querySelectorAll('[role="alert"]')].map((node) => node.textContent);
    expect(alert).toContain(describeError(error, i18n.t('errors.config.writeFailed')));
  });

  it('clears an earlier save error once a save succeeds', async () => {
    await render();
    await flush();
    const error = appError('internal', 'internal/unexpected', 'write failed');
    patch.mockResolvedValueOnce({ ok: false, error });
    await click(option('日本語'));
    await flush();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await click(option('한국어'));
    await flush();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(drafts().at(-1)).toEqual({ ...SAMPLE_DRAFT, sample: WELCOME_SAMPLES.en });
  });

  it('ignores an earlier save that fails after a later one succeeded', async () => {
    await render();
    await flush();
    const first = deferred<Result<null>>();
    patch.mockImplementationOnce(() => first.promise);
    await click(option('日本語'));
    await click(option('한국어'));
    await flush();
    const error = appError('internal', 'internal/unexpected', 'write failed');
    await act(async () => first.resolve({ ok: false, error }));
    await flush();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(test).toHaveBeenCalledTimes(2);
  });

  it('ends on the saved language when an earlier save lands late and the latest one fails', async () => {
    await render();
    await flush();
    const first = deferred<Result<null>>();
    const error = appError('internal', 'internal/unexpected', 'write failed');
    patch
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => ({ ok: false, error }));
    await click(option('日本語'));
    await click(option('한국어'));
    await flush();
    // The earlier save worked: storage now says ja, and its reply comes back last.
    await saved('ja');
    await act(async () => first.resolve({ ok: true, data: null }));
    await flush();
    expect(translation()?.getAttribute('lang')).toBe('ja');
    expect(drafts().at(-1)).toEqual({ ...SAMPLE_DRAFT, sample: WELCOME_SAMPLES.en });
  });

  it('neither translates again nor clears the latest error when an earlier save succeeds late', async () => {
    await render();
    await flush();
    const first = deferred<Result<null>>();
    const error = appError('internal', 'internal/unexpected', 'write failed');
    patch
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => ({ ok: false, error }));
    await click(option('日本語'));
    await click(option('한국어'));
    await flush();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await act(async () => first.resolve({ ok: true, data: null }));
    await flush();
    // The late reply decides nothing: the latest change's error stays, the card stays put.
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(test).toHaveBeenCalledTimes(1);
    expect(translation()?.getAttribute('lang')).toBe('zh-CN');
  });

  it('says so when the settings cannot be read, and sends nothing', async () => {
    const error = appError('internal', 'internal/unexpected', 'read failed');
    await render({ status: 'error', error } as ConfigState);
    await flush();
    const alerts = [...host.querySelectorAll('[role="alert"]')].map((node) => node.textContent);
    expect(alerts).toEqual([describeError(error, i18n.t('errors.config.readFailed'))]);
    expect(trigger()).toBeNull();
    expect(test).not.toHaveBeenCalled();
  });

  it('shows only the latest reply when an earlier one comes back later', async () => {
    const first = deferred<Reply>();
    const second = deferred<Reply>();
    test.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    await render();
    await flush();
    await click(option('日本語'));
    await flush();
    expect(test).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve({ ok: true, data: { latencyMs: 1, text: 'JA' } }));
    await act(async () => first.resolve({ ok: true, data: { latencyMs: 1, text: 'ZH' } }));
    await flush();
    expect(translation()?.textContent).toBe('JA');
    expect(translation()?.getAttribute('lang')).toBe('ja');
  });

  it('shows the reason and a retry on failure, never retrying by itself', async () => {
    const error: AppError = appError('network', 'network/fetch-failed', 'offline');
    test.mockResolvedValueOnce({ ok: false, error });
    // A fake clock from the start, moved a minute on: longer than any retry delay (the
    // scheduler's own retry is about a second, a test's deadline 30 s).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      await render();
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(test).toHaveBeenCalledTimes(1);
    const alerts = [...host.querySelectorAll('[role="alert"]')];
    expect(alerts.map((node) => node.textContent)).toEqual([
      describeError(error, i18n.t('errors.action.connectFailed')),
    ]);
    // The alert stands on its own, outside the polite live region.
    expect(alerts[0]?.closest('[aria-live]')).toBeNull();
    expect(retry()?.disabled).toBe(false);

    const again = deferred<Reply>();
    test.mockImplementationOnce(() => again.promise);
    await click(retry());
    expect(test).toHaveBeenCalledTimes(2);
    // While the request runs, there is no retry to press.
    expect(retry() === undefined || retry()?.disabled === true).toBe(true);
    expect(live()?.textContent).toContain(i18n.t('options.welcome.translating'));
    await act(async () => again.resolve({ ok: true, data: { latencyMs: 1, text: 'OK' } }));
    await flush();
    expect(translation()?.textContent).toBe('OK');
  });
});

describe('Welcome: shortcuts', () => {
  it('shows each key exactly as Chrome reports it', async () => {
    await render();
    await flush();
    const keys = [...host.querySelectorAll('kbd')].map((kbd) => kbd.textContent);
    expect(keys).toEqual(SHORTCUTS.map((command) => command.shortcut));
  });

  it('shows neither keys nor "未设置" while the keys load or when they cannot be read', async () => {
    const noKey = `${i18n.t('options.welcome.noShortcut')} · ${i18n.t('options.welcome.setShortcut')}`;
    const keyCells = () => [
      ...host.querySelectorAll('kbd'),
      ...[...host.querySelectorAll('button')].filter((item) => item.textContent === noKey),
    ];
    getAll.mockImplementationOnce(() => new Promise(() => {}));
    await render();
    await flush();
    expect(keyCells()).toHaveLength(0);
    act(() => root?.unmount());
    root = createRoot(host);

    getAll.mockRejectedValueOnce(new Error('no commands'));
    await render();
    await flush();
    expect(keyCells()).toHaveLength(0);
    // The three actions are still listed.
    expect(host.textContent).toContain(i18n.t('options.welcome.tipPalette'));
  });

  it('offers to set a shortcut where none is assigned', async () => {
    getAll.mockResolvedValueOnce([
      { name: 'translate-page', shortcut: '⌃⇧A' },
      { name: 'translate-selection', shortcut: '' },
      { name: 'open-palette', shortcut: '' },
    ]);
    await render();
    await flush();
    expect([...host.querySelectorAll('kbd')].map((kbd) => kbd.textContent)).toEqual(['⌃⇧A']);
    const label = `${i18n.t('options.welcome.noShortcut')} · ${i18n.t('options.welcome.setShortcut')}`;
    const links = [...host.querySelectorAll('button')].filter((item) => item.textContent === label);
    expect(links).toHaveLength(2);
    await click(links[0]);
    expect(create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
  });
});

describe('Welcome: pin to the toolbar', () => {
  it('says nothing when the button is already on the toolbar', async () => {
    await render();
    await flush();
    expect(pinHint()).toBeUndefined();
  });

  it('asks to pin when it is not, and stops asking once pinned', async () => {
    getUserSettings.mockResolvedValueOnce({ isOnToolbar: false });
    await render();
    await flush();
    expect(pinHint()).toBeDefined();
    await act(async () => {
      for (const listener of settingsListeners) listener({ isOnToolbar: true });
    });
    expect(pinHint()).toBeUndefined();
  });

  it('removes its listener when it goes away', async () => {
    await render();
    await flush();
    const [listener] = onUserSettingsChanged.addListener.mock.calls[0] ?? [];
    expect(listener).toBeTypeOf('function');
    act(() => root?.unmount());
    root = undefined;
    expect(onUserSettingsChanged.removeListener).toHaveBeenCalledWith(listener);
  });

  it('goes away quietly when removing its listener throws', async () => {
    await render();
    await flush();
    onUserSettingsChanged.removeListener.mockImplementationOnce(() => {
      throw new Error('extension context invalidated');
    });
    expect(() => act(() => root?.unmount())).not.toThrow();
    root = undefined;
  });

  it('says nothing when Chrome cannot tell', async () => {
    getUserSettings.mockRejectedValueOnce(new Error('not supported'));
    await render();
    await flush();
    expect(pinHint()).toBeUndefined();
  });

  it('says nothing, and goes away quietly, without the action API or when it throws', async () => {
    const stubs = fakeBrowser as unknown as Record<string, unknown>;
    stubs.action = undefined;
    await render();
    await flush();
    expect(pinHint()).toBeUndefined();
    expect(() => act(() => root?.unmount())).not.toThrow();

    stubs.action = {
      getUserSettings: () => {
        throw new Error('not supported');
      },
    };
    root = createRoot(host);
    await render();
    await flush();
    expect(pinHint()).toBeUndefined();
    expect(() => act(() => root?.unmount())).not.toThrow();
    root = undefined;
  });
});

describe('Welcome: leaving', () => {
  it('"开始使用" closes its own tab', async () => {
    await render();
    await click(button(i18n.t('options.welcome.start')));
    await flush();
    expect(remove).toHaveBeenCalledWith(7);
  });

  it('closes the window when its tab cannot be found', async () => {
    getCurrent.mockResolvedValueOnce(undefined);
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    await render();
    await click(button(i18n.t('options.welcome.start')));
    await flush();
    expect(remove).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('"更多设置" loads the general page in place, without the welcome query', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    await render();
    await click(button(i18n.t('options.welcome.more')));
    expect(replace).toHaveBeenCalledWith('options.html#general');
  });
});
