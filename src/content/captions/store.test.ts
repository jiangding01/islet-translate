import { describe, expect, it, vi } from 'vitest';
import { type CapturedCaptions, captionsKey } from './bridge';
import { createCaptionsStore, MAX_FILES } from './store';

const file = (change: Partial<CapturedCaptions> = {}): CapturedCaptions => ({
  videoId: 'AAAAAAAAAAA',
  lang: 'en',
  kind: '',
  name: '',
  tlang: '',
  body: 'x',
  ...change,
});
const keyOf = (captions: CapturedCaptions) => captionsKey(captions.videoId, captions);

describe('the caption store', () => {
  it('keeps the file it has when the same one comes again, and replaces a changed one', () => {
    const store = createCaptionsStore();
    const changed = vi.fn();
    store.onChange(changed);
    const first = file();
    store.put(first);
    store.put(file());
    expect(store.use(keyOf(first))).toBe(first);
    // Told all the same: see CaptionsStore.
    expect(changed).toHaveBeenCalledTimes(2);
    const second = file({ body: 'y' });
    store.put(second);
    expect(store.use(keyOf(first))).toBe(second);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('counts the same file again as used, so an advertisement cannot push it out', () => {
    const store = createCaptionsStore();
    const files = Array.from({ length: MAX_FILES }, (_, index) =>
      file({ videoId: `video-${index}` }),
    );
    for (const one of files) {
      store.put(one);
      store.use(keyOf(one));
    }
    const [oldest] = files as [CapturedCaptions];
    store.put({ ...oldest });
    store.put(file({ videoId: 'advert' }));
    expect(store.use(keyOf(oldest))).toBe(oldest);
  });

  it('keeps tracks apart that differ in any field', () => {
    const store = createCaptionsStore();
    const files = [
      {},
      { name: 'Commentary' },
      { kind: 'asr' },
      { tlang: 'fr' },
      { lang: 'de' },
    ].map((change, index) => file({ ...change, body: String(index) }));
    for (const one of files) store.put(one);
    for (const one of files) expect(store.use(keyOf(one))).toBe(one);
  });

  it('drops the least recently used, never the one in use', () => {
    const store = createCaptionsStore();
    const main = file();
    store.put(main);
    store.use(keyOf(main));
    const ads = Array.from({ length: MAX_FILES + 3 }, (_, i) =>
      file({ videoId: `AD${String(i).padStart(9, '0')}` }),
    );
    for (const ad of ads) store.put(ad);
    expect(store.use(keyOf(main))).toBe(main);
    const kept = ads.filter((ad) => store.use(keyOf(ad)));
    expect(kept).toEqual(ads.slice(-(MAX_FILES - 1)));
  });
});
