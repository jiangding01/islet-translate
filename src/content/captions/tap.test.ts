// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askPlayer, CAPTIONS_EVENT, readCaptions, readPlayer } from './bridge';
import { captionsRequest, installTap } from './tap';

// The tap against a fake XMLHttpRequest and a fake player.

class FakeRequest extends EventTarget {
  status = 200;
  responseType = '';
  responseText = '';
  response: unknown = null;
  calls: unknown[][] = [];
  open(...args: unknown[]) {
    this.calls.push(['open', ...args]);
    return 'opened';
  }
  send(...args: unknown[]) {
    this.calls.push(['send', ...args]);
    return 'sent';
  }
}

const URL_A = 'https://www.youtube.com/api/timedtext?v=AAAAAAAAAAA&lang=en&name=English&sig=secret';
const URL_B = '/api/timedtext?v=BBBBBBBBBBB&lang=en&kind=asr&tlang=fr';
let heard: string[];
let Request: typeof FakeRequest;
const listen = (event: Event) => heard.push((event as CustomEvent<string>).detail);
const messages = () => heard.map((detail) => JSON.parse(detail));

beforeEach(() => {
  heard = [];
  // Fresh prototype for every test: the tap replaces its methods.
  Request = class extends FakeRequest {};
  Object.assign(Request.prototype, {
    open: FakeRequest.prototype.open,
    send: FakeRequest.prototype.send,
  });
  const win = { document, CustomEvent, XMLHttpRequest: Request };
  installTap(win as unknown as Window & typeof globalThis);
  document.addEventListener(CAPTIONS_EVENT, listen);
});
afterEach(() => {
  document.removeEventListener(CAPTIONS_EVENT, listen);
  document.body.innerHTML = '';
});

function finish(xhr: FakeRequest, body: string) {
  xhr.responseText = body;
  xhr.dispatchEvent(new Event('loadend'));
}

describe('captionsRequest', () => {
  it('reads the track from a caption address, relative or not, and nothing else', () => {
    expect(captionsRequest(URL_B, 'https://www.youtube.com/watch')).toEqual({
      videoId: 'BBBBBBBBBBB',
      lang: 'en',
      kind: 'asr',
      name: '',
      tlang: 'fr',
    });
    expect(captionsRequest('/api/other?v=1', 'https://www.youtube.com/')).toBeUndefined();
    expect(captionsRequest('http://', 'https://www.youtube.com/')).toBeUndefined();
    expect(captionsRequest(new URL(URL_A), 'https://www.youtube.com/')?.videoId).toBe(
      'AAAAAAAAAAA',
    );
    // Reading an object of the page would run its code a second time.
    const read = vi.fn(() => URL_A);
    expect(captionsRequest({ toString: read }, 'https://www.youtube.com/')).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('the XHR tap', () => {
  it('passes the body on without the address, and leaves the request as it was', () => {
    const xhr = new Request();
    expect(xhr.open('GET', URL_A, true)).toBe('opened');
    expect(xhr.send(null)).toBe('sent');
    expect(xhr.calls).toEqual([
      ['open', 'GET', URL_A, true],
      ['send', null],
    ]);
    finish(xhr, '{"events":[]}');
    expect(messages()).toEqual([
      {
        videoId: 'AAAAAAAAAAA',
        lang: 'en',
        kind: '',
        name: 'English',
        tlang: '',
        body: '{"events":[]}',
      },
    ]);
    expect(heard[0]).not.toContain('secret');
  });

  it('reads text and json responses, and no other type', () => {
    const run = (set: Partial<FakeRequest>) => {
      const xhr = Object.assign(new Request(), set);
      xhr.open('GET', URL_A);
      xhr.send();
      xhr.dispatchEvent(new Event('loadend'));
    };
    run({ responseType: 'text', responseText: 'a' });
    run({ responseType: 'json', response: { events: [] } });
    run({ responseType: 'json', response: null });
    run({ responseType: 'arraybuffer', response: new ArrayBuffer(2) });
    expect(messages().map(({ body }) => body)).toEqual(['a', '{"events":[]}']);
  });

  it('ignores empty bodies, cancelled requests and other addresses', () => {
    const empty = new Request();
    empty.open('GET', URL_A);
    empty.send();
    finish(empty, '');
    const cancelled = Object.assign(new Request(), { status: 0 });
    cancelled.open('GET', URL_A);
    cancelled.send();
    finish(cancelled, 'x');
    const other = new Request();
    other.open('GET', '/youtubei/v1/player');
    other.send();
    finish(other, 'x');
    expect(heard).toEqual([]);
  });

  it('follows the last open() of a reused request', () => {
    const xhr = new Request();
    xhr.open('GET', URL_A);
    xhr.send();
    finish(xhr, 'one');
    xhr.open('GET', URL_B);
    xhr.send();
    finish(xhr, 'two');
    xhr.open('GET', '/other');
    xhr.send();
    finish(xhr, 'three');
    expect(messages().map(({ videoId, body }) => [videoId, body])).toEqual([
      ['AAAAAAAAAAA', 'one'],
      ['BBBBBBBBBBB', 'two'],
    ]);
  });

  it('says nothing twice when a request is opened again before it ends', () => {
    const xhr = new Request();
    xhr.open('GET', URL_A);
    xhr.send();
    xhr.open('GET', URL_B);
    xhr.send();
    finish(xhr, 'two');
    expect(messages().map(({ videoId }) => videoId)).toEqual(['BBBBBBBBBBB']);
  });

  it('never throws into the player', () => {
    const xhr = new Request();
    Object.defineProperty(xhr, 'responseText', {
      get() {
        throw new Error('no');
      },
    });
    xhr.open('GET', URL_A);
    xhr.send();
    expect(() => xhr.dispatchEvent(new Event('loadend'))).not.toThrow();
    expect(() => new Request().open()).not.toThrow();
    expect(heard).toEqual([]);
  });
});

describe('asking the player', () => {
  function addPlayer(methods: object) {
    const player = Object.assign(document.createElement('div'), { id: 'movie_player' }, methods);
    document.body.append(player);
  }

  it('answers with the video, the switch and the track', () => {
    addPlayer({
      getPlayerResponse: () => ({
        videoDetails: { videoId: 'AAAAAAAAAAA', title: 'A talk', isLive: true },
      }),
      isSubtitlesOn: () => true,
      getOption: () => ({
        languageCode: 'en',
        kind: '',
        name: 'English',
        translationLanguage: { languageCode: 'zh-Hans' },
      }),
    });
    expect(askPlayer(document)).toEqual({
      videoId: 'AAAAAAAAAAA',
      title: 'A talk',
      on: true,
      live: true,
      track: { lang: 'en', kind: '', name: 'English', tlang: 'zh-Hans' },
    });
  });

  it('has no track while captions are off, and nothing without its methods', () => {
    addPlayer({
      getPlayerResponse: () => ({ videoDetails: { videoId: 'AAAAAAAAAAA' } }),
      isSubtitlesOn: () => false,
      getOption: () => ({}),
    });
    expect(askPlayer(document)).toEqual({
      videoId: 'AAAAAAAAAAA',
      on: false,
      live: false,
      track: undefined,
    });
    document.body.innerHTML = '';
    addPlayer({});
    expect(askPlayer(document)).toMatchObject({ videoId: undefined, on: false });
    document.body.innerHTML = '';
    expect(askPlayer(document)).toBeUndefined();
  });

  it.each([
    ['😀'.repeat(5000), '😀'.repeat(100)],
    ['"\u0001'.repeat(300), '"\u0001'.repeat(50)],
    [' \n ', undefined],
    [undefined, undefined],
    [{ runs: [] }, undefined],
  ])('takes the title as far as it goes, and never loses the rest for it', (title, expected) => {
    addPlayer({
      getPlayerResponse: () => ({ videoDetails: { videoId: 'AAAAAAAAAAA', title } }),
      isSubtitlesOn: () => true,
      getOption: () => ({ languageCode: 'en' }),
    });
    expect(askPlayer(document)).toEqual({
      videoId: 'AAAAAAAAAAA',
      title: expected,
      on: true,
      live: false,
      track: { lang: 'en', kind: '', name: '', tlang: '' },
    });
  });

  it('is undefined when the player throws', () => {
    addPlayer({
      isSubtitlesOn: () => {
        throw new Error('changed');
      },
    });
    expect(askPlayer(document)).toBeUndefined();
  });
});

describe('what the page sends is checked', () => {
  const good = {
    videoId: 'AAAAAAAAAAA',
    lang: 'en',
    kind: '',
    name: '',
    tlang: '',
    body: '{"events":[]}',
  };
  const read = (change: object) => readCaptions(JSON.stringify({ ...good, ...change }));

  it('takes a well-formed caption file', () => {
    expect(read({})).toEqual(good);
    expect(read({ extra: 1 })).toEqual(good);
  });

  it.each([
    ['a short id', { videoId: 'AAA' }],
    ['an id with other characters', { videoId: 'AAAAAAAAAA/' }],
    ['no language', { lang: '' }],
    ['a field that is no string', { name: 3 }],
    ['a missing field', { kind: undefined }],
    ['an endless field', { name: 'x'.repeat(201) }],
    ['no body', { body: '' }],
    ['an error page', { body: '<html>429</html>' }],
    ['another format', { body: 'WEBVTT' }],
    ['a body that is no string', { body: {} }],
    ['an endless body', { body: `"events"${'x'.repeat(8_000_000)}` }],
  ])('refuses %s', (_name, change) => {
    expect(read(change)).toBeUndefined();
  });

  it('refuses details that are no JSON object', () => {
    for (const detail of [undefined, 3, good, '', 'x', 'null', '[]', '"a"']) {
      expect(readCaptions(detail)).toBeUndefined();
    }
    expect(readPlayer('null')).toBeUndefined();
    expect(readPlayer(JSON.stringify({ on: true, more: 'x'.repeat(3000) }))).toBeUndefined();
    // The page can send what it likes: a title is text of a sensible length, or none.
    const titleOf = (title: unknown) => readPlayer(JSON.stringify({ title }))?.title;
    expect(titleOf('A talk')).toBe('A talk');
    expect([5, { a: 1 }, ['x'], ' ', 'x'.repeat(201)].map(titleOf)).toEqual(
      Array(5).fill(undefined),
    );
    expect(readPlayer('{"on":1,"videoId":"x","track":{"lang":"en"}}')).toEqual({
      videoId: undefined,
      on: false,
      live: false,
      track: undefined,
    });
  });
});
