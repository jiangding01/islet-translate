// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/lib/config/defaults';
import { LANGUAGE_CODES, type LanguageCode } from '@/lib/languages';
import { GeneralPage } from './GeneralPage';

// The style preview of the general page: its samples follow the target language (E9).

vi.mock('@/lib/config/use-config', () => ({ useConfig: () => ({ patch: vi.fn() }) }));

let root: ReturnType<typeof createRoot> | undefined;

/** The distinct sources and translations drawn, as `lang: text`. */
function draw(target: LanguageCode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root?.render(createElement(GeneralPage, { config: createDefaultConfig(target) })));
  const translations = [...host.querySelectorAll('et-tr')];
  const line = (element: Element | null, text: string) =>
    `${element?.closest('[lang]')?.getAttribute('lang')}: ${text.trim()}`;
  return {
    sources: new Set(
      translations.map((item) =>
        line(item.parentElement, item.parentElement?.firstChild?.textContent ?? ''),
      ),
    ),
    translations: new Set(translations.map((item) => line(item, item.textContent ?? ''))),
  };
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('GeneralPage: the style preview', () => {
  it.each<[LanguageCode, string]>([
    ['zh-CN', '少，但更好。'],
    ['zh-TW', '少，但更好。'],
    ['ja', 'より少なく、しかしより良く。'],
    ['ko', '더 적게, 그러나 더 좋게.'],
  ])('translates the English sample into %s', (target, short) => {
    const { sources, translations } = draw(target);
    expect(sources).toContain('en: Less, but better.');
    expect(sources.size).toBe(2);
    expect(translations).toContain(`${target}: ${short}`);
    expect(translations.size).toBe(2);
  });

  it('translates a Chinese sample when the target is English', () => {
    const { sources, translations } = draw('en');
    expect(sources).toContain('zh-CN: 少，但更好。');
    expect(translations).toContain('en: Less, but better.');
  });

  it('has a sample of its own for every target language', () => {
    const long = LANGUAGE_CODES.map((code) => {
      const drawn = [...draw(code).translations];
      act(() => root?.unmount());
      document.body.innerHTML = '';
      return drawn.sort((a, b) => b.length - a.length)[0];
    });
    expect(new Set(long).size).toBe(LANGUAGE_CODES.length);
  });
});
