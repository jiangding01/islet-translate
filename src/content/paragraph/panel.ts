import type { Engine } from '@/lib/config/types';
import type { EngineOption, EngineOptions, PageState } from '@/lib/messaging/protocol';
import isleTokens from '@/styles/tokens-isle.css?inline';
import type { Unit } from '../discover';
import { ISLE_TAG, OWN_TAG, PALETTE_TAG, PICK_TAG, REDO_TAG, SELECTION_TAG } from '../dom-rules';
import { errorText } from '../error-text';
import { createHost } from '../host';
import { message, uiLocale } from '../i18n';
import { type ProbeEnv, probeTheme } from '../isle/probe';
import {
  HOST_CSS,
  HOST_STYLE,
  isCovered,
  isOnTop,
  isSeen,
  keepPresses,
  layerParent,
  raise,
} from '../layer';
import { adoptSheet } from '../palette/styles';
import type { PageRuntimeDeps } from '../runtime-contract';
import { type Box, isOutOfView, type Size } from '../selection/place';
import type { PageSession, ParagraphState, RedoResult } from '../session';
import { engineMark, SVG_NS } from '../svg-icon';
import { swallowKey } from '../swallow-key';
import { BUTTON, covers, placeButton, placePanel } from './place';
import { PARAGRAPH_CSS } from './styles';

// Translating one paragraph again (docs/plans/paragraph-retranslate.md): a button at the end of
// the translation the pointer rests on, and the engine list it opens. It only calls the session's
// public methods, and follows it through `subscribe`. Without a running session nothing is
// listened to; the host is in the page only while something shows. Moves are judged by their
// target alone: layout is read once the pointer rests, and to follow the page while showing.

export interface ParagraphPanelEnv {
  win: Window;
  raf?(callback: () => void): number;
  cancelRaf?(handle: number): void;
  /** Milliseconds; defaults to `performance.now`. */
  now?(): number;
  matchMedia?(query: string): Pick<MediaQueryList, 'matches'>;
  elementsFromPoint?(x: number, y: number): Element[];
  getComputedStyle?: ProbeEnv['getComputedStyle'];
  /** Closed in production; tests open it to look inside. */
  shadowMode?: ShadowRootMode;
  /**
   * Whether an event came from the user; page scripts can forge the rest. Defaults to
   * `event.isTrusted` (test DOMs dispatch only untrusted events).
   */
  isTrusted?(event: Event): boolean;
}

export interface ParagraphPanelOptions {
  session: PageSession;
  deps: Pick<PageRuntimeDeps, 'listEngines'>;
  env: ParagraphPanelEnv;
}

export interface ParagraphPanel {
  /** Removes everything it added; unusable afterwards. */
  dispose(): void;
}

/** The pointer rests on a translation this long… */
const REST_MS = 400;
/** …moving no more than this (summed) meanwhile. */
const STILL_PX = 6;
/** The button outlives the pointer's leaving by this much: time to reach it. */
const LEAVE_MS = 300;
/** A second press this soon, this close to the last one, is a double click's: not acted on. */
const DOUBLE_MS = 500;
const DOUBLE_PX = 6;

/** Hold a page of their own: once the pointer is in one, this page hears nothing of it. */
const FRAMES = /^(I?FRAME|OBJECT|EMBED)$/i;
const AGAIN = ['M12.9 6.4A5.2 5.2 0 1 0 13.2 8.6', 'M13.2 3.2v3.3H9.9'];
/** The page isle's host: a direct child of <html> only (a page can put an `et-isle` anywhere). */
const ISLE_HOST = `:scope > ${ISLE_TAG.toLowerCase()}`;

interface Row {
  id: Engine;
  element: HTMLButtonElement;
  again?: HTMLElement;
  busy?: HTMLElement;
}

export function createParagraphPanel({
  session,
  deps,
  env,
}: ParagraphPanelOptions): ParagraphPanel {
  const { win } = env;
  const doc = win.document;
  const raf = env.raf ?? ((callback: () => void) => win.requestAnimationFrame(callback));
  const cancelRaf = env.cancelRaf ?? ((handle: number) => win.cancelAnimationFrame(handle));
  const now = env.now ?? (() => win.performance.now());
  const trusted = env.isTrusted ?? ((event: Event) => event.isTrusted);

  let listening = false;
  /** `opening`: the button was pressed, the engine list is on its way. */
  let stage: 'off' | 'button' | 'opening' | 'panel' = 'off';
  let unit: Unit | undefined;
  /** The paragraph's `et-tr` now: another one after each translation. */
  let el: HTMLElement | undefined;
  /**
   * How far right of the translation the button was when the panel opened: the panel keeps to it.
   * Lined up with each new translation's end, its rows would slide away under the pointer.
   */
  let lead: number | undefined;
  /** Bumped whenever what shows goes: a late engine list is then for nobody. */
  let token = 0;

  let host: HTMLElement | undefined;
  let els: ReturnType<typeof build> | undefined;
  let rows: Row[] = [];
  /** The page's dialog, popover or full-screen element holding the host. */
  let container: Element | undefined;
  /** Takes a closed panel's host out at once instead of after the event that closed it. */
  let discard: (() => void) | undefined;

  /** The pointer's last position, and what it is over: a translation, our host, or neither. */
  let at: { x: number; y: number } | undefined;
  let under: Element | undefined;
  /** The translation the pointer may be coming to rest on, and how far it moved since. */
  let resting: Element | undefined;
  let travel = 0;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  /** The last mouse click acted on. */
  let clicked: { x: number; y: number; t: number } | undefined;
  /** The engine whose translation was last said to be on its way. */
  let awaited: Engine | undefined;

  // ---- DOM ---------------------------------------------------------------------

  function node<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {},
    ...children: (Node | string)[]
  ): HTMLElementTagNameMap[K] {
    const element = doc.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
    element.append(...children);
    return element;
  }

  function againIcon(size: string): SVGSVGElement {
    const root = doc.createElementNS(SVG_NS, 'svg');
    for (const [name, value] of Object.entries({
      'aria-hidden': 'true',
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    })) {
      root.setAttribute(name, value);
    }
    for (const d of AGAIN) {
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      root.append(path);
    }
    return root;
  }

  function build() {
    const title = message('paragraph.title');
    const button = node(
      'button',
      {
        type: 'button',
        class: 'ag',
        tabindex: '-1',
        'aria-label': title,
        'aria-expanded': 'false',
      },
      againIcon('14'),
    );
    const list = node('div', { class: 'op' });
    const dot = node('span', { class: 'dt', 'aria-hidden': 'true', hidden: '' });
    const text = node('span', { class: 'tx' });
    // Said only: the panel shows these two by the breathing dot and by the new translation.
    const said = node('span', { class: 'sr' });
    const foot = node('div', { class: 'lf', 'aria-live': 'polite' }, dot, text, said);
    const panel = node(
      'div',
      { class: 'pn', role: 'group', 'aria-label': title, hidden: '' },
      node('div', { class: 'lh' }, title),
      list,
      foot,
    );
    const root = node('div', { class: 'r' }, button, panel);
    // The page keeps its focus and its selection.
    for (const type of ['pointerdown', 'mousedown']) {
      root.addEventListener(type, (event) => event.preventDefault());
    }
    button.addEventListener('click', (event) => {
      if (!accepts(event)) return;
      if (stage === 'button') void open();
      else hide();
    });
    return { root, button, panel, list, foot, dot, text, said };
  }

  function rowOf(option: EngineOption): Row {
    const element = node(
      'button',
      { type: 'button', class: 'o', tabindex: '-1', 'data-id': option.id },
      engineMark(doc, option),
      node('span', { class: 'nm' }, option.name),
    );
    const row: Row = { id: option.id, element };
    element.disabled = !option.ready;
    if (option.ready) {
      row.again = node(
        'span',
        { class: 'on', hidden: '' },
        againIcon('13'),
        message('paragraph.again'),
      );
      row.busy = node('span', { class: 'ld', 'aria-hidden': 'true', hidden: '' });
      element.append(row.again, row.busy);
    } else if (option.note) element.append(node('span', { class: 'nt' }, option.note));
    element.addEventListener('click', (event) => {
      if (accepts(event)) pick(option.id);
    });
    return row;
  }

  function mount(from: Element) {
    discard?.();
    const { element, shadow } = createHost(doc, REDO_TAG, env.shadowMode);
    for (const [prop, value] of HOST_STYLE) element.style.setProperty(prop, value, 'important');
    // The page's own language must not leak in: it picks fonts and the screen reader's voice.
    element.setAttribute('lang', uiLocale());
    adoptSheet(win, shadow, `${isleTokens}\n${HOST_CSS}${PARAGRAPH_CSS}`);
    keepPresses(shadow);
    host = element;
    els = build();
    shadow.append(els.root);
    const parent = layerParent(doc, from);
    if (!raise(element, parent) || parent === doc.documentElement) return;
    container = (parent as ShadowRoot).host ?? (parent as Element);
    container.addEventListener('close', onContainerClose);
    container.addEventListener('toggle', onContainerToggle);
  }

  /** Whatever shows goes. A request on its way goes on: its translation still comes in. */
  function hide() {
    token += 1;
    stay();
    if (frame) cancelRaf(frame);
    frame = 0;
    container?.removeEventListener('close', onContainerClose);
    container?.removeEventListener('toggle', onContainerToggle);
    container = undefined;
    const element = host;
    if (element?.hasAttribute('data-open')) {
      if (els) els.root.hidden = true;
      // After this event: the isle, handling the same Escape, must still see the panel open and
      // leave its own layer alone (one Escape, one layer).
      const timer = setTimeout(() => discard?.(), 0);
      discard = () => {
        clearTimeout(timer);
        discard = undefined;
        element.remove();
      };
    } else element?.remove();
    host = undefined;
    els = undefined;
    unit = undefined;
    el = undefined;
    rows = [];
    awaited = undefined;
    lead = undefined;
    stage = 'off';
  }

  // ---- Geometry (layout reads) -----------------------------------------------------

  function readViewport(): Size {
    const root = doc.documentElement;
    const w = Math.min(root.clientWidth || win.innerWidth, win.innerWidth || root.clientWidth);
    const h = Math.min(root.clientHeight || win.innerHeight, win.innerHeight || root.clientHeight);
    return { w: Math.max(1, w), h: Math.max(1, h) };
  }

  /** The isle host's `data-et-rect="x,y,w,h"` (written at rest), when it has an area. */
  function readIsle(): Box | undefined {
    const value = doc.documentElement.querySelector(ISLE_HOST)?.getAttribute('data-et-rect');
    const [x = 0, y = 0, w = 0, h = 0] = (value ?? '').split(',').map(Number);
    if (!(w > 0 && h > 0) || !Number.isFinite(x + y)) return undefined;
    return { left: x, top: y, right: x + w, bottom: y + h };
  }

  /** The last line of the text in `tr`; the bottom right corner of its last box without one. */
  function endOf(tr: Element): Box {
    const walker = doc.createTreeWalker(tr, 4 /* NodeFilter.SHOW_TEXT */);
    const texts: Node[] = [];
    while (walker.nextNode())
      if (walker.currentNode.nodeValue?.trim()) texts.push(walker.currentNode);
    for (const text of texts.reverse()) {
      const range = doc.createRange();
      range.selectNodeContents(text);
      const last = [...range.getClientRects()].filter((rect) => rect.width > 0).at(-1);
      // None: hidden (a formula's reading for screen readers).
      if (last) return last;
    }
    const { right, bottom } = [...tr.getClientRects()].at(-1) ?? tr.getBoundingClientRect();
    return { left: right, top: bottom, right, bottom };
  }

  /** Light or dark, judged by the page under the button as the isle does. */
  function probe() {
    if (!host || !els) return;
    const { left, top } = els.button.getBoundingClientRect();
    const media = env.matchMedia ?? ((query: string) => win.matchMedia?.(query));
    let theme: 'light' | 'dark' = 'light';
    try {
      theme = probeTheme(
        {
          elementsFromPoint:
            env.elementsFromPoint ?? ((px: number, py: number) => doc.elementsFromPoint(px, py)),
          getComputedStyle:
            env.getComputedStyle ?? ((element: Element) => win.getComputedStyle(element)),
          host,
          prefersDark: () => !!media('(prefers-color-scheme: dark)')?.matches,
        },
        left + BUTTON / 2,
        top + BUTTON / 2,
        doc.documentElement,
      );
    } catch {
      // Hit testing broken by the page: light.
    }
    host.setAttribute('data-et-theme', theme);
  }

  /** Puts what shows beside the translation as it is now; gone with it once out of view. */
  function place() {
    // Taken out by the page for now: the session puts it back, or says the paragraph is gone.
    if (!els || !el?.isConnected) return;
    const viewport = readViewport();
    const box = el.getBoundingClientRect();
    if (isOutOfView(box, viewport)) {
      hide();
      return;
    }
    const isle = readIsle();
    const spot = placeButton(endOf(el), viewport, isle);
    // Under a resting pointer: its next press is for what is there, not for the button. It comes
    // once the pointer moved off.
    if (stage === 'button' && under !== host && at && covers(spot, at)) {
      hide();
      return;
    }
    move(els.button, spot);
    if (stage !== 'panel') return;
    const { panel, list } = els;
    const natural = panel.offsetHeight - list.clientHeight + list.scrollHeight;
    lead ??= spot.x - box.left;
    const from = { x: box.left + lead, y: spot.y };
    const goal = placePanel(box, from, natural, viewport, isle);
    move(panel, goal);
    panel.style.width = `${goal.w}px`;
    panel.style.maxHeight = `${goal.maxH}px`;
  }

  function move(element: HTMLElement, { x, y }: { x: number; y: number }) {
    element.style.left = `${Math.round(x)}px`;
    element.style.top = `${Math.round(y)}px`;
  }

  // ---- The button ------------------------------------------------------------------

  const cards = doc.getElementsByTagName(SELECTION_TAG.toLowerCase());
  const palettes = doc.getElementsByTagName(PALETTE_TAG.toLowerCase());
  const pickers = doc.getElementsByTagName(PICK_TAG.toLowerCase());
  /** The selection card or the palette is open; one hidden with its dialog is not. */
  const layered = () =>
    [...cards, ...palettes].some((other) => other.hasAttribute('data-open') && isSeen(other));
  /** A region is being picked: the picker's host stays in the page, but is a popover only then. */
  const picking = () =>
    [...pickers].some((picker) => {
      try {
        return picker.matches(':popover-open') && isSeen(picker);
      } catch {
        return false;
      }
    });
  /** Something else has the page. */
  const taken = () => layered() || picking() || isCovered(doc);
  const selecting = () => doc.getSelection()?.isCollapsed === false;

  function show(tr: Element) {
    if (taken() || selecting()) return;
    const found = session.paragraphAt(tr);
    const state = found && session.paragraph(found);
    if (!state) return;
    hide();
    unit = found;
    el = state.el;
    mount(state.el);
    stage = 'button';
    place();
    probe();
  }

  /** The pointer moved on, or did something else: it is not coming to rest. */
  function unrest() {
    clearTimeout(restTimer);
    resting = undefined;
  }

  function rest(tr: Element) {
    unrest();
    resting = tr;
    travel = 0;
    restTimer = setTimeout(() => {
      resting = undefined;
      show(tr);
    }, REST_MS);
  }

  /** The button stays: the pointer is (back) on its translation or on itself. */
  function stay() {
    clearTimeout(leaveTimer);
    leaveTimer = undefined;
  }

  function leave() {
    leaveTimer ??= setTimeout(() => {
      leaveTimer = undefined;
      // On a new translation of the same paragraph by now: no move says so.
      if (stage === 'button' && under !== host && under !== el) hide();
    }, LEAVE_MS);
  }

  // ---- The panel ---------------------------------------------------------------------

  async function open() {
    stage = 'opening';
    stay();
    token += 1;
    const mine = token;
    let options: EngineOptions | undefined;
    try {
      options = await deps.listEngines();
    } catch {
      // Said in the panel.
    }
    if (mine !== token || !els || !host) return;
    // Built anew on every opening. No copy: the extension was reloaded, there is nothing to say.
    const note = message(options ? 'paragraph.note' : 'isle.listFailed');
    if (!note || taken()) {
      hide();
      return;
    }
    rows = (options?.options ?? []).map(rowOf);
    if (options) els.list.replaceChildren(...rows.map((row) => row.element));
    else els.list.replaceChildren(node('div', { class: 'lh' }, note));
    els.foot.hidden = !options;
    els.panel.hidden = false;
    els.button.setAttribute('aria-expanded', 'true');
    host.setAttribute('data-open', '');
    stage = 'panel';
    sync();
  }

  /** What shows follows its paragraph; gone with it. */
  function sync() {
    if (stage === 'off' || !unit) return;
    const state = session.paragraph(unit);
    if (!state || !isSeen(host)) {
      hide();
      return;
    }
    el = state.el;
    if (stage === 'panel') render(state);
    place();
  }

  function words(last: RedoResult | undefined): string {
    if (!last) return message('paragraph.note');
    if (last.kind === 'error') return errorText(last.error);
    return message(last.kind === 'same' ? 'paragraph.same' : 'card.unchanged');
  }

  /** Attributes and words only: a row being pressed must stay the same element. */
  function render({ engine, pending, last }: ParagraphState) {
    if (!els) return;
    for (const { id, element, again, busy } of rows) {
      element.setAttribute('aria-current', String(id === engine));
      element.setAttribute('aria-busy', String(id === pending));
      again?.toggleAttribute('hidden', id !== engine || id === pending);
      busy?.toggleAttribute('hidden', id !== pending);
    }
    const { foot, dot, text, said } = els;
    dot.hidden = last?.kind !== 'error';
    foot.toggleAttribute('data-on', !!last);
    write(text, words(last));
    if (pending) write(said, message('card.translating'));
    else if (awaited) {
      write(said, !last && engine === awaited ? message('card.translated') : '');
    }
    awaited = pending;
  }

  /** Writes only what changed: a live region reads out every write. */
  function write(element: HTMLElement, value: string) {
    if (element.textContent !== value) element.textContent = value;
  }

  function pick(id: Engine) {
    const state = stage === 'panel' && unit ? session.paragraph(unit) : undefined;
    if (state && unit && state.pending !== id) session.retranslate(unit, id);
    sync();
  }

  // ---- Events ------------------------------------------------------------------------

  /** The user's own click, not a double click's second one landing on what the first opened. */
  function accepts(event: MouseEvent): boolean {
    if (!trusted(event)) return false;
    // Not a mouse's (assistive technology): it has no place to compare.
    if (event.detail === 0) return true;
    const { clientX: x, clientY: y } = event;
    const t = now();
    if (
      clicked &&
      t - clicked.t < DOUBLE_MS &&
      Math.hypot(x - clicked.x, y - clicked.y) <= DOUBLE_PX
    ) {
      return false;
    }
    clicked = { x, y, t };
    return true;
  }

  /** The translation or our host the event is in, looked up without layout. */
  function targetOf(event: Event): Element | undefined {
    for (const target of event.composedPath()) {
      if (target === host || (target as Node).nodeName === OWN_TAG) return target as Element;
    }
    return undefined;
  }

  const onPointerMove = (event: PointerEvent) => {
    if (!trusted(event) || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return;
    const from = at;
    at = { x: event.clientX, y: event.clientY };
    under = targetOf(event);
    if (stage === 'opening' || stage === 'panel') return;
    if (stage === 'button') {
      if (under && (under === host || under === el)) stay();
      else leave();
    }
    const tr = under === host || under === el ? undefined : under;
    if (!tr || event.buttons !== 0) {
      unrest();
      return;
    }
    // Chrome repeats the last move after a scroll or a layout: the page moved, not the pointer.
    const step = from ? Math.hypot(at.x - from.x, at.y - from.y) : 0;
    if (tr !== resting) {
      if (step > 0) rest(tr);
      else unrest();
      return;
    }
    travel += step;
    if (travel > STILL_PX) rest(tr);
  };

  const onPointerOut = (event: PointerEvent) => {
    const into = event.relatedTarget as Element | null;
    if (!trusted(event) || (into && !FRAMES.test(into.nodeName))) return;
    under = undefined;
    unrest();
    if (stage === 'button') leave();
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!trusted(event)) return;
    unrest();
    // In a closed shadow root: the window sees the host as the target.
    if (host && event.composedPath().includes(host)) return;
    hide();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!trusted(event)) return;
    unrest();
    if (stage === 'button') hide();
    // Held since it closed another layer: one press, one layer.
    if (stage === 'off' || event.key !== 'Escape' || event.repeat) return;
    if (isSeen(host)) {
      // Above the panel: they close first.
      if (layered()) return;
      // The page still sees the key, unless it would close what holds the panel too.
      if (stage === 'panel' && container && host && isOnTop(host)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        swallowKey(win, event.code || event.key);
      }
    }
    hide();
  };

  /** The focus went elsewhere in the page: the palette opened, a field was given it. */
  const onFocusIn = (event: Event) => {
    if (!trusted(event) || event.target === host) return;
    if (stage === 'opening' || stage === 'panel') hide();
  };

  /** Not only another window: a press into a frame shows here alone. */
  const onBlur = (event: Event) => {
    if (!trusted(event)) return;
    unrest();
    hide();
  };

  const onFullscreen = () => {
    if (isCovered(doc)) hide();
  };

  const onScroll = (event: Event) => {
    if (!trusted(event)) return;
    unrest();
    if (stage === 'button') hide();
    else follow();
  };

  /** The panel goes along with the page, once per frame. */
  function follow() {
    if (stage === 'off' || frame) return;
    frame = raf(() => {
      frame = 0;
      place();
    });
  }

  // The container's own events: a component inside may send bubbling ones of the same name.
  const onContainerClose = (event: Event) => {
    if (event.target === container) hide();
  };
  const onContainerToggle = (event: Event) => {
    if ((event as ToggleEvent).newState === 'closed') onContainerClose(event);
  };

  function listen(on: boolean) {
    if (on === listening) return;
    listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    const passive = { capture: true, passive: true };
    win[method]('pointermove', onPointerMove as EventListener, passive);
    win[method]('pointerout', onPointerOut as EventListener, passive);
    win[method]('pointerdown', onPointerDown as EventListener, passive);
    win[method]('keydown', onKeyDown as EventListener, true);
    win[method]('focusin', onFocusIn, true);
    // Not captured: an element's own blur is none of the window's.
    win[method]('blur', onBlur);
    win[method]('scroll', onScroll, passive);
    win[method]('resize', onScroll, passive);
    doc[method]('fullscreenchange', onFullscreen);
    unrest();
    // What the pointer did before is not known to be current.
    at = undefined;
    under = undefined;
  }

  function apply(state: PageState) {
    const running = state.phase !== 'idle' && !state.halted;
    listen(running);
    if (running) sync();
    else hide();
  }

  const unsubscribe = session.subscribe(apply);
  apply(session.state());

  return {
    dispose() {
      unsubscribe();
      listen(false);
      hide();
      discard?.();
    },
  };
}
