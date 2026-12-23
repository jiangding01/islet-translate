const MATHML = 'http://www.w3.org/1998/Math/MathML';

/**
 * happy-dom parses `<math>` as HTML, so its tag names are upper case and hide the bug a browser
 * shows (lower case, as for every element outside HTML): rebuilds it in the MathML namespace.
 */
export function asMathML<T extends ParentNode>(root: T): T {
  const rebuild = (from: Element): Element => {
    const to = document.createElementNS(MATHML, from.localName);
    for (const { name, value } of [...from.attributes]) to.setAttribute(name, value);
    for (const child of [...from.childNodes]) {
      to.append(child.nodeType === 1 ? rebuild(child as Element) : child);
    }
    return to;
  };
  for (const math of root.querySelectorAll('math')) math.replaceWith(rebuild(math));
  return root;
}

const TEX =
  '<semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">\\pi x</annotation></semantics>';

/** What the common renderers put in the page for one inline formula, cut down to its structure. */
export const FORMULAS: Record<string, string> = {
  MathML: `<math>${TEX}</math>`,
  KaTeX: `<span class="katex"><span class="katex-mathml"><math>${TEX}</math></span><span class="katex-html" aria-hidden="true"><span class="base">πx</span></span></span>`,
  'MathJax 3': '<mjx-container><mjx-math>πx</mjx-math></mjx-container>',
  'MathJax 2 HTML-CSS': `<span class="MathJax"><nobr aria-hidden="true">πx</nobr><span class="MJX_Assistive_MathML"><math>${TEX}</math></span></span>`,
  'MathJax 2 CHTML': `<span class="MathJax_CHTML"><span aria-hidden="true">πx</span><span class="MJX_Assistive_MathML"><math>${TEX}</math></span></span>`,
  'MathJax 2 SVG': `<span class="MathJax_SVG"><svg aria-hidden="true"></svg><span class="MJX_Assistive_MathML"><math>${TEX}</math></span></span>`,
  Wikipedia: `<span class="mwe-math-element"><span style="display:none"><math>${TEX}</math></span><img alt="{\\displaystyle x}"></span>`,
};

/**
 * happy-dom has no top layer: from here on `element` matches `selector` (":modal",
 * ":popover-open", ":fullscreen"), until the returned function is called.
 */
export function fakeState(element: Element, selector: string): () => void {
  const proto = Element.prototype;
  const { matches } = proto;
  // A modal dialog is an open one: a closed one is not rendered.
  if (selector === ':modal') element.setAttribute('open', '');
  proto.matches = function (this: Element, asked: string) {
    return (this === element && asked === selector) || matches.call(this, asked);
  } as typeof matches;
  return () => {
    proto.matches = matches;
  };
}
