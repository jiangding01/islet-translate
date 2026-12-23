import type { Engine } from '@/lib/config/types';
import type { AppError } from '@/lib/errors';
import type { LanguageCode } from '@/lib/languages';
import type { PortClient, PortRequest } from '@/lib/messaging/port';
import type { TranslateChunk, TranslateDone, TranslateRequest } from '@/lib/messaging/protocol';
import { type Sentence, sentenceAt } from './sentences';

// Translates the sentences about to be spoken, and nothing else: a minute ahead of playback,
// in small batches (docs/plans/m5-youtube-captions.md, sections 5 and 6). One feed serves one
// caption file, target language and engine; anything else is a new feed. No timers of its own:
// playback drives it through `pump`.

export type CaptionsPort = PortClient<TranslateRequest, TranslateChunk, TranslateDone>;

/** Milliseconds of playback at normal speed. */
const AHEAD_MS = 60_000;
/** A batch below MIN_BATCH waits until its first sentence is this near. */
const SOON_MS = 30_000;
const MIN_BATCH = 8;
const MAX_BATCH = 20;
const MAX_REQUESTS = 2;
const RETRY_MS = 30_000;
/** Batches in a row with nothing but unusable answers: a paid model would go on for hours. */
const MAX_STRIKES = 3;

/** Errors about the text of one sentence; the engine itself works. */
const CONTENT_ERRORS: ReadonlySet<string> = new Set([
  'validation/bad-response',
  'validation/empty-translation',
  'provider/content-blocked',
  'provider/output-truncated',
]);

type Status = 'new' | 'sent' | 'done' | 'failed';

export interface FeedOptions {
  port: CaptionsPort;
  sentences: readonly Sentence[];
  source: LanguageCode | 'auto';
  target: LanguageCode;
  engine: Engine;
  /** A translation arrived or was taken back. */
  onChange(): void;
  /** Nothing more is sent for now; the captions go on in their own language. */
  onStop(error: AppError): void;
  /** The extension was updated or reloaded: nothing will work until the page is, too. */
  onGone(): void;
  now?: () => number;
}

export interface Feed {
  /** Sends what playback at `time` needs next. Called often; usually does nothing. */
  pump(time: number, rate: number): void;
  /** Playback jumped: drops requests it no longer needs, and gives failed sentences one more try. */
  seek(time: number, rate: number): void;
  /** Whatever stopped it may be fixed now. */
  resume(): void;
  /** Drops the requests in flight, keeps the translations. */
  cancel(): void;
  translation(index: number): string | undefined;
  /** Cancels everything; late results are ignored. */
  dispose(): void;
}

export function createFeed(options: FeedOptions): Feed {
  const { port, sentences, source, target, engine, onChange, onStop, onGone } = options;
  const now = options.now ?? Date.now;
  const statuses: Status[] = sentences.map(({ plain }) => (plain ? 'done' : 'new'));
  const translations = new Map<number, string>();
  const requests = new Map<PortRequest<TranslateDone>, readonly number[]>();
  /** `until` absent: only `resume` ends it. */
  let stopped: { until?: number } | undefined;
  let strikes = 0;
  let disposed = false;

  function stop(error: AppError) {
    const until = error.retryable ? now() + Math.max(RETRY_MS, error.retryAfterMs ?? 0) : undefined;
    // Every sentence of a batch reports the same problem: said once, unless it got worse.
    const news = !stopped || (stopped.until !== undefined && until === undefined);
    if (!stopped || until === undefined) stopped = { until };
    else if (stopped.until !== undefined) stopped.until = Math.max(stopped.until, until);
    if (news) onStop(error);
  }

  /** The sentences wanted at `time`: the one being spoken, and those of the next minute. */
  function range(time: number, rate: number) {
    const speed = Math.min(4, Math.max(0.25, rate));
    let from = Math.max(0, sentenceAt(sentences, time));
    if ((sentences[from]?.end ?? 0) <= time) from += 1;
    return {
      from,
      to: sentenceAt(sentences, time + AHEAD_MS * speed),
      soon: time + SOON_MS * speed,
    };
  }

  function send(batch: readonly number[]) {
    for (const index of batch) statuses[index] = 'sent';
    let fine = 0;
    let unusable: AppError | undefined;
    let otherwise = false;

    function onError(index: number, error: AppError) {
      if (error.code === 'internal/context-invalidated') return onGone();
      if (CONTENT_ERRORS.has(error.code)) {
        statuses[index] = 'failed';
        unusable = error;
        return;
      }
      otherwise = true;
      statuses[index] = 'new';
      if (error.code !== 'network/aborted') stop(error);
    }

    const request = port.request(
      {
        items: batch.map((index) => ({
          id: String(index),
          text: (sentences[index] as Sentence).text,
        })),
        source,
        target,
        engine,
        live: true,
      },
      (chunk) => {
        const index = Number(chunk.id);
        if (!batch.includes(index)) return;
        if ('error' in chunk) onError(index, chunk.error);
        else if ('revoked' in chunk) {
          // The background sends nothing more for it: it has to be asked for again.
          if (statuses[index] === 'done') fine -= 1;
          translations.delete(index);
          statuses[index] = 'new';
          onChange();
        } else if ('text' in chunk) {
          fine += 1;
          statuses[index] = 'done';
          if (chunk.disposition === 'translated') translations.set(index, chunk.text);
          onChange();
        }
      },
    );
    requests.set(request, batch);
    void request.outcome.then((outcome) => {
      requests.delete(request);
      if (disposed) return;
      const open = batch.filter((index) => statuses[index] === 'sent' && !isElsewhere(index));
      for (const index of open) statuses[index] = outcome.status === 'done' ? 'failed' : 'new';
      if (outcome.status === 'error') onRequestError(outcome.error);
      if (outcome.status !== 'done') return;
      if (fine > 0) strikes = 0;
      else if (unusable && !otherwise) {
        strikes += 1;
        // Whether or not the error calls itself retryable, asking on would only cost more.
        if (strikes >= MAX_STRIKES) stop({ ...unusable, retryable: false });
      }
    });
  }

  /** A sentence taken back may already be on its way again in a later request. */
  const isElsewhere = (index: number) =>
    [...requests.values()].some((batch) => batch.includes(index));

  function onRequestError(error: AppError) {
    if (error.code === 'internal/context-invalidated') onGone();
    else if (error.code !== 'network/aborted') stop(error);
  }

  return {
    pump(time, rate) {
      if (disposed) return;
      if (stopped) {
        if (stopped.until === undefined || now() < stopped.until) return;
        stopped = undefined;
      }
      const { from, to, soon } = range(time, rate);
      // A slow engine: what has been spoken already must not keep the next sentences waiting.
      for (const [request, batch] of [...requests]) {
        if (batch.every((index) => index < from)) request.cancel();
      }
      while (requests.size < MAX_REQUESTS) {
        const batch: number[] = [];
        for (let index = from; index <= to && batch.length < MAX_BATCH; index += 1) {
          if (statuses[index] === 'new') batch.push(index);
        }
        const nearest = sentences[batch[0] ?? -1];
        if (!nearest || (batch.length < MIN_BATCH && nearest.start > soon)) return;
        send(batch);
      }
    },
    seek(time, rate) {
      const { from, to } = range(time, rate);
      const wanted = (index: number) => index >= from && index <= to;
      for (const [request, batch] of [...requests]) if (!batch.some(wanted)) request.cancel();
      for (let index = from; index <= to; index += 1) {
        if (statuses[index] === 'failed') statuses[index] = 'new';
      }
    },
    resume() {
      stopped = undefined;
      strikes = 0;
    },
    cancel() {
      for (const request of [...requests.keys()]) request.cancel();
    },
    translation: (index) => translations.get(index),
    dispose() {
      disposed = true;
      for (const request of [...requests.keys()]) request.cancel();
      translations.clear();
    },
  };
}
