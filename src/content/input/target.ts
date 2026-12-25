import { deepActiveElement } from '../selection/watch';

// Text box translation and polishing (docs/plans/m4e1-input-translate.md, section 2;
// docs/plans/m4e2-polish.md, section 6): which element the shortcut or menu item means, why it
// may be refused, and its text. Pure DOM reads.

/** Same limit as the selection card and the palette (selection/request.ts MAX_SOURCE_LENGTH). */
export const MAX_INPUT_LENGTH = 2000;

/** `input` types whose value is prose. */
const TEXT_TYPES = ['text', 'search'];

/**
 * Text boxes that are not prose, refused with their own notice (not "Click into a text box"):
 * the user is in one. `inspect` lets them past the first rule so that the next one names them.
 */
const SKIPPED_TYPES = ['password', 'email', 'url', 'tel'];

/**
 * `autocomplete` tokens of one-time codes, payment cards (docs/plans/m4e2-polish.md, 6) and
 * passwords: "show password" turns such a box into an ordinary text one.
 */
const SKIPPED_AUTOCOMPLETE = /^(?:one-time-code|cc-.*|current-password|new-password)$/;

/** Code editors: their text is code, and their own model ignores what we write. */
const CODE_EDITORS = '.cm-editor, .CodeMirror, .monaco-editor, .ace_editor';

/** Content a whole-box replacement would lose (links, images, mentions, quotes…). */
const RICH = 'img, a[href], [contenteditable="false"], blockquote, table, video, iframe';

export type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

/** Why a text box is not translated; each has its own notice. */
export type Refusal = 'frame' | 'noTarget' | 'excluded' | 'empty' | 'tooLong';

export type Inspection =
  | {
      ok: true;
      element: Field;
      /** `input`/`textarea` (`control`) or a contenteditable host (`rich`). */
      kind: 'control' | 'rich';
      /** The text, normalized. */
      text: string;
    }
  /** `anchor`: what the notice hangs under; none means the top of the viewport. */
  | { ok: false; reason: Refusal; anchor?: Element };

/**
 * One form for reading, comparing and snapshotting: zero-width spaces and BOMs dropped,
 * no-break spaces as spaces, CRLF as LF.
 */
export function normalize(text: string): string {
  return text
    .replace(/[\u200B\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n');
}

/** Whether two texts read the same, whitespace aside. */
export function sameText(a: string, b: string): boolean {
  return normalize(a).replace(/\s+/g, '') === normalize(b).replace(/\s+/g, '');
}

function isControl(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return element.nodeName === 'INPUT' || element.nodeName === 'TEXTAREA';
}

/** The outermost contenteditable host around `element` (itself when it is the host). */
export function editingHost(element: Element): HTMLElement | undefined {
  if ((element as HTMLElement).isContentEditable !== true) return undefined;
  let host = element as HTMLElement;
  for (
    let parent = host.parentElement;
    parent?.isContentEditable === true;
    parent = parent.parentElement
  ) {
    host = parent;
  }
  return host;
}

/** The box's text as the user sees it, normalized ('' while a Slate placeholder shows). */
export function readText(element: Field): string {
  if (isControl(element)) return normalize(element.value);
  if (element.querySelector('[data-slate-placeholder]')) return '';
  // biome-ignore lint/performance/useDomNodeTextContent: section 2 keeps paragraph breaks
  return normalize(element.innerText ?? element.textContent ?? '');
}

/** Whether replacing the whole host would drop links, images, mentions, quotes or tables. */
export function hasRichContent(element: Field): boolean {
  return !isControl(element) && element.querySelector(RICH) !== null;
}

/** Whether the box takes edits now: the page may lock it while a translation is out. */
export function isWritable(field: Field): boolean {
  return (
    (isControl(field) ? !field.disabled && !field.readOnly : field.isContentEditable === true) &&
    field.getAttribute('aria-disabled') !== 'true' &&
    field.getAttribute('aria-readonly') !== 'true'
  );
}

/** The rules of section 2 for one element, in order (the iframe rule is `findTarget`'s). */
export function inspect(element: Element | null): Inspection {
  if (!element) return { ok: false, reason: 'noTarget' };
  let field: Field | undefined;
  let kind: 'control' | 'rich' = 'control';
  if (element.nodeName === 'TEXTAREA') field = element as HTMLTextAreaElement;
  else if (element.nodeName === 'INPUT') {
    const type = (element as HTMLInputElement).type;
    // A password box (and the like) passes this rule so that the next one names it.
    if (TEXT_TYPES.includes(type) || SKIPPED_TYPES.includes(type)) {
      field = element as HTMLInputElement;
    }
  } else {
    field = editingHost(element);
    kind = 'rich';
  }
  if (!field || !isWritable(field)) return { ok: false, reason: 'noTarget' };
  if (
    (isControl(field) && SKIPPED_TYPES.includes(field.type)) ||
    (field.getAttribute('autocomplete') ?? '')
      .toLowerCase()
      .split(/\s+/)
      .some((token) => SKIPPED_AUTOCOMPLETE.test(token)) ||
    field.getAttribute('inputmode')?.toLowerCase() === 'numeric' ||
    element.closest(CODE_EDITORS)
  ) {
    return { ok: false, reason: 'excluded', anchor: field };
  }
  const text = readText(field);
  if (text.trim() === '') return { ok: false, reason: 'empty', anchor: field };
  if (text.length > MAX_INPUT_LENGTH) return { ok: false, reason: 'tooLong', anchor: field };
  return { ok: true, element: field, kind, text };
}

/**
 * The text box the shortcut or menu item means: the focused element (a right click focuses
 * the box it lands on). Focus in an iframe, or a menu opened in one (`frameId` not 0), is
 * refused under that iframe.
 */
export function findTarget(doc: Document, frameId?: number): Inspection {
  const active = deepActiveElement(doc);
  if ((frameId ?? 0) !== 0 || active?.nodeName === 'IFRAME' || active?.nodeName === 'FRAME') {
    const frame =
      active?.nodeName === 'IFRAME' || active?.nodeName === 'FRAME' ? active : undefined;
    return { ok: false, reason: 'frame', anchor: frame };
  }
  return inspect(active);
}
