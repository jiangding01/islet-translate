import type { CaptionsRuntimeDeps, CaptionsRuntimeFactory } from '../runtime-contract';
import { CAPTIONS_EVENT, readCaptions } from './bridge';
import { createCaptionsStore } from './store';

// The resident half on YouTube: keeps the caption files as they arrive (from `document_start`
// on, before the player's first request) and loads the runtime with the first one, if the
// setting is on. A page without captions costs one listener.

export interface CaptionsWatchDeps extends Omit<CaptionsRuntimeDeps, 'store'> {
  doc: Document;
  loadFactory(): Promise<CaptionsRuntimeFactory>;
}

export function startCaptionsWatch({ doc, loadFactory, ...lent }: CaptionsWatchDeps): void {
  const store = createCaptionsStore();
  let state: 'idle' | 'loading' | 'loaded' = 'idle';
  let unwatch: (() => void) | undefined;

  async function load() {
    if (state !== 'idle') return;
    state = 'loading';
    try {
      const factory = await loadFactory();
      factory({ ...lent, store });
      state = 'loaded';
      unwatch?.();
    } catch {
      // Tried again with the next captions; YouTube's own stay in the meantime.
      state = 'idle';
    }
  }

  async function onCaptions() {
    if (state !== 'idle') return;
    // Turned on later in the settings: no reload of the page needed.
    unwatch ??= lent.watchConfig((config) => {
      if (config.captions.enabled) void load();
    });
    if ((await lent.getConfig()).captions.enabled) await load();
  }

  const listen = (event: Event) => {
    if (!lent.alive()) {
      doc.removeEventListener(CAPTIONS_EVENT, listen);
      return;
    }
    const captions = readCaptions((event as CustomEvent<unknown>).detail);
    if (!captions) return;
    store.put(captions);
    onCaptions().catch(() => {
      // Storage unavailable: YouTube's own captions stay.
    });
  };
  doc.addEventListener(CAPTIONS_EVENT, listen);
}
