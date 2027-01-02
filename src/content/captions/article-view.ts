import { errorText } from '../error-text';
import { message } from '../i18n';
import type { ArticlePart, ArticleSentence } from './article';
import { formatTime } from './format-time';
import type { Sentence } from './sentences';
import { isTight } from './text';

// The text of the article in the transcript's panel (docs/plans/subtitle-article-pr2.md): the
// paragraphs there are, each sentence a way back into the video. Shows what it is given;
// everything from the page or the engine is put in as text, never as markup.

export interface ArticleText {
  sentences: readonly Sentence[];
  parts: readonly ArticlePart[];
  /** Language tags, of the originals and of the translations. */
  lang: string;
  target: string;
  /** The sentence being spoken. */
  current?: number;
}

export interface ArticleView {
  element: HTMLElement;
  /** Without anything, it is emptied. */
  update(text: ArticleText | undefined): void;
  /** Goes to the sentence being spoken, if it is there. */
  reveal(): void;
  /** Takes the focus, if there is anything to have it. */
  focus(): boolean;
  /** Whether the key was for moving among the paragraphs. */
  onKey(key: string): boolean;
}

export interface ArticleViewEvents {
  onJump(index: number): void;
  onRetry(block: number): void;
  /** Whether some of the text is selected: about to be copied, perhaps. */
  isSelected(): boolean;
}

export function createArticleView(doc: Document, events: ArticleViewEvents): ArticleView {
  const element = doc.createElement('div');
  element.className = 't';
  let shown: readonly Sentence[] | undefined;
  let parts: readonly ArticlePart[] = [];
  /** One for each part, with what is in it. */
  let boxes: { element: HTMLElement; part: ArticlePart }[] = [];
  /** Where each sentence is, by its place in the transcript. */
  const spans = new Map<number, HTMLElement>();
  let marked: HTMLElement | undefined;
  /** What has to wait until nothing is selected any more. */
  let held: ArticleText | undefined;

  const buttons = () => [...element.querySelectorAll<HTMLButtonElement>('.m')];
  const focused = () => (element.getRootNode() as ShadowRoot).activeElement as HTMLElement | null;

  element.addEventListener('click', (event) => {
    const target = event.target as Element;
    const retry = target.closest<HTMLElement>('[data-retry]');
    if (retry) return events.onRetry(Number(retry.dataset.retry));
    const sentence = target.closest<HTMLElement>('[data-i]');
    if (!sentence) return;
    // The end of a selection is a click, too, but not one on the time.
    if (events.isSelected() && !target.closest('.m')) return;
    events.onJump(Number(sentence.dataset.i));
  });

  const onSelection = () => {
    if (held && !events.isSelected()) update(held);
  };

  function make(tag: string, name: string, text: string) {
    const made = doc.createElement(tag);
    made.className = name;
    made.textContent = text;
    return made;
  }

  const keyOf = (part: ArticlePart) =>
    'sentences' in part ? (part.sentences[0]?.index ?? 0) : -1 - part.block;

  /** Whether `part` is what is there, or begins with it: nothing of it has to go. */
  function goesOn(was: ArticlePart, part: ArticlePart): boolean {
    if ('sentences' in was && 'sentences' in part) {
      return was.sentences.every((sentence, at) => {
        const now = part.sentences[at];
        return (
          now?.index === sentence.index &&
          now.text === sentence.text &&
          now.missing === sentence.missing
        );
      });
    }
    // All there is to change is the words of the line.
    return keyOf(was) === keyOf(part);
  }

  function makeParagraph(first: ArticleSentence, { sentences }: ArticleText) {
    const button = make(
      'button',
      'm',
      formatTime(sentences[first.index]?.start ?? 0),
    ) as HTMLButtonElement;
    button.type = 'button';
    button.tabIndex = -1;
    button.dataset.i = String(first.index);
    const body = doc.createElement('p');
    body.dir = 'auto';
    return [button, body];
  }

  function makeGap(block: number) {
    const line = make('div', 'q', '');
    const retry = make('button', '', message('captions.retry')) as HTMLButtonElement;
    retry.type = 'button';
    retry.dataset.retry = String(block);
    line.append(make('span', '', ''), retry);
    return line;
  }

  /** Writes `part` where `was` stands, if anything does: what stays the same is not touched. */
  function fill(
    into: HTMLElement,
    was: ArticlePart | undefined,
    part: ArticlePart,
    text: ArticleText,
  ) {
    if (!('sentences' in part)) {
      if (!was) into.append(makeGap(part.block));
      const why = part.problem ? ` · ${errorText(part.problem)}` : '';
      const words = into.querySelector('.q span') as HTMLElement;
      words.textContent = message('captions.articleMissing', String(part.missing)) + why;
      return;
    }
    const [first] = part.sentences;
    if (!first) return;
    if (!was) into.append(...makeParagraph(first, text));
    const [button, body] = into.children as unknown as [HTMLElement, HTMLElement];
    button.setAttribute('aria-description', first.text);
    let from = was && 'sentences' in was ? was.sentences.length : 0;
    if (was && !goesOn(was, part)) {
      forget(into);
      body.replaceChildren();
      from = 0;
    }
    for (const sentence of part.sentences.slice(from)) {
      const before = body.lastChild?.textContent ?? '';
      if (before && !isTight(before, sentence.text)) body.append(' ');
      const span = make('span', sentence.missing ? 's u' : 's', sentence.text);
      span.lang = sentence.missing ? text.lang : text.target;
      span.dataset.i = String(sentence.index);
      spans.set(sentence.index, span);
      body.append(span);
    }
  }

  /** Its sentences are about to go; those that stand elsewhere by now stay known. */
  function forget(from: HTMLElement) {
    for (const span of from.querySelectorAll<HTMLElement>('.s')) {
      const index = Number(span.dataset.i);
      if (spans.get(index) === span) spans.delete(index);
    }
  }

  function arrange(text: ArticleText) {
    const before = focused();
    const at = before && element.contains(before) ? before : undefined;
    const stop = buttons().find((button) => button.tabIndex === 0);
    /** Should it be gone: the paragraph its sentence is in now, or the one before it. */
    const place = boxes.findIndex((box) => at && box.element.contains(at));
    const near = boxes.slice(0, Math.max(0, place)).reverse();
    const home = (gone: HTMLElement) => {
      const now = spans.get(Number(gone.dataset.i ?? -1))?.closest('p')?.previousElementSibling;
      const left = near.filter((box) => element.contains(box.element));
      return (now ??
        left.map((box) => box.element.querySelector('.m')).find(Boolean) ??
        buttons()[0]) as HTMLButtonElement | undefined;
    };

    const old = new Map(boxes.map((box) => [keyOf(box.part), box]));
    boxes = text.parts.map((part) => {
      const box = old.get(keyOf(part));
      old.delete(keyOf(part));
      const into = box?.element ?? doc.createElement('div');
      fill(into, box?.part, part, text);
      return { element: into, part };
    });
    for (const { element: gone } of old.values()) {
      forget(gone);
      gone.remove();
    }
    let next = element.firstChild;
    for (const { element: box } of boxes) {
      if (box === next) next = next.nextSibling;
      else element.insertBefore(box, next);
    }
    parts = text.parts;
    if (at && !element.contains(at)) go(home(at));
    else if (stop && !element.contains(stop)) setStop(home(stop));
  }

  function update(text: ArticleText | undefined) {
    held = undefined;
    doc.removeEventListener('selectionchange', onSelection);
    if (text?.sentences !== shown) {
      shown = text?.sentences;
      spans.clear();
      marked = undefined;
      parts = [];
      boxes = [];
      element.replaceChildren();
      element.scrollTop = 0;
    }
    if (!text) return;
    if (text.parts !== parts) {
      // More at the end takes nothing away from a selection; anything else may.
      const isMore = parts.every((part, at) => {
        const now = text.parts[at];
        return now && goesOn(part, now);
      });
      if (isMore || !events.isSelected()) arrange(text);
      else {
        held = text;
        doc.addEventListener('selectionchange', onSelection);
      }
    }
    const current = spans.get(text.current ?? -1);
    if (current !== marked) {
      marked?.removeAttribute('aria-current');
      current?.setAttribute('aria-current', 'true');
      marked = current;
    }
    // One of them is where Tab stops.
    const all = buttons();
    if (!all.some((button) => button.tabIndex === 0)) setStop(all[0]);
  }

  function setStop(button: HTMLButtonElement | null | undefined) {
    for (const other of buttons()) if (other !== button) other.tabIndex = -1;
    if (button) button.tabIndex = 0;
  }

  /** The time above the sentence being spoken. */
  const spoken = () => marked?.parentElement?.previousElementSibling as HTMLButtonElement | null;

  function go(button: HTMLButtonElement | null | undefined): boolean {
    if (!button) return false;
    setStop(button);
    button.focus({ preventScroll: true });
    return true;
  }

  return {
    element,
    update,
    reveal() {
      if (!marked || events.isSelected()) return;
      element.scrollTo({
        top: Math.max(0, marked.offsetTop - element.clientHeight / 3),
        behavior: 'instant',
      });
    },
    focus: () => go(spoken() ?? buttons().find((button) => button.tabIndex === 0)),
    onKey(key) {
      const all = buttons();
      const at = all.indexOf(focused() as HTMLButtonElement);
      if (at < 0) return false;
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[key];
      if (to === undefined) return false;
      const button = all[Math.min(all.length - 1, Math.max(0, to))];
      go(button);
      button?.scrollIntoView({ block: 'nearest' });
      return true;
    },
  };
}
