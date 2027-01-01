import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CaptionsHandler,
  type Harness,
  launch,
  mockTranslate,
  trackTests,
  waitFor,
} from './harness';
import { prepare } from './support';

// M5: bilingual YouTube captions, on a stand-in for a watch page (tests/fixtures/
// youtube-watch.html). YouTube gives an automated browser no caption text, so the real player
// is checked by hand (docs/plans/m5-youtube-captions.md, 手验). Chinese UI.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'zh_CN' });
});
beforeEach(() => prepare(h, { clearCache: true }));
afterAll(() => h?.close());

const A = 'AAAAAAAAAAA';
const B = 'BBBBBBBBBBB';

/** 80 sentences: one every 5 s, spoken for 4.9 s. */
const captions = (label: string) =>
  JSON.stringify({
    events: Array.from({ length: 80 }, (_, i) => ({
      tStartMs: i * 5000,
      dDurationMs: 4900,
      segs: [{ utf8: `${label} number\n${i} here.` }],
    })),
  });
const line = (label: string, index: number) => `${label} number ${index} here.`;
const byVideo: CaptionsHandler = (query) => captions(query.get('v') === A ? 'Alpha' : 'Beta');

/** The captions on show as [original, translation, notice]; null while they are hidden. */
async function shown(): Promise<string[] | null> {
  const active = await h.evaluate<boolean>(
    `document.querySelector('#movie_player').hasAttribute('data-et-captions')`,
  );
  if (!active) return null;
  return h.shadow<string[] | null>(
    'div[data-et]',
    `(root) => {
      const box = root.querySelector('.b');
      return box.hidden ? null : ['.o', '.t', '.n'].map((name) => root.querySelector(name).textContent);
    }`,
  );
}
const waitShown = (label: string, index: number, timeout = 10_000) =>
  waitFor(
    async () => {
      const [original, translation] = (await shown()) ?? [];
      const source = line(label, index);
      return original === source && translation === mockTranslate(source);
    },
    { timeout, message: `${label} ${index} in two languages` },
  );
const nativeVisible = () =>
  h.evaluate<boolean>(
    `getComputedStyle(document.querySelector('.ytp-caption-window-container')).display !== 'none'`,
  );
const waitNative = () => waitFor(nativeVisible, { message: "the player's own captions" });
/** Long enough for the checks that run with playback (every 500 ms). */
const moment = () => new Promise((done) => setTimeout(done, 1200));

async function setCaptions(enabled: boolean) {
  const options = await h.extPage('options.html');
  await options.send('config.patch', [{ path: 'captions.enabled', value: enabled }]);
  await options.close();
}

describe('YouTube captions', () => {
  it('shows both languages in place of the player captions, asking for a minute only', async () => {
    await h.openYouTube(byVideo);
    await h.evaluate(`fake.load('${A}')`);
    await waitShown('Alpha', 0);
    expect(await nativeVisible()).toBe(false);
    const asked = h.google.texts.length;
    expect(asked).toBeGreaterThan(10);
    expect(asked).toBeLessThan(16);
    // The same file again: nothing is asked twice (nor hidden by the cache, now empty).
    await prepare(h, { clearCache: true });
    await h.evaluate('fake.requestCaptions()');
    await moment();
    expect(new Set(h.google.texts).size).toBe(h.google.texts.length);
    // The next sentence comes by itself.
    await waitShown('Alpha', 1);
    // Above the controls, clear of them when they show.
    const bottom = () =>
      h.shadow<number>(
        'div[data-et]',
        `(root) => root.querySelector('.b').getBoundingClientRect().bottom`,
      );
    expect(await bottom()).toBeCloseTo(540 - 32, 0);
    await h.evaluate(`document.querySelector('#movie_player').classList.remove('ytp-autohide')`);
    expect(await bottom()).toBeCloseTo(540 - 72, 0);
  });

  it('follows the CC button without asking again', async () => {
    await h.openYouTube(byVideo);
    await h.evaluate(`fake.load('${A}')`);
    await waitShown('Alpha', 0);
    const asked = h.google.texts.length;
    await h.evaluate('fake.captions(false)');
    await waitNative();
    await prepare(h, { clearCache: true });
    await h.evaluate('fake.captions(true), fake.seek(1)');
    await waitShown('Alpha', 0);
    expect(new Set(h.google.texts).size).toBe(h.google.texts.length);
    expect(h.google.texts.length).toBeLessThanOrEqual(asked + 2);
  });

  it('never shows the last video after a change, however late its captions come', async () => {
    let release = (_: string) => {};
    const slow = new Promise<string>((done) => {
      release = done;
    });
    await h.openYouTube((query) => (query.get('v') === A ? slow : byVideo(query)));
    await h.evaluate(`fake.load('${A}')`);
    await h.evaluate(`fake.load('${B}')`);
    await waitShown('Beta', 0);
    release(captions('Alpha'));
    await moment();
    expect((await shown())?.[0]).toMatch(/^Beta/);
    expect(h.google.texts.some((text) => text.startsWith('Alpha'))).toBe(false);
  });

  it('gives way to an advertisement and comes back after it', async () => {
    await h.openYouTube(byVideo);
    await h.evaluate(`fake.load('${A}')`);
    await waitShown('Alpha', 0);
    const ad = (on: boolean) =>
      h.evaluate(`document.querySelector('#movie_player').classList.toggle('ad-showing', ${on})`);
    await ad(true);
    await waitNative();
    await moment();
    expect(await shown()).toBeNull();
    await ad(false);
    await waitFor(async () => (await shown())?.[1], { message: 'the captions to come back' });
  });

  it('makes sentences of automatic captions, which come word by word', async () => {
    // Two lines to a sentence, and a pause of 2 s after it, as in a real file: no full stops.
    const spoken = (first: string, second: string, at: number) =>
      [first, second].flatMap((text, i) => [
        {
          tStartMs: at + i * 1500,
          dDurationMs: 5000,
          segs: text.split(' ').map((word, n) => ({
            utf8: n ? ` ${word}` : word,
            ...(n && { tOffsetMs: n * 300 }),
          })),
        },
        { tStartMs: at + i * 1500 + 1400, aAppend: 1, segs: [{ utf8: '\n' }] },
      ]);
    const automatic = JSON.stringify({
      events: Array.from({ length: 40 }, (_, i) =>
        spoken('the human voice is', `an instrument ${i} indeed`, i * 5000),
      ).flat(),
    });
    await h.openYouTube(() => automatic);
    await h.evaluate(`fake.state.track.kind = 'asr', fake.load('${A}')`);
    const first = 'the human voice is an instrument 0 indeed';
    await waitFor(async () => (await shown())?.[1] === mockTranslate(first), {
      message: 'the first sentence in two languages',
    });
    expect((await shown())?.[0]).toBe(first);
    expect(await nativeVisible()).toBe(false);
    expect(
      h.google.texts.every((text) => /^the human voice is an instrument \d+ indeed$/.test(text)),
    ).toBe(true);
  });

  it('translates a sentence of three screens as one, and holds it still', async () => {
    // 21 words, 400 ms apart, and a full stop: too long for one screen, and for two.
    const words = Array.from({ length: 21 }, (_, i) => `sentence${i}${i === 20 ? '.' : ''}`);
    const events = Array.from({ length: 5 }, (_, i) => ({
      tStartMs: i * 15_000,
      dDurationMs: 9000,
      segs: words.map((word, n) => ({
        utf8: n ? ` ${word}` : word,
        ...(n && { tOffsetMs: n * 400 }),
      })),
    }));
    await h.openYouTube(() => JSON.stringify({ events }));
    await h.evaluate(`fake.state.track.kind = 'asr', fake.load('${A}')`);
    const whole = words.join(' ');
    const seen = new Map<string, string>();
    await waitFor(
      async () => {
        const [original = '', translation] = (await shown()) ?? [];
        if (translation === mockTranslate(whole)) {
          const place = await h.shadow<string>(
            'div[data-et]',
            `(root) => {
              const { left, top, width, height } = root.querySelector('.t').getBoundingClientRect();
              return [root.querySelector('.o').textContent, left, top, width, height].join('|');
            }`,
          );
          const [at = '', ...box] = place.split('|');
          seen.set(at, box.join());
        }
        return original.endsWith('sentence20.') && seen.size === 3;
      },
      { timeout: 20_000, message: 'three screens under one translation' },
    );
    expect([...seen.keys()].join(' ')).toBe(whole);
    expect(new Set(seen.values()).size).toBe(1);
    expect(new Set(h.google.texts)).toEqual(new Set([whole]));
  });

  it('parts the translation among the screens where it has commas', async () => {
    const words = Array.from(
      { length: 21 },
      (_, i) => `sentence${i}${i === 20 ? '.' : i % 7 === 6 ? ',' : ''}`,
    );
    const events = Array.from({ length: 5 }, (_, i) => ({
      tStartMs: i * 15_000,
      dDurationMs: 9000,
      segs: words.map((word, n) => ({
        utf8: n ? ` ${word}` : word,
        ...(n && { tOffsetMs: n * 400 }),
      })),
    }));
    await h.openYouTube(() => JSON.stringify({ events }));
    await h.evaluate(`fake.state.track.kind = 'asr', fake.load('${A}')`);
    const seen = new Map<string, string>();
    await waitFor(
      async () => {
        const [original = '', translation] = (await shown()) ?? [];
        if (translation) seen.set(original, translation);
        return original.endsWith('sentence20.') && seen.size === 3;
      },
      { timeout: 20_000, message: 'three screens, each with its own clause' },
    );
    const clauses = [0, 7, 14].map((from) => words.slice(from, from + 7).join(' '));
    expect([...seen.keys()]).toEqual(clauses);
    expect([...seen.values()]).toEqual(
      clauses.map((clause, i) =>
        i ? mockTranslate(clause).replace('【MOCK】', '') : mockTranslate(clause),
      ),
    );
    expect(new Set(h.google.texts)).toEqual(new Set([words.join(' ')]));
  });

  it('leaves captions in the target language to the player', async () => {
    await h.openYouTube(byVideo);
    await h.evaluate(`fake.state.track.lang = 'zh-Hans', fake.load('${A}')`);
    await moment();
    expect(await nativeVisible()).toBe(true);
    expect(h.google.texts).toEqual([]);
  });

  it('keeps the original when translation fails, says so, and recovers', async () => {
    h.mockGoogle(() => 403);
    try {
      await h.openYouTube(byVideo);
      await h.evaluate(`fake.load('${A}')`);
      await waitFor(async () => (await shown())?.[2]?.startsWith('字幕翻译失败：'), {
        timeout: 20_000,
        message: 'the notice',
      });
      expect((await shown())?.slice(0, 2)).toEqual([expect.stringMatching(/^Alpha/), '']);
      await waitFor(async () => (await shown())?.[2] === '', { message: 'the notice to go' });
    } finally {
      h.mockGoogle();
    }
    await h.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
    await waitFor(async () => (await shown())?.[1], { timeout: 20_000, message: 'a translation' });
  });

  it('asks for nothing while the setting is off, and starts once it is on', async () => {
    await setCaptions(false);
    try {
      await h.openYouTube(byVideo);
      await h.evaluate(`fake.load('${A}')`);
      await moment();
      expect(await nativeVisible()).toBe(true);
      expect(h.google.texts).toEqual([]);
    } finally {
      await setCaptions(true);
    }
    await waitFor(async () => (await shown())?.[1], { message: 'the captions to start' });
    await setCaptions(false);
    await waitNative();
    await setCaptions(true);
  });

  it('is switched in the player, and stays off after a reload', async () => {
    const TOGGLE = '[data-et="captions-button"]';
    const label = () =>
      h.evaluate<string | null>(`document.querySelector('${TOGGLE}')?.ariaLabel ?? null`);
    try {
      await h.openYouTube(byVideo);
      await h.evaluate(`fake.load('${A}')`);
      await waitShown('Alpha', 0);
      expect(await label()).toBe('关闭双语字幕');
      // A click made up by the page does nothing, nor does one it has a label pass on.
      await h.evaluate(`(() => {
        const toggle = document.querySelector('${TOGGLE}');
        toggle.click();
        toggle.id = 'planted';
        const label = Object.assign(document.createElement('label'), { htmlFor: 'planted' });
        document.body.append(label);
        label.click();
        label.remove();
      })()`);
      await moment();
      expect(await nativeVisible()).toBe(false);
      await h.trustedClick(TOGGLE);
      await waitNative();
      expect(await label()).toBe('开启双语字幕');

      await h.openYouTube(byVideo);
      await h.evaluate(`fake.load('${B}')`);
      await waitFor(async () => (await label()) === '开启双语字幕', { message: 'the switch, off' });
      await moment();
      expect(await nativeVisible()).toBe(true);
      expect(h.google.texts.filter((text) => text.startsWith('Beta'))).toEqual([]);

      await h.trustedClick(TOGGLE);
      await waitShown('Beta', 0);
      await h.evaluate('fake.captions(false)');
      await waitFor(async () => (await label()) === null, { message: 'the switch to go' });
    } finally {
      await setCaptions(true);
    }
  });

  it('stays with the clock through jumps, and fills in what a jump cancelled', async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    h.mockGoogle(async (text) => {
      if (/number \d here/.test(text)) await gate;
      return undefined;
    });
    try {
      await h.openYouTube(byVideo);
      await h.evaluate(`fake.load('${A}')`);
      await waitFor(() => h.google.texts.includes(line('Alpha', 0)), { message: 'a request' });
      await h.evaluate('fake.seek(300)');
      await waitShown('Alpha', 60);
      release();
      await h.evaluate('fake.seek(0)');
      await waitShown('Alpha', 0);
    } finally {
      release();
      h.mockGoogle();
    }
  });

  it('keeps the extension ID out of ordinary stack traces, and the translations out of reach', async () => {
    await h.openYouTube(byVideo);
    const stacks = await h.evaluate<string>(`(() => {
      const xhr = new XMLHttpRequest();
      let own = '';
      xhr.open('GET', { toString() { own = new Error().stack; return '/watch'; } });
      try { xhr.open(); } catch (error) { return own + error.stack; }
    })()`);
    expect(stacks).toContain('captions-tap.js');
    expect(stacks).not.toContain(h.extensionId);
    // A page can define any custom element, and see into a closed root of its own.
    await h.evaluate(`fake.load('${A}')`);
    await waitShown('Alpha', 0);
    const hosts = await h.evaluate<string[]>(
      `[...document.querySelectorAll('#movie_player *')].map((node) => node.localName).filter((name) => name.includes('-'))`,
    );
    expect(hosts).toEqual([]);
  });

  it('leaves a file it cannot read to the player', async () => {
    await h.openYouTube(() => '{"wireMagic":"pb3","events":[{"tStartMs":0}]}');
    await h.evaluate(`fake.load('${A}')`);
    await moment();
    expect(await nativeVisible()).toBe(true);
    expect(h.google.texts).toEqual([]);
  });

  it('gives the player its captions back once the extension is reloaded', async () => {
    await h.openYouTube(byVideo);
    await h.evaluate(`fake.load('${A}')`);
    await waitShown('Alpha', 0);
    await h.reloadExtension();
    await waitNative();
    expect(await h.evaluate(`document.querySelector('#movie_player [data-et]')`)).toBeNull();
  });
});

describe('the transcript', () => {
  const PANEL = 'div[data-et=captions-list]';
  const LIST_BUTTON = '[data-et="captions-list-button"]';
  const SELECTION = 'et-selection';
  const list = <T>(fn: string) => h.shadow<T>(PANEL, fn);
  const isOpen = () => h.evaluate<boolean>(`!!document.querySelector('[data-et="captions-list"]')`);
  /** A line as [original, translation]. */
  const row = (index: number) =>
    list<string[]>(
      `(root) => [...root.querySelectorAll('.r')[${index}].querySelectorAll('.b > *')].map((e) => e.textContent)`,
    );
  const count = () => list<number>(`(root) => root.querySelectorAll('.r').length`);
  const waitRow = (label: string, index: number) =>
    waitFor(
      async () => {
        const source = line(label, index);
        const [original, translation] = await row(index);
        return original === source && translation === mockTranslate(source);
      },
      { message: `line ${label} ${index} in two languages` },
    );
  /** The middle of an element in the transcript, in the viewport. */
  const point = (selector: string, index = 0) =>
    list<{ x: number; y: number }>(
      `(root) => {
        const r = root.querySelectorAll('${selector}')[${index}].getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }`,
    );
  /** Goes to a video as YouTube does: a new address, then a new file in the same player. */
  const goTo = (videoId: string) =>
    h.evaluate(`(() => {
      history.pushState(null, '', '/watch?v=${videoId}');
      document.dispatchEvent(new Event('yt-navigate-finish'));
      return fake.load('${videoId}');
    })()`);
  async function openList(videoId = A) {
    await h.openYouTube(byVideo);
    await goTo(videoId);
    await waitFor(() => h.evaluate(`!!document.querySelector('${LIST_BUTTON}')`), {
      message: 'the list button',
    });
    await h.trustedClick(LIST_BUTTON);
    await waitFor(isOpen, { message: 'the transcript' });
    // Nothing can be clicked or selected reliably while it slides in.
    await list(
      `(root) => Promise.all(root.getAnimations().map(({ finished }) => finished)).then(() => true)`,
    );
  }
  const wheel = async (deltaY: number) =>
    h.input('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      ...(await point('.l')),
      deltaX: 0,
      deltaY,
    });
  const key = async (name: string) => {
    for (const type of ['keyDown', 'keyUp']) {
      await h.input('Input.dispatchKeyEvent', { type, key: name, code: name });
    }
  };

  it('lists both languages beside the video, and jumps to a line', async () => {
    await openList();
    await waitRow('Alpha', 0);
    expect(await count()).toBe(80);
    const place = await list<Record<string, unknown>>(
      `(root) => {
        const r = root.host.getBoundingClientRect();
        const style = getComputedStyle(root.host);
        const text = getComputedStyle(root.querySelector('.b > div + div')).color;
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, z: style.zIndex, display: style.display, red: text === 'rgb(255, 0, 0)' };
      }`,
    );
    // Clear of the player, and whatever the page says about every <div>.
    expect(place).toEqual({
      left: expect.any(Number),
      top: 64,
      right: 1264,
      bottom: await h.evaluate<number>('innerHeight'),
      z: '2019',
      display: 'block',
      red: false,
    });
    expect(place.left).toBeGreaterThanOrEqual(960 + 12);
    // Nothing of the recommendations shows around it.
    const under = await h.evaluate<number>(
      `document.querySelector('#secondary').getBoundingClientRect().left`,
    );
    expect(place.left).toBeLessThanOrEqual(under - 4);
    await h.evaluate(`document.querySelector('video').pause()`);
    await h.trustedClick(await point('.m', 3));
    await waitFor(() => h.evaluate(`!document.querySelector('video').paused`), {
      message: 'the video to play',
    });
    const time = await h.evaluate<number>(`document.querySelector('video').currentTime`);
    expect(time).toBeGreaterThanOrEqual(15);
    expect(time).toBeLessThan(18);
    await waitFor(
      async () => (await list(`(root) => root.querySelector('[aria-current]').dataset.i`)) === '3',
      { message: 'the mark' },
    );
    await h.trustedClick(LIST_BUTTON);
    await waitFor(async () => !(await isOpen()), { message: 'the transcript to go' });
  });

  it('translates what is scrolled to, and only then, with the video paused and captions off', async () => {
    await openList();
    await waitRow('Alpha', 0);
    await h.evaluate(`document.querySelector('video').pause()`);
    await h.evaluate('fake.captions(false)');
    await waitNative();
    await moment();
    expect(h.google.texts).not.toContain(line('Alpha', 50));
    await wheel(3000);
    await waitFor(() => list(`(root) => !root.querySelector('.c').hidden`), {
      message: 'the way back',
    });
    const first = await waitFor(
      async () =>
        list<number>(
          `(root) => {
            const box = root.querySelector('.l').getBoundingClientRect();
            const rows = [...root.querySelectorAll('.r')];
            return rows.findIndex((r) => r.getBoundingClientRect().top >= box.top);
          }`,
        ),
      { message: 'the first line on view' },
    );
    expect(first).toBeGreaterThan(20);
    await waitRow('Alpha', first);
    expect(new Set(h.google.texts).size).toBe(h.google.texts.length);
    await h.trustedClick(await point('.c'));
    await waitFor(() => list(`(root) => root.querySelector('.l').scrollTop < 5`), {
      message: 'the current line',
    });
  });

  it('never shows the last video after a change, and closes off the watch page', async () => {
    await openList();
    await waitRow('Alpha', 0);
    await goTo(B);
    await waitFor(async () => (await count()) === 80 && (await row(0))[0] === line('Beta', 0), {
      message: 'the lines of the new video',
    });
    await waitRow('Beta', 0);
    await h.evaluate(`(() => {
      document.querySelector('video').pause();
      history.pushState(null, '', '/');
      document.dispatchEvent(new Event('yt-navigate-finish'));
    })()`);
    await waitFor(async () => !(await isOpen()), { message: 'the transcript to go' });
    expect(await h.evaluate(`document.querySelector('${LIST_BUTTON}')`)).toBeNull();
  });

  // A browser under remote control grants no full screen, so our side is told there is one; that
  // the list cannot scroll meanwhile, and has to catch up, is real. The rest is for hand.
  it('hides in full screen and is at the current line after it, playing or paused', async () => {
    await openList();
    await waitRow('Alpha', 0);
    const cover = (on: boolean) =>
      h.evalInContentWorld(`(() => {
        const value = ${on} ? document.querySelector('#movie_player') : null;
        Object.defineProperty(document, 'fullscreenElement', { value, configurable: true });
        document.dispatchEvent(new Event('fullscreenchange'));
      })()`);
    const display = () => list<string>('(root) => getComputedStyle(root.host).display');
    /** The current line, if it is on view. */
    const current = () =>
      list<string | undefined>(
        `(root) => {
          const box = root.querySelector('.l').getBoundingClientRect();
          const row = root.querySelector('[aria-current]');
          const { top, bottom, height } = row.getBoundingClientRect();
          return height > 0 && top >= box.top && bottom <= box.bottom ? row.dataset.i : undefined;
        }`,
      );
    for (const [seconds, index] of [
      [202, '40'],
      [352, '70'],
    ]) {
      await cover(true);
      expect(await display()).toBe('none');
      expect(await h.evaluate(`document.querySelector('${LIST_BUTTON}')`)).toBeNull();
      await h.evaluate(`fake.seek(${seconds})`);
      await moment();
      await cover(false);
      expect(await display()).toBe('block');
      expect(await current()).toBe(index);
      // The second time around, nothing moves by itself.
      await h.evaluate(`document.querySelector('video').pause()`);
    }
  });

  it('follows the theme of the page', async () => {
    await openList();
    await waitRow('Alpha', 0);
    await h.evaluate(`document.querySelector('video').pause()`);
    const background = () =>
      list<string>(`(root) => getComputedStyle(root.querySelector('.p')).backgroundColor`);
    const light = await background();
    await h.evaluate(`document.documentElement.setAttribute('dark', '')`);
    await h.evaluate(`document.querySelector('video').play()`);
    await waitFor(async () => (await background()) !== light, { message: 'the dark theme' });
  });

  it('is worked by key, and keeps its keys from the player', async () => {
    await openList();
    await waitRow('Alpha', 0);
    await key('Escape');
    expect(await isOpen()).toBe(true);
    await h.evaluate(`(() => {
      window.heard = [];
      document.addEventListener('keydown', (event) => window.heard.push(event.key));
      document.querySelector('video').pause();
      document.querySelector('${LIST_BUTTON}').focus();
    })()`);
    const press = async (name: string, more = {}) => {
      await h.input('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, ...more });
      await h.input('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name });
    };
    const enter = { text: '\r', windowsVirtualKeyCode: 13 };
    await press('Enter', enter);
    await waitFor(async () => !(await isOpen()), { message: 'the transcript to go' });
    await press('Enter', enter);
    await waitFor(isOpen, { message: 'the transcript' });
    await h.evaluate('window.heard.length = 0');
    const focused = () => list<string>(`(root) => root.activeElement?.textContent ?? ''`);
    await waitFor(async () => (await focused()) === '0:00', { message: 'the current line' });
    await key('ArrowDown');
    await key('ArrowDown');
    expect(await focused()).toBe('0:10');
    await press('Enter', enter);
    await waitFor(() => h.evaluate(`document.querySelector('video').currentTime >= 10`), {
      message: 'the jump',
    });
    await key('Escape');
    await waitFor(async () => !(await isOpen()), { message: 'the transcript to go' });
    expect(await h.evaluate('window.heard')).toEqual([]);
    expect(await h.evaluate(`document.activeElement.dataset.et`)).toBe('captions-list-button');
  });

  it('lets its words be selected without jumping, or calling up the selection dot', async () => {
    await openList();
    await waitRow('Alpha', 4);
    const before = await h.evaluate<number>(`document.querySelector('video').currentTime`);
    const from = await list<{ x: number; y: number }>(
      `(root) => {
        const r = root.querySelectorAll('.o')[4].getBoundingClientRect();
        return { x: r.x + 2, y: r.y + 10 };
      }`,
    );
    const mouse = (type: string, x: number, buttons = 1) =>
      h.input('Input.dispatchMouseEvent', {
        type,
        x,
        y: from.y,
        button: 'left',
        buttons,
        clickCount: 1,
      });
    await mouse('mousePressed', from.x);
    for (const step of [20, 50, 90]) await mouse('mouseMoved', from.x + step);
    await mouse('mouseReleased', from.x + 90, 0);
    expect(await list<string>('(root) => root.getSelection().toString()')).toMatch(/^Alpha/);
    await moment();
    const after = await h.evaluate<number>(`document.querySelector('video').currentTime`);
    expect(after - before).toBeLessThan(10);
    const dot = await h
      .shadow<string>(SELECTION, `(root) => root.querySelector('.r')?.dataset.view ?? 'none'`)
      .catch(() => 'none');
    expect(dot).toBe('none');
    // The way back works with the words still selected.
    await wheel(300);
    await waitFor(() => list(`(root) => !root.querySelector('.c').hidden`), {
      message: 'the way back',
    });
    await h.trustedClick(await point('.c'));
    await waitFor(() => list(`(root) => root.querySelector('.c').hidden`), {
      message: 'the list to follow again',
    });
  });
});
