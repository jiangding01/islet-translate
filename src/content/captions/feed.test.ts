import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppError } from '@/lib/errors';
import { createFeed } from './feed';
import type { Sentence } from './sentences';
import { error, fakePort, settle } from './test-utils';

const SEC = 1000;
let clock: number;
beforeEach(() => {
  clock = 0;
});

/** `count` sentences, one every `every` ms. */
const sentences = (count: number, every = 5 * SEC, plain: number[] = []): Sentence[] =>
  Array.from({ length: count }, (_, i) => ({
    start: i * every,
    end: (i + 1) * every,
    text: `s${i}`,
    plain: plain.includes(i),
  }));

function start(list = sentences(100)) {
  const { port, sent } = fakePort();
  const onChange = vi.fn();
  const onStop = vi.fn<(error: AppError) => void>();
  const onGone = vi.fn();
  const onEnd = vi.fn();
  const feed = createFeed({
    port,
    sentences: list,
    source: 'en',
    target: 'zh-CN',
    engine: 'google',
    onChange,
    onStop,
    onGone,
    onEnd,
    now: () => clock,
  });
  return { feed, sent, onChange, onStop, onGone, onEnd };
}
const ids = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe('what is sent', () => {
  it('sends the current sentence and the next minute', () => {
    const { feed, sent } = start();
    feed.pump(12 * SEC, 1);
    expect(sent.map((request) => request.ids)).toEqual([ids(2, 14)]);
    expect(sent[0]?.payload).toMatchObject({
      source: 'en',
      target: 'zh-CN',
      engine: 'google',
      // A long rate limit is told at once: the feed has its own notice and its own wait.
      live: true,
    });
    feed.pump(12 * SEC, 1);
    expect(sent).toHaveLength(1);
  });

  it('looks further ahead at a higher speed, within limits', () => {
    const last = (rate: number) => {
      const { feed, sent } = start(sentences(100, 20 * SEC));
      feed.pump(0, rate);
      return sent.flatMap((request) => request.ids).at(-1);
    };
    expect([last(1), last(2), last(16), last(0)]).toEqual(['3', '6', '12', '0']);
  });

  it('sends at most 20 at once and two requests at a time', async () => {
    const { feed, sent } = start(sentences(100, SEC));
    feed.pump(0, 1);
    expect(sent.map((request) => request.ids)).toEqual([ids(0, 19), ids(20, 39)]);
    await sent[0]?.answer();
    feed.pump(0, 1);
    expect(sent[2]?.ids).toEqual(ids(40, 59));
  });

  it('waits with a small batch until its first sentence is near', async () => {
    const { feed, sent } = start();
    feed.pump(0, 1);
    await sent[0]?.answer();
    // 13 to 18 are new: six, the nearest 35 s away.
    feed.pump(30 * SEC, 1);
    expect(sent).toHaveLength(1);
    feed.pump(35 * SEC, 1);
    expect(sent[1]?.ids).toEqual(ids(13, 19));
  });

  it('starts at the next sentence when the last one is over', () => {
    const list = sentences(3).map((sentence) => ({ ...sentence, end: sentence.start + SEC }));
    const { feed, sent } = start(list);
    feed.pump(2 * SEC, 1);
    expect(sent[0]?.ids).toEqual(['1', '2']);
  });

  it('never sends plain sentences, nor counts them', () => {
    const { feed, sent } = start(sentences(4, 5 * SEC, [0, 2]));
    feed.pump(0, 1);
    expect(sent[0]?.ids).toEqual(['1', '3']);
    const sounds = start(sentences(4, 5 * SEC, [0, 1, 2, 3]));
    sounds.feed.pump(0, 1);
    expect(sounds.sent).toEqual([]);
  });

  it('drops the requests a jump leaves behind, and asks again when it comes back', async () => {
    const { feed, sent } = start();
    feed.pump(0, 1);
    feed.seek(300 * SEC, 1);
    await settle();
    expect(sent[0]?.cancel).toHaveBeenCalledOnce();
    feed.pump(300 * SEC, 1);
    expect(sent[1]?.ids[0]).toBe('60');
    // Still partly wanted: kept.
    feed.seek(330 * SEC, 1);
    expect(sent[1]?.cancel).not.toHaveBeenCalled();
    feed.seek(0, 1);
    await settle();
    feed.pump(0, 1);
    expect(sent[2]?.ids).toEqual(ids(0, 12));
  });
});

describe('a slow engine', () => {
  it('drops a request once all of it has been spoken', async () => {
    const { feed, sent } = start(sentences(100, SEC));
    feed.pump(0, 1);
    feed.pump(20 * SEC, 1);
    await settle();
    expect(sent[0]?.cancel).toHaveBeenCalledOnce();
    expect(sent[1]?.cancel).not.toHaveBeenCalled();
    feed.pump(20 * SEC, 1);
    expect(sent[2]?.ids).toEqual(ids(40, 59));
  });
});

describe('results', () => {
  it('keeps translations, and treats unchanged text as done without one', async () => {
    const { feed, sent, onChange } = start(sentences(3));
    feed.pump(0, 1);
    sent[0]?.chunk({ id: '0', text: '零', disposition: 'translated', cached: true });
    sent[0]?.chunk({ id: '1', text: 's1', disposition: 'unchanged', cached: false });
    sent[0]?.chunk({ id: '2', text: 's2', disposition: 'same-language', cached: false });
    expect([0, 1, 2].map(feed.translation)).toEqual(['零', undefined, undefined]);
    expect(onChange).toHaveBeenCalledTimes(3);
    await sent[0]?.answer();
    feed.pump(0, 1);
    expect(sent).toHaveLength(1);
  });

  it('asks again for a translation that was taken back', async () => {
    const { feed, sent } = start(sentences(3));
    feed.pump(0, 1);
    sent[0]?.chunk({ id: '1', text: 'wrong', disposition: 'translated', cached: false });
    sent[0]?.chunk({ id: '1', revoked: true } as never);
    expect(feed.translation(1)).toBeUndefined();
    feed.pump(0, 1);
    expect(sent[1]?.ids).toEqual(['1']);
    // The first request ends without a word on 1: the second one still has it.
    await sent[0]?.finish({ status: 'done', data: {} } as never);
    feed.seek(0, 1);
    feed.pump(0, 1);
    expect(sent[2]?.ids).toEqual(['0', '2']);
    await sent[1]?.answer();
    expect(feed.translation(1)).toBe('T:s1');
  });

  it('gives up on a sentence that got no result, until a jump lands on it', async () => {
    const { feed, sent } = start(sentences(2));
    feed.pump(0, 1);
    await sent[0]?.finish({ status: 'done', data: {} } as never);
    feed.pump(0, 1);
    expect(sent).toHaveLength(1);
    feed.seek(0, 1);
    feed.pump(0, 1);
    expect(sent[1]?.ids).toEqual(['0', '1']);
  });

  it('writes nothing after dispose', async () => {
    const { feed, sent, onChange } = start();
    feed.pump(0, 1);
    const chunk = sent[0]?.chunk;
    feed.dispose();
    chunk?.({ id: '0', text: 'late', disposition: 'translated', cached: false });
    await settle();
    feed.pump(0, 1);
    expect(sent[0]?.cancel).toHaveBeenCalled();
    expect(feed.translation(0)).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });
});

describe('errors', () => {
  const content = [
    'validation/bad-response',
    'validation/empty-translation',
    'provider/content-blocked',
    'provider/output-truncated',
  ] as const;

  it.each(content)('%s fails the sentence and goes on', async (code) => {
    const { feed, sent, onStop } = start();
    feed.pump(0, 1);
    // Marked retryable by the background; the sentence is what failed all the same.
    sent[0]?.chunk({ id: '0', error: error(code, { retryable: true }) });
    await sent[0]?.answer();
    feed.pump(40 * SEC, 1);
    expect(sent).toHaveLength(2);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('stops after three requests with nothing but unusable answers', async () => {
    const { feed, sent, onStop } = start(sentences(200, SEC));
    const bad = error('validation/bad-response', { retryable: true });
    feed.pump(0, 1);
    await sent[0]?.fail(bad);
    await sent[1]?.fail(bad);
    expect(onStop).not.toHaveBeenCalled();
    feed.pump(0, 1);
    await sent[2]?.fail(bad);
    expect(onStop).toHaveBeenCalledOnce();
    clock += 3600 * SEC;
    feed.pump(100 * SEC, 1);
    expect(sent).toHaveLength(3);
    feed.resume();
    feed.pump(100 * SEC, 1);
    expect(sent.length).toBeGreaterThan(3);
  });

  it('counts from zero after one success', async () => {
    const { feed, sent, onStop } = start(sentences(400, SEC));
    const bad = error('validation/bad-response');
    for (const time of [0, 40, 80, 120, 160]) {
      feed.pump(time * SEC, 1);
      const open = sent.slice(-2);
      await open[0]?.fail(bad);
      await open[1]?.answer();
    }
    expect(onStop).not.toHaveBeenCalled();
  });

  it('does not count a request that also failed for another reason', async () => {
    const { feed, sent, onStop } = start();
    for (let i = 0; i < 4; i += 1) {
      feed.pump(i * 60 * SEC, 1);
      const request = sent.at(-1);
      request?.chunk({ id: request.ids[0] as string, error: error('network/aborted') });
      for (const id of request?.ids.slice(1) ?? []) {
        request?.chunk({ id, error: error('validation/bad-response') });
      }
      await request?.finish({ status: 'done', data: {} } as never);
    }
    expect(sent).toHaveLength(4);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('waits 30 s after a passing problem, or as long as the service asks', async () => {
    const { feed, sent, onStop } = start();
    feed.pump(0, 1);
    await sent[0]?.fail(error('network/fetch-failed', { retryable: true }));
    expect(onStop).toHaveBeenCalledOnce();
    clock = 29 * SEC;
    feed.pump(0, 1);
    expect(sent).toHaveLength(1);
    clock = 30 * SEC;
    feed.pump(0, 1);
    expect(sent[1]?.ids).toEqual(ids(0, 12));
    await sent[1]?.fail(error('rate-limit/x', { retryable: true, retryAfterMs: 90 * SEC }));
    clock += 89 * SEC;
    feed.pump(0, 1);
    expect(sent).toHaveLength(2);
    clock += SEC;
    feed.pump(0, 1);
    expect(sent).toHaveLength(3);
  });

  it('goes on trying however long the network is away', async () => {
    const { feed, sent } = start();
    for (let i = 0; i < 6; i += 1) {
      feed.pump(0, 1);
      await sent.at(-1)?.fail(error('network/fetch-failed', { retryable: true }));
      clock += 30 * SEC;
    }
    feed.pump(0, 1);
    await sent.at(-1)?.answer();
    expect(sent).toHaveLength(7);
    expect(feed.translation(0)).toBe('T:s0');
  });

  it('stops for good on anything else, until resumed', async () => {
    const { feed, sent, onStop } = start();
    feed.pump(0, 1);
    const problem = error('config/missing-key' as never);
    await sent[0]?.fail(problem);
    expect(onStop).toHaveBeenCalledExactlyOnceWith(problem);
    clock += 3600 * SEC;
    feed.pump(0, 1);
    expect(sent).toHaveLength(1);
    feed.resume();
    feed.pump(0, 1);
    expect(sent[1]?.ids).toEqual(ids(0, 12));
  });

  it('a passing problem never shortens a lasting stop', async () => {
    const { feed, sent, onStop } = start(sentences(100, SEC));
    feed.pump(0, 1);
    await sent[0]?.fail(error('network/x', { retryable: true }));
    await sent[1]?.fail(error('provider/unauthorized'));
    expect(onStop).toHaveBeenCalledTimes(2);
    clock += 3600 * SEC;
    feed.pump(0, 1);
    expect(sent).toHaveLength(2);
  });

  it('treats a failed request like its sentences', async () => {
    const { feed, sent, onStop } = start();
    feed.pump(0, 1);
    await sent[0]?.finish({ status: 'error', error: error('network/x', { retryable: true }) });
    expect(onStop).toHaveBeenCalledOnce();
    clock += 30 * SEC;
    feed.pump(0, 1);
    expect(sent[1]?.ids).toEqual(ids(0, 12));
  });

  it('says nothing about an aborted request and asks again', async () => {
    const { feed, sent, onStop } = start();
    feed.pump(0, 1);
    await sent[0]?.fail(error('network/aborted'));
    feed.pump(0, 1);
    await sent[1]?.finish({ status: 'error', error: error('network/aborted') });
    feed.pump(0, 1);
    expect(sent).toHaveLength(3);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('reports a dead extension', async () => {
    const one = start();
    one.feed.pump(0, 1);
    await one.sent[0]?.finish({ status: 'error', error: error('internal/context-invalidated') });
    const two = start();
    two.feed.pump(0, 1);
    two.sent[0]?.chunk({ id: '0', error: error('internal/context-invalidated') });
    for (const { onGone, onStop } of [one, two]) {
      expect(onGone).toHaveBeenCalled();
      expect(onStop).not.toHaveBeenCalled();
    }
  });

  it('cancel keeps the translations and frees the rest', async () => {
    const { feed, sent } = start();
    feed.pump(0, 1);
    sent[0]?.chunk({ id: '0', text: 'T', disposition: 'translated', cached: false });
    feed.cancel();
    await settle();
    expect(feed.translation(0)).toBe('T');
    feed.pump(0, 1);
    expect(sent[1]?.ids).toEqual(ids(1, 12));
  });
});

describe('the transcript', () => {
  it('asks for the lines on view and goes on past them, one batch at a time', async () => {
    const { feed, sent } = start();
    feed.read({ from: 50, to: 58 });
    expect(sent.map((request) => request.ids)).toEqual([ids(50, 69)]);
    // All on view are on their way; then one more comes into view, but this batch is still out.
    feed.read({ from: 52, to: 60 });
    feed.read({ from: 65, to: 73 });
    expect(sent).toHaveLength(1);
    await sent[0]?.answer();
    feed.read({ from: 65, to: 73 });
    expect(sent[1]?.ids).toEqual(ids(70, 89));
  });

  it('asks for nothing while all on view is there, however much follows', async () => {
    const { feed, sent } = start();
    feed.read({ from: 0, to: 8 });
    await sent[0]?.answer();
    feed.read({ from: 5, to: 19 });
    expect(sent).toHaveLength(1);
    feed.read({ from: 98, to: 99 });
    expect(sent[1]?.ids).toEqual(['98', '99']);
  });

  it('never asks for what playback has asked for, and leaves it a request', async () => {
    const { feed, sent } = start();
    feed.read({ from: 30, to: 38 });
    feed.pump(0, 1);
    feed.read({ from: 31, to: 50 });
    expect(sent.map((request) => request.ids)).toEqual([ids(30, 49), ids(0, 12)]);
    await sent[1]?.answer();
    // Line 50 waits, though there is room: playback may need it any moment.
    feed.read({ from: 31, to: 50 });
    expect(sent).toHaveLength(2);
    feed.pump(100 * SEC, 1);
    expect(sent[2]?.ids).toEqual(ids(20, 29));
  });

  it('drops a batch nobody looks at any more, but not one playback is coming to', async () => {
    const { feed, sent } = start();
    feed.read({ from: 50, to: 58 });
    feed.read({ from: 80, to: 88 });
    await settle();
    expect(sent[0]?.cancel).toHaveBeenCalledOnce();
    feed.read({ from: 0, to: 8 });
    await settle();
    feed.read({ from: 0, to: 8 });
    const reading = sent.at(-1);
    expect(reading?.ids).toEqual(ids(0, 19));
    feed.pump(0, 1);
    feed.read({ from: 80, to: 88 });
    feed.read();
    expect(reading?.cancel).not.toHaveBeenCalled();
    // Playback wants nothing any more: now it is the transcript's alone.
    feed.cancel();
    feed.read();
    expect(reading?.cancel).toHaveBeenCalledOnce();
  });

  it('leaves the requests of playback alone when it closes, and the other way round', async () => {
    const { feed, sent } = start();
    const cancelled = () => sent.map(({ cancel }) => cancel.mock.calls.length > 0);
    feed.pump(0, 1);
    feed.read({ from: 50, to: 58 });
    feed.read();
    expect(cancelled()).toEqual([false, true]);
    await settle();
    feed.read({ from: 70, to: 78 });
    feed.seek(400 * SEC, 1);
    feed.cancel();
    expect(cancelled()).toEqual([true, true, false]);
  });

  it('says when to look again, unless a request brought nothing', async () => {
    const { feed, sent, onEnd } = start();
    const view = { from: 0, to: 8 };
    feed.read(view);
    await sent[0]?.fail(error('network/aborted'));
    expect(onEnd).not.toHaveBeenCalled();
    feed.read(view);
    await sent[1]?.fail(error('validation/bad-response'));
    expect(onEnd).not.toHaveBeenCalled();
    feed.retry();
    feed.read(view);
    await sent[2]?.answer();
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it('asks again for a batch taken back as a whole', async () => {
    const { feed, sent, onEnd } = start(sentences(2));
    feed.read({ from: 0, to: 1 });
    sent[0]?.chunk({ id: '0', text: '零', disposition: 'translated', cached: false });
    sent[0]?.chunk({ id: '0', revoked: '零' });
    await sent[0]?.fail(error('validation/bad-response'));
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it('tells what became of a line, and why it stopped', async () => {
    const { feed, sent } = start(sentences(4, 5 * SEC, [3]));
    const states = () => [0, 1, 2, 3].map(feed.status);
    expect(states()).toEqual(['new', 'new', 'new', 'done']);
    feed.read({ from: 0, to: 3 });
    expect(states()).toEqual(['sent', 'sent', 'sent', 'done']);
    sent[0]?.chunk({ id: '0', text: '零', disposition: 'translated', cached: false });
    sent[0]?.chunk({ id: '1', error: error('provider/content-blocked') });
    const problem = error('config/unauthorized');
    sent[0]?.chunk({ id: '2', error: problem });
    expect(states()).toEqual(['done', 'failed', 'new', 'done']);
    expect(feed.problem()).toBe(problem);
    feed.read({ from: 0, to: 3 });
    expect(sent).toHaveLength(1);
    feed.retry();
    expect(feed.problem()).toBeUndefined();
    expect(states()).toEqual(['done', 'new', 'new', 'done']);
  });

  it('tries again by itself after a passing problem, without playback', async () => {
    const { feed, sent } = start();
    const view = { from: 0, to: 8 };
    feed.read(view);
    await sent[0]?.fail(error('network/timeout', { retryable: true }));
    feed.read(view);
    expect(sent).toHaveLength(1);
    clock += 30 * SEC;
    feed.read(view);
    expect(sent).toHaveLength(2);
  });
});
