import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { startCaptionsWatch } from '@/content/captions/watch';
import { loadRuntime } from '@/content/loader';
import { CAPTIONS_RUNTIME_KEY, type CaptionsRuntimeFactory } from '@/content/runtime-contract';
import { readConfig, watchConfig } from '@/lib/config/client';
import { sendMessage } from '@/lib/messaging/protocol';

// YouTube only, next to the content script of every page: listens for caption files from
// `document_start` on, as the player's first request can come before the page is idle. The
// captions themselves are captions-runtime.js, imported with the first file.
export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  runAt: 'document_start',
  noScriptStartedPostMessage: true,
  main() {
    startCaptionsWatch({
      doc: document,
      getConfig: async () => (await readConfig()).data,
      watchConfig: (callback) => watchConfig((snapshot) => callback(snapshot.data)),
      setEnabled: (enabled) => sendMessage('captions.setEnabled', enabled),
      listEngines: async () => {
        const result = await sendMessage('engine.options');
        if (!result.ok) throw result.error;
        return result.data;
      },
      openSettings: () => {
        sendMessage('options.open', { page: 'services' }).catch(() => {
          // Background unreachable: nothing more to do from the page.
        });
      },
      // `runtime.id` is unset once the extension is updated or reloaded.
      alive: () => browser.runtime?.id !== undefined,
      loadFactory: () =>
        loadRuntime<CaptionsRuntimeFactory>({
          path: '/captions-runtime.js',
          key: CAPTIONS_RUNTIME_KEY,
          // WXT types getURL with the public files only; the runtimes are unlisted scripts.
          getURL: (file) => browser.runtime.getURL(file as '/page-runtime.js'),
          importModule: (url) => import(/* @vite-ignore */ url),
        }),
    });
  },
});
