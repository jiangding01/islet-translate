import { defaultTargetLanguage } from '@/lib/languages';
import { CONFIG_SCHEMA_VERSION, type ConfigSnapshot, type ConfigV1 } from './types';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export function createDefaultConfig(uiLanguage: string): ConfigV1 {
  return {
    ui: { theme: 'system' },
    language: { target: defaultTargetLanguage(uiLanguage), source: 'auto', inputTarget: 'en' },
    translation: { engine: 'google', style: 'general' },
    page: { style: 'faded', mode: 'bilingual', isleDock: 'right', holdKey: 'ctrl' },
    selection: { showDot: true },
    captions: { enabled: true },
    providers: {
      openai: {
        baseURL: DEFAULT_OPENAI_BASE_URL,
        model: 'gpt-6-luna',
        thinking: false,
        extraBody: '',
      },
      deepseek: { model: 'deepseek-flash', thinking: false },
      gemini: { model: '', thinking: false },
    },
    customProviders: {},
    customStyles: {},
  };
}

export function createDefaultSnapshot(uiLanguage: string): ConfigSnapshot {
  return { schemaVersion: CONFIG_SCHEMA_VERSION, data: createDefaultConfig(uiLanguage) };
}
