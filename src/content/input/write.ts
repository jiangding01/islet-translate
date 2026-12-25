import { type Field, hasRichContent, isWritable, readText, sameText } from './target';

// Writing the translation into the text box (docs/plans/m4e1-input-translate.md, section 4).
// Every way of writing is tried after the whole content is selected, and judged by what the
// box reads afterwards: the expected text is success; the text from before means the way did
// nothing, so the next one is tried; anything else (half written, cut by `maxlength`, edited
// away by the editor) stops at once, so a second way never writes on top of the first. A
// cancel (`alive()` false) stops before the next way, or before a way that waits for the
// selection writes; a way that already changed the box is still judged. The DOM side
// (execCommand, selections, synthetic events) is injected: test DOMs fake it.

/** `exec`: execCommand('insertText'), in the browser's undo history. */
export type WriteVia = 'exec' | 'setter' | 'beforeinput';

export type WriteOutcome =
  | { status: 'done'; via: WriteVia }
  /**
   * Changed by `via`, but not into the expected text: stopped there. `after`: what the box read
   * the moment the way had written (before waiting for it to show), so a later change is
   * someone else's.
   */
  | { status: 'partial'; via: WriteVia; after: string }
  /** Cancelled before any way changed anything. */
  | { status: 'cancelled' }
  /** No way changed anything, or the box stopped taking edits before one could. */
  | { status: 'rejected' }
  /** Not written: replacing the whole box would drop links, images, mentions or quotes. */
  | { status: 'rich' };

export interface WriteStep {
  via: WriteVia;
  /** Writes nothing once `alive()` is false (checked after any wait inside the step). */
  run(alive: () => boolean): void | Promise<void>;
}

export interface WriteEnv {
  /** The ways of writing `text` into `field`, in order (section 4's table). */
  steps(field: Field, rich: boolean, text: string): WriteStep[];
  /** Waits a frame, then up to SETTLE_MS; a change that makes `done()` true ends it early. */
  settle(field: Field, done: () => boolean): Promise<void>;
  /** execCommand('undo') in `field`. */
  undo(field: Field): void;
  /** The native `value` setter plus `input` / `change` (native controls only). */
  setValue(field: Field, text: string): void;
}

/** How long a way of writing may take to show in the box. */
export const SETTLE_MS = 300;
/** How long an editor may take to take up the new selection (`selectionchange`). */
export const SELECTION_MS = 120;

/** What the box should read once `text` is written: a one-line input gets no line breaks. */
export function expectedText(field: Field, text: string): string {
  return field.nodeName === 'INPUT' ? text.replace(/\r?\n/g, ' ') : text;
}

/** Writes `text` with each way in turn (see the top of this file); never throws. */
export async function writeText(
  field: Field,
  rich: boolean,
  text: string,
  env: WriteEnv,
  alive: () => boolean = () => true,
): Promise<WriteOutcome> {
  const expected = expectedText(field, text);
  const done = () => sameText(readText(field), expected);
  for (const step of env.steps(field, rich, expected)) {
    // Every way before this one changed nothing: a cancel leaves the box untouched.
    if (!alive()) return { status: 'cancelled' };
    // The native setter would write into a read-only box all the same.
    if (!isWritable(field)) return { status: 'rejected' };
    const before = readText(field);
    try {
      // A way may wait for the editor before it writes: asked again then.
      await step.run(() => alive() && isWritable(field));
    } catch {
      // A way the page or the browser refused: judged by what the box reads, like any other.
    }
    const after = readText(field);
    await env.settle(field, done);
    // A write that happened is reported, cancelled or not: it is never swallowed.
    if (done()) return { status: 'done', via: step.via };
    if (!sameText(readText(field), before)) return { status: 'partial', via: step.via, after };
  }
  return alive() ? { status: 'rejected' } : { status: 'cancelled' };
}

/** The translation's write-back: refused up front for boxes with rich content. */
export function writeBack(
  field: Field,
  rich: boolean,
  text: string,
  env: WriteEnv,
  alive?: () => boolean,
): Promise<WriteOutcome> {
  if (rich && hasRichContent(field)) return Promise.resolve({ status: 'rich' });
  return writeText(field, rich, text, env, alive);
}

/** The real DOM: execCommand first, then the native setter or a synthetic `beforeinput`. */
export function createWriteEnv(win: Window): WriteEnv {
  const doc = win.document;
  // The page window's constructors (the content script's world has its own globals).
  const W = win as Window & typeof globalThis;
  const nextFrame = () =>
    new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));

  const focus = (field: Field) => {
    if (doc.activeElement !== field) field.focus({ preventScroll: true });
  };

  /** The whole of a contenteditable host, selected; resolves once the editor has seen it. */
  function selectHost(field: Field): Promise<void> {
    focus(field);
    const range = doc.createRange();
    range.selectNodeContents(field);
    const selection = win.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return new Promise((resolve) => {
      const end = () => {
        doc.removeEventListener('selectionchange', end);
        win.clearTimeout(timer);
        resolve();
      };
      const timer = win.setTimeout(end, SELECTION_MS);
      doc.addEventListener('selectionchange', end);
    });
  }

  const insert = (text: string) => {
    doc.execCommand('insertText', false, text);
  };

  /** The `value` setter on the prototype chain: React and Vue track the instance's own. */
  function setValue(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
    for (let proto = Object.getPrototypeOf(field); proto; proto = Object.getPrototypeOf(proto)) {
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (!setter) continue;
      setter.call(field, text);
      field.dispatchEvent(new W.Event('input', { bubbles: true }));
      field.dispatchEvent(new W.Event('change', { bubbles: true }));
      return;
    }
  }

  /** For editors that act on `beforeinput` only: a replacement of the whole selected host. */
  function replaceEvent(field: Field, text: string) {
    const data = new W.DataTransfer();
    data.setData('text/plain', text);
    const range = new W.StaticRange({
      startContainer: field,
      startOffset: 0,
      endContainer: field,
      endOffset: field.childNodes.length,
    });
    field.dispatchEvent(
      new W.InputEvent('beforeinput', {
        inputType: 'insertReplacementText',
        dataTransfer: data,
        targetRanges: [range],
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }

  return {
    steps(field, rich, text) {
      if (rich) {
        return [
          {
            via: 'exec',
            run: async (alive) => {
              await selectHost(field);
              // Cancelled while the editor took up the selection: nothing is written.
              if (alive()) insert(text);
            },
          },
          {
            via: 'beforeinput',
            run: async (alive) => {
              await selectHost(field);
              if (alive()) replaceEvent(field, text);
            },
          },
        ];
      }
      const control = field as HTMLInputElement | HTMLTextAreaElement;
      return [
        {
          via: 'exec',
          run: () => {
            focus(control);
            control.select();
            insert(text);
          },
        },
        { via: 'setter', run: () => setValue(control, text) },
      ];
    },
    async settle(field, done) {
      await nextFrame();
      if (done()) return;
      await new Promise<void>((resolve) => {
        const Observer = (win as Window & { MutationObserver?: typeof MutationObserver })
          .MutationObserver;
        const end = () => {
          observer?.disconnect();
          field.removeEventListener('input', check, true);
          win.clearTimeout(timer);
          resolve();
        };
        // The editor may still be rendering its model: look again one frame after a change.
        const check = () => {
          void nextFrame().then(() => {
            if (done()) end();
          });
        };
        const timer = win.setTimeout(end, SETTLE_MS);
        const observer = Observer ? new Observer(check) : undefined;
        observer?.observe(field, { childList: true, characterData: true, subtree: true });
        field.addEventListener('input', check, true);
      });
    },
    undo(field) {
      focus(field);
      doc.execCommand('undo');
    },
    setValue(field, text) {
      if (field.nodeName === 'INPUT' || field.nodeName === 'TEXTAREA') {
        setValue(field as HTMLInputElement | HTMLTextAreaElement, text);
      }
    },
  };
}
