import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Article, type ArticleOptions, createArticle, toBlocks } from './article';
import type { Sentence } from './sentences';
import { error, fakePort, settle } from './test-utils';

const SEC = 1000;
/** `count` sentences 5 s apart, without pauses; `change` is what is different about one. */
const talk = (count: number, change: (i: number) => Partial<Sentence> = () => ({})): Sentence[] =>
  Array.from({ length: count }, (_, i) => ({
    start: i * 5 * SEC,
    end: (i + 1) * 5 * SEC,
    text: `Sentence ${i}.`,
    plain: false,
    ...change(i),
  }));
const ids = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

let article: Article | undefined;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  article?.dispose();
  article = undefined;
  vi.useRealTimers();
});

function begin(sentences = talk(60), options: Partial<ArticleOptions> = {}) {
  const { port, sent } = fakePort();
  const onChange = vi.fn();
  const onGone = vi.fn();
  const made = createArticle({
    port,
    sentences,
    blocks: toBlocks(sentences),
    source: 'en',
    target: 'zh-CN',
    engine: 'openai',
    busy: () => false,
    onChange,
    onGone,
    ...options,
  });
  article = made;
  made.start();
  /** Answers request `n`; `change` is what comes for one sentence, undefined the usual. */
  const reply = (n: number, change: (id: string) => string | undefined = () => undefined) => {
    const request = sent[n];
    if (!request) throw new Error(`no request ${n}`);
    for (const id of request.ids) {
      const text = change(id) ?? `译 ${id}。`;
      request.chunk({ id, text, disposition: 'translated', cached: false });
    }
    return request.finish({ status: 'done', data: { total: 1, failed: 0 } } as never);
  };
  /** The sentences of each paragraph, by number. */
  const shown = () =>
    made
      .parts()
      .flatMap((part) => ('sentences' in part ? [part.sentences.map(({ index }) => index)] : []));
  const gaps = () => made.parts().filter((part) => 'missing' in part);
  return { article: made, sent, onChange, onGone, reply, shown, gaps };
}

describe('blocks', () => {
  const sizes = (sentences: Sentence[]) => toBlocks(sentences).map(({ from, to }) => to - from + 1);

  it('takes twenty sentences, and ends at the longest pause of the last five', () => {
    expect(sizes(talk(45))).toEqual([20, 20, 5]);
    expect(sizes(talk(45, (i) => (i === 16 ? { end: 84 * SEC } : {})))).toEqual([17, 20, 8]);
    // Too early to end there.
    expect(sizes(talk(45, (i) => (i === 14 ? { end: 74 * SEC } : {})))).toEqual([20, 20, 5]);
    // All of them fit: no cut.
    expect(sizes(talk(20, (i) => (i === 16 ? { end: 84 * SEC } : {})))).toEqual([20]);
  });

  it('stays below the characters of a batch, whatever there is of it', () => {
    const blocks = toBlocks(talk(20, () => ({ text: 'x'.repeat(500) })));
    expect(blocks.every(({ from, to }) => to - from < 6)).toBe(true);
    expect(blocks.at(-1)?.to).toBe(19);
    expect(sizes(talk(2, () => ({ text: 'x'.repeat(4000) })))).toEqual([1, 1]);
  });

  it('leaves out sounds, also at its ends', () => {
    expect(toBlocks(talk(5, (i) => ({ plain: i !== 2 })))).toEqual([{ from: 2, to: 2 }]);
    expect(toBlocks(talk(3, () => ({ plain: true })))).toEqual([]);
  });
});

describe('what is sent', () => {
  it('sends two blocks at a time, in order, with the three sentences before', async () => {
    const { sent, reply, article } = begin(talk(60, (i) => ({ plain: i === 5 })));
    expect(sent.map((request) => request.ids.length)).toEqual([20, 20]);
    expect(sent[0]?.payload).toMatchObject({
      task: 'article',
      engine: 'openai',
      source: 'en',
      target: 'zh-CN',
      live: true,
      context: [],
    });
    expect(sent[0]?.ids).not.toContain('5');
    expect(sent[1]?.payload.context).toEqual(['Sentence 18.', 'Sentence 19.', 'Sentence 20.']);
    await reply(0);
    expect(sent).toHaveLength(3);
    expect(article.progress()).toBe(33);
    await reply(1);
    await reply(2);
    expect([article.state(), article.progress(), sent.length]).toEqual(['done', 100, 3]);
  });

  it('sends only the end of a long sentence as context', () => {
    const { sent } = begin(talk(30, () => ({ text: `${'x'.repeat(480)}${'y'.repeat(300)}` })));
    const { context = [] } = sent[1]?.payload ?? {};
    expect(context.map((text) => text.length)).toEqual([500, 500, 500]);
  });

  it('leaves the other place to the captions in the video while they need the engine', async () => {
    let busy = true;
    const { sent, reply } = begin(talk(80), { busy: () => busy });
    expect(sent).toHaveLength(1);
    busy = false;
    await reply(0);
    expect(sent).toHaveLength(3);
  });
});

describe('paragraphs', () => {
  const sizes = (shown: number[][]) => shown.map(({ length }) => length);
  /** Halves of sentences, all but the last of each `every`. */
  const halves = (every: number) => (id: string) =>
    (Number(id) + 1) % every ? `半句 ${id}` : undefined;
  /** As automatic captions are: no full stop tells where a sentence ends. */
  const automatic = (count: number, change: (i: number) => Partial<Sentence> = () => ({})) =>
    talk(count, (i) => ({ text: `words ${i}`, ...change(i) }));
  const pauseAfter =
    (...after: number[]) =>
    (i: number) =>
      after.includes(i) ? { end: (i * 5 + 2) * SEC } : {};

  it('begin at a mark or a long pause, never with one sentence alone', async () => {
    const { reply, shown } = begin(talk(9, pauseAfter(5)));
    await reply(0, (id) => (['0', '1', '3', '4'].includes(id) ? `¶译 ${id}。` : undefined));
    expect(shown()).toEqual([
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8],
    ]);
  });

  it('do not end in the middle of a sentence, whatever the pause or the mark', async () => {
    const { reply, shown } = begin(automatic(9, pauseAfter(3, 5)));
    await reply(0, (id) => ({ '3': '那些确实是两个真实的', '7': '¶译 7。', '6': '而' })[id]);
    expect(shown()).toEqual([
      [0, 1, 2, 3, 4, 5],
      [6, 7, 8],
    ]);
  });

  it('do not end at a comma, whatever the original has there', async () => {
    const { reply, shown } = begin(talk(6, pauseAfter(2, 3)));
    await reply(0, (id) => (id === '2' ? '译 2，' : undefined));
    expect(sizes(shown())).toEqual([4, 2]);
  });

  it('end where the original does, in a language without full stops', async () => {
    const { reply, shown } = begin(talk(6, pauseAfter(2)));
    await reply(0, (id) => `ไทย ${id}`);
    expect(sizes(shown())).toEqual([3, 3]);
  });

  it('end, when they get long, at the longest pause of the last sentences', async () => {
    // The one after the third is longer, but too early.
    const pause = (i: number) => ({ 2: { end: 13.5 * SEC }, 5: { end: 29 * SEC } })[i] ?? {};
    const { reply, shown } = begin(talk(18, pause));
    await reply(0);
    expect(sizes(shown())).toEqual([6, 8, 4]);
  });

  it('go on past that as long as no sentence ends, but not for ever', async () => {
    const some = begin(automatic(20));
    await some.reply(0, halves(5));
    expect(sizes(some.shown())).toEqual([5, 5, 5, 5]);
    some.article.dispose();
    const none = begin(automatic(20));
    await none.reply(0, (id) => `半句 ${id}`);
    expect(sizes(none.shown())).toEqual([16, 4]);
    none.article.dispose();
    // The sixteenth is the first to end, after a longer pause in the middle of another.
    const late = begin(automatic(20, (i) => (i === 12 ? { end: 64 * SEC } : {})));
    await late.reply(0, halves(16));
    expect(sizes(late.shown())).toEqual([16, 4]);
  });

  it('go on from one block into the next', async () => {
    const { article, reply, shown } = begin(talk(24));
    await reply(0, (id) => (id === '18' ? '¶译 18。' : undefined));
    const before = article.parts();
    expect(shown().at(-1)).toEqual([18, 19]);
    await reply(1);
    expect(shown().at(-1)).toEqual([18, 19, 20, 21, 22, 23]);
    // What was there stays.
    expect(article.parts().slice(0, -1)).toEqual(before.slice(0, -1));
  });

  it('come in order: what is early waits', async () => {
    const { article, reply, shown } = begin(talk(40));
    await reply(1);
    expect([article.progress(), article.parts()]).toEqual([50, []]);
    await reply(0);
    expect(shown().flat()).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it('begin after a pause, also with filler in between', async () => {
    const { reply, shown } = begin(talk(5, pauseAfter(1)));
    await reply(0, (id) => (id === '2' ? '…' : undefined));
    expect(shown()).toEqual([
      [0, 1],
      [3, 4],
    ]);
  });

  it('do without filler, whose mark goes to the next sentence', async () => {
    // Filler too short to make a pause of its own.
    const { reply, shown, gaps } = begin(
      talk(6, (i) => (i === 2 ? { start: 14 * SEC } : {})).map((sentence, i) =>
        i === 1 ? { ...sentence, end: 14 * SEC } : sentence,
      ),
    );
    await reply(0, (id) => ({ '2': '¶…', '4': '...', '5': '……' })[id]);
    expect(shown()).toEqual([[0, 1], [3]]);
    expect(gaps()).toEqual([]);
  });
});

describe('a block that fails', () => {
  const bad = error('validation/bad-response');

  it('shows the original of what did not come, and asks for that alone', async () => {
    const { article, sent, reply, gaps } = begin(talk(3));
    sent[0]?.chunk({ id: '0', text: '零', disposition: 'translated', cached: false });
    sent[0]?.chunk({ id: '1', text: 'Sentence 1.', disposition: 'unchanged', cached: false });
    sent[0]?.chunk({ id: '2', error: bad });
    await sent[0]?.finish({ status: 'done', data: {} } as never);
    const sentences = [
      { index: 0, text: '零', missing: false },
      { index: 1, text: 'Sentence 1.', missing: false },
      { index: 2, text: 'Sentence 2.', missing: true },
    ];
    expect(article.parts()).toEqual([{ sentences }, { block: 0, missing: 1, problem: bad }]);
    expect(article.state()).toBe('done');
    article.retry(0);
    expect(sent[1]?.ids).toEqual(['2']);
    expect(gaps()).toEqual([]);
    await reply(1);
    expect(article.parts()).toEqual([
      { sentences: [...sentences.slice(0, 2), { index: 2, text: '译 2。', missing: false }] },
    ]);
  });

  it('never shows a mark, wherever the model puts it, and asks for no words that are none', async () => {
    const sentences = talk(4, (i) => (i === 3 ? { text: '¶¶' } : {}));
    const { article, sent, reply } = begin(sentences);
    expect(sent[0]?.ids).toEqual(ids(0, 2));
    await reply(0, (id) => (id === '1' ? '这是第一点。¶第二点是成本。¶' : undefined));
    expect(article.parts()).toMatchObject([
      { sentences: [{}, { text: '这是第一点。第二点是成本。' }, {}] },
    ]);
  });

  it('takes a mark without words for no translation', async () => {
    const { reply, gaps } = begin(talk(3));
    await reply(0, (id) => (id === '1' ? '¶ ' : undefined));
    expect(gaps()).toMatchObject([{ missing: 1 }]);
  });

  it('does not keep the others waiting, until three in a row brought nothing', async () => {
    const { article, sent, reply, gaps } = begin(talk(140));
    await sent[0]?.fail(bad);
    await sent[1]?.fail(bad);
    await reply(2);
    await sent[3]?.fail(bad);
    await sent[4]?.fail(bad);
    expect(article.state()).toBe('running');
    await sent[5]?.fail(bad);
    expect([article.state(), article.problem()]).toEqual(['error', bad]);
    expect(sent).toHaveLength(7);
    // No button of its own: the one at the foot is for it.
    expect(gaps()).toEqual([0, 1, 3, 4].map((block) => ({ block, missing: 20, problem: bad })));
    await reply(6);
    // Goes on with the last of them; the others are for their own button.
    article.start();
    expect(sent.slice(7).map((request) => request.ids)).toEqual([ids(100, 119)]);
  });

  it('stops at once for what is not about the text', async () => {
    const { article, sent } = begin();
    const key = error('provider/unauthorized');
    await sent[0]?.fail(key);
    expect([article.state(), article.problem()]).toEqual(['error', key]);
    expect(sent).toHaveLength(2);
    expect(article.parts()).toEqual([]);
    article.start();
    expect(sent[2]?.ids).toEqual(ids(0, 19));
  });

  it('goes past a block the engine refuses, and shows what comes after', async () => {
    const { article, sent, reply, shown, gaps } = begin(talk(60));
    const refused = error('provider/bad-request');
    await reply(0);
    await sent[1]?.fail(refused);
    await reply(2);
    expect(article.state()).toBe('done');
    expect(shown().flat()).toHaveLength(60);
    expect(gaps()).toEqual([{ block: 1, missing: 20, problem: refused }]);
  });

  it('asks a slow engine for less at a time', async () => {
    const { article, sent, reply } = begin(talk(60));
    await sent[0]?.finish({ status: 'error', error: error('network/timeout') });
    expect(article.state()).toBe('running');
    expect(sent).toHaveLength(2);
    await reply(1);
    expect(sent.slice(2).map((request) => request.ids)).toEqual([ids(40, 49)]);
    await reply(2);
    expect(sent[3]?.ids).toEqual(ids(50, 59));
    article.retry(0);
    await reply(3);
    expect(sent[4]?.ids).toEqual(ids(0, 9));
    await reply(4);
    expect(sent[5]?.ids).toEqual(ids(10, 19));
  });
});

describe('an answer that may be one sentence off', () => {
  const off = (id: string) => (id === '3' || id === '4' ? '这两句的译文一模一样。' : undefined);

  it('is asked for once more, and then taken', async () => {
    const { article, sent, reply } = begin(talk(10));
    await reply(0, off);
    expect(sent[1]?.ids).toEqual(ids(0, 9));
    expect(article.state()).toBe('running');
    // To be kept this time, or it would be paid for twice whenever the video is opened.
    expect(sent.map((request) => request.payload.accept)).toEqual([undefined, true]);
    await reply(1, off);
    expect([article.state(), sent.length]).toEqual(['done', 2]);
    expect(JSON.stringify(article.parts())).toContain('这两句的译文一模一样。');
  });

  it('is taken only for sentences that were asked for before', async () => {
    const { article, sent, reply } = begin(talk(20));
    await sent[0]?.fail(error('network/timeout'));
    article.retry(0);
    // Ten at a time by now: the first ten look off, then the other ten on their own.
    await reply(1, off);
    await reply(2);
    const last = (id: string) =>
      id === '13' || id === '14' ? '这两句的译文一模一样。' : undefined;
    for (let n = 3; n < sent.length; n += 1) await reply(n, last);
    const asked = sent.slice(1).map(({ ids: [first], payload }) => [first, payload.accept]);
    expect(asked.filter(([first]) => first === '0')).toEqual([
      ['0', undefined],
      ['0', true],
    ]);
    expect(asked.filter(([first]) => first === '10')).toEqual([
      ['10', undefined],
      ['10', true],
    ]);
    expect(article.state()).toBe('done');
  });

  it('keeps what it has when nothing better comes', async () => {
    const { article, sent, reply, shown, gaps } = begin(talk(10));
    await reply(0, off);
    await sent[1]?.fail(error('validation/bad-response'));
    expect(article.state()).toBe('done');
    expect([shown().flat().length, gaps()]).toEqual([10, []]);
  });

  it('waits until the reader goes on, when stopped', async () => {
    const { article, sent, reply } = begin(talk(10));
    article.stop();
    await reply(0, off);
    expect([article.state(), sent.length]).toEqual(['paused', 1]);
    article.start();
    expect(sent[1]?.ids).toEqual(ids(0, 9));
  });

  it('is asked for again after the end, too', async () => {
    const { article, sent, reply } = begin(talk(10));
    await sent[0]?.fail(error('validation/bad-response'));
    expect(article.state()).toBe('done');
    article.retry(0);
    await reply(1, off);
    expect(sent).toHaveLength(3);
    await reply(2);
    expect([article.state(), sent.length]).toEqual(['done', 3]);
  });
});

it('asks for nothing more once stopped, not even after the end', async () => {
  const { article, sent, reply, gaps } = begin(talk(10));
  await sent[0]?.fail(error('validation/bad-response'));
  article.retry(0);
  article.stop();
  await reply(1, () => '这两句的译文一模一样。');
  expect([article.state(), sent.length]).toEqual(['done', 2]);
  expect(gaps()).toEqual([]);
});

describe('a rate limit', () => {
  const limit = (retryAfterMs?: number) =>
    error('rate-limit/too-many-requests', { retryable: true, retryAfterMs });

  it('is waited out, then goes on one block at a time', async () => {
    const { article, sent, reply } = begin(talk(80));
    await sent[0]?.fail(limit(45 * SEC));
    await sent[1]?.fail(limit(45 * SEC));
    expect(article.state()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(44 * SEC);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2 * SEC);
    expect(article.state()).toBe('running');
    expect(sent.slice(2).map((request) => request.ids)).toEqual([ids(0, 19)]);
    await reply(2);
    expect(sent).toHaveLength(4);
  });

  it('ends it after three in a row without anything new', async () => {
    const { article, sent } = begin(talk(20));
    for (const n of [0, 1]) {
      await sent[n]?.fail(limit());
      await vi.advanceTimersByTimeAsync(30 * SEC);
    }
    await sent[2]?.fail(limit());
    expect([article.state(), article.problem()?.kind]).toEqual(['error', 'rate-limit']);
  });

  it('can be stopped while waiting', async () => {
    const { article, sent } = begin(talk(20));
    await sent[0]?.fail(limit());
    article.stop();
    await vi.advanceTimersByTimeAsync(120 * SEC);
    expect([article.state(), sent.length]).toEqual(['paused', 1]);
  });
});

describe('stopping', () => {
  it('lets finish what is on its way, sends nothing more, and goes on with the rest', async () => {
    const { article, sent, reply, shown } = begin(talk(80));
    article.stop();
    expect(sent.some(({ cancel }) => cancel.mock.calls.length > 0)).toBe(false);
    await reply(0);
    expect(shown().flat()).toHaveLength(20);
    expect([article.state(), sent.length]).toEqual(['paused', 2]);
    // The second is still out: counted, and not sent again.
    article.start();
    expect(sent.slice(2).map((request) => request.ids)).toEqual([ids(40, 59)]);
  });

  it('is not undone by what comes back', async () => {
    for (const code of ['rate-limit/too-many-requests', 'provider/unauthorized'] as const) {
      const { article, sent } = begin(talk(80));
      article.stop();
      await sent[0]?.fail(error(code));
      await vi.advanceTimersByTimeAsync(120 * SEC);
      expect([article.state(), article.problem(), sent.length]).toEqual(['paused', undefined, 2]);
      article.dispose();
    }
  });

  it('is the end when nothing was left', async () => {
    const { article, reply } = begin(talk(10));
    article.stop();
    await reply(0);
    expect(article.state()).toBe('done');
  });

  it('does not keep a block from being asked for again, and no other goes with it', async () => {
    const { article, sent, reply, gaps } = begin(talk(80));
    await sent[0]?.fail(error('validation/bad-response'));
    article.stop();
    await reply(1);
    await reply(2);
    article.retry(0);
    expect(sent.slice(3).map((request) => request.ids)).toEqual([ids(0, 19)]);
    const key = error('provider/unauthorized');
    await sent[3]?.fail(key);
    expect(article.state()).toBe('paused');
    expect(gaps()).toEqual([{ block: 0, missing: 20, problem: key }]);
  });
});

describe('the end', () => {
  it('cancels everything and ignores what still comes', async () => {
    const { article, sent, onChange } = begin();
    article.dispose();
    onChange.mockClear();
    expect(sent.every(({ cancel }) => cancel.mock.calls.length === 1)).toBe(true);
    await settle();
    article.start();
    article.retry(0);
    expect(sent).toHaveLength(2);
    expect(article.parts()).toEqual([]);
  });

  it('says when the extension is gone', async () => {
    const { sent, onGone } = begin();
    await sent[0]?.finish({ status: 'error', error: error('internal/context-invalidated') });
    expect(onGone).toHaveBeenCalledOnce();
  });
});
