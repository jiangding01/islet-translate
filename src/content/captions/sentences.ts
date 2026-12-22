import type { CaptionSegment } from './parse';
import { joinText, textWidth } from './text';

// Joins captions into sentences: subtitles break lines for reading speed, in the middle of a
// sentence, and half a sentence translates badly. Local rules only: caption text is never sent
// anywhere to be split (docs/plans/m5-youtube-captions.md, section 4).

export interface Sentence {
  /** Milliseconds. Never overlaps the next sentence. */
  start: number;
  end: number;
  text: string;
  /** Shown as it is, never translated: a sound, lyrics between notes, or nothing one could read. */
  plain: boolean;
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
  const close = (count = open.length, plain = false) => {
    const [first] = open;
    if (!first) return;
    const pieces = open.slice(0, count);
    sentences.push({
      start: first.start,
      end: endOf(pieces),
      text: joinText(pieces.map(({ text }) => text)),
      plain,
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
      close(automatic ? cutOf(open, segment, restOf(segments, index)) : open.length);
    }
    open.push({ ...segment, text });
    line = joinText([line, text]);
    until = Math.max(until, segment.end);
    if (sound) close(1, true);
  }
  close();
  for (const [index, sentence] of sentences.entries()) {
    sentence.end = Math.min(sentence.end, sentences[index + 1]?.start ?? Number.POSITIVE_INFINITY);
    const shown = sentence.end - sentence.start;
    sentence.plain ||= sentence.text.length > Math.min(MAX_CHARS, shown * MAX_CHARS_PER_MS);
  }
  return sentences;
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
