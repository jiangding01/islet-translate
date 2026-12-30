import { describe, expect, it } from 'vitest';
import { MAX_SEGMENTS, parseCaptions } from './parse';
import { partOf, type Sentence, sentenceAt, toSentences, toWhole } from './sentences';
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

  it('shows once what a file says twice at the same time', () => {
    const twice = [event(0, 2000, 'Hello\nthere.'), event(0, 3000, 'Hello there.')];
    expect(parse(...twice, event(3000, 1000, 'Next.'))).toEqual([
      { start: 0, end: 3000, text: 'Hello there.' },
      { start: 3000, end: 4000, text: 'Next.' },
    ]);
  });

  it('shows each line of rolling captions once', () => {
    const rolling = [
      event(0, 2000, 'one'),
      event(2000, 2000, 'one\ntwo'),
      event(4000, 2000, 'one\ntwo\nthree'),
      event(6000, 2000, 'two\nthree\nfour'),
      event(8000, 2000, 'four\nfour'),
      event(10_000, 2000, 'new\nlines'),
    ];
    expect(parse(...rolling).map(({ start, text }) => [start, text])).toEqual([
      [0, 'one'],
      [2000, 'two'],
      [4000, 'three'],
      [6000, 'four'],
      [8000, 'four'],
      [10_000, 'new lines'],
    ]);
  });

  it('shows a line once that rolls up and then stands alone, or comes twice', () => {
    const texts = ['one', 'one\ntwo', 'two', 'two\nthree', 'three', 'three\nfour'];
    const rolling = texts.map((text, i) => event(i * 1000, 1000, text));
    expect(parse(...rolling, event(5000, 1500, 'three\nfour'))).toEqual([
      { start: 0, end: 1000, text: 'one' },
      { start: 1000, end: 3000, text: 'two' },
      { start: 3000, end: 5000, text: 'three' },
      { start: 5000, end: 6500, text: 'four' },
    ]);
  });

  it('takes a line said again after a silence for a new one', () => {
    const rolling = ['a', 'a\nb', 'b\nc', 'c\nd', 'd\nThank you.'].map((text, i) =>
      event(i * 2000, 2000, text),
    );
    const again = [event(70_000, 2000, 'Thank you.'), event(80_000, 2000, 'Thank you.\nBye.')];
    expect(parse(...rolling, ...again).slice(-3)).toEqual([
      { start: 8000, end: 10_000, text: 'Thank you.' },
      { start: 70_000, end: 72_000, text: 'Thank you.' },
      { start: 80_000, end: 82_000, text: 'Thank you. Bye.' },
    ]);
  });

  it('keeps a refrain, however often it comes', () => {
    const verse = ['Let it go', "Let it go\nCan't hold it back", 'Let it go', 'Let it go'];
    const others = Array.from({ length: 9 }, (_, i) => `line ${i}`);
    const song = [1, 2, 3].flatMap((n) => [...others.map((text) => `${text} of ${n}`), ...verse]);
    expect(parse(...song.map((text, i) => event(i * 1000, 1000, text)))).toMatchObject(
      song.map((text) => ({ text: text.replace('\n', ' ') })),
    );
  });

  it('keeps a line that is sung twice', () => {
    const song = [
      event(0, 2000, 'Let it go,\nlet it go'),
      event(2000, 2000, "let it go\nCan't hold it back"),
      event(4000, 2000, 'I am one\nwith the wind'),
      event(6000, 2000, 'Here I stand\nand here I stay'),
    ];
    expect(parse(...song)[1]?.text).toBe("let it go Can't hold it back");
    // One caption of two lines, among captions of one.
    const lines = ['Let it go', "Let it go\nCan't hold it back", 'Let it go', 'Turn away'];
    expect(parse(...lines.map((text, i) => event(i * 1000, 1000, text)))).toMatchObject([
      { text: 'Let it go' },
      { text: "Let it go Can't hold it back" },
      { text: 'Let it go' },
      { text: 'Turn away' },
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
    const text = (index: number) => String(index).padStart(40, '字');
    const together = parse(
      ...Array.from({ length: MAX_SEGMENTS }, (_, index) => event(0, 1000, text(index))),
    );
    expect(together[0]?.text).toHaveLength(41 * MAX_SEGMENTS - 1);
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

/** An automatic caption: a line of words, each with its offset. */
const spoken = (tStartMs: number, dDurationMs: number, ...words: [string, number?][]) => ({
  tStartMs,
  dDurationMs,
  segs: words.map(([utf8, tOffsetMs]) => ({ utf8, ...(tOffsetMs && { tOffsetMs }) })),
});
const newline = (tStartMs: number) => ({ tStartMs, aAppend: 1, segs: [{ utf8: '\n' }] });
const parseWords = (...events: unknown[]) => parseCaptions(JSON.stringify({ events }), true);

describe('parseCaptions, automatic captions', () => {
  it('times every word, whatever the lines overlap', () => {
    expect(
      parseWords(
        { tStartMs: 0, dDurationMs: 90_000, id: 1 },
        spoken(100, 6000, ['the'], [' only', 240], [' one', 700]),
        newline(1500),
        spoken(1600, 4000, ['that'], [' can', 300]),
      ),
    ).toEqual([
      { start: 100, end: 1100, text: 'the' },
      { start: 340, end: 1340, text: 'only' },
      { start: 800, end: 1800, text: 'one' },
      { start: 1600, end: 2600, text: 'that' },
      { start: 1900, end: 2900, text: 'can' },
    ]);
  });

  /** One line, its pieces 100 ms apart. */
  const pieces = (...segs: string[]) =>
    parseWords(spoken(0, 9000, ...segs.map((utf8, i): [string, number] => [utf8, i * 100])));
  const wordsOf = (...segs: string[]) => pieces(...segs).map(({ text }) => text);

  it('keeps together what is one word, and a mark with what it follows', () => {
    expect(wordsOf('don', "'t", ' stop', ' ', 'now', '.')).toEqual(["don't", 'stop', 'now.']);
    expect(wordsOf('今日', 'は', '。', 'AI', 'です')).toEqual(['今日', 'は。', 'AIです']);
    expect(wordsOf('はい', '[音楽]', 'AI', '「です')).toEqual(['はい', '[音楽]', 'AI', '「です']);
  });

  it('never joins a word to the line before, whatever its own line begins with', () => {
    const line = spoken(9000, 1000, ['\u200b'], ['next', 300]);
    expect(parseWords(spoken(0, 1000, ['hello'], [' there', 300]), line)).toMatchObject([
      { text: 'hello' },
      { start: 300, end: 1300, text: 'there' },
      { start: 9300, end: 10_300, text: 'next' },
    ]);
  });

  it('ends what is written without spaces after its last piece, not its first', () => {
    expect(pieces('สวัสดี', 'ครับ', 'วันนี้')).toEqual([{ start: 0, end: 1200, text: 'สวัสดีครับวันนี้' }]);
  });

  it('puts words in time order, and takes a malformed offset for none', () => {
    expect(
      parseWords(spoken(5000, 1000, ['late']), {
        tStartMs: 0,
        segs: [{ utf8: 'one' }, { utf8: ' two', tOffsetMs: -5 }, { utf8: ' three', tOffsetMs: 9 }],
      }).map(({ start, text }) => [start, text]),
    ).toEqual([
      [0, 'one'],
      [0, 'two'],
      [9, 'three'],
      [5000, 'late'],
    ]);
  });

  it('takes a file without word times by the line, as YouTube translates them', () => {
    const events = [
      spoken(0, 6000, ['ありがとう'], ['ございます']),
      newline(3000),
      spoken(4000, 4000, ['今日は天気です']),
    ];
    expect(parseWords(...events)).toEqual([
      { start: 0, end: 6000, text: 'ありがとうございます' },
      { start: 4000, end: 8000, text: '今日は天気です' },
    ]);
  });

  it('counts words, not lines, against the limit, and is quick about it', () => {
    const started = performance.now();
    const line = (count: number) =>
      parseWords({
        tStartMs: 0,
        segs: Array.from({ length: count }, (_, i) => ({ utf8: 'é'.repeat(50), tOffsetMs: i })),
      });
    expect(line(MAX_SEGMENTS)).toHaveLength(1);
    expect(line(MAX_SEGMENTS + 1)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(3000);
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

  it('knows the ends of sentences in other scripts, and behind other quotes', () => {
    for (const [first, second] of [
      ['كيف حالك؟', 'أنا بخير'],
      ['یہ ایک جملہ ہے۔', 'یہ دوسرا ہے'],
      ['यह एक वाक्य है।', 'यह दूसरा है'],
      ['Он сказал: «Привет.»', 'Потом ушёл'],
      ['Il a dit : « Bonjour. »', 'Puis rien'],
      ['Er sagte: »Hallo.«', 'Dann ging er'],
      ['What⁉', 'Really'],
      ['Really‼', 'Yes'],
    ] as const) {
      expect(texts(...lines(first, second))).toEqual([first, second]);
    }
  });

  it('breaks at a pause of more than half a second', () => {
    const at = (gap: number) =>
      texts({ start: 0, end: 1000, text: 'a' }, { start: 1000 + gap, end: 3000, text: 'b' });
    expect(at(500)).toEqual(['a b']);
    expect(at(501)).toEqual(['a', 'b']);
  });

  it('waits for the longest of overlapping captions before it calls it a pause', () => {
    expect(
      texts(
        { start: 0, end: 4000, text: 'a' },
        { start: 1000, end: 2000, text: 'b' },
        { start: 4200, end: 5000, text: 'c' },
      ),
    ).toEqual(['a b c']);
  });

  it('breaks where someone else speaks', () => {
    expect(texts(...lines('Hello', '- Hi', '>> Good', 'morning'))).toEqual([
      'Hello',
      '- Hi',
      'Good morning',
    ]);
  });

  it('hides the marks of who speaks, which YouTube writes as arrows', () => {
    expect(texts(...lines('Really?', '>>', 'Yes. >> No way! >>> Why?', '>> [Music]'))).toEqual([
      'Really?',
      'Yes. No way! Why?',
      '[Music]',
    ]);
    expect(toSentences(lines('>> [Music]'))[0]?.plain).toBe(true);
    for (const code of ['type cat a >> b, then', 'a[0] >> 2'])
      expect(texts(...lines(code))).toEqual([code]);
    expect(
      texts(
        ...lines(
          'はい。>> いいえ',
          '«Oui.» >> Non',
          'Yes.>>No.  >> Oh',
          '>> >> Hi',
          'He said "no." >>',
        ),
      ),
    ).toEqual(['はい。いいえ «Oui.» Non Yes. No. Oh', 'Hi He said "no."']);
  });

  it('shows no arrows at the start of a line either, or of what is said at the same time', () => {
    const event = (tStartMs: number, utf8: string) => ({
      tStartMs,
      dDurationMs: 900,
      segs: [{ utf8 }],
    });
    const parse = (...events: unknown[]) =>
      toSentences(parseCaptions(JSON.stringify({ events }))).map(({ text }) => text);
    expect(parse(event(0, 'How are you\n>> Fine'), event(1000, '>> I think--\n>> No'))).toEqual([
      'How are you Fine',
      'I think-- No',
    ]);
    expect(parse(event(0, 'How are you'), event(0, '>> Fine'))).toEqual(['How are you Fine']);
    // Still the same lines to a file that rolls.
    expect(
      parse(
        ...['a', 'a\n>> b', '>> b\nc', 'c\n>> d', '>> d\ne'].map((text, i) =>
          event(i * 1000, text),
        ),
      ),
    ).toEqual(['a', 'b c', 'd e']);
  });

  it('starts a sentence where its words do, not its arrows', () => {
    const at = (start: number, text: string) => ({ start, end: start + 1000, text });
    expect(toSentences([at(0, 'Hi'), at(1000, '>>'), at(1400, 'Yes')])).toMatchObject([
      { start: 0, end: 1000, text: 'Hi' },
      { start: 1400, text: 'Yes' },
    ]);
    expect(toSentences([at(0, '>>'), at(1000, '>>')])).toEqual([]);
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

  it('never breaks a line at its commas: that is for automatic captions', () => {
    const line = 'x'.repeat(30);
    expect(texts(...lines(`${line},`, line, line))).toEqual([`${line}, ${line}`, line]);
  });

  it('takes a negative number for a number, not a speaker', () => {
    expect(texts(...lines('it was', '-5 degrees'))).toEqual(['it was -5 degrees']);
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

describe('toSentences, automatic captions', () => {
  /** Words `every` ms apart; a number instead of a word is a longer wait. */
  function said(text: string, every = 300) {
    let start = 0;
    const words = [];
    for (const word of text.split(' ')) {
      if (/^\d+$/.test(word)) start += Number(word);
      else {
        words.push({ start, end: start + 1000, text: word });
        start += every;
      }
    }
    return words;
  }
  const split = (text: string, every?: number) =>
    toSentences(said(text, every), true).map((sentence) => sentence.text);

  it('breaks at a pause between words', () => {
    expect(split('we start here 1200 and go on')).toEqual(['we start here and go on']);
    expect(split('we start here 1201 and go on')).toEqual(['we start here', 'and go on']);
  });

  it('breaks a long run after its last comma', () => {
    expect(
      split(
        'it was the first thing we ever saw, the second one came later, nobody knew and we never asked them',
        50,
      ),
    ).toEqual([
      'it was the first thing we ever saw, the second one came later,',
      'nobody knew and we never asked them',
    ]);
  });

  it('without a comma, before the last joining word', () => {
    expect(
      split(
        'this is the only sound that can start a war or say i love you and yet many people have the experience',
        50,
      ),
    ).toEqual([
      'this is the only sound that can start a war or say i love you',
      'and yet many people have the experience',
    ]);
  });

  it('without either, at the longest wait', () => {
    expect(
      split(
        'one two three four five six seven eight nine ten eleven 200 twelve thirteen fourteen fifteen sixteen',
        50,
      ),
    ).toEqual([
      'one two three four five six seven eight nine ten eleven',
      'twelve thirteen fourteen fifteen sixteen',
    ]);
  });

  it('never after a word that leads on to the next, however long the wait', () => {
    expect(
      split(
        'we found a way to make the results of this work open to the 200 people 100 who need them for their own work',
        50,
      ),
    ).toEqual([
      'we found a way to make the results of this work open to the people',
      'who need them for their own work',
    ]);
    // Nor before a joining word, where that would leave such a word behind.
    expect(
      split(
        'this is the only house on the whole street in which nobody 200 ever wanted to live for more than a year',
        50,
      ),
    ).toEqual([
      'this is the only house on the whole street in which nobody',
      'ever wanted to live for more than a year',
    ]);
    // Nor after a joining word, too early in the line to break before it.
    expect(
      split(
        'someone had to tell them about all because 200 nobody 100 else around here ever wanted to say one word',
        50,
      )[0],
    ).toBe('someone had to tell them about all because nobody');
  });

  it('leaves no short end behind: too little to translate alone', () => {
    expect(
      split(
        'no most of the things most of starting a startup here 70 this is an actually 100 interesting point.',
        50,
      ),
    ).toEqual([
      'no most of the things most of starting a startup here',
      'this is an actually interesting point.',
    ]);
    // Not even after a comma, or before a joining word.
    expect(
      split(
        'all of the people in here knew from the start 100 that they would never find a way back home, right?',
        50,
      ),
    ).toEqual([
      'all of the people in here knew from the start',
      'that they would never find a way back home, right?',
    ]);
    expect(
      split(
        'all of the people in here knew from the start 100 that they would never find a way back home and left.',
        50,
      ),
    ).toEqual([
      'all of the people in here knew from the start',
      'that they would never find a way back home and left.',
    ]);
    // With no other place in the second half, after the comma all the same.
    const line = `nobody there had ever seen ${'the '.repeat(11)}of it,`;
    expect(split(`${line} the best.`, 50)).toEqual([line, 'the best.']);
    // Three short words are not enough.
    expect(
      split(
        'all of the people in here knew from the start 100 that they would never find their own 200 way back home.',
        50,
      )[0],
    ).toBe('all of the people in here knew from the start');
    // Someone else speaks: what follows is not its end.
    expect(
      split(
        'all of the people in here knew from the start 100 that they would never find a way back 200 home then >> and so it went',
        50,
      ),
    ).toEqual([
      'all of the people in here knew from the start',
      'that they would never find a way back home then',
      'and so it went',
    ]);
  });

  it('counts what is left up to the end of the sentence, not beyond', () => {
    const start = 'all of the people in here knew from the start';
    const next = 'that they would never find a way back 200';
    const cut = (rest: string) => split(`${start} 100 ${next} ${rest}`, 50)[0];
    // Too little is left: cut at the start.
    expect(cut('home then. Nobody else had ever wanted to go')).toBe(start);
    expect(cut('home then [Music] nobody else had ever wanted to go')).toBe(start);
    expect(cut('home then 1600 nobody else had ever wanted to go')).toBe(start);
    // Enough is left: at the longest wait. An abbreviation ends nothing.
    const later = `${start} that they would never find a way back`;
    expect(cut('home then nobody else had ever wanted to go')).toBe(later);
    expect(cut('home Dr. Smith had ever wanted to go')).toBe(later);
  });

  it('not after an adverb, but after some words when a joining word follows', () => {
    expect(
      split(
        'all of the people in here knew that nobody 100 had ever seen anything like 200 the house on that street',
        50,
      )[0],
    ).toBe('all of the people in here knew that nobody');
    expect(
      split(
        'all of the people in here once knew that this was really 100 something nobody else would ever want to see again',
        200,
      ),
    ).toEqual([
      'all of the people in here once knew that this was really something nobody else',
      'would ever want to see again',
    ]);
    expect(
      split(
        'we have been told for years what the whole city really looked like because nobody ever went there on their own',
        250,
      ),
    ).toEqual([
      'we have been told for years what the whole city really looked like',
      'because nobody ever went there on their own',
    ]);
  });

  it('before a joining word, rather than after a comma close to the end', () => {
    expect(
      split(
        'the students definitely wanted even more and she was the first, right? Then we left.',
        700,
      ),
    ).toEqual([
      'the students definitely wanted even more',
      'and she was the first, right?',
      'Then we left.',
    ]);
  });

  it('after such a word all the same when there is no other', () => {
    const lines = split('the '.repeat(60).trim(), 50);
    expect(lines.join(' ')).toBe('the '.repeat(60).trim());
    expect(Math.max(...lines.map(textWidth))).toBeLessThanOrEqual(84);
  });

  it('with nothing to go by, as late as it can', () => {
    const [first] = split('word '.repeat(30).trim(), 50);
    expect(first).toHaveLength(84);
  });

  it('breaks again when what is left and a long line do not fit either', () => {
    const at = (start: number, text: string) => ({ start, end: start + 1000, text });
    const a = `${'a'.repeat(45)},`;
    const [b, c] = ['b'.repeat(35), 'c'.repeat(60)];
    expect(toSentences([at(0, a), at(900, b), at(1800, c)], true).map(({ text }) => text)).toEqual([
      a,
      b,
      c,
    ]);
  });

  it('knows abbreviations from the ends of sentences', () => {
    expect(
      split('I saw Dr. Smith and Mr. Jones in the U.S. at nine a.m. on Monday. Then we left.'),
    ).toEqual([
      'I saw Dr. Smith and Mr. Jones in the U.S. at nine a.m. on Monday.',
      'Then we left.',
    ]);
  });

  it('keeps very short sentences together, too short to be read alone', () => {
    expect(split('Yeah. Yeah. Okay. Sure. Now then', 210)).toEqual([
      'Yeah. Yeah. Okay. Sure.',
      'Now then',
    ]);
  });

  it('leaves no stray word before a pause', () => {
    // The limit of 7 s comes in the middle of the wait.
    expect(split('a b c d e f g h i j 1100 k l', 600)).toEqual(['a b c d e f g h i j', 'k l']);
  });

  it('only looks in the second half: the first is too short to stand alone', () => {
    const [first] = split(`yes, ${'word '.repeat(30).trim()}`, 50);
    expect(textWidth(first ?? '')).toBeGreaterThan(42);
  });

  it('never goes over the limits, and loses no word', () => {
    const text = Array.from({ length: 400 }, (_, i) => 'x'.repeat(1 + (i % 11))).join(' ');
    const sentences = toSentences(said(text, 170), true);
    expect(sentences.map((sentence) => sentence.text).join(' ')).toBe(text);
    for (const { text: line, start, end } of sentences) {
      expect(textWidth(line)).toBeLessThanOrEqual(84);
      expect(end - start).toBeLessThanOrEqual(8000);
    }
  });

  it('takes a word YouTube has masked for a word, not a sound', () => {
    const words = parseWords(
      spoken(0, 3000, ['what'], [' the', 300], [' [\u00a0__\u00a0]', 600], [' is', 900]),
    );
    expect(toSentences(words, true)).toMatchObject([
      { text: 'what the [\u00a0__\u00a0] is', plain: false },
    ]);
  });

  it('makes quick work of ten hours, and of words all at once', () => {
    const started = performance.now();
    const words = Array.from({ length: MAX_SEGMENTS }, (_, i) => ({
      start: i * 360,
      end: 0,
      text: 'word',
    }));
    expect(toSentences(words, true).length).toBeGreaterThan(1000);
    toSentences(
      words.map((word) => ({ ...word, start: 0, text: 'x' })),
      true,
    );
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('keeps sounds and speakers apart as in uploaded captions', () => {
    expect(split('hello there [Music] thank you >> yes')).toEqual([
      'hello there',
      '[Music]',
      'thank you',
      'yes',
    ]);
  });
});

describe('a sentence too long for one screen', () => {
  const wide = 'x'.repeat(50);
  /** Captions of 2 s each, `gap` ms apart. */
  const spaced = (gap: number, ...texts: string[]) =>
    texts.map((text, i) => ({ start: i * (2000 + gap), end: i * (2000 + gap) + 2000, text }));
  const joined = (...segments: Parameters<typeof toSentences>[0]) =>
    toSentences(segments).map((screen) => screen.joined);

  it('is marked where it goes on, and stays up until it does', () => {
    expect(toSentences(spaced(500, wide, wide, `${wide}.`, 'Next.'))).toEqual([
      { start: 0, end: 2500, text: wide, plain: false, joined: true },
      { start: 2500, end: 5000, text: wide, plain: false, joined: true },
      { start: 5000, end: 7000, text: `${wide}.`, plain: false },
      { start: 7500, end: 9500, text: 'Next.', plain: false },
    ]);
    // Too long, not too wide.
    expect(joined(...lines(...'abcdefghij'))).toEqual([true, undefined]);
  });

  it('is so in automatic captions, too', () => {
    const words = Array.from({ length: 40 }, (_, i) => ({
      start: i * 300,
      end: i * 300 + 1000,
      text: `word${i}`,
    }));
    const screens = toSentences(words, true);
    expect(screens.length).toBeGreaterThan(2);
    expect(screens.map((screen) => screen.joined)).toEqual([
      ...screens.slice(1).map(() => true),
      undefined,
    ]);
  });

  it('ends at a full stop, a pause, a sound, and where someone else speaks', () => {
    expect(joined(...lines(`${wide}.`, wide))).toEqual([undefined, undefined]);
    expect(joined(...spaced(501, wide, wide))).toEqual([undefined, undefined]);
    expect(joined(...lines(wide, '[Music]', wide))).toEqual([undefined, undefined, undefined]);
    expect(joined(...lines(wide, `>> ${wide}`))).toEqual([undefined, undefined]);
  });

  it('is judged by how long it was spoken, not by how long it stays up', () => {
    const [dense] = toSentences([
      { start: 0, end: 600, text: 'x'.repeat(80) },
      { start: 1050, end: 3000, text: 'and the rest' },
    ]);
    expect(dense).toMatchObject({ end: 1050, joined: true, plain: true });
  });
});

describe('toWhole', () => {
  /** Screens of 2 s; `+` at the end: the sentence goes on. */
  const screens = (...texts: string[]): Sentence[] =>
    texts.map((text, i) => ({
      start: i * 2000,
      end: (i + 1) * 2000,
      text: text.replace('+', ''),
      plain: false,
      ...(text.endsWith('+') && { joined: true as const }),
    }));
  const whole = (most: number, list: Sentence[]) => toWhole(list, most).map(({ text }) => text);

  it('puts the screens of a sentence together again', () => {
    const list = screens('One.', 'a+', 'b+', 'c.', '字+', '字。');
    expect(toWhole(list, 3)).toEqual([
      { start: 0, end: 2000, text: 'One.', plain: false, screens: list.slice(0, 1) },
      { start: 2000, end: 8000, text: 'a b c.', plain: false, screens: list.slice(1, 4) },
      { start: 8000, end: 12_000, text: '字字。', plain: false, screens: list.slice(4) },
    ]);
  });

  it('shares out a sentence of too many screens evenly', () => {
    const run = (count: number) =>
      screens(...Array.from({ length: count }, (_, i) => `${i}${i < count - 1 ? '+' : ''}`));
    expect(whole(3, run(3))).toEqual(['0 1 2']);
    expect(whole(3, run(4))).toEqual(['0 1', '2 3']);
    expect(whole(3, run(5))).toEqual(['0 1 2', '3 4']);
    expect(whole(3, run(7))).toEqual(['0 1 2', '3 4', '5 6']);
    expect(whole(2, run(2))).toEqual(['0 1']);
    expect(whole(2, run(3))).toEqual(['0 1', '2']);
    expect(whole(2, run(5))).toEqual(['0 1', '2 3', '4']);
  });

  it('leaves alone what is not translated, stays up long, or is very wide', () => {
    const list = (change: Partial<Sentence>) =>
      screens('a+', 'b+', 'c+', 'd+', 'e.').map((screen, i) =>
        i === 2 ? { ...screen, ...change } : screen,
      );
    const apart = ['a b', 'c', 'd e.'];
    expect(whole(3, list({ plain: true }))).toEqual(apart);
    expect(toWhole(list({ plain: true }), 3)[1]?.plain).toBe(true);
    expect(whole(3, list({ end: 14_000 }))).toEqual(['a b c', 'd e.']);
    expect(whole(3, list({ end: 14_001 }))).toEqual(apart);
    expect(whole(3, list({ text: 'x'.repeat(120) }))[0]).toBe(`a b ${'x'.repeat(120)}`);
    expect(whole(3, list({ text: 'x'.repeat(121) }))).toEqual(['a b', 'x'.repeat(121), 'd e.']);
    expect(whole(3, list({ text: '字'.repeat(61) }))).toEqual(['a b', '字'.repeat(61), 'd e.']);
  });
});

describe('partOf', () => {
  /** What each screen shows of `translation`; the originals are as wide as `widths` says. */
  const parts = (translation: string, ...widths: number[]) => {
    const screens = widths.map((width) => ({ text: 'x'.repeat(width) }) as Sentence);
    return screens.map((_, index) => partOf(translation, screens, index));
  };

  it('gives each screen the clause that goes with it', () => {
    const texts = [
      "I'd like to have a little rummage in there with you now",
      'and just pull a few tools out that you might like to take away and play with,',
      'which will increase the power of your speaking.',
    ];
    const screens = texts.map((text) => ({ text }) as Sentence);
    const translation =
      '我现在想和你一起翻查一下，拿出一些你可能想拿走玩的工具，这会增加你说话的力量。';
    expect(texts.map((_, index) => partOf(translation, screens, index))).toEqual([
      '我现在想和你一起翻查一下，',
      '拿出一些你可能想拿走玩的工具，',
      '这会增加你说话的力量。',
    ]);
  });

  it('leaves the translation of a single screen as it is', () => {
    expect(parts(' 一二，三四。 ', 40)).toEqual([' 一二，三四。 ']);
  });

  it('shows the same on several screens where there is no mark to part it at', () => {
    expect(parts('一二三四五六七八。', 40, 40)).toEqual([
      '一二三四五六七八。',
      '一二三四五六七八。',
    ]);
    // Only near the first change, then only near the second.
    expect(parts('一二三，四五六七八九。', 40, 40, 40)).toEqual([
      '一二三，',
      '四五六七八九。',
      '四五六七八九。',
    ]);
    expect(parts('一二三四五六七，八九。', 40, 40, 40)).toEqual([
      '一二三四五六七，',
      '一二三四五六七，',
      '八九。',
    ]);
  });

  it('parts at the nearest mark, up to 12% of the width away', () => {
    const at = (before: number) => `${'字'.repeat(before - 1)}，${'字'.repeat(100 - before)}`;
    for (const before of [38, 50, 62]) {
      expect(parts(at(before), 40, 40)[0]).toBe(`${'字'.repeat(before - 1)}，`);
    }
    for (const before of [37, 63]) expect(parts(at(before), 40, 40)[0]).toBe(at(before));
    // Two within reach of the middle, 10.5 characters in: after 8 and 10, then after 10 and 12.
    expect(parts('一二三四五六七，八，九十一二三四五六七八。', 40, 40)[0]).toBe(
      '一二三四五六七，八，',
    );
    expect(parts('一二三四五六七八九，十，一二三四五六七八。', 40, 40)[0]).toBe(
      '一二三四五六七八九，',
    );
  });

  it('never uses a mark twice', () => {
    // The one mark is within reach of both changes.
    expect(parts('一二三四五，六七八九十', 45, 10, 45)).toEqual([
      '一二三四五，',
      '六七八九十',
      '六七八九十',
    ]);
  });

  it('goes by width: Chinese letters count twice', () => {
    expect(parts('字字字，abcdefgh', 40, 40)[0]).toBe('字字字，');
    expect(
      partOf(
        '一二三四，五六七八。',
        [{ text: '字'.repeat(20) }, { text: 'x'.repeat(40) }] as Sentence[],
        0,
      ),
    ).toBe('一二三四，');
  });

  it('knows a mark from a character within a word, a number or a name', () => {
    const cut = (left: string, right: string) => {
      const [first, second] = parts(left + right, textWidth(left) * 9, textWidth(right) * 9);
      return first === left.trim() && second === right.trim();
    };
    for (const [left, right] of [
      ['他想了一下。', '然后走了出去'],
      ['他想了一下……', '然后走了出去'],
      ['他说：“我知道。”', '然后走了出去'],
      ['他说（真的。）', '然后走了出去'],
      ['他想了一下说：', '“你好吗朋友”'],
      ['When it rains,', ' we stay at home.'],
      ['He said “no.”', ' And then he left.'],
      ['Is it really so?!', ' And then he left.'],
      ['우리는 집에 갔다.', ' 그리고 잠을 잤다'],
      ['We stayed at home.', ' And then we slept'],
    ] as const) {
      expect([left, cut(left, right)]).toEqual([left, true]);
    }
    for (const [left, right] of [
      ['通过呼吸、', '姿势和练习'],
      ['一共有 1,', '000 个人来了'],
      ['一共有 3.', '5 个百分点啊'],
      ['时间是 10:', '30 左右开始'],
      ['We talked to Mr.', ' Smith about it.'],
      ['He lives in the U.S.', ' and works there.'],
      ['感谢Dr.', ' Smith的帮助'],
      // A straight quote may open or close.
      ['他想了一下说，', '"你好吗朋友"'],
      ['He said "no."', ' And then he left'],
      ['他说(真的。', ')然后走了出去'],
      ['他说（真的。', '）然后走了出去'],
    ] as const) {
      expect([left, cut(left, right)]).toEqual([left, false]);
    }
  });

  it('leaves nothing out, and no spaces around', () => {
    expect(parts('When it rains, we stay at home, and sleep.', 40, 40, 30)).toEqual([
      'When it rains,',
      'we stay at home,',
      'and sleep.',
    ]);
    // The last mark is near the end, where no screen changes.
    expect(parts('一二三四五六七八九，一二三四五六七八，九。', 40, 40)[1]).toBe(
      '一二三四五六七八，九。',
    );
  });

  it('is quick with thousands of marks in a row', () => {
    const began = performance.now();
    for (const run of ['.', '…', '，']) {
      for (const after of ['x', '"x', ' x']) parts(run.repeat(50_000) + after, 40, 40);
    }
    expect(performance.now() - began).toBeLessThan(1000);
  });

  it('has something to show on every screen', () => {
    expect(parts('一二三四五六七八。 ', 90, 10)).toEqual(
      ['一二三四五六七八。 ', '一二三四五六七八。 '].map((text) => text.trim()),
    );
    expect(parts('。', 40, 40)).toEqual(['。', '。']);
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
