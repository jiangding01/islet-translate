import type { Unit } from './discover';

// Which of the units pinned to one line (`isSingleLineLocked`) get a translation after all:
// titles in lists and tables of contents, where the box grows by a line and nothing around it
// is pushed or cut. Buttons, tags and rows of a set height do not (docs/plans/single-line-titles.md).
// Reads layout: only for locked units, on their way into the queue.

/** Scripts written without spaces (and the Japanese long vowel mark): two characters count as a word. */
const UNSPACED =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\u30FC\uFF70]/gu;
const LETTER = /\p{L}/u;
const LETTER_OR_DIGIT = /[\p{L}\d]/u;
const HEADINGS = 'h1,h2,h3,h4,h5,h6';

const TITLE_WORDS = 3;
/** How far up a set height, and a positioned box, are looked for (the root is the first level). */
const HEIGHT_LEVELS = 4;
const LEVELS = 6;
/** A scroller this many times as tall as the title has room; a lower one is a strip of tabs. */
const SCROLLER_TITLES = 3;
/** A row with more pieces of text than this is a line of details, not a title with its date. */
const ROW_TEXTS = 3;
/** Narrower than this, a title that is cut off has no room for a translation either. */
const NARROW_EMS = 5;

function countWords(text: string): number {
  const unspaced = text.match(UNSPACED)?.length ?? 0;
  const spaced = text.replace(UNSPACED, ' ').split(/\s+/);
  return Math.ceil(unspaced / 2) + spaced.filter((word) => LETTER.test(word)).length;
}

/** Long enough for a title. A heading may be shorter, but not a lone name such as `org/model-7B`. */
function readsLikeTitle(root: Element, text: string): boolean {
  const words = countWords(text);
  if (words >= TITLE_WORDS) return true;
  if (!root.closest(HEADINGS)) return false;
  return words === 2 || /^[\p{L}\p{M}]+$/u.test(text.trim());
}

/**
 * Its height is being animated: `auto` reads as pixels meanwhile, and nothing asks again once it
 * is over. Not `max-height`: that ends in pixels, there is no animating it to `none`.
 */
function heightIsMoving(el: Element): boolean {
  return el
    .getAnimations()
    .some(
      ({ effect, playState }) =>
        playState === 'running' &&
        (effect as KeyframeEffect | null)?.getKeyframes?.().some((frame) => 'height' in frame),
    );
}

/** In pixels: the Typed OM keeps `auto` and percentages, which getComputedStyle turns into them. */
function hasSetHeight(el: Element): boolean {
  const styles = el.computedStyleMap();
  const pixels = (name: string) => {
    const { unit, value } = (styles.get(name) ?? {}) as Partial<CSSUnitValue>;
    return unit === 'px' ? value : undefined;
  };
  if (pixels('max-height') !== undefined) return true;
  // Zero is a closed panel, most of which open to `auto`. Its first title already counts as in
  // range, and nothing asks again once it is open.
  return !!pixels('height') && !heightIsMoving(el);
}

function canGrow(root: Element, win: Window): boolean {
  // Every Chrome this extension supports has it; test environments may not.
  if (typeof root.computedStyleMap !== 'function') return false;
  const { body } = win.document;
  let el: Element | null = root;
  for (let level = 1; el && el !== body && level <= LEVELS; level += 1, el = el.parentElement) {
    const { display, overflowY, position } = win.getComputedStyle(el);
    if (display === 'contents') continue;
    const scrolls = overflowY === 'auto' || overflowY === 'scroll';
    if (scrolls && el.clientHeight >= root.clientHeight * SCROLLER_TITLES) return true;
    // Rows of a virtual list, text over a picture: growing covers what is below.
    if (position === 'absolute' || position === 'fixed') return false;
    if (level <= HEIGHT_LEVELS && hasSetHeight(el)) return false;
  }
  return true;
}

/** Whether the parent lays its children out side by side. */
function isRow({ display, flexDirection, gridTemplateColumns }: CSSStyleDeclaration): boolean {
  if (display === 'flex') return !flexDirection.startsWith('column');
  // Computed to one length per column, with line names in between.
  return display === 'grid' && gridTemplateColumns.split(/\s+/).filter(isLength).length > 1;
}
const isLength = (value: string) => value.endsWith('px');

/** The main text of its row, not a tag or one of the details beside a title. */
function leadsItsRow(root: Element, win: Window): boolean {
  const parent = root.parentElement;
  if (!parent) return false;
  const style = win.getComputedStyle(parent);
  if (style.display.startsWith('inline-')) return false;
  if (!isRow(style)) return true;
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && LETTER_OR_DIGIT.test(node.nodeValue ?? '')) {
      return false;
    }
  }
  const own = root.getBoundingClientRect();
  let texts = 1;
  // Outwards from the title: a grid may hold hundreds of them.
  for (const next of ['previousElementSibling', 'nextElementSibling'] as const) {
    for (let mate = root[next]; mate; mate = mate[next]) {
      const box = mate.getBoundingClientRect();
      if (box.width <= 1 || !LETTER_OR_DIGIT.test(mate.textContent ?? '')) continue;
      if (box.top >= own.bottom || box.bottom <= own.top) {
        // Another line of the grid; in a flex box also a tag raised above the title.
        if (style.display === 'grid') break;
        continue;
      }
      texts += 1;
      if (box.width > own.width || texts > ROW_TEXTS) return false;
    }
  }
  return true;
}

/** Whether a unit pinned to one line is a title with room for a translation below it. */
export function hasRoomBelow({ kind, root, seg }: Unit, win: Window): boolean {
  if (kind !== 'block') return false;
  const style = win.getComputedStyle(root);
  const { display, fontSize, textOverflow, whiteSpace } = style;
  if (whiteSpace !== 'nowrap' || textOverflow !== 'ellipsis') return false;
  if (/^(?:inline|flex|grid)/.test(display)) return false;
  // The old flex box, a row unless told otherwise: the translation would go beside the title.
  if (display === '-webkit-box' && style.webkitBoxOrient !== 'vertical') return false;
  // A sidebar folded to its icons: one character to a line.
  const narrow = root.clientWidth < NARROW_EMS * Number.parseFloat(fontSize);
  if (narrow && root.scrollWidth > root.clientWidth) return false;
  return readsLikeTitle(root, seg.prose) && canGrow(root, win) && leadsItsRow(root, win);
}
