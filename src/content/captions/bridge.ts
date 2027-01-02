// The channel between the page's world (tap.ts, which sees the player) and ours. DOM events on
// `document`, their detail a JSON string: strings cross worlds, objects do not. Events are
// synchronous, so a question is answered before `askPlayer` returns.
// Any script on the page can send these events too: everything read here is checked, and only
// ever shown as text (docs/plans/m5-youtube-captions.md, section 2). No extension address or id
// may appear in this file: one of its two bundles runs in the page's world.

/** page → extension: a caption file the player received. */
export const CAPTIONS_EVENT = 'et-captions';
/** extension → page: what is playing? */
export const ASK_EVENT = 'et-captions-ask';
/** page → extension: the answer, sent while the question is being dispatched. */
export const PLAYER_EVENT = 'et-captions-player';

/** Longer caption files are ignored (about 9 hours of automatic captions). */
export const MAX_CAPTIONS_CHARS = 8_000_000;
const MAX_FIELD_CHARS = 200;
const VIDEO_ID = /^[\w-]{11}$/;

/** What tells one caption track of a video from another; '' when the player has no value. */
export interface CaptionTrack {
  lang: string;
  /** `asr` for automatic captions. */
  kind: string;
  /** Tells two tracks of one language apart. */
  name: string;
  /** The language YouTube translated the track into ("Auto-translate"). */
  tlang: string;
}

export interface CapturedCaptions extends CaptionTrack {
  videoId: string;
  /** The response body, JSON3 as YouTube sends it. */
  body: string;
}

export interface PlayerState {
  videoId?: string;
  /** Of that video. */
  title?: string;
  /** Captions are switched on (the CC button). */
  on: boolean;
  live: boolean;
  /** The track in use; absent while captions are off or the player cannot say. */
  track?: CaptionTrack;
}

/** One caption file: the video and all four track fields. */
export function captionsKey(videoId: string, { lang, kind, name, tlang }: CaptionTrack): string {
  return JSON.stringify([videoId, lang, kind, name, tlang]);
}

/** The language the captions are written in. */
export function textLanguage(track: CaptionTrack): string {
  return track.tlang || track.lang;
}

function parseRecord(detail: unknown): Record<string, unknown> | undefined {
  if (typeof detail !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(detail);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function readTrack(value: unknown): CaptionTrack | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { lang, kind, name, tlang } = value as Record<string, unknown>;
  const fields = [lang, kind, name, tlang];
  if (!fields.every((field) => typeof field === 'string' && field.length <= MAX_FIELD_CHARS)) {
    return undefined;
  }
  return lang === '' ? undefined : ({ lang, kind, name, tlang } as CaptionTrack);
}

const readVideoId = (value: unknown) =>
  typeof value === 'string' && VIDEO_ID.test(value) ? value : undefined;

const readTitle = (value: unknown) =>
  typeof value === 'string' && value.length <= MAX_FIELD_CHARS && value.trim() ? value : undefined;

export function readCaptions(detail: unknown): CapturedCaptions | undefined {
  // The JSON around the body adds escapes: the string is bounded before it is parsed.
  if (typeof detail !== 'string' || detail.length > MAX_CAPTIONS_CHARS * 2) return undefined;
  const message = parseRecord(detail);
  const videoId = readVideoId(message?.videoId);
  const track = readTrack(message);
  const body = message?.body;
  if (!videoId || !track || typeof body !== 'string') return undefined;
  if (body.length > MAX_CAPTIONS_CHARS) return undefined;
  // An error page or another format must not take the place of captions we already have.
  if (!body.includes('"events"')) return undefined;
  return { videoId, ...track, body };
}

export function readPlayer(detail: unknown): PlayerState | undefined {
  if (typeof detail !== 'string' || detail.length > MAX_FIELD_CHARS * 10) return undefined;
  const message = parseRecord(detail);
  if (!message) return undefined;
  return {
    videoId: readVideoId(message.videoId),
    title: readTitle(message.title),
    on: message.on === true,
    live: message.live === true,
    track: readTrack(message.track),
  };
}

/** Asks the page what is playing; undefined when nothing answers. */
export function askPlayer(doc: Document): PlayerState | undefined {
  let answer: PlayerState | undefined;
  const listen = (event: Event) => {
    answer = readPlayer((event as CustomEvent<unknown>).detail);
  };
  doc.addEventListener(PLAYER_EVENT, listen);
  try {
    doc.dispatchEvent(new Event(ASK_EVENT));
  } finally {
    doc.removeEventListener(PLAYER_EVENT, listen);
  }
  return answer;
}
