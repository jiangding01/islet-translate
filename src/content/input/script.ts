// Polishing's language check (docs/plans/m4e2-polish.md, section 4, step 3): whether a result
// jumped writing system, CJK (Han, kana, Hangul, one class) against everything else. Letters
// only (`\p{L}`): punctuation, digits, spaces, emoji and URLs do not count. Pure functions.

/** Fewer letters than this on either side: too short to judge. */
export const MIN_LETTERS = 4;

const URLS = /\b(?:https?:\/\/|www\.)\S+/gi;
const LETTER = /\p{L}/gu;
/** CJK letters only: Han radicals and the like are symbols. */
const CJK = /(?=\p{L})[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}]/gu;

/** The share of CJK among the letters of `text`, or undefined under MIN_LETTERS letters. */
export function cjkShare(text: string): number | undefined {
  const rest = text.replace(URLS, ' ');
  const all = rest.match(LETTER)?.length ?? 0;
  return all < MIN_LETTERS ? undefined : (rest.match(CJK)?.length ?? 0) / all;
}

/**
 * Whether `result` is in another writing system than `source`: one at least 30% CJK, the
 * other under 10%. A change within one system (English to French, Chinese to Japanese) passes.
 */
export function changedScript(source: string, result: string): boolean {
  const before = cjkShare(source);
  const after = cjkShare(result);
  if (before === undefined || after === undefined) return false;
  return (before >= 0.3 && after < 0.1) || (before < 0.1 && after >= 0.3);
}
