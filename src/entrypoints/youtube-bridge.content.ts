import { defineContentScript } from 'wxt/utils/define-content-script';
import { installTap } from '@/content/captions/tap';

// The page's own world on YouTube, before any script of the page: see content/captions/tap.
export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  noScriptStartedPostMessage: true,
  main() {
    installTap(window);
  },
});
