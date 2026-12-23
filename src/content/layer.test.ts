// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PALETTE_TAG } from './dom-rules';
import { createHost } from './host';
import { isCovered, isInFrame, isOnTop, isSeen, keepPresses, layerParent, raise } from './layer';
import { fakeState } from './test-utils';

const root = document.documentElement;
const undo: (() => void)[] = [];

/** `element` is in `state`, as showModal(), showPopover() or requestFullscreen() leave it. */
function put<T extends Element>(element: T, state: string): T {
  undo.push(fakeState(element, state));
  return element;
}

const add = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: Node = document.body) => {
  const element = document.createElement(tag);
  parent.appendChild(element);
  return element;
};

/** What `elementFromPoint` answers in the page. */
function middleIs(element: Element | null) {
  (document as { elementFromPoint: unknown }).elementFromPoint = () => element;
}

const hide = (element: Element) => {
  (element as { checkVisibility: unknown }).checkVisibility = () => false;
};

afterEach(() => {
  for (const back of undo.splice(0).reverse()) back();
  vi.restoreAllMocks();
  delete (document as Partial<Document>).elementFromPoint;
  document.body.replaceChildren();
  for (const element of [...root.children]) {
    if (element !== document.head && element !== document.body) element.remove();
  }
});

describe('layerParent', () => {
  it('is <html> on a plain page, and for a dialog that is not modal', () => {
    const text = add('p', add('dialog'));
    expect(layerParent(document)).toBe(root);
    expect(layerParent(document, text)).toBe(root);
  });

  it('is the nearest container around the selection: a dialog, a popover, full screen', () => {
    const outer = put(add('div'), ':fullscreen');
    const dialog = put(add('dialog', outer), ':modal');
    const popover = put(add('div', dialog), ':popover-open');
    expect(layerParent(document, add('p', popover).appendChild(new Text('a')))).toBe(popover);
    expect(layerParent(document, add('p', dialog))).toBe(dialog);
    expect(layerParent(document, add('p', outer))).toBe(outer);
  });

  it('without a selection: the dialog with the focus, whatever the order in the document', () => {
    const top = put(add('dialog'), ':modal');
    const below = put(add('dialog'), ':modal');
    expect(layerParent(document)).toBe(below);
    add('input', top).focus();
    expect(layerParent(document)).toBe(top);
  });

  it('without focus either: the dialog showing in the middle', () => {
    const top = put(add('dialog'), ':modal');
    put(add('dialog'), ':modal');
    middleIs(add('p', top));
    expect(layerParent(document)).toBe(top);
  });

  it('takes a popover only from the selection: it leaves the rest of the page usable', () => {
    const popover = put(add('div'), ':popover-open');
    add('input', popover).focus();
    middleIs(popover);
    expect(layerParent(document)).toBe(root);
  });

  it('looks out of shadow roots, and through the slot the text shows in', () => {
    const widget = add('div');
    const shadow = widget.attachShadow({ mode: 'open' });
    const dialog = put(shadow.appendChild(document.createElement('dialog')), ':modal');
    const slot = dialog.appendChild(document.createElement('slot'));
    expect(layerParent(document, dialog.appendChild(new Text('a')))).toBe(dialog);
    const slotted = add('p', widget);
    Object.defineProperty(slotted, 'assignedSlot', { value: slot, configurable: true });
    expect(layerParent(document, slotted)).toBe(dialog);
  });

  it('passes over a dialog hidden while still modal', () => {
    const dialog = put(add('dialog'), ':modal');
    const text = add('p', dialog);
    hide(dialog);
    expect(layerParent(document, text)).toBe(root);
  });

  it('the whole page in full screen does not end the search', () => {
    put(root, ':fullscreen');
    const dialog = put(add('dialog'), ':modal');
    middleIs(dialog);
    expect(layerParent(document, add('p'))).toBe(dialog);
  });

  it('is <html> for a frame or a video in full screen, the shadow root for a component', () => {
    const frame = put(add('iframe'), ':fullscreen');
    middleIs(frame);
    expect(layerParent(document)).toBe(root);
    const player = put(add('div'), ':fullscreen');
    const shadow = player.attachShadow({ mode: 'open' });
    expect(layerParent(document, add('p', player))).toBe(shadow);
  });

  it('passes over our own hosts, popovers themselves', () => {
    const { element } = createHost(document, PALETTE_TAG, 'open');
    const dialog = put(add('dialog'), ':modal');
    dialog.append(put(element, ':popover-open'));
    expect(layerParent(document, element)).toBe(dialog);
    const bubble = put(add('div'), ':popover-open');
    bubble.setAttribute('data-et', '');
    expect(layerParent(document, bubble)).toBe(dialog);
  });

  it('is not misled by a form field named after a method', () => {
    const form = add('form', put(add('dialog'), ':modal'));
    Object.defineProperty(form, 'matches', { value: add('input', form) });
    expect(layerParent(document, add('p', form))).toBe(form.parentElement);
  });
});

describe('raise', () => {
  const host = () => createHost(document, PALETTE_TAG, 'open').element;

  it('moves the host only when needed, and shows it again each time', () => {
    const element = host();
    const calls: string[] = [];
    element.hidePopover = () => calls.push('hide');
    element.showPopover = () => calls.push('show');
    const append = vi.spyOn(root, 'append');
    expect(raise(element, root)).toBe(true);
    expect(raise(element, root)).toBe(true);
    expect(append).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['hide', 'show', 'hide', 'show']);
    expect(element.getAttribute('popover')).toBe('manual');
  });

  it('goes back under <html> and says so when it cannot be seen inside', () => {
    const element = host();
    const parent = add('div');
    (element as { checkVisibility: unknown }).checkVisibility = () => element.parentNode !== parent;
    expect(raise(element, parent)).toBe(false);
    expect(element.parentNode).toBe(root);
  });

  it('still mounts where popovers are missing or refused', () => {
    const element = host();
    element.showPopover = () => {
      throw new Error('refused');
    };
    expect(raise(element, root)).toBe(true);
    expect(element.parentNode).toBe(root);
  });
});

describe('isOnTop', () => {
  it('until another dialog opens over the one the host is in', () => {
    const { element } = createHost(document, PALETTE_TAG, 'open');
    const popover = put(add('div', put(add('dialog'), ':modal')), ':popover-open');
    popover.append(element);
    expect(isOnTop(element)).toBe(true);
    add('input', put(add('dialog'), ':modal')).focus();
    expect(isOnTop(element)).toBe(false);
  });

  it('in a popover shown through the slot of a component’s dialog', () => {
    const widget = add('div');
    const dialog = put(document.createElement('dialog'), ':modal');
    widget.attachShadow({ mode: 'open' }).append(dialog);
    const slot = dialog.appendChild(document.createElement('slot'));
    const popover = put(add('div', widget), ':popover-open');
    Object.defineProperty(popover, 'assignedSlot', { value: slot, configurable: true });
    const { element } = createHost(document, PALETTE_TAG, 'open');
    popover.append(element);
    middleIs(popover);
    expect(isOnTop(element)).toBe(true);
  });
});

it('isSeen: in the page and rendered', () => {
  const element = add('div');
  expect(isSeen(element)).toBe(true);
  hide(element);
  expect(isSeen(element)).toBe(false);
  expect(isSeen(document.createElement('div'))).toBe(false);
  expect(isSeen(undefined)).toBe(false);
});

it('isInFrame: only while a frame holds the focus', () => {
  expect(isInFrame(document)).toBe(false);
  vi.spyOn(document, 'activeElement', 'get').mockReturnValue(add('iframe'));
  expect(isInFrame(document)).toBe(true);
});

it('isCovered: by an element in full screen, not by the whole page', () => {
  expect(isCovered(document)).toBe(false);
  const full = (value: Element | null) =>
    Object.defineProperty(document, 'fullscreenElement', { value, configurable: true });
  full(root);
  expect(isCovered(document)).toBe(false);
  full(add('div'));
  expect(isCovered(document)).toBe(true);
  full(null);
});

it('keepPresses: presses stop at the shadow root, releases and moves go on', () => {
  const { element, shadow } = createHost(document, PALETTE_TAG, 'open');
  root.append(element);
  const button = shadow.appendChild(document.createElement('button'));
  keepPresses(shadow);
  const seen: string[] = [];
  const types = ['pointerdown', 'click', 'wheel', 'contextmenu', 'pointerup', 'mouseup'];
  types.push('touchend', 'pointermove', 'pointerout');
  const note = (event: Event) => seen.push(event.type);
  for (const type of types) document.addEventListener(type, note);
  for (const type of types) {
    button.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }
  for (const type of types) document.removeEventListener(type, note);
  expect(seen).toEqual(['pointerup', 'mouseup', 'touchend', 'pointermove', 'pointerout']);
});
