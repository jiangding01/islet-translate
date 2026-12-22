import { STYLE_ATTR } from '../styles';

// Our caption box, in place of the player's: the original above, the translation below
// (docs/plans/m5-youtube-captions.md, sections 7 and "设计"). A child of the player, so it goes
// full screen with it. The player's own captions are hidden by one attribute, set only once our
// text is in place and removed first: whatever fails, one of the two is there to read.

/**
 * The host is a plain element, not `<et-…>`: a page can define a custom element of that name and
 * read its closed shadow root (`attachInternals`), and with it the translations.
 * Plugin UI in docs/dom-contract.md; the page scanner skips `data-et`.
 */
const HOST = 'div[data-et="captions"]';
const ACTIVE_ATTR = 'data-et-captions';

// z-index: above the video and the player's captions, below its controls (58 and up).
const PAGE_CSS = `
${HOST}{display:block!important;position:absolute!important;inset:0!important;z-index:40!important;pointer-events:none!important;container-type:inline-size!important;--et-lift:32px}
:not(.ytp-autohide)>${HOST}{--et-lift:72px}
[${ACTIVE_ATTR}] .ytp-caption-window-container{display:none!important}
`;

// Sizes follow the player, not the window. Not `text-wrap: balance`: a box around two balanced
// lines keeps its full width, mostly empty. The background is --et-subtitle-bg (styles/tokens.css).
const CSS = `
:host{all:initial}
.b{--fs:clamp(14px,2.4cqw,34px);position:absolute;left:50%;bottom:var(--et-lift);transform:translateX(-50%);box-sizing:border-box;width:max-content;max-width:80cqw;padding:4px 10px;border-radius:6px;background:rgba(8,8,8,.72);color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:var(--fs);line-height:1.4;text-align:center;text-shadow:0 1px 2px rgba(0,0,0,.6);text-wrap:pretty;overflow-wrap:anywhere}
.o{color:#d8d8d8;font-size:max(12px,calc(var(--fs)*.8))}
.n{color:#f3b9a6;font-size:max(12px,calc(var(--fs)*.7))}
[hidden]{display:none}
`;

export interface CaptionsView {
  original?: string;
  /** Language tag of the original, for fonts. */
  lang: string;
  translation?: string;
  target: string;
  notice?: string;
}

export interface CaptionsLayer {
  /** Shows `view` in `player`; a view without text shows nothing, as between two captions. */
  show(player: Element, view: CaptionsView): void;
  /** Back to the player's own captions. */
  hide(): void;
  dispose(): void;
}

export function createCaptionsLayer(
  doc: Document,
  /** Closed in production; tests open it to look inside. */
  shadowMode: ShadowRootMode = 'closed',
): CaptionsLayer {
  let mounted: ReturnType<typeof mount> | undefined;
  let shownIn: Element | undefined;

  function mount() {
    const style = doc.createElement('style');
    style.setAttribute(STYLE_ATTR, '');
    style.textContent = PAGE_CSS;
    (doc.head ?? doc.documentElement).append(style);
    const host = doc.createElement('div');
    host.setAttribute('data-et', 'captions');
    host.setAttribute('translate', 'no');
    // The player offers its captions to the eye only; so do we.
    host.setAttribute('aria-hidden', 'true');
    const shadow = host.attachShadow({ mode: shadowMode });
    const inner = doc.createElement('style');
    inner.textContent = CSS;
    const line = (name: string) => {
      const element = doc.createElement('div');
      element.className = name;
      return element;
    };
    const lines = { original: line('o'), translation: line('t'), notice: line('n') };
    const box = line('b');
    box.append(lines.original, lines.translation, lines.notice);
    shadow.append(inner, box);
    return { style, host, box, lines };
  }

  /** Only what changed is written: this runs several times a second. */
  function write(element: HTMLElement, text = '', lang = '') {
    if (element.textContent !== text) element.textContent = text;
    if (element.lang !== lang) element.lang = lang;
    if (element.hidden !== !text) element.hidden = !text;
  }

  function hide() {
    shownIn?.removeAttribute(ACTIVE_ATTR);
    shownIn = undefined;
    if (mounted) mounted.box.hidden = true;
  }

  return {
    show(player, { original, lang, translation, target, notice }) {
      mounted ??= mount();
      const { host, style, box, lines } = mounted;
      write(lines.original, original, lang);
      write(lines.translation, translation, target);
      write(lines.notice, notice);
      box.hidden = !original && !notice;
      if (host.parentNode !== player) player.append(host);
      if (!style.isConnected) (doc.head ?? doc.documentElement).append(style);
      if (!player.hasAttribute(ACTIVE_ATTR)) player.setAttribute(ACTIVE_ATTR, '');
      shownIn = player;
    },
    hide,
    dispose() {
      hide();
      mounted?.host.remove();
      mounted?.style.remove();
      mounted = undefined;
    },
  };
}
