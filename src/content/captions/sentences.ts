import type { CaptionSegment } from './parse';
import { joinText, textWidth } from './text';

// Joins captions into sentences: subtitles break lines for reading speed, in the middle of a
// sentence, and half a sentence translates badly. Local rules only: caption text is never sent
// anywhere to be split (docs/plans/m5-youtube-captions.md, section 4). A sentence too long for one
// screen shows on several, but is translated as one, and the translation is parted among them again
// where it has punctuation (docs/plans/captions-whole-sentence.md).

export interface Sentence {
  /** Milliseconds. Never overlaps the next sentence. */
  start: number;
  end: number;
  text: string;
  /** Shown as it is, never translated: a sound, lyrics between notes, or nothing one could read. */
  plain: boolean;
  /** One screen of a sentence too long for it: the next one goes on. */
  joined?: true;
}

const MAX_WIDTH = 84;
const MAX_MS = 7000;
const PAUSE_MS = 500;
/** Real captions stay far below; one such item could fail the whole request. */
const MAX_CHARS = 500;
/**
 * On show too briefly for its length: five times what the fastest speech needs. As sentences
 * never overlap, this also bounds the characters a minute of video can send, however dense its
 * captions.
 */
const MAX_CHARS_PER_MS = 0.1;

const ENDS = /[.!?…。！？؟۔।‼⁉]["'”’)\]」』«»\s]*$/;
const SPEAKER = /^(?:-(?!\d)|>>)/;
/** The arrows that mark a speaker. Not those within a sentence, which may be code. */
const ARROWS = /(?<=^|[.!?…。！？؟۔।‼⁉]["'”’)\]」』«»]{0,3}\s{0,3})(?:>{2,}\s*)+/;
const withoutArrows = (text: string) =>
  text.includes('>>') ? joinText(text.split(ARROWS).map((part) => part.trim())) : text;
/** `[Music]`, `(laughs)`, `♪ … ♪`: the whole caption. Not `[ __ ]`, a masked swear word. */
const SOUND = /^(?:\[(?![\s_]*\])[^\]]*\]|\([^)]*\)|（[^）]*）|♪(?:.*♪)?)$/;

/** Full stops within a sentence. Uploaded captions end their lines there too rarely to matter. */
const ABBREVIATION = /^(?:(?:mr|mrs|ms|dr|st|prof|jr|sr|vs)\.|(?:\p{L}\.)+)$/iu;
/** 5/6 s: a shorter sentence is gone before it is read, and goes with the next one instead. */
const MIN_MS = 833;

const COMMA = /[,，、;；:：]["'”’)\]」』]*$/;
/** Automatic captions often have no punctuation at all. */
const JOINING = /^(?:and|but|because|so|when|while|if|although|though|unless|until|which|where)$/i;
/** Lead on to the next word: a line that ends in one is cut in the middle of a phrase. */
const LEADING =
  /^(?:an?|the|my|your|his|her|its|our|their|to|of|in|on|at|for|with|from|by|into|about|as|than|or|not|i|we|they|he|she|who|is|are|was|were|be|am|can|could|will|would|should|must|every|how|actually|really|very|just|only|even|um|uh)$/i;
/** So do these, unless a joining word follows: `what it looked like because`. */
const OFTEN_LEADING = /^(?:always|never|like|sort|kind|more|most)$/i;

/** About three words. Less at the end of a sentence says nothing without the rest of it. */
const MIN_WIDTH = 20;

/** The width of what is left of a sentence from `index` on, counted up to `MIN_WIDTH`. */
function restOf(segments: readonly CaptionSegment[], index: number): number {
  let width = 0;
  for (let i = index; i < segments.length && width < MIN_WIDTH; i += 1) {
    const { start, text } = segments[i] as CaptionSegment;
    const before = segments[i - 1];
    const apart = before && start - before.end > PAUSE_MS;
    if (i > index && (apart || SPEAKER.test(text) || SOUND.test(text))) break;
    width += textWidth(text) + 1;
    if (ENDS.test(text) && !ABBREVIATION.test(text)) break;
  }
  return width;
}

/**
 * How many of `words` make a sentence of their own when `next` no longer fits. In the second
 * half: after its last comma, else before its last joining word, else at the longest wait. Not
 * after a word that leads on to the next, nor with less than `MIN_WIDTH` to come, of which
 * `rest` is from `next` on; unless there is no other place.
 */
function cutOf(words: readonly CaptionSegment[], next: CaptionSegment, rest: number): number {
  const widths = words.map(({ text }) => textWidth(text) + 1);
  const total = widths.reduce((sum, width) => sum + width, 0);
  let comma = 0;
  let joining = 0;
  let longest = words.length;
  let wait = -1;
  let width = 0;
  for (const [index, word] of words.entries()) {
    width += widths[index] ?? 0;
    if (width < total / 2) continue;
    if ((joining || wait >= 0) && total - width + rest < MIN_WIDTH) break;
    const after = words[index + 1] ?? next;
    if (COMMA.test(word.text)) comma = index + 1;
    if (LEADING.test(word.text) || JOINING.test(word.text)) continue;
    if (JOINING.test(after.text)) joining = index + 1;
    if (OFTEN_LEADING.test(word.text)) continue;
    if (after.start - word.start >= wait) {
      wait = after.start - word.start;
      longest = index + 1;
    }
  }
  return comma || joining || longest;
}

const endOf = (pieces: readonly CaptionSegment[]) =>
  pieces.reduce((end, piece) => Math.max(end, piece.end), 0);

export function toSentences(segments: readonly CaptionSegment[], automatic = false): Sentence[] {
  const sentences: Sentence[] = [];
  let open: CaptionSegment[] = [];
  let line = '';
  let until = 0;
  /** Ends the sentence after `count` pieces; the others begin the next one. */
  const close = (count = open.length, plain = false, joined = false) => {
    const [first] = open;
    if (!first) return;
    const pieces = open.slice(0, count);
    sentences.push({
      start: first.start,
      end: endOf(pieces),
      text: joinText(pieces.map(({ text }) => text)),
      plain,
      ...(joined && { joined }),
    });
    open = open.slice(count);
    line = joinText(open.map(({ text }) => text));
    until = endOf(open);
  };
  for (const [index, segment] of segments.entries()) {
    const { start } = segment;
    const text = withoutArrows(segment.text);
    const sound = SOUND.test(text);
    const last = open.at(-1);
    const ended =
      last &&
      ENDS.test(last.text) &&
      !(automatic && (ABBREVIATION.test(last.text) || start - (open[0]?.start ?? 0) < MIN_MS));
    if (ended || sound || start - until > PAUSE_MS || SPEAKER.test(segment.text)) {
      close();
    }
    if (!text) continue;
    while (
      open[0] &&
      (start - open[0].start > MAX_MS || textWidth(joinText([line, text])) > MAX_WIDTH)
    ) {
      close(automatic ? cutOf(open, segment, restOf(segments, index)) : open.length, false, true);
    }
    open.push({ ...segment, text });
    line = joinText([line, text]);
    until = Math.max(until, segment.end);
    if (sound) close(1, true);
  }
  close();
  for (const [index, sentence] of sentences.entries()) {
    const next = sentences[index + 1]?.start ?? Number.POSITIVE_INFINITY;
    sentence.end = Math.min(sentence.end, next);
    const shown = sentence.end - sentence.start;
    sentence.plain ||= sentence.text.length > Math.min(MAX_CHARS, shown * MAX_CHARS_PER_MS);
    // Stays up through a breath. After the line above, which is about how fast it was spoken.
    if (sentence.joined) sentence.end = next;
  }
  return sentences;
}

/** Up this long, it is a slide more than speech: several would share one translation for minutes. */
const ALONE_MS = 10_000;
/** Such captions fill the box by themselves. Two lines of 42 characters are 85 wide. */
const ALONE_WIDTH = 120;

/** What is translated as one. */
export interface Whole extends Sentence {
  /** What shows of the original at a time. */
  screens: readonly Sentence[];
}

/** The sentences to translate: the screens of each put together again, up to `most` of them. */
export function toWhole(screens: readonly Sentence[], most: number): Whole[] {
  const whole: Whole[] = [];
  let run: Sentence[] = [];
  const close = () => {
    // Shared out evenly: 2 and 2 screens rather than 3 and a lone one.
    let from = 0;
    for (let groups = Math.ceil(run.length / most); groups > 0; groups -= 1) {
      const group = run.slice(from, from + Math.ceil((run.length - from) / groups));
      const [first, last] = [group[0], group.at(-1)] as [Sentence, Sentence];
      const text = joinText(group.map((screen) => screen.text));
      whole.push({ start: first.start, end: last.end, text, plain: first.plain, screens: group });
      from += group.length;
    }
    run = [];
  };
  for (const screen of screens) {
    const { start, end, text, plain, joined } = screen;
    const alone = plain || end - start > ALONE_MS || textWidth(text) > ALONE_WIDTH;
    if (alone) close();
    run.push(screen);
    if (alone || !joined) close();
  }
  close();
  return whole;
}

/**
 * Where a translation may be parted: after punctuation and the quotes or brackets it closes. Not
 * next to a straight quote, which may open or close; nor within `1,000` or `10:30`. `、` is left
 * out: in Chinese it stands between the words of a list. Each run is looked at from its start
 * only: a model gone astray may write thousands of dots.
 */
const MARKS =
  /(?<![，。；：！？…])[，。；：！？…]+[”’」』）》】]*(?![，。；：！？…”’」』）》】,;:.!?)\]"'])|(?<![,;:.!?])[,;:.!?]+[”’)\]]*(?=\s)/g;
/** How far a mark may be from where the screen changes, as a share of the translation. */
const REACH = 0.12;

/**
 * What of `translation` goes with the screen at `index`, so that it does not run ahead of the
 * original. The languages order their words differently, so nothing is parted but at punctuation;
 * where there is none about as far into the translation as the original has come, the screens
 * before and after show the same.
 */
export function partOf(translation: string, screens: readonly Sentence[], index: number): string {
  if (screens.length < 2) return translation;
  const widths = screens.map(({ text }) => textWidth(text));
  const original = widths.reduce((sum, width) => sum + width, 0);
  const last = translation.trimEnd().length;
  const marks: { end: number; width: number }[] = [];
  let total = 0;
  let counted = 0;
  for (const mark of translation.matchAll(MARKS)) {
    const end = mark.index + mark[0].length;
    if (end >= last) break;
    // Long enough for any abbreviation, which may follow a Chinese letter without a space.
    const [word = ''] = /[A-Za-z.]*$/.exec(translation.slice(Math.max(0, end - 9), end)) ?? [];
    if (ABBREVIATION.test(word)) continue;
    total += textWidth(translation.slice(counted, end));
    counted = end;
    marks.push({ end, width: total });
  }
  total += textWidth(translation.slice(counted));
  let from = 0;
  let said = 0;
  for (const [screen, width] of widths.slice(0, -1).entries()) {
    said += width;
    const goal = (said / original) * total;
    let cut = 0;
    let nearest = REACH * total;
    for (const { end, width: at } of marks) {
      const distance = Math.abs(at - goal);
      if (end <= from || distance > nearest) continue;
      cut = end;
      nearest = distance;
    }
    if (!cut) continue;
    if (index <= screen) return translation.slice(from, cut).trim();
    from = cut;
  }
  return translation.slice(from).trim();
}

/** The last sentence that has started at `time`, which may be over already; -1 before the first. */
export function sentenceAt(sentences: readonly Sentence[], time: number): number {
  let low = 0;
  let high = sentences.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sentences[middle] as Sentence).start <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
