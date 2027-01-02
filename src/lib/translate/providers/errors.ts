import { type AppError, appError, isAppError } from '@/lib/errors';
import type { LanguageCode } from '@/lib/languages';

// Error messages never include request or response bodies: they may carry
// source text or echoed credentials.

export function abortedError(): AppError {
  return appError('network', 'network/aborted', 'Request aborted');
}

export function fetchFailedError(): AppError {
  return appError('network', 'network/fetch-failed', 'Network request failed', {
    retryable: true,
  });
}

export function timeoutError(): AppError {
  return appError('network', 'network/timeout', 'Request timed out', { retryable: true });
}

export function interruptedError(): AppError {
  return appError('network', 'network/stream-interrupted', 'Response stream ended early', {
    retryable: true,
  });
}

export function badResponseError(detail = 'Unexpected response shape'): AppError {
  return appError('validation', 'validation/bad-response', detail);
}

/**
 * Ceiling on accumulated model output. One provider request carries at most 3000
 * source characters (the scheduler splits page batches to the provider's limits),
 * so a real translation stays far below this; past it the model is looping.
 */
export const MAX_LLM_OUTPUT_CHARS = 64_000;

/** The model stopped at its output limit; a smaller batch may fit. Not retryable as is. */
export function outputTruncatedError(): AppError {
  return appError('provider', 'provider/output-truncated', 'Model output was truncated');
}

/** The provider's safety filter blocked the prompt or the output. Not retryable as is. */
export function contentBlockedError(): AppError {
  return appError('provider', 'provider/content-blocked', 'Content was blocked by the provider');
}

/** Chrome's own translation is not there: an older Chrome, or a policy turned it off. */
export function localUnavailableError(): AppError {
  return appError('provider', 'provider/local-unavailable', 'Translator API is not available');
}

/** The language pack has to be downloaded first, which only a click on the settings page does. */
export function localNotReadyError(language: LanguageCode): AppError {
  return {
    ...appError('provider', 'provider/local-not-ready', 'Language pack is not downloaded'),
    language,
  };
}

export function localUnsupportedSourceError(): AppError {
  return appError(
    'provider',
    'provider/local-unsupported-source',
    'The source language is not supported on-device',
  );
}

/** Chrome's engine failed on its own: a fresh instance may do better. */
export function localFailedError(): AppError {
  return appError('provider', 'provider/server-error', 'On-device translation failed', {
    retryable: true,
  });
}

export function emptyTranslationError(): AppError {
  return appError('validation', 'validation/empty-translation', 'Translation is empty');
}

export function modelRequiredError(): AppError {
  return appError('config', 'config/model-required', 'A model must be configured');
}

/** Upper bound for a server-requested wait; larger values are clamped. */
export const MAX_RETRY_AFTER_MS = 60_000;

/** `retry-after` is either delta-seconds or an HTTP date; capped at MAX_RETRY_AFTER_MS. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  let ms: number;
  if (/^\d+(\.\d+)?$/.test(trimmed)) ms = Math.round(Number(trimmed) * 1000);
  else {
    const date = Date.parse(trimmed);
    if (Number.isNaN(date)) return undefined;
    ms = Math.max(0, date - now);
  }
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

/** Lets go of a body nobody will read, without waiting for it. */
export function dropBody(response: Response): void {
  response.body?.cancel().catch(() => undefined);
}

/** An error body is read this far at most. */
export const MAX_ERROR_BODY_BYTES = 65_536;

/** The start of an error body; whatever was read before it broke off. */
async function readBodyText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (bytes < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // What came before is enough to try.
  }
  reader.cancel().catch(() => undefined);
  return text;
}

/** Shortest wait taken from an error body: its only retry must not be spent at once. */
const MIN_BODY_RETRY_MS = 2000;

/** A google.rpc duration: `34s`, `34.07s`, `900ms`. */
function parseRetryDelay(value: unknown): number | undefined {
  const match = typeof value === 'string' && /^(\d+(?:\.\d+)?)(ms|s)$/.exec(value);
  if (!match) return undefined;
  const ms = Math.round(Number(match[1]) * (match[2] === 's' ? 1000 : 1));
  return Math.min(Math.max(ms, MIN_BODY_RETRY_MS), MAX_RETRY_AFTER_MS);
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * What the body of a 429 says: an account or daily quota that is used up, and how long to wait.
 * OpenAI names the quota in `code` or `type`. Gemini answers a spent daily quota and a
 * per-minute limit alike, both with a short `retryDelay`; only the `quotaId` tells them apart
 * (`GenerateRequestsPerDayPerProjectPerModel-FreeTier`; google-gemini/gemini-cli#9248).
 */
function readLimit(body: string): { exhausted: boolean; retryAfterMs?: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { exhausted: false };
  }
  const error = field(Array.isArray(parsed) ? parsed[0] : parsed, 'error');
  const details = list(field(error, 'details'));
  const quotaIds = details
    .flatMap((detail) => list(field(detail, 'violations')))
    .map((violation) => field(violation, 'quotaId'));
  return {
    exhausted:
      field(error, 'code') === 'insufficient_quota' ||
      field(error, 'type') === 'insufficient_quota' ||
      quotaIds.some((id) => typeof id === 'string' && /PerDay|Daily/.test(id)),
    retryAfterMs: details
      .map((detail) => parseRetryDelay(field(detail, 'retryDelay')))
      .find((ms) => ms !== undefined),
  };
}

/** Maps a non-2xx response to an AppError. Reads the body only to classify a 429 or a 400. */
export async function errorFromResponse(response: Response): Promise<AppError> {
  const { status } = response;
  if (status !== 429 && status !== 400) dropBody(response);
  if (status === 401 || status === 403) {
    return appError('provider', 'provider/unauthorized', `HTTP ${status}`);
  }
  // Payment required: DeepSeek, for one, when the balance is used up.
  if (status === 402) return appError('provider', 'provider/quota-exceeded', 'HTTP 402');
  if (status === 404) return appError('provider', 'provider/not-found', 'HTTP 404');
  if (status === 429) {
    const limit = readLimit(await readBodyText(response));
    if (limit.exhausted) {
      return appError('provider', 'provider/quota-exceeded', 'Provider quota exhausted');
    }
    return appError('rate-limit', 'rate-limit/too-many-requests', 'HTTP 429', {
      retryable: true,
      retryAfterMs: parseRetryAfter(response.headers.get('retry-after')) ?? limit.retryAfterMs,
    });
  }
  if (status >= 500) {
    return appError('provider', 'provider/server-error', `HTTP ${status}`, { retryable: true });
  }
  if (status === 400) {
    // Gemini reports a bad key as 400.
    const body = await readBodyText(response);
    if (body.includes('API_KEY_INVALID')) {
      return appError('provider', 'provider/unauthorized', 'HTTP 400 (invalid API key)');
    }
  }
  return appError('provider', 'provider/bad-request', `HTTP ${status}`);
}

/** fetch that reports failures as AppError (aborted vs. network). */
export async function safeFetch(
  ctx: { signal: AbortSignal; fetch?: typeof fetch },
  url: string,
  init: RequestInit,
): Promise<Response> {
  const doFetch = ctx.fetch ?? globalThis.fetch;
  try {
    return await doFetch(url, { ...init, signal: ctx.signal });
  } catch (error) {
    if (isAppError(error)) throw error;
    throw ctx.signal.aborted ? abortedError() : fetchFailedError();
  }
}
