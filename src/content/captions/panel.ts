import { message } from '../i18n';
import { keepTyping } from '../layer';
import type { Range } from './feed';
import type { Sentence } from './sentences';

// The transcript: every sentence of the captions with its translation, beside the video
// (docs/plans/subtitle-article.md). It shows what it is given and reports what the reader does;
// what is translated, and when, is the session's business. Everything from the page is put in as
// text, never as markup.

/** Plain element and closed root, as the caption box (layer.ts says why). */
const NAME = 'captions-list';

/** What lies under it starts 68 px down and 16 px from the player: covered, corners included. */
const TOP = 64;
const GAP = 12;
const EDGE = 16;
/** Narrower than this beside the video, it goes over the video instead. */
const MIN_BESIDE = 280;
const MAX_WIDTH = 420;
const OVER_WIDTH = 360;
/** What it leaves free of the player's lower edge when over it: the controls. */
const CONTROLS = 64;
const MIN_HEIGHT = 240;
const SETTLE_MS = 200;
const HOUR_MS = 3_600_000;

/**
 * On the host, all `!important`: no rule of the page reaches it. The z-index is one below
 * YouTube's top bar, so its menus and dialogs open over the transcript.
 */
const HOST_STYLE: Record<string, string> = {
  all: 'initial',
  position: 'fixed',
  top: `${TOP}px`,
  right: `${EDGE}px`,
  'z-index': '2019',
  contain: 'layout style',
};

// Colors are those of styles/tokens.css; `k` is the dark theme.
const CSS = `
:host{color-scheme:light}
.p{--bg:oklch(.99 .003 75);--line:oklch(.9 .008 75);--tx:oklch(.22 .012 70);--mu:oklch(.47 .012 70);--hv:oklch(.965 .006 75);--ac:oklch(.81 .15 76);--ai:oklch(.52 .12 60);--as:oklch(.95 .045 80);--wa:oklch(.5 .17 30);--ws:oklch(.96 .025 30);--sk:oklch(.93 .006 75);box-sizing:border-box;position:relative;display:flex;flex-direction:column;height:100%;overflow:hidden;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--tx);font:14px/22px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:left}
.p.d{border-width:1px 1px 0;border-radius:12px 12px 0 0}
.p.k{color-scheme:dark;--bg:oklch(.2 .007 70);--line:oklch(.31 .01 70);--tx:oklch(.94 .008 80);--mu:oklch(.72 .012 75);--hv:oklch(.25 .008 70);--ac:oklch(.82 .15 78);--ai:oklch(.84 .14 78);--as:oklch(.29 .05 72);--wa:oklch(.76 .14 32);--ws:oklch(.27 .04 32);--sk:oklch(.28 .008 70)}
button{font:inherit;color:inherit;border:0;background:none;padding:0;cursor:pointer}
button:focus-visible{outline:2px solid var(--ai);outline-offset:-2px;border-radius:6px}
.h{display:flex;align-items:center;justify-content:space-between;flex:none;height:44px;padding:0 8px 0 16px;border-bottom:1px solid var(--line);font-weight:600}
.x{width:32px;height:32px;display:grid;place-items:center;border-radius:8px;color:var(--mu)}
.x:hover{background:var(--hv);color:var(--tx)}
.l{flex:1;min-height:0;position:relative;overflow-y:auto;overscroll-behavior:contain;padding:8px 0}
.r{display:flex;gap:8px;padding:8px 16px 8px 14px;border-left:2px solid transparent;cursor:pointer}
.r:hover{background:var(--hv)}
.r[aria-current]{background:var(--as);border-left-color:var(--ac)}
.m{flex:none;width:40px;height:20px;text-align:left;font-size:12px;line-height:20px;color:var(--mu);font-variant-numeric:tabular-nums}
.g .m{width:56px}
.m:hover{color:var(--ai)}
.b{flex:1;min-width:0;overflow-wrap:anywhere}
.o{font-size:13px;line-height:20px;color:var(--mu)}
.a .o{font-size:14px;line-height:22px;color:var(--tx)}
.w .b::after{content:"";display:block;width:62%;height:8px;margin:7px 0;border-radius:4px;background:var(--sk)}
.e{flex:1;display:flex;align-items:center;justify-content:center;padding:32px;text-align:center;color:var(--mu)}
.c{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);height:32px;padding:0 14px;border-radius:16px;background:var(--tx);color:var(--bg);font-size:13px;white-space:nowrap;box-shadow:0 4px 14px -4px rgba(0,0,0,.35)}
.c:focus-visible{border-radius:16px;outline-offset:2px}
.f{flex:none;display:flex;align-items:center;gap:12px;padding:10px 8px 10px 16px;background:var(--ws);color:var(--wa);font-size:13px;line-height:20px}
.f span{flex:1}
.f button{height:28px;padding:0 12px;border-radius:8px;font-weight:600}
.f button:hover{background:rgba(128,128,128,.16)}
[hidden]{display:none}
@media (prefers-reduced-motion:no-preference){.p{animation:i 180ms cubic-bezier(.2,0,0,1)}}
@keyframes i{from{opacity:0;transform:translateX(12px)}to{opacity:1;transform:none}}
`;

export interface PanelView {
  /** The same array again keeps the rows, and with them the place in the list. */
  sentences?: readonly Sentence[];
  /** What to say while there are none. */
  loading: boolean;
  /** Language tags, for fonts and voices. */
  lang: string;
  target: string;
  translation(index: number): string | undefined;
  /** Whether a translation may still come. */
  waiting(index: number): boolean;
  /** The sentence being spoken, or the last one; absent leaves the mark where it is. */
  current?: number;
  problem?: string;
  dark: boolean;
  /** Something is in full screen: out of sight, and back after it. */
  covered: boolean;
}

export interface PanelEvents {
  onJump(index: number): void;
  /** The list stands still on other lines than before. */
  onSettled(): void;
  onRetry(): void;
  onClose(): void;
}

export interface CaptionsPanel {
  /** `opener` has the focus back when it was in here at the end. */
  open(player: Element | undefined, opener: HTMLElement | undefined): void;
  /** Takes the focus: to the current line, or to those on view when it is not followed. */
  focus(): void;
  close(): void;
  isOpen(): boolean;
  update(view: PanelView): void;
  /** Takes its place beside the player, which may have changed its size. */
  place(player: Element | undefined): void;
  /** Goes with playback again, from the current sentence on. */
  follow(): void;
  /** The lines on view; undefined while scrolling, or with nothing to see. */
  range(): Range | undefined;
}

interface Row {
  element: HTMLElement;
  button: HTMLButtonElement;
  translation: HTMLElement;
}

export function formatTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const two = (value: number) => String(value).padStart(2, '0');
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}:${two(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}

export function createCaptionsPanel(
  doc: Document,
  events: PanelEvents,
  /** Closed in production; tests open it to look inside. */
  shadowMode: ShadowRootMode = 'closed',
): CaptionsPanel {
  const win = doc.defaultView as Window & typeof globalThis;
  let made: ReturnType<typeof make> | undefined;
  let opener: HTMLElement | undefined;
  let shown: readonly Sentence[] | undefined;
  let rows: Row[] = [];
  let current = -1;
  /** The one row Tab stops at. */
  let stop = -1;
  let following = true;
  let settling: number | undefined;

  function make() {
    const host = doc.createElement('div');
    host.setAttribute('data-et', NAME);
    host.setAttribute('translate', 'no');
    for (const [name, value] of Object.entries(HOST_STYLE)) {
      host.style.setProperty(name, value, 'important');
    }
    const shadow = host.attachShadow({ mode: shadowMode });
    const add = <K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, name = '') => {
      const element = doc.createElement(tag);
      if (name) element.className = name;
      parent.appendChild(element);
      return element;
    };
    const button = (parent: Node, name: string, text: string, run: () => void) => {
      const element = add(parent, 'button', name);
      element.type = 'button';
      element.textContent = text;
      element.addEventListener('click', run);
      return element;
    };
    add(shadow, 'style').textContent = CSS;
    const panel = add(shadow, 'section', 'p');
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', message('captions.list'));
    const head = add(panel, 'div', 'h');
    add(head, 'span').textContent = message('captions.list');
    const close = button(head, 'x', '✕', closePanel);
    close.title = message('captions.close');
    close.setAttribute('aria-label', close.title);
    const list = add(panel, 'div', 'l');
    const empty = add(panel, 'div', 'e');
    const back = button(panel, 'c', `↓ ${message('captions.toCurrent')}`, follow);
    back.hidden = true;
    const foot = add(panel, 'div', 'f');
    foot.setAttribute('role', 'status');
    const problem = add(foot, 'span');
    button(foot, '', message('captions.retry'), events.onRetry);

    list.addEventListener('click', onClick);
    // The button itself says no more than the time.
    list.addEventListener('focusin', ({ target }) => {
      const words = (target as Element).closest('.r')?.querySelector('.b')?.textContent;
      (target as Element).setAttribute('aria-description', words ?? '');
    });
    list.addEventListener('scroll', settleSoon, { passive: true });
    for (const type of ['wheel', 'touchmove']) {
      list.addEventListener(type, unfollow, { passive: true });
    }
    // On the list itself, not on a line of it: the scroll bar.
    list.addEventListener('pointerdown', (event) => {
      if (event.target === list) unfollow();
    });
    // The focus stays where it was, in the player most likely: its keys go on working.
    shadow.addEventListener('mousedown', (event) => {
      if ((event.target as Element).closest('button')) event.preventDefault();
    });
    panel.addEventListener('keydown', onKey);
    keepTyping(shadow);
    return { host, shadow, panel, close, list, empty, back, foot, problem };
  }

  // ------------------------------------------------------------ the lines

  function build(sentences: readonly Sentence[], lang: string, target: string) {
    const all = doc.createDocumentFragment();
    rows = sentences.map(({ start, text }, index) => {
      const element = doc.createElement('div');
      element.className = 'r a';
      element.dataset.i = String(index);
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'm';
      button.tabIndex = -1;
      button.textContent = formatTime(start);
      const body = doc.createElement('div');
      body.className = 'b';
      const original = doc.createElement('div');
      original.className = 'o';
      original.lang = lang;
      original.dir = 'auto';
      original.textContent = text;
      const translation = doc.createElement('div');
      translation.lang = target;
      translation.dir = 'auto';
      translation.hidden = true;
      body.append(original, translation);
      element.append(button, body);
      all.append(element);
      return { element, button, translation };
    });
    return all;
  }

  /** Only what changed is written: this runs several times a second, for every line there is. */
  function fill({ translation, waiting }: PanelView) {
    for (const [index, row] of rows.entries()) {
      const text = translation(index) ?? '';
      if (row.translation.textContent !== text) {
        row.translation.textContent = text;
        row.translation.hidden = !text;
      }
      const name = text ? 'r' : waiting(index) ? 'r w' : 'r a';
      if (row.element.className !== name) row.element.className = name;
    }
  }

  function setStop(index: number) {
    const before = rows[stop];
    if (before) before.button.tabIndex = -1;
    stop = index;
    const row = rows[index];
    if (row) row.button.tabIndex = 0;
  }

  function mark(index: number) {
    if (index === current) return;
    rows[current]?.element.removeAttribute('aria-current');
    current = index;
    rows[current]?.element.setAttribute('aria-current', 'true');
    if (!isInList()) setStop(Math.max(0, index));
    showBack();
    if (following) toCurrent(true);
  }

  // ------------------------------------------------------------ the place in the list

  const isInList = () => !!made?.list.contains(made.shadow.activeElement);

  /** Words of ours that are selected: about to be copied, perhaps. */
  function selected(): Selection | undefined {
    if (!made) return undefined;
    // Not in the standard, and the only way into a closed root.
    const { getSelection } = made.shadow as ShadowRoot & { getSelection?(): Selection | null };
    const selection = getSelection?.call(made.shadow);
    const isOurs = selection?.type === 'Range' && made.list.contains(selection.anchorNode);
    return isOurs ? selection : undefined;
  }

  /** The way back, once there is somewhere to go back to. */
  function showBack() {
    if (made) made.back.hidden = following || current < 0;
  }

  function unfollow() {
    following = false;
    showBack();
  }

  function follow() {
    const focused = hasFocus();
    // Asked for in so many words, by a button that leaves the selection alone.
    selected()?.removeAllRanges();
    following = true;
    showBack();
    toCurrent(true);
    if (focused) keepFocus();
  }

  const hasFocus = () => made !== undefined && made.shadow.activeElement !== null;

  /** What had the focus may be gone: without it, the next key would be the player's. */
  function keepFocus() {
    const element = made?.shadow.activeElement;
    if (!element || element.closest('[hidden]')) focus();
  }

  /** The list keeps its place: away from the current line, on the first one on view. */
  function focus() {
    const index = following || !made ? current : lineAt(made.list.scrollTop);
    if (rows[index]) focusLine(index);
    else made?.close.focus();
  }

  function toCurrent(smooth: boolean) {
    const row = rows[current]?.element;
    if (!made || !row) return;
    if (selected()) return unfollow();
    const { list } = made;
    const top = Math.max(0, row.offsetTop - list.clientHeight / 3);
    const near = Math.abs(top - list.scrollTop) < 2 * list.clientHeight;
    const still = win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    list.scrollTo({ top, behavior: smooth && near && !still ? 'smooth' : 'instant' });
  }

  function settleSoon() {
    win.clearTimeout(settling);
    settling = win.setTimeout(() => {
      settling = undefined;
      events.onSettled();
    }, SETTLE_MS);
  }

  /** The first line that ends below `y`. */
  function lineAt(y: number): number {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const { offsetTop, offsetHeight } = (rows[middle] as Row).element;
      if (offsetTop + offsetHeight <= y) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  // ------------------------------------------------------------ what the reader does

  function onClick(event: Event) {
    const target = event.target as Element;
    const row = target.closest<HTMLElement>('.r');
    if (!row) return;
    // The end of a selection is a click, too, but not one on the time.
    if (selected() && !target.closest('.m')) return unfollow();
    events.onJump(Number(row.dataset.i));
  }

  function focusLine(index: number) {
    const row = rows[index];
    if (!row) return;
    setStop(index);
    row.button.focus({ preventScroll: true });
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      return closePanel();
    }
    if (!isInList() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'PageUp' || event.key === 'PageDown') return unfollow();
    const to = {
      ArrowDown: stop + 1,
      ArrowUp: stop - 1,
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    unfollow();
    const index = Math.min(rows.length - 1, Math.max(0, to));
    focusLine(index);
    rows[index]?.element.scrollIntoView({ block: 'nearest' });
  }

  function closePanel() {
    if (!made?.host.isConnected) return;
    const focused = made.shadow.activeElement !== null;
    win.clearTimeout(settling);
    settling = undefined;
    made.host.remove();
    if (focused) opener?.focus();
    events.onClose();
  }

  const isOpen = () => made?.host.isConnected ?? false;

  function place(player: Element | undefined) {
    if (!made) return;
    const { clientWidth, clientHeight } = doc.documentElement;
    const rect = player?.getBoundingClientRect();
    const free = rect ? clientWidth - rect.right - GAP - EDGE : 0;
    const beside = free >= MIN_BESIDE;
    // Beside the video it goes down to the edge: a gap would show half a recommendation.
    let bottom = beside ? 0 : EDGE;
    made.panel.classList.toggle('d', beside);
    if (rect && !beside) {
      // Where the player is with the page at its top: it scrolls, the transcript does not.
      const over = clientHeight - (rect.bottom + win.scrollY - CONTROLS);
      if (clientHeight - TOP - over >= MIN_HEIGHT) bottom = Math.max(EDGE, over);
    }
    const width = beside ? Math.min(MAX_WIDTH, free) : Math.min(OVER_WIDTH, clientWidth - 2 * EDGE);
    made.host.style.setProperty('width', `${Math.round(width)}px`, 'important');
    made.host.style.setProperty('bottom', `${Math.round(bottom)}px`, 'important');
  }

  return {
    open(player, from) {
      made ??= make();
      opener = from;
      place(player);
      // Not in <body>: its z-index counts against YouTube's own only out here.
      doc.documentElement.append(made.host);
      following = true;
      showBack();
      toCurrent(false);
    },
    focus,
    close: closePanel,
    isOpen,
    update(view) {
      if (!made) return;
      const { host, panel, list, empty, foot, problem } = made;
      const { sentences } = view;
      const focused = hasFocus();
      // Out of sight, the list could not go with playback.
      let behind = host.style.display === 'none' && !view.covered;
      host.style.setProperty('display', view.covered ? 'none' : 'block', 'important');
      panel.classList.toggle('k', view.dark);
      if (sentences !== shown) {
        shown = sentences;
        current = -1;
        stop = -1;
        following = true;
        showBack();
        behind = true;
        list.replaceChildren(build(sentences ?? [], view.lang, view.target));
        list.classList.toggle('g', (sentences?.at(-1)?.start ?? 0) >= HOUR_MS);
        setStop(0);
        list.scrollTop = 0;
      }
      list.hidden = !sentences;
      empty.hidden = !!sentences;
      const text = message(view.loading ? 'captions.listLoading' : 'captions.listEmpty');
      if (empty.textContent !== text) empty.textContent = text;
      fill(view);
      if (view.current !== undefined) {
        // No gliding down from the top of the list.
        behind ||= current < 0;
        mark(view.current);
      }
      if (behind && following) toCurrent(false);
      const trouble = view.problem ?? '';
      if (problem.textContent !== trouble) problem.textContent = trouble;
      foot.hidden = !trouble;
      if (focused) keepFocus();
    },
    place,
    follow,
    range() {
      if (!made || !isOpen() || settling !== undefined || rows.length === 0) return undefined;
      const { scrollTop, clientHeight } = made.list;
      if (clientHeight === 0) return undefined;
      const last = rows.length - 1;
      return {
        from: Math.min(last, lineAt(scrollTop)),
        to: Math.min(last, lineAt(scrollTop + clientHeight)),
      };
    },
  };
}
