// The welcome page's sample (M4-F): data the page sends to the background to translate, not
// interface copy. English, unless English is the target language (translating English into
// English shows nothing), then Simplified Chinese. The e2e harness imports these texts to tell
// the sample request apart from the requests a test makes (tests/e2e/harness.ts).

export const WELCOME_SAMPLES = {
  en: 'Design is not just what it looks like and feels like. Design is how it works.',
  'zh-CN': '好的工具不挡你的路：需要时它就在那里，不需要时你几乎感觉不到它。', // i18n-ignore: sample text
} as const;

export type WelcomeSampleLang = keyof typeof WELCOME_SAMPLES;

/** The sample for a target language, with its own language for the element's `lang`. */
export function welcomeSample(target: string): { text: string; lang: WelcomeSampleLang } {
  const lang = target === 'en' ? 'zh-CN' : 'en';
  return { text: WELCOME_SAMPLES[lang], lang };
}
