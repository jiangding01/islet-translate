import { type KeyedEngine, takesApiKey } from '@/lib/config/engine-fields';
import { isPlainObject } from '@/lib/config/merge';
import type { KeyValueStore } from '@/lib/config/repository';
import { BUILTIN_ENGINES, isCustomProviderId, isEngineId } from '@/lib/config/types';
import { type AppError, appError } from '@/lib/errors';

export const SECRETS_STORAGE_KEY = 'secrets';

/** Built-in engines that take a key; custom providers are keyed by their id. */
export const BUILTIN_SECRET_PROVIDERS = BUILTIN_ENGINES.filter((engine) => takesApiKey(engine));
export type SecretProvider = KeyedEngine;

export function isSecretProvider(value: unknown): value is SecretProvider {
  return isEngineId(value) && takesApiKey(value);
}

export interface SecretStatus {
  configured: boolean;
  last4: string;
}

/** API keys are printable ASCII without spaces (0x21–0x7E). */
const VISIBLE_ASCII = /^[\x21-\x7E]*$/;
export const MAX_SECRET_LENGTH = 512;

export function invalidSecretError(): AppError {
  return appError(
    'validation',
    'validation/invalid-secret',
    'API key must be visible ASCII, at most 512 characters',
  );
}

/**
 * Trims; then accepts visible ASCII only (no inner spaces, invisible marks,
 * curly quotes or CJK), at most 512 characters. Never echoes the value.
 */
export function cleanApiKey(raw: string): string {
  const key = raw.trim();
  if (key.length > MAX_SECRET_LENGTH || !VISIBLE_ASCII.test(key)) throw invalidSecretError();
  return key;
}

function toStatus(key: string | undefined): SecretStatus {
  if (!key) return { configured: false, last4: '' };
  // Short values would be fully revealed by a suffix.
  return { configured: true, last4: key.length >= 8 ? key.slice(-4) : '' };
}

function readSecrets(raw: unknown): Partial<Record<SecretProvider, string>> {
  if (!isPlainObject(raw)) return {};
  const secrets: Partial<Record<SecretProvider, string>> = {};
  for (const [provider, value] of Object.entries(raw)) {
    if (isSecretProvider(provider) && typeof value === 'string' && value !== '') {
      secrets[provider] = value;
    }
  }
  return secrets;
}

export interface SecretStore {
  /** Background only. */
  get(provider: SecretProvider): Promise<string | undefined>;
  /** Overwrite semantics, so a retry after a lost reply is safe. `null` (or blank) deletes. */
  set(provider: SecretProvider, key: string | null): Promise<SecretStatus>;
  /** Every built-in provider, plus each custom provider that has a key. */
  status(): Promise<Partial<Record<SecretProvider, SecretStatus>>>;
  /** Deletes the keys of custom providers that no longer exist; returns how many. */
  pruneCustom(existing: ReadonlySet<string>): Promise<number>;
}

export function createSecretStore(store: KeyValueStore): SecretStore {
  // Read-modify-write on one object: serialize writers.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    async get(provider) {
      return readSecrets(await store.get(SECRETS_STORAGE_KEY))[provider];
    },

    set(provider, key) {
      return enqueue(async () => {
        const cleaned = key === null ? '' : cleanApiKey(key);
        const secrets = readSecrets(await store.get(SECRETS_STORAGE_KEY));
        if (cleaned === '') delete secrets[provider];
        else secrets[provider] = cleaned;
        await store.set(SECRETS_STORAGE_KEY, secrets);
        return toStatus(secrets[provider]);
      });
    },

    pruneCustom(existing) {
      return enqueue(async () => {
        const secrets = readSecrets(await store.get(SECRETS_STORAGE_KEY));
        const stale = Object.keys(secrets).filter(
          (provider) => isCustomProviderId(provider) && !existing.has(provider),
        ) as SecretProvider[];
        if (stale.length === 0) return 0;
        for (const provider of stale) delete secrets[provider];
        await store.set(SECRETS_STORAGE_KEY, secrets);
        return stale.length;
      });
    },

    async status() {
      const secrets = readSecrets(await store.get(SECRETS_STORAGE_KEY));
      const providers = new Set<SecretProvider>([
        ...BUILTIN_SECRET_PROVIDERS,
        ...(Object.keys(secrets) as SecretProvider[]),
      ]);
      return Object.fromEntries(
        [...providers].map((provider) => [provider, toStatus(secrets[provider])]),
      );
    },
  };
}
