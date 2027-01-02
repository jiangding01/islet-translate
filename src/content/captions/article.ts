import {
  ARTICLE_CONTEXT_LIMITS,
  hasRepeats,
  startsParagraph,
  withoutMark,
} from '@/lib/article-text';
import type { Engine } from '@/lib/config/types';
import type { AppError } from '@/lib/errors';
import type { LanguageCode } from '@/lib/languages';
import type { PortRequest } from '@/lib/messaging/port';
import type { TranslateDone } from '@/lib/messaging/protocol';
import { type CaptionsPort, CONTENT_ERRORS, type Range } from './feed';
import type { Sentence } from './sentences';

// The captions as an article: all of them translated from first to last by an AI engine, block by
// block, once the reader says so (docs/plans/subtitle-article-pr2.md). One article serves one
// caption file, target language and engine. What was sent is paid for: stopping lets it finish.

/** A block is one request; these are the limits of an AI engine's batch. */
const MAX_BLOCK = 20;
const MAX_BLOCK_CHARS = 3000;
/** A block ends at the longest pause among its last ones. */
const CUTS = 5;
/** After a timeout: nothing of a slow answer is kept, so less is asked at a time. */
const SLOW_BATCH = 10;
const MAX_REQUESTS = 2;
const CONTEXT = ARTICLE_CONTEXT_LIMITS.maxItems;
const CONTEXT_CHARS = Math.floor(ARTICLE_CONTEXT_LIMITS.maxChars / CONTEXT);

const PAUSE_MS = 2000;
/** Sentences of a paragraph. No mark or pause ends it before the first of these... */
const MIN_PARAGRAPH = 2;
/** ...from here on it ends at the best place among the last ones... */
const MAX_PARAGRAPH = 8;
/** ...and here even in the middle of a sentence: not every language has full stops. */
const LAST_PARAGRAPH = 16;
/** The end of a sentence. The captions' own may be half of one, above all automatic ones. */
const ENDS = /[.!?…。！？؟۔।‼⁉]["'”’)\]」』«»）】》〉\s]*$/;
/** More is to come, whatever the original says. */
const GOES_ON = /[,，、;；:：،؛—]["'”’)\]」』«»）】》〉\s]*$/;

/** Requests in a row that brought nothing. */
const MAX_STRIKES = 3;
const LIMIT_WAIT_MS = 30_000;
/** Rate limits in a row without a new translation in between. */
const MAX_LIMITS = 3;

/** What the model answers for a sentence of nothing but filler. */
const FILLER = /^(?:…|\.{3})+$/;

/** `done`: every block was dealt with, if not every sentence translated. */
export type ArticleState = 'idle' | 'running' | 'waiting' | 'paused' | 'error' | 'done';

export interface ArticleSentence {
  /** Its place in the transcript. */
  index: number;
  text: string;
  /** Without a translation: the text is the original. */
  missing: boolean;
}

/** What did not come of a block, said after the last of it. */
export interface ArticleGap {
  block: number;
  /** Sentences that were asked for and did not come. */
  missing: number;
  /** Why not, when the engine said. */
  problem?: AppError;
}

/** What there is to read, from the first: a paragraph, which may go on into the next block. */
export type ArticlePart = { sentences: readonly ArticleSentence[] } | ArticleGap;

export interface ArticleOptions {
  port: CaptionsPort;
  sentences: readonly Sentence[];
  blocks: readonly Range[];
  source: LanguageCode | 'auto';
  target: LanguageCode;
  engine: Engine;
  /** Whether the captions in the video need the engine at the same time. */
  busy(): boolean;
  onChange(): void;
  /** The extension was updated or reloaded. */
  onGone(): void;
}

export interface Article {
  readonly engine: Engine;
  /** Also goes on after a stop or an error: with what has not been tried yet. */
  start(): void;
  /** Sends nothing more; what is on its way is let finish. */
  stop(): void;
  /** Asks again for the sentences of one block that did not come, whatever the state. */
  retry(block: number): void;
  state(): ArticleState;
  /** Of the sentences, how many were dealt with, in percent. */
  progress(): number;
  /** Why it stopped by itself. */
  problem(): AppError | undefined;
  /**
   * In order: what comes early waits for what is before it. The same array as long as nothing
   * in it changes.
   */
  parts(): readonly ArticlePart[];
  /** Cancels everything; late results are ignored. */
  dispose(): void;
}

type Status = 'new' | 'sent' | 'done' | 'failed';

/** What came of one request. */
interface Answer {
  block: number;
  batch: readonly number[];
  /** Asked for by the reader, block by block. */
  asked: boolean;
  /** The reader has stopped it since it was sent. */
  stopped: boolean;
  texts: ReadonlyMap<number, string>;
  errors: ReadonlyMap<number, AppError>;
}

/** The sentences to translate: sounds are not part of an article, nor are music notes (`¶¶`). */
export const isText = (sentence: Sentence | undefined) =>
  sentence !== undefined && !sentence.plain && withoutMark(sentence.text).trim() !== '';

/** Cuts the sentences into requests: the same way every time, so that none is paid for twice. */
export function toBlocks(sentences: readonly Sentence[]): Range[] {
  const all = sentences.flatMap((sentence, index) => (isText(sentence) ? [index] : []));
  const at = (place: number) => sentences[all[place] ?? -1] as Sentence;
  const blocks: Range[] = [];
  let from = 0;
  while (from < all.length) {
    let end = from;
    let chars = 0;
    while (end < all.length && end - from < MAX_BLOCK) {
      chars += at(end).text.length;
      if (end > from && chars > MAX_BLOCK_CHARS) break;
      end += 1;
    }
    if (end < all.length) {
      let longest = -1;
      for (let cut = Math.max(from + 1, end - CUTS + 1), last = end; cut <= last; cut += 1) {
        const pause = at(cut).start - at(cut - 1).end;
        if (pause < longest) continue;
        longest = pause;
        end = cut;
      }
    }
    blocks.push({ from: all[from] as number, to: all[end - 1] as number });
    from = end;
  }
  return blocks;
}

export function createArticle(options: ArticleOptions): Article {
  const { port, sentences, source, target, engine, busy, onChange, onGone } = options;
  const statuses = new Map<number, Status>();
  /** The sentences of each block. */
  const members = options.blocks.map(({ from, to }) => {
    const indexes: number[] = [];
    for (let index = from; index <= to; index += 1)
      if (isText(sentences[index])) indexes.push(index);
    for (const index of indexes) statuses.set(index, 'new');
    return indexes;
  });
  /** As the engine wrote them, mark included. */
  const translations = new Map<number, string>();
  /** Shown from now on, translated or not. */
  const seen = new Set<number>();
  /** Asked for again by the reader: goes before the others, and also while stopped. */
  const again = new Set<number>();
  /** Sentences of an answer that looked one off: asked for again once, not for ever. */
  const doubted = new Set<number>();
  const problems = new Map<number, AppError>();
  let parts: readonly ArticlePart[] = [];
  const requests = new Set<PortRequest<TranslateDone>>();

  let state: ArticleState = 'idle';
  let problem: AppError | undefined;
  let strikes = 0;
  let limits = 0;
  /** How often it was told to stop: what was sent before the last time is not asked for again. */
  let stops = 0;
  /** One request at a time from now on. */
  let careful = false;
  let slow = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const isDoubted = (batch: readonly number[]) => batch.every((index) => doubted.has(index));
  const textOf = (index: number) => (sentences[index] as Sentence).text;
  const has = (status: Status) => [...statuses.values()].includes(status);

  // ------------------------------------------------------------ what is sent

  /** The next request: of one block only. */
  function next(): { block: number; batch: number[] } | undefined {
    if (state === 'waiting') return undefined;
    for (const wanted of [
      (index: number) => again.has(index),
      (index: number) => state === 'running' && statuses.get(index) === 'new',
    ]) {
      const block = members.findIndex((indexes) => indexes.some(wanted));
      if (block < 0) continue;
      const batch = (members[block] as number[]).filter(wanted);
      return { block, batch: slow ? batch.slice(0, SLOW_BATCH) : batch };
    }
    return undefined;
  }

  function pump() {
    while (!disposed && requests.size < (careful || busy() ? 1 : MAX_REQUESTS)) {
      const wanted = next();
      if (!wanted) break;
      send(wanted.block, wanted.batch);
    }
    if (state !== 'idle' && !has('new') && !has('sent')) settle('done');
  }

  /** What was said just before, for the engine to understand the first of them. */
  function contextOf(index: number): string[] {
    const before: string[] = [];
    for (let i = index - 1; i >= 0 && before.length < CONTEXT; i -= 1) {
      if (isText(sentences[i])) before.unshift(textOf(i).slice(-CONTEXT_CHARS));
    }
    return before;
  }

  function send(block: number, batch: readonly number[]) {
    /** Asked for by the reader, who must ask once more if it fails. */
    const asked = batch.every((index) => again.has(index));
    for (const index of batch) {
      again.delete(index);
      statuses.set(index, 'sent');
    }
    problems.delete(block);
    draw();
    const texts = new Map<number, string>();
    const errors = new Map<number, AppError>();
    const before = stops;
    const request = port.request(
      {
        items: batch.map((index) => ({ id: String(index), text: textOf(index) })),
        source,
        target,
        engine,
        task: 'article',
        context: contextOf(batch[0] as number),
        ...(isDoubted(batch) && { accept: true }),
        live: true,
      },
      (chunk) => {
        const index = Number(chunk.id);
        if ('error' in chunk) errors.set(index, chunk.error);
        else if ('text' in chunk) texts.set(index, chunk.text);
      },
    );
    requests.add(request);
    void request.outcome.then((outcome) => {
      requests.delete(request);
      if (disposed) return;
      if (outcome.status === 'error') {
        for (const index of batch) if (!texts.has(index)) errors.set(index, outcome.error);
      }
      receive({ block, batch, asked, stopped: stops !== before, texts, errors });
      if (disposed) return;
      pump();
      onChange();
    });
  }

  // ------------------------------------------------------------ what comes back

  /**
   * About this block; the others may do. So may a request the engine refuses: some answer 400 to
   * words they do not like, and stopping there would hide all that comes after, every time.
   */
  const isOfText = (error: AppError) =>
    CONTENT_ERRORS.has(error.code) ||
    error.code === 'network/timeout' ||
    error.code === 'provider/bad-request';

  function receive({ block, batch, asked, stopped, texts, errors }: Answer) {
    const found = [...errors.values()];
    if (found.some(({ code }) => code === 'internal/context-invalidated')) return onGone();
    let fine = 0;
    for (const index of batch) {
      const text = texts.get(index);
      const error = errors.get(index);
      if (text !== undefined && withoutMark(text).trim()) {
        fine += 1;
        translations.set(index, text);
        statuses.set(index, 'done');
      } else if (translations.has(index)) {
        // Asked for again as doubtful: better that one than none.
        statuses.set(index, 'done');
      } else {
        // Never tried, in truth, when the engine could not be used at all.
        const tried = asked || !error || isOfText(error);
        statuses.set(index, tried ? 'failed' : 'new');
        if (!tried) continue;
        if (error) problems.set(block, error);
      }
      seen.add(index);
    }
    if (found.some(({ code }) => code === 'network/timeout')) {
      slow = true;
      careful = true;
    }
    if (fine > 0) {
      strikes = 0;
      limits = 0;
    }
    // Once all is done there is no going on to wait for: stopped since, it is taken as it is.
    if (isOff(block, batch, texts) && !(stopped && state === 'done')) {
      for (const index of batch) {
        doubted.add(index);
        if (state === 'done') again.add(index);
        else statuses.set(index, 'new');
      }
    }
    draw();

    const isStopped = state !== 'running' && state !== 'waiting';
    if (isStopped) return;
    const limit = found.find(({ kind }) => kind === 'rate-limit');
    const other = found.find(
      (error) =>
        !isOfText(error) && error.kind !== 'rate-limit' && error.code !== 'network/aborted',
    );
    if (other) return fail(other);
    if (limit) return wait(limit);
    if (fine > 0 || found.length === 0 || asked) return;
    strikes += 1;
    if (strikes < MAX_STRIKES) return;
    // The last of them counts as not tried: "try again" starts there.
    for (const index of batch) if (statuses.get(index) === 'failed') statuses.set(index, 'new');
    draw();
    fail(found[0] as AppError);
  }

  /** Every item has its text and may yet have that of its neighbor. */
  function isOff(block: number, batch: readonly number[], texts: ReadonlyMap<number, string>) {
    if (isDoubted(batch)) return false;
    const indexes = members[block] as number[];
    return hasRepeats(
      indexes.map(textOf),
      indexes.map((index) => (batch.includes(index) ? texts.get(index) : undefined)),
    );
  }

  function settle(to: ArticleState, reason?: AppError) {
    clearTimeout(timer);
    timer = undefined;
    state = to;
    problem = reason;
  }

  const fail = (error: AppError) => settle('error', error);

  function wait(error: AppError) {
    careful = true;
    // Two requests may run into the same limit.
    if (state !== 'waiting') limits += 1;
    if (limits >= MAX_LIMITS) return fail(error);
    settle('waiting');
    timer = setTimeout(
      () => {
        settle('running');
        pump();
        onChange();
      },
      Math.max(LIMIT_WAIT_MS, error.retryAfterMs ?? 0),
    );
  }

  // ------------------------------------------------------------ what there is to read

  /** Whether a paragraph may end after it: by the translation, or else by the original. */
  const isEnd = ({ index, text }: ArticleSentence) =>
    ENDS.test(text) || (!GOES_ON.test(text) && ENDS.test(textOf(index)));

  const pauseBetween = (before: number, after: number) =>
    (sentences[after] as Sentence).start - (sentences[before] as Sentence).end;

  /**
   * How many of a long paragraph's sentences stay in it when `next` is to follow: up to the
   * longest pause among its last ones, where a sentence ends. 0 when none does: it goes on, if
   * not for ever.
   */
  function cutOf(paragraph: readonly ArticleSentence[], next: number, anywhere = false): number {
    const { length } = paragraph;
    let cut = 0;
    let longest = Number.NEGATIVE_INFINITY;
    for (let count = length - CUTS + 1; count <= length; count += 1) {
      const last = paragraph[count - 1] as ArticleSentence;
      if (!anywhere && !isEnd(last)) continue;
      const pause = pauseBetween(last.index, paragraph[count]?.index ?? next);
      if (pause < longest) continue;
      longest = pause;
      cut = count;
    }
    return cut || anywhere || length < LAST_PARAGRAPH ? cut : cutOf(paragraph, next, true);
  }

  /** Puts together what there is to read, up to the first sentence that was not dealt with. */
  function draw() {
    const all: ArticlePart[] = [];
    let open: ArticleSentence[] = [];
    /** A mark since the last sentence on show, with or without filler in between. */
    let marked = false;
    const close = (count = open.length) => {
      if (count > 0) all.push({ sentences: open.slice(0, count) });
      open = open.slice(count);
    };
    for (const [block, indexes] of members.entries()) {
      const unseen = indexes.findIndex((index) => !seen.has(index));
      let missing = 0;
      for (const index of unseen < 0 ? indexes : indexes.slice(0, unseen)) {
        const translation = translations.get(index);
        if (translation === undefined && statuses.get(index) === 'failed') missing += 1;
        const text = withoutMark(translation ?? textOf(index)).trim();
        marked ||= translation !== undefined && startsParagraph(translation);
        // Not shown; what would have begun a paragraph goes for the next one.
        if (FILLER.test(text) && translation !== undefined) continue;
        const last = open.at(-1);
        if (last) {
          const wanted = marked || pauseBetween(last.index, index) > PAUSE_MS;
          if (wanted && open.length >= MIN_PARAGRAPH && isEnd(last)) close();
          else if (open.length >= MAX_PARAGRAPH) close(cutOf(open, index));
        }
        marked = false;
        open.push({ index, text, missing: translation === undefined });
      }
      if (missing > 0) {
        close();
        all.push({ block, missing, problem: problems.get(block) });
      }
      if (unseen >= 0) break;
    }
    close();
    parts = all;
  }

  return {
    engine,
    start() {
      if (disposed || state === 'running' || state === 'waiting' || state === 'done') return;
      strikes = 0;
      limits = 0;
      settle('running');
      pump();
      onChange();
    },
    stop() {
      stops += 1;
      again.clear();
      if (state !== 'running' && state !== 'waiting') return;
      settle('paused');
      onChange();
    },
    retry(block) {
      if (disposed) return;
      for (const index of members[block] ?? []) {
        if (statuses.get(index) === 'failed') again.add(index);
      }
      pump();
      onChange();
    },
    state: () => state,
    progress() {
      const handled = [...statuses].filter(
        ([, status]) => status === 'done' || status === 'failed',
      );
      return Math.floor((100 * handled.length) / Math.max(1, statuses.size));
    },
    problem: () => problem,
    parts: () => parts,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const request of [...requests]) request.cancel();
    },
  };
}
