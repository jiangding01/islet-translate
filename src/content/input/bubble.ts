import isleTokens from '@/styles/tokens-isle.css?inline';
import { uiLocale } from '../i18n';
import { type ProbeEnv, probeTheme } from '../isle/probe';
import { SVG_NS } from '../svg-icon';
import { BUBBLE_CSS } from './styles';

// The text box bubble (docs/plans/m4e1-input-translate.md, "设计"): one capsule under the
// box, left-aligned 6px below it (above when there is no room), kept inside the viewport.
// Icon, one line, at most one text button. The host is a `data-et` element (plugin UI in
// docs/dom-contract.md, skipped by the page scanner), closed shadow root, mounted on first
// use and kept, so its `role="status"` node is always the same one. Presses inside never
// take the focus or the selection from the text box.

/** The status icons of the artboard, 14px stroked paths. */
const RING = 'M1.5 7a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0';
const ICONS = {
  spin: ['a', 'M1.8 7a5.2 5.2 0 1 0 10.4 0a5.2 5.2 0 1 0-10.4 0', 'M7 1.8a5.2 5.2 0 0 1 5.2 5.2'],
  ok: ['a', 'M3 7.3l2.6 2.6L11 4.5'],
  /** The check, dimmed: nothing to change (PolishE2 artboard). */
  fine: ['d', 'M3 7.3l2.6 2.6L11 4.5'],
  info: ['d', RING, 'M7 6.3v3.6', 'M7 4.2v.1'],
  fail: ['w', RING, 'M7 4.2v3.4', 'M7 9.8v.1'],
  partial: ['w', 'M7 1.8l5.6 9.7H1.4z', 'M7 5.6v2.6', 'M7 10v.1'],
  blocked: ['a', 'M9.4 2.6l2 2L5.2 10.8H3.2v-2z', 'M2 2l10 10'],
  off: ['d', RING, 'M3.1 10.9l7.8-7.8'],
} as const;

export type BubbleIcon = keyof typeof ICONS;

export interface BubbleView {
  icon: BubbleIcon;
  text: string;
  /** The second, dimmer phrase ("⌘Z also undoes"). */
  hint?: string;
  button?: { label: string; disabled?: boolean; run(event: Event): void };
}

export interface BubbleEnv {
  win: Window;
  /** Closed in production; tests open it to look inside. */
  shadowMode?: ShadowRootMode;
  raf?(callback: () => void): number;
  getComputedStyle?: ProbeEnv['getComputedStyle'];
  elementsFromPoint?(x: number, y: number): Element[];
}

export interface Bubble {
  /** Shows `view` under `anchor` (the top of the viewport without one); replaces what showed. */
  show(view: BubbleView, anchor?: Element): void;
  /** The button's label (and the announcement) only, e.g. "Copied". */
  relabel(label: string): void;
  hide(): void;
  shown(): boolean;
  /** Whether `node` is the bubble's host (focus inside the closed root lands on the host). */
  isHost(node: unknown): boolean;
  /** Copies through a textarea in the shadow root (the clipboard API was refused). */
  copyFallback(text: string): boolean;
  /** `inside`: the pointer entered (true) or left (false) the capsule. */
  onHover(callback: (inside: boolean) => void): void;
  /** The anchor left the document while the bubble showed. */
  onGone(callback: () => void): void;
  dispose(): void;
}

const HOST_STYLE: [string, string][] = [
  // A page's rules for `div` match this host, which covers the viewport. `all` leaves the text
  // direction alone.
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
const GAP = 6;
const HEIGHT = 32;
const EDGE = 8;
/** Without an anchor: centred this far below the top of the viewport. */
const TOP = 16;

export function createBubble(env: BubbleEnv): Bubble {
  const { win } = env;
  const doc = win.document;
  const raf = env.raf ?? ((callback: () => void) => win.requestAnimationFrame(callback));
  let host: HTMLElement | undefined;
  let els:
    | {
        root: HTMLElement;
        capsule: HTMLElement;
        icon: SVGSVGElement;
        text: HTMLElement;
        hint: HTMLElement;
        button: HTMLButtonElement;
        label: HTMLElement;
        live: HTMLElement;
      }
    | undefined;
  let anchor: Element | undefined;
  let visible = false;
  let frame = 0;
  let action: ((event: Event) => void) | undefined;
  let hover: (inside: boolean) => void = () => {};
  let gone: () => void = () => {};

  function node<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {},
    ...children: Node[]
  ): HTMLElementTagNameMap[K] {
    const element = doc.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
    element.append(...children);
    return element;
  }

  /** Presses keep the focus and the editor's selection in the text box; clicks still fire. */
  const keep = (event: Event) => event.preventDefault();

  function mount() {
    if (host && els) return els;
    const element = doc.createElement('div');
    element.setAttribute('data-et', '');
    for (const [prop, value] of HOST_STYLE) element.style.setProperty(prop, value, 'important');
    element.setAttribute('data-et-theme', 'light');
    // The page's own language must not leak in: it picks fonts and the screen reader's voice.
    element.setAttribute('lang', uiLocale());
    const shadow = element.attachShadow({ mode: env.shadowMode ?? 'closed' });
    const css = `${isleTokens}\n${BUBBLE_CSS}`;
    const Sheet = (win as Window & { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
    let adopted = false;
    try {
      if (Sheet && 'adoptedStyleSheets' in shadow) {
        const sheet = new Sheet();
        sheet.replaceSync(css);
        shadow.adoptedStyleSheets = [sheet];
        adopted = true;
      }
    } catch {
      // Fall through to a <style> element.
    }
    if (!adopted) {
      const style = node('style');
      style.textContent = css;
      shadow.append(style);
    }
    const icon = doc.createElementNS(SVG_NS, 'svg');
    icon.setAttribute('class', 'i');
    icon.setAttribute('viewBox', '0 0 14 14');
    icon.setAttribute('aria-hidden', 'true');
    // The words are announced by `live`; the visible ones are not read twice.
    const text = node('span', { class: 't', 'aria-hidden': 'true' });
    const hint = node('span', { class: 'h', 'aria-hidden': 'true' });
    const label = node('span');
    const button = node('button', { class: 'k', type: 'button' }, label);
    const capsule = node('div', { class: 'b', hidden: '' }, icon, text, hint, button);
    const live = node('span', { class: 'sr', role: 'status', 'aria-live': 'polite' });
    const root = node('div', { class: 'r' }, capsule, live);
    shadow.append(root);
    for (const type of ['pointerdown', 'mousedown']) shadow.addEventListener(type, keep);
    button.addEventListener('click', (event) => {
      if (button.getAttribute('aria-disabled') !== 'true') action?.(event);
    });
    capsule.addEventListener('pointerenter', () => hover(true));
    capsule.addEventListener('pointerleave', () => hover(false));
    host = element;
    els = { root, capsule, icon, text, hint, button, label, live };
    return els;
  }

  /** The open modal dialog holding `target`: outside it everything is inert. */
  function dialogOf(target: Element | undefined): Element | undefined {
    try {
      const dialog = target?.closest('dialog');
      return dialog?.matches(':modal') ? dialog : undefined;
    } catch {
      return undefined;
    }
  }

  function setIcon(svg: SVGSVGElement, name: BubbleIcon) {
    const [color, ...paths] = ICONS[name];
    svg.setAttribute('data-c', color);
    svg.toggleAttribute('data-spin', name === 'spin');
    svg.replaceChildren(
      ...paths.map((d, index) => {
        const path = doc.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        // The spinner's faint ring.
        if (name === 'spin' && index === 0) path.setAttribute('class', 'o');
        path.setAttribute(
          'stroke-width',
          name === 'ok' || name === 'fine' ? '1.7' : color === 'd' ? '1.5' : '1.6',
        );
        return path;
      }),
    );
  }

  function viewport() {
    const root = doc.documentElement;
    return {
      w: Math.min(root.clientWidth || win.innerWidth, win.innerWidth || root.clientWidth),
      h: Math.min(root.clientHeight || win.innerHeight, win.innerHeight || root.clientHeight),
    };
  }

  /** Places the capsule (layout reads happen here only) and judges the page under it. */
  function place() {
    frame = 0;
    if (!els || !host || !visible) return;
    if (anchor && !anchor.isConnected) {
      gone();
      return;
    }
    const { w, h } = viewport();
    const width = els.capsule.getBoundingClientRect().width;
    let left = (w - width) / 2;
    let top = TOP;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      left = rect.left;
      top = rect.bottom + GAP;
      if (top + HEIGHT > h - EDGE && rect.top - GAP - HEIGHT >= EDGE) top = rect.top - GAP - HEIGHT;
    }
    left = Math.max(EDGE, Math.min(left, w - width - EDGE));
    top = Math.max(EDGE, Math.min(top, h - HEIGHT - EDGE));
    els.capsule.style.transform = `translate(${Math.round(left)}px,${Math.round(top)}px)`;
    const probe: ProbeEnv = {
      elementsFromPoint:
        env.elementsFromPoint ?? ((x: number, y: number) => doc.elementsFromPoint(x, y)),
      getComputedStyle:
        env.getComputedStyle ?? ((element: Element) => win.getComputedStyle(element)),
      host,
      prefersDark: () => !!win.matchMedia?.('(prefers-color-scheme: dark)').matches,
    };
    let theme: 'light' | 'dark' = 'light';
    try {
      theme = probeTheme(probe, left + width / 2, top + HEIGHT / 2, doc.documentElement);
    } catch {
      // Hit testing broken by the page: light.
    }
    host.setAttribute('data-et-theme', theme);
  }

  const schedule = () => {
    if (!frame) frame = raf(place);
  };

  function listen(on: boolean) {
    const method = on ? 'addEventListener' : 'removeEventListener';
    win[method]('scroll', schedule, { capture: true, passive: true } as AddEventListenerOptions);
    win[method]('resize', schedule);
  }

  return {
    show(view, next) {
      const parts = mount();
      anchor = next;
      setIcon(parts.icon, view.icon);
      parts.text.textContent = view.text;
      parts.hint.textContent = view.hint ?? '';
      action = view.button?.run;
      parts.button.hidden = !view.button;
      parts.capsule.toggleAttribute('data-nb', !view.button);
      parts.label.textContent = view.button?.label ?? '';
      if (view.button?.disabled) parts.button.setAttribute('aria-disabled', 'true');
      else parts.button.removeAttribute('aria-disabled');
      parts.live.textContent = view.hint ? `${view.text} ${view.hint}` : view.text;
      const parent = dialogOf(next) ?? doc.documentElement;
      // Last, above the page isle and anything else of ours.
      if (host && (host.parentNode !== parent || parent.lastElementChild !== host)) {
        parent.append(host);
      }
      parts.capsule.hidden = false;
      if (!visible) listen(true);
      visible = true;
      place();
    },
    relabel(label) {
      if (!els) return;
      els.label.textContent = label;
      els.live.textContent = label;
    },
    hide() {
      if (!els || !visible) return;
      visible = false;
      listen(false);
      els.capsule.hidden = true;
      els.live.textContent = '';
      action = undefined;
      anchor = undefined;
    },
    shown: () => visible,
    isHost: (value) => host !== undefined && value === host,
    copyFallback(text) {
      if (!els) return false;
      const area = node('textarea', { class: 'cp', 'aria-hidden': 'true', tabindex: '-1' });
      area.value = text;
      els.root.append(area);
      let copied = false;
      try {
        area.focus({ preventScroll: true });
        area.select();
        copied = doc.execCommand('copy');
      } catch {
        // Nothing more to try: the button keeps its label.
      }
      area.remove();
      return copied;
    },
    onHover(callback) {
      hover = callback;
    },
    onGone(callback) {
      gone = callback;
    },
    dispose() {
      if (visible) listen(false);
      visible = false;
      host?.remove();
      host = undefined;
      els = undefined;
    },
  };
}
