import { describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/lib/config/defaults';
import { fieldChange, hasEditableBaseURL, takesApiKey } from '@/lib/config/engine-fields';
import { BUILTIN_ENGINES, type Engine } from '@/lib/config/types';
import { engineReadiness } from '@/lib/engine-view';
import { checkEngineEndpoint } from './permissions';
import { resolveProviderSettings } from './provider-settings';
import { getAdapter } from './providers/registry';
import { BUILTIN_SECRET_PROVIDERS, isSecretProvider } from './secrets';

// Every decision that depends on which engine it is, in one place: a new engine has to show up
// here with its own row, and a refactor must leave the existing rows as they are.

const CUSTOM = 'custom-aaaaaaaa';
const config = createDefaultConfig('en');
config.providers.openai.model = 'openai-model';
config.providers.deepseek.model = 'deepseek-model';
config.providers.gemini.model = 'gemini-model';
config.customProviders[CUSTOM] = { name: 'A', baseURL: 'http://localhost:11434/v1', model: 'q' };

const ROWS: Record<
  string,
  {
    kind: 'mt' | 'llm';
    key: boolean;
    editable: boolean;
    model: string;
    baseURL: string;
    /** Absent: nothing leaves this device. */
    origin: string | undefined;
  }
> = {
  google: {
    kind: 'mt',
    key: false,
    editable: false,
    model: '',
    baseURL: '',
    origin: 'https://translate.googleapis.com',
  },
  'chrome-local': {
    kind: 'mt',
    key: false,
    editable: false,
    model: '',
    baseURL: '',
    origin: undefined,
  },
  openai: {
    kind: 'llm',
    key: true,
    editable: true,
    model: 'openai-model',
    baseURL: 'https://api.openai.com/v1',
    origin: 'https://api.openai.com',
  },
  deepseek: {
    kind: 'llm',
    key: true,
    editable: false,
    model: 'deepseek-model',
    baseURL: 'https://api.deepseek.com',
    origin: 'https://api.deepseek.com',
  },
  gemini: {
    kind: 'llm',
    key: true,
    editable: false,
    model: 'gemini-model',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    origin: 'https://generativelanguage.googleapis.com',
  },
  [CUSTOM]: {
    kind: 'llm',
    key: true,
    editable: true,
    model: 'q',
    baseURL: 'http://localhost:11434/v1',
    origin: 'http://localhost:11434',
  },
};

describe('what each engine is', () => {
  it('covers every built-in engine', () => {
    expect(Object.keys(ROWS)).toEqual([...BUILTIN_ENGINES, CUSTOM]);
  });

  it.each(Object.keys(ROWS) as Engine[])('%s', async (engine) => {
    const row = ROWS[engine];
    if (!row) throw new Error(`no row for ${engine}`);
    expect(getAdapter(engine).kind).toBe(row.kind);
    expect(takesApiKey(engine)).toBe(row.key);
    expect(isSecretProvider(engine)).toBe(row.key);
    expect(hasEditableBaseURL(engine)).toBe(row.editable);
    const settings = resolveProviderSettings(engine, config);
    expect(settings.baseURL).toBe(row.baseURL);
    expect(settings.model).toBe(row.model);
    // A model name typed in the settings has somewhere to go.
    expect(fieldChange(engine, 'model', 'm') !== undefined).toBe(row.key);

    const contains = vi.fn(async () => true);
    const endpoint = await checkEngineEndpoint(engine, settings.baseURL, { contains });
    const reached = (origin: string | undefined) => ({
      ok: true,
      data: origin ? { origin } : null,
    });
    expect(endpoint).toMatchObject(reached(row.origin));
    expect(contains).toHaveBeenCalledTimes(engine === CUSTOM ? 1 : 0);

    // A fixed endpoint wins over whatever address is passed in.
    const elsewhere = await checkEngineEndpoint(engine, 'https://elsewhere.example', { contains });
    expect(elsewhere).toMatchObject(
      reached(row.editable ? 'https://elsewhere.example' : row.origin),
    );

    // Only a built-in engine with a key is held back for want of one.
    const readiness = engineReadiness({
      engine,
      baseURL: settings.baseURL,
      model: 'm',
      secret: undefined,
      granted: true,
      packs: { supported: true, target: 'en', packs: { ja: 'available' } },
    });
    expect(readiness.reason).toBe(row.key && engine !== CUSTOM ? 'needs-key' : undefined);
  });

  it('gives each engine the adapter of its own API', () => {
    const openai = getAdapter('openai');
    expect(getAdapter('deepseek')).toBe(openai);
    expect(getAdapter(CUSTOM)).toBe(openai);
    expect(getAdapter('gemini')).not.toBe(openai);
    expect(getAdapter('google')).not.toBe(getAdapter('gemini'));
  });

  it('keeps the stored keys to the engines that take one', () => {
    expect([...BUILTIN_SECRET_PROVIDERS]).toEqual(['openai', 'deepseek', 'gemini']);
  });

  it('refuses a custom provider that is gone', () => {
    expect(() => resolveProviderSettings('custom-zzzzzzzz', config)).toThrowError(
      expect.objectContaining({ code: 'config/provider-missing' }),
    );
  });
});
