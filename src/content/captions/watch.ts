import type { CaptionsRuntimeDeps, CaptionsRuntimeFactory } from '../runtime-contract';
import { CAPTIONS_EVENT, readCaptions } from './bridge';
import { createCaptionsStore } from './store';

// The resident half on YouTube: keeps the caption files as they arrive (from `document_start`
// on, before the player's first request) and loads the runtime with the first one. Also while the
// setting is off: the switch in the player is how a viewer turns it on. A page without captions
// costs one listener.

export interface CaptionsWatchDeps extends Omit<CaptionsRuntimeDeps, 'store'> {
  doc: Document;
  loadFactory(): Promise<CaptionsRuntimeFactory>;
}

export function startCaptionsWatch({ doc, loadFactory, ...lent }: CaptionsWatchDeps): void {
  const store = createCaptionsStore();
  let state: 'idle' | 'loading' | 'loaded' = 'idle';

  async function load() {
    if (state !== 'idle') return;
    state = 'loading';
    try {
      const factory = await loadFactory();
      factory({ ...lent, store });
      state = 'loaded';
    } catch {
      // Tried again with the next captions; YouTube's own stay in the meantime.
      state = 'idle';
    }
  }

  const listen = (event: Event) => {
    if (!lent.alive()) {
      doc.removeEventListener(CAPTIONS_EVENT, listen);
      return;
    }
    const captions = readCaptions((event as CustomEvent<unknown>).detail);
    if (!captions) return;
    store.put(captions);
    void load();
  };
  doc.addEventListener(CAPTIONS_EVENT, listen);
}
