import {
  type BuiltinEngine,
  type ConfigChange,
  type ConfigV1,
  type CustomProviderId,
  type Engine,
  isBuiltinEngine,
  isCustomProviderId,
} from './types';

// What each engine is and where its settings live. Pure and zod-free: used by the background,
// the settings page and the toolbar panel. A new built-in engine fails to compile until it has
// a row here, an adapter (translate/providers/registry.ts), a name and an icon.

interface EngineTraits {
  /** Takes an API key, and needs a model name. */
  keyed: boolean;
  /** The fixed endpoint, `editable` when the user sets it, or `none`: nothing is sent anywhere. */
  endpoint: 'editable' | 'none' | `https://${string}`;
}

const TRAITS = {
  google: { keyed: false, endpoint: 'https://translate.googleapis.com' },
  'chrome-local': { keyed: false, endpoint: 'none' },
  openai: { keyed: true, endpoint: 'editable' },
  deepseek: { keyed: true, endpoint: 'https://api.deepseek.com' },
  gemini: { keyed: true, endpoint: 'https://generativelanguage.googleapis.com/v1beta' },
} as const satisfies Record<BuiltinEngine, EngineTraits>;

const CUSTOM_TRAITS: EngineTraits = { keyed: true, endpoint: 'editable' };

export function engineTraits(engine: Engine): EngineTraits {
  return isBuiltinEngine(engine) ? TRAITS[engine] : CUSTOM_TRAITS;
}

/** Built-in engines that take an API key. */
type KeyedBuiltinEngine = {
  [E in BuiltinEngine]: (typeof TRAITS)[E]['keyed'] extends true ? E : never;
}[BuiltinEngine];

/** Engines that take an API key (optional for custom providers). */
export type KeyedEngine = KeyedBuiltinEngine | CustomProviderId;

export interface EngineFields {
  /** Raw, unnormalized; '' for engines with a fixed endpoint. */
  baseURL: string;
  model: string;
  /** OpenAI, DeepSeek and Gemini: the thinking switch; absent for other engines. */
  thinking?: boolean;
  /** OpenAI and custom providers: extra request body text as stored; absent for others. */
  extraBody?: string;
}

function builtinFields(providers: ConfigV1['providers'], engine: BuiltinEngine): EngineFields {
  switch (engine) {
    case 'google':
    case 'chrome-local':
      return { baseURL: '', model: '' };
    case 'openai':
      return {
        baseURL: providers.openai.baseURL,
        model: providers.openai.model,
        thinking: providers.openai.thinking === true,
        extraBody: providers.openai.extraBody ?? '',
      };
    case 'deepseek':
      return {
        baseURL: '',
        model: providers.deepseek.model,
        thinking: providers.deepseek.thinking === true,
      };
    case 'gemini':
      return {
        baseURL: '',
        model: providers.gemini.model,
        thinking: providers.gemini.thinking === true,
      };
  }
}

/** Configured fields of an engine; undefined for a custom provider that does not exist. */
export function engineFields(
  config: Pick<ConfigV1, 'providers' | 'customProviders'>,
  engine: Engine,
): EngineFields | undefined {
  if (isBuiltinEngine(engine)) return builtinFields(config.providers, engine);
  const custom = Object.hasOwn(config.customProviders, engine)
    ? config.customProviders[engine]
    : undefined;
  return (
    custom && {
      baseURL: custom.baseURL,
      model: custom.model,
      extraBody: custom.extraBody ?? '',
    }
  );
}

/** OpenAI and custom providers let the user set the endpoint. */
export function hasEditableBaseURL(engine: Engine): boolean {
  return engineTraits(engine).endpoint === 'editable';
}

/** Every engine but Google and Chrome's own takes an API key (optional for custom providers). */
export function takesApiKey(engine: Engine): engine is KeyedEngine {
  return engineTraits(engine).keyed;
}

/** The change that stores one field of an engine; undefined when the engine has no such field. */
export function fieldChange(
  engine: Engine,
  field: 'baseURL' | 'model' | 'extraBody',
  value: string,
): ConfigChange | undefined {
  if (isCustomProviderId(engine)) {
    return { path: 'customProviders', key: engine, update: { [field]: value } };
  }
  if (field === 'baseURL') {
    return engine === 'openai' ? { path: 'providers.openai.baseURL', value } : undefined;
  }
  if (field === 'extraBody') {
    return engine === 'openai' ? { path: 'providers.openai.extraBody', value } : undefined;
  }
  switch (engine) {
    case 'openai':
      return { path: 'providers.openai.model', value };
    case 'deepseek':
      return { path: 'providers.deepseek.model', value };
    case 'gemini':
      return { path: 'providers.gemini.model', value };
    case 'google':
    case 'chrome-local':
      return undefined;
    default:
      // A new built-in engine: without this its model name would silently never be saved.
      return engine satisfies never;
  }
}
