import { message, type NoArgKey } from '../i18n';
import { keepTyping } from '../layer';
import { COPIED_PATH, COPY_PATH, SVG_NS } from '../svg-icon';
import { type ArticleText, createArticleView } from './article-view';
import type { Range } from './feed';
import { formatTime } from './format-time';
import type { Sentence } from './sentences';

// The transcript: every sentence of the captions with its translation, beside the video
// (docs/plans/subtitle-article.md). It shows what it is given and reports what the reader does;
// what is translated, and when, is the session's business. Everything from the page is put in as
// text, never as markup. Its second tab is the article (docs/plans/subtitle-article-pr2.md).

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
const COPIED_MS = 1500;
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
button:focus-visible,[role=tab]:focus-visible{outline:2px solid var(--ai);outline-offset:-2px;border-radius:6px}
.h{display:flex;align-items:center;justify-content:space-between;flex:none;height:44px;padding:0 8px 0 16px;border-bottom:1px solid var(--line);font-weight:600}
.h div{display:flex;gap:16px;align-self:stretch}
.h [role=tab]{position:relative;color:var(--mu);font-weight:600}
.h [role=tab]:hover,.h [aria-selected=true]{color:var(--tx)}
.h [aria-selected=true]::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--ac)}
.x{width:32px;height:32px;display:grid;place-items:center;border-radius:8px;color:var(--mu)}
.x:hover{background:var(--hv);color:var(--tx)}
.h .v{gap:0;align-self:center}
.x svg{fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.x.y{color:var(--ai)}
.x.z{color:var(--wa)}
.x.y svg,.x.z svg{stroke-width:1.6}
.i{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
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
.t{flex:1;min-height:0;position:relative;overflow-y:auto;overscroll-behavior:contain;padding:16px 20px 24px}
.t .m{display:block;width:auto}
.t p{margin:0 0 20px;font-size:17px;line-height:1.65;overflow-wrap:anywhere}
.s{cursor:pointer;border-radius:3px}
.s:hover{background:var(--hv)}
.s[aria-current]{background:var(--as)}
.u{color:var(--mu)}
.q{display:flex;align-items:center;gap:12px;margin:0 0 20px;padding:6px 6px 6px 12px;border-radius:8px;background:var(--ws);color:var(--wa);font-size:13px;line-height:20px}
.q span,.f span{flex:1}
.q button,.f button{height:28px;padding:0 12px;border-radius:8px;font-weight:600;white-space:nowrap}
.q button:hover,.f button:hover{background:rgba(128,128,128,.16)}
.e{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:32px;text-align:center;color:var(--mu)}
.e span{text-wrap:balance}
.e button{height:36px;padding:0 20px;border-radius:10px;background:var(--ac);color:oklch(.22 .012 70);font-weight:600}
.e button:hover{filter:brightness(1.05)}
.e button:focus-visible{border-radius:10px;outline-offset:2px}
.c{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);height:32px;padding:0 14px;border-radius:16px;background:var(--tx);color:var(--bg);font-size:13px;white-space:nowrap;box-shadow:0 4px 14px -4px rgba(0,0,0,.35)}
.c:focus-visible{border-radius:16px;outline-offset:2px}
.f{flex:none;display:flex;align-items:center;gap:12px;padding:10px 8px 10px 16px;background:var(--ws);color:var(--wa);font-size:13px;line-height:20px}
.f.n{background:var(--hv);color:var(--mu)}
.f.n button{color:var(--tx)}
[hidden]{display:none!important}
@media (prefers-reduced-motion:no-preference){.p{animation:i 180ms cubic-bezier(.2,0,0,1)}}
@keyframes i{from{opacity:0;transform:translateX(12px)}to{opacity:1;transform:none}}
`;

export type Tab = 'captions' | 'article';
/** What the reader can have done about the article. */
export type ArticleAction = 'start' | 'stop' | 'resume' | 'retry' | 'setUp' | 'reload';

export interface ArticlePanel {
  /** Before it is started: what would happen, or why it cannot. Empty while that is not known. */
  intro?: { text: string; action?: ArticleAction };
  text?: Pick<ArticleText, 'parts'>;
  /** The line at the foot. */
  note?: { text: string; action: ArticleAction; isProblem: boolean };
}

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
  /** Absent: there is no such tab. */
  article?: ArticlePanel;
  dark: boolean;
  /** Something is in full screen: out of sight, and back after it. */
  covered: boolean;
}

export interface PanelEvents {
  onJump(index: number): void;
  /** The list stands still on other lines than before. */
  onSettled(): void;
  onRetry(): void;
  /** Another tab is in front. */
  onTab(): void;
  onArticle(action: ArticleAction): void;
  onRetryBlock(block: number): void;
  /** Whether all of the tab in front is on the clipboard now. */
  onCopy(): Promise<boolean>;
  onExport(): void;
  onClose(): void;
}

export interface CaptionsPanel {
  /** `opener` has the focus back when it was in here at the end. */
  open(player: Element | undefined, opener: HTMLElement | undefined): void;
  /** Takes the focus: to the current line, or to those on view when it is not followed. */
  focus(): void;
  close(): void;
  isOpen(): boolean;
  /** What is in front. The reader's choice is kept for the next video that has an article. */
  tab(): Tab;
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

const ACTIONS = {
  start: 'captions.articleStart',
  stop: 'captions.articleStop',
  resume: 'captions.articleResume',
  retry: 'captions.retry',
  setUp: 'captions.articleSetUp',
  reload: 'captions.retry',
} as const satisfies Record<ArticleAction, NoArgKey>;

/** How the last copy went: the icon, and what the button says of it. */
const COPY = {
  ready: { name: 'x', path: COPY_PATH, label: 'captions.copyAll' },
  copied: { name: 'x y', path: COPIED_PATH, label: 'captions.copied' },
  failed: { name: 'x z', path: 'M8 3.6v5.2M8 11.9v.1', label: 'captions.copyFailed' },
} as const satisfies Record<string, { name: string; path: string; label: NoArgKey }>;
const EXPORT_PATH = 'M8 2.5v7.5M4.9 7.1 8 10.2l3.1-3.1M2.8 12.9h10.4';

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
  let chosen: Tab = 'captions';
  /** What is in front: without an article, the captions whatever was chosen. */
  let front: Tab = 'captions';
  let last: PanelView | undefined;
  /** How far down the article was when the panel closed: outside the page it forgets. */
  let read = 0;
  let introAction: ArticleAction | undefined;
  let noteAction: ArticleAction | undefined;
  /** Counts the copies, and what ended one: an answer that comes after that says nothing. */
  let copies = 0;
  let copyShown: keyof typeof COPY | undefined;
  let copying: number | undefined;
  const article = createArticleView(doc, {
    onJump: events.onJump,
    onRetry: events.onRetryBlock,
    isSelected: () => selectedIn(article.element) !== undefined,
  });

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
    const title = add(head, 'span');
    title.textContent = message('captions.list');
    const bar = add(head, 'div');
    bar.setAttribute('role', 'tablist');
    bar.hidden = true;
    const tabs = {} as Record<Tab, HTMLButtonElement>;
    for (const [name, label] of [
      ['captions', message('captions.list')],
      ['article', message('captions.article')],
    ] as const) {
      tabs[name] = button(bar, '', label, () => choose(name));
      tabs[name].setAttribute('role', 'tab');
      tabs[name].id = name;
    }
    const tools = add(head, 'div', 'v');
    const copy = button(tools, 'x', '', () => void onCopy());
    const save = button(tools, 'x', '', () => events.onExport());
    setIcon(save, EXPORT_PATH);
    setLabel(save, message('captions.exportMarkdown'));
    const close = button(tools, 'x', '✕', closePanel);
    setLabel(close, message('captions.close'));
    const said = add(panel, 'span', 'i');
    said.setAttribute('aria-live', 'polite');
    const list = add(panel, 'div', 'l');
    panel.append(article.element);
    for (const [name, element] of [
      ['captions', list],
      ['article', article.element],
    ] as const) {
      element.setAttribute('role', 'tabpanel');
      element.setAttribute('aria-labelledby', name);
    }
    const empty = add(panel, 'div', 'e');
    const words = add(empty, 'span');
    const begin = button(empty, '', '', () => introAction && events.onArticle(introAction));
    const back = button(panel, 'c', `↓ ${message('captions.toCurrent')}`, follow);
    back.hidden = true;
    const foot = add(panel, 'div', 'f');
    foot.setAttribute('role', 'status');
    const problem = add(foot, 'span');
    const act = button(foot, '', message('captions.retry'), () => {
      if (noteAction) events.onArticle(noteAction);
      else events.onRetry();
    });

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
    return {
      host,
      shadow,
      panel,
      title,
      bar,
      tabs,
      copy,
      save,
      said,
      close,
      list,
      empty,
      words,
      begin,
      back,
      foot,
      problem,
      act,
    };
  }

  function setLabel(element: HTMLElement, label: string) {
    element.title = label;
    element.setAttribute('aria-label', label);
  }

  function setIcon(element: HTMLElement, d: string) {
    const icon = doc.createElementNS(SVG_NS, 'svg');
    for (const [name, value] of Object.entries({
      width: '16',
      height: '16',
      viewBox: '0 0 16 16',
      'aria-hidden': 'true',
    })) {
      icon.setAttribute(name, value);
    }
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    icon.append(path);
    element.replaceChildren(icon);
  }

  // ------------------------------------------------------------ taking it along

  function showCopy(state: keyof typeof COPY) {
    if (!made) return;
    copies += 1;
    if (state === copyShown) return;
    copyShown = state;
    win.clearTimeout(copying);
    const { copy, said } = made;
    const { name, path, label } = COPY[state];
    copy.className = name;
    setIcon(copy, path);
    setLabel(copy, message(label));
    said.textContent = state === 'ready' ? '' : message(label);
    // Why it failed stays to be read.
    if (state === 'copied') copying = win.setTimeout(() => showCopy('ready'), COPIED_MS);
  }

  async function onCopy() {
    showCopy('ready');
    const mine = copies;
    const copied = await events.onCopy();
    if (mine === copies) showCopy(copied ? 'copied' : 'failed');
  }

  // ------------------------------------------------------------ the tabs

  function choose(tab: Tab) {
    if (tab === front) return;
    chosen = tab;
    if (last) show(last);
    if (tab === 'article') article.reveal();
    events.onTab();
  }

  const setText = (element: HTMLElement, text: string) => {
    if (element.textContent !== text) element.textContent = text;
  };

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
    if (following && front === 'captions') toCurrent(true);
  }

  // ------------------------------------------------------------ the place in the list

  const isInList = () => !!made?.list.contains(made.shadow.activeElement);

  /** Words of ours that are selected: about to be copied, perhaps. */
  const selected = () => (made ? selectedIn(made.list) : undefined);

  function selectedIn(element: HTMLElement): Selection | undefined {
    if (!made) return undefined;
    // Not in the standard, and the only way into a closed root.
    const { getSelection } = made.shadow as ShadowRoot & { getSelection?(): Selection | null };
    const selection = getSelection?.call(made.shadow);
    const isOurs = selection?.type === 'Range' && element.contains(selection.anchorNode);
    return isOurs ? selection : undefined;
  }

  /** The way back, once there is somewhere to go back to. */
  function showBack() {
    if (made) made.back.hidden = following || current < 0 || front !== 'captions';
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
    if (front === 'article') {
      if (article.focus()) return;
      const button = made?.begin.hidden === false ? made.begin : made?.tabs.article;
      return button?.focus();
    }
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
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (made?.bar.contains(made.shadow.activeElement)) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      choose(front === 'article' ? 'captions' : 'article');
      return made.tabs[front].focus();
    }
    if (front === 'article' && article.onKey(event.key)) return event.preventDefault();
    if (!isInList()) return;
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
    if (!article.element.hidden) read = article.element.scrollTop;
    showCopy('ready');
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

  function show(view: PanelView) {
    if (!made) return;
    last = view;
    const { host, panel, list } = made;
    const { sentences } = view;
    const focused = hasFocus();
    // Out of sight, the list could not go with playback.
    let behind = host.style.display === 'none' && !view.covered;
    host.style.setProperty('display', view.covered ? 'none' : 'block', 'important');
    panel.classList.toggle('k', view.dark);
    const before = front;
    front = view.article && chosen === 'article' ? 'article' : 'captions';
    behind ||= before !== front;
    // What was copied is not what is there now.
    const other = before !== front || sentences !== shown;
    if (sentences !== shown) {
      shown = sentences;
      current = -1;
      stop = -1;
      following = true;
      behind = true;
      list.replaceChildren(build(sentences ?? [], view.lang, view.target));
      list.classList.toggle('g', (sentences?.at(-1)?.start ?? 0) >= HOUR_MS);
      setStop(0);
      list.scrollTop = 0;
    }
    showTabs(view);
    if (other || made.copy.hidden) showCopy('ready');
    showBack();
    fill(view);
    article.update(
      sentences &&
        view.article?.text && {
          sentences,
          parts: view.article.text.parts,
          lang: view.lang,
          target: view.target,
          current: view.current,
        },
    );
    if (view.current !== undefined) {
      // No gliding down from the top of the list.
      behind ||= current < 0;
      mark(view.current);
    }
    if (behind && following && front === 'captions') toCurrent(false);
    if (focused) keepFocus();
  }

  /** What is in front, and what stands in for it while there is nothing. */
  function showTabs(view: PanelView) {
    if (!made) return;
    const { title, bar, tabs, copy, save, list, empty, words, begin, foot, problem, act } = made;
    title.hidden = !!view.article;
    bar.hidden = !view.article;
    for (const name of ['captions', 'article'] as const) {
      tabs[name].setAttribute('aria-selected', String(name === front));
      tabs[name].tabIndex = name === front ? 0 : -1;
    }
    const isArticle = front === 'article';
    const { intro, text, note } = (isArticle && view.article) || {};
    list.hidden = isArticle || !view.sentences;
    article.element.hidden = !isArticle || !text;
    empty.hidden = isArticle ? !!text : !!view.sentences;
    const isThere = isArticle ? text?.parts.some((part) => 'sentences' in part) : view.sentences;
    copy.hidden = !isThere;
    save.hidden = !isThere;
    const nothing = message(view.loading ? 'captions.listLoading' : 'captions.listEmpty');
    setText(words, isArticle ? (intro?.text ?? '') : nothing);
    introAction = intro?.action;
    begin.hidden = !introAction;
    if (introAction) setText(begin, message(ACTIONS[introAction]));
    noteAction = note?.action;
    const isProblem = isArticle ? !!note?.isProblem : true;
    // Progress is not read out every few seconds; what went wrong is.
    foot.setAttribute('aria-live', isProblem ? 'polite' : 'off');
    foot.classList.toggle('n', !isProblem);
    const trouble = (isArticle ? note?.text : view.problem) ?? '';
    setText(problem, trouble);
    setText(act, message(ACTIONS[noteAction ?? 'retry']));
    foot.hidden = !trouble;
  }

  return {
    open(player, from) {
      if (!made) {
        made = make();
        showCopy('ready');
      }
      opener = from;
      place(player);
      // Not in <body>: its z-index counts against YouTube's own only out here.
      doc.documentElement.append(made.host);
      article.element.scrollTop = read;
      following = true;
      showBack();
      toCurrent(false);
    },
    focus,
    close: closePanel,
    isOpen,
    tab: () => front,
    update: show,
    place,
    follow,
    range() {
      if (!made || !isOpen() || settling !== undefined || rows.length === 0) return undefined;
      if (front !== 'captions') return undefined;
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
