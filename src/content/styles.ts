import { FORMULA } from './dom-rules';

// The one stylesheet injected into pages. Specificity is raised by repeating the
// attribute; only display, margin, decoration, background, opacity and font-size
// are set (plus, in translation-only, the line height and text spacing the zeroed root
// would otherwise pass down), everything else is inherited from the host so
// translations read native. One exception: an inline translation may always wrap, or a
// nowrap tooltip near the edge would grow until the page scrolls sideways.
// Below a title pinned to one line (`data-et-line`) a translation wraps too, copies of the
// page's own nowrap links included, and takes no part in the title's width: what sits beside
// the title stays where it is.
// Translations into Chinese: upright where the whole original is in italics (`data-et-upright`,
// copies of the page's own <em> included), and a little space between Chinese and the letters or
// digits next to it. That one never for Korean, where a particle must touch the word before it.
// Translation-only holds while the translation is there (`:has`): one the page threw away
// must not leave an empty paragraph, not even when nobody is left to put it back.

// The display these rules give `et-tr`, `data-et-inline` and `data-et-only` is a public
// contract for tools that read the DOM without CSS (docs/dom-contract.md).
export const STYLE_ATTR = 'data-et';

/** Copied into a translation as they are: code and formulas keep their own line breaking. */
const KEPT = `code,kbd,samp,var,${FORMULA}`;

const CSS = `
et-tr[data-et-s][data-et-s]{display:block;margin:.25em 0 0;padding:0;border:0;font:inherit;color:inherit;text-align:inherit}
et-tr[data-et-s][data-et-inline]{display:inline;margin:0 0 0 .3em;text-wrap-mode:wrap}
et-tr[data-et-s][data-et-line]{text-wrap-mode:wrap;overflow-wrap:break-word}
et-tr[data-et-line] :not(:is(${KEPT}),:is(${KEPT}) *){text-wrap-mode:wrap!important}
et-tr[data-et-upright],et-tr[data-et-upright] :not(:is(${KEPT}),:is(${KEPT}) *){font-style:normal!important}
et-tr[data-et-s][lang|="zh"]:not([data-et-state]){text-autospace:normal}
:not([data-et-only])>et-tr[data-et-s][data-et-line]{box-sizing:border-box;inline-size:0;min-inline-size:100%}
et-tr[data-et-s="faded"][data-et-s]{opacity:.72}
et-tr[data-et-s="faded"][data-et-host="dark"]{opacity:.78}
et-tr[data-et-s="underline"][data-et-s]{text-decoration:underline dotted 1px oklch(0.52 0.12 60 / .7);text-underline-offset:.28em;text-decoration-skip-ink:none}
et-tr[data-et-s="underline"][data-et-host="dark"]{text-decoration-color:oklch(0.82 0.15 78 / .7)}
et-tr[data-et-s="highlight"][data-et-s]{background:oklch(0.81 0.15 76 / .18);padding:.1em .25em;border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;width:fit-content;max-width:100%}
et-tr[data-et-s="highlight"][data-et-host="dark"]{background:oklch(0.82 0.15 78 / .22)}
et-tr[data-et-s][data-et-state="error"],et-tr[data-et-s][data-et-state="skipped"]{opacity:1;background:none;text-decoration:none;padding:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:12px;line-height:18px}
et-tr[data-et-inline][data-et-state="error"],et-tr[data-et-inline][data-et-state="skipped"]{white-space:nowrap;flex-shrink:0;margin-left:.5em}
et-tr[data-et-s][data-et-state="error"]{color:oklch(0.55 0.17 30)}
et-tr[data-et-state="error"][data-et-host="dark"]{color:oklch(0.74 0.14 32)}
et-tr[data-et-s][data-et-state="skipped"]{color:oklch(0.5 0.012 70)}
et-tr[data-et-state="skipped"][data-et-host="dark"]{color:oklch(0.7 0.012 75)}
et-tr[data-et-state="error"] button{all:unset;cursor:pointer;margin-left:.4em;padding:0 3px;border-radius:4px;text-decoration:underline;text-underline-offset:3px}
et-tr[data-et-state="error"] button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
et-tr[data-et-state="loading"][data-et-state]{display:inline-block;box-sizing:border-box;width:.5em;height:.5em;margin:0 0 0 .3em;padding:0;border:0;border-radius:50%;background:oklch(0.52 0.12 60);vertical-align:.1em;contain:layout style paint;pointer-events:none;animation:et-breathe 1.2s ease-in-out infinite}
et-tr[data-et-state="loading"][data-et-state][data-et-line]{display:block;margin:.5em 0}
et-tr[data-et-state="loading"][data-et-host="dark"]{background:oklch(0.82 0.15 78)}
@keyframes et-breathe{0%,100%{opacity:.3}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){et-tr[data-et-state="loading"][data-et-state]{animation:none;opacity:.7}}
[data-et-only][data-et-only]:has(>et-tr){font-size:0!important;letter-spacing:0!important;word-spacing:0!important}
[data-et-only][data-et-only]:has(>et-tr)>:not(et-tr){display:none!important}
[data-et-only][data-et-only]:has(>et-tr)::marker{font-size:var(--et-mk)!important}
[data-et-only][data-et-only]:has(>et-tr)::before{font-size:var(--et-bf)!important;line-height:var(--et-bl,normal)!important}
[data-et-only][data-et-only]:has(>et-tr)::after{font-size:var(--et-af)!important;line-height:var(--et-al,normal)!important}
[data-et-only][data-et-only]:has(>et-tr)>et-tr[data-et-flow]{display:inline}
:not([data-et-only])>et-tr [data-et-dup]{display:none!important}
[data-et-only][data-et-only]:has(>et-tr)>et-tr{font-size:var(--et-fs)!important;line-height:var(--et-lh)!important;letter-spacing:var(--et-ls,normal)!important;word-spacing:var(--et-ws,normal)!important;margin-top:0}
[data-et-unclamp][data-et-unclamp]{-webkit-line-clamp:unset!important;line-clamp:unset!important}
`;

/**
 * Adds our stylesheet and returns the node; callers remove that exact node. A page
 * can plant its own `<style data-et>`, so an existing one is never trusted as ours.
 */
export function injectStyles(doc: Document): HTMLStyleElement {
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '');
  style.textContent = CSS;
  attachStyles(doc, style);
  return style;
}

/** Puts the stylesheet (back) in: a page that swaps its body may clear the head as well. */
export function attachStyles(doc: Document, style: HTMLStyleElement): void {
  if (!style.isConnected) (doc.head ?? doc.documentElement).append(style);
}

export function removeStyles(style: HTMLStyleElement | undefined): void {
  style?.remove();
}
