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

/**
 * happy-dom has no layout: answers from inline styles alone. `data-box="left,top,width,height"`
 * is an element's rect (otherwise 100 by 20 at the corner), `data-text-width` how wide its text
 * is, `data-moving` (or `data-moved`, once over: with both) the property an
 * animation of it changes. Until the returned function is called.
 */
export function fakeLayout(): () => void {
  // The most derived one: happy-dom defines some of these on both.
  const proto = HTMLElement.prototype;
  const box = (el: Element) =>
    (el.getAttribute('data-box') ?? '0,0,100,20').split(',').map(Number) as [
      number,
      number,
      number,
      number,
    ];
  const define = (name: string, descriptor: PropertyDescriptor) => {
    const before = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { configurable: true, ...descriptor });
    return () => {
      if (before) Object.defineProperty(proto, name, before);
      else Reflect.deleteProperty(proto, name);
    };
  };
  const undo = [
    define('getBoundingClientRect', {
      value(this: Element) {
        const [left, top, width, height] = box(this);
        return { left, top, width, height, right: left + width, bottom: top + height };
      },
    }),
    define('clientWidth', {
      get(this: Element) {
        return box(this)[2];
      },
    }),
    define('scrollWidth', {
      get(this: Element) {
        return Number(this.getAttribute('data-text-width') ?? box(this)[2]);
      },
    }),
    define('clientHeight', {
      get(this: Element) {
        return box(this)[3];
      },
    }),
    define('computedStyleMap', {
      value(this: HTMLElement) {
        return {
          get: (name: string) => {
            const value = this.style.getPropertyValue(name);
            const [, number, unit] = /^([\d.]+)(px|%)$/.exec(value) ?? [];
            return unit
              ? { value: Number(number), unit: unit === '%' ? 'percent' : unit }
              : { value: value || 'auto' };
          },
        };
      },
    }),
    define('getAnimations', {
      value(this: Element) {
        const property = this.getAttribute('data-moving');
        if (!property) return [];
        const playState = this.hasAttribute('data-moved') ? 'finished' : 'running';
        return [
          { playState, effect: { getKeyframes: () => [{ [property]: '0' }, { [property]: '1' }] } },
        ];
      },
    }),
  ];
  const real = window.getComputedStyle;
  window.getComputedStyle = ((el: HTMLElement, pseudo?: string) => {
    if (pseudo) return real.call(window, el, pseudo);
    const own = el.style;
    const defaults: Record<string, string> = {
      fontSize: '16px',
      display: /^(A|SPAN|B|TIME)$/.test(el.tagName) ? 'inline' : 'block',
      position: 'static',
      overflowY: 'visible',
      whiteSpace: 'normal',
      textOverflow: 'clip',
      flexDirection: 'row',
      gridTemplateColumns: 'none',
      backgroundColor: 'transparent',
    };
    return new Proxy(own, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (typeof value === 'function') return value.bind(target);
        return value || defaults[String(name)] || value;
      },
    });
  }) as typeof window.getComputedStyle;
  return () => {
    window.getComputedStyle = real;
    for (const restore of undo) restore();
  };
}
