// The text box bubble's shadow stylesheet (docs/plans/m4e1-input-translate.md, "设计"; the
// InputTranslateE1 artboard). A string only: the sheet is built at mount, so evaluating this
// module touches no DOM. Colors and the shadow come from tokens-isle.css, like the selection
// card; `--c3` is the card's pressed fill. `.r` resets whatever the page passes down to the
// host. No `url(` anywhere: the module may not load resources by address.

/** tokens.css `--et-font-sans` (system fonts only). */
const SANS = '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';

export const BUBBLE_CSS = `
.r{all:initial;position:absolute;inset:0;pointer-events:none;font:13px/20px ${SANS};color:var(--et-color-isle-text);cursor:default;user-select:none;-webkit-user-select:none;-webkit-font-smoothing:antialiased;--c3:oklch(0.34 0.01 70)}
:host([data-et-theme="dark"]) .r{--c3:oklch(0.38 0.01 70)}
*{box-sizing:border-box}
.b{position:absolute;left:0;top:0;display:flex;align-items:center;gap:8px;max-width:calc(100vw - 16px);height:32px;padding:0 2px 0 12px;border-radius:16px;background:var(--et-color-isle);box-shadow:var(--et-shadow-isle);white-space:nowrap;pointer-events:auto}
.b[hidden]{display:none}
.b[data-nb]{padding-right:14px}
.i{display:block;flex-shrink:0;width:14px;height:14px;fill:none;stroke-linecap:round;stroke-linejoin:round}
.i[data-c="a"]{stroke:var(--et-color-accent)}
.i[data-c="d"]{stroke:var(--et-color-isle-dim)}
.i[data-c="w"]{stroke:var(--et-color-isle-warn)}
.i .o{stroke-opacity:.28}
.i[data-spin]{animation:et-spin .9s linear infinite}
@keyframes et-spin{to{transform:rotate(360deg)}}
.t{min-width:0;overflow:hidden;text-overflow:ellipsis}
.h{flex-shrink:0;font-size:12px;color:var(--et-color-isle-dim)}
.h:empty{display:none}
button{all:unset}
.k{flex-shrink:0;display:flex;align-items:center;height:44px;margin:-6px 0;padding:8px 0;cursor:pointer}
.k[hidden]{display:none}
.k span{display:flex;align-items:center;height:28px;padding:0 11px;border-radius:14px;background:var(--et-color-isle-2);font-size:12.5px;font-weight:500}
.k:hover span{background:var(--c3)}
.k:focus-visible span{outline:2px solid var(--et-color-accent);outline-offset:1px}
.k[aria-disabled="true"]{cursor:default}
.k[aria-disabled="true"] span{background:var(--et-color-isle-2);opacity:.45}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.cp{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;user-select:text;-webkit-user-select:text}
@media (prefers-reduced-motion:reduce){.i[data-spin]{animation:none}}
`;
