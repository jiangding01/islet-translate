import { type BuiltinEngine, type Engine, isBuiltinEngine } from '@/lib/config/types';
import type { ProviderAdapter } from '../types';
import { createChromeLocalAdapter } from './chrome-local';
import { createGeminiAdapter } from './gemini';
import { createGoogleAdapter } from './google';
import { createOpenAICompatAdapter } from './openai-compat';

const openaiCompat = createOpenAICompatAdapter();

const ADAPTERS: Record<BuiltinEngine, ProviderAdapter> = {
  google: createGoogleAdapter(),
  'chrome-local': createChromeLocalAdapter(),
  openai: openaiCompat,
  deepseek: openaiCompat,
  gemini: createGeminiAdapter(),
};

/** Custom providers speak the OpenAI API. */
export function getAdapter(engine: Engine): ProviderAdapter {
  return isBuiltinEngine(engine) ? ADAPTERS[engine] : openaiCompat;
}
