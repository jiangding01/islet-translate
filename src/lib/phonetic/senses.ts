import { browser } from 'wxt/browser';
import { isHeadword, lemmaCandidates } from './lemma';
import { SENSE_SHARDS } from './senses.generated';
import { createShardStore, FAILED } from './shard-store';
import { isAllCaps, phoneticKey } from './word';

// Simplified Chinese dictionary senses for single English words, from the bundled sharded
// table public/dict/zh/<shard>.tsv (built by scripts/build-senses.mjs from ECDICT). Background
// only; nothing here throws.

export interface SenseHit {
  /** The word's own senses, one line each (`n. 银行, 堤, 岸`). */
  own?: string[];
  /** The headword the word is a form of, with its senses. */
  base?: { word: string; lines: string[] };
}

export type LookupSenses = (text: string) => Promise<SenseHit | undefined>;

export interface SenseLookupDeps {
  fetch?: typeof fetch;
  /** A shard's address; defaults to the packaged file. */
  url?: (shard: string) => string;
  /** The shards that exist, space-separated; defaults to the generated list. */
  shards?: string;
}

interface SenseRow {
  own: string[];
  headword?: string;
}

/** `word\tsenses\theadword` lines; senses are separated by a literal `\n`. */
export function parseSenseTable(text: string): Map<string, SenseRow> {
  const table = new Map<string, SenseRow>();
  for (const line of text.split('\n')) {
    const [word, own, headword] = line.split('\t');
    if (!word) continue;
    table.set(word, { own: own ? own.split('\\n') : [], headword: headword || undefined });
  }
  return table;
}

export function createSenseLookup(deps: SenseLookupDeps = {}): LookupSenses {
  const get = createShardStore({
    shards: deps.shards ?? SENSE_SHARDS,
    url:
      deps.url ??
      ((shard) => (browser.runtime.getURL as (path: string) => string)(`/dict/zh/${shard}.tsv`)),
    parse: parseSenseTable,
    fetch: deps.fetch,
  });

  /** The headword the inflection rules lead to: the first candidate with senses of its own. */
  async function byRules(word: string): Promise<string | undefined> {
    for (const { stem } of lemmaCandidates(word)) {
      if (!isHeadword(stem)) continue;
      const row = await get(stem);
      // Unread, it may be the one: going on could name a wrong word (`does` → `doe`).
      if (row === FAILED) return undefined;
      if (row && row.own.length > 0) return stem;
    }
    return undefined;
  }

  return async (text) => {
    const word = phoneticKey(text);
    if (word === undefined) return undefined;
    const row = await get(word);
    if (row === FAILED) return undefined;
    // In capitals it is likely an abbreviation, no form of anything: CORS is not of `cor`.
    // A word in the table without a headword has none: the rules are for the others.
    const headword = isAllCaps(text) ? undefined : row ? row.headword : await byRules(word);
    const base = headword === undefined ? undefined : await get(headword);
    const hit: SenseHit = {};
    if (row && row.own.length > 0) hit.own = row.own;
    if (headword !== undefined && base && base !== FAILED && base.own.length > 0) {
      hit.base = { word: headword, lines: base.own };
    }
    return hit.own || hit.base ? hit : undefined;
  };
}
