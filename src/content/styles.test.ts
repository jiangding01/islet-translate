// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { injectStyles } from './styles';

it('hides an original only while its translation is there', () => {
  const css = injectStyles(document).textContent ?? '';
  const rules = css.split('\n').filter((line) => line.startsWith('[data-et-only]'));
  expect(rules.length).toBeGreaterThan(3);
  for (const rule of rules) expect(rule).toMatch(/^\[data-et-only\]\[data-et-only\]:has\(>et-tr\)/);
});

it('wraps below a title pinned to one line, and widens it only in translation-only', () => {
  const css = injectStyles(document).textContent ?? '';
  const rules = css.split('\n').filter((line) => line.includes('data-et-line'));
  expect(rules).toHaveLength(4);
  expect(rules.filter((rule) => rule.includes('text-wrap-mode:wrap'))).toHaveLength(2);
  const width = rules.filter((rule) => rule.includes('min-inline-size'));
  expect(width).toHaveLength(1);
  expect(width[0]).toMatch(/^:not\(\[data-et-only\]\)>et-tr/);
});
