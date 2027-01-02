// What the background and the page both need to know of an article's translations
// (docs/plans/subtitle-article-pr2.md). Pure, no imports: the content side bundles it, too.

/** The model puts this before a sentence that begins a new paragraph. */
export const PARAGRAPH_MARK = '¶';
const LEADING_MARK = /^\s*¶[\s¶]*/;

export const startsParagraph = (text: string) => LEADING_MARK.test(text);
/** Anywhere else it is a slip of the model, or a music note in the captions: never text. */
export const withoutMark = (text: string) =>
  text.replace(LEADING_MARK, '').replaceAll(PARAGRAPH_MARK, '');

/** What a request may say of the sentences before its own. */
export const ARTICLE_CONTEXT_LIMITS = { maxItems: 3, maxChars: 1500 } as const;

/** Shorter ones repeat in any talk: "Yes." and "Yeah." are one word in Chinese. */
const MIN_REPEATED = 8;

/**
 * Whether two sentences in a row, of different words, have the same translation. Every item may
 * be there with the right number and yet be one sentence off: this is the trace that leaves.
 * An absent text is a gap: what stands on either side of it is not in a row.
 */
export function hasRepeats(
  sources: readonly string[],
  translations: readonly (string | undefined)[],
): boolean {
  const plain = (text: string) => text.replace(/\s+/g, '').toLowerCase();
  return translations.some((translation, index) => {
    const before = translations[index - 1];
    if (translation === undefined || before === undefined) return false;
    const text = plain(withoutMark(translation));
    return (
      text.length >= MIN_REPEATED &&
      text === plain(withoutMark(before)) &&
      plain(sources[index] ?? '') !== plain(sources[index - 1] ?? '')
    );
  });
}
