import { HOST_TAGS } from './dom-rules';
import { deepActiveElement } from './selection/watch';

// Where our floating interface goes so that it shows above the page and can be pressed
// (docs/plans/batch-d-overlays.md). A modal dialog or an element in full screen leaves all else
// inert, top layer or not: the host must be inside it. Inside, a `transform` would move and clip
// a fixed host: it is a manual popover too, in the top layer, placed by the viewport again.

/** A host goes under an element, or into its shadow root (its light children may not render). */
export type Layer = Element | ShadowRoot;

/**
 * The hosts' inline styles, all `!important`. `all` drops what the browser gives a popover (a
 * border, padding, a size of its own) and what the page's rules say of popovers and of every
 * element; it leaves the text direction alone.
 */
export const HOST_STYLE: readonly [string, string][] = [
  ['all', 'initial'],
  ['direction', 'ltr'],
  ['unicode-bidi', 'normal'],
  ['display', 'block'],
  ['position', 'fixed'],
  ['inset', '0'],
  ['margin', '0'],
  ['pointer-events', 'none'],
  ['z-index', '2147483647'],
  ['contain', 'layout paint style'],
];

/** For the hosts' shadow sheets: a page's rule for every `::backdrop` would dim it whole. */
export const HOST_CSS = ':host::backdrop{display:none!important}';

/** Render no children of ours: with one of these in full screen we cannot be seen. */
const CHILDLESS = /^(I?FRAME|VIDEO|IMG|CANVAS|OBJECT|EMBED)$/;

/** Still in the page and rendered (a closed dialog hides what it holds). */
export const isSeen = (element: Element | undefined): boolean =>
  !!element?.isConnected && element.checkVisibility?.() !== false;

/** An element in full screen, not the whole page (which contains our hosts as usual). */
export function isCovered(doc: Document): boolean {
  const root = doc.documentElement;
  return (doc.fullscreenElement ?? root) !== root;
}

/** The focus went into a frame: the page around it hears only its window's `blur`. */
export const isInFrame = (doc: Document): boolean =>
  /^I?FRAME$/.test(deepActiveElement(doc)?.nodeName ?? '');

function is(element: Element, selector: string): boolean {
  try {
    // On the prototype: a form field named "matches" would shadow the form's own method.
    return Element.prototype.matches.call(element, selector);
  } catch {
    // The browser does not know the selector.
    return false;
  }
}

const isModal = (element: Element) =>
  element.nodeName === 'DIALOG' && is(element, ':modal') && isSeen(element);

/** One step out, as rendered: through slots and out of shadow roots. */
const outer = (node: Node): Node | null | undefined =>
  (node as Element).assignedSlot ?? node.parentNode ?? (node as ShadowRoot).host;

/**
 * The nearest element around `from`, as rendered (slots and shadow roots included), that keeps
 * what is outside it from being pressed; with `popovers`, also a popover (a press outside
 * closes it). Our own hosts are popovers too: passed over.
 */
function holder(from: Node | null | undefined, popovers = false): Element | undefined {
  let node: Node | null | undefined = from;
  while (node && node !== node.ownerDocument?.documentElement) {
    if (node.nodeType === 1) {
      const element = node as Element;
      const own = HOST_TAGS.includes(element.nodeName) || element.hasAttribute('data-et');
      if (
        !own &&
        (isModal(element) ||
          is(element, ':fullscreen') ||
          (popovers && is(element, ':popover-open') && isSeen(element)))
      ) {
        return element;
      }
    }
    node = outer(node);
  }
  return undefined;
}

/** What shows in the middle of the viewport: a modal dialog, or its backdrop, is on top there. */
function middle(doc: Document): Element | null {
  const win = doc.defaultView;
  if (!win) return null;
  const x = win.innerWidth / 2;
  const y = win.innerHeight / 2;
  try {
    let hit = doc.elementFromPoint(x, y);
    for (;;) {
      const inner = hit?.shadowRoot?.elementFromPoint(x, y);
      // A root hit nowhere inside answers with its own host.
      if (!inner || inner === hit) return hit;
      hit = inner;
    }
  } catch {
    return null;
  }
}

/**
 * Where a host must go to be seen and pressed: the modal dialog, full-screen element or popover
 * around `from` (the selection, the text box), else the modal dialog or full-screen element
 * holding the focus or showing on top; <html> when the page has none.
 */
export function layerParent(doc: Document, from?: Node | null): Layer {
  const found =
    holder(from, true) ??
    holder(deepActiveElement(doc)) ??
    holder(middle(doc)) ??
    [...doc.querySelectorAll('dialog')].reverse().find(isModal);
  if (!found || CHILDLESS.test(found.nodeName)) return doc.documentElement;
  return found.shadowRoot ?? found;
}

function put(host: HTMLElement, parent: Layer) {
  if (host.parentNode !== parent) parent.append(host);
  host.setAttribute('popover', 'manual');
  try {
    // Shown again: above whatever the page opened since. Focus and scrolling are kept.
    host.hidePopover();
    host.showPopover();
  } catch {
    // No popovers here: the z-index has to do.
  }
}

/**
 * Puts the host on top, inside `parent`. False when it cannot be seen there: it is then left
 * under <html>, where it shows unless something covers the page.
 */
export function raise(host: HTMLElement, parent: Layer): boolean {
  put(host, parent);
  if (isSeen(host)) return true;
  const root = host.ownerDocument.documentElement;
  if (parent !== root) put(host, root);
  return false;
}

/** Out of the top layer while it shows nothing: a page asking for open popovers finds none. */
export function lower(host: HTMLElement | undefined): void {
  try {
    host?.hidePopover();
  } catch {
    // No popovers here.
  }
}

/** Whether nothing modal opened over the host since: it is in what is on top, or around that. */
export function isOnTop(host: HTMLElement): boolean {
  const top = layerParent(host.ownerDocument);
  let node: Node | null | undefined = host;
  while (node && node !== top) node = outer(node);
  return !!node;
}

const PRESSES = [
  'pointerdown',
  'mousedown',
  'touchstart',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'wheel',
];

/**
 * Presses on our interface stop at its shadow root: a page closing its menu on a press outside
 * it, or zooming on the wheel, sees none (one listening in the capture phase still does). Not
 * the releases: a drag of the page's own may end over us. Nor the moves: the isle needs them.
 */
export function keepPresses(shadow: ShadowRoot): void {
  const stop = (event: Event) => event.stopPropagation();
  for (const type of PRESSES) shadow.addEventListener(type, stop, { passive: true });
}

/** Keys, text input, the clipboard and input methods. */
const TYPING = [
  'keydown',
  'keypress',
  'keyup',
  'beforeinput',
  'input',
  'paste',
  'copy',
  'cut',
  'compositionstart',
  'compositionupdate',
  'compositionend',
];

/**
 * What is typed into our text fields stops at the shadow root too: the page's shortcuts see none
 * of it (one listening in the capture phase still learns that a key was pressed).
 */
export function keepTyping(shadow: ShadowRoot): void {
  for (const type of TYPING) shadow.addEventListener(type, (event) => event.stopPropagation());
}
