// The paragraph button's and panel's shadow stylesheet (docs/plans/paragraph-retranslate.md,
// "设计"; the ParagraphRedo artboard). A string only: the sheet is built at mount, so evaluating
// this module touches no DOM. Colors and the panel's shadow come from tokens-isle.css; the rows
// are the page isle's engine list. `.r` resets whatever the page passes down to the host. No
// `url(` anywhere: the module may not load resources by address.

/** tokens.css `--et-font-sans` (system fonts only). */
const SANS = '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';

export const PARAGRAPH_CSS = `
.r{all:initial;position:absolute;inset:0;pointer-events:none;font:13px/20px ${SANS};color:var(--et-color-isle-text);cursor:default;user-select:none;-webkit-user-select:none;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:none;cursor:pointer}
.ag,.pn{position:absolute;pointer-events:auto}
.ag{display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:999px;background:var(--et-color-isle);box-shadow:0 2px 6px -1px oklch(0.25 0.03 70 / .3),0 0 0 1px oklch(1 0 0 / .1);animation:et-fade .12s ease-out}
.ag:hover,.ag[aria-expanded="true"]{color:var(--et-color-accent)}
.pn{display:flex;flex-direction:column;padding:5px;border-radius:14px;background:var(--et-color-isle);box-shadow:var(--et-shadow-isle);animation:et-open .16s ease-out}
@keyframes et-fade{from{opacity:0}}
@keyframes et-open{from{opacity:0;transform:translateY(-4px)}}
.lh{display:flex;align-items:center;flex-shrink:0;height:28px;padding:0 10px;font-size:11.5px;color:var(--et-color-isle-dim)}
.op{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:color-mix(in oklab,var(--et-color-isle-dim) 40%,transparent) transparent}
.o{display:flex;align-items:center;gap:8px;flex-shrink:0;width:100%;height:34px;padding:0 10px;border-radius:8px;text-align:left}
.o:hover{background:var(--et-color-isle-2)}
.o[aria-current="true"]{font-weight:500}
.o:disabled{color:var(--et-color-isle-dim);pointer-events:none}
.nm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pi{display:block;flex-shrink:0;width:15px;height:15px}
.pf{display:flex;align-items:center;justify-content:center;width:auto;min-width:15px;padding:0 2px;border:1px solid;border-radius:4px;font-size:9.5px;line-height:1;font-weight:400}
.o:disabled .pi{opacity:.5}
.on,.nt,.ld{flex-shrink:0;margin-left:auto}
.on{display:flex;align-items:center;gap:4px;color:var(--et-color-accent);font-size:12px;font-weight:500}
.nt{font-size:11.5px;font-weight:400}
.ld{width:7px;height:7px;margin-right:3px;border-radius:999px;background:var(--et-color-accent);animation:et-breathe 1.2s ease-in-out infinite}
@keyframes et-breathe{0%,100%{opacity:.35}50%{opacity:1}}
.lf{position:relative;display:flex;align-items:baseline;gap:7px;flex-shrink:0;padding:5px 10px;font-size:11.5px;line-height:17px;color:var(--et-color-isle-dim)}
.lf[data-on]{color:var(--et-color-isle-text)}
.tx{min-width:0;overflow-wrap:anywhere}
.dt{flex-shrink:0;width:6px;height:6px;border-radius:999px;background:var(--et-color-isle-warn);transform:translateY(-1px)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
@media print{.r{display:none}}
`;
