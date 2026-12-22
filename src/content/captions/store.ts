import { type CapturedCaptions, captionsKey } from './bridge';

// The caption files the player received, kept for as long as the tab is open: it may not ask
// again when a track is picked a second time. Advertisements bring files of their own, so the
// one in use is never the one to go.

export const MAX_FILES = 8;

export interface CaptionsStore {
  /** The very same file again (the player often asks twice) leaves the one there in place. */
  put(captions: CapturedCaptions): void;
  /** Also marks the file as the one in use. The same object until its content changes. */
  use(key: string): CapturedCaptions | undefined;
  /**
   * One listener, called after every `put`, the same file included: a new player on the page
   * may give no other sign of itself.
   */
  onChange(callback: (() => void) | undefined): void;
}

export function createCaptionsStore(): CaptionsStore {
  /** Least recently used first. */
  const files = new Map<string, CapturedCaptions>();
  let inUse: string | undefined;
  let changed: (() => void) | undefined;

  return {
    put(captions) {
      const key = captionsKey(captions.videoId, captions);
      const known = files.get(key);
      // The same object for the same content, but the newest either way.
      files.delete(key);
      files.set(key, known?.body === captions.body ? known : captions);
      if (files.size > MAX_FILES) {
        const oldest = [...files.keys()].find((other) => other !== inUse && other !== key);
        if (oldest !== undefined) files.delete(oldest);
      }
      changed?.();
    },
    use(key) {
      const captions = files.get(key);
      if (!captions) return undefined;
      if (inUse !== key) {
        inUse = key;
        files.delete(key);
        files.set(key, captions);
      }
      return captions;
    },
    onChange(callback) {
      changed = callback;
    },
  };
}
