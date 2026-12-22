import { vi } from 'vitest';
import type { AppError, ErrorCode, ErrorKind } from '@/lib/errors';
import { appError } from '@/lib/errors';
import type { Outcome } from '@/lib/messaging/port';
import type { TranslateChunk, TranslateDone, TranslateRequest } from '@/lib/messaging/protocol';
import type { CaptionsPort } from './feed';

/** Lets settled promises run. */
export const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

export const error = (code: ErrorCode, options: Partial<AppError> = {}): AppError => ({
  ...appError(code.split('/')[0] as ErrorKind, code, 'test'),
  ...options,
});

export function fakePort() {
  const sent: {
    payload: TranslateRequest;
    ids: string[];
    texts: string[];
    chunk(chunk: TranslateChunk): void;
    finish(outcome: Outcome<TranslateDone>): Promise<void>;
    /** Answers everything with `T:<source>` and ends the request. */
    answer(): Promise<void>;
    /** Every sentence fails with `error`; the request itself ends well. */
    fail(error: AppError): Promise<void>;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  const port: CaptionsPort = {
    request(payload, onChunk) {
      let resolve: (outcome: Outcome<TranslateDone>) => void = () => {};
      let over = false;
      const outcome = new Promise<Outcome<TranslateDone>>((done) => {
        resolve = done;
      });
      const finish = (value: Outcome<TranslateDone>) => {
        over = true;
        resolve(value);
        return settle();
      };
      const chunk = (value: TranslateChunk) => {
        if (!over) onChunk?.(value);
      };
      const done = { status: 'done', data: {} } as unknown as Outcome<TranslateDone>;
      const cancel = vi.fn(() => void finish({ status: 'cancelled' }));
      sent.push({
        payload,
        ids: payload.items.map(({ id }) => id),
        texts: payload.items.map(({ text }) => text),
        chunk,
        finish,
        answer: () => {
          for (const { id, text } of payload.items) {
            chunk({ id, text: `T:${text}`, disposition: 'translated', cached: false });
          }
          return finish(done);
        },
        fail: (problem) => {
          for (const { id } of payload.items) chunk({ id, error: problem });
          return finish(done);
        },
        cancel,
      });
      return { id: String(sent.length), outcome, cancel };
    },
    cancelAll: vi.fn(),
    dispose: vi.fn(),
  };
  return { port, sent };
}
