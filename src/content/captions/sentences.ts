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

const ENDS = /[.!?…。！？]["'”’)\]」』]*$/;
const SPEAKER = /^(?:-|>>)/;
/** `[Music]`, `(laughs)`, `♪ … ♪`: the whole caption. */
const SOUND = /^(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）|♪(?:.*♪)?)$/;

export function toSentences(segments: readonly CaptionSegment[]): Sentence[] {
  const sentences: Sentence[] = [];
  let open: Sentence | undefined;
  const close = () => {
    if (open) sentences.push(open);
    open = undefined;
  };
  for (const { start, end, text } of segments) {
    const sound = SOUND.test(text);
    if (
      open &&
      (sound ||
        ENDS.test(open.text) ||
        start - open.end > PAUSE_MS ||
        SPEAKER.test(text) ||
        start - open.start > MAX_MS ||
        textWidth(joinText([open.text, text])) > MAX_WIDTH)
    ) {
      close();
    }
    if (open) {
      open.text = joinText([open.text, text]);
      open.end = Math.max(open.end, end);
    } else {
      open = { start, end, text, plain: sound };
      if (sound) close();
    }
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
