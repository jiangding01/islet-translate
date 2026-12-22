// Test-only: defaults for the fields appended after M0, so older fixtures stay short.
export const EXTRA_DEFAULTS = {
  translation: { engine: 'google', style: 'general' },
  page: { style: 'faded', mode: 'bilingual', isleDock: 'right', holdKey: 'ctrl' },
  selection: { showDot: true },
  captions: { enabled: true },
  providers: {
    openai: {
      baseURL: 'https://api.openai.com/v1',
      model: 'gpt-6-luna',
      thinking: false,
      extraBody: '',
    },
    deepseek: { model: 'deepseek-flash', thinking: false },
    gemini: { model: '', thinking: false },
  },
  customProviders: {},
  customStyles: {},
} as const;
