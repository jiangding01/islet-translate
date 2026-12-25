import { isAppError } from '@/lib/errors';
import type { GlossaryDraft } from '@/lib/glossary/types';
import type { LanguageCode } from '@/lib/languages';
import { errorText } from '../error-text';
import { message } from '../i18n';
import { swallowKey } from '../swallow-key';

// The card's term form (docs/plans/selection-glossary.md): its elements, what the keys mean in
// it, and one save at a time. Where the card sits, Escape, and the page's focus and selection
// are the card's business (card.ts). While saving nothing is `disabled`, which would drop the
// focus onto the page: the fields are read-only and the rest ignores what it is asked.

/** `GLOSSARY_LIMITS` (lib/glossary/types.ts, which content scripts do not import). */
export const MAX_TERM_LENGTH = 200;

/** Refused for what the glossary already holds: the way to the settings page goes along. */
const IN_SETTINGS = ['config/glossary-duplicate', 'config/glossary-limit'];

/**
 * Everything the form says. Read along with the card's own copy, not when the form opens: once
 * the extension is reloaded under the page there is none left, and the form would be blank.
 */
export const termFormCopy = () => ({
  title: message('options.glossary.addTitle'),
  source: message('options.glossary.source'),
  target: message('options.glossary.target'),
  keep: message('options.glossary.targetPlaceholder'),
  caseSensitive: message('options.glossary.caseSensitive'),
  cancel: message('options.glossary.cancel'),
  save: message('options.glossary.save'),
  settings: message('card.openSettings'),
  unreachable: message('errors.network.pageUnreachable'),
});

export interface TermFormOptions {
  win: Window;
  /** The card's element factory. */
  node<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs?: Record<string, string>,
    ...children: (Node | string)[]
  ): HTMLElementTagNameMap[K];
  /** Whether an event came from the user. */
  trusted(event: Event): boolean;
  copy: ReturnType<typeof termFormCopy>;
  source: string;
  /** The target language the term is for, whatever the settings become meanwhile. */
  lang: LanguageCode;
  /** The languages as the card shows them now, at the end of the header. */
  direction: Node;
  addTerm(entry: GlossaryDraft): Promise<void>;
  openSettings(): void;
  onSaved(): void;
  onCancel(): void;
  /** The error came or went: the form is taller or shorter. */
  onResize(): void;
}

export interface TermForm {
  element: HTMLElement;
  header: HTMLElement;
  /** The part that scrolls when the viewport is shorter than the form. */
  fields: HTMLElement;
  saving(): boolean;
  /** Puts the caret in the translation, the one thing left to fill in. */
  focus(): void;
  /** The form is going away: the answer to a save under way is dropped. */
  end(): void;
}

export function createTermForm(options: TermFormOptions): TermForm {
  const { win, node, trusted, copy } = options;
  let busy = false;
  let ended = false;
  let alert: HTMLElement | undefined;
  let settings: HTMLElement | undefined;

  const field = (id: string, attrs: Record<string, string> = {}) =>
    node('input', {
      id,
      class: 'fi',
      type: 'text',
      maxlength: String(MAX_TERM_LENGTH),
      autocomplete: 'off',
      spellcheck: 'false',
      ...attrs,
    });
  const source = field('s');
  source.value = options.source;
  const target = field('g', { placeholder: copy.keep });
  const caseSensitive = node('input', { type: 'checkbox' });
  const cancel = node('button', { type: 'button', class: 'bt' }, copy.cancel);
  const save = node('button', { type: 'button', class: 'bt ba' }, copy.save);
  const header = node(
    'div',
    { class: 'hd' },
    node('b', { id: 't' }, copy.title),
    node('span', { class: 'dg' }),
    options.direction,
  );
  const fields = node(
    'div',
    { class: 'fm' },
    node('label', { for: 's' }, copy.source),
    source,
    node('label', { for: 'g' }, copy.target),
    target,
    node('label', { class: 'ck' }, caseSensitive, copy.caseSensitive),
  );
  const element = node(
    'div',
    { class: 'fo' },
    header,
    fields,
    node('div', { class: 'ff' }, cancel, save),
  );

  function sync() {
    source.readOnly = busy;
    target.readOnly = busy;
    for (const control of element.querySelectorAll('button,[type="checkbox"]')) {
      const off = busy || (control === save && !source.value.trim());
      control.setAttribute('aria-disabled', String(off));
    }
  }

  /** Shows why the save failed, in place of the last reason; no words: takes it away. */
  function explain(words = '', inSettings = false) {
    // The focus would fall onto the page along with the button that has it.
    if (settings && (element.getRootNode() as ShadowRoot).activeElement === settings) focus();
    alert?.remove();
    alert = undefined;
    settings = undefined;
    if (words) {
      alert = node(
        'div',
        { class: 'er', role: 'alert' },
        node('span', { class: 'ed', 'aria-hidden': 'true' }),
        node('span', {}, words),
      );
      if (inSettings) {
        settings = node('button', { type: 'button', class: 'lk' }, copy.settings);
        alert.append(settings);
      }
      fields.append(alert);
    }
    sync();
    options.onResize();
  }

  async function submit() {
    const term = source.value.trim();
    if (!term) return;
    const translation = target.value.trim();
    busy = true;
    sync();
    try {
      await options.addTerm({
        source: term,
        target: translation,
        // Kept as it is: in every language, as from the settings page.
        lang: translation && options.lang,
        caseSensitive: caseSensitive.checked,
      });
    } catch (error) {
      if (ended) return;
      busy = false;
      // The background's refusals come with their words; anything else never got there.
      if (isAppError(error)) explain(errorText(error), IN_SETTINGS.includes(error.code));
      else explain(copy.unreachable);
      return;
    }
    if (!ended) options.onSaved();
  }

  /** What a click on `control`, or Enter in it, does. */
  function run(control: EventTarget | null) {
    if (busy) return;
    if (control === cancel) options.onCancel();
    else if (control && control === settings) options.openSettings();
    else void submit();
  }

  element.addEventListener('input', () => {
    if (alert) explain();
    else sync();
  });
  element.addEventListener('click', (event) => {
    if (busy) event.preventDefault();
    else if (trusted(event) && (event.target as Element).nodeName === 'BUTTON') run(event.target);
  });
  element.addEventListener('keydown', (event) => {
    // Confirming an input method's word is no save.
    if (!trusted(event) || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab') {
      const [last, first] = event.shiftKey ? [source, save] : [save, source];
      if (event.target !== last) return;
      event.preventDefault();
      first.focus();
    } else if (event.key === 'Enter') {
      // Not the button's own click: the rest of this key press must not reach the page, where
      // the focus is by then.
      event.preventDefault();
      if (event.repeat) return;
      swallowKey(win, event.code || event.key);
      run(event.target);
    }
  });

  function focus() {
    target.focus({ preventScroll: true });
  }

  sync();
  return {
    element,
    header,
    fields,
    saving: () => busy,
    focus,
    end() {
      ended = true;
    },
  };
}
