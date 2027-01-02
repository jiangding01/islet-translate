import type { ConfigV1, Engine, PageMode } from '@/lib/config/types';
import type { Result } from '@/lib/errors';
import type { GlossaryDraft } from '@/lib/glossary/types';
import type { DetectedLanguages } from '@/lib/languages';
import type { EngineOptions, PageState, PageStatus, ProtocolMap } from '@/lib/messaging/protocol';
import type { CaptionsStore } from './captions/store';
import type { PageSession } from './session';

// The seam between the always-loaded bootstrap and the on-demand page runtime.
// Types and side-effect-free constants only: both bundles import this file.

/** The runtime module registers its factory under `Symbol.for(PAGE_RUNTIME_KEY)`. */
export const PAGE_RUNTIME_KEY = 'islet-translate.page-runtime';

/** Stateless functions the bootstrap lends to the runtime; there is one copy of each. */
export interface PageRuntimeDeps {
  getConfig(): Promise<ConfigV1>;
  watchConfig(callback: (config: ConfigV1) => void): () => void;
  reportStatus(status: PageStatus): void;
  /** Engines the isle can offer; rejects when the background cannot answer. */
  listEngines(): Promise<EngineOptions>;
  /**
   * The isle's ⌘: opens the palette, or closes it when open, as the shortcut does (the
   * bootstrap's one implementation). Never throws.
   */
  openPalette(): void;
  /** The palette's key in effect (`shortcuts.get`); '' when unbound or unreadable. Never rejects. */
  paletteShortcut(): Promise<string>;
}

export type PageRuntimeFactory = (deps: PageRuntimeDeps) => PageSession;

/** What a session that never started reports (equal to a fresh session's `state()`). */
export const IDLE_PAGE_STATE: Readonly<PageState> = {
  phase: 'idle',
  mode: 'bilingual',
  translated: 0,
  failed: 0,
};

/** The selection runtime registers its factory under `Symbol.for(SELECTION_RUNTIME_KEY)`. */
export const SELECTION_RUNTIME_KEY = 'islet-translate.selection-runtime';

/** What the bootstrap lends the selection runtime. The runtime opens its own Port. */
export interface SelectionRuntimeDeps {
  getConfig(): Promise<ConfigV1>;
  watchConfig(callback: (config: ConfigV1) => void): () => void;
  /** Engines the card can offer; rejects when the background cannot answer. */
  listEngines(): Promise<EngineOptions>;
  /** `i18n.detectLanguage`; rejects when unavailable. */
  detectLanguage(text: string): Promise<DetectedLanguages>;
  /**
   * The card's "Settings": the services page (a missing language pack) unless another is named
   * (a term that is already there). Never throws.
   */
  openSettings(page?: 'glossary'): void;
  /**
   * Adds one glossary entry; the only write the card can make. Rejects with the background's
   * error (its copy attached), or with whatever the browser throws once the extension is gone.
   */
  addTerm(entry: GlossaryDraft): Promise<void>;
}

/** A frozen copy of the selection taken by the bootstrap. */
export interface SelectionSnapshot {
  /** The visible text, whitespace-normalized (4.3 rule 1 of the plan). */
  source: string;
  /** The selection's rectangles united, in viewport coordinates. */
  rect: { left: number; top: number; right: number; bottom: number };
  /** Where the dot goes: the last character's bottom right (its line's bottom edge). */
  anchor: { x: number; y: number };
  /** Where the pointer was released, when a pointer made the selection (not the keyboard). */
  pointer?: { x: number; y: number };
  /**
   * A copy of the selection's range: the card follows it while the page scrolls and
   * remembers it when closed. Absent when the selection could not be read as a range.
   */
  range?: Range;
}

export interface SelectionRuntime {
  /** Shows the dot at the selection; nothing is requested until the card opens. */
  showDot(selection: SelectionSnapshot): void;
  /** The selection went away (after the bootstrap's grace period): remove the dot. */
  hideDot(): void;
  /**
   * Opens the card. `selection` is the top-level selection when there is one; otherwise
   * only `source` is known (iframe or shortcut) and the card sits in the upper third.
   */
  open(args: { source: string; selection?: SelectionSnapshot }): void;
  /**
   * Closes the card if one is open, pinned or not. `noSelection`: only because the shortcut
   * found nothing selected, which is no reason to drop a term being typed (focus in the
   * form clears the page's selection).
   */
  close(args?: { noSelection?: boolean }): void;
  /** Removes everything it added; the runtime is unusable afterwards. */
  dispose(): void;
}

export type SelectionRuntimeFactory = (deps: SelectionRuntimeDeps) => SelectionRuntime;

/** The palette runtime registers its factory under `Symbol.for(PALETTE_RUNTIME_KEY)`. */
export const PALETTE_RUNTIME_KEY = 'islet-translate.palette-runtime';

/**
 * The bootstrap's page actions: the `page.*` messages (panel, shortcut) run exactly these, and
 * the palette is lent the same table (docs/plans/m3c.md decision 2). None loads the page
 * runtime except `start` and `toggle`; without a session the others answer the idle state.
 */
export interface PageActions {
  getState(): Promise<PageState>;
  /** Answers as soon as the session is running; discovery continues in the page. */
  start(args?: { engine?: Engine }): Promise<PageState>;
  stop(): Promise<PageState>;
  toggle(): Promise<PageState>;
  setMode(mode: PageMode): Promise<PageState>;
  retryFailed(): Promise<PageState>;
}

/** What the region picker does with the block it confirms (docs/plans/m3c.md, PR4/PR5). */
export type RegionKind = 'translate' | 'exclude';

/**
 * The page actions lent to the palette: the table above plus `region` (PR4/PR5), which takes
 * an element and so can never be a message.
 */
export interface PaletteActions extends PageActions {
  /**
   * The region picker confirmed `root`. `translate`: its paragraphs are translated (a session
   * of held paragraphs, started when idle); loads the page runtime like `start`. `exclude`: the
   * page session leaves it alone; never loads the page runtime (no session, nothing to leave).
   * Resolves to whether anything changed; false once the session has halted.
   */
  region(kind: RegionKind, root: Element): Promise<boolean>;
}

/** What a message's `Result` carries when it worked. */
export type Reply<K extends keyof ProtocolMap> =
  ReturnType<ProtocolMap[K]> extends Result<infer T> ? T : never;

/**
 * The background messages the palette may send: an explicit allow-list, widened one message
 * at a time by the PRs that need them.
 */
export type PaletteMessage = 'engine.options' | 'options.open' | 'shortcuts.get';

/** A background message, unwrapped: resolves to the reply's data, rejects with its error. */
export type Send = <K extends PaletteMessage>(
  type: K,
  ...data: Parameters<ProtocolMap[K]>
) => Promise<Reply<K>>;

/** What the bootstrap lends the palette runtime. */
export interface PaletteRuntimeDeps {
  getConfig(): Promise<ConfigV1>;
  /** Every background message the palette needs goes through this one function. */
  send: Send;
  /** The bootstrap's page action table, with the palette's own `region`. */
  page: PaletteActions;
}

export interface PaletteRuntime {
  /** Opens the palette, or closes it when it is open (the shortcut pressed again). */
  toggle(): void;
  /** Closes it if it is open, handing focus and the selection back to the page. */
  close(): void;
  /** Removes everything it added; the runtime is unusable afterwards. */
  dispose(): void;
}

export type PaletteRuntimeFactory = (deps: PaletteRuntimeDeps) => PaletteRuntime;

/** The input runtime (M4-E1) registers its factory under `Symbol.for(INPUT_RUNTIME_KEY)`. */
export const INPUT_RUNTIME_KEY = 'islet-translate.input-runtime';

/** What the bootstrap lends the input runtime. The runtime opens its own Port. */
export interface InputRuntimeDeps {
  getConfig(): Promise<ConfigV1>;
  /** Only subscribed while a request is in flight or the bubble shows: a change voids it. */
  watchConfig(callback: (config: ConfigV1) => void): () => void;
  /** The bubble's "Settings" (M4-E2): opens the translation services page. Never throws. */
  openSettings(): void;
}

export interface InputArgs {
  /** The menu's frame; anything but 0 is an iframe (only a notice). */
  frameId?: number;
  /**
   * The element focused when the message came in, before this runtime was loaded: with the
   * focus elsewhere by the time the text is read, nothing is sent.
   */
  target: Element | null;
}

export interface InputRuntime {
  /**
   * The shortcut or the context menu: translates the focused text box, or cancels the request
   * in flight.
   */
  translate(args: InputArgs): void;
  /** The same for polishing (M4-E2): rewrites the box's text in its own language. */
  polish(args: InputArgs): void;
  /** Removes everything it added; the runtime is unusable afterwards. */
  dispose(): void;
}

export type InputRuntimeFactory = (deps: InputRuntimeDeps) => InputRuntime;

/** The captions runtime (M5, YouTube only) registers its factory under this key. */
export const CAPTIONS_RUNTIME_KEY = 'islet-translate.captions-runtime';

/** What the YouTube content script lends the captions runtime. The runtime opens its own Ports. */
export interface CaptionsRuntimeDeps {
  getConfig(): Promise<ConfigV1>;
  watchConfig(callback: (config: ConfigV1) => void): () => void;
  /** Saves the switch in the player. Settles once done; if it fails, the page keeps its state. */
  setEnabled(enabled: boolean): Promise<unknown>;
  /** Engines and whether they are ready; rejects when the background cannot answer. */
  listEngines(): Promise<EngineOptions>;
  /** Opens the settings at the engines. Never throws. */
  openSettings(): void;
  /** False once the extension is updated or reloaded: time to clean up. */
  alive(): boolean;
  /** Every caption file received so far; new ones arrive through its `onChange`. */
  store: CaptionsStore;
}

export interface CaptionsRuntime {
  /** Removes everything it added; YouTube's own captions are back. */
  dispose(): void;
}

/** Starts at once: there are captions to show, or the module would not have been loaded. */
export type CaptionsRuntimeFactory = (deps: CaptionsRuntimeDeps) => CaptionsRuntime;
