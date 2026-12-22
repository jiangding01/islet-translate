import { describe, expect, it } from 'vitest';
import { MAX_SEGMENTS, parseCaptions } from './parse';
import { sentenceAt, toSentences } from './sentences';
import { joinText, textWidth } from './text';

const event = (tStartMs: unknown, dDurationMs: unknown, ...texts: string[]) => ({
  tStartMs,
  dDurationMs,
  segs: texts.map((utf8) => ({ utf8 })),
});
const parse = (...events: unknown[]) => parseCaptions(JSON.stringify({ events }));

describe('parseCaptions', () => {
  it('makes one line of each caption', () => {
    expect(
      parse(
        event(0, 1000, 'made this\non ', 'my phone'),
        event(2000, 500, '今天\n很好'),
        event(3000, 500, '안녕\n하세요'),
      ),
    ).toEqual([
      { start: 0, end: 1000, text: 'made this on my phone' },
      { start: 2000, end: 2500, text: '今天很好' },
      { start: 3000, end: 3500, text: '안녕 하세요' },
    ]);
  });

  it('puts captions in time order and joins those that start together', () => {
    expect(parse(event(5000, 1000, 'late'), event(0, 1000, 'one'), event(0, 3000, 'two'))).toEqual([
      { start: 0, end: 3000, text: 'one two' },
      { start: 5000, end: 6000, text: 'late' },
    ]);
  });

  it('ends a caption without a duration at the next one, and the last after 5 s', () => {
    expect(parse(event(0, undefined, 'a'), event(900, 0, 'b'))).toEqual([
      { start: 0, end: 900, text: 'a' },
      { start: 900, end: 5900, text: 'b' },
    ]);
  });

  it('takes a hundred thousand lines at once in its stride', () => {
    // Quadratic joining took 14 s and 44 s here (security review, round 1).
    const started = performance.now();
    const [one] = parse(event(0, 1000, 'é—\n'.repeat(200_000)));
    expect(one?.text).toHaveLength(599_999);
    const text = '字'.repeat(40);
    const together = parse(...Array.from({ length: MAX_SEGMENTS }, () => event(0, 1000, text)));
    expect(together[0]?.text).toHaveLength(40 * MAX_SEGMENTS);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('skips what is empty or malformed', () => {
    expect(
      parse(
        null,
        3,
        { tStartMs: 0 },
        event(0, 10, ' \n '),
        event(0, 10, '\u200b'),
        event(-1, 10, 'x'),
        event('0', 10, 'x'),
        event(null, 10, 'x'),
        { tStartMs: 1, dDurationMs: 2, segs: [null, {}, { utf8: 3 }] },
      ),
    ).toEqual([]);
    for (const body of ['', 'x', 'null', '[]', '{}', '{"events":{}}']) {
      expect(parseCaptions(body)).toEqual([]);
    }
    const many = Array.from({ length: MAX_SEGMENTS + 1 }, () => 0);
    expect(parse(...many.slice(0, 10))).toEqual([]);
    expect(parseCaptions(JSON.stringify({ events: many }))).toEqual([]);
  });
});

/** Captions of one second each, back to back. */
const lines = (...texts: string[]) =>
  texts.map((text, index) => ({ start: index * 1000, end: (index + 1) * 1000, text }));
const texts = (...segments: Parameters<typeof toSentences>[0]) =>
  toSentences(segments).map(({ text }) => text);

describe('toSentences', () => {
  it('joins the lines of a sentence and ends at its full stop', () => {
    expect(toSentences(lines('This is', 'a sentence.', 'And another'))).toEqual([
      { start: 0, end: 2000, text: 'This is a sentence.', plain: false },
      { start: 2000, end: 3000, text: 'And another', plain: false },
    ]);
    expect(texts(...lines('He said "yes."', 'Then', '真的吗？」', '好'))).toEqual([
      'He said "yes."',
      'Then 真的吗？」',
      '好',
    ]);
  });

  it('breaks at a pause of more than half a second', () => {
    const at = (gap: number) =>
      texts({ start: 0, end: 1000, text: 'a' }, { start: 1000 + gap, end: 3000, text: 'b' });
    expect(at(500)).toEqual(['a b']);
    expect(at(501)).toEqual(['a', 'b']);
  });

  it('breaks where someone else speaks', () => {
    expect(texts(...lines('Hello', '- Hi', '>> Good', 'morning'))).toEqual([
      'Hello',
      '- Hi',
      '>> Good morning',
    ]);
  });

  it('keeps sounds apart, untranslated', () => {
    const marks = ['[Music]', '(laughs)', '♪ la la ♪', '（笑）', '♪'];
    const result = toSentences(lines('before', ...marks, 'after'));
    expect(result.map(({ text }) => text)).toEqual(['before', ...marks, 'after']);
    expect(result.map(({ plain }) => plain)).toEqual([false, true, true, true, true, true, false]);
    expect(toSentences(lines('[Bob] hello'))[0]?.plain).toBe(false);
  });

  it('breaks before a sentence gets too wide or too long, never inside a caption', () => {
    const wide = 'x'.repeat(41);
    expect(texts(...lines(wide, wide, wide))).toEqual([`${wide} ${wide}`, wide]);
    const chinese = '字'.repeat(21);
    expect(texts(...lines(chinese, chinese, chinese))).toEqual([chinese + chinese, chinese]);
    expect(texts(...lines('x'.repeat(300)))).toEqual(['x'.repeat(300)]);
    expect(texts(...lines(...'abcdefghij'))).toEqual(['a b c d e f g h', 'i j']);
  });

  it('never translates what is too long, or on show too briefly to be read', () => {
    const plain = (length: number, ms: number) =>
      toSentences([{ start: 0, end: ms, text: 'x'.repeat(length) }])[0]?.plain;
    expect([plain(500, 9000), plain(501, 9000)]).toEqual([false, true]);
    expect([plain(100, 1000), plain(101, 1000)]).toEqual([false, true]);
    // Cut short by the next one.
    const dense = toSentences([
      { start: 0, end: 9000, text: 'A whole sentence.' },
      { start: 70, end: 9000, text: 'Another.' },
    ]);
    expect(dense.map((sentence) => sentence.plain)).toEqual([true, false]);
  });

  it('ends a sentence before the next one starts', () => {
    expect(
      toSentences([
        { start: 0, end: 5000, text: 'One.' },
        { start: 3000, end: 6000, text: 'Two.' },
      ]).map(({ start, end }) => [start, end]),
    ).toEqual([
      [0, 3000],
      [3000, 6000],
    ]);
  });
});

describe('sentenceAt', () => {
  it('finds the last sentence that has started', () => {
    const sentences = toSentences(lines('One.', 'Two.', 'Three.'));
    const at = [-1, 0, 999, 1000, 2500, 99_999].map((time) => sentenceAt(sentences, time));
    expect(at).toEqual([-1, 0, 0, 1, 2, 2]);
    expect(sentenceAt([], 5)).toBe(-1);
  });
});

describe('text', () => {
  it('measures and joins', () => {
    expect([textWidth('abc'), textWidth('字a'), textWidth('한'), textWidth('𠮷')]).toEqual([
      3, 3, 2, 2,
    ]);
    const pieces = [
      ['a', 'b'],
      ['字', 'b'],
      ['字', '𠮷'],
      ['', 'b'],
      ['a', '', 'b', '字', '字'],
      [],
    ];
    expect(pieces.map(joinText)).toEqual(['a b', '字 b', '字𠮷', 'b', 'a b 字字', '']);
  });
});
