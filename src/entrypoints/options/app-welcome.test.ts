// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { i18n } from '#i18n';
import { createDefaultConfig } from '@/lib/config/defaults';
import { THEME_ATTRIBUTE } from '@/styles/theme';
import { App } from './App';

// The settings page shell around the welcome page (M4-F): `?welcome` shows it alone, with
// the theme applied; a load without the query (`options.html#general`) brings the sidebar
// and the title back. The pages themselves are stubbed.

const { state } = vi.hoisted(() => ({ state: { current: undefined as unknown } }));
vi.mock('@/lib/config/use-config', () => ({
  useConfig: () => ({ patch: vi.fn(), reset: vi.fn(), state: state.current }),
}));
vi.mock('./Welcome', () => ({
  Welcome: () => createElement('p', { id: 'welcome-stub' }),
}));
vi.mock('./GeneralPage', () => ({
  GeneralPage: () => createElement('p', { id: 'general-stub' }),
}));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement;

/** Sets what follows the path (`?welcome`, `#general`…), as a new load would see it. */
function setUrl(suffix: string) {
  history.replaceState(null, '', `${location.pathname}${suffix}`);
}

async function render() {
  await act(async () => root?.render(createElement(App)));
}

/** A new load of the page (the welcome page is left that way, not by a hash change). */
async function reload(suffix: string) {
  act(() => root?.unmount());
  root = createRoot(host);
  setUrl(suffix);
  await render();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const data = createDefaultConfig('zh-CN');
  data.ui.theme = 'dark';
  state.current = { status: 'ready', snapshot: { schemaVersion: 1, data } };
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
  document.title = '';
  // The sidebar footer shows the version.
  fakeBrowser.runtime.getManifest = () => ({ manifest_version: 3, name: 'x', version: '0.0.0' });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  setUrl('');
});

describe('App: the welcome page', () => {
  it('shows ?welcome alone, without the sidebar, in the configured theme', async () => {
    setUrl('?welcome');
    await render();
    expect(host.querySelector('#welcome-stub')).not.toBeNull();
    expect(host.querySelector('nav')).toBeNull();
    expect(host.querySelector('#general-stub')).toBeNull();
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('dark');
    expect(document.title).toBe(i18n.t('options.welcome.title'));
  });

  it('is the settings page again after a load without the query, title included', async () => {
    setUrl('?welcome');
    await render();
    await reload('#general');
    expect(host.querySelector('#welcome-stub')).toBeNull();
    expect(host.querySelector('nav')).not.toBeNull();
    expect(host.querySelector('#general-stub')).not.toBeNull();
    expect(document.title).toBe(i18n.t('options.title'));
  });

  it('never shows the welcome page for other addresses', async () => {
    // (Pages other than the general one need more browser stubs; pageFromHash has its own test.)
    for (const suffix of ['', '#general', '#welcome', '?welcome=1', '?other']) {
      await reload(suffix);
      expect(host.querySelector('#welcome-stub')).toBeNull();
      expect(host.querySelector('nav')).not.toBeNull();
      expect(document.title).toBe(i18n.t('options.title'));
    }
  });
});
