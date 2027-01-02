import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { createCaptionsSession } from '@/content/captions/session';
import { CAPTIONS_RUNTIME_KEY, type CaptionsRuntimeFactory } from '@/content/runtime-contract';
import { createPortClient } from '@/lib/messaging/port';
import { TRANSLATE_PORT_NAME } from '@/lib/messaging/port-name';
import type { TranslateChunk, TranslateDone, TranslateRequest } from '@/lib/messaging/protocol';

// Loaded on demand by youtube.content.ts, under the limits written in input-runtime.ts:
// evaluating this file only registers the factory.

/** Connects on the first request, not here. */
const connect = () =>
  createPortClient<TranslateRequest, TranslateChunk, TranslateDone>(() =>
    browser.runtime.connect({ name: TRANSLATE_PORT_NAME }),
  );

const createRuntime: CaptionsRuntimeFactory = (deps) =>
  createCaptionsSession({
    deps,
    port: connect(),
    // The background takes turns between ports: an article cannot hold up the captions.
    articlePort: connect(),
    env: { win: window },
  });

export default defineUnlistedScript(() => {
  (globalThis as Record<symbol, unknown>)[Symbol.for(CAPTIONS_RUNTIME_KEY)] = createRuntime;
});
