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

/** One line: line breaks become spaces, or nothing between Chinese or Japanese characters. */
const oneLine = (text: string) => joinText(text.split('\n').map((line) => line.trim()));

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

function parseLines(events: readonly unknown[]): CaptionSegment[] {
  const found: { start: number; end?: number; text: string }[] = [];
  for (const event of events) {
    if (!isRecord(event) || !isTime(event.tStartMs) || !Array.isArray(event.segs)) continue;
    const text = oneLine(
      event.segs
        .map((seg) => (isRecord(seg) && typeof seg.utf8 === 'string' ? seg.utf8 : ''))
        .join(''),
    );
    if (isBlank(text)) continue;
    const start = event.tStartMs;
    const end =
      isTime(event.dDurationMs) && event.dDurationMs > 0 ? start + event.dDurationMs : undefined;
    found.push({ start, end, text });
  }
  found.sort((a, b) => a.start - b.start);
  /** Of the next caption that does not start at the same time. */
  const nextStart = (index: number, start: number) =>
    found.slice(index + 1, index + 20).find((next) => next.start > start)?.start;
  const segments: (Omit<CaptionSegment, 'text'> & { texts: string[] })[] = [];
  for (const [index, { start, end, text }] of found.entries()) {
    const last = segments.at(-1);
    const until = end ?? nextStart(index, start) ?? start + LAST_MS;
    if (last?.start === start) {
      last.texts.push(text);
      last.end = Math.max(last.end, until);
    } else {
      segments.push({ start, end: until, texts: [text] });
    }
  }
  return segments.map(({ start, end, texts }) => ({ start, end, text: joinText(texts) }));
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
