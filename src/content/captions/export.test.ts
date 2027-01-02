import { describe, expect, it } from 'vitest';
import { percentOf, toFileName, toMarkdown, toParagraph, toText } from './export';

const video = { id: 'AAAAAAAAAAA', title: 'A talk' };
const entries = [
  { start: 4200, text: 'Hello there.', translation: '你好。' },
  { start: 3_661_999, text: 'And why\nis that?' },
];
/** What becomes of `text` in the three places there are. */
const placed = (text: string) => {
  const lines = toMarkdown({ ...video, title: text }, [
    { start: 0, text, translation: text },
  ]).split('\n\n');
  return {
    heading: lines[0]?.replace('# ', ''),
    line: lines[2]?.replace(/^\[0:00\]\(\S+\) /, ''),
    quote: lines[3]?.replace('> ', '').trimEnd(),
  };
};
const everywhere = (text: string) => ({ heading: text, line: text, quote: text });

describe('as plain text', () => {
  it('has the time, the original and what there is of a translation', () => {
    expect(toText(entries, true, '已译 50%')).toBe(
      '0:04 Hello there.\n你好。\n\n1:01:01 And why is that?\n\n已译 50%',
    );
  });

  it('has the paragraphs of an article, and nothing else', () => {
    expect(
      toText(
        [
          { start: 0, text: '第一段。' },
          { start: 9000, text: '第二段。' },
        ],
        false,
      ),
    ).toBe('第一段。\n\n第二段。');
  });

  it('leaves the characters as they are', () => {
    const text = '*a* [b](https://c.d/e_f) 1. #';
    expect(toText([{ start: 0, text }], false)).toBe(text);
  });
});

describe('as Markdown', () => {
  it('has the title, the address, and a way back into the video from everything', () => {
    expect(toMarkdown(video, entries, '已译 50%')).toBe(`# A talk

<https://www.youtube.com/watch?v=AAAAAAAAAAA>

[0:04](https://www.youtube.com/watch?v=AAAAAAAAAAA&t=4s) Hello there.

> 你好。

[1:01:01](https://www.youtube.com/watch?v=AAAAAAAAAAA&t=3661s) And why is that?

已译 50%
`);
  });

  it.each([
    ['\\ ` * _ [ ] < > # ~ $ @', '\\\\ \\` \\* \\_ \\[ \\] \\< \\> \\# \\~ \\$ \\@'],
    // Links, in disguise or by themselves.
    ['[x](https://evil.com)', '\\[x\\](https\\://evil.com)'],
    ['https://x.com/a_b#c', 'https\\://x.com/a\\_b\\#c'],
    ['see WWW.a_b.com, _www.c.de', 'see WWW\\.a\\_b.com, \\_www\\.c.de'],
    ['me_x@foo.com', 'me\\_x\\@foo.com'],
    // Entities, but not every `&`.
    ['&lt;b&gt; &#35; R&D a & b;', '\\&lt;b\\&gt; &\\#35; R&D a & b;'],
    ['a==b ===', 'a\\=\\=b \\=\\=\\='],
    ['100% %%gone%%', '100% \\%\\%gone\\%\\%'],
  ])('takes %s for what it is', (text, escaped) => {
    expect(placed(text)).toEqual(everywhere(escaped));
  });

  it.each([
    ['- no list', '\\- no list'],
    ['+ no list', '\\+ no list'],
    ['= a = b', '\\= a = b'],
    ['== x ==', '\\=\\= x \\=\\='],
    ['2027. A year', '2027\\. A year'],
    ['3) no list', '3\\) no list'],
    ['3.5 - 1.2', '3\\.5 - 1.2'],
  ])('makes nothing of the beginning of %s', (text, escaped) => {
    expect(placed(text)).toEqual(everywhere(escaped));
  });

  it('keeps to one line, whatever an engine answers', () => {
    expect(placed(' a\r\n\n- b\u2028c\t ')).toEqual(everywhere('a - b c'));
  });
});

describe('a paragraph', () => {
  it('is spaced as in the panel', () => {
    expect(toParagraph(['一。\n', '《二》。', 'Three.', 'Four.', ' '])).toBe(
      '一。《二》。 Three. Four.',
    );
    // Put together before it is escaped: the backslash is no Chinese character.
    const text = toParagraph(['一。', '＊二。', '*三。']);
    expect(toMarkdown(video, [{ start: 0, text }])).toContain(' 一。＊二。 \\*三。\n');
  });
});

describe('how much there is', () => {
  it.each([
    [0, 10, undefined],
    [1, 500, 1],
    [4, 10, 40],
    [999, 1000, 99],
    [10, 10, undefined],
    [0, 0, undefined],
  ])('%i of %i: %s', (count, all, percent) => {
    expect(percentOf(count, all)).toBe(percent);
  });
});

describe('the name of the file', () => {
  it('says what it is, and is not cut within a character', () => {
    expect(toFileName(' A\n talk ', '文章')).toBe('A talk - 文章.md');
    expect(toFileName('😀'.repeat(100), '字幕')).toBe(`${'😀'.repeat(80)} - 字幕.md`);
  });
});
