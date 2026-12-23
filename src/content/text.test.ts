import { describe, expect, it } from 'vitest';
import { classifyText, MAX_UNIT_CHARS } from './text';

describe('classifyText', () => {
  it('tells prose, noise and oversized text apart', () => {
    expect(classifyText('Hello world', 11)).toBe('ok');
    expect(classifyText('https://example.com/a', 21)).toBe('noise');
    expect(classifyText('word '.repeat(1100), 5500)).toBe('long');
  });

  it('needs at least two letters', () => {
    expect(classifyText('ab', 2)).toBe('ok');
    expect(classifyText('a 1 2', 5)).toBe('noise');
    expect(classifyText('a', 1)).toBe('noise');
    expect(classifyText('', 0)).toBe('noise');
    expect(classifyText('   ', 3)).toBe('noise');
  });

  it('judges noise by the plain text and length by the sent text', () => {
    // Short sent text with a long plain text: the length is the sent one.
    expect(classifyText('word '.repeat(2000), 40)).toBe('ok');
    // Long sent text with a short plain text.
    expect(classifyText('Short plain text', MAX_UNIT_CHARS + 1)).toBe('long');
  });

  it('checks noise before length, so a huge URL or table is not "too long"', () => {
    expect(classifyText(`https://example.com/${'a'.repeat(6000)}`, 6020)).toBe('noise');
    expect(classifyText('1 '.repeat(3000), 6000)).toBe('noise');
  });

  it('is long only above the limit', () => {
    expect(classifyText('word', MAX_UNIT_CHARS)).toBe('ok');
    expect(classifyText('word', MAX_UNIT_CHARS + 1)).toBe('long');
  });

  it('skips the id of a commit, not a word spelled with the same letters', () => {
    for (const id of ['034c7fc', '6ab93284', '9bf54fbb0d5b51cafc6032c589d466df2a3f1021'])
      expect(classifyText(id, id.length), id).toBe('noise');
    for (const text of ['defaced', 'effaced', '3 faced', '034c7fc fixed it', 'b2b'])
      expect(classifyText(text, text.length), text).toBe('ok');
  });

  it('skips text that is only a file name or a path', () => {
    for (const name of [
      '.claude',
      '.gitignore',
      '.oxfmtrc.json',
      'biome.json',
      'README.zh-CN.md',
      'docs/dom-contract.md',
      'docs/.vitepress/config.ts',
      './src/main.ts',
      '/etc/nginx/nginx.conf',
      'app/(shop)/[id]/page.tsx',
    ]) {
      expect(classifyText(name, name.length), name).toBe('noise');
    }
    for (const prose of [
      'docs',
      'and/or',
      'TCP/IP',
      '...continued',
      '请查看docs/guide.md',
      'Read docs/guide.md first',
      'See docs/guide.md.',
    ]) {
      expect(classifyText(prose, prose.length), prose).toBe('ok');
    }
  });

  it('takes no time over a huge text that looks like a path', () => {
    const started = performance.now();
    for (const part of ['a/', 'a.', 'a', 'ab/cd+']) {
      classifyText(part.repeat(100_000), 100_000);
      classifyText(`.${part.repeat(100_000)}!`, 100_000);
    }
    // A few ms when linear; a pattern that backtracks takes many seconds.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('skips text that is only a date', () => {
    for (const date of [
      'Nov 09, 2026',
      'Sep 28, 2026',
      '28 September 2026',
      'Sept. 3',
      '2026-11-14',
    ]) {
      expect(classifyText(date, date.length)).toBe('noise');
    }
    for (const prose of [
      'May the best tool win',
      'March',
      'Published on Nov 9, 2026 by Addy',
      'Maybe 2',
      'Mark 2',
      'Octopus 8',
    ]) {
      expect(classifyText(prose, prose.length)).toBe('ok');
    }
  });
});
