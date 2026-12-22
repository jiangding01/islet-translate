import { message } from '../i18n';

// The switch in the player's controls, next to CC (docs/plans/m5-youtube-captions.md, section 8).
// It sits in the page itself, not in a shadow root: YouTube's own class gives it the size and
// spacing of its neighbours, and there is nothing private in it.

const SVG = 'http://www.w3.org/2000/svg';

type Attributes = Record<string, string>;
/** The bar for the translation: amber when on (`--et-color-accent`), an empty outline when off. */
const BAR: Record<'on' | 'off', Attributes> = {
  on: { x: '4', y: '12.2', width: '10', height: '5', rx: '2.5', fill: '#f8b23d', stroke: 'none' },
  off: { x: '4.8', y: '13', width: '8.4', height: '3.6', rx: '1.8', fill: 'none', stroke: '#fff' },
};

export interface CaptionsButton {
  /** Puts the button before `anchor`, the player's CC button. */
  show(anchor: Element, on: boolean): void;
  hide(): void;
}

export function createCaptionsButton(
  doc: Document,
  onClick: (event: MouseEvent) => void,
): CaptionsButton {
  let made: ReturnType<typeof make> | undefined;
  let shownOn: boolean | undefined;

  const set = (element: Element, attributes: Attributes) => {
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  };

  function make() {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'ytp-button';
    button.setAttribute('data-et', 'captions-button');
    button.setAttribute('translate', 'no');
    button.addEventListener('click', onClick);
    const icon = doc.createElementNS(SVG, 'svg');
    set(icon, { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    icon.style.cssText = 'display:block;width:24px;height:24px;margin:auto;pointer-events:none';
    const line = { x: '4', y: '6.4', width: '16', height: '3', rx: '1.5', fill: '#fff' };
    const bar = set(doc.createElementNS(SVG, 'rect'), { 'stroke-width': '1.6' });
    icon.append(set(doc.createElementNS(SVG, 'rect'), line), bar);
    button.append(icon);
    return { button, bar };
  }

  return {
    show(anchor, on) {
      made ??= make();
      const { button, bar } = made;
      if (shownOn !== on) {
        shownOn = on;
        set(bar, BAR[on ? 'on' : 'off']);
        const label = message(on ? 'captions.turnOff' : 'captions.turnOn');
        button.title = label;
        button.setAttribute('aria-label', label);
      }
      // Same row, not same place: another extension may put its button there too, and the two
      // would push each other aside for ever.
      if (button.parentNode !== anchor.parentNode) anchor.before(button);
    },
    hide() {
      made?.button.remove();
    },
  };
}
