// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleGap, ArticlePart } from './article';
import { formatTime } from './format-time';
import { type CaptionsPanel, createCaptionsPanel, type PanelView } from './panel';
import type { Sentence } from './sentences';
import { error, layOut, settle } from './test-utils';

// The transcript by itself. happy-dom lays nothing out: every line is given 50 px, the list 200.

const lines = (count: number, every = 5000): Sentence[] =>
  Array.from({ length: count }, (_, i) => ({
    start: i * every,
    end: (i + 1) * every,
    text: `s${i}`,
    plain: false,
  }));
const events = {
  onJump: vi.fn(),
  onSettled: vi.fn(),
  onRetry: vi.fn(),
  onTab: vi.fn(),
  onArticle: vi.fn(),
  onRetryBlock: vi.fn(),
  onCopy: vi.fn<() => Promise<boolean>>(),
  onExport: vi.fn(),
  onClose: vi.fn(),
};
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
const named = (...labels: string[]) =>
  find<HTMLButtonElement>(labels.map((label) => `[aria-label^="${label}"]`).join());
const close = () => named('关闭');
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
    expect(root().activeElement).toBe(close());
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
    close().click();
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

describe('the article', () => {
  const words = (from: number, count: number, change = (text: string) => text): ArticlePart => ({
    sentences: Array.from({ length: count }, (_, i) => ({
      index: from + i,
      text: change(`第 ${from + i} 句。`),
      missing: false,
    })),
  });
  const gap = (block: number, missing: number): ArticleGap => ({
    block,
    missing,
    problem: { ...error('provider/unauthorized'), userMessage: '密钥无效' },
  });
  const tab = (name: string) => find<HTMLButtonElement>(`#${name}`);
  const text = () => find('.t');
  const times = () => [...text().querySelectorAll<HTMLButtonElement>('.m')];
  const span = (index: number) => text().querySelector<HTMLElement>(`.s[data-i="${index}"]`);
  const foot = () => find('.f');
  const withParts = (...parts: ArticlePart[]) => ({ article: { text: { parts } } });
  function openArticle(change: Partial<PanelView> = {}) {
    open({ article: {}, ...change });
    tab('article').click();
  }
  const select = (node: Node | null | undefined) => {
    const selection = { type: node ? 'Range' : 'None', anchorNode: node };
    Object.defineProperty(root(), 'getSelection', { value: () => selection, configurable: true });
  };

  it('has a tab only when there can be one, and is there again for the next video', () => {
    const isShown = (selector: string) => getComputedStyle(find(selector)).display !== 'none';
    open();
    expect([isShown('[role=tablist]'), isShown('.h span')]).toEqual([false, true]);
    panel.update(view({ article: {} }));
    expect([isShown('[role=tablist]'), isShown('.h span')]).toEqual([true, false]);
    tab('article').click();
    expect(events.onTab).toHaveBeenCalledOnce();
    expect([panel.tab(), list().hidden]).toEqual(['article', true]);
    expect(tab('article').getAttribute('aria-selected')).toBe('true');
    expect(panel.range()).toBeUndefined();
    panel.update(view());
    expect([panel.tab(), list().hidden]).toEqual(['captions', false]);
    panel.update(view({ article: {} }));
    expect(panel.tab()).toBe('article');
  });

  it('says what will happen before anything does', () => {
    openArticle();
    const button = find<HTMLButtonElement>('.e button');
    expect([find('.e').hidden, button.hidden, text().hidden]).toEqual([false, true, true]);
    panel.update(view({ article: { intro: { text: '用 X', action: 'start' } } }));
    expect([find('.e span').textContent, button.textContent]).toEqual(['用 X', '开始']);
    button.click();
    expect(events.onArticle).toHaveBeenCalledWith('start');
  });

  it('puts the sentences in paragraphs, each a way into the video', () => {
    openArticle(withParts(words(0, 2), words(4, 1)));
    expect(times().map((time) => time.textContent)).toEqual(['0:00', '0:20']);
    expect([...text().querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      '第 0 句。第 1 句。',
      '第 4 句。',
    ]);
    span(1)?.click();
    times()[1]?.click();
    expect(events.onJump.mock.calls).toEqual([[1], [4]]);
    select(span(1)?.firstChild);
    span(1)?.click();
    expect(events.onJump).toHaveBeenCalledTimes(2);
  });

  it('parts Latin sentences with a space, and takes text for text', () => {
    const sentences = ['One.', '<b>Two.</b>'].map((text, index) => ({
      index,
      text,
      missing: index === 1,
    }));
    openArticle(withParts({ sentences }));
    expect(text().querySelector('p')?.textContent).toBe('One. <b>Two.</b>');
    expect([span(0)?.lang, span(1)?.lang]).toEqual(['zh-CN', 'en']);
  });

  it('says how many did not come, and why', () => {
    openArticle(withParts(words(0, 2), gap(1, 2)));
    expect(text().querySelector('.q span')?.textContent).toBe('有 2 句没译出 · 密钥无效');
    text().querySelector<HTMLElement>('.q button')?.click();
    expect(events.onRetryBlock).toHaveBeenCalledWith(1);
    expect(events.onJump).not.toHaveBeenCalled();
  });

  it('marks the sentence being spoken without going there, except when it comes in front', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollTo');
    open({ ...withParts(words(0, 9)), current: 3 });
    scroll.mockClear();
    tab('article').click();
    expect(scroll.mock.contexts).toEqual([text()]);
    expect(span(3)?.getAttribute('aria-current')).toBe('true');
    scroll.mockClear();
    panel.update(view({ ...withParts(words(0, 9)), current: 4 }));
    expect(scroll).not.toHaveBeenCalled();
    expect(span(3)?.hasAttribute('aria-current')).toBe(false);
    // The captions went on meanwhile.
    panel.update(view({ article: {}, current: 20 }));
    tab('captions').click();
    expect(list().scrollTop).toBe(20 * 50 - 200 / 3);
  });

  it('keeps what did not change, and the focus in what did', () => {
    openArticle(withParts(words(0, 2), words(2, 2)));
    const [before, growing] = [span(0), span(3)];
    panel.focus();
    key('ArrowDown');
    const button = times()[1];
    expect(root().activeElement).toBe(button);
    // The last paragraph goes on, and then ends earlier after all.
    panel.update(view(withParts(words(0, 2), words(2, 5))));
    expect([span(0), span(3)]).toEqual([before, growing]);
    expect(text().textContent).toContain('第 3 句。第 4 句。');
    panel.update(view({ ...withParts(words(0, 2), words(2, 3), words(5, 2)), current: 5 }));
    expect([...text().querySelectorAll('p')].map((p) => p.children.length)).toEqual([2, 3, 2]);
    expect(span(5)?.getAttribute('aria-current')).toBe('true');
    expect([span(0), root().activeElement]).toEqual([before, button]);
    expect(times().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0, -1]);
  });

  it('hands the focus on when what had it is gone', () => {
    openArticle(withParts(words(0, 2), gap(0, 1), words(2, 2)));
    panel.focus();
    key('End');
    // Retried: the two paragraphs are one.
    panel.update(view({ ...withParts(words(0, 4)), current: 3 }));
    expect(root().activeElement).toBe(times()[0]);
    expect(span(3)?.getAttribute('aria-current')).toBe('true');
    // From the button of a line to the paragraph before it.
    panel.update(view(withParts(words(0, 2), words(2, 2), gap(0, 1), words(20, 2))));
    text().querySelector<HTMLElement>('.q button')?.focus();
    panel.update(view(withParts(words(0, 2), words(2, 2), words(20, 2))));
    expect(root().activeElement).toBe(times()[1]);
    expect(times().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0, -1]);
  });

  it('puts what comes late where it belongs', () => {
    openArticle(withParts(words(0, 2), words(6, 2)));
    const late = span(6);
    panel.update(view(withParts(words(0, 2), gap(0, 1), words(3, 3), words(6, 2))));
    expect([...text().children].map((box) => box.textContent?.slice(0, 5))).toEqual([
      '0:00第',
      '有 1 句',
      '0:15第',
      '0:30第',
    ]);
    expect(span(6)).toBe(late);
  });

  it('waits with a change while words are selected, not with what goes on at the end', () => {
    openArticle(withParts(words(0, 2)));
    select(span(0)?.firstChild);
    panel.update(view(withParts(words(0, 3), words(5, 1))));
    expect([span(2)?.textContent, span(5)?.textContent]).toEqual(['第 2 句。', '第 5 句。']);
    const change = (words: string) => words.replace('句', '行');
    panel.update(view(withParts(words(0, 3, change), words(5, 1))));
    expect(span(0)?.textContent).toBe('第 0 句。');
    select(undefined);
    document.dispatchEvent(new Event('selectionchange'));
    expect(span(0)?.textContent).toBe('第 0 行。');
  });

  it('is where the reader left it when it is opened again, and at its top for another', () => {
    openArticle(withParts(words(0, 30)));
    const element = text();
    element.scrollTop = 700;
    panel.close();
    // As a browser does, and happy-dom does not.
    element.scrollTop = 0;
    open({ ...withParts(words(0, 30)) });
    expect(text().scrollTop).toBe(700);
    sentences = lines(10);
    panel.update(view(withParts(words(0, 2))));
    expect(text().scrollTop).toBe(0);
  });

  it('is one stop for Tab; its tabs go by arrow', () => {
    openArticle(withParts(words(0, 1), words(1, 1), words(2, 1)));
    panel.focus();
    key('End');
    expect(times().map(({ tabIndex }) => tabIndex)).toEqual([-1, -1, 0]);
    key('ArrowUp');
    expect(root().activeElement).toBe(times()[1]);
    tab('article').focus();
    key('ArrowLeft');
    expect([panel.tab(), root().activeElement]).toEqual(['captions', tab('captions')]);
    expect([tab('captions').tabIndex, tab('article').tabIndex]).toEqual([0, -1]);
  });

  it('tells how far it is at the foot, and reads out only what went wrong', () => {
    const note = { text: '正在翻译 40%', action: 'stop' as const, isProblem: false };
    openArticle({ article: { text: { parts: [] }, note }, problem: '字幕的' });
    expect([foot().textContent, foot().getAttribute('aria-live')]).toEqual([
      '正在翻译 40%停止',
      'off',
    ]);
    foot().querySelector('button')?.click();
    expect(events.onArticle).toHaveBeenCalledWith('stop');
    const failed = { text: '失败', action: 'retry' as const, isProblem: true };
    panel.update(view({ article: { text: { parts: [] }, note: failed }, problem: '字幕的' }));
    expect([foot().textContent, foot().getAttribute('aria-live')]).toEqual(['失败重试', 'polite']);
    // The captions have their own.
    tab('captions').click();
    expect(foot().textContent).toBe('字幕的重试');
    foot().querySelector('button')?.click();
    expect(events.onRetry).toHaveBeenCalledOnce();
  });
});

describe('taking it along', () => {
  const copy = () => named('复制全文', '已复制', '没能复制');
  const save = () => named('导出 Markdown');
  const label = () => copy().title;
  const said = () => find('.i').textContent;
  const paragraph: ArticlePart = { sentences: [{ index: 0, text: '一。', missing: false }] };
  const article = (...parts: ArticlePart[]) => ({ article: { text: { parts } } });
  /** Answers the last click. */
  let answer: (copied: boolean) => Promise<void>;

  beforeEach(() => {
    events.onCopy.mockImplementation(
      () =>
        new Promise((done) => {
          answer = async (copied) => {
            done(copied);
            await settle();
          };
        }),
    );
  });

  it('is offered where there is something to take', () => {
    const hidden = () => [copy().hidden, save().hidden];
    open({ sentences: undefined, loading: true });
    expect(hidden()).toEqual([true, true]);
    panel.update(view({ article: {} }));
    expect(hidden()).toEqual([false, false]);
    find('#article').click();
    expect(hidden()).toEqual([true, true]);
    // Of its first block nothing came.
    panel.update(view(article({ block: 0, missing: 20 })));
    expect(hidden()).toEqual([true, true]);
    panel.update(view(article(paragraph)));
    expect(hidden()).toEqual([false, false]);
    expect([...root().querySelectorAll('.v button')].map((e) => e.getAttribute('title'))).toEqual([
      '复制全文',
      '导出 Markdown',
      '关闭',
    ]);
  });

  it('says for a moment that it was copied', async () => {
    open();
    const icon = copy().innerHTML;
    copy().click();
    expect([label(), said()]).toEqual(['复制全文', '']);
    await answer(true);
    expect([label(), said()]).toEqual(['已复制', '已复制']);
    expect(copy().getAttribute('aria-label')).toBe('已复制');
    expect(copy().innerHTML).not.toBe(icon);
    panel.update(view({ current: 3 }));
    expect(label()).toBe('已复制');
    vi.advanceTimersByTime(1500);
    expect([label(), said()]).toEqual(['复制全文', '']);
    expect(copy().innerHTML).toBe(icon);
  });

  it('says what to do when it was not, until the next click', async () => {
    open();
    copy().click();
    await answer(false);
    vi.advanceTimersByTime(60_000);
    panel.update(view({ current: 3 }));
    expect([label(), said()]).toEqual(['没能复制，请选中文字复制', '没能复制，请选中文字复制']);
    copy().click();
    expect([label(), said()]).toEqual(['复制全文', '']);
    await answer(true);
    expect(label()).toBe('已复制');
  });

  it('goes by the last click', async () => {
    open();
    copy().click();
    const first = answer;
    copy().click();
    await first(false);
    expect(label()).toBe('复制全文');
    await answer(true);
    expect(label()).toBe('已复制');
    // A second copy has its own moment.
    vi.advanceTimersByTime(1000);
    copy().click();
    await answer(true);
    vi.advanceTimersByTime(1000);
    expect(label()).toBe('已复制');
  });

  const changes: [string, () => void][] = [
    ['another tab', () => find('#captions').click()],
    ['another video', () => panel.update(view({ sentences: lines(2), ...article(paragraph) }))],
    ['no article any more', () => panel.update(view())],
    ['an article to start anew', () => panel.update(view({ article: {} }))],
    ['being closed', () => panel.close()],
  ];
  it.each(changes)('forgets it with %s, and what comes after that', async (_name, change) => {
    for (const late of [false, true]) {
      open(article(paragraph));
      find('#article').click();
      copy().click();
      if (!late) await answer(false);
      change();
      if (late) await answer(false);
      open(article(paragraph));
      expect([label(), said()]).toEqual(['复制全文', '']);
    }
  });

  it('exports with a click, which says nothing', () => {
    open();
    save().click();
    expect(events.onExport).toHaveBeenCalledOnce();
    expect(said()).toBe('');
  });

  it('hands the focus on when there is nothing to take any more', () => {
    open();
    save().focus();
    panel.update(view({ sentences: undefined }));
    expect(root().activeElement).toBe(close());
  });
});
