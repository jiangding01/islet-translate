// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/lib/config/defaults';
import { type ConfigV1, MAX_CUSTOM_PROVIDERS } from '@/lib/config/types';
import { appError, fail, ok, type Result } from '@/lib/errors';
import { ServicesPage } from './ServicesPage';

// The services page: key statuses that follow what other pages saved (E4) and where the focus
// goes when the button that has it leaves (E7). Background messages are stubbed.

const { patch, sendMessage, grant } = vi.hoisted(() => ({
  patch: vi.fn(),
  sendMessage: vi.fn(),
  grant: { granted: true as boolean | undefined, request: vi.fn(async () => true) },
}));
vi.mock('@/lib/config/use-config', () => ({
  useConfig: () => ({ patch, reset: vi.fn(), state: { status: 'loading' } }),
}));
vi.mock('@/lib/messaging/protocol', () => ({ sendMessage }));
vi.mock('./local-packs', () => ({
  useLocalPacks: () => ({ packs: { supported: false, packs: {} }, rows: [], busy: false }),
}));
vi.mock('@/lib/host-permission', () => ({
  useHostPermission: (pattern?: string) => (pattern ? grant.granted : undefined),
  requestHostPermission: grant.request,
}));
vi.mock('./notice', () => ({ useNotice: () => ({ saved: vi.fn(), failed: vi.fn() }) }));

const CUSTOM = 'custom-aaaaaaaa';
const FAILED = fail(appError('internal', 'internal/unexpected', 'down'));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement;
/** What each background message answers; a test replaces what it needs. */
let replies: Record<string, (data: never) => Promise<Result<unknown>> | Result<unknown>>;

function configWith(custom = 1): ConfigV1 {
  const config = createDefaultConfig('zh-CN');
  for (let index = 0; index < custom; index += 1) {
    config.customProviders[`custom-aaaaaaa${'abcdefghij'[index]}`] = {
      name: `S${index}`,
      baseURL: 'https://llm.example.com/v1',
      model: 'q',
    };
  }
  return config;
}

async function render(config = configWith()) {
  await act(async () => root?.render(createElement(ServicesPage, { config })));
}

const row = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((item) =>
    item.textContent?.includes(name),
  ) as HTMLButtonElement;
/** Inside the open panel, or else anywhere outside the closed ones. */
const button = (text: string) =>
  [...host.querySelectorAll('button')].find(
    (item) => item.textContent === text && !item.closest('[inert]'),
  ) as HTMLButtonElement;
const cache = () => host.querySelector('section[aria-labelledby="cache-title"]') as HTMLElement;
const cacheButton = (text: string) =>
  [...cache().querySelectorAll('button')].find(
    (item) => item.textContent === text,
  ) as HTMLButtonElement;
const field = (id: string) =>
  [...host.querySelectorAll<HTMLInputElement>(`input[id$="${id}"]`)].find(
    (item) => !item.closest('[inert]'),
  ) as HTMLInputElement;

/** As a pointer or a key does: the button has the focus when it acts. */
async function press(element: HTMLElement) {
  await act(async () => {
    element.focus();
    element.click();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  replies = {
    'secrets.status': () => ok({}),
    'secrets.set': () => ok({ configured: false, last4: '' }),
    'cache.stats': () => ok({ count: 3, totalBytes: 300 }),
    'cache.clear': () => ok(null),
    'provider.test': () => ok({ latencyMs: 5, text: '你好' }),
  };
  sendMessage.mockReset();
  sendMessage.mockImplementation(async (type: string, data: never) => replies[type]?.(data));
  patch.mockReset();
  patch.mockResolvedValue(ok(null));
  grant.granted = true;
  grant.request.mockResolvedValue(true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('ServicesPage: key statuses', () => {
  const saved = (last4: string) => () => ok({ openai: { configured: true, last4 } });

  it('reads them again when the window or the tab is back', async () => {
    replies['secrets.status'] = saved('AAAA');
    await render();
    expect(row('OpenAI').textContent).toContain('AAAA');
    replies['secrets.status'] = saved('BBBB');
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(row('OpenAI').textContent).toContain('BBBB');
    replies['secrets.status'] = saved('CCCC');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(row('OpenAI').textContent).toContain('CCCC');
  });

  it('claims no missing key while they are unknown, and recovers', async () => {
    vi.useFakeTimers();
    replies['secrets.status'] = () => FAILED;
    await render();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(row('OpenAI').textContent).not.toContain('未配置');
    expect(row('S0').textContent).not.toContain('未填密钥');
    await press(row('OpenAI'));
    expect(button('测试连接').disabled).toBe(true);
    expect(host.textContent).not.toContain('填写 API Key 后可以测试');

    replies['secrets.status'] = () => ok({ openai: { configured: false, last4: '' } });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(row('OpenAI').textContent).toContain('未配置');
    expect(row('S0').textContent).toContain('未填密钥');
    expect(host.textContent).toContain('填写 API Key 后可以测试');
  });

  it('claims none either while the access is being checked, and still says what else is missing', async () => {
    grant.granted = undefined;
    replies['secrets.status'] = () => new Promise(() => undefined);
    const config = configWith(2);
    (config.customProviders['custom-aaaaaaab'] as { baseURL: string }).baseURL = 'nope';
    await render(config);
    expect(row('S0').textContent).not.toContain('未填密钥');
    expect(row('S1').textContent).toContain('地址');
  });
});

describe('ServicesPage: focus', () => {
  it('is left alone when the page opens', async () => {
    await render();
    expect(document.activeElement).toBe(document.body);
  });

  it('goes to Cancel when a deletion is asked for, and back when it is not wanted', async () => {
    await render();
    await press(row('S0'));
    await press(button('删除此服务'));
    expect(document.activeElement).toBe(button('取消'));
    await press(button('取消'));
    expect(document.activeElement).toBe(button('删除此服务'));
  });

  it('goes to the add button after a deletion', async () => {
    await render();
    await press(row('S0'));
    await press(button('删除此服务'));
    await press(button('删除'));
    expect(patch).toHaveBeenCalledWith([{ path: 'customProviders', key: CUSTOM, remove: true }]);
    await render(configWith(0));
    expect(document.activeElement).toBe(button('添加服务'));
  });

  it.each([
    ['before', true],
    ['after', false],
  ])(
    'goes to the section when the last service allowed is added, stored %s the reply',
    async (_, first) => {
      await render(configWith(MAX_CUSTOM_PROVIDERS - 1));
      await press(button('添加服务'));
      const dialog = host.querySelector('dialog') as HTMLDialogElement;
      const model = [...dialog.querySelectorAll('input')].at(-1) as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(model, 'm');
        model.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const full = configWith(MAX_CUSTOM_PROVIDERS);
      patch.mockImplementation(async () => {
        if (first) root?.render(createElement(ServicesPage, { config: full }));
        return ok(null);
      });
      await press(
        [...dialog.querySelectorAll('button')].find((b) => b.textContent === '添加') as HTMLElement,
      );
      if (!first) await render(full);
      expect(dialog.open).toBe(false);
      expect(button('添加服务').disabled).toBe(true);
      expect(document.activeElement).toBe(
        host.querySelector('section[aria-labelledby="engines-title"]'),
      );
    },
  );

  it('goes to the key field once the key is cleared, unless it has moved on', async () => {
    replies['secrets.status'] = () => ok({ openai: { configured: true, last4: 'AAAA' } });
    await render();
    await press(row('OpenAI'));
    replies['secrets.status'] = () => ok({ openai: { configured: false, last4: '' } });
    await press(button('清除'));
    expect(document.activeElement).toBe(field('-key'));

    replies['secrets.status'] = () => ok({ openai: { configured: true, last4: 'AAAA' } });
    await act(async () => window.dispatchEvent(new Event('focus')));
    let done: (result: Result<unknown>) => void = () => undefined;
    replies['secrets.set'] = () =>
      new Promise((resolve) => {
        done = resolve;
      });
    await press(button('清除'));
    await act(async () => field('-base').focus());
    await act(async () => done(ok({ configured: false, last4: '' })));
    expect(document.activeElement).toBe(field('-base'));
  });

  it('goes to the address once access to it is granted', async () => {
    grant.granted = false;
    await render();
    await press(row('S0'));
    grant.request.mockImplementation(async () => {
      grant.granted = true;
      return true;
    });
    await press(button('授权访问'));
    expect(document.activeElement).toBe(field('-base'));
    expect(patch).not.toHaveBeenCalled();
  });

  it('stays on the test button while it runs, which then ignores clicks', async () => {
    await render();
    await press(row('S0'));
    let done: (result: Result<unknown>) => void = () => undefined;
    replies['provider.test'] = () =>
      new Promise((resolve) => {
        done = resolve;
      });
    const test = button('测试连接');
    await press(test);
    expect(test.disabled).toBe(false);
    expect(test.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(test);
    await press(test);
    expect(sendMessage.mock.calls.filter(([type]) => type === 'provider.test')).toHaveLength(1);
    await act(async () => done(ok({ latencyMs: 5, text: '你好' })));
    expect(test.getAttribute('aria-disabled')).not.toBe('true');
    expect(document.activeElement).toBe(test);
  });

  it('follows the cache confirmation: Cancel, the button again, then the section', async () => {
    await render();
    await press(cacheButton('清空'));
    expect(document.activeElement).toBe(cacheButton('取消'));
    await press(cacheButton('取消'));
    expect(document.activeElement).toBe(cacheButton('清空'));

    replies['cache.clear'] = () => FAILED;
    await press(cacheButton('清空'));
    await press(cacheButton('清空'));
    expect(document.activeElement).toBe(cacheButton('清空'));
    expect(cacheButton('取消')).toBeUndefined();

    replies['cache.clear'] = () => ok(null);
    await press(cacheButton('清空'));
    await press(cacheButton('清空'));
    expect(cacheButton('清空').disabled).toBe(true);
    expect(document.activeElement).toBe(cache());
  });

  it('does not take the focus back when the cache is cleared late', async () => {
    await render();
    await press(row('S0'));
    await press(cacheButton('清空'));
    let done: (result: Result<unknown>) => void = () => undefined;
    replies['cache.clear'] = () =>
      new Promise((resolve) => {
        done = resolve;
      });
    await press(cacheButton('清空'));
    await act(async () => field('-base').focus());
    await act(async () => done(ok(null)));
    expect(document.activeElement).toBe(field('-base'));
  });
});
