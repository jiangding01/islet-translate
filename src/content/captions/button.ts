import { message, type NoArgKey } from '../i18n';

// Our buttons in the player's controls, next to CC: the switch of the bilingual captions
// (docs/plans/m5-youtube-captions.md, section 8) and the transcript's (docs/plans/
// subtitle-article.md). They sit in the page itself, not in a shadow root: YouTube's own class
// gives them the size and spacing of their neighbours, and there is nothing private in them.

const SVG = 'http://www.w3.org/2000/svg';

type Attributes = Record<string, string>;
/** The bar for the translation: amber when on (`--et-color-accent`), an empty outline when off. */
const BAR: Record<'on' | 'off', Attributes> = {
  on: { x: '4', y: '12.2', width: '10', height: '5', rx: '2.5', fill: '#f8b23d', stroke: 'none' },
  off: { x: '4.8', y: '13', width: '8.4', height: '3.6', rx: '1.8', fill: 'none', stroke: '#fff' },
};
const line = (x: string, y: string, width: string, height: string): Attributes => ({
  x,
  y,
  width,
  height,
  rx: '1',
  fill: '#fff',
});

interface Look {
  /** The value of `data-et`. */
  name: string;
  /** What a click does, as the label. */
  labels: Record<'on' | 'off', NoArgKey>;
  rects(on: boolean): Attributes[];
}

const CAPTIONS: Look = {
  name: 'captions-button',
  labels: { on: 'captions.turnOff', off: 'captions.turnOn' },
  rects: (on): Attributes[] => [
    { x: '4', y: '6.4', width: '16', height: '3', rx: '1.5', fill: '#fff' },
    { 'stroke-width': '1.6', ...BAR[on ? 'on' : 'off'] },
  ],
};
const LIST: Look = {
  name: 'captions-list-button',
  labels: { on: 'captions.closeList', off: 'captions.openList' },
  rects: () =>
    ['6', '11', '16'].flatMap((y, i) => [
      line('4', y, '2', '2'),
      line('8.5', y, i === 2 ? '7.5' : '11.5', '2'),
    ]),
};

export interface PlayerButton {
  /** Puts the button before `anchor`, in the row of the player's CC button. */
  show(anchor: Element, on: boolean): void;
  hide(): void;
  /** While it is in the page. */
  element(): HTMLElement | undefined;
}

type OnClick = (event: MouseEvent) => void;

function createPlayerButton(doc: Document, look: Look, onClick: OnClick): PlayerButton {
  let made: ReturnType<typeof make> | undefined;
  let shownOn: boolean | undefined;

  function make() {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'ytp-button';
    button.setAttribute('data-et', look.name);
    button.setAttribute('translate', 'no');
    button.addEventListener('click', onClick);
    const icon = doc.createElementNS(SVG, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.style.cssText = 'display:block;width:24px;height:24px;margin:auto;pointer-events:none';
    button.append(icon);
    return { button, icon };
  }

  function draw(icon: Element, on: boolean) {
    icon.replaceChildren(
      ...look.rects(on).map((attributes) => {
        const rect = doc.createElementNS(SVG, 'rect');
        for (const [name, value] of Object.entries(attributes)) rect.setAttribute(name, value);
        return rect;
      }),
    );
  }

  return {
    show(anchor, on) {
      made ??= make();
      const { button, icon } = made;
      if (shownOn !== on) {
        shownOn = on;
        draw(icon, on);
        const label = message(look.labels[on ? 'on' : 'off']);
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
    element: () => (made?.button.isConnected ? made.button : undefined),
  };
}

/** The switch of the bilingual captions. */
export const createCaptionsButton = (doc: Document, onClick: OnClick) =>
  createPlayerButton(doc, CAPTIONS, onClick);

/** Opens and closes the transcript. */
export const createListButton = (doc: Document, onClick: OnClick) =>
  createPlayerButton(doc, LIST, onClick);
