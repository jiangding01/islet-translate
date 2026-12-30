import { shardFor } from './shard';

// The packaged dictionary tables (public/dict/<dir>/<shard>.tsv), read by the background with
// the extension's own fetch when a word needs a shard, and kept in memory: at most `maxShards`,
// the least recently used dropped first. A failed load is not remembered (the next lookup tries
// again), and nothing here throws.

/** Shards kept in memory per table. */
export const MAX_SHARDS = 128;

/** A failed shard load: the table has no answer this time. */
export const FAILED = Symbol('failed');

export interface ShardStoreDeps<T> {
  /** The shards that exist, space-separated. */
  shards: string;
  url: (shard: string) => string;
  parse: (text: string) => Map<string, T>;
  fetch?: typeof fetch;
  maxShards?: number;
}

export type ShardStore<T> = (word: string) => Promise<T | undefined | typeof FAILED>;

export function createShardStore<T>(deps: ShardStoreDeps<T>): ShardStore<T> {
  const listed = new Set(deps.shards.split(' '));
  const maxShards = deps.maxShards ?? MAX_SHARDS;
  /** Loaded shards, least recently used first. */
  const cache = new Map<string, Map<string, T>>();
  const loading = new Map<string, Promise<Map<string, T> | undefined>>();

  async function fetchShard(shard: string): Promise<Map<string, T> | undefined> {
    try {
      const response = await (deps.fetch ?? fetch)(deps.url(shard));
      if (!response.ok) return undefined;
      return deps.parse(await response.text());
    } catch {
      return undefined;
    }
  }

  function load(shard: string): Promise<Map<string, T> | undefined> {
    const kept = cache.get(shard);
    if (kept) {
      // Most recently used goes last.
      cache.delete(shard);
      cache.set(shard, kept);
      return Promise.resolve(kept);
    }
    let promise = loading.get(shard);
    if (!promise) {
      promise = fetchShard(shard).then((table) => {
        loading.delete(shard);
        if (table) {
          cache.set(shard, table);
          for (const old of cache.keys()) {
            if (cache.size <= maxShards) break;
            cache.delete(old);
          }
        }
        return table;
      });
      loading.set(shard, promise);
    }
    return promise;
  }

  return async (word) => {
    const shard = shardFor(word, listed);
    if (shard === undefined) return undefined;
    const table = await load(shard);
    return table ? table.get(word) : FAILED;
  };
}
