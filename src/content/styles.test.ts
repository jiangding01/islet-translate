// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { injectStyles } from './styles';

it('hides an original only while its translation is there', () => {
  const css = injectStyles(document).textContent ?? '';
  const rules = css.split('\n').filter((line) => line.startsWith('[data-et-only]'));
  expect(rules.length).toBeGreaterThan(3);
  for (const rule of rules) expect(rule).toMatch(/^\[data-et-only\]\[data-et-only\]:has\(>et-tr\)/);
});
