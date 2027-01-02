import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppError, appError } from '@/lib/errors';
import type { ItemOutcome } from './codec';
import {
  abortedError,
  badResponseError,
  interruptedError,
  outputTruncatedError,
  safeFetch,
} from './providers/errors';
import { createOpenAICompatAdapter } from './providers/openai-compat';
import {
  type CacheEntry,
  createScheduler,
  REVOKED_LIMIT,
  SCHEDULER_LIMITS,
  SCHEDULER_STREAM,
  type Scheduler,
  type TaskContext,
} from './scheduler';
import { PROMPT, sseResponse } from './test-utils';
import type { ProviderAdapter, ProviderEvent } from './types';

// ------------------------------------------------------------ fake network

interface Reply {
  status: number;
  texts?: string[];
  retryAfterMs?: number;
}

interface Call {
  at: number;
  texts: string[];
  signal: AbortSignal;
  aborted: boolean;
  settled: boolean;
  reply(reply: Reply): void;
  echo(): void;
  fail(error?: unknown): void;
}

/**
 * A fetch whose calls the test answers by hand. With `honorAbort: false` an
 * aborted call stays pending until the test settles it, like a slow network
 * teardown.
 */
function createNetwork(options: { honorAbort?: boolean } = {}) {
  const honorAbort = options.honorAbort ?? true;
  const calls: Call[] = [];
  const fetchFn = vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal as AbortSignal;
        const call: Call = {
          at: Date.now(),
          texts: JSON.parse(String(init?.body)) as string[],
          signal,
          aborted: false,
          settled: false,
          reply(reply) {
            if (call.settled) return;
            call.settled = true;
            resolve({ ok: reply.status < 300, status: reply.status, reply } as unknown as Response);
          },
          echo() {
            call.reply({ status: 200, texts: call.texts.map((text) => `T:${text}`) });
          },
          fail(error = new TypeError('network')) {
            if (call.settled) return;
            call.settled = true;
            reject(error);
          },
        };
        signal.addEventListener(
          'abort',
          () => {
            call.aborted = true;
            if (honorAbort) call.fail(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
        calls.push(call);
      }),
  );
  return {
    fetch: fetchFn as unknown as typeof fetch,
    calls,
    aborts: () => calls.filter((call) => call.aborted).length,
    inFlight: () => calls.filter((call) => !call.settled).length,
    bodies: () => calls.map((call) => call.texts),
  };
}

/** Minimal adapter on top of the fake network; errors mirror providers/errors. */
function fakeAdapter(kind: 'mt' | 'llm', maxItems = 1): ProviderAdapter {
  return {
    kind,
    limits: { maxItems, maxChars: 100_000 },
    async *translate(batch, ctx) {
      const response = await safeFetch(ctx, 'https://provider.test/', {
        method: 'POST',
        body: JSON.stringify(batch),
      });
      const { reply } = response as unknown as { reply: Reply };
      if (reply.status === 429) {
        throw appError('rate-limit', 'rate-limit/too-many-requests', 'HTTP 429', {
          retryable: true,
          retryAfterMs: reply.retryAfterMs,
        });
      }
      if (reply.status >= 500) {
        throw appError('provider', 'provider/server-error', 'HTTP 500', { retryable: true });
      }
      if (reply.status >= 400) throw appError('provider', 'provider/unauthorized', 'HTTP 401');
      const texts = reply.texts ?? [];
      if (texts.length !== batch.length) throw badResponseError('Item count mismatch');
      for (const [index, text] of texts.entries()) yield { type: 'item', index, text };
    },
  };
}

const MT = fakeAdapter('mt');
const MT4 = fakeAdapter('mt', 4);
const LLM = fakeAdapter('llm');

const CONTEXT: TaskContext = {
  source: 'auto',
  target: 'zh-CN',
  settings: { baseURL: 'https://api.test/v1', model: 'm' },
  prompt: PROMPT,
};

interface SubmitOptions {
  caller?: string;
  adapter?: ProviderAdapter;
  engine?: string;
  cooldownKey?: string;
  deadlineMs?: number;
  /** A stream submission: someone is waiting for it. */
  interactive?: boolean;
  renew?: boolean;
  awaited?: boolean;
  whole?: boolean;
}

function setup(
  options: { honorAbort?: boolean; random?: () => number; fetch?: typeof fetch } = {},
) {
  const net = createNetwork(options);
  const persisted: CacheEntry[] = [];
  /** One entry per persist call. */
  const writes: CacheEntry[][] = [];
  const scheduler = createScheduler({
    fetch: options.fetch ?? net.fetch,
    random: options.random ?? (() => 0),
  });
  function submit(
    texts: string[],
    submitOptions: SubmitOptions = {},
    target: Scheduler = scheduler,
  ) {
    const controller = new AbortController();
    const results: (ItemOutcome | undefined)[] = texts.map(() => undefined);
    const outcomes = target.submit({
      caller: submitOptions.caller ?? 'A',
      signal: controller.signal,
      engine: submitOptions.engine ?? 'google',
      cooldownKey: submitOptions.cooldownKey,
      adapter: submitOptions.adapter ?? MT,
      context: CONTEXT,
      segments: texts.map((text) => ({ key: `k:${text}`, text })),
      persist: (entries) => {
        writes.push([...entries]);
        persisted.push(...entries);
      },
      deadlineMs: submitOptions.deadlineMs,
      awaited: submitOptions.awaited,
      renew: submitOptions.renew,
      whole: submitOptions.whole,
      ...(submitOptions.interactive && { onReset: () => undefined }),
    });
    outcomes.forEach((outcome, index) => {
      void outcome.then((result) => {
        results[index] = result;
      });
    });
    return { results, cancel: () => controller.abort() };
  }
  return { net, scheduler, persisted, writes, submit };
}

/** Not faked by the tests (they fake setTimeout only), so it runs after pending promise jobs. */
const macrotask = (globalThis as unknown as { setImmediate(callback: () => void): void })
  .setImmediate;

async function flush() {
  for (let i = 0; i < 3; i += 1) await new Promise<void>((resolve) => macrotask(resolve));
}

/** Advances fake time to an absolute millisecond (time starts at 0). */
async function at(time: number) {
  await vi.advanceTimersByTimeAsync(Math.max(0, time - Date.now()));
  await flush();
}

// LLM page items also carry a verdict (see 'scheduler: revoking items delivered early').
const ok = (text: string) => expect.objectContaining({ ok: true, text });
const err = (code: string) => ({ ok: false, error: expect.objectContaining({ code }) });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

// ------------------------------------------------------------ tests

describe('scheduler: concurrency and pacing', () => {
  it('keeps real in-flight MT requests at or below 6', async () => {
    const { net, scheduler, submit } = setup();
    submit(Array.from({ length: 10 }, (_, i) => `t${i}`));
    await at(2000);
    expect(net.calls).toHaveLength(6);
    expect(net.inFlight()).toBe(6);
    expect(scheduler.inspect().active.mt).toBe(6);

    net.calls[0]?.echo();
    await at(2100);
    expect(net.calls).toHaveLength(7);
    expect(net.inFlight()).toBe(6);
  });

  it('keeps real in-flight LLM requests at or below 3', async () => {
    const { net, scheduler, submit } = setup();
    submit(['a', 'b', 'c', 'd', 'e'], { adapter: LLM, engine: 'openai' });
    await at(5000);
    expect(net.calls).toHaveLength(3);
    expect(scheduler.inspect().active.llm).toBe(3);
    net.calls[1]?.echo();
    await at(6000);
    expect(net.calls).toHaveLength(4);
    expect(net.inFlight()).toBe(3);
  });

  it('spaces request starts by the per-kind interval', async () => {
    const mt = setup();
    mt.submit(['a', 'b', 'c']);
    await at(1000);
    expect(mt.net.calls.map((call) => call.at)).toEqual([0, 50, 100]);

    vi.setSystemTime(0);
    const llm = setup();
    llm.submit(['a', 'b', 'c'], { adapter: LLM, engine: 'openai' });
    await at(199);
    expect(llm.net.calls).toHaveLength(1);
    await at(1000);
    expect(llm.net.calls.map((call) => call.at)).toEqual([0, 200, 400]);
  });

  it('holds the slot after a cancel until the aborted fetch has settled', async () => {
    const { net, scheduler, submit } = setup({ honorAbort: false });
    const a = submit(['a1', 'a2', 'a3'], { adapter: LLM, engine: 'openai' });
    await at(500);
    const b = submit(['b1'], { caller: 'B', adapter: LLM, engine: 'openai' });
    await at(1000);
    expect(net.bodies()).toEqual([['a1'], ['a2'], ['a3']]);

    a.cancel();
    await at(1001);
    expect(a.results).toEqual([
      err('network/aborted'),
      err('network/aborted'),
      err('network/aborted'),
    ]);
    expect(net.aborts()).toBe(3);
    // The network has not let go yet: the slots stay taken and B keeps waiting.
    expect(net.inFlight()).toBe(3);
    expect(scheduler.inspect().active.llm).toBe(3);
    await at(20_000);
    expect(net.calls).toHaveLength(3);

    net.calls[0]?.fail();
    await at(20_500);
    expect(net.calls).toHaveLength(4);
    expect(net.calls[3]?.texts).toEqual(['b1']);
    expect(scheduler.inspect().active.llm).toBe(3);
    net.calls[3]?.echo();
    await at(21_000);
    expect(b.results).toEqual([ok('T:b1')]);
  });

  it('holds the slot after a header timeout until the aborted fetch has settled', async () => {
    const { net, scheduler, submit } = setup({ honorAbort: false });
    submit(['a1', 'a2', 'a3'], { adapter: LLM, engine: 'openai' });
    await at(25_400);
    expect(net.aborts()).toBe(3);
    // Retries became due at ~26s, but the timed-out fetches still occupy every slot.
    await at(40_000);
    expect(net.calls).toHaveLength(3);
    expect(scheduler.inspect()).toMatchObject({ active: { llm: 3 }, queued: 3 });

    net.calls[0]?.fail();
    await at(40_100);
    expect(net.calls).toHaveLength(4);
    expect([['a1'], ['a2'], ['a3']]).toContainEqual(net.calls[3]?.texts);
  });
});

describe('scheduler: retries', () => {
  it('retries a retryable error once after 1s x 2^n plus jitter', async () => {
    const { net, submit } = setup({ random: () => 0.5 });
    const { results } = submit(['a']);
    await at(0);
    net.calls[0]?.reply({ status: 500 });
    await at(1049);
    expect(net.calls).toHaveLength(1);
    await at(1050); // 1000 * (1 + 0.5 * 10%)
    expect(net.calls).toHaveLength(2);
    net.calls[1]?.reply({ status: 500 });
    await at(10_000);
    expect(net.calls).toHaveLength(2);
    expect(results).toEqual([err('provider/server-error')]);
  });

  it('keeps jitter within 10%', async () => {
    const { net, submit } = setup({ random: () => 0.999 });
    submit(['a']);
    await at(0);
    net.calls[0]?.reply({ status: 500 });
    await at(1098);
    expect(net.calls).toHaveLength(1);
    await at(1100); // 1000 * (1 + 0.999 * 10%) = 1099.9
    expect(net.calls).toHaveLength(2);
  });

  it('prefers retryAfterMs over the backoff', async () => {
    const { net, submit } = setup();
    const { results } = submit(['a']);
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 5000 });
    await at(4999);
    expect(net.calls).toHaveLength(1);
    await at(5000);
    expect(net.calls).toHaveLength(2);
    net.calls[1]?.echo();
    await at(5100);
    expect(results).toEqual([ok('T:a')]);
  });

  it('does not retry non-retryable errors', async () => {
    const { net, submit } = setup();
    const { results } = submit(['a']);
    await at(0);
    net.calls[0]?.reply({ status: 401 });
    await at(0);
    expect(results).toEqual([err('provider/unauthorized')]);
    await at(10_000);
    expect(net.calls).toHaveLength(1);
  });

  it('gives up when the retry wait would pass the deadline, and says why', async () => {
    const { net, scheduler, submit } = setup();
    const { results } = submit(['a']);
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 40_000 }); // MT deadline is 30s
    await at(1);
    expect(results).toEqual([err('rate-limit/too-many-requests')]);
    expect(scheduler.inspect()).toMatchObject({ waiting: 0, queued: 0, segments: 0 });
    await at(60_000);
    expect(net.calls).toHaveLength(1);
  });
});

describe('scheduler: timeouts', () => {
  it('aborts the fetch when response headers take too long', async () => {
    const { net, submit } = setup();
    const { results } = submit(['a']);
    await at(14_999);
    expect(net.aborts()).toBe(0);
    await at(15_000);
    expect(net.aborts()).toBe(1);
    expect(results).toEqual([undefined]); // retryable: the retry is pending
    await at(16_000);
    expect(net.calls).toHaveLength(2);
  });

  it('honors a shorter per-request deadline (connection tests)', async () => {
    const { net, scheduler, submit } = setup();
    const { results } = submit(['a'], { deadlineMs: 5_000 });
    await at(4_999);
    expect(results).toEqual([undefined]);
    await at(5_000);
    expect(results).toEqual([err('network/timeout')]);
    expect(net.aborts()).toBe(1);
    expect(scheduler.inspect()).toMatchObject({ active: { mt: 0 }, segments: 0 });
  });

  it('runs the segment deadline across retries and splits, then ends', async () => {
    const { net, scheduler, submit } = setup();
    const { results } = submit(['a', 'b'], { adapter: MT4 });
    await at(10_000);
    net.calls[0]?.reply({ status: 200, texts: ['only one'] }); // malformed: split
    await at(10_050);
    expect(net.bodies()).toEqual([['a', 'b'], ['a'], ['b']]);
    // Each half times out waiting for headers (25s / 25.05s) and is retried 1s later.
    await at(26_050);
    expect(net.calls).toHaveLength(5);
    expect(net.aborts()).toBe(2);

    await at(29_999);
    expect(results).toEqual([undefined, undefined]);
    await at(30_000);
    expect(results).toEqual([err('network/timeout'), err('network/timeout')]);
    expect(net.aborts()).toBe(4);
    expect(net.inFlight()).toBe(0);
    expect(scheduler.inspect()).toMatchObject({ active: { mt: 0 }, queued: 0, segments: 0 });
  });

  describe('LLM idle timeout', () => {
    const adapter = createOpenAICompatAdapter();
    const OUTPUT = JSON.stringify([{ i: 0, t: '你好' }]);
    const delta = `data: ${JSON.stringify({ choices: [{ delta: { content: OUTPUT } }] })}\n\n`;

    function streamingFetch() {
      const streams: { push(text: string): void; close(): void; cancelled: boolean }[] = [];
      const fn = vi.fn(async () => {
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const handle = {
          cancelled: false,
          push: (text: string) => controller?.enqueue(new TextEncoder().encode(text)),
          close: () => controller?.close(),
        };
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
          },
          cancel() {
            handle.cancelled = true;
          },
        });
        streams.push(handle);
        return new Response(stream, { status: 200 });
      });
      return { fetch: fn as unknown as typeof fetch, fn, streams };
    }

    it('does not count the wait before the first chunk', async () => {
      const network = streamingFetch();
      const { submit } = setup({ fetch: network.fetch });
      const { results } = submit(['hello'], { adapter, engine: 'openai' });
      // Longer than both the 25s header timeout and the 60s idle timeout.
      await at(100_000);
      expect(network.streams[0]?.cancelled).toBe(false);
      network.streams[0]?.push(delta);
      network.streams[0]?.push('data: [DONE]\n\n');
      await at(100_001);
      expect(results).toEqual([ok('你好')]);
      expect(network.fn).toHaveBeenCalledTimes(1);
    });

    it('fails an attempt after 60s without data once data has started', async () => {
      const network = streamingFetch();
      const { submit } = setup({ fetch: network.fetch });
      submit(['hello'], { adapter, engine: 'openai' });
      await at(1000);
      network.streams[0]?.push(': keep-alive\n\n');
      await at(60_999);
      expect(network.streams[0]?.cancelled).toBe(false);
      await at(61_000);
      expect(network.streams[0]?.cancelled).toBe(true);
      await at(62_000); // retried after the 1s backoff
      expect(network.fn).toHaveBeenCalledTimes(2);
    });
  });
});

describe('scheduler: rate-limit cooldown', () => {
  it('pauses the engine after a 429, then lets a single probe through', async () => {
    const { net, submit } = setup();
    const { results } = submit(['a', 'b', 'c', 'd']);
    const other = submit(['x'], { caller: 'B', engine: 'gemini' });
    await at(0);
    net.calls[0]?.reply({ status: 429 }); // no retry-after: 2s cooldown
    await at(1999);
    // Only the other engine went ahead.
    expect(net.bodies()).toEqual([['a'], ['x']]);
    await at(2000);
    expect(net.bodies()).toEqual([['a'], ['x'], ['a']]);
    await at(5000);
    expect(net.calls).toHaveLength(3); // nothing else while the probe is out

    net.calls[2]?.echo();
    await at(5200);
    expect(net.bodies().slice(3)).toEqual([['b'], ['c'], ['d']]);
    expect(results[0]).toEqual(ok('T:a'));
    expect(other.results).toEqual([undefined]);
  });

  it('cools down again when the probe is rate limited', async () => {
    const { net, submit } = setup();
    const { results } = submit(['a', 'b', 'c']);
    await at(0);
    net.calls[0]?.reply({ status: 429 });
    await at(2000);
    net.calls[1]?.reply({ status: 429, retryAfterMs: 3000 }); // a has no retry left
    await at(2001);
    expect(results[0]).toEqual(err('rate-limit/too-many-requests'));
    await at(4999);
    expect(net.calls).toHaveLength(2);
    await at(5001);
    expect(net.bodies()).toEqual([['a'], ['a'], ['b']]);
    await at(8000);
    expect(net.calls).toHaveLength(3);
  });

  it('does not let a request started before the 429 end the recovery', async () => {
    const { net, submit } = setup();
    submit(['a', 'b', 'c', 'd']);
    await at(50);
    expect(net.calls).toHaveLength(2);
    net.calls[0]?.reply({ status: 429 });
    await at(100);
    net.calls[1]?.echo(); // late success from before the 429
    await at(2100);
    // Still recovering: exactly one probe (a's retry).
    expect(net.bodies()).toEqual([['a'], ['b'], ['a']]);
    await at(4000);
    expect(net.calls).toHaveLength(3);
  });
});

describe('scheduler: cooldown hardening', () => {
  it('caps an oversized retry-after at 60s and does not spin the wake timer', async () => {
    const { net, submit } = setup();
    submit(['a', 'b'], { adapter: LLM, engine: 'openai' });
    await at(0);
    expect(net.calls).toHaveLength(1);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 10 ** 10 });
    await at(1000);
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await at(30_000);
    expect(timers.mock.calls.length).toBeLessThan(5);
    timers.mockRestore();
    await at(59_999);
    expect(net.calls).toHaveLength(1);
    await at(60_000);
    expect(net.bodies()).toEqual([['a'], ['b']]);
  });

  it('blames the rate limit for what its pause kept waiting past the deadline', async () => {
    const { net, submit } = setup();
    const { results } = submit(['a', 'b']);
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 60_000 }); // MT deadline is 30s
    await at(30_000);
    expect(results).toEqual([
      err('rate-limit/too-many-requests'),
      err('rate-limit/too-many-requests'),
    ]);
    // Once it has recovered, a timeout is a timeout again.
    await at(60_000);
    const probe = submit(['e']);
    await at(60_100);
    net.calls.at(-1)?.echo();
    await at(60_200);
    expect(probe.results).toEqual([ok('T:e')]);
    const slow = submit(['f'], { deadlineMs: 5000 });
    await at(65_300);
    expect(slow.results).toEqual([err('network/timeout')]);
  });

  it('does not blame a rate limit that was over before the wait began', async () => {
    const { net, submit } = setup();
    submit(['a']);
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 1000 });
    await at(1000);
    net.calls[1]?.reply({ status: 429, retryAfterMs: 1000 }); // the last attempt of a
    // From now on nothing answers: one probe hangs, the others wait for it.
    await at(5000);
    const { results } = submit(['b', 'c', 'd']);
    await at(35_000);
    // As the probe's time runs out, c takes its place and gets its own 30 s.
    expect(results).toEqual([err('network/timeout'), undefined, err('network/timeout')]);
    await at(65_000);
    expect(results).toEqual(Array(3).fill(err('network/timeout')));
  });

  it('keeps cooldowns of different cooldown keys apart', async () => {
    const { net, submit } = setup();
    submit(['t'], { caller: 'test', engine: 'openai', cooldownKey: 'test:1' });
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 30_000 });
    await at(10);
    const real = submit(['a', 'b'], {
      engine: 'openai',
      cooldownKey: 'openai|https://api.openai.com',
    });
    await at(200);
    expect(net.bodies()).toEqual([['t'], ['a'], ['b']]);
    net.calls[1]?.echo();
    await at(250);
    expect(real.results[0]).toEqual(ok('T:a'));
  });

  it.each([401, 503])('stays in recovery when the probe answers %i', async (status) => {
    const { net, submit } = setup();
    submit(['a', 'b', 'c', 'd']);
    await at(0);
    net.calls[0]?.reply({ status: 429 }); // 2s cooldown; a retries as the probe
    await at(2000);
    expect(net.bodies()).toEqual([['a'], ['a']]);
    net.calls[1]?.reply({ status }); // a has used its retry
    await at(2100);
    // Still recovering: only the next probe goes out.
    expect(net.bodies()).toEqual([['a'], ['a'], ['b']]);
    await at(5000);
    expect(net.calls).toHaveLength(3);
    net.calls[2]?.echo(); // a successful probe ends recovery
    await at(5200);
    expect(net.bodies().slice(3)).toEqual([['c'], ['d']]);
  });
});

describe('scheduler: truncated and blocked batches', () => {
  it.each(['provider/output-truncated', 'provider/content-blocked'] as const)(
    'splits a batch failing with %s down to the offending item, without retrying',
    async (code) => {
      const calls: string[][] = [];
      const adapter: ProviderAdapter = {
        kind: 'mt',
        limits: { maxItems: 4, maxChars: 100_000 },
        async *translate(batch) {
          calls.push([...batch]);
          if (batch.includes('c')) throw appError('provider', code, 'x');
          for (const [index, text] of batch.entries())
            yield { type: 'item', index, text: `T:${text}` };
        },
      };
      const { submit } = setup();
      const { results } = submit(['a', 'b', 'c', 'd'], { adapter });
      await at(1000);
      expect(results).toEqual([ok('T:a'), ok('T:b'), err(code), ok('T:d')]);
      expect(calls).toEqual([['a', 'b', 'c', 'd'], ['a', 'b'], ['c', 'd'], ['c'], ['d']]);
    },
  );
});

describe('scheduler: LLM replies with inline reasoning', () => {
  it('translates the batch in one request when the reasoning quotes an array', async () => {
    const fn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const input = JSON.parse(body.messages[1]?.content.replace('USER ', '') ?? '[]') as {
        i: number;
      }[];
      const items = input.map(({ i }) => ({ i, t: `译${i}` }));
      const content = `<think>Input looks like [{"i":0,...}]. OK.</think>\n${JSON.stringify(items)}`;
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    });
    const { submit } = setup({ fetch: fn as unknown as typeof fetch });
    const { results } = submit(['a', 'b', 'c', 'd'], {
      adapter: createOpenAICompatAdapter(),
      engine: 'openai',
    });
    await at(5000);
    expect(results).toEqual([ok('译0'), ok('译1'), ok('译2'), ok('译3')]);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('scheduler: fairness', () => {
  it('rotates between callers', async () => {
    const { net, submit } = setup();
    submit(['a0', 'a1', 'a2']);
    submit(['b0', 'b1', 'b2'], { caller: 'B' });
    await at(1000);
    expect(net.bodies().flat()).toEqual(['a0', 'b0', 'a1', 'b1', 'a2', 'b2']);
  });

  it('does not let a large caller starve a later one', async () => {
    const { net, submit } = setup();
    submit(
      Array.from({ length: 20 }, (_, i) => `a${i}`),
      { adapter: LLM, engine: 'openai' },
    );
    await at(500);
    const late = submit(['b0'], { caller: 'B', adapter: LLM, engine: 'openai' });
    await at(1000);
    expect(net.calls).toHaveLength(3);
    net.calls[0]?.echo();
    await at(1001);
    expect(net.calls[3]?.texts).toEqual(['b0']);
    net.calls[3]?.echo();
    await at(1100);
    expect(late.results).toEqual([ok('T:b0')]);
  });
});

describe('scheduler: dedupe and subscriptions', () => {
  it('shares one request for the same key, queued or in flight', async () => {
    const { net, scheduler, submit } = setup();
    const a = submit(['x', 'y'], { adapter: LLM, engine: 'openai' });
    const queued = submit(['y'], { caller: 'B', adapter: LLM, engine: 'openai' });
    await at(0);
    expect(net.calls).toHaveLength(1); // x in flight, y queued
    const inFlight = submit(['x'], { caller: 'C', adapter: LLM, engine: 'openai' });
    expect(scheduler.inspect().segments).toBe(2);
    await at(1000);
    expect(net.bodies()).toEqual([['x'], ['y']]);
    net.calls[0]?.echo();
    net.calls[1]?.echo();
    await at(1001);
    expect(a.results).toEqual([ok('T:x'), ok('T:y')]);
    expect(queued.results).toEqual([ok('T:y')]);
    expect(inFlight.results).toEqual([ok('T:x')]);
    expect(scheduler.inspect().segments).toBe(0);
  });

  it('never adds new segments to a dispatched batch or a split half', async () => {
    const { net, submit } = setup();
    const a = submit(['a', 'b'], { adapter: MT4 });
    await at(0);
    const b = submit(['a', 'c'], { caller: 'B', adapter: MT4 });
    await at(100);
    expect(net.bodies()).toEqual([['a', 'b'], ['c']]);

    net.calls[0]?.reply({ status: 200, texts: ['x'] }); // malformed: split into [a] and [b]
    await at(200);
    expect(net.bodies().slice(2)).toEqual([['a'], ['b']]);
    const c = submit(['b', 'd'], { caller: 'C', adapter: MT4 });
    await at(300);
    expect(net.bodies().slice(4)).toEqual([['d']]);

    for (const call of net.calls.slice(1)) call.echo();
    await at(400);
    expect(a.results).toEqual([ok('T:a'), ok('T:b')]);
    expect(b.results).toEqual([ok('T:a'), ok('T:c')]);
    expect(c.results).toEqual([ok('T:b'), ok('T:d')]);
  });

  it('keeps a batch running while any segment has a subscriber, and caches orphans', async () => {
    const { net, scheduler, persisted, submit } = setup();
    const a = submit(['a', 'b'], { adapter: MT4 });
    const b = submit(['b'], { caller: 'B', adapter: MT4 });
    await at(0);
    a.cancel();
    await at(1);
    expect(a.results).toEqual([err('network/aborted'), err('network/aborted')]);
    expect(net.aborts()).toBe(0);
    expect(scheduler.inspect().active.mt).toBe(1);

    net.calls[0]?.echo();
    await at(2);
    expect(b.results).toEqual([ok('T:b')]);
    expect(persisted).toEqual([
      { key: 'k:a', text: 'T:a' },
      { key: 'k:b', text: 'T:b' },
    ]);
  });

  it('aborts the request once every segment has lost its subscribers', async () => {
    const { net, scheduler, persisted, submit } = setup();
    const a = submit(['a', 'b'], { adapter: MT4 });
    const b = submit(['b'], { caller: 'B', adapter: MT4 });
    await at(0);
    a.cancel();
    await at(1);
    expect(net.aborts()).toBe(0);
    b.cancel();
    await at(2);
    expect(net.aborts()).toBe(1);
    expect(net.calls[0]?.signal.aborted).toBe(true);
    expect(scheduler.inspect()).toMatchObject({ active: { mt: 0 }, segments: 0, queued: 0 });
    expect(persisted).toEqual([]);
    // The keys are free again: a new caller gets a fresh request.
    submit(['a'], { caller: 'C', adapter: MT4 });
    await at(100);
    expect(net.calls).toHaveLength(2);
  });

  it('drops queued halves nobody waits for, keeps halves a newcomer subscribed to', async () => {
    const { net, persisted, submit } = setup();
    const a = submit(['a', 'b', 'c', 'd'], { adapter: MT4 });
    await at(0);
    net.calls[0]?.reply({ status: 200, texts: ['x'] }); // split while the halves wait for the interval
    await at(10);
    const b = submit(['c', 'e'], { caller: 'B', adapter: MT4 });
    a.cancel();
    await at(1000);
    expect(net.bodies()).toEqual([['a', 'b', 'c', 'd'], ['c', 'd'], ['e']]);
    expect(net.aborts()).toBe(0);
    net.calls[1]?.echo();
    net.calls[2]?.echo();
    await at(1001);
    expect(b.results).toEqual([ok('T:c'), ok('T:e')]);
    expect(persisted.map((entry) => entry.key).sort()).toEqual(['k:c', 'k:d', 'k:e']);
  });

  it('does not dispatch a split half whose segments were abandoned before the split', async () => {
    const { net, persisted, submit } = setup();
    const a = submit(['a', 'b', 'c', 'd'], { adapter: MT4 });
    const b = submit(['c', 'd'], { caller: 'B', adapter: MT4 });
    await at(0);
    a.cancel(); // the batch keeps running for B
    await at(1);
    expect(net.aborts()).toBe(0);
    net.calls[0]?.reply({ status: 200, texts: ['x'] });
    await at(1000);
    expect(net.bodies()).toEqual([
      ['a', 'b', 'c', 'd'],
      ['c', 'd'],
    ]);
    net.calls[1]?.echo();
    await at(1001);
    expect(b.results).toEqual([ok('T:c'), ok('T:d')]);
    expect(persisted.map((entry) => entry.key)).toEqual(['k:c', 'k:d']);
  });

  it('aborts an in-flight half when its subscribers cancel; newcomers subscribe to the other', async () => {
    const { net, scheduler, persisted, submit } = setup();
    const a = submit(['a', 'b', 'c', 'd'], { adapter: MT4 });
    const b = submit(['c', 'd'], { caller: 'B', adapter: MT4 });
    await at(0);
    net.calls[0]?.reply({ status: 200, texts: ['x'] });
    await at(100);
    expect(net.bodies().slice(1)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);

    a.cancel();
    await at(101);
    expect(net.calls[1]?.aborted).toBe(true);
    expect(net.calls[2]?.aborted).toBe(false);
    expect(net.aborts()).toBe(1);

    const late = submit(['d'], { caller: 'C', adapter: MT4 }); // joins the running half
    const fresh = submit(['a'], { caller: 'D', adapter: MT4 }); // its half was abandoned
    await at(200);
    expect(net.bodies().slice(3)).toEqual([['a']]);
    expect(scheduler.inspect().active.mt).toBe(2);

    net.calls[2]?.echo();
    net.calls[3]?.echo();
    await at(201);
    expect(b.results).toEqual([ok('T:c'), ok('T:d')]);
    expect(late.results).toEqual([ok('T:d')]);
    expect(fresh.results).toEqual([ok('T:a')]);
    expect(persisted.map((entry) => entry.key).sort()).toEqual(['k:a', 'k:c', 'k:d']);
  });

  it('reports an empty translation as an error and does not cache it', async () => {
    const { net, persisted, submit } = setup();
    const { results } = submit(['a', 'b'], { adapter: MT4 });
    await at(0);
    net.calls[0]?.reply({ status: 200, texts: ['T:a', ' ​ '] });
    await at(1);
    expect(results).toEqual([ok('T:a'), err('validation/empty-translation')]);
    expect(persisted).toEqual([{ key: 'k:a', text: 'T:a' }]);
  });

  it('returns a translation that echoes source sentences but does not cache it', async () => {
    const { net, persisted, submit } = setup();
    const source =
      'Use chat to explore and iterate. Once you find a way of working you want, put it in an SOP.';
    const echoed =
      '使用聊天来探索和迭代。 Once you find a way of working you want, put it in an SOP.';
    const { results } = submit([source, 'b'], { adapter: MT4 });
    await at(0);
    net.calls[0]?.reply({ status: 200, texts: [echoed, 'T:b'] });
    await at(1);
    expect(results).toEqual([ok(echoed), ok('T:b')]);
    expect(persisted).toEqual([{ key: 'k:b', text: 'T:b' }]);
  });
});

describe('scheduler: lifecycle', () => {
  it('starts empty on a new instance (SW restart)', async () => {
    const { net, scheduler, submit } = setup();
    submit(['a', 'b'], { adapter: LLM, engine: 'openai' });
    submit(['c'], { caller: 'B', adapter: LLM, engine: 'openai' });
    await at(100);
    expect(scheduler.inspect()).toMatchObject({ active: { llm: 1 }, segments: 3, callers: 2 });

    const restarted = createScheduler({ fetch: net.fetch });
    expect(restarted.inspect()).toEqual({
      active: { mt: 0, llm: 0 },
      queued: 0,
      waiting: 0,
      segments: 0,
      callers: 0,
    });
    const again = submit(['a'], { caller: 'A2', adapter: LLM, engine: 'openai' }, restarted);
    await at(101);
    expect(net.calls).toHaveLength(2); // no dedupe with the old instance
    net.calls[1]?.echo();
    await at(102);
    expect(again.results).toEqual([ok('T:a')]);
  });

  it('uses the documented limits', () => {
    expect(SCHEDULER_LIMITS.mt).toMatchObject({
      concurrency: 6,
      intervalMs: 50,
      headerTimeoutMs: 15_000,
      queueMs: 30_000,
      deadlineMs: 30_000,
    });
    expect(SCHEDULER_LIMITS.llm).toMatchObject({
      concurrency: 3,
      intervalMs: 200,
      headerTimeoutMs: 25_000,
      idleTimeoutMs: 60_000,
      queueMs: 900_000,
      deadlineMs: 180_000,
    });
  });
});

// ------------------------------------------------------------ streaming

interface StreamCall {
  texts: string[];
  signal: AbortSignal;
  push(delta: string): void;
  end(text?: string): void;
  fail(error: ReturnType<typeof appError>): void;
}

/** LLM adapter whose increments the test pushes by hand; it never fetches. */
function streamingAdapter(kind: 'mt' | 'llm' = 'llm') {
  const streams: StreamCall[] = [];
  const adapter: ProviderAdapter = {
    kind,
    limits: { maxItems: 20, maxChars: 100_000 },
    async *translate(batch, ctx) {
      const queue: (ProviderEvent | ReturnType<typeof appError>)[] = [];
      let wake: () => void = () => undefined;
      const notify = () => wake();
      ctx.signal.addEventListener('abort', notify, { once: true });
      streams.push({
        texts: batch,
        signal: ctx.signal,
        push: (delta) => {
          queue.push({ type: 'delta', index: 0, delta });
          notify();
        },
        end: (text = `T:${batch[0]}`) => {
          batch.forEach((_, index) => {
            queue.push({ type: 'item', index, text: index === 0 ? text : `T:${batch[index]}` });
          });
          notify();
        },
        fail: (error) => {
          queue.push(error);
          notify();
        },
      });
      let items = 0;
      while (items < batch.length) {
        if (ctx.signal.aborted) throw abortedError();
        const next = queue.shift();
        if (next === undefined) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        if (!('type' in next)) throw next;
        if (next.type === 'item') items += 1;
        yield next;
      }
    },
  };
  return { adapter, streams };
}

const serverError = () =>
  appError('provider', 'provider/server-error', 'HTTP 500', { retryable: true });

function submitStream(
  scheduler: Scheduler,
  texts: string[],
  options: { caller?: string; adapter: ProviderAdapter; listen?: boolean },
) {
  const controller = new AbortController();
  const events: string[] = [];
  const results: (ItemOutcome | undefined)[] = texts.map(() => undefined);
  const listen = options.listen ?? true;
  const outcomes = scheduler.submit({
    caller: options.caller ?? 'S',
    signal: controller.signal,
    engine: 'openai',
    adapter: options.adapter,
    context: CONTEXT,
    segments: texts.map((text) => ({ key: `k:${text}`, text })),
    onDelta: listen ? (key, delta) => events.push(`${key} +${delta}`) : undefined,
    onReset: listen ? (key) => events.push(`${key} reset`) : undefined,
  });
  outcomes.forEach((outcome, index) => {
    void outcome.then((result) => {
      results[index] = result;
      events.push(`${texts[index]} final`);
    });
  });
  return { events, results, cancel: () => controller.abort() };
}

describe('scheduler: streaming', () => {
  it('resets, then forwards increments at most every 50ms, flushing before the result', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const s = submitStream(scheduler, ['x'], { adapter });
    await at(0);
    const stream = streams[0] as StreamCall;
    stream.push('a');
    await at(0);
    expect(s.events).toEqual(['k:x reset', 'k:x +a']);
    await at(10);
    stream.push('b');
    await at(20);
    stream.push('c');
    await at(49);
    expect(s.events).toEqual(['k:x reset', 'k:x +a']);
    await at(50);
    expect(s.events).toEqual(['k:x reset', 'k:x +a', 'k:x +bc']);
    await at(120);
    stream.push('d');
    await at(120);
    expect(s.events.at(-1)).toBe('k:x +d');
    stream.push('e');
    stream.end('abcde');
    await at(130);
    expect(s.events.slice(-2)).toEqual(['k:x +e', 'x final']);
    expect(s.results).toEqual([ok('abcde')]);
    expect(SCHEDULER_STREAM.flushMs).toBe(50);
  });

  it('resets before every attempt and never replays the failed attempt', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const s = submitStream(scheduler, ['x'], { adapter });
    await at(0);
    streams[0]?.push('半');
    await at(10);
    streams[0]?.push('截');
    streams[0]?.fail(serverError());
    await at(100);
    expect(s.events).toEqual(['k:x reset', 'k:x +半']);
    // Failed at 10ms; the retry waits 1s (no jitter in these tests).
    await at(1009);
    expect(streams).toHaveLength(1);
    await at(1010);
    expect(streams).toHaveLength(2);
    expect(s.events).toEqual(['k:x reset', 'k:x +半', 'k:x reset']);
    streams[1]?.push('全文');
    streams[1]?.end('全文');
    await at(1100);
    expect(s.events).toEqual(['k:x reset', 'k:x +半', 'k:x reset', 'k:x +全文', 'x final']);
    expect(s.results).toEqual([ok('全文')]);
  });

  it('ends a runaway stream with output-truncated past max(2000, 8 x source)', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const s = submitStream(scheduler, ['hi'], { adapter });
    await at(0);
    streams[0]?.push('x'.repeat(1500));
    streams[0]?.push('x'.repeat(501));
    await at(10);
    expect(s.results).toEqual([err('provider/output-truncated')]);
    await at(5000);
    expect(streams).toHaveLength(1);

    // Exactly at the cap passes: 2000 chars for a short source.
    const exact = submitStream(scheduler, ['hi2'], { adapter });
    await at(5000);
    streams[1]?.push('x'.repeat(2000));
    streams[1]?.end('done');
    await at(5100);
    expect(exact.results).toEqual([ok('done')]);

    const long = 'y'.repeat(500);
    const t = submitStream(scheduler, [long], { adapter });
    await at(5300);
    streams[2]?.push('z'.repeat(4000));
    streams[2]?.end('done');
    await at(5400);
    expect(t.results).toEqual([ok('done')]);
  });

  it('an interactive job waits out a cooldown too (it skips only the start interval)', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    submitStream(scheduler, ['x'], { adapter });
    await at(0);
    streams[0]?.fail(
      appError('rate-limit', 'rate-limit/too-many-requests', 'HTTP 429', {
        retryable: true,
        retryAfterMs: 3000,
      }),
    );
    await at(100);
    // A new card's request on the same engine, mid-cooldown.
    const late = submitStream(scheduler, ['y'], { caller: 'T', adapter });
    await at(2999);
    expect(streams).toHaveLength(1);
    expect(late.events).toEqual([]);
    await at(3001);
    // Cooldown over: one probe at a time.
    expect(streams).toHaveLength(2);
  });

  it('runs every stream segment as a batch of its own', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    submitStream(scheduler, ['a', 'b'], { adapter, caller: 'P', listen: false });
    submitStream(scheduler, ['c', 'd'], { adapter });
    await at(1000);
    expect(streams.map((stream) => stream.texts)).toEqual([['a', 'b'], ['c'], ['d']]);
  });

  it('starts a stream before queued jobs of every caller', async () => {
    const { net, scheduler, submit } = setup();
    submit(Array.from({ length: 8 }, (_, i) => `a${i}`));
    await at(1000);
    expect(net.calls).toHaveLength(6);
    // B is next in the round-robin turn when the slot frees up.
    submit(['b0'], { caller: 'B' });
    const { adapter, streams } = streamingAdapter('mt');
    submitStream(scheduler, ['s'], { adapter });
    await at(1100);
    expect(streams).toHaveLength(0);
    net.calls[0]?.echo();
    await at(1200);
    expect(streams.map((stream) => stream.texts)).toEqual([['s']]);
    expect(net.calls).toHaveLength(6);
  });

  it('starts a stream right after a page request starts, without the LLM start interval', async () => {
    const { net, scheduler, submit } = setup();
    submit(['a', 'b', 'c'], { adapter: LLM, engine: 'openai' });
    await at(10);
    expect(net.calls.map((call) => call.at)).toEqual([0]);
    const { adapter, streams } = streamingAdapter();
    submitStream(scheduler, ['s'], { adapter });
    await at(10);
    // Not held until 200ms: the card's first token does not wait for the page's pacing.
    expect(streams).toHaveLength(1);
    streams[0]?.end();
    // The page requests keep their own pace, untouched by the stream's start.
    await at(1000);
    expect(net.calls.map((call) => call.at)).toEqual([0, 200, 400]);
  });

  it('starts a stream at once on the reserved LLM slot while 3 page requests run', async () => {
    const { net, scheduler, submit } = setup();
    submit(['a', 'b', 'c', 'd'], { adapter: LLM, engine: 'openai' });
    await at(1000);
    expect(net.calls).toHaveLength(3);
    const { adapter, streams } = streamingAdapter();
    const first = submitStream(scheduler, ['s1'], { adapter });
    await at(1000);
    expect(streams).toHaveLength(1);
    expect(scheduler.inspect().active.llm).toBe(4);
    // Only one reserved slot, and page requests never take it.
    submitStream(scheduler, ['s2'], { adapter, caller: 'S2' });
    await at(2000);
    expect(streams).toHaveLength(1);
    streams[0]?.end();
    await at(2100);
    expect(first.results).toEqual([ok('T:s1')]);
    expect(streams).toHaveLength(2);
    streams[1]?.end();
    await at(2200);
    expect(net.calls).toHaveLength(3);
    expect(scheduler.inspect()).toMatchObject({ queued: 1, active: { llm: 3 } });
  });

  it('gives a caller that joins an in-flight segment only the final result', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const first = submitStream(scheduler, ['x'], { adapter });
    await at(0);
    streams[0]?.push('a');
    await at(10);
    const joined = submitStream(scheduler, ['x'], { adapter, caller: 'S2' });
    streams[0]?.push('b');
    streams[0]?.end('ab');
    await at(100);
    expect(streams).toHaveLength(1);
    expect(first.events).toEqual(['k:x reset', 'k:x +a', 'k:x +b', 'x final']);
    expect(joined.events).toEqual(['x final']);
    expect(joined.results).toEqual([ok('ab')]);
  });

  it('promotes a queued page job to the front and the reserved slot when a stream joins it', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    for (const text of ['a', 'b', 'c', 'e', 'd']) {
      submitStream(scheduler, [text], { adapter, caller: 'P', listen: false });
    }
    await at(1000);
    expect(streams.map((stream) => stream.texts)).toEqual([['a'], ['b'], ['c']]);
    expect(scheduler.inspect()).toMatchObject({ queued: 2, active: { llm: 3 } });

    const joined = submitStream(scheduler, ['d'], { adapter, caller: 'S' });
    await at(1100);
    // d starts at once on the reserved slot, ahead of e; it is not stuck behind the page queue.
    expect(streams.map((stream) => stream.texts)).toEqual([['a'], ['b'], ['c'], ['d']]);
    expect(scheduler.inspect()).toMatchObject({ queued: 1, active: { llm: 4 } });
    streams[3]?.end('D');
    await at(1200);
    expect(joined.results).toEqual([ok('D')]);
    // The joiner never started the segment, so it gets only the final result.
    expect(joined.events).toEqual(['d final']);
  });

  it('keeps waiting when a stream joins a page job that already started', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    for (const text of ['a', 'b', 'c', 'd']) {
      submitStream(scheduler, [text], { adapter, caller: 'P', listen: false });
    }
    await at(1000);
    const joined = submitStream(scheduler, ['a'], { adapter, caller: 'S' });
    await at(1100);
    expect(streams).toHaveLength(3);
    streams[0]?.end('A');
    await at(1200);
    expect(joined.results).toEqual([ok('A')]);
  });

  it('cleans up a retry wait cancelled mid-stream: no timer, no reset, no delta', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const s = submitStream(scheduler, ['x'], { adapter });
    await at(0);
    streams[0]?.push('半');
    await at(10);
    streams[0]?.fail(serverError());
    await at(100);
    expect(scheduler.inspect()).toMatchObject({ waiting: 1 });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    s.cancel();
    await at(200);
    expect(s.results).toEqual([err('network/aborted')]);
    expect(scheduler.inspect()).toMatchObject({ waiting: 0, queued: 0, segments: 0 });
    expect(vi.getTimerCount()).toBe(0);
    await at(5000);
    expect(streams).toHaveLength(1);
    expect(s.events).toEqual(['k:x reset', 'k:x +半', 'x final']);
  });

  it('sends a reset but no delta for an adapter that does not stream (Google)', async () => {
    const { net, scheduler } = setup();
    const events: string[] = [];
    const controller = new AbortController();
    const [outcome] = scheduler.submit({
      caller: 'S',
      signal: controller.signal,
      engine: 'google',
      adapter: MT,
      context: CONTEXT,
      segments: [{ key: 'k:x', text: 'x' }],
      onDelta: (key, delta) => events.push(`${key} +${delta}`),
      onReset: (key) => events.push(`${key} reset`),
    });
    await at(0);
    expect(events).toEqual(['k:x reset']);
    net.calls[0]?.echo();
    await at(100);
    expect(await outcome).toEqual(ok('T:x'));
    expect(events).toEqual(['k:x reset']);
  });

  it('stops forwarding and aborts the provider on cancel', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const s = submitStream(scheduler, ['x'], { adapter });
    await at(0);
    streams[0]?.push('a');
    await at(10);
    streams[0]?.push('b');
    s.cancel();
    await at(200);
    expect(streams[0]?.signal.aborted).toBe(true);
    expect(s.results).toEqual([err('network/aborted')]);
    expect(s.events).toEqual(['k:x reset', 'k:x +a', 'x final']);
    expect(scheduler.inspect()).toMatchObject({ active: { llm: 0 }, segments: 0 });
  });
});

// ------------------------------------------------------------ items as they arrive

interface ManualCall {
  texts: string[];
  signal: AbortSignal;
  /** Yields an item; the text defaults to `T:<source>`. */
  item(index: number, text?: string): void;
  fail(error: AppError): void;
  /** Ends the attempt normally, whatever was yielded. */
  end(): void;
}

/**
 * LLM page adapter whose items the test sends one at a time. With `honorAbort: false`
 * it keeps going after an abort, like a provider that has already read the data.
 */
function manualAdapter(
  options: { honorAbort?: boolean; kind?: ProviderAdapter['kind']; maxItems?: number } = {},
) {
  const honorAbort = options.honorAbort ?? true;
  const calls: ManualCall[] = [];
  const adapter: ProviderAdapter = {
    kind: options.kind ?? 'llm',
    limits: { maxItems: options.maxItems ?? 20, maxChars: 100_000 },
    async *translate(batch, ctx) {
      const queue: (ProviderEvent | AppError | 'end')[] = [];
      let wake: () => void = () => undefined;
      const notify = () => wake();
      ctx.signal.addEventListener('abort', notify, { once: true });
      calls.push({
        texts: batch,
        signal: ctx.signal,
        item: (index, text = `T:${batch[index]}`) => {
          queue.push({ type: 'item', index, text });
          notify();
        },
        fail: (error) => {
          queue.push(error);
          notify();
        },
        end: () => {
          queue.push('end');
          notify();
        },
      });
      for (;;) {
        if (honorAbort && ctx.signal.aborted) throw abortedError();
        const next = queue.shift();
        if (next === undefined) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        if (next === 'end') return;
        if (!('type' in next)) throw next;
        yield next;
      }
    },
  };
  return { adapter, calls };
}

const entry = (text: string) => ({ key: `k:${text}`, text: `T:${text}` });
const LLM_DEADLINE = SCHEDULER_LIMITS.llm.deadlineMs;

describe('scheduler: items delivered as they arrive', () => {
  it('delivers an item before the attempt ends, and caches the batch once at the end', async () => {
    const { scheduler, writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    await at(1);
    expect(results).toEqual([ok('T:a'), undefined, undefined]);
    expect(scheduler.inspect().segments).toBe(2);
    expect(writes).toEqual([]);

    calls[0]?.item(1);
    calls[0]?.item(2);
    calls[0]?.end();
    await at(2);
    expect(results).toEqual([ok('T:a'), ok('T:b'), ok('T:c')]);
    expect(writes).toEqual([[entry('a'), entry('b'), entry('c')]]);
    expect(scheduler.inspect()).toMatchObject({ active: { llm: 0 }, segments: 0 });
  });

  it('maps indices by the members the attempt started with', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c', 'd'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.fail(badResponseError());
    await at(1000);
    // The rest is halved: [b, c] and [d]; the half's indices count from its own start.
    expect(calls.map((call) => call.texts)).toEqual([['a', 'b', 'c', 'd'], ['b', 'c'], ['d']]);
    calls[1]?.item(0, 'B');
    calls[1]?.item(1, 'C');
    calls[1]?.end();
    calls[2]?.item(0, 'D');
    calls[2]?.end();
    await at(1001);
    expect(results).toEqual([ok('T:a'), ok('B'), ok('C'), ok('D')]);
  });

  it('caches nothing of a truncated attempt, halves the rest, and caches each half that succeeds', async () => {
    const { writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c', 'd'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    calls[0]?.fail(outputTruncatedError());
    await at(1000);
    expect(writes).toEqual([]);
    expect(calls.map((call) => call.texts)).toEqual([['a', 'b', 'c', 'd'], ['c'], ['d']]);
    for (const call of calls.slice(1)) {
      call.item(0);
      call.end();
    }
    await at(1001);
    expect(results).toEqual([ok('T:a'), ok('T:b'), ok('T:c'), ok('T:d')]);
    expect(writes).toEqual([[entry('c')], [entry('d')]]);
  });

  it('caches nothing after a numbering error, and halves the rest', async () => {
    const { writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c', 'd'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.fail(badResponseError());
    await at(1000);
    expect(results[0]).toEqual(ok('T:a'));
    expect(writes).toEqual([]);
    expect(calls.map((call) => call.texts).slice(1)).toEqual([['b', 'c'], ['d']]);
  });

  it.each([
    ['a duplicate', 0],
    ['an out-of-range', 5],
  ])('fails %s index with bad-response and caches nothing', async (_name, index) => {
    const { writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(index);
    await at(1000);
    expect(results[0]).toEqual(ok('T:a'));
    expect(writes).toEqual([]);
    expect(calls.map((call) => call.texts)).toEqual([['a', 'b', 'c'], ['b'], ['c']]);
  });

  it('treats an index the attempt never delivered as bad-response', async () => {
    const { writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.end();
    await at(1000);
    expect(writes).toEqual([]);
    expect(calls.map((call) => call.texts)).toEqual([['a', 'b', 'c'], ['b'], ['c']]);
    calls[1]?.item(0);
    calls[1]?.end();
    calls[2]?.end();
    await at(1001);
    expect(results).toEqual([ok('T:a'), ok('T:b'), err('validation/bad-response')]);
    expect(writes).toEqual([[entry('b')]]);
  });

  it('retries only the items not delivered yet, caching only the attempt that succeeds', async () => {
    const { writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.fail(serverError());
    await at(1);
    expect(writes).toEqual([]);
    await at(1001);
    expect(calls.map((call) => call.texts)).toEqual([
      ['a', 'b', 'c'],
      ['b', 'c'],
    ]);
    calls[1]?.item(0);
    calls[1]?.item(1);
    calls[1]?.end();
    await at(1002);
    expect(results).toEqual([ok('T:a'), ok('T:b'), ok('T:c')]);
    expect(writes).toEqual([[entry('b'), entry('c')]]);
  });

  it('times out only the items not delivered yet, and caches nothing', async () => {
    const { writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    await at(LLM_DEADLINE);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(results).toEqual([ok('T:a'), err('network/timeout'), err('network/timeout')]);
    expect(writes).toEqual([]);
  });

  it('caches nothing when every subscriber leaves', async () => {
    const { scheduler, writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results, cancel } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    await at(1);
    cancel();
    await at(2);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(results).toEqual([ok('T:a'), err('network/aborted'), err('network/aborted')]);
    expect(writes).toEqual([]);
    expect(scheduler.inspect()).toMatchObject({ active: { llm: 0 }, segments: 0 });
  });

  it.each(['deadline', 'cancel'])(
    'neither delivers items that arrive after the %s nor caches anything',
    async (ending) => {
      const { writes, submit } = setup();
      const { adapter, calls } = manualAdapter({ honorAbort: false });
      const { results, cancel } = submit(['a', 'b', 'c'], { adapter, engine: 'openai' });
      await at(0);
      calls[0]?.item(0);
      await at(1);
      if (ending === 'cancel') cancel();
      else await at(LLM_DEADLINE);
      const code = ending === 'cancel' ? 'network/aborted' : 'network/timeout';
      calls[0]?.item(1);
      calls[0]?.item(2);
      calls[0]?.end();
      await at(LLM_DEADLINE + 100);
      // The provider ended normally, but the attempt did not: nothing is cached.
      expect(results).toEqual([ok('T:a'), err(code), err(code)]);
      expect(writes).toEqual([]);
    },
  );

  it.each(['deadline', 'cancel'])(
    'caches nothing when the attempt ends with bad-response after the %s',
    async (ending) => {
      const { writes, submit } = setup();
      const { adapter, calls } = manualAdapter({ honorAbort: false });
      const { results, cancel } = submit(['a', 'b'], { adapter, engine: 'openai' });
      await at(0);
      calls[0]?.item(0);
      await at(1);
      if (ending === 'cancel') cancel();
      else await at(LLM_DEADLINE);
      // A provider turns any ending after a draft array into bad-response.
      calls[0]?.fail(badResponseError());
      await at(LLM_DEADLINE + 100);
      expect(results[0]).toEqual(ok('T:a'));
      expect(writes).toEqual([]);
    },
  );

  it('sends a fresh request for a key submitted again after its early delivery', async () => {
    const { scheduler, writes, submit } = setup();
    const { adapter, calls } = manualAdapter();
    const first = submit(['a', 'b'], { adapter, engine: 'openai' });
    await at(0);
    calls[0]?.item(0);
    await at(1);
    expect(scheduler.inspect().segments).toBe(1);
    const again = submit(['a'], { caller: 'B', adapter, engine: 'openai' });
    await at(200);
    expect(calls.map((call) => call.texts)).toEqual([['a', 'b'], ['a']]);
    calls[1]?.item(0, 'T:a2');
    calls[1]?.end();
    await at(201);
    expect(again.results).toEqual([ok('T:a2')]);
    calls[0]?.item(1);
    calls[0]?.end();
    await at(202);
    expect(first.results).toEqual([ok('T:a'), ok('T:b')]);
    expect(writes).toEqual([[{ key: 'k:a', text: 'T:a2' }], [entry('a'), entry('b')]]);
  });

  describe('renewed translations', () => {
    const RENEW = { caller: 'R', interactive: true, renew: true } as const;

    it('keeps a renewed translation in the cache when an older batch ends after it', async () => {
      const { writes, submit } = setup();
      const { adapter, calls } = manualAdapter();
      const page = submit(['a', 'b'], { adapter, engine: 'openai' });
      await at(0);
      calls[0]?.item(0);
      await at(1);
      const again = submit(['a'], { ...RENEW, adapter, engine: 'openai' });
      await at(2);
      expect(calls.map((call) => call.texts)).toEqual([['a', 'b'], ['a']]);
      calls[1]?.item(0, 'T:new');
      calls[1]?.end();
      await at(3);
      expect(again.results).toEqual([ok('T:new')]);
      calls[0]?.item(1);
      calls[0]?.end();
      await at(4);
      expect(page.results).toEqual([ok('T:a'), ok('T:b')]);
      expect(writes).toEqual([[{ key: 'k:a', text: 'T:new' }], [entry('b')]]);
    });

    it('lets what was asked for later replace a renewed one', async () => {
      const { writes, submit } = setup();
      const { adapter, calls } = manualAdapter();
      submit(['a'], { ...RENEW, adapter, engine: 'openai' });
      await at(0);
      calls[0]?.item(0, 'T:one');
      calls[0]?.end();
      await at(1);
      submit(['a'], { caller: 'B', adapter, engine: 'openai' });
      await at(500);
      calls[1]?.item(0, 'T:two');
      calls[1]?.end();
      await at(501);
      expect(writes).toEqual([[{ key: 'k:a', text: 'T:one' }], [{ key: 'k:a', text: 'T:two' }]]);
    });

    it('renews nothing with an attempt that failed', async () => {
      const { writes, submit } = setup();
      const { adapter, calls } = manualAdapter();
      submit(['a', 'b'], { adapter, engine: 'openai' });
      await at(0);
      calls[0]?.item(0);
      await at(1);
      const again = submit(['a'], { ...RENEW, adapter, engine: 'openai' });
      await at(2);
      calls[1]?.fail(appError('provider', 'provider/unauthorized', 'x'));
      await at(3);
      expect(again.results).toEqual([err('provider/unauthorized')]);
      calls[0]?.item(1);
      calls[0]?.end();
      await at(4);
      expect(writes).toEqual([[entry('a'), entry('b')]]);
    });
  });

  it.each(['truncation', 'cancel', 'deadline'])(
    'caches nothing of a misplaced prefix ended by %s',
    async (ending) => {
      const { writes, submit } = setup();
      const { adapter, calls } = manualAdapter();
      const { results, cancel } = submit(['a', 'b', 'c', 'd'], { adapter, engine: 'openai' });
      await at(0);
      // Ids run on from 0, but the model merged a and b: every text is one segment off.
      calls[0]?.item(0, 'T:a T:b');
      calls[0]?.item(1, 'T:c');
      await at(1);
      if (ending === 'truncation') calls[0]?.fail(outputTruncatedError());
      if (ending === 'cancel') cancel();
      if (ending === 'deadline') await at(LLM_DEADLINE);
      await at(LLM_DEADLINE + 100);
      expect(results.slice(0, 2)).toEqual([ok('T:a T:b'), ok('T:c')]);
      expect(writes).toEqual([]);
    },
  );

  describe('with the OpenAI-compatible adapter', () => {
    const delta = (content: string) =>
      `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
    /** Answers each request with `reply(sources)`, as one increment and [DONE]. */
    function llmFetch(reply: (sources: string[]) => string) {
      const fn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
        const input = JSON.parse(body.messages[1]?.content.replace('USER ', '') ?? '[]') as {
          t: string;
        }[];
        return sseResponse([delta(reply(input.map((entry) => entry.t))), 'data: [DONE]\n\n']);
      });
      return fn as typeof fn & typeof fetch;
    }
    // Not an echo of the source (the scanner holds those back).
    const answer = (sources: string[], prefix = 'T:') =>
      JSON.stringify(sources.map((t, i) => ({ i, t: `${prefix}${t.toUpperCase()}` })));

    it('caches nothing of a fenced draft followed by a corrected array, and does not split', async () => {
      const fn = llmFetch(
        (sources) =>
          `\`\`\`json\n${answer(sources, 'D:')}\n\`\`\`\nActually corrected:\n${answer(sources, 'F:')}`,
      );
      const { scheduler, writes, submit } = setup({ fetch: fn });
      const { results } = submit(['a', 'b'], {
        adapter: createOpenAICompatAdapter(),
        engine: 'openai',
      });
      await at(1000);
      expect(results).toEqual([ok('D:A'), ok('D:B')]);
      expect(writes).toEqual([]);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(scheduler.inspect()).toMatchObject({ active: { llm: 0 }, queued: 0, segments: 0 });
    });

    it('caches an answer followed by a note with a Markdown link', async () => {
      const fn = llmFetch(
        (sources) => `\`\`\`json\n${answer(sources)}\n\`\`\`\nSee [the docs](https://x.test).`,
      );
      const { writes, submit } = setup({ fetch: fn });
      const { results } = submit(['a', 'b'], {
        adapter: createOpenAICompatAdapter(),
        engine: 'openai',
      });
      await at(1000);
      expect(results).toEqual([ok('T:A'), ok('T:B')]);
      expect(writes).toEqual([
        [
          { key: 'k:a', text: 'T:A' },
          { key: 'k:b', text: 'T:B' },
        ],
      ]);
    });

    it('revokes what came early when the length check closed the scanner and the array is cut short', async () => {
      const fn = llmFetch((sources) =>
        sources.length === 3
          ? `[{"i":0,"t":"T:A"},{"i":1,"t":"${'乙'.repeat(11)}"},{"i":2,"t":"T:`
          : answer(sources),
      );
      const { submit } = setup({ fetch: fn });
      const { results } = submit(['a', 'b', 'c'], {
        adapter: createOpenAICompatAdapter(),
        engine: 'openai',
      });
      await at(1000);
      const first = results[0];
      expect(first).toEqual(ok('T:A'));
      if (!first?.ok || !first.verdict) throw new Error('no verdict');
      expect(await first.verdict).toBe(false);
    });

    it('caches nothing of an array cut short, then caches the halves that succeed', async () => {
      const fn = llmFetch((sources) => {
        const full = answer(sources);
        // The first reply stops inside item 2 (no closing bracket, nothing after it).
        return sources.length === 4 ? full.slice(0, full.indexOf('{"i":2') + 10) : full;
      });
      const { writes, submit } = setup({ fetch: fn });
      const { results } = submit(['a', 'b', 'c', 'd'], {
        adapter: createOpenAICompatAdapter(),
        engine: 'openai',
      });
      await at(1000);
      expect(results).toEqual([ok('T:A'), ok('T:B'), ok('T:C'), ok('T:D')]);
      // a and b came through before the cut and stay uncached; [c, d] is halved.
      expect(fn).toHaveBeenCalledTimes(3);
      expect(writes).toEqual([[{ key: 'k:c', text: 'T:C' }], [{ key: 'k:d', text: 'T:D' }]]);
    });
  });

  it('caches a stream result only when its attempt succeeds while the job still runs', async () => {
    const { scheduler } = setup();
    const { adapter, calls } = manualAdapter({ honorAbort: false });
    const writes: CacheEntry[][] = [];
    const [outcome] = scheduler.submit({
      caller: 'S',
      signal: new AbortController().signal,
      engine: 'openai',
      adapter,
      context: CONTEXT,
      segments: [{ key: 'k:x', text: 'x' }],
      persist: (entries) => {
        writes.push([...entries]);
      },
      onReset: () => undefined,
      deadlineMs: 1000,
    });
    await at(1000);
    expect(await outcome).toEqual(err('network/timeout'));
    calls[0]?.item(0);
    calls[0]?.end();
    await at(1100);
    expect(writes).toEqual([]);
  });

  it('keeps stream submissions on the collect-then-deliver path', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const s = submitStream(scheduler, ['x'], { adapter });
    await at(0);
    streams[0]?.push('a');
    await at(10);
    streams[0]?.push('b'); // held until 50ms by the flush interval
    streams[0]?.end('ab');
    await at(20);
    // The last increment still comes before the result.
    expect(s.events).toEqual(['k:x reset', 'k:x +a', 'k:x +b', 'x final']);
  });
});

describe('scheduler: revoking items delivered early', () => {
  const llm = { engine: 'openai' };
  /** An outcome's verdict: kept, revoked, not decided yet, or none at all. */
  async function verdictOf(outcome: ItemOutcome | undefined) {
    if (!outcome?.ok || outcome.verdict === undefined) return 'none';
    const pending = flush().then(() => 'pending' as const);
    return Promise.race([outcome.verdict.then((keep) => (keep ? 'kept' : 'revoked')), pending]);
  }
  const verdicts = (results: (ItemOutcome | undefined)[]) => Promise.all(results.map(verdictOf));
  const texts = (calls: ManualCall[]) => calls.map((call) => call.texts);

  it('revokes what a batch delivered once it ends with bad-response, and halves the rest', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c', 'd'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    await at(1);
    expect(await verdicts(results.slice(0, 2))).toEqual(['pending', 'pending']);
    calls[0]?.fail(badResponseError());
    await at(2);
    expect(results.slice(0, 2)).toEqual([ok('T:a'), ok('T:b')]);
    expect(await verdicts(results.slice(0, 2))).toEqual(['revoked', 'revoked']);
    await at(1000);
    expect(texts(calls).slice(1)).toEqual([['c'], ['d']]);
  });

  it('holds the keys as revoked before the verdict resolves', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    await at(1);
    const first = results[0];
    if (!first?.ok || !first.verdict) throw new Error('no verdict');
    // The page asks again as soon as it hears of the revocation.
    void first.verdict.then(() => submit(['x', 'a', 'b', 'y'], { adapter, ...llm }));
    calls[0]?.fail(badResponseError());
    await at(1000);
    expect(texts(calls).slice(1)).toEqual([['a'], ['b'], ['x', 'y']]);
  });

  it('decides before anything else of the attempt, even before the rest of the batch fails', async () => {
    const { scheduler } = setup();
    const { adapter, calls } = manualAdapter();
    const [a, , c] = scheduler.submit({
      caller: 'A',
      signal: new AbortController().signal,
      engine: 'openai',
      adapter,
      context: CONTEXT,
      segments: ['a', 'b', 'c'].map((text) => ({ key: `k:${text}`, text })),
    });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    await at(1);
    const first = await a;
    if (!first?.ok || !first.verdict) throw new Error('no verdict');
    const { verdict } = first;
    // c, left alone, fails with the batch: by then the verdict is in.
    const seen = c?.then(() => Promise.race([verdict, Promise.resolve('pending')]));
    calls[0]?.fail(badResponseError());
    await at(2);
    expect(await seen).toBe(false);
  });

  it('runs a revoked segment alone, first in its caller’s queue, and only the next time', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    submit(['a', 'b'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    calls[0]?.fail(badResponseError());
    await at(1);
    // Three requests take every LLM slot; `s` waits in the queue.
    for (const text of ['p', 'q', 'r', 's']) submit([text], { adapter, ...llm });
    await at(1000);
    expect(texts(calls).slice(1)).toEqual([['p'], ['q'], ['r']]);
    submit(['t', 'a'], { adapter, ...llm });
    await at(1001);
    // The first slot to free goes to `a`, ahead of `s` that waited longer.
    calls[1]?.item(0);
    calls[1]?.end();
    await at(2000);
    expect(texts(calls).slice(4)).toEqual([['a']]);
    const finish = async (time: number) => {
      for (const call of calls) {
        call.item(0);
        call.end();
      }
      await at(time);
    };
    await finish(3000);
    expect(texts(calls).slice(4)).toEqual([['a'], ['s'], ['t']]);
    await finish(4000);
    // Taken out of the set by that submission: batched as usual from now on.
    submit(['a', 'u'], { adapter, ...llm });
    await at(5000);
    expect(texts(calls).at(-1)).toEqual(['a', 'u']);
  });

  it('never revokes a single-segment attempt, nor holds its key', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.fail(badResponseError());
    await at(1);
    expect(await verdicts(results)).toEqual(['kept']);
    submit(['a', 'z'], { adapter, ...llm });
    await at(1000);
    expect(texts(calls).at(-1)).toEqual(['a', 'z']);
  });

  it('counts the segments an attempt started with: a retry left with one never revokes', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.fail(serverError());
    await at(1001);
    expect(texts(calls)).toEqual([['a', 'b'], ['b']]);
    calls[1]?.item(0);
    calls[1]?.fail(badResponseError());
    await at(1002);
    expect(await verdicts(results)).toEqual(['kept', 'kept']);
  });

  const rateLimited = () =>
    appError('rate-limit', 'rate-limit/too-many-requests', 'HTTP 429', { retryable: true });
  const ENDINGS: [string, (run: { call?: ManualCall; cancel(): void }) => Promise<void>][] = [
    [
      'success',
      async ({ call }) => {
        call?.item(2);
        call?.end();
      },
    ],
    ['truncation', async ({ call }) => call?.fail(outputTruncatedError())],
    ['an interrupted stream', async ({ call }) => call?.fail(interruptedError())],
    ['a network error', async ({ call }) => call?.fail(serverError())],
    ['a rate limit', async ({ call }) => call?.fail(rateLimited())],
    ['the deadline', () => at(LLM_DEADLINE)],
    ['a cancel', async ({ cancel }) => cancel()],
  ];

  it.each(ENDINGS)('keeps what was delivered when the attempt ends with %s', async (_n, end) => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results, cancel } = submit(['a', 'b', 'c'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    await at(1);
    await end({ call: calls[0], cancel });
    await at(LLM_DEADLINE + 1);
    expect(await verdicts(results.slice(0, 2))).toEqual(['kept', 'kept']);
  });

  it('keeps what was delivered when every subscriber leaves', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const first = submit(['a', 'b', 'c'], { adapter, ...llm });
    const second = submit(['b', 'c'], { caller: 'B', adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    await at(1);
    first.cancel();
    await at(2);
    expect(calls[0]?.signal.aborted).toBe(false);
    second.cancel();
    await at(3);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(await verdicts(first.results.slice(0, 1))).toEqual(['kept']);
  });

  it('decides a split half by its own attempt', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter();
    const { results } = submit(['a', 'b', 'c', 'd', 'e'], { adapter, ...llm });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.fail(badResponseError());
    await at(1000);
    expect(texts(calls).slice(1)).toEqual([
      ['b', 'c'],
      ['d', 'e'],
    ]);
    calls[1]?.item(0);
    calls[1]?.item(1);
    calls[1]?.end();
    calls[2]?.item(0);
    calls[2]?.fail(badResponseError());
    await at(1001);
    expect(await verdicts(results.slice(0, 4))).toEqual(['revoked', 'kept', 'kept', 'revoked']);
  });

  it(`forgets every revoked key once it holds ${REVOKED_LIMIT}, then takes the next`, async () => {
    expect(REVOKED_LIMIT).toBe(500);
    const { submit } = setup();
    const { adapter, calls } = manualAdapter({ maxItems: 1000 });
    const many = Array.from({ length: REVOKED_LIMIT }, (_, index) => `k${index}`);
    submit(many, { adapter, ...llm });
    await at(0);
    for (const index of many.keys()) calls[0]?.item(index);
    calls[0]?.fail(badResponseError());
    await at(1000);
    submit(['x', 'y'], { adapter, ...llm });
    await at(2000);
    calls[1]?.item(0);
    calls[1]?.item(1);
    calls[1]?.fail(badResponseError());
    await at(2001);
    submit(['k0', 'k1', 'x', 'y'], { adapter, ...llm });
    await at(3000);
    expect(texts(calls).slice(2)).toEqual([['x'], ['y'], ['k0', 'k1']]);
  });

  it('gives Google items no verdict and holds none of their keys', async () => {
    const { submit } = setup();
    const { adapter, calls } = manualAdapter({ kind: 'mt' });
    const { results } = submit(['a', 'b'], { adapter });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.item(1);
    calls[0]?.fail(badResponseError());
    await at(1000);
    expect(results[0]).toEqual({ ok: true, text: 'T:a' });
    submit(['a', 'b'], { adapter });
    await at(2000);
    expect(texts(calls).at(-1)).toEqual(['a', 'b']);
  });

  it('gives stream items no verdict', async () => {
    const { scheduler } = setup();
    const { adapter, calls } = manualAdapter();
    const [outcome] = scheduler.submit({
      caller: 'S',
      signal: new AbortController().signal,
      engine: 'openai',
      adapter,
      context: CONTEXT,
      segments: [{ key: 'k:x', text: 'x' }],
      onReset: () => undefined,
    });
    await at(0);
    calls[0]?.item(0);
    calls[0]?.end();
    await at(1);
    expect(await outcome).toEqual({ ok: true, text: 'T:x' });
  });
});

describe('an engine that never uses fetch (on-device)', () => {
  /** Marks what it answers as a guess; `hang` never settles until the batch is aborted. */
  const onDevice = (hang = false): ProviderAdapter => ({
    kind: 'mt',
    limits: { maxItems: 1, maxChars: 1000 },
    async *translate(batch, ctx) {
      if (hang) {
        await new Promise((_, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      yield { type: 'item', index: 0, text: `T:${batch[0]}`, uncached: true };
    },
  });

  it('shows a guessed translation without storing it', async () => {
    const { submit, persisted } = setup();
    const { results } = submit(['a'], { adapter: onDevice(), engine: 'chrome-local' });
    await vi.waitFor(() => expect(results[0]).toMatchObject({ ok: true, text: 'T:a' }));
    expect(persisted).toEqual([]);
  });

  it('does not store one for a streaming caller either', async () => {
    const scheduler = createScheduler({ random: () => 0 });
    const persist = vi.fn();
    const [outcome] = scheduler.submit({
      caller: 'A',
      signal: new AbortController().signal,
      engine: 'chrome-local',
      adapter: onDevice(),
      context: CONTEXT,
      segments: [{ key: 'k', text: 'a' }],
      persist,
      onReset: () => {},
      onDelta: () => {},
    });
    expect(await outcome).toMatchObject({ ok: true, text: 'T:a' });
    expect(persist.mock.calls.flat(2)).toEqual([]);
  });

  it('fails a refused segment alone, at once and without a retry', async () => {
    const { submit, persisted } = setup();
    const error = appError('provider', 'provider/local-not-ready', 'no pack');
    const translate = vi.fn(async function* (batch: string[]) {
      for (const [index, text] of batch.entries()) {
        if (text === 'b') yield { type: 'refused' as const, index, error };
        else yield { type: 'item' as const, index, text: `T:${text}` };
      }
    });
    const adapter: ProviderAdapter = {
      kind: 'mt',
      limits: { maxItems: 10, maxChars: 1000 },
      translate,
    };
    const { results } = submit(['a', 'b', 'c'], { adapter, engine: 'chrome-local' });
    await vi.waitFor(() => expect(results.filter(Boolean)).toHaveLength(3));
    expect(results.map((result) => result?.ok)).toEqual([true, false, true]);
    expect(results[1]).toMatchObject({ error: { code: 'provider/local-not-ready' } });
    expect(translate).toHaveBeenCalledTimes(1);
    expect(persisted.flat(2)).toHaveLength(2);
  });

  it('refuses only that segment when a stream joins its queued batch', async () => {
    const { submit, scheduler } = setup();
    const error = appError('provider', 'provider/local-not-ready', 'no pack');
    const adapter: ProviderAdapter = {
      kind: 'mt',
      limits: { maxItems: 10, maxChars: 1000 },
      translate: async function* (batch) {
        for (const [index, text] of batch.entries()) {
          if (text === 'b') yield { type: 'refused', index, error };
          else yield { type: 'item', index, text: `T:${text}` };
        }
      },
    };
    // The first batch takes the start slot, so the second is still queued when the card asks.
    submit(['first'], { adapter });
    const page = submit(['a', 'b', 'c'], { adapter });
    const card = submitStream(scheduler, ['a'], { adapter, caller: 'S' });
    await vi.waitFor(() => expect(page.results.filter(Boolean)).toHaveLength(3));
    expect(page.results.map((result) => result?.ok)).toEqual([true, false, true]);
    expect(card.results).toEqual([ok('T:a')]);
  });

  it('gives its slots back at the deadline, so Google is not blocked by it', async () => {
    const { submit, net } = setup();
    const stuck = ['1', '2', '3', '4', '5', '6'];
    const { results } = submit(stuck, {
      adapter: onDevice(true),
      engine: 'chrome-local',
      deadlineMs: 20,
    });
    const google = submit(['g']);
    await vi.waitFor(() => expect(net.calls).toHaveLength(1));
    net.calls[0]?.echo();
    await vi.waitFor(() => expect(google.results[0]).toMatchObject({ ok: true, text: 'T:g' }));
    expect(results.every((result) => result && !result.ok)).toBe(true);
  });
});

// ------------------------------------------------------------ waiting and running

function submitPage(scheduler: Scheduler, texts: string[], options: { adapter: ProviderAdapter }) {
  const results: (ItemOutcome | undefined)[] = texts.map(() => undefined);
  scheduler
    .submit({
      caller: 'P',
      signal: new AbortController().signal,
      engine: 'openai',
      adapter: options.adapter,
      context: CONTEXT,
      segments: texts.map((text) => ({ key: `k:${text}`, text })),
    })
    .forEach((outcome, i) => {
      void outcome.then((result) => {
        results[i] = result;
      });
    });
  return { results };
}

describe('scheduler: time in the queue and time running', () => {
  /** `count` page batches of one segment each. */
  const page = (scheduler: Scheduler, adapter: ProviderAdapter, count: number) =>
    submitPage(
      scheduler,
      Array.from({ length: count }, (_, i) => `p${i}`),
      { adapter: { ...adapter, limits: { maxItems: 1, maxChars: 100_000 } } },
    ).results;

  it('lets a long page of slow batches finish: waiting in line does not count', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const results = page(scheduler, adapter, 12);
    // Three at a time, 50 s each: the last three start after 150 s.
    for (let wave = 1; wave <= 4; wave += 1) {
      await at(wave * 51_000);
      for (const stream of streams) if (!stream.signal.aborted) stream.end();
      await flush();
    }
    await at(240_000);
    expect(streams).toHaveLength(12);
    expect(streams.filter((stream) => stream.signal.aborted)).toHaveLength(0);
    expect(results).toEqual(Array.from({ length: 12 }, (_, i) => ok(`T:p${i}`)));
  });

  it('counts the running time from the start, not from the submission', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const results = page(scheduler, adapter, 4);
    await at(100_000);
    streams[0]?.end();
    await at(101_000);
    expect(streams).toHaveLength(4);
    await at(200_000); // the first three are gone; the fourth has run for 100 s
    expect(streams[3]?.signal.aborted).toBe(false);
    expect(results[3]).toBeUndefined();
    await at(279_000);
    expect(results[3]).toBeUndefined();
    await at(281_000);
    expect(results[3]).toEqual(err('network/timeout'));
    expect(scheduler.inspect()).toMatchObject({ active: { llm: 0 }, queued: 0, segments: 0 });
  });

  it('gives up on what is still in line after 15 minutes', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    const results = page(scheduler, adapter, 20); // nothing ever answers
    await at(890_000);
    expect(scheduler.inspect().queued).toBe(5);
    await at(900_000);
    expect(scheduler.inspect().queued).toBe(0);
    expect(results.slice(15)).toEqual(Array(5).fill(err('network/timeout')));
    expect(streams).toHaveLength(15);
  });

  it('does not restart the clock for a retry or for the halves of a split', async () => {
    const { scheduler } = setup();
    const retried = streamingAdapter();
    const results = page(scheduler, retried.adapter, 1);
    await at(100_000);
    retried.streams[0]?.fail(serverError());
    await at(102_000);
    expect(retried.streams).toHaveLength(2);
    await at(180_000);
    expect(results).toEqual([err('network/timeout')]);

    const halved = streamingAdapter();
    const { results: pair } = submitPage(scheduler, ['a', 'b'], { adapter: halved.adapter });
    await at(350_000); // 170 s in
    halved.streams[0]?.fail(badResponseError());
    await at(351_000);
    expect(halved.streams).toHaveLength(3);
    expect(pair).toEqual([undefined, undefined]);
    await at(360_000);
    expect(pair).toEqual([err('network/timeout'), err('network/timeout')]);
  });

  it('keeps one limit from the submission for a request someone waits for', async () => {
    const { scheduler } = setup();
    const { adapter, streams } = streamingAdapter();
    // Four slots for streams, all taken; the fifth gets one after 100 s.
    const taken = [1, 2, 3, 4].map((n) => submitStream(scheduler, [`s${n}`], { adapter }));
    const late = submitStream(scheduler, ['late'], { adapter });
    await at(100_000);
    streams[0]?.end();
    await at(100_100);
    expect(streams).toHaveLength(5);
    await at(179_900);
    expect(late.results).toEqual([undefined]);
    await at(180_000);
    expect(late.results).toEqual([err('network/timeout')]);
    expect(taken[0]?.results).toEqual([ok('T:s1')]);
  });

  it('keeps one limit from the submission for a connection test', async () => {
    const { net, submit } = setup();
    submit(['a', 'b', 'c', 'd', 'e', 'f']); // the six MT slots
    const test = submit(['t'], { caller: 'T', cooldownKey: 'test:1', deadlineMs: 5000 });
    await at(4000);
    net.calls[0]?.echo();
    await at(4100);
    expect(net.calls).toHaveLength(7);
    expect(test.results).toEqual([undefined]);
    await at(5000);
    expect(test.results).toEqual([err('network/timeout')]);
  });
});

describe('scheduler: a rate limit while someone waits', () => {
  const LIMITED = err('rate-limit/too-many-requests');

  it('says so at once instead of sitting out a long pause', async () => {
    const { net, submit } = setup();
    const mine = submit(['a'], { interactive: true });
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 10_000 });
    await at(10);
    expect(mine.results).toEqual([LIMITED]);
    // A connection test does not wait either.
    const test = submit(['t'], { cooldownKey: 'test:1', deadlineMs: 30_000 });
    await at(100);
    net.calls[1]?.reply({ status: 429, retryAfterMs: 10_000 });
    await at(110);
    expect(test.results).toEqual([LIMITED]);
  });

  it('says so for a batch that is only wanted now, and keeps its one limit', async () => {
    const { net, submit } = setup();
    const captions = submit(['a', 'b'], { adapter: MT4, awaited: true });
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 50_000 });
    await at(10);
    expect(captions.results).toEqual([LIMITED, LIMITED]);
    const later = submit(['c'], { awaited: true });
    await at(20);
    expect(later.results).toEqual([LIMITED]);
    const { submit: other } = setup();
    other(['1', '2', '3', '4', '5', '6']);
    const queued = other(['q'], { awaited: true });
    await at(30_019);
    expect(queued.results).toEqual([undefined]);
    await at(30_020);
    expect(queued.results).toEqual([err('network/timeout')]);
  });

  it('still waits out a short pause', async () => {
    const { net, submit } = setup();
    const mine = submit(['a'], { interactive: true });
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 5000 });
    await at(4900);
    expect(mine.results).toEqual([undefined]);
    await at(5100);
    net.calls[1]?.echo();
    await at(5200);
    expect(mine.results).toEqual([ok('T:a')]);
  });

  it('is told of a pause the page ran into, while the page itself waits and goes on', async () => {
    const { net, submit } = setup();
    const page = submit(['p'], { caller: 'P' });
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 20_000 });
    await at(1000);
    const mine = submit(['a'], { interactive: true });
    await at(1010);
    expect(mine.results).toEqual([LIMITED]);
    // What is left of the pause, not all of it: captions time their next try by it.
    expect(mine.results[0]).toMatchObject({ error: { retryAfterMs: 19_000 } });
    expect(page.results).toEqual([undefined]);
    await at(20_100);
    net.calls[1]?.echo();
    await at(20_200);
    expect(page.results).toEqual([ok('T:p')]);
    // Near the end of a pause it is worth waiting.
    net.calls.length = 0;
    submit(['q'], { caller: 'P' });
    await at(20_300);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 8000 });
    await at(24_000);
    const soon = submit(['b'], { interactive: true });
    await at(24_100);
    expect(soon.results).toEqual([undefined]);
  });

  it('tells one already in line when the pause begins', async () => {
    const { net, submit } = setup();
    submit(['a', 'b', 'c', 'd', 'e', 'f']); // the six MT slots
    await at(1000);
    const mine = submit(['m'], { interactive: true });
    await at(1100);
    expect(mine.results).toEqual([undefined]);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 15_000 });
    await at(1110);
    expect(mine.results).toEqual([LIMITED]);
  });

  it('leaves a page batch alone that a stream joined', async () => {
    const { net, submit } = setup();
    submit(['x'], { caller: 'P' });
    await at(0);
    net.calls[0]?.reply({ status: 429, retryAfterMs: 20_000 });
    await at(1000);
    const page = submit(['a', 'b'], { caller: 'P', adapter: MT4 });
    submit(['a'], { interactive: true });
    await at(1100);
    expect(page.results).toEqual([undefined, undefined]);
    await at(20_100);
    for (const call of net.calls.slice(1)) call.echo();
    await at(20_300);
    for (const call of net.calls.slice(1)) call.echo();
    await at(20_400);
    expect(page.results).toEqual([ok('T:a'), ok('T:b')]);
  });
});

describe('scheduler: whole batches', () => {
  const LLM4 = fakeAdapter('llm', 4);

  it.each([
    [true, []],
    [false, ['T:a']],
  ])('delivers nothing before the last item when whole is %s', async (whole, early) => {
    let finish: () => void = () => {};
    const slow: ProviderAdapter = {
      ...LLM4,
      async *translate() {
        yield { type: 'item', index: 0, text: 'T:a' };
        await new Promise<void>((done) => {
          finish = done;
        });
        yield { type: 'item', index: 1, text: 'T:b' };
      },
    };
    const { submit } = setup();
    const { results } = submit(['a', 'b'], { adapter: slow, whole });
    await at(300);
    expect(results.flatMap((result) => (result?.ok ? [result.text] : []))).toEqual(early);
    finish();
    await at(400);
    expect(results).toEqual([ok('T:a'), ok('T:b')]);
  });

  it('lets another caller in next, however much a failing batch is split', async () => {
    const { net, submit } = setup();
    const article = { adapter: LLM4, caller: 'article', whole: true, awaited: true };
    submit(['a', 'b', 'c', 'd'], article);
    submit(['e', 'f', 'g', 'h'], article);
    await at(200);
    for (const call of [...net.calls]) call.reply({ status: 200, texts: [] });
    await at(400);
    const before = net.calls.length;
    const captions = submit(['x'], { adapter: LLM4, caller: 'captions', awaited: true });
    for (let time = 600; captions.results[0] === undefined && time < 4000; time += 200) {
      for (const call of net.calls.filter((call) => !call.settled)) {
        if (call.texts.includes('x')) call.echo();
        else call.reply({ status: 200, texts: [] });
      }
      await at(time);
    }
    expect(captions.results).toEqual([ok('T:x')]);
    const turn = net.calls.slice(before).findIndex((call) => call.texts.includes('x'));
    expect(turn).toBeLessThanOrEqual(2);
  });
});
