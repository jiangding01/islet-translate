import { isTight, joinText } from './text';

// JSON3, the format the player asks for: `{ events: [{ tStartMs, dDurationMs, segs: [{ utf8 }] }] }`.
// Automatic captions add `tOffsetMs` to each piece, which is a word there
// (docs/plans/m5-youtube-captions.md, section 4).

/** One caption as uploaded, or one word of an automatic one, in milliseconds. */
export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
}

/** Files with more pieces are left alone (about 10 hours of automatic captions). */
export const MAX_SEGMENTS = 100_000;
/** For the last caption when it has no duration. */
const LAST_MS = 5000;
/** For a spoken word: the durations of automatic captions say how long a line stays on screen. */
const WORD_MS = 1000;

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * One line: line breaks become spaces, or nothing between Chinese or Japanese characters. Only
 * the first keeps the arrows that mark a speaker: a sentence begins there.
 */
const joinLines = (lines: readonly string[]) =>
  joinText(lines.map((line, index) => (index > 0 ? line.replace(/^[>\s]*>>\s*/, '') : line)));
const oneLine = (text: string) => joinLines(linesOf(text));

/** Invisible format characters alone (YouTube uses them for positioning) are not a caption. */
const isBlank = (text: string) => text.replace(/\p{Cf}/gu, '').trim() === '';

/** The captions, or the words of automatic ones, in time order; empty when we cannot read them. */
export function parseCaptions(body: string, automatic = false): CaptionSegment[] {
  let events: unknown;
  try {
    const file: unknown = JSON.parse(body);
    events = isRecord(file) ? file.events : undefined;
  } catch {
    return [];
  }
  if (!Array.isArray(events) || events.length > MAX_SEGMENTS) return [];
  return automatic && events.some(hasWordTimes) ? parseWords(events) : parseLines(events);
}

/** Captions roll by a line or two; longer runs are not looked for. */
const MAX_ROLL = 3;
/** Fewer in a file may be chance: words that are said twice. */
const MIN_ROLLS = 3;
/** What is said again after a longer silence is new. */
const ROLL_GAP_MS = 500;

interface Caption {
  start: number;
  end?: number;
  lines: readonly string[];
}

/** How many of the first lines of `caption` are the last ones of `before`. */
function repeated(before: Caption | undefined, { start, lines }: Caption): number {
  if (!before || start - (before.end ?? start) > ROLL_GAP_MS) return 0;
  const from = (count: number) => before.lines.length - count;
  for (let count = Math.min(MAX_ROLL, from(0), lines.length); count > 0; count -= 1) {
    const last = before.lines.slice(from(count));
    if (last.every((line, index) => line === lines[index])) return count;
  }
  return 0;
}

/**
 * The text of each caption, without the lines that only roll up from the one before it; empty
 * if it has no other. In a file that mostly does that: elsewhere a line said twice was meant.
 */
function textsOf(captions: readonly Caption[]): string[] {
  const counts = captions.map((caption, index) => repeated(captions[index - 1], caption));
  const repeats = counts.filter((count) => count > 0).length;
  const rolled = captions.filter(({ lines }, index) => {
    const count = counts[index] ?? 0;
    return count > 0 && count < lines.length;
  }).length;
  const rolls = rolled >= MIN_ROLLS && repeats * 2 > captions.length;
  return captions.map(({ lines }, index) => joinLines(rolls ? lines.slice(counts[index]) : lines));
}

function parseLines(events: readonly unknown[]): CaptionSegment[] {
  const found: Caption[] = [];
  for (const event of events) {
    if (!isRecord(event) || !isTime(event.tStartMs) || !Array.isArray(event.segs)) continue;
    const text = event.segs
      .map((seg) => (isRecord(seg) && typeof seg.utf8 === 'string' ? seg.utf8 : ''))
      .join('');
    if (isBlank(text)) continue;
    const start = event.tStartMs;
    const end =
      isTime(event.dDurationMs) && event.dDurationMs > 0 ? start + event.dDurationMs : undefined;
    found.push({ start, end, lines: linesOf(text) });
  }
  found.sort((a, b) => a.start - b.start);
  const texts = textsOf(found);
  /** Of the next caption that does not start at the same time. */
  const nextStart = (index: number, start: number) =>
    found.slice(index + 1, index + 20).find((next) => next.start > start)?.start;
  // A set: some files say the same thing twice at the same time.
  const segments: (Omit<CaptionSegment, 'text'> & { texts: Set<string> })[] = [];
  for (const [index, { start, end }] of found.entries()) {
    const text = texts[index] ?? '';
    const last = segments.at(-1);
    const until = end ?? nextStart(index, start) ?? start + LAST_MS;
    // Without a text of its own, it keeps the one before it on show.
    if (last && (last.start === start || !text)) {
      last.texts.add(text);
      last.end = Math.max(last.end, until);
    } else {
      segments.push({ start, end: until, texts: new Set([text]) });
    }
  }
  return segments.map(({ start, end, texts: said }) => ({
    start,
    end,
    text: joinLines([...said]),
  }));
}

/** Without them, automatic captions come by the line: that is how YouTube translates them. */
const hasWordTimes = (event: unknown) =>
  isRecord(event) &&
  Array.isArray(event.segs) &&
  event.segs.some((seg) => isRecord(seg) && isTime(seg.tOffsetMs) && seg.tOffsetMs > 0);

/** A piece that goes on with the one before it: `don` + `'t`, or a full stop after `です`. */
const continues = (before: string, piece: string) =>
  !/\s$/.test(before.slice(-1)) &&
  !/^[\s\p{Ps}\p{Pi}]/u.test(piece) &&
  (/^\p{P}/u.test(piece) || !(/[\]】。！？]$/.test(before.slice(-1)) || isTight(before, piece)));

function parseWords(events: readonly unknown[]): CaptionSegment[] {
  const found: { start: number; end: number; pieces: string[] }[] = [];
  let count = 0;
  for (const event of events) {
    if (!isRecord(event) || !isTime(event.tStartMs) || !Array.isArray(event.segs)) continue;
    count += event.segs.length;
    if (count > MAX_SEGMENTS) return [];
    let before = ' ';
    const first = found.length;
    for (const seg of event.segs) {
      if (!isRecord(seg) || typeof seg.utf8 !== 'string' || seg.utf8 === '') continue;
      const piece = seg.utf8;
      const start = event.tStartMs + (isTime(seg.tOffsetMs) ? seg.tOffsetMs : 0);
      const last = found.at(-1);
      if (last && found.length > first && continues(before, piece)) {
        last.pieces.push(piece);
        last.end = Math.max(last.end, start + WORD_MS);
      } else if (!isBlank(piece)) {
        found.push({ start, end: start + WORD_MS, pieces: [piece] });
      }
      before = piece;
    }
  }
  found.sort((a, b) => a.start - b.start);
  return found.map(({ start, end, pieces }) => ({ start, end, text: oneLine(pieces.join('')) }));
}
