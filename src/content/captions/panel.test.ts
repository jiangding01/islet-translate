// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CaptionsPanel, createCaptionsPanel, formatTime, type PanelView } from './panel';
import type { Sentence } from './sentences';
import { layOut } from './test-utils';

// The transcript by itself. happy-dom lays nothing out: every line is given 50 px, the list 200.

const lines = (count: number, every = 5000): Sentence[] =>
  Array.from({ length: count }, (_, i) => ({
    start: i * every,
    end: (i + 1) * every,
    text: `s${i}`,
    plain: false,
  }));
const events = { onJump: vi.fn(), onSettled: vi.fn(), onRetry: vi.fn(), onClose: vi.fn() };
let panel: CaptionsPanel;
let sentences: Sentence[];
let restore: () => void;

const view = (change: Partial<PanelView> = {}): PanelView => ({
  sentences,
  loading: false,
  lang: 'en',
  target: 'zh-CN',
  translation: () => undefined,
  waiting: () => true,
  dark: false,
  covered: false,
  ...change,
});
const host = () => document.querySelector<HTMLElement>('[data-et="captions-list"]');
const root = () => host()?.shadowRoot as ShadowRoot;
const find = <T extends HTMLElement>(selector: string) => root().querySelector(selector) as T;
const row = (index: number) => root().querySelectorAll<HTMLElement>('.r')[index] as HTMLElement;
const list = () => find('.l');
const back = () => find('.c');
const key = (name: string) =>
  root().activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true, cancelable: true }),
  );

function open(change: Partial<PanelView> = {}) {
  panel.open(undefined, undefined);
  panel.update(view(change));
}

beforeEach(() => {
  vi.useFakeTimers();
  restore = layOut();
  sentences = lines(40);
  for (const event of Object.values(events)) event.mockReset();
  panel = createCaptionsPanel(document, events, 'open');
});
afterEach(() => {
  panel.close();
  restore();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the lines', () => {
  it('shows the time, the original and the translation once it is there', () => {
    open({ translation: (i) => (i === 0 ? '零' : undefined), waiting: (i) => i === 1 });
    expect(row(0).textContent).toBe('0:00s0零');
    expect(row(0).querySelector<HTMLElement>('.o')?.lang).toBe('en');
    expect(row(0).querySelector<HTMLElement>('.o + div')?.lang).toBe('zh-CN');
    // Waiting for one, and never to get one.
    expect([row(0), row(1), row(2)].map((r) => r.className)).toEqual(['r', 'r w', 'r a']);
    panel.update(view());
    expect(row(0).textContent).toBe('0:00s0');
  });

  it('puts in text as text', () => {
    sentences = [{ start: 0, end: 1, text: '<img src=x>', plain: false }];
    open({ translation: () => '<b>粗</b>' });
    expect(root().querySelector('.l img, .l b')).toBeNull();
  });

  it('keeps the rows while the sentences are the same', () => {
    open();
    const before = row(3);
    panel.update(view({ target: 'ja' }));
    expect(row(3)).toBe(before);
    panel.update(view({ sentences: lines(2) }));
    expect(root().querySelectorAll('.r')).toHaveLength(2);
  });

  it('says that captions are on their way, or that there are none', () => {
    open({ sentences: undefined, loading: true });
    expect(list().hidden).toBe(true);
    expect(find('.e').textContent).toBe('正在读取字幕…');
    panel.update(view({ sentences: undefined }));
    expect(find('.e').textContent).toBe('没有可用的字幕，或字幕（CC）还没开启');
    panel.update(view());
    expect([list().hidden, find('.e').hidden]).toEqual([false, true]);
  });

  it('names a problem, with a way to try again', () => {
    open();
    expect(find('.f').hidden).toBe(true);
    panel.update(view({ problem: '坏了' }));
    expect(find('.f span').textContent).toBe('坏了');
    find('.f button').click();
    expect(events.onRetry).toHaveBeenCalledOnce();
    panel.update(view());
    expect(find('.f').hidden).toBe(true);
  });

  it.each([
    [0, '0:00'],
    [65_999, '1:05'],
    [3_599_000, '59:59'],
    [3_661_000, '1:01:01'],
  ])('writes %i ms as %s', (ms, text) => {
    expect(formatTime(ms)).toBe(text);
  });
});

describe('going with playback', () => {
  it('marks the sentence being spoken, a third from the top', () => {
    // Without gliding, which takes its time here as well.
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    open({ current: 10 });
    expect(row(10).getAttribute('aria-current')).toBe('true');
    expect(list().scrollTop).toBeCloseTo(500 - 200 / 3);
    panel.update(view({ current: 11 }));
    expect(root().querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(list().scrollTop).toBeCloseTo(550 - 200 / 3);
  });

  it('leaves the mark where it is when it does not know', () => {
    open({ current: 10 });
    panel.update(view());
    expect(row(10).getAttribute('aria-current')).toBe('true');
  });

  it.each(['wheel', 'touchmove', 'pointerdown'])('stops after %s, until asked back', (type) => {
    open({ current: 10 });
    expect(back().hidden).toBe(true);
    list().dispatchEvent(new Event(type));
    list().scrollTop = 0;
    panel.update(view({ current: 11 }));
    expect(list().scrollTop).toBe(0);
    expect(back().hidden).toBe(false);
    back().click();
    expect(back().hidden).toBe(true);
    expect(list().scrollTop).toBeCloseTo(550 - 200 / 3);
  });

  it('a press on a line is no scrolling', () => {
    open({ current: 10 });
    row(10).dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(back().hidden).toBe(true);
  });

  it('offers the way back as soon as there is one, after scrolling before the first sentence', () => {
    open();
    list().dispatchEvent(new Event('wheel'));
    expect(back().hidden).toBe(true);
    panel.update(view({ current: 0 }));
    expect(back().hidden).toBe(false);
  });

  it('catches up after full screen, where the list cannot scroll', () => {
    open({ current: 10 });
    const before = list().scrollTop;
    panel.update(view({ current: 30, covered: true }));
    list().scrollTop = before;
    panel.update(view({ current: 30 }));
    expect(list().scrollTop).toBeCloseTo(1500 - 200 / 3);
  });

  it('stays where the reader left it through full screen', () => {
    open({ current: 10 });
    list().dispatchEvent(new Event('wheel'));
    list().scrollTop = 0;
    panel.update(view({ current: 30, covered: true }));
    panel.update(view({ current: 30 }));
    expect(list().scrollTop).toBe(0);
  });

  it('starts at the current sentence again when opened again', () => {
    open({ current: 10 });
    list().dispatchEvent(new Event('wheel'));
    panel.close();
    open({ current: 10 });
    expect(back().hidden).toBe(true);
    expect(list().scrollTop).toBeCloseTo(500 - 200 / 3);
  });
});

describe('what is on view', () => {
  it('is every line of which something shows', () => {
    open();
    expect(panel.range()).toEqual({ from: 0, to: 4 });
    list().scrollTop = 120;
    expect(panel.range()).toEqual({ from: 2, to: 6 });
    list().scrollTop = 1800;
    expect(panel.range()).toEqual({ from: 36, to: 39 });
  });

  it('is unknown while scrolling, and told when that is over', () => {
    open();
    list().dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(150);
    list().dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(150);
    expect(panel.range()).toBeUndefined();
    expect(events.onSettled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(events.onSettled).toHaveBeenCalledOnce();
    expect(panel.range()).toBeDefined();
  });

  it('is nothing when closed or empty', () => {
    open({ sentences: undefined });
    expect(panel.range()).toBeUndefined();
    panel.update(view());
    panel.close();
    expect(panel.range()).toBeUndefined();
  });
});

describe('the reader', () => {
  it('jumps with a click on the time or the words', () => {
    open();
    row(3).querySelector('button')?.click();
    row(5).querySelector<HTMLElement>('.o')?.click();
    expect(events.onJump.mock.calls).toEqual([[3], [5]]);
  });

  it('does not jump at the end of a selection, and stops following', () => {
    open({ current: 2 });
    const selection = { type: 'Range', anchorNode: row(3).querySelector('.o')?.firstChild };
    Object.defineProperty(root(), 'getSelection', { value: () => selection, configurable: true });
    row(3).querySelector<HTMLElement>('.o')?.click();
    expect(events.onJump).not.toHaveBeenCalled();
    expect(back().hidden).toBe(false);
  });

  it('jumps by the time and goes back to the current line while words are selected', () => {
    open({ current: 2 });
    const selection = {
      type: 'Range',
      anchorNode: row(3).querySelector('.o')?.firstChild,
      removeAllRanges: () => {
        selection.type = 'None';
      },
    };
    Object.defineProperty(root(), 'getSelection', { value: () => selection, configurable: true });
    row(5).querySelector('button')?.click();
    expect(events.onJump.mock.calls).toEqual([[5]]);
    list().dispatchEvent(new Event('wheel'));
    back().click();
    expect(selection.type).toBe('None');
    expect(back().hidden).toBe(true);
  });

  it('leaves the focus alone when a button is pressed with the mouse', () => {
    open();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    row(3).querySelector('button')?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    const text = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    row(3).querySelector('.o')?.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
  });

  it('moves through the lines by key, one Tab stop in all', () => {
    open({ current: 10 });
    panel.focus();
    const focused = () => (root().activeElement as HTMLElement | null)?.textContent;
    expect(focused()).toBe('0:50');
    key('ArrowDown');
    expect(focused()).toBe('0:55');
    key('ArrowUp');
    key('ArrowUp');
    expect(focused()).toBe('0:45');
    expect(back().hidden).toBe(false);
    key('End');
    expect(focused()).toBe('3:15');
    key('ArrowDown');
    expect(focused()).toBe('3:15');
    key('Home');
    expect(focused()).toBe('0:00');
    expect(root().activeElement?.getAttribute('aria-description')).toBe('s0');
    // Playback does not take the stop away from under the reader.
    panel.update(view({ current: 20 }));
    expect(
      [...root().querySelectorAll('.m')].filter((b) => (b as HTMLElement).tabIndex === 0),
    ).toEqual([root().activeElement]);
  });

  it('says the words of a line to a screen reader that tabs to it', () => {
    open({ current: 4 });
    const button = row(4).querySelector('button');
    button?.focus();
    expect(button?.getAttribute('aria-description')).toBe('s4');
  });

  it('never leaves its keys to the player: lines replaced, buttons gone', () => {
    open({ current: 4 });
    panel.focus();
    panel.update(view({ sentences: lines(5), current: 1 }));
    expect(root().activeElement).toBe(row(1).querySelector('button'));
    panel.update(view({ sentences: undefined }));
    expect(root().activeElement).toBe(find('.x'));
    panel.update(view({ current: 4, problem: '坏了' }));
    find('.f button').focus();
    panel.update(view({ current: 4 }));
    expect(root().activeElement).toBe(row(4).querySelector('button'));
    list().dispatchEvent(new Event('wheel'));
    back().focus();
    back().click();
    expect(root().activeElement).toBe(row(4).querySelector('button'));
  });

  it('leaves the reader where they are when the button they pressed by key goes', () => {
    open({ current: 1, problem: '坏了' });
    list().dispatchEvent(new Event('wheel'));
    list().scrollTop = 1000;
    find('.f button').focus();
    panel.update(view({ current: 1 }));
    expect(root().activeElement).toBe(row(20).querySelector('button'));
    expect(list().scrollTop).toBe(1000);
  });

  it('keeps its keys from the page', () => {
    open({ current: 1 });
    panel.focus();
    const heard = vi.fn();
    document.addEventListener('keydown', heard);
    for (const name of ['k', ' ', 'ArrowDown', 'Escape']) key(name);
    document.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
  });

  it('closes with Escape and gives the focus back, but takes none with the mouse', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    panel.open(undefined, opener);
    panel.update(view());
    panel.focus();
    key('Escape');
    expect(panel.isOpen()).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(events.onClose).toHaveBeenCalledOnce();
    opener.blur();
    panel.open(undefined, opener);
    find('.x').click();
    expect(document.activeElement).not.toBe(opener);
    opener.remove();
  });
});

describe('its place', () => {
  const player = (right: number, bottom: number) => {
    const element = document.createElement('div');
    element.getBoundingClientRect = () => ({ right, bottom }) as DOMRect;
    return element;
  };
  const size = (width: number, height: number) => {
    for (const [name, value] of Object.entries({ clientWidth: width, clientHeight: height })) {
      Object.defineProperty(document.documentElement, name, { value, configurable: true });
    }
  };
  const placed = () => [host()?.style.width, host()?.style.bottom];
  afterEach(() => {
    for (const name of ['clientWidth', 'clientHeight']) {
      Reflect.deleteProperty(document.documentElement, name);
    }
  });

  it.each([
    ['beside the video', 1280, 824, ['420px', '0px']],
    ['in what little room there is', 1009, 672, ['309px', '0px']],
    ['over the video, clear of its controls', 1280, 1280, ['360px', '224px']],
    ['in a window narrower than itself', 340, 340, ['308px', '224px']],
  ])('is %s', (_, width, right, expected) => {
    size(width, 800);
    open();
    panel.place(player(right, 640));
    expect(placed()).toEqual(expected);
  });

  it('has round corners at the bottom only where it ends above the edge', () => {
    size(1280, 800);
    open();
    panel.place(player(824, 640));
    expect(find('.p').classList.contains('d')).toBe(true);
    panel.place(player(1280, 640));
    expect(find('.p').classList.contains('d')).toBe(false);
  });

  it('takes the whole height when the video leaves too little', () => {
    size(900, 800);
    open();
    panel.place(player(900, 300));
    expect(placed()).toEqual(['360px', '16px']);
  });

  it('is a plain element out of reach of the page, and hides with full screen', () => {
    open();
    expect(host()?.localName).toBe('div');
    expect(host()?.parentNode).toBe(document.documentElement);
    expect(host()?.style.getPropertyPriority('z-index')).toBe('important');
    panel.update(view({ covered: true }));
    expect(host()?.style.display).toBe('none');
    panel.update(view({ dark: true }));
    expect(host()?.style.display).toBe('block');
    expect(find('.p').classList.contains('k')).toBe(true);
  });
});
