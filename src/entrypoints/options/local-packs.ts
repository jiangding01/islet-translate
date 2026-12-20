import { useEffect, useSyncExternalStore } from 'react';
import type { Result } from '@/lib/errors';
import type { LanguageCode } from '@/lib/languages';
import {
  type LocalPacks,
  type LocalTranslator,
  languagePair,
  packSources,
  type TranslatorApi,
  translatorApi,
} from '@/lib/local-translator';
import { admin } from './hooks';

// The on-device engine's language packs (M3e). Whether a pack is there is always the
// background's answer, since that is where translations run; the download itself has to start
// here, from a click. The store outlives the page section: a download goes on while the reader
// looks at another one.

/** No progress for this long: say that it may take minutes. */
const SLOW_MS = 60_000;
/** Follows a download started elsewhere (another settings tab, or this page before a reload). */
const POLL_MS = 3000;

export type PackState =
  | { kind: 'checking' }
  | { kind: 'missing' }
  | { kind: 'waiting'; slow: boolean }
  | { kind: 'loading'; percent: number }
  | { kind: 'failed' }
  | { kind: 'ready' };

type Job = Extract<PackState, { kind: 'waiting' | 'loading' | 'failed' }>;

interface Snapshot {
  packs: LocalPacks | undefined;
  /** Downloads this page started, by pair; a finished one leaves. */
  jobs: Readonly<Record<string, Job>>;
}

export interface PackStoreDeps {
  api(): TranslatorApi | undefined;
  /** The background's answer. */
  read(target: LanguageCode): Promise<Result<LocalPacks>>;
}

const keyOf = (source: LanguageCode, target: LanguageCode) => `${source}>${target}`;

export function createPackStore({ api: readApi, read }: PackStoreDeps) {
  let snapshot: Snapshot = { packs: undefined, jobs: {} };
  const listeners = new Set<() => void>();
  /** The target language on screen: an answer for any other one is dropped. */
  let current: LanguageCode | undefined;

  function set(next: Partial<Snapshot>) {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  }

  function setJob(key: string, job: Job | undefined) {
    const { [key]: _, ...rest } = snapshot.jobs;
    set({ jobs: job ? { ...rest, [key]: job } : rest });
  }

  async function check(target: LanguageCode): Promise<LocalPacks | undefined> {
    const result = await read(target);
    if (!result.ok) return undefined;
    if (target === current) set({ packs: result.data });
    return result.data;
  }

  function refresh(target: LanguageCode) {
    current = target;
    return check(target);
  }

  /**
   * Downloads one pack; resolves to whether the background can use it now. Must run inside a
   * click handler, and `create()` before anything is awaited: the click is spent by then.
   */
  async function prepare(source: LanguageCode, target: LanguageCode): Promise<boolean> {
    const key = keyOf(source, target);
    const running = snapshot.jobs[key];
    if (running && running.kind !== 'failed') return false;
    let creating: Promise<LocalTranslator>;
    try {
      const api = readApi();
      if (!api) throw new Error('Translator API is not available');
      creating = api.create({
        ...languagePair(source, target),
        monitor: (monitor) =>
          monitor.addEventListener('downloadprogress', ({ loaded }) => {
            // Chrome reports 0 before anything has arrived: still waiting then.
            const job = snapshot.jobs[key];
            if (loaded <= 0 || !job || job.kind === 'failed') return;
            clearTimeout(slow);
            setJob(key, { kind: 'loading', percent: Math.min(100, Math.round(loaded * 100)) });
          }),
      });
    } catch {
      setJob(key, { kind: 'failed' });
      return false;
    }
    const slow = setTimeout(() => setJob(key, { kind: 'waiting', slow: true }), SLOW_MS);
    setJob(key, { kind: 'waiting', slow: false });
    try {
      // Only the pack is wanted here; the background makes its own instance.
      (await creating).destroy?.();
    } catch {
      setJob(key, { kind: 'failed' });
      return false;
    } finally {
      clearTimeout(slow);
    }
    const packs = await check(target);
    const ready = packs?.packs[source] === 'available';
    setJob(key, ready ? undefined : { kind: 'failed' });
    return ready;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    refresh,
    prepare,
  };
}

export interface PackRow {
  source: LanguageCode;
  state: PackState;
}

/**
 * One row per source language that can be had; a pair Chrome does not offer is left out, and
 * without the API there is none (nor anything left to ask about).
 */
export function packRows({ packs, jobs }: Snapshot, target: LanguageCode): PackRow[] {
  if (packs?.target === target && !packs.supported) return [];
  const known = packs?.target === target ? packs.packs : undefined;
  const stateOf = (source: LanguageCode): PackState => {
    const availability = known?.[source];
    if (availability === 'available') return { kind: 'ready' };
    const job = jobs[keyOf(source, target)];
    if (job) return job;
    if (availability === undefined) return { kind: 'checking' };
    return availability === 'downloading' ? { kind: 'waiting', slow: false } : { kind: 'missing' };
  };
  return packSources(target)
    .filter((source) => known?.[source] !== 'unavailable')
    .map((source) => ({ source, state: stateOf(source) }));
}

const store = createPackStore({ api: () => translatorApi(), read: admin.localPacks });

export interface LocalPackView {
  /** The background's answer for the target language; undefined until it is there. */
  packs: LocalPacks | undefined;
  rows: PackRow[];
  /** Something is downloading. */
  busy: boolean;
  prepare(source: LanguageCode): Promise<boolean>;
}

export function useLocalPacks(target: LanguageCode): LocalPackView {
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => {
    void store.refresh(target);
  }, [target]);

  const packs = snapshot.packs?.target === target ? snapshot.packs : undefined;
  const rows = packRows(snapshot, target);
  const elsewhere = Object.entries(packs?.packs ?? {}).some(
    ([source, state]) =>
      state === 'downloading' && !snapshot.jobs[keyOf(source as LanguageCode, target)],
  );
  // No answer at all: the background may have been starting up, or Chrome is slow.
  const asking = rows.some(({ state }) => state.kind === 'checking');
  useEffect(() => {
    if (!elsewhere && !asking) return;
    const timer = setInterval(() => void store.refresh(target), POLL_MS);
    return () => clearInterval(timer);
  }, [elsewhere, asking, target]);

  return {
    packs,
    rows,
    busy: rows.some(({ state }) => state.kind === 'waiting' || state.kind === 'loading'),
    prepare: (source) => store.prepare(source, target),
  };
}
