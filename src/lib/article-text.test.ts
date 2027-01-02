import { describe, expect, it } from 'vitest';
import { hasRepeats, startsParagraph, withoutMark } from './article-text';

describe('the paragraph mark', () => {
  it('begins a paragraph at the start only, and is never text', () => {
    expect(['¶第二版', ' ¶ ¶ 第二版', '第¶二版', '第二版'].map(startsParagraph)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(['¶第二版', ' ¶ ¶ 第二版', '第¶二版', '¶'].map(withoutMark)).toEqual([
      '第二版',
      '第二版',
      '第二版',
      '',
    ]);
  });
});

describe('hasRepeats', () => {
  const same = '我们把两个版本摆在桌上。';

  it('sees two different sentences in a row with one translation, mark or not', () => {
    expect(hasRepeats(['a', 'b', 'c'], ['第一句', same, same])).toBe(true);
    expect(hasRepeats(['a', 'b'], [same, `¶ ${same}`])).toBe(true);
  });

  it('lets pass what is no trace of a shift', () => {
    // The speaker said it twice.
    expect(hasRepeats(['Go on.', 'go  on.'], [same, same])).toBe(false);
    // Too short to tell.
    expect(hasRepeats(['Yes.', 'Yeah.'], ['是的。', '是的。'])).toBe(false);
    // Not in a row, or with something missing in between.
    expect(hasRepeats(['a', 'b', 'c'], [same, '别的一句', same])).toBe(false);
    expect(hasRepeats(['a', 'b', 'c'], [same, undefined, same])).toBe(false);
    expect(hasRepeats(['a', 'b'], [undefined, undefined])).toBe(false);
  });
});
