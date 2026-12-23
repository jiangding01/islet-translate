import { type PortLike, type ServePortOptions, servePort } from '@/lib/messaging/port';
import type { TranslateChunk, TranslateDone, TranslateRequest } from '@/lib/messaging/protocol';
import type { TranslateService } from './service';

/** Chrome ends a service worker after 30 s without an event or an extension API call. */
export const KEEP_ALIVE_MS = 20_000;

export interface TranslatePortHostOptions extends ServePortOptions {
  /**
   * Any extension API call. Made every KEEP_ALIVE_MS while a request runs: neither a fetch nor
   * the data it streams counts as activity, and a page hidden for five minutes pings only
   * about once a minute.
   */
  keepAlive?: () => unknown;
}

/**
 * Returns the `onConnect` body for the translate Port. Each accepted port gets
 * its own caller id, so the scheduler can round-robin between tabs; `listenPort`
 * cannot be used because its handler never sees which port a request came from.
 *
 * `decorateError` sees every error leaving the port: error frames (via `servePort`) and
 * per-item chunk errors, which carry most provider failures.
 */
export function createTranslatePortHost(
  service: Pick<TranslateService, 'translate'>,
  portName: string,
  options: TranslatePortHostOptions = {},
) {
  const { decorateError, keepAlive } = options;
  let sequence = 0;
  let running = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function callIn() {
    try {
      await keepAlive?.();
    } catch {
      // The call itself was the point.
    }
  }
  async function whileAlive<T>(run: () => Promise<T>): Promise<T> {
    running += 1;
    if (keepAlive) timer ??= setInterval(() => void callIn(), KEEP_ALIVE_MS);
    try {
      return await run();
    } finally {
      running -= 1;
      if (running === 0) {
        clearInterval(timer);
        timer = undefined;
      }
    }
  }

  return (port: PortLike & { name: string }) => {
    if (port.name !== portName) return;
    const caller = `port-${++sequence}`;
    servePort<TranslateRequest, TranslateChunk, TranslateDone>(
      port,
      (payload, ctx) => {
        const emit: (chunk: TranslateChunk) => void = decorateError
          ? (chunk) =>
              ctx.emit('error' in chunk ? { ...chunk, error: decorateError(chunk.error) } : chunk)
          : ctx.emit;
        return whileAlive(() => service.translate(payload, { ...ctx, emit, caller }));
      },
      options,
    );
  };
}
