// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/lib/config/defaults';
import type { ConfigV1 } from '@/lib/config/types';
import type { CaptionsRuntime } from '../runtime-contract';
import {
  ASK_EVENT,
  CAPTIONS_EVENT,
  type CaptionTrack,
  type CapturedCaptions,
  PLAYER_EVENT,
} from './bridge';
import { createCaptionsSession } from './session';
import { createCaptionsStore } from './store';
import { error, fakePort, settle } from './test-utils';
import { startCaptionsWatch } from './watch';

// The session against a page that looks like YouTube: a player element, a video whose clock the
// test sets, and answers to the question of what is playing.

const VIDEO = 'AAAAAAAAAAA';
const OTHER = 'BBBBBBBBBBB';
const EN: CaptionTrack = { lang: 'en', kind: '', name: '', tlang: '' };

/** Captions of 4 s each, 5 s apart: every one a sentence of its own. */
const body = (...texts: string[]) =>
  JSON.stringify({
    events: texts.map((utf8, i) => ({ tStartMs: i * 5000, dDurationMs: 4000, segs: [{ utf8 }] })),
  });
const file = (change: Partial<CapturedCaptions> = {}): CapturedCaptions => ({
  videoId: VIDEO,
  ...EN,
  body: body('One.', 'Two.', 'Three.'),
  ...change,
});

type State = { videoId: string; on: boolean; live: boolean; track: CaptionTrack | object };
let state: State | undefined;
let config: ConfigV1;
let alive: boolean;
let runtime: CaptionsRuntime | undefined;
let pushConfig: (change: (config: ConfigV1) => void) => void;
const unwatch = vi.fn();
const setEnabled = vi.fn();

const answer = () => {
  if (state)
    document.dispatchEvent(new CustomEvent(PLAYER_EVENT, { detail: JSON.stringify(state) }));
};
const player = () => document.getElementById('movie_player') as HTMLElement;
const video = () => document.querySelector('video') as HTMLVideoElement;
const button = () => document.querySelector('.ytp-subtitles-button') as HTMLElement;
/** Our switch in the player's controls. */
const toggle = () => document.querySelector<HTMLElement>('[data-et="captions-button"]');

function setVideo(
  values: Partial<Record<'currentTime' | 'playbackRate' | 'readyState', number>> & {
    paused?: boolean;
  },
) {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(video(), name, { value, configurable: true, writable: true });
  }
}
const fire = (type: string) => video().dispatchEvent(new Event(type));
/** Playback reaches `seconds`; far enough from the last check to be looked at. */
async function playTo(seconds: number) {
  vi.advanceTimersByTime(500);
  setVideo({ currentTime: seconds });
  fire('timeupdate');
  await settle();
}

const active = () => player().hasAttribute('data-et-captions');
/** The lines on show: original, translation, notice ('' when absent); undefined when hidden. */
function shown(): string[] | undefined {
  const root = player().querySelector('div[data-et]')?.shadowRoot;
  const box = root?.querySelector<HTMLElement>('.b');
  if (!active() || !root || !box || box.hidden) return undefined;
  return ['.o', '.t', '.n'].map((name) => root.querySelector(name)?.textContent ?? '');
}

async function start(files = [file()]) {
  const { port, sent } = fakePort();
  const store = createCaptionsStore();
  for (const one of files) store.put(one);
  const listeners = new Set<(config: ConfigV1) => void>();
  pushConfig = (change) => {
    config = structuredClone(config);
    change(config);
    for (const listener of listeners) listener(config);
  };
  runtime = createCaptionsSession({
    deps: {
      store,
      getConfig: async () => config,
      watchConfig: (callback) => {
        listeners.add(callback);
        return unwatch;
      },
      setEnabled,
      alive: () => alive,
    },
    port,
    env: { win: window as Window & typeof globalThis, shadowMode: 'open', trusted: () => true },
  });
  await settle();
  return { port, sent, store };
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<div id="movie_player" class="ytp-autohide"><video></video><div class="ytp-caption-window-container"></div><button class="ytp-subtitles-button" aria-pressed="true"></button></div>';
  setVideo({ currentTime: 1, playbackRate: 1, readyState: 4, paused: false });
  state = { videoId: VIDEO, on: true, live: false, track: EN };
  config = createDefaultConfig('zh-CN');
  alive = true;
  unwatch.mockReset();
  setEnabled.mockReset().mockResolvedValue(undefined);
  document.addEventListener(ASK_EVENT, answer);
});
afterEach(() => {
  runtime?.dispose();
  runtime = undefined;
  document.removeEventListener(ASK_EVENT, answer);
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  vi.useRealTimers();
});

describe('showing', () => {
  it('shows the original at once and the translation when it comes', async () => {
    const { sent } = await start();
    expect(shown()).toEqual(['One.', '', '']);
    expect(sent[0]?.payload).toMatchObject({ source: 'en', target: 'zh-CN', engine: 'google' });
    await sent[0]?.answer();
    expect(shown()).toEqual(['One.', 'T:One.', '']);
    const host = player().querySelector('div[data-et]');
    expect(host?.getAttribute('aria-hidden')).toBe('true');
    // No custom element: the page could read the closed root of one.
    expect(host?.localName).toBe('div');
    expect(host?.shadowRoot?.querySelector<HTMLElement>('.o')?.lang).toBe('en');
    expect(host?.shadowRoot?.querySelector<HTMLElement>('.t')?.lang).toBe('zh-CN');
  });

  it('changes on time between two timeupdates, and shows nothing in a pause', async () => {
    const { sent } = await start();
    await sent[0]?.answer();
    setVideo({ currentTime: 4 });
    vi.advanceTimersByTime(3000);
    expect(shown()).toBeUndefined();
    // Ours stay in charge: the player's own caption must not flash up in between.
    expect(active()).toBe(true);
    setVideo({ currentTime: 5 });
    vi.advanceTimersByTime(1000);
    expect(shown()).toEqual(['Two.', 'T:Two.', '']);
  });

  it('believes the clock of the video, not its own', async () => {
    await start();
    setVideo({ currentTime: 3.9 });
    vi.advanceTimersByTime(3000);
    expect(shown()).toEqual(['One.', '', '']);
  });

  it('sets no timer while paused or waiting for data', async () => {
    await start();
    setVideo({ paused: true });
    fire('pause');
    expect(vi.getTimerCount()).toBe(0);
    setVideo({ paused: false, readyState: 2 });
    fire('waiting');
    expect(vi.getTimerCount()).toBe(0);
    expect(shown()).toEqual(['One.', '', '']);
  });

  it('starts when the captions arrive later', async () => {
    const { store } = await start([]);
    expect(active()).toBe(false);
    store.put(file());
    expect(shown()).toEqual(['One.', '', '']);
  });
});

describe('when nothing is shown', () => {
  const playing = (change: Partial<State>) => () => {
    state = { ...(state as State), ...change };
    return [file()];
  };
  const track = (change: Partial<CaptionTrack>) => () => {
    state = { ...(state as State), track: { ...EN, ...change } };
    return [file(change)];
  };
  const cases: [string, () => CapturedCaptions[]][] = [
    [
      'the setting is off',
      () => {
        config.captions.enabled = false;
        return [file()];
      },
    ],
    [
      'an advertisement is on',
      () => {
        player().classList.add('ad-showing');
        return [file()];
      },
    ],
    [
      'the player does not answer',
      () => {
        state = undefined;
        return [file()];
      },
    ],
    ['captions are off', playing({ on: false })],
    ['the video is live', playing({ live: true })],
    ['the captions are of another video', () => [file({ videoId: OTHER })]],
    ['the captions are of another track', () => [file({ name: 'Commentary' })]],
    ['nothing in the file can be read', () => [file({ body: '{"wireMagic":"pb3"}' })]],
    ['the captions are in the target language', track({ lang: 'zh-Hans' })],
    ['YouTube translates them into the target language', track({ tlang: 'zh-Hans' })],
  ];
  it.each(cases)('%s', async (_name, arrange) => {
    const { sent } = await start(arrange());
    await playTo(2);
    expect(active()).toBe(false);
    expect(sent).toEqual([]);
  });

  it('makes sentences of the words of automatic captions', async () => {
    const track = { ...EN, kind: 'asr' };
    state = { ...(state as State), track };
    const words = (tStartMs: number, ...texts: string[]) => ({
      tStartMs,
      // On screen until the line after the next one: no measure of the speech.
      dDurationMs: 6000,
      segs: texts.map((utf8, i) => ({ utf8, tOffsetMs: i * 300 })),
    });
    const events = [
      words(0, 'the', ' human', ' voice'),
      { tStartMs: 900, aAppend: 1, segs: [{ utf8: '\n' }] },
      words(1000, 'is', ' an', ' instrument'),
      words(5000, 'we', ' all', ' play', ' it'),
    ];
    const { sent } = await start([file({ ...track, body: JSON.stringify({ events }) })]);
    expect(shown()?.[0]).toBe('the human voice is an instrument');
    expect(sent[0]?.payload.items.map(({ text }) => text)).toEqual([
      'the human voice is an instrument',
      'we all play it',
    ]);
    await playTo(4);
    expect(shown()).toBeUndefined();
    await playTo(5);
    expect(shown()?.[0]).toBe('we all play it');
  });

  it('translates traditional captions into simplified, and names an unknown language auto', async () => {
    const track = { ...EN, lang: 'zh-Hant' };
    state = { ...(state as State), track };
    const { sent } = await start([file(track)]);
    expect(sent[0]?.payload.source).toBe('zh-TW');
    runtime?.dispose();
    const rare = { ...EN, lang: 'tlh' };
    state = { ...(state as State), track: rare };
    const second = await start([file(rare)]);
    expect(second.sent[0]?.payload.source).toBe('auto');
  });

  it('sends nothing while paused or in the background', async () => {
    setVideo({ paused: true });
    const { sent } = await start();
    expect(shown()).toEqual(['One.', '', '']);
    expect(sent).toEqual([]);
    setVideo({ paused: false });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    fire('play');
    expect(sent).toEqual([]);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent).toHaveLength(1);
  });
});

describe('hiding and coming back', () => {
  it('keeps the translations through CC off and on', async () => {
    const { sent } = await start();
    await sent[0]?.answer();
    state = { ...(state as State), on: false, track: {} };
    button().setAttribute('aria-pressed', 'false');
    await settle();
    expect(active()).toBe(false);
    state = { ...(state as State), on: true, track: EN };
    button().setAttribute('aria-pressed', 'true');
    await settle();
    expect(shown()).toEqual(['One.', 'T:One.', '']);
    expect(sent).toHaveLength(1);
  });

  it('gives way to an advertisement, whose clock moves nothing', async () => {
    const { sent } = await start();
    player().classList.add('ad-showing');
    await settle();
    expect(active()).toBe(false);
    setVideo({ currentTime: 900 });
    fire('seeked');
    expect(sent[0]?.cancel).not.toHaveBeenCalled();
    await sent[0]?.answer();
    setVideo({ currentTime: 1 });
    player().classList.remove('ad-showing');
    await settle();
    expect(shown()).toEqual(['One.', 'T:One.', '']);
  });

  it('keeps everything while the player has no answer', async () => {
    const { sent } = await start();
    await sent[0]?.answer();
    const before = state;
    state = undefined;
    await playTo(1);
    expect(active()).toBe(false);
    state = before;
    await playTo(1);
    expect(shown()).toEqual(['One.', 'T:One.', '']);
    expect(sent).toHaveLength(1);
  });

  it('waits for the new picture after emptied', async () => {
    await start();
    setVideo({ readyState: 0 });
    fire('emptied');
    expect(active()).toBe(false);
    await playTo(1);
    expect(active()).toBe(false);
    setVideo({ readyState: 2 });
    fire('loadeddata');
    expect(shown()).toEqual(['One.', '', '']);
  });

  it('starts in the middle of a jump, after the only loadeddata of the video', async () => {
    setVideo({ readyState: 1 });
    await start();
    expect(active()).toBe(false);
    setVideo({ readyState: 4 });
    fire('seeked');
    expect(shown()).toEqual(['One.', '', '']);
  });

  it('stays up through a jump into what is not loaded yet', async () => {
    await start();
    setVideo({ readyState: 1, currentTime: 6 });
    vi.advanceTimersByTime(500);
    fire('waiting');
    expect(shown()).toEqual(['Two.', '', '']);
  });

  it('starts over with another video, and late results go nowhere', async () => {
    const { sent, store } = await start();
    const late = sent[0]?.chunk;
    state = { ...(state as State), videoId: OTHER };
    await playTo(1);
    expect(sent[0]?.cancel).toHaveBeenCalled();
    late?.({ id: '0', text: 'wrong', disposition: 'translated', cached: false });
    expect(active()).toBe(false);
    // The old video's captions once more, late.
    store.put(file({ body: body('Old.') }));
    expect(active()).toBe(false);
    store.put(file({ videoId: OTHER, body: body('New.') }));
    expect(shown()).toEqual(['New.', '', '']);
  });

  it('starts over with another track of the same language, or a changed file', async () => {
    const { sent, store } = await start([file(), file({ name: 'B', body: body('B.') })]);
    state = { ...(state as State), track: { ...EN, name: 'B' } };
    await playTo(1);
    expect(shown()).toEqual(['B.', '', '']);
    expect(sent[0]?.cancel).toHaveBeenCalled();
    store.put(file({ name: 'B', body: body('C.') }));
    expect(shown()).toEqual(['C.', '', '']);
    expect(sent[1]?.cancel).toHaveBeenCalled();
  });

  it.each([
    ['comes after the captions of a preview', false],
    ['replaces another one', true],
  ])('finds a player that %s, though the file is the same', async (_name, before) => {
    const page = document.body.innerHTML;
    if (!before) document.body.innerHTML = '';
    const { store } = await start();
    document.body.innerHTML = '';
    vi.advanceTimersByTime(500);
    document.dispatchEvent(new Event('visibilitychange'));
    document.body.innerHTML = page;
    setVideo({ currentTime: 6, playbackRate: 1, readyState: 4, paused: false });
    expect(active()).toBe(false);
    store.put(file());
    expect(shown()).toEqual(['Two.', '', '']);
  });
});

describe('settings', () => {
  it('off hides and cancels, on brings the translations back', async () => {
    const { sent } = await start();
    sent[0]?.chunk({ id: '0', text: '一', disposition: 'translated', cached: false });
    pushConfig((c) => (c.captions.enabled = false));
    expect(active()).toBe(false);
    expect(sent[0]?.cancel).toHaveBeenCalled();
    await settle();
    await playTo(1);
    expect(sent).toHaveLength(1);
    pushConfig((c) => (c.captions.enabled = true));
    expect(shown()).toEqual(['One.', '一', '']);
    expect(sent[1]?.ids).toEqual(['1', '2']);
  });

  it('off cancels during an advertisement too', async () => {
    const { sent } = await start();
    player().classList.add('ad-showing');
    await settle();
    pushConfig((c) => {
      c.captions.enabled = false;
    });
    expect(sent[0]?.cancel).toHaveBeenCalled();
  });

  it('another engine, style or target starts over; an unrelated change does not', async () => {
    const { sent } = await start();
    await sent[0]?.answer();
    pushConfig((c) => (c.ui.theme = 'dark'));
    expect(shown()).toEqual(['One.', 'T:One.', '']);
    expect(sent).toHaveLength(1);
    pushConfig((c) => (c.translation.engine = 'openai'));
    expect(shown()).toEqual(['One.', '', '']);
    expect(sent[1]?.payload.engine).toBe('openai');
    pushConfig((c) => (c.language.target = 'ja'));
    expect(sent[2]?.payload.target).toBe('ja');
    pushConfig((c) => (c.translation.style = 'style-aaaaaaaa'));
    expect(sent).toHaveLength(4);
  });
});

describe('jumps', () => {
  it('shows the right sentence at once and asks for it when the jump has settled', async () => {
    const texts = Array.from({ length: 80 }, (_, i) => `S${i}.`);
    const { sent } = await start([file({ body: body(...texts) })]);
    setVideo({ currentTime: 301 });
    fire('seeked');
    expect(shown()).toEqual(['S60.', '', '']);
    expect(sent[0]?.cancel).toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    await playTo(301.5);
    expect(sent[1]?.texts[0]).toBe('S60.');
    await sent[1]?.answer();
    expect(shown()).toEqual(['S60.', 'T:S60.', '']);
  });
});

describe('a sentence on several screens', () => {
  const part = (name: string) => `${name} ${'x'.repeat(50)}`;
  const said = (...names: string[]) => names.map(part).join(' ');
  /** a, b and c are one sentence with short pauses, d another one, e and f a third. */
  const texts = [part('a'), part('b'), `${part('c')}.`, 'D.', part('e'), `${part('f')}.`];
  const events = texts.map((utf8, i) => ({
    tStartMs: i * 5000,
    dDurationMs: i === 2 ? 4000 : 4700,
    segs: [{ utf8 }],
  }));
  const long = file({ body: JSON.stringify({ events }) });
  const first = `T:${said('a', 'b', 'c')}.`;
  const third = `T:${said('e', 'f')}.`;

  it('is asked for once, whole, and a translation without marks stays while the original moves on', async () => {
    const { sent } = await start([long]);
    expect(sent.map((request) => request.texts)).toEqual([
      [`${said('a', 'b', 'c')}.`, 'D.', `${said('e', 'f')}.`],
    ]);
    await sent[0]?.answer();
    for (const [seconds, original] of [
      [1, part('a')],
      [4.8, part('a')], // A breath in the middle of the sentence.
      [5, part('b')],
      [9.9, part('b')],
      [10, `${part('c')}.`],
    ] as const) {
      await playTo(seconds);
      expect(shown()).toEqual([original, first, '']);
    }
    await playTo(14.5);
    expect(shown()).toBeUndefined();
  });

  it('changes screens on time between two timeupdates', async () => {
    const { sent } = await start([long]);
    await sent[0]?.answer();
    setVideo({ currentTime: 5 });
    vi.advanceTimersByTime(4000);
    expect(shown()).toEqual([part('b'), first, '']);
  });

  it('does not lend its translation to the sentences after it', async () => {
    const { sent } = await start([long]);
    await sent[0]?.answer();
    await playTo(16);
    expect(shown()).toEqual(['D.', 'T:D.', '']);
    setVideo({ currentTime: 26 });
    fire('seeked');
    expect(shown()).toEqual([`${part('f')}.`, third, '']);
  });

  it('is asked for whole when playback starts in the middle of it', async () => {
    setVideo({ currentTime: 11 });
    const { sent } = await start([long]);
    expect(sent[0]?.texts[0]).toBe(`${said('a', 'b', 'c')}.`);
    await sent[0]?.answer();
    expect(shown()).toEqual([`${part('c')}.`, first, '']);
  });

  it('keeps its request until all of it has been said', async () => {
    const only = { events: events.slice(0, 3) };
    const { sent } = await start([file({ body: JSON.stringify(only) })]);
    await playTo(13);
    expect(sent[0]?.cancel).not.toHaveBeenCalled();
    await sent[0]?.answer();
    expect(shown()).toEqual([`${part('c')}.`, first, '']);
  });

  it('shows the clause of each screen where the translation has marks to part it at', async () => {
    const { sent } = await start([long]);
    const [whole, , other] = sent[0]?.ids ?? [];
    const reply = (id = '', text = '') =>
      sent[0]?.chunk({ id, text, disposition: 'translated', cached: false });
    await playTo(6);
    // It comes in the middle of the sentence: the clause of now, not the first.
    reply(whole, '甲甲甲甲，乙乙乙乙，丙丙丙丙。');
    reply(other, '戊戊戊戊，己己己己。');
    expect(shown()).toEqual([part('b'), '乙乙乙乙，', '']);
    for (const [seconds, translation] of [
      [1, '甲甲甲甲，'],
      [4.8, '甲甲甲甲，'],
      [5, '乙乙乙乙，'],
      [10, '丙丙丙丙。'],
      [21, '戊戊戊戊，'],
      [26, '己己己己。'],
    ] as const) {
      await playTo(seconds);
      expect(shown()?.[1]).toBe(translation);
    }
    expect(sent).toHaveLength(1);
  });

  it('parts each half of a sentence of four screens by its own screens', async () => {
    const four = ['a', 'b', 'c', 'd'].map((name, i) => ({
      tStartMs: i * 5000,
      dDurationMs: 4700,
      segs: [{ utf8: part(name) }],
    }));
    const { sent } = await start([file({ body: JSON.stringify({ events: four }) })]);
    expect(sent[0]?.texts).toEqual([said('a', 'b'), said('c', 'd')]);
    const reply = (index: number, text: string) =>
      sent[0]?.chunk({
        id: sent[0].ids[index] ?? '',
        text,
        disposition: 'translated',
        cached: false,
      });
    reply(0, '甲甲甲甲，乙乙乙乙，');
    reply(1, '丙丙丙丙，丁丁丁丁。');
    const seen: (string | undefined)[] = [];
    for (const seconds of [1, 6, 11, 16]) {
      await playTo(seconds);
      seen.push(shown()?.[1]);
    }
    expect(seen).toEqual(['甲甲甲甲，', '乙乙乙乙，', '丙丙丙丙，', '丁丁丁丁。']);
  });

  it('is put together anew for another target language: English runs longer', async () => {
    state = { ...(state as State), track: { ...EN, lang: 'fr' } };
    const { sent } = await start([{ ...long, lang: 'fr' }]);
    await sent[0]?.answer();
    pushConfig((c) => (c.language.target = 'en'));
    expect(shown()).toEqual([part('a'), '', '']);
    expect(sent[1]?.texts).toEqual([said('a', 'b'), `${part('c')}.`, 'D.', `${said('e', 'f')}.`]);
    await sent[1]?.answer();
    await playTo(11);
    expect(shown()).toEqual([`${part('c')}.`, `T:${part('c')}.`, '']);
  });
});

describe('failures', () => {
  const failure = error('provider/unauthorized', { userMessage: 'Bad key.' });

  it('keeps the original and says why, once per video, for 6 s', async () => {
    const { sent } = await start();
    await sent[0]?.fail(failure);
    expect(shown()?.[0]).toBe('One.');
    expect(shown()?.[2]).not.toBe('');
    vi.advanceTimersByTime(6000);
    expect(shown()).toEqual(['One.', '', '']);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent).toHaveLength(2);
    await sent[1]?.fail(failure);
    expect(shown()).toEqual(['One.', '', '']);
  });

  it('explains in a pause without the translation of what was said', async () => {
    const { sent } = await start();
    const [one = '', two = ''] = sent[0]?.ids ?? [];
    sent[0]?.chunk({ id: one, text: '一。', disposition: 'translated', cached: false });
    sent[0]?.chunk({ id: two, error: failure });
    await playTo(3);
    expect(shown()?.[1]).toBe('一。');
    await playTo(4.5);
    expect(shown()?.slice(0, 2)).toEqual(['', '']);
  });

  it('keeps the explanation until the tab is looked at', async () => {
    const { sent } = await start();
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await sent[0]?.fail(failure);
    vi.advanceTimersByTime(20_000);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await sent[1]?.fail(failure);
    expect(shown()?.[2]).not.toBe('');
    vi.advanceTimersByTime(6000);
    expect(shown()?.[2]).toBe('');
  });

  it('does not take a player without an answer for CC off', async () => {
    const { sent } = await start();
    await sent[0]?.fail(failure);
    const before = state;
    state = undefined;
    await playTo(1);
    state = before;
    await playTo(1);
    expect(sent).toHaveLength(1);
  });

  it('explains again for another video', async () => {
    const { sent, store } = await start();
    await sent[0]?.fail(failure);
    vi.advanceTimersByTime(6000);
    state = { ...(state as State), videoId: OTHER };
    store.put(file({ videoId: OTHER }));
    await sent[1]?.fail(failure);
    expect(shown()?.[2]).not.toBe('');
  });

  it('keeps the explanation for after an advertisement', async () => {
    const { sent } = await start();
    player().classList.add('ad-showing');
    await settle();
    await sent[0]?.fail(failure);
    vi.advanceTimersByTime(30_000);
    player().classList.remove('ad-showing');
    await settle();
    expect(shown()?.[2]).not.toBe('');
  });

  it.each([
    [
      'CC off and on',
      () => {
        state = { ...(state as State), on: false };
        fire('play');
        state = { ...(state as State), on: true };
        fire('play');
      },
    ],
    ['any change of the settings', () => pushConfig((c) => (c.ui.theme = 'dark'))],
    ['the tab becoming visible', () => document.dispatchEvent(new Event('visibilitychange'))],
  ])('tries again after %s', async (_name, act) => {
    const { sent } = await start();
    await sent[0]?.fail(failure);
    await playTo(1);
    expect(sent).toHaveLength(1);
    act();
    expect(sent).toHaveLength(2);
  });

  it('gives a file up when showing it throws, and brings the player back', async () => {
    const { store } = await start([]);
    const append = vi.spyOn(player(), 'append').mockImplementation(() => {
      throw new Error('changed');
    });
    store.put(file());
    expect(active()).toBe(false);
    append.mockRestore();
    await playTo(1);
    expect(active()).toBe(false);
    store.put(file({ body: body('Fresh.') }));
    expect(shown()).toEqual(['Fresh.', '', '']);
  });
});

describe('the end', () => {
  it('cleans up once the extension is gone, even if unsubscribing throws', async () => {
    const { port, sent } = await start();
    unwatch.mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });
    alive = false;
    await playTo(1);
    expect(active()).toBe(false);
    expect(player().querySelector('div[data-et]')).toBeNull();
    expect(document.querySelector('style[data-et]')).toBeNull();
    expect(port.dispose).toHaveBeenCalled();
    alive = true;
    await playTo(6);
    expect(active()).toBe(false);
    expect(sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores video events made up by the page', async () => {
    runtime?.dispose();
    const { port, sent } = fakePort();
    const store = createCaptionsStore();
    runtime = createCaptionsSession({
      deps: {
        store,
        getConfig: async () => config,
        watchConfig: () => unwatch,
        setEnabled,
        alive: () => true,
      },
      port,
      env: { win: window as Window & typeof globalThis, shadowMode: 'open' },
    });
    await settle();
    setVideo({ paused: true });
    store.put(file());
    setVideo({ paused: false });
    fire('play');
    fire('seeked');
    expect(sent).toEqual([]);
  });
});

describe('the switch in the player', () => {
  const click = async () => {
    toggle()?.click();
    await settle();
  };

  it('sits before the CC button and says what a click does', async () => {
    await start();
    expect(toggle()?.nextElementSibling).toBe(button());
    expect(toggle()?.className).toBe('ytp-button');
    expect(toggle()?.title).toBe('关闭双语字幕');
    expect(toggle()?.getAttribute('aria-label')).toBe('关闭双语字幕');
    await click();
    expect(toggle()?.title).toBe('开启双语字幕');
    expect(toggle()?.getAttribute('aria-label')).toBe('开启双语字幕');
  });

  it('turns the captions off at once, stops what is being asked, and saves it', async () => {
    const { sent } = await start();
    await click();
    expect(shown()).toBeUndefined();
    expect(active()).toBe(false);
    expect(sent[0]?.cancel).toHaveBeenCalled();
    expect(setEnabled.mock.calls).toEqual([[false]]);
    await playTo(6);
    expect(shown()).toBeUndefined();
    expect(sent).toHaveLength(1);
    // The settings follow: nothing more to do.
    pushConfig((c) => (c.captions.enabled = false));
    expect(shown()).toBeUndefined();
    await click();
    expect(shown()?.[0]).toBe('Two.');
    expect(sent).toHaveLength(2);
    expect(setEnabled.mock.calls).toEqual([[false], [true]]);
  });

  it('is there while the setting is off, and asks for nothing until it is clicked', async () => {
    config.captions.enabled = false;
    const { sent } = await start();
    expect(toggle()?.title).toBe('开启双语字幕');
    await playTo(6);
    expect(active()).toBe(false);
    expect(sent).toEqual([]);
    await click();
    expect(shown()?.[0]).toBe('Two.');
    expect(sent).toHaveLength(1);
  });

  it('keeps its word when another setting changes, or when it could not be saved', async () => {
    await start();
    setEnabled.mockRejectedValue(new Error('no'));
    await click();
    pushConfig((c) => (c.ui.theme = 'dark'));
    await playTo(6);
    expect(shown()).toBeUndefined();
    expect(toggle()?.title).toBe('开启双语字幕');
    // The setting itself, changed elsewhere, overrules it.
    pushConfig((c) => (c.captions.enabled = false));
    pushConfig((c) => (c.captions.enabled = true));
    expect(shown()?.[0]).toBe('Two.');
    expect(toggle()?.title).toBe('关闭双语字幕');
  });

  it.each<[string, Partial<State>, string?]>([
    ['CC off', { on: false }],
    ['live', { live: true }],
    ['captions in the target language', { track: { ...EN, lang: 'zh-Hans' } }],
    ['an advertisement', {}, 'ad-showing'],
  ])('is gone with nothing to switch: %s', async (_, change, playerClass = '') => {
    await start();
    expect(toggle()).not.toBeNull();
    Object.assign(state as State, change);
    player().className = playerClass;
    await playTo(2);
    expect(toggle()).toBeNull();
  });

  it('follows the CC button when the player replaces its controls', async () => {
    await start();
    const row = document.createElement('div');
    row.innerHTML = '<button class="ytp-subtitles-button" aria-pressed="true"></button>';
    button().remove();
    player().append(row);
    await playTo(2);
    expect(toggle()?.parentNode).toBe(row);
    expect(document.querySelectorAll('[data-et="captions-button"]')).toHaveLength(1);
  });

  it('stays put when something else is placed next to CC', async () => {
    await start();
    const other = document.createElement('button');
    button().before(other);
    await playTo(2);
    expect(toggle()?.nextElementSibling).toBe(other);
  });

  it('goes with the CC button, the captions stay', async () => {
    await start();
    button().remove();
    await playTo(2);
    expect(shown()?.[0]).toBe('One.');
    expect(toggle()).toBeNull();
  });

  it('is not turned back by its own clicks being saved', async () => {
    const { sent } = await start();
    const saved: (() => void)[] = [];
    setEnabled.mockImplementation(() => new Promise<void>((done) => saved.push(done)));
    // Off, on, off, faster than the background saves them.
    await click();
    await click();
    await click();
    const asked = sent.length;
    for (const enabled of [false, true, false]) {
      pushConfig((c) => (c.captions.enabled = enabled));
      expect(shown()).toBeUndefined();
      saved.shift()?.();
      await settle();
    }
    expect(sent).toHaveLength(asked);
    // All saved: the setting counts again.
    pushConfig((c) => (c.captions.enabled = true));
    expect(shown()?.[0]).toBe('One.');
  });

  it('goes with the extension', async () => {
    await start();
    alive = false;
    await click();
    expect(toggle()).toBeNull();
    expect(setEnabled).not.toHaveBeenCalled();
  });

  it('ignores a click made up by the page', async () => {
    const store = createCaptionsStore();
    store.put(file());
    runtime = createCaptionsSession({
      deps: {
        store,
        getConfig: async () => config,
        watchConfig: () => unwatch,
        setEnabled,
        alive: () => true,
      },
      port: fakePort().port,
      env: { win: window as Window & typeof globalThis, shadowMode: 'open' },
    });
    await settle();
    await click();
    expect(active()).toBe(true);
    expect(setEnabled).not.toHaveBeenCalled();
  });
});

describe('the resident watcher', () => {
  function watch(factory = vi.fn(() => ({ dispose: vi.fn() }))) {
    const loadFactory = vi.fn(async () => factory);
    startCaptionsWatch({
      doc: document,
      getConfig: async () => config,
      watchConfig: () => unwatch,
      setEnabled,
      alive: () => alive,
      loadFactory,
    });
    const send = async (message: unknown) => {
      document.dispatchEvent(new CustomEvent(CAPTIONS_EVENT, { detail: JSON.stringify(message) }));
      await settle();
    };
    return { factory, loadFactory, send };
  }

  it('loads the runtime once, with the first captions', async () => {
    const t = watch();
    await t.send({ nonsense: true });
    expect(t.loadFactory).not.toHaveBeenCalled();
    await t.send(file());
    await t.send(file({ videoId: OTHER }));
    expect(t.factory).toHaveBeenCalledOnce();
  });

  it('loads it with the setting off too: the switch in the player needs it', async () => {
    config.captions.enabled = false;
    const t = watch();
    await t.send(file());
    expect(t.factory).toHaveBeenCalledOnce();
  });

  it('tries a failed load again with the next captions', async () => {
    const t = watch();
    t.loadFactory.mockRejectedValueOnce(new Error('no'));
    await t.send(file());
    expect(t.factory).not.toHaveBeenCalled();
    await t.send(file({ videoId: OTHER }));
    expect(t.factory).toHaveBeenCalledOnce();
  });

  it('stops listening once the extension is gone', async () => {
    const t = watch();
    alive = false;
    await t.send(file());
    alive = true;
    await t.send(file());
    expect(t.loadFactory).not.toHaveBeenCalled();
  });
});
