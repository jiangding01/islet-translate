import { describe, expect, it } from 'vitest';
import { jsonResponse } from '../test-utils';
import {
  errorFromResponse,
  MAX_ERROR_BODY_BYTES,
  MAX_RETRY_AFTER_MS,
  parseRetryAfter,
} from './errors';

describe('parseRetryAfter', () => {
  it('reads delta-seconds and HTTP dates', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });

  it('caps oversized values at 60s', () => {
    expect(MAX_RETRY_AFTER_MS).toBe(60_000);
    expect(parseRetryAfter('86400')).toBe(60_000);
    expect(parseRetryAfter('9999999999999')).toBe(60_000);
    expect(parseRetryAfter(new Date(10 ** 12).toUTCString(), 0)).toBe(60_000);
  });
});

describe('errorFromResponse: 402', () => {
  it('is an account without money left, not a request the engine refuses', async () => {
    expect(await errorFromResponse(jsonResponse({}, 402))).toMatchObject({
      code: 'provider/quota-exceeded',
      retryable: false,
    });
    expect(await errorFromResponse(jsonResponse({}, 422))).toMatchObject({
      code: 'provider/bad-request',
    });
  });
});

describe('errorFromResponse: Gemini 429', () => {
  const PER_DAY = 'GenerateRequestsPerDayPerProjectPerModel-FreeTier';
  const PER_MINUTE = 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier';
  // The shape quoted in google-gemini/gemini-cli#9248.
  const body = (quotaIds: unknown[], retryDelay?: unknown) => ({
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: quotaIds.map((quotaId) => ({ quotaId, quotaValue: '50' })),
        },
        { '@type': 'type.googleapis.com/google.rpc.Help', links: [] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
      ],
    },
  });
  const classify = (value: unknown, headers?: Record<string, string>) =>
    errorFromResponse(jsonResponse(value, 429, headers));
  const EXHAUSTED = { code: 'provider/quota-exceeded', retryable: false };

  it('tells a spent daily quota from a rate limit, whatever wait it suggests', async () => {
    expect(await classify(body([PER_DAY], '34s'))).toMatchObject(EXHAUSTED);
    expect(await classify(body([PER_MINUTE, PER_DAY], '1s'))).toMatchObject(EXHAUSTED);
    expect(await classify([body([PER_DAY])])).toMatchObject(EXHAUSTED);
  });

  it.each([
    ['34s', 34_000],
    ['34.074824224s', 34_075],
    ['900ms', 2000],
    ['0s', 2000],
    ['3600s', MAX_RETRY_AFTER_MS],
    ['soon', undefined],
    [34, undefined],
    [undefined, undefined],
  ])('waits as long as the body says: %s', async (delay, expected) => {
    const error = await classify(body([PER_MINUTE], delay));
    expect(error).toMatchObject({ code: 'rate-limit/too-many-requests', retryable: true });
    expect(error.retryAfterMs).toBe(expected);
  });

  it('prefers the retry-after header', async () => {
    const error = await classify(body([PER_MINUTE], '34s'), { 'retry-after': '3' });
    expect(error.retryAfterMs).toBe(3000);
  });

  it.each([
    [null],
    ['text'],
    [[]],
    [{ error: 'x' }],
    [{ error: { details: 'x' } }],
    [{ error: { details: [null, { violations: 'x' }, { violations: [null, { quotaId: 1 }] }] } }],
  ])('takes anything it cannot read for a plain rate limit: %j', async (value) => {
    const error = await classify(value);
    expect(error.code).toBe('rate-limit/too-many-requests');
    expect(error.retryAfterMs).toBeUndefined();
  });
});

describe('errorFromResponse: the body', () => {
  /** A 2 MB body that counts what was read of it. */
  function large(status: number) {
    const seen = { bytes: 0, cancelled: false };
    const chunk = new Uint8Array(16_384).fill(65);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (seen.bytes >= 2_000_000) return controller.close();
        seen.bytes += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
        return Promise.reject(new Error('already gone'));
      },
    });
    return { seen, response: new Response(stream, { status }) };
  }

  it.each([401, 403, 404, 418, 500, 503])('lets go of it unread on HTTP %i', async (status) => {
    const { seen, response } = large(status);
    await errorFromResponse(response);
    expect(seen.cancelled).toBe(true);
    expect(seen.bytes).toBeLessThanOrEqual(16_384);
  });

  it.each([400, 429])('reads only its start on HTTP %i', async (status) => {
    const { seen, response } = large(status);
    await errorFromResponse(response);
    expect(seen.cancelled).toBe(true);
    expect(seen.bytes).toBeLessThanOrEqual(MAX_ERROR_BODY_BYTES + 2 * 16_384);
  });

  it('still reads a bad key out of a 400, and survives a body that breaks off', async () => {
    const bad = jsonResponse({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 400);
    expect(await errorFromResponse(bad)).toMatchObject({ code: 'provider/unauthorized' });
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('reset'));
      },
    });
    expect(await errorFromResponse(new Response(broken, { status: 429 }))).toMatchObject({
      code: 'rate-limit/too-many-requests',
    });
  });
});
