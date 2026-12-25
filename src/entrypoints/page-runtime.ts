import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { createStyleReader } from '@/content/dom-rules';
import { createIsle } from '@/content/isle/isle';
import { createParagraphPanel } from '@/content/paragraph/panel';
import { PAGE_RUNTIME_KEY, type PageRuntimeFactory } from '@/content/runtime-contract';
import { createPageSession } from '@/content/session';
import { createIntersectionViewport } from '@/content/viewport';
import { createPortClient } from '@/lib/messaging/port';
import { TRANSLATE_PORT_NAME } from '@/lib/messaging/port-name';
import type { TranslateChunk, TranslateDone, TranslateRequest } from '@/lib/messaging/protocol';

// Loaded on demand by the content script (see content/loader). Evaluating this
// file must only register the factory: no DOM, no config, no Port. It must not
// import runtime values from `protocol.ts` or `config/client.ts` (the bootstrap
// lends those through `deps`), nor reference any extension resource address.

const createPageRuntime: PageRuntimeFactory = (deps) => {
  // Connects on its first request.
  const createPort = () =>
    createPortClient<TranslateRequest, TranslateChunk, TranslateDone>(() =>
      browser.runtime.connect({ name: TRANSLATE_PORT_NAME }),
    );
  const session = createPageSession({
    win: window,
    port: createPort(),
    redoPort: createPort(),
    getConfig: deps.getConfig,
    watchConfig: deps.watchConfig,
    reportStatus: deps.reportStatus,
    // Once the extension is reloaded or updated, `browser.i18n` is gone or throws. Probe
    // it instead of reading `runtime.id`: on-demand modules must not read the extension
    // id (anti-probing rule, enforced by `check:build`).
    alive: () => {
      try {
        browser.i18n.getUILanguage();
        return true;
      } catch {
        return false;
      }
    },
    detectLanguage: (text) => browser.i18n.detectLanguage(text),
    createReadStyle: () => createStyleReader(window),
    createViewport: createIntersectionViewport,
  });
  // Both follow the session through `subscribe` and drive it through its public methods; they
  // live as long as the session (the page's lifetime).
  createIsle({ session, deps, env: { win: window } });
  createParagraphPanel({ session, deps, env: { win: window } });
  return session;
};

export default defineUnlistedScript(() => {
  (globalThis as Record<symbol, unknown>)[Symbol.for(PAGE_RUNTIME_KEY)] = createPageRuntime;
});
