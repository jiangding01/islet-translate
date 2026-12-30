import { browser } from 'wxt/browser';
import { deriveForm } from './derive';
import { lemmaCandidates } from './lemma';
import { createShardStore, FAILED, type ShardStore } from './shard-store';
import { SHARDS } from './shards.generated';
import { americanSpellings } from './spelling';
import { phoneticKey } from './word';

// British and American IPA for single English words, from the bundled sharded tables
// public/dict/gb/<shard>.tsv and public/dict/us/<shard>.tsv (built by
// scripts/build-phonetics.mjs from ECDICT and ipa-dict). Background only: see shard-store.ts
// for how shards are read and kept. One accent failing never affects the other, and nothing
// here throws.

export type Accent = 'uk' | 'us';

const ACCENTS: Accent[] = ['uk', 'us'];
const DIRS: Record<Accent, string> = { uk: 'gb', us: 'us' };

export interface PhoneticHit {
  uk?: string;
  us?: string;
  /** Set when the readings are the headword's: the form's own could not be derived. */
  lemma?: string;
}

export type LookupPhonetic = (text: string) => Promise<PhoneticHit | undefined>;

export interface PhoneticLookupDeps {
  fetch?: typeof fetch;
  /** A shard's address; defaults to the packaged file. */
  url?: (accent: Accent, shard: string) => string;
  /** The shards that exist, space-separated per accent; defaults to the generated list. */
  shards?: Record<Accent, string>;
  maxShards?: number;
}

/** `word\tipa` lines; `#` lines are comments. */
export function parsePhoneticTable(text: string): Map<string, string> {
  const table = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const ipa = line.slice(tab + 1).trim();
    if (ipa) table.set(line.slice(0, tab), ipa);
  }
  return table;
}

interface Reading {
  ipa: string;
  lemma?: string;
}

/** The word's reading in one accent: its own, derived from its headword's, or the headword's. */
async function readIn(
  get: ShardStore<string>,
  word: string,
): Promise<Reading | undefined | typeof FAILED> {
  const ipa = await get(word);
  if (ipa === FAILED) return FAILED;
  if (ipa !== undefined) return { ipa };
  for (const { stem, suffix } of lemmaCandidates(word)) {
    const found = await get(stem);
    if (found === FAILED) return FAILED;
    if (found === undefined) continue;
    const derived = deriveForm(found, suffix, stem);
    return derived ? { ipa: derived } : { ipa: found, lemma: stem };
  }
  return undefined;
}

export function createPhoneticLookup(deps: PhoneticLookupDeps = {}): LookupPhonetic {
  const url =
    deps.url ??
    ((accent: Accent, shard: string) =>
      (browser.runtime.getURL as (path: string) => string)(`/dict/${DIRS[accent]}/${shard}.tsv`));
  const shards = deps.shards ?? SHARDS;
  const store = (accent: Accent) =>
    createShardStore({
      shards: shards[accent],
      url: (shard) => url(accent, shard),
      parse: parsePhoneticTable,
      fetch: deps.fetch,
      maxShards: deps.maxShards,
    });
  const stores = { uk: store('uk'), us: store('us') };

  return async (text) => {
    const word = phoneticKey(text);
    if (word === undefined) return undefined;
    const found = await Promise.all(
      ACCENTS.map(async (accent) => {
        const get = stores[accent];
        const reading = await readIn(get, word);
        if (reading !== undefined || accent !== 'us') return reading;
        // A British spelling the American table lacks: its American spelling reads the same.
        for (const variant of americanSpellings(word)) {
          const found = await readIn(get, variant);
          if (found !== undefined) return found;
        }
        return undefined;
      }),
    );
    const readings = ACCENTS.map((accent, index) => {
      const reading = found[index];
      return { accent, reading: reading === FAILED ? undefined : reading };
    });
    // The word's own readings win; headword readings only when there is nothing else, and
    // then only those of one headword (the British one's, when both exist).
    const own = readings.filter(({ reading }) => reading && !reading.lemma);
    const lemma = readings.find(({ reading }) => reading?.lemma)?.reading?.lemma;
    const shown = own.length > 0 ? own : readings.filter(({ reading }) => reading?.lemma === lemma);
    if (shown.length === 0 || !shown[0]?.reading) return undefined;
    const hit: PhoneticHit = {};
    for (const { accent, reading } of shown) if (reading) hit[accent] = reading.ipa;
    if (own.length === 0 && lemma) hit.lemma = lemma;
    return hit;
  };
}
