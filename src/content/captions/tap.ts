import {
  ASK_EVENT,
  CAPTIONS_EVENT,
  type CapturedCaptions,
  PLAYER_EVENT,
  type PlayerState,
} from './bridge';

// Runs in the page's own world, before any script of the page: passes on the caption files the
// player requests, and says what is playing when asked. No extension API here, nothing logged,
// and nothing thrown may reach the player. Only `/api/timedtext` is looked at, and its address
// (signature, token) is never passed on.

const CAPTIONS_PATH = '/api/timedtext';
/** YouTube's own limit. An answer that is too long would not be read at all. */
const MAX_TITLE = 100;

/** The player methods we rely on. YouTube's own, with no promise to stay: all optional. */
interface Player extends Element {
  getPlayerResponse?():
    | { videoDetails?: { videoId?: unknown; title?: unknown; isLive?: unknown } }
    | undefined;
  isSubtitlesOn?(): unknown;
  getOption?(module: string, option: string): unknown;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
/** No character is cut in two: each takes two places at most. */
const cut = (value: string) => [...value.slice(0, 2 * MAX_TITLE)].slice(0, MAX_TITLE).join('');

function quietly(run: () => void) {
  try {
    run();
  } catch {
    // Never the page's problem.
  }
}

export function captionsRequest(
  address: unknown,
  base: string,
): Omit<CapturedCaptions, 'body'> | undefined {
  if (typeof address !== 'string' && !(address instanceof URL)) return undefined;
  let url: URL;
  try {
    url = new URL(address, base);
  } catch {
    return undefined;
  }
  if (url.pathname !== CAPTIONS_PATH) return undefined;
  const get = (name: string) => url.searchParams.get(name) ?? '';
  return {
    videoId: get('v'),
    lang: get('lang'),
    kind: get('kind'),
    name: get('name'),
    tlang: get('tlang'),
  };
}

function bodyOf(xhr: XMLHttpRequest): string {
  if (xhr.responseType === '' || xhr.responseType === 'text') return xhr.responseText;
  if (xhr.responseType === 'json' && xhr.response) return JSON.stringify(xhr.response);
  return '';
}

function playerState(doc: Document): PlayerState | undefined {
  const player = doc.querySelector<Player>('#movie_player');
  if (!player) return undefined;
  const details = player.getPlayerResponse?.()?.videoDetails;
  const track = player.getOption?.('captions', 'track') as Record<string, unknown> | undefined;
  const translation = track?.translationLanguage as Record<string, unknown> | undefined;
  return {
    videoId: text(details?.videoId),
    title: cut(text(details?.title)),
    on: player.isSubtitlesOn?.() === true,
    live: details?.isLive === true,
    track: {
      lang: text(track?.languageCode),
      kind: text(track?.kind),
      name: text(track?.name),
      tlang: text(translation?.languageCode),
    },
  };
}

export function installTap(win: Window & typeof globalThis): void {
  const doc = win.document;
  const say = (type: string, message: unknown) =>
    doc.dispatchEvent(new win.CustomEvent(type, { detail: JSON.stringify(message) }));

  const proto = win.XMLHttpRequest.prototype;
  const { open, send } = proto;
  /** By object: the player may reuse one, so every open() registers it anew. */
  const requests = new WeakMap<XMLHttpRequest, Omit<CapturedCaptions, 'body'>>();

  proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    quietly(() => {
      requests.delete(this);
      const request = captionsRequest(args[1], doc.baseURI);
      if (request) requests.set(this, request);
    });
    return Reflect.apply(open, this, args);
  } as typeof open;

  proto.send = function (this: XMLHttpRequest, ...args: unknown[]) {
    quietly(() => {
      const request = requests.get(this);
      if (!request) return;
      const done = () =>
        quietly(() => {
          // Opened again before this one ended: the response is no longer ours to read.
          if (requests.get(this) !== request) return;
          // Judged by the body: YouTube answers 200 with nothing in it.
          const body = this.status === 0 ? '' : bodyOf(this);
          if (body) say(CAPTIONS_EVENT, { ...request, body });
        });
      this.addEventListener('loadend', done, { once: true });
    });
    return Reflect.apply(send, this, args);
  } as typeof send;

  doc.addEventListener(ASK_EVENT, () =>
    quietly(() => {
      const state = playerState(doc);
      if (state) say(PLAYER_EVENT, state);
    }),
  );
}
