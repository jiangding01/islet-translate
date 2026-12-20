import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appError, fail, ok } from '@/lib/errors';
import type { LanguageCode } from '@/lib/languages';
import type {
  Availability,
  DownloadMonitor,
  LanguagePair,
  LocalPacks,
  LocalTranslator,
} from '@/lib/local-translator';
import { createPackStore, packRows } from './local-packs';

const TARGET = 'zh-CN';

function setup(initial: LocalPacks['packs'] = {}) {
  /** What the background would answer. */
  const states: LocalPacks['packs'] = {
    en: 'downloadable',
    ja: 'downloadable',
    ko: 'downloadable',
    'zh-TW': 'downloadable',
    ...initial,
  };
  const downloads: {
    pair: LanguagePair;
    progress(loaded: number): void;
    resolve(): void;
    reject(): void;
  }[] = [];
  const destroy = vi.fn();
  const create = vi.fn(
    ({
      monitor,
      ...pair
    }: LanguagePair & {
      monitor?: (monitor: DownloadMonitor) => void;
    }): Promise<LocalTranslator> => {
      const listeners: ((event: { loaded: number }) => void)[] = [];
      monitor?.({ addEventListener: (_type, listener) => void listeners.push(listener) });
      return new Promise((resolve, reject) => {
        downloads.push({
          pair,
          progress: (loaded) => {
            for (const listener of listeners) listener({ loaded });
          },
          resolve: () => resolve({ translate: async (text) => text, destroy }),
          reject: () => reject(new DOMException('offline', 'NetworkError')),
        });
      });
    },
  );
  const read = vi.fn(async (target: LanguageCode) =>
    ok<LocalPacks>({ supported: true, target, packs: { ...states } }),
  );
  const store = createPackStore({
    api: () => ({ availability: async (): Promise<Availability> => 'available', create }),
    read,
  });
  const state = (source: LanguageCode, target: LanguageCode = TARGET) =>
    packRows(store.snapshot(), target).find((row) => row.source === source)?.state;
  return { store, states, downloads, create, read, destroy, state };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('language pack rows', () => {
  it('are checking until the background answers, then show what it sees', async () => {
    const t = setup({ ja: 'available', ko: 'downloading', 'zh-TW': 'unavailable' });
    expect(t.state('en')).toEqual({ kind: 'checking' });
    await t.store.refresh(TARGET);
    expect(packRows(t.store.snapshot(), TARGET)).toEqual([
      { source: 'en', state: { kind: 'missing' } },
      { source: 'ja', state: { kind: 'ready' } },
      { source: 'ko', state: { kind: 'waiting', slow: false } },
    ]);
  });

  it('are none when Chrome has no such engine, rather than checking for ever', async () => {
    const t = setup();
    t.read.mockResolvedValue({ ok: true, data: { supported: false, target: TARGET, packs: {} } });
    await t.store.refresh(TARGET);
    expect(packRows(t.store.snapshot(), TARGET)).toEqual([]);
  });

  it('belong to one target language: another one is checked anew', async () => {
    const t = setup({ en: 'available' });
    await t.store.refresh(TARGET);
    expect(t.state('ja', 'en')).toEqual({ kind: 'checking' });
  });

  it('drop an answer for a target no longer on screen', async () => {
    const t = setup({ en: 'available' });
    const late = Promise.withResolvers<void>();
    t.read.mockImplementationOnce(async (target) => {
      await late.promise;
      return ok<LocalPacks>({ supported: true, target, packs: {} });
    });
    const first = t.store.refresh('en');
    await t.store.refresh(TARGET);
    late.resolve();
    await first;
    expect(t.state('en')).toEqual({ kind: 'ready' });
  });
});

describe('preparing a pack', () => {
  it('starts the download in the same tick, before anything is awaited', async () => {
    const t = setup();
    await t.store.refresh(TARGET);
    void t.store.prepare('en', TARGET);
    expect(t.create).toHaveBeenCalledTimes(1);
    expect(t.downloads[0]?.pair).toEqual({ sourceLanguage: 'en', targetLanguage: 'zh' });
    expect(t.state('en')).toEqual({ kind: 'waiting', slow: false });
    // A second press while it runs starts nothing.
    expect(await t.store.prepare('en', TARGET)).toBe(false);
    expect(t.create).toHaveBeenCalledTimes(1);
  });

  it('goes from waiting to a percentage to ready, once the background has it too', async () => {
    const t = setup();
    await t.store.refresh(TARGET);
    const done = t.store.prepare('en', TARGET);
    t.downloads[0]?.progress(0);
    expect(t.state('en')).toEqual({ kind: 'waiting', slow: false });
    t.downloads[0]?.progress(0.424);
    expect(t.state('en')).toEqual({ kind: 'loading', percent: 42 });
    // Progress was made: the "slow network" line no longer comes.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.state('en')).toEqual({ kind: 'loading', percent: 42 });
    t.states.en = 'available';
    t.downloads[0]?.resolve();
    expect(await done).toBe(true);
    expect(t.state('en')).toEqual({ kind: 'ready' });
    expect(t.destroy).toHaveBeenCalledOnce();
  });

  it('says it may take minutes after one without any progress', async () => {
    const t = setup();
    await t.store.refresh(TARGET);
    void t.store.prepare('en', TARGET);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(t.state('en')).toEqual({ kind: 'waiting', slow: false });
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.state('en')).toEqual({ kind: 'waiting', slow: true });
  });

  it('shows a failure and can be tried again; late progress does not revive it', async () => {
    const t = setup();
    await t.store.refresh(TARGET);
    const first = t.store.prepare('en', TARGET);
    t.downloads[0]?.reject();
    expect(await first).toBe(false);
    expect(t.state('en')).toEqual({ kind: 'failed' });
    t.downloads[0]?.progress(0.5);
    expect(t.state('en')).toEqual({ kind: 'failed' });
    void t.store.prepare('en', TARGET);
    expect(t.state('en')).toEqual({ kind: 'waiting', slow: false });
  });

  it('is not ready when the background cannot use it', async () => {
    const t = setup();
    await t.store.refresh(TARGET);
    const done = t.store.prepare('en', TARGET);
    t.read.mockResolvedValueOnce(fail(appError('network', 'network/extension-unreachable', 'x')));
    t.downloads[0]?.resolve();
    expect(await done).toBe(false);
    expect(t.state('en')).toEqual({ kind: 'failed' });
  });

  it('keeps going for its own target while another one is on screen', async () => {
    const t = setup();
    await t.store.refresh(TARGET);
    const done = t.store.prepare('ja', TARGET);
    await t.store.refresh('en');
    t.states.ja = 'available';
    t.downloads[0]?.resolve();
    expect(await done).toBe(true);
    // The other target's rows are still on screen, not wiped by this answer.
    expect(t.store.snapshot().packs?.target).toBe('en');
  });
});
