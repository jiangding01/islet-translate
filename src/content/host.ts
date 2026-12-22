/**
 * An element of our interface with its shadow root, made where the page has no say.
 *
 * A page can define our element names first. `createElement` in its document would then run its
 * constructor, and the `ElementInternals` taken there hands it even a closed root. A document
 * without a window has no definitions; a root attached there, before the page's own upgrade of
 * the element, stays hidden from `ElementInternals`.
 */
export function createHost(
  doc: Document,
  tag: string,
  mode: ShadowRootMode = 'closed',
): { element: HTMLElement; shadow: ShadowRoot } {
  const element = doc.implementation.createHTMLDocument('').createElement(tag.toLowerCase());
  const shadow = element.attachShadow({ mode });
  // Before the caller adds styles: a constructed sheet only fits a root of its own document.
  doc.adoptNode(element);
  return { element, shadow };
}
