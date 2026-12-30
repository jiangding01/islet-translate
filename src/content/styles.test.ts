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

it('sets a marked translation upright, except code and formulas', () => {
  const css = injectStyles(document).textContent ?? '';
  const rules = css.split('\n').filter((line) => line.includes('data-et-upright'));
  expect(rules).toHaveLength(1);
  const [selectors = '', body = ''] = (rules[0] ?? '').split(/(?=\{)/);
  expect(body).toBe('{font-style:normal!important}');
  expect(selectors).toMatch(/^et-tr\[data-et-upright\],et-tr\[data-et-upright\] :not\(/);
  // The same exception as below a one-line title. Its effect: display.e2e.test.ts, happy-dom
  // does not know a descendant selector in `:not`.
  const kept = (rule = '') => /:not\(.*\)(?=\{)/.exec(rule)?.[0];
  const wrapped = css.split('\n').find((line) => line.startsWith('et-tr[data-et-line] :not('));
  expect(kept(rules[0])).toContain('.katex');
  expect(kept(rules[0])).toBe(kept(wrapped));
});

it('spaces Chinese from letters and digits in translations into Chinese only', () => {
  const css = injectStyles(document).textContent ?? '';
  const rules = css.split('\n').filter((line) => line.includes('text-autospace'));
  expect(rules).toHaveLength(1);
  const [selectors = '', body = ''] = (rules[0] ?? '').split(/(?=\{)/);
  expect(body).toBe('{text-autospace:normal}');
  const matches = (attributes: string) => {
    document.body.innerHTML = `<et-tr ${attributes}></et-tr>`;
    return document.querySelector(selectors) !== null;
  };
  expect(matches('data-et-s="faded" lang="zh-CN"')).toBe(true);
  expect(matches('data-et-s="highlight" lang="zh-TW"')).toBe(true);
  for (const lang of ['ko', 'ja', 'en'])
    expect(matches(`data-et-s="faded" lang="${lang}"`)).toBe(false);
  // The failure note and the dot: `lang` is the interface language there.
  expect(matches('data-et-s="faded" data-et-state="error" lang="zh-CN"')).toBe(false);
  expect(matches('data-et-state="loading" lang="zh-CN"')).toBe(false);
});
