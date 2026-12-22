// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createDefaultConfig } from '@/lib/config/defaults';
import { appError, fail, ok } from '@/lib/errors';
import type { PageState } from '@/lib/messaging/protocol';
import { App } from './App';

const page: PageState = { phase: 'done', mode: 'bilingual', translated: 3, failed: 0 };
const answers = vi.hoisted(() => ({ setMode: undefined as unknown }));

vi.mock('@/lib/messaging/protocol', () => ({
  sendMessage: vi.fn((type: string) => {
    if (type === 'page.getState') return Promise.resolve(ok(page));
    if (type === 'page.setMode') return Promise.resolve(answers.setMode);
    if (type === 'page.getInfo') return Promise.resolve(ok({ language: 'en' }));
    return Promise.reject(new Error('Not in this test'));
  }),
}));
vi.mock('@/lib/config/use-config', () => ({
  useConfig: () => ({
    state: { status: 'ready', snapshot: { data: createDefaultConfig('zh-CN') } },
    patch: vi.fn(),
  }),
}));

let root: ReturnType<typeof createRoot> | undefined;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const tab = { id: 1, url: 'https://example.com/' } as Browser.tabs.Tab;
  const event = { addListener: vi.fn(), removeListener: vi.fn() };
  Object.assign(fakeBrowser.permissions, {
    onAdded: event,
    onRemoved: event,
    contains: () => Promise.resolve(true),
  });
  Object.assign(fakeBrowser.commands, { getAll: () => Promise.resolve([]) });
  vi.spyOn(fakeBrowser.tabs, 'query').mockImplementation((() => Promise.resolve([tab])) as never);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

/** Opens the panel on a translated page and picks the other mode; which one is on then? */
async function pickTranslationOnly(): Promise<boolean[]> {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root?.render(createElement(App)));
  const modes = () => [...host.querySelectorAll<HTMLInputElement>('input[name="page-mode"]')];
  expect(modes().map((input) => input.checked)).toEqual([true, false]);
  await act(async () => modes()[1]?.click());
  return modes().map((input) => input.checked);
}

it('moves to the picked mode', async () => {
  answers.setMode = ok({ ...page, mode: 'translation' });
  expect(await pickTranslationOnly()).toEqual([false, true]);
});

it('goes back to the mode the page is in when it could not be changed', async () => {
  answers.setMode = fail(appError('network', 'network/page-unreachable', 'x'));
  expect(await pickTranslationOnly()).toEqual([true, false]);
});
