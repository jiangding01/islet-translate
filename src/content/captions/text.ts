/** Written without spaces between words, and twice as wide as a Latin letter. */
const isWide = (code: number) =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe6f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  (code >= 0x20000 && code <= 0x3fffd);

const isHangul = (code: number) =>
  code >= 0x1100 && (code <= 0x115f || code >= 0xac00) && code <= 0xd7a3;

/** Width in Latin letters. */
export function textWidth(text: string): number {
  let width = 0;
  for (const char of text) width += isWide(char.codePointAt(0) ?? 0) ? 2 : 1;
  return width;
}

/** A space between two pieces, except in Chinese and Japanese. */
function gap(left: string, right: string): string {
  const before = [...left.slice(-2)].at(-1)?.codePointAt(0) ?? 0;
  const after = right.codePointAt(0) ?? 0;
  const tight = isWide(before) && isWide(after) && !isHangul(before) && !isHangul(after);
  return tight ? '' : ' ';
}

/**
 * The pieces as one line. Looks at the last piece only, never at the text so far: a caption
 * file may put a hundred thousand lines into one caption, and that would take minutes.
 */
export function joinText(pieces: readonly string[]): string {
  const parts: string[] = [];
  let last = '';
  for (const piece of pieces) {
    if (!piece) continue;
    if (last) parts.push(gap(last, piece));
    parts.push(piece);
    last = piece;
  }
  return parts.join('');
}
