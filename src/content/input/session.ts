import { takesApiKey } from '@/lib/config/engine-fields';
import type { ConfigV1 } from '@/lib/config/types';
import { type AppError, appError } from '@/lib/errors';
import { type LanguageCode, languageName } from '@/lib/languages';
import type { PortClient } from '@/lib/messaging/port';
import type {
  TranslateChunk,
  TranslateDisposition,
  TranslateDone,
  TranslateRequest,
} from '@/lib/messaging/protocol';
import { RATIO_FLOOR, weightedLength } from '@/lib/translate/codec';
import { errorText } from '../error-text';
import { message, type NoArgKey, uiLocale } from '../i18n';
import type { InputArgs, InputRuntime, InputRuntimeDeps } from '../runtime-contract';
import { deepActiveElement } from '../selection/watch';
import { swallowKey } from '../swallow-key';
import { type Bubble, type BubbleView, createBubble } from './bubble';
import { changedScript } from './script';
import {
  type Field,
  findTarget,
  type Inspection,
  inspect,
  isWritable,
  MAX_INPUT_LENGTH,
  type Refusal,
  readText,
  sameText,
} from './target';
import {
  createWriteEnv,
  type WriteEnv,
  type WriteOutcome,
  type WriteVia,
  writeBack,
  writeText,
} from './write';

// Text box translation (docs/plans/m4e1-input-translate.md, sections 3, 5 and 6) and polishing
// (docs/plans/m4e2-polish.md, sections 2, 4 and 5): one request at a time for the focused box,
// its result written back, and a bubble that says what happened. While a request is in flight
// or the bubble shows, a few listeners on the document void it the moment the box is no longer
// the one that was sent (typing, an input method, the focus really leaving, Escape, the page
// hidden, the settings changed); otherwise the runtime listens to nothing. Both modes share
// all of it; only the request, the result checks and the copy differ.

export type InputPort = PortClient<TranslateRequest, TranslateChunk, TranslateDone>;

export interface InputEnv {
  win: Window;
  /** Defaults to the real DOM (write.ts). */
  write?: WriteEnv;
  bubble?: Bubble;
  /** Defaults to `event.isTrusted` (test DOMs dispatch only untrusted events). */
  isTrusted?(event: Event): boolean;
  /** Defaults to `navigator.clipboard.writeText`. */
  writeClipboard?(text: string): Promise<void>;
  /** macOS shows ⌘Z, everything else Ctrl+Z; defaults to `navigator.platform`. */
  mac?: boolean;
  shadowMode?: ShadowRootMode;
}

export interface InputOptions {
  deps: InputRuntimeDeps;
  port: InputPort;
  env: InputEnv;
}

/** How long a bubble stays, by state (the design's table); the rest stay until voided. */
export const DONE_MS = 6000;
export const FAILED_MS = 6000;
export const NOTICE_MS = 3000;
/** How often a lasting bubble checks that its box is still in the page. */
export const GONE_CHECK_MS = 1000;

/** What Chrome's on-device engine cannot do until something changes in the settings. */
const LOCAL_GAPS = [
  'provider/local-not-ready',
  'provider/local-unsupported-source',
  'provider/local-unavailable',
];

/** Translate the box, or rewrite it in its own language (M4-E2). */
export type InputMode = 'translate' | 'polish';

/** The copy that differs by mode (the rest is shared). */
const COPY: Record<InputMode, Record<'busy' | 'done' | 'truncated' | 'copy', NoArgKey>> = {
  translate: {
    busy: 'input.translating',
    done: 'input.done',
    truncated: 'input.truncated',
    copy: 'input.copy',
  },
  polish: {
    busy: 'input.polishing',
    done: 'input.polished',
    truncated: 'input.polishTruncated',
    copy: 'input.copyResult',
  },
};

const REFUSALS: Record<Exclude<Refusal, 'tooLong'>, NoArgKey> = {
  frame: 'input.frame',
  noTarget: 'input.noTarget',
  excluded: 'input.excluded',
  empty: 'input.empty',
};

interface Session {
  mode: InputMode;
  element: Field;
  rich: boolean;
  /** What was sent, normalized; also the snapshot the result is checked against. */
  source: string;
  /** The box's text as it was, for "Restore". */
  original: string;
  /** The element's edit count when the text was taken. */
  generation: number;
  target: LanguageCode;
  /** `aria-busy` before the request (null: none), put back on every way out. */
  busy?: string | null;
  request?: { cancel(): void };
  /** The translation (or the original) is being written: still "in flight" for a cancel. */
  writing?: boolean;
  translation?: string;
  /** After a write-back: what the box read then, and how it was written. */
  written?: { text: string; via: WriteVia };
  /** The user edited the box while a write of ours was still showing. */
  touched?: boolean;
}

export function createInputRuntime({ deps, port, env }: InputOptions): InputRuntime {
  const { win } = env;
  const doc = win.document;
  const trusted = env.isTrusted ?? ((event: Event) => event.isTrusted);
  const writer = env.write ?? createWriteEnv(win);
  const bubble = env.bubble ?? createBubble({ win, shadowMode: env.shadowMode });
  const writeClipboard =
    env.writeClipboard ?? ((text: string) => win.navigator.clipboard.writeText(text));
  const mac = env.mac ?? /Mac|iPhone|iPad/.test(win.navigator.platform);
  const undoKey = mac ? '⌘Z' : 'Ctrl+Z';

  /** Edits per element (section 5): the user's input events, never our own writes. */
  const generations = new WeakMap<Element, number>();
  let session: Session | undefined;
  /** Bumped by every start and every void: a start still reading the config is dropped. */
  let serial = 0;
  /** The mode of a start still reading the config. */
  let starting: InputMode | undefined;
  /** Our own write in progress: its input events are not the user's. */
  let own: { element: Element; token: number } | undefined;
  let token = 0;
  let timer = 0;
  /** While a bubble that does not go by itself shows: is its box still in the page? */
  let goneWatch = 0;
  let timerEnd = 0;
  let remaining = 0;
  let hovering = false;
  let listening = false;
  let unwatch: (() => void) | undefined;
  let disposed = false;

  const generation = (element: Element) => generations.get(element) ?? 0;

  // ---- The bubble ---------------------------------------------------------------------

  function stopTimer() {
    if (timer) win.clearTimeout(timer);
    timer = 0;
  }

  function startTimer(ms: number) {
    stopTimer();
    remaining = ms;
    if (ms <= 0 || hovering) return;
    timerEnd = Date.now() + ms;
    timer = win.setTimeout(close, ms);
  }

  bubble.onHover((inside) => {
    hovering = inside;
    if (inside) {
      // The pointer rests on the bubble: no counting down (the time left is kept).
      if (timer) remaining = Math.max(0, timerEnd - Date.now());
      stopTimer();
    } else if (remaining > 0 && bubble.shown()) {
      startTimer(remaining);
    }
  });
  bubble.onGone(() => close());

  function stopGoneWatch() {
    if (goneWatch) win.clearInterval(goneWatch);
    goneWatch = 0;
  }

  /** Shows `view`; `ms` 0 keeps it until something voids it. */
  function show(view: BubbleView, anchor: Element | undefined, ms: number) {
    stopGoneWatch();
    bubble.show(view, anchor);
    // Placing it found the box gone, and that closed it.
    if (!bubble.shown()) return;
    startTimer(ms);
    if (ms === 0 && anchor) {
      // Nothing else would notice a box removed while the page stays still.
      goneWatch = win.setInterval(() => {
        if (!anchor.isConnected) close();
      }, GONE_CHECK_MS);
    }
  }

  // ---- Voiding ------------------------------------------------------------------------

  /** Ends the request, if any, and puts `aria-busy` back. */
  function settleRequest(current: Session) {
    current.request?.cancel();
    current.request = undefined;
    if (current.busy !== undefined) {
      if (current.busy === null) current.element.removeAttribute('aria-busy');
      else current.element.setAttribute('aria-busy', current.busy);
      current.busy = undefined;
    }
  }

  /** Every way out: the request cancelled, the bubble gone silently, the listeners removed. */
  function close() {
    serial += 1;
    starting = undefined;
    stopTimer();
    stopGoneWatch();
    remaining = 0;
    // A hidden capsule may never see the pointer leave: the next bubble counts down again.
    hovering = false;
    if (session) settleRequest(session);
    session = undefined;
    bubble.hide();
    unlisten();
  }

  /** In flight for a cancel: starting, waiting for the answer, or writing it. */
  const inFlight = () => starting || !!session?.request || !!session?.writing;

  /** Whether the focus is somewhere else in this page (not in `element`, not on the bubble). */
  function focusElsewhere(element: Element): boolean {
    // Another app or window has it: carry on when it comes back.
    if (!doc.hasFocus()) return false;
    const now = deepActiveElement(doc);
    return !now || !(element.contains(now) || bubble.isHost(now));
  }

  /** Whether `event` happened inside `element` (through open shadow roots too). */
  function inside(event: Event, element: Element): boolean {
    const path = event.composedPath?.() ?? [];
    if (path.length > 0) return path.includes(element);
    return element.contains(event.target as Node | null);
  }

  function onBeforeInput(event: Event) {
    // execCommand sends none, and an editor's own are untrusted: during our own write (whose
    // input events are ignored) this is the user.
    const current = session;
    if (!current || own?.element !== current.element || !trusted(event)) return;
    if (inside(event, current.element)) current.touched = true;
  }

  function onInput(event: Event) {
    const current = session;
    if (!current || !inside(event, current.element)) return;
    if (own?.element === current.element) return;
    // Composing text counts as well: the box is no longer what was sent.
    generations.set(current.element, generation(current.element) + 1);
    close();
  }

  function onComposition(event: Event) {
    if (session && inside(event, session.element)) close();
  }

  function onFocusOut(event: Event) {
    const current = session;
    if (!current) return;
    if (!inside(event, current.element) && !bubble.isHost(event.target)) return;
    // To the bubble (a key press moved it there): not leaving.
    if (bubble.isHost((event as FocusEvent).relatedTarget)) return;
    // Judged once the focus has landed.
    win.setTimeout(() => {
      if (session === current && focusElsewhere(current.element)) close();
    }, 0);
  }

  /** Ends the watch for the Escape key being let go, if any. */
  let unguard = () => {};

  function onKey(event: KeyboardEvent) {
    // Escape cancels a request in flight (or its write-back); otherwise it is the page's. One
    // press, one layer: the page must not close its dialog, and the box in it, as well.
    if (event.key !== 'Escape' || event.isComposing || !inFlight()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    unguard();
    unguard = swallowKey(win, event.code || event.key);
    close();
  }

  function onVisibility() {
    if (doc.visibilityState === 'hidden') close();
  }

  const LISTENERS: [string, (event: never) => void][] = [
    ['beforeinput', onBeforeInput],
    ['input', onInput],
    ['compositionstart', onComposition],
    ['compositionupdate', onComposition],
    ['compositionend', onComposition],
    ['focusout', onFocusOut],
    ['keydown', onKey],
    ['visibilitychange', onVisibility],
  ];

  function listen() {
    if (listening) return;
    listening = true;
    // The window's capture phase comes first: a dialog may have taken the document's already.
    for (const [type, handler] of LISTENERS) {
      win.addEventListener(type, handler as EventListener, true);
    }
    unwatch = deps.watchConfig(() => close());
  }

  function unlisten() {
    if (!listening) return;
    listening = false;
    for (const [type, handler] of LISTENERS) {
      win.removeEventListener(type, handler as EventListener, true);
    }
    unwatch?.();
    unwatch = undefined;
  }

  // ---- Starting ------------------------------------------------------------------------

  function refuse(reason: Refusal, anchor: Element | undefined, mode: InputMode) {
    close();
    const limit = new Intl.NumberFormat(uiLocale()).format(MAX_INPUT_LENGTH);
    const text =
      reason !== 'tooLong'
        ? message(REFUSALS[reason])
        : mode === 'polish'
          ? message('input.polishTooLong', limit)
          : message('input.tooLong', limit);
    show({ icon: 'off', text }, anchor, NOTICE_MS);
  }

  /** Polishing with a machine translation engine (M4-E2, section 2). */
  const needsAi = (anchor: Element) => needsSettings(anchor, message('input.polishNeedsAi'));

  /** Retrying would only fail again: the way out is in the settings. */
  function needsSettings(anchor: Element, text: string) {
    show(
      {
        icon: 'info',
        text,
        button: {
          label: message('input.openSettings'),
          run: (event) => {
            if (!trusted(event)) return;
            close();
            deps.openSettings();
          },
        },
      },
      anchor,
      FAILED_MS,
    );
  }

  async function start(mode: InputMode, { frameId, target }: InputArgs) {
    // A notice counting down (or a gone check) must not close this start while it reads the config.
    stopTimer();
    stopGoneWatch();
    const id = ++serial;
    starting = mode;
    let config: ConfigV1 | undefined;
    try {
      config = await deps.getConfig();
    } catch {
      // Unreadable: the default target (and the background judges the engine).
    }
    if (id !== serial || disposed) return;
    starting = undefined;
    // The focus moved on meanwhile: what has it now is not the box that was meant. `close`, as
    // the timer of a bubble still showing was stopped above.
    if (deepActiveElement(doc) !== target) {
      close();
      return;
    }
    // From here on, one synchronous block: the text, its edit count and the listeners are
    // taken together (section 5).
    const found = findTarget(doc, frameId);
    // Machine translation cannot polish: said before anything is sent (the background would
    // refuse it anyway, `config/polish-needs-ai`).
    if (mode === 'polish' && found.ok && config && !takesApiKey(config.translation.engine)) {
      close();
      needsAi(found.element);
      return;
    }
    begin(found, config?.language.inputTarget ?? 'en', mode);
  }

  function begin(found: Inspection, target: LanguageCode, mode: InputMode) {
    if (!found.ok) {
      refuse(found.reason, found.anchor, mode);
      return;
    }
    close();
    const { element } = found;
    const rich = found.kind === 'rich';
    const current: Session = {
      mode,
      element,
      rich,
      source: found.text,
      // biome-ignore lint/performance/useDomNodeTextContent: the line breaks between paragraphs count
      original: rich ? element.innerText : (element as HTMLInputElement).value,
      generation: generation(element),
      target,
      busy: element.getAttribute('aria-busy'),
    };
    session = current;
    listen();
    element.setAttribute('aria-busy', 'true');
    show(
      {
        icon: 'spin',
        text: message(COPY[mode].busy),
        button: { label: message('input.cancel'), run: () => close() },
      },
      element,
      0,
    );
    send(current);
  }

  function send(current: Session) {
    // One item takes the plain-text prompt (line breaks kept); the increments are ignored. A
    // polish has no target (never put in its prompt) and needs no `force`: the background never
    // skips a polish as already in the target language.
    const payload: TranslateRequest = {
      items: [{ id: 'i', text: current.source }],
      source: 'auto',
      ...(current.mode === 'polish' ? { task: 'polish' } : { target: current.target }),
      stream: true,
      noCache: true,
    };
    let finished = false;
    let retried = false;
    const go = () => {
      const request = port.request(payload, (chunk) => {
        if (finished || session !== current) return;
        if ('error' in chunk) {
          finished = true;
          failed(current, chunk.error);
        } else if ('disposition' in chunk) {
          finished = true;
          void result(current, chunk.text, chunk.disposition);
        }
      });
      current.request = request;
      void request.outcome.then((outcome) => {
        if (finished || session !== current || outcome.status === 'cancelled') return;
        if (outcome.status === 'error') {
          const { error } = outcome;
          if (error.code === 'network/port-disconnected' && !retried) {
            // The service worker restarted: reconnect and send once more.
            retried = true;
            go();
            return;
          }
          finished = true;
          failed(
            current,
            error.code === 'internal/context-invalidated'
              ? appError('network', 'network/page-unreachable', 'Extension context invalidated')
              : error,
          );
          return;
        }
        // Done without a final chunk: nothing to write, which is a failure.
        finished = true;
        failed(current, appError('validation', 'validation/bad-response', 'No final chunk'));
      });
    };
    go();
  }

  // ---- Results -------------------------------------------------------------------------

  function failed(current: Session, error: AppError) {
    settleRequest(current);
    if (error.code === 'config/polish-needs-ai') {
      needsAi(current.element);
      return;
    }
    // The on-device engine: a missing language pack, or a language or browser without one.
    if (LOCAL_GAPS.includes(error.code)) {
      needsSettings(current.element, errorText(error));
      return;
    }
    show(
      {
        icon: 'fail',
        // Always some copy: the background's reason, or the generic one.
        text: errorText(error),
        button: { label: message('input.retry'), run: (event) => retry(current, event) },
      },
      current.element,
      FAILED_MS,
    );
  }

  function retry(current: Session, event: Event) {
    if (!trusted(event) || session !== current) return;
    // The box as it is now, not the text sent last time; in the same mode.
    begin(inspect(current.element), current.target, current.mode);
  }

  /**
   * Shown with "Copy translation" ("Copy result") until something voids it; for `ms` only when
   * the focus is already elsewhere (no focusout would ever void it).
   */
  function cannotWrite(current: Session, icon: BubbleView['icon'], text: string, ms = 0) {
    show(
      {
        icon,
        text,
        button: { label: message(COPY[current.mode].copy), run: (event) => copy(current, event) },
      },
      current.element,
      ms,
    );
  }

  async function result(current: Session, text: string, disposition: TranslateDisposition) {
    settleRequest(current);
    const { element } = current;
    // The box changed under the request (no event told us, or the page replaced it).
    if (
      !element.isConnected ||
      generation(element) !== current.generation ||
      readText(element) !== current.source ||
      // Left without a focusout reaching us: never write there, nor take the focus back.
      focusElsewhere(element)
    ) {
      close();
      return;
    }
    const polish = current.mode === 'polish';
    // A polish is never skipped as the same language; one that only moved spaces or line
    // breaks reads the same too.
    if (disposition === 'same-language' || sameText(text, current.source)) {
      show(
        polish
          ? { icon: 'fine', text: message('input.polishSame') }
          : { icon: 'info', text: message('input.same', languageName(current.target)) },
        element,
        NOTICE_MS,
      );
      return;
    }
    current.translation = text;
    // A polish in another writing system is a translation nobody asked for (M4-E2, section 4).
    if (polish && changedScript(current.source, text)) {
      cannotWrite(current, 'partial', message('input.languageChanged'));
      return;
    }
    const length = weightedLength(current.source);
    // A cut-off result would replace the whole draft (section 3, length check).
    if (length >= RATIO_FLOOR && weightedLength(text) * 3 < length) {
      cannotWrite(current, 'blocked', message(COPY[current.mode].truncated));
      return;
    }
    const outcome = await write(current, text, true);
    if (!adopt(current, outcome)) return;
    // The focus is already elsewhere (cancelled by clicking into another box): no focusout will
    // come to void the bubble, so it goes by itself.
    const ms = focusElsewhere(element) ? FAILED_MS : 0;
    switch (outcome.status) {
      case 'done':
        current.written = { text: readText(element), via: outcome.via };
        showDone(current, false);
        break;
      case 'partial':
        // A native box is put back as it was, so a half translation is never left there.
        if (await revert(current, current.original, outcome.after)) {
          if (session === current) cannotWrite(current, 'blocked', message('input.rejected'), ms);
        } else if (session === current) {
          cannotWrite(current, 'partial', message('input.partial', undoKey), ms);
        }
        break;
      case 'rich':
        cannotWrite(current, 'blocked', message('input.rich'), ms);
        break;
      default:
        cannotWrite(current, 'blocked', message('input.rejected'), ms);
    }
  }

  /** Runs `body` with our own-write mark set, so the listeners do not take it for the user. */
  async function asOwn<T>(element: Element, body: () => Promise<T>): Promise<T> {
    const mine = ++token;
    own = { element, token: mine };
    try {
      return await body();
    } finally {
      if (own?.token === mine) own = undefined;
    }
  }

  /** Writes `text`; a cancel (the session closed) stops it before the next way. */
  async function write(current: Session, text: string, translation: boolean) {
    const alive = () => session === current;
    current.writing = true;
    try {
      return await asOwn(current.element, () =>
        translation
          ? writeBack(current.element, current.rich, text, writer, alive)
          : writeText(current.element, current.rich, text, writer, alive),
      );
    } finally {
      current.writing = false;
    }
  }

  /**
   * Whether the outcome is still to be shown. Cancelled while writing: silent if nothing was
   * written; once the box changed, the session is taken back so the change is reported.
   */
  function adopt(current: Session, outcome: WriteOutcome): boolean {
    if (outcome.status === 'cancelled') return false;
    if (session === current) return true;
    if (disposed || session || (outcome.status !== 'done' && outcome.status !== 'partial')) {
      return false;
    }
    session = current;
    listen();
    return true;
  }

  /**
   * Puts a native box back to `back` after a half write, with the setter only: undo would take
   * the top of the history, which may be the user's own typing, and focus the box. Left alone:
   * rich hosts (their editor owns the history) and a box that changed since the way wrote
   * (`after`: someone typed). True once it reads `back`.
   */
  async function revert(current: Session, back: string, after: string): Promise<boolean> {
    const { element } = current;
    if (current.rich || !sameText(readText(element), after)) return false;
    const isBack = () => sameText(readText(element), back);
    current.writing = true;
    try {
      await asOwn(element, async () => {
        try {
          // Cancelled or disposed meanwhile: nothing more is written.
          if (session !== current || disposed) return;
          writer.setValue(element, back);
          await writer.settle(element, isBack);
        } catch {
          // Judged by what the box reads.
        }
      });
    } finally {
      current.writing = false;
    }
    return isBack();
  }

  function showDone(current: Session, changed: boolean) {
    // Slate and Draft.js take ⌘Z for their own undo history, which never saw this write.
    const exec =
      current.written?.via === 'exec' &&
      !current.element.closest('[data-slate-editor],.DraftEditor-root');
    show(
      {
        icon: 'ok',
        text: changed ? message('input.changed', undoKey) : message(COPY[current.mode].done),
        // Only the browser's undo history knows the old text.
        hint: exec && !changed ? message('input.undoHint', undoKey) : undefined,
        button: {
          label: message('input.restore'),
          disabled: changed,
          run: (event) => void restore(current, event),
        },
      },
      current.element,
      DONE_MS,
    );
  }

  // ---- Restore and copy ------------------------------------------------------------------

  async function restore(current: Session, event: Event) {
    const written = current.written;
    if (!trusted(event) || session !== current || !written) return;
    const { element } = current;
    if (!sameText(readText(element), written.text)) {
      // Edited since (without an input event): the old text could overwrite the new.
      showDone(current, true);
      return;
    }
    stopTimer();
    // Not in a box that became read-only: the undo history is the whole page's, so it may take
    // back an edit in another box.
    if (written.via === 'exec' && isWritable(element)) {
      current.touched = false;
      // The undo history brings the formatting back too.
      await asOwn(element, async () => {
        try {
          writer.undo(element);
          await writer.settle(element, () => sameText(readText(element), current.original));
        } catch {
          // Judged below by what the box reads.
        }
      });
      if (session !== current) return;
      if (sameText(readText(element), current.original)) {
        close();
        return;
      }
      if (current.touched) {
        // Typed while the undo was showing: the original would overwrite it.
        showDone(current, true);
        return;
      }
    }
    const outcome = await write(current, current.original, false);
    if (!adopt(current, outcome)) return;
    if (outcome.status === 'done') {
      close();
      return;
    }
    const ms = focusElsewhere(element) ? FAILED_MS : 0;
    // Half restored: a native box goes back to the translation it showed.
    const partial =
      outcome.status === 'partial' && !(await revert(current, written.text, outcome.after));
    if (session !== current) return;
    show(
      {
        icon: partial ? 'partial' : 'blocked',
        text: partial ? message('input.partial', undoKey) : message('input.rejected'),
      },
      element,
      ms,
    );
  }

  async function copy(current: Session, event: Event) {
    const text = current.translation;
    if (!trusted(event) || session !== current || text === undefined) return;
    let copied = false;
    try {
      await writeClipboard(text);
      copied = true;
    } catch {
      // Refused by the page's Permissions-Policy: a textarea of our own, then the box again.
      copied = bubble.copyFallback(text);
      if (session === current) current.element.focus({ preventScroll: true });
    }
    if (copied && session === current) bubble.relabel(message('input.copied'));
  }

  /**
   * Pressed again while a request (or its write-back) is in flight: that is "Cancel". The other
   * mode while still waiting for the answer cancels and starts over in that mode; while writing
   * it only cancels (the box may hold half a text). Once done, the other mode starts on the box
   * as it is now (M4-E2, section 5).
   */
  function trigger(mode: InputMode, args: InputArgs) {
    if (disposed) return;
    // Any write of ours still running (one cancelled meanwhile, a restore's undo) counts too.
    if (inFlight() || own) {
      const again = !!own || !!session?.writing || (starting ?? session?.mode) === mode;
      close();
      if (again) return;
    }
    void start(mode, args);
  }

  return {
    translate(args) {
      trigger('translate', args);
    },
    polish(args) {
      trigger('polish', args);
    },
    dispose() {
      if (disposed) return;
      close();
      disposed = true;
      unguard();
      bubble.dispose();
      port.dispose();
    },
  };
}
