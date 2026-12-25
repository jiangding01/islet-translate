// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createDefaultConfig } from '@/lib/config/defaults';
import type { Engine } from '@/lib/config/types';
import { appError } from '@/lib/errors';
import type { EngineOptions, PageState } from '@/lib/messaging/protocol';
import type { Unit } from '../discover';
import { createIsle } from '../isle/isle';
import { createSelectionCard } from '../selection/card';
import type { PageSession, ParagraphState } from '../session';
import { fakeState } from '../test-utils';
import { createParagraphPanel } from './panel';
import { covers, placeButton, placePanel } from './place';

const ENGINES: EngineOptions = {
  configured: 'google',
  options: [
    { id: 'google', name: 'Google 翻译', short: 'G', ready: true },
    { id: 'openai', name: 'OpenAI', short: 'AI', ready: false, note: '未配置' },
    { id: 'deepseek', name: 'DeepSeek', short: 'DS', ready: true },
    { id: 'gemini', name: 'Gemini', short: 'Ge', ready: true },
  ],
};
const PANEL_H = 200;
const root = document.documentElement;
const cleanups: (() => void)[] = [];

const rect = (left: number, top: number, right: number, bottom: number) =>
  ({
    left,
    top,
    right,
    bottom,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  }) as DOMRect;

/** Where each translation is, and where its last line ends (happy-dom has no layout). */
const boxes = new Map<Element, { box: DOMRect; line: DOMRect }>();

/** A translation two lines tall, whose last line ends at `end`. */
function layOut(tr: Element, { left = 100, top = 200, right = 700, end = 300 } = {}) {
  boxes.set(tr, {
    box: rect(left, top, right, top + 48),
    line: rect(left, top + 24, end, top + 48),
  });
  tr.getBoundingClientRect = () =>
    tr.isConnected ? (boxes.get(tr) as { box: DOMRect }).box : rect(0, 0, 0, 0);
}

function translation(text = '线束循环运行模型。', parent: Element = document.body) {
  const p = parent.appendChild(document.createElement('p'));
  p.append('The harness runs the model in a loop.');
  const el = p.appendChild(document.createElement('et-tr'));
  el.textContent = text;
  layOut(el);
  return { el, unit: { root: p } as unknown as Unit };
}

function fakeSession() {
  let state: PageState = { phase: 'running', mode: 'bilingual', translated: 1, failed: 0 };
  const listeners = new Set<(state: PageState) => void>();
  const paragraphs = new Map<Unit, ParagraphState>();
  const push = () => {
    for (const listener of [...listeners]) listener(state);
  };
  const session = {
    start: vi.fn(async () => state),
    autoStart: vi.fn(async () => state),
    stop: vi.fn(async () => state),
    toggle: vi.fn(async () => state),
    setMode: vi.fn(async () => state),
    retryFailed: vi.fn(() => state),
    toggleAt: vi.fn(async () => {}),
    region: vi.fn(async () => false),
    paragraphAt: vi.fn(
      (el: Element) => [...paragraphs].find(([, paragraph]) => paragraph.el === el)?.[0],
    ),
    paragraph: vi.fn((unit: Unit) => paragraphs.get(unit)),
    retranslate: vi.fn((unit: Unit, engine: Engine) => {
      const paragraph = paragraphs.get(unit) as ParagraphState;
      paragraphs.set(unit, { ...paragraph, pending: engine, last: undefined });
    }),
    state: () => state,
    subscribe(listener: (state: PageState) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } satisfies PageSession;
  return {
    session,
    paragraphs,
    push,
    subscribers: () => listeners.size,
    emit(patch: Partial<PageState>) {
      state = { ...state, ...patch };
      push();
    },
    /** The session's own change to a paragraph, pushed. */
    change(unit: Unit, patch: Partial<ParagraphState>) {
      paragraphs.set(unit, { ...(paragraphs.get(unit) as ParagraphState), ...patch });
      push();
    },
  };
}

/** Counts the listeners on the window and the document (same listener + capture = one). */
function trackListeners() {
  const live = new Set<string>();
  const ids = new Map<unknown, number>();
  const undo = [window, document].map((target, index) => {
    const { addEventListener: add, removeEventListener: remove } = target;
    const key = (type: string, listener: unknown, options: unknown) => {
      if (!ids.has(listener)) ids.set(listener, ids.size);
      const capture =
        typeof options === 'object' ? !!(options as AddEventListenerOptions)?.capture : !!options;
      return `${index}:${type}:${ids.get(listener)}:${capture}`;
    };
    target.addEventListener = ((type: string, listener: EventListener, options?: boolean) => {
      live.add(key(type, listener, options));
      add.call(target, type, listener, options);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, listener: EventListener, options?: boolean) => {
      live.delete(key(type, listener, options));
      remove.call(target, type, listener, options);
    }) as typeof target.removeEventListener;
    return () => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    };
  });
  return {
    size: () => live.size,
    restore() {
      for (const back of undo) back();
    },
  };
}

interface Options {
  state?: Partial<PageState>;
  listEngines?: () => Promise<EngineOptions>;
  /** The production `isTrusted` check (happy-dom events are all untrusted). */
  realTrust?: boolean;
  /** Created before the panel, as the isle is, or right after it. */
  before?: (shared: ReturnType<typeof sharedEnv>, session: PageSession) => void;
  after?: (shared: ReturnType<typeof sharedEnv>, session: PageSession) => void;
}

function sharedEnv(realTrust = false) {
  const frames = new Map<number, () => void>();
  let handle = 0;
  const env = {
    win: window as Window,
    raf: (callback: () => void) => {
      frames.set(++handle, callback);
      return handle;
    },
    cancelRaf: (id: number) => {
      frames.delete(id);
    },
    now: () => Date.now(),
    matchMedia: () => ({ matches: false }),
    elementsFromPoint: (): Element[] => [document.body],
    getComputedStyle: () =>
      ({
        position: 'static',
        bottom: 'auto',
        backgroundColor: 'rgb(255, 255, 255)',
        colorScheme: 'normal',
      }) as CSSStyleDeclaration,
    shadowMode: 'open' as const,
    ...(realTrust ? {} : { isTrusted: () => true }),
  };
  /** Runs animation frames until nothing moves. */
  const run = () => {
    for (let i = 0; i < 400 && frames.size > 0; i += 1) {
      const batch = [...frames.values()];
      frames.clear();
      vi.advanceTimersByTime(16);
      for (const callback of batch) callback();
    }
  };
  return { env, frames, run };
}

function setup(options: Options = {}) {
  const listeners = trackListeners();
  const fake = fakeSession();
  if (options.state) fake.emit(options.state);
  const shared = sharedEnv(options.realTrust);
  const deps = { listEngines: vi.fn(options.listEngines ?? (async () => ENGINES)) };
  options.before?.(shared, fake.session);
  const panel = createParagraphPanel({ session: fake.session, deps, env: shared.env });
  options.after?.(shared, fake.session);
  cleanups.push(() => {
    panel.dispose();
    listeners.restore();
  });
  const { el, unit } = translation();
  fake.paragraphs.set(unit, { el, engine: 'google' });

  const host = () => document.querySelector('et-redo') as HTMLElement | null;
  const $ = <T extends HTMLElement>(selector: string) =>
    (host()?.shadowRoot?.querySelector(selector) ?? null) as T | null;
  const move = (target: EventTarget, x: number, y: number, init: PointerEventInit = {}) =>
    target.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: x,
        clientY: y,
        pointerType: 'mouse',
        bubbles: true,
        composed: true,
        ...init,
      }),
    );
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** Moves onto `target` for real and rests there. */
  const restOn = async (target: Element = el, x = 200, y = 210) => {
    move(target, x - 3, y);
    move(target, x, y);
    await wait(400);
  };
  const click = (target: Element | null, x = 320, y = 236, detail = 1) =>
    target?.dispatchEvent(
      new MouseEvent('click', {
        clientX: x,
        clientY: y,
        detail,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  const row = (id: Engine) => $<HTMLButtonElement>(`[data-id="${id}"]`);
  return {
    ...fake,
    ...shared,
    panel,
    deps,
    listeners,
    el,
    unit,
    host,
    $,
    move,
    wait,
    restOn,
    click,
    row,
    pick: (id: Engine) =>
      click(row(id), 200, 300 + 34 * ENGINES.options.findIndex((o) => o.id === id)),
    button: () => $<HTMLButtonElement>('.ag'),
    isOpen: () => !!host()?.hasAttribute('data-open') && !$('.r')?.hidden && !$('.pn')?.hidden,
    /** The panel's bottom line, as seen. */
    foot: () => $('.tx')?.textContent,
    said: () => $('.sr')?.textContent,
    /** Rests, presses the button, and lets the double click guard pass. */
    async open(target: Element = el) {
      await restOn(target);
      click($('.ag'));
      await wait(600);
    },
    key: (init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        composed: true,
        ...init,
      });
      document.body.dispatchEvent(event);
      return event;
    },
    press: (target: EventTarget) =>
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true })),
  };
}

/** One of our other hosts, as open as it says. */
function otherHost(tag: string, parent: Element = root) {
  const host = parent.appendChild(document.createElement(tag));
  host.setAttribute('data-open', '');
  cleanups.push(() => host.remove());
  return host;
}

/** `value` for `target[name]`, until the test is over. */
function override(target: object, name: string, value: unknown) {
  const own = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, value });
  cleanups.push(() => {
    if (own) Object.defineProperty(target, name, own);
    else delete (target as Record<string, unknown>)[name];
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  override(Range.prototype, 'getClientRects', function (this: Range) {
    const tr = this.startContainer.parentElement?.closest('et-tr');
    const line = tr && boxes.get(tr)?.line;
    return line ? [line] : [];
  });
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.className === 'pn' && !this.hidden ? PANEL_H : 0;
    },
  });
  cleanups.push(() => {
    if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
  });
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  // The key guards (swallowKey) end by themselves.
  vi.advanceTimersByTime(1000);
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  for (const element of [...root.children]) {
    if (element !== document.head && element !== document.body) element.remove();
  }
  boxes.clear();
  vi.useRealTimers();
});

describe('the button', () => {
  it('shows at the end of the last line once the pointer rested 400ms on the translation', async () => {
    const t = setup();
    t.move(t.el, 197, 210);
    t.move(t.el, 200, 210);
    await t.wait(399);
    expect(t.host()).toBeNull();
    await t.wait(1);
    expect(t.host()?.parentElement).toBe(root);
    // 8px right of the line's end (300), centred on it (224 to 248).
    expect(t.button()?.style.left).toBe('308px');
    expect(t.button()?.style.top).toBe('224px');
    expect(t.button()?.getAttribute('aria-label')).toBe('重新翻译此段');
    expect(t.button()?.tabIndex).toBe(-1);
    expect(t.$('.pn')?.hidden).toBe(true);
    // Not a layer yet: Escape is not held back from the isle.
    expect(t.host()?.hasAttribute('data-open')).toBe(false);
    expect(t.host()?.style.getPropertyValue('pointer-events')).toBe('none');
  });

  it('starts the wait over beyond 6px of travel, not within it', async () => {
    const t = setup();
    t.move(t.el, 197, 210);
    t.move(t.el, 200, 210);
    await t.wait(300);
    t.move(t.el, 203, 210);
    t.move(t.el, 200, 210);
    await t.wait(100);
    expect(t.host()).not.toBeNull();
    t.panel.dispose();

    const u = setup();
    u.move(u.el, 197, 210);
    u.move(u.el, 200, 210);
    await u.wait(300);
    u.move(u.el, 204, 210);
    u.move(u.el, 200, 210);
    await u.wait(399);
    expect(u.host()).toBeNull();
    await u.wait(1);
    expect(u.host()).not.toBeNull();
  });

  it('does not count a move that Chrome repeats after a scroll: same coordinates', async () => {
    const t = setup();
    t.move(document.body, 197, 210);
    t.move(document.body, 200, 210);
    window.dispatchEvent(new Event('scroll'));
    // The translation came under a pointer that never moved.
    t.move(t.el, 200, 210);
    t.move(t.el, 200, 210);
    await t.wait(1000);
    expect(t.host()).toBeNull();
    t.move(t.el, 201, 210);
    await t.wait(400);
    expect(t.host()).not.toBeNull();
  });

  it('cannot tell a real move by the first event alone', async () => {
    const t = setup();
    t.move(t.el, 200, 210);
    await t.wait(1000);
    expect(t.host()).toBeNull();
  });

  it('stays away from the source text, other elements, touch and pressed buttons', async () => {
    const t = setup();
    await t.restOn(t.el.parentElement as Element);
    expect(t.host()).toBeNull();
    t.move(t.el, 190, 210, { pointerType: 'touch' });
    t.move(t.el, 200, 210, { pointerType: 'touch' });
    await t.wait(400);
    expect(t.host()).toBeNull();
    t.move(t.el, 210, 210, { buttons: 1 });
    t.move(t.el, 220, 210, { buttons: 1 });
    await t.wait(400);
    expect(t.host()).toBeNull();
    // A pen hovering is as good as a mouse.
    t.move(t.el, 230, 210, { pointerType: 'pen' });
    await t.wait(400);
    expect(t.host()).not.toBeNull();
  });

  it('forgets the rest on a press, a key, a scroll or when the pointer leaves', async () => {
    const t = setup();
    for (const stop of [
      () => t.press(t.el),
      () => t.key({ key: 'a' }),
      () => window.dispatchEvent(new Event('scroll')),
      () => t.move(document.body, 900, 700),
      () => window.dispatchEvent(new PointerEvent('pointerout')),
      () => window.dispatchEvent(new Event('blur')),
    ]) {
      t.move(t.el, 197, 210);
      t.move(t.el, 200, 210);
      await t.wait(300);
      stop();
      await t.wait(600);
      expect(t.host()).toBeNull();
    }
  });

  it.each([
    ['a selection', () => document.getSelection()?.selectAllChildren(document.body)],
    ['an element in full screen', () => override(document, 'fullscreenElement', document.body)],
    ['the selection card', () => void otherHost('et-selection')],
    ['the palette', () => void otherHost('et-palette')],
    [
      'a region being picked',
      () => void cleanups.push(fakeState(otherHost('et-pick'), ':popover-open')),
    ],
  ])('does not show with %s', async (_name, prepare) => {
    const t = setup();
    prepare();
    await t.restOn();
    expect(t.host()).toBeNull();
  });

  it('is not held back by a layer that only stays in the page', async () => {
    const t = setup();
    // A card hidden with its dialog; the palette closed; the picker, done picking.
    otherHost('et-selection').checkVisibility = () => false;
    otherHost('et-palette').removeAttribute('data-open');
    otherHost('et-pick').removeAttribute('data-open');
    await t.restOn();
    expect(t.host()).not.toBeNull();
  });

  it('does not show for what the session does not know (gone, loading, too long)', async () => {
    const t = setup();
    t.paragraphs.clear();
    await t.restOn();
    expect(t.session.paragraphAt).toHaveBeenCalledWith(t.el);
    expect(t.host()).toBeNull();
  });

  it('does not come up under the pointer, only once it moved off', async () => {
    const t = setup();
    await t.restOn(t.el, 315, 235);
    expect(t.host()).toBeNull();
    t.move(t.el, 303, 235);
    await t.wait(400);
    expect(t.host()).not.toBeNull();
  });

  it('goes when the page moves it under a resting pointer', async () => {
    const t = setup();
    await t.restOn(t.el, 250, 235);
    layOut(t.el, { end: 235 });
    t.push();
    expect(t.host()).toBeNull();
  });

  it('goes 300ms after the pointer left both the translation and itself', async () => {
    const t = setup();
    await t.restOn();
    t.move(document.body, 304, 236);
    await t.wait(200);
    t.move(t.host() as Element, 316, 236);
    await t.wait(1000);
    expect(t.host()).not.toBeNull();
    t.move(document.body, 500, 500);
    await t.wait(299);
    expect(t.host()).not.toBeNull();
    await t.wait(1);
    expect(t.host()).toBeNull();
  });

  it('stays when the translation under a resting pointer is replaced', async () => {
    const t = setup();
    await t.restOn();
    const next = document.createElement('et-tr');
    next.textContent = '新的译文。';
    layOut(next, { end: 400 });
    t.el.replaceWith(next);
    // Chrome repeats the move for the new element, before the session tells of it.
    t.move(next, 200, 210);
    t.change(t.unit, { el: next });
    await t.wait(1000);
    expect(t.button()?.style.left).toBe('408px');
  });

  it('goes when the pointer leaves the window or into a frame', async () => {
    const t = setup();
    for (const relatedTarget of [null, document.createElement('iframe')]) {
      await t.restOn();
      expect(t.host()).not.toBeNull();
      t.el.dispatchEvent(
        new PointerEvent('pointerout', { relatedTarget, bubbles: true, composed: true }),
      );
      await t.wait(300);
      expect(t.host()).toBeNull();
    }
  });

  it.each([
    ['a scroll', () => window.dispatchEvent(new Event('scroll'))],
    ['a resize', () => window.dispatchEvent(new Event('resize'))],
    ['a key', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))],
    [
      'a press elsewhere',
      () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
    ],
    ['the window losing the focus', () => window.dispatchEvent(new Event('blur'))],
  ])('goes at once on %s', async (_name, act) => {
    const t = setup();
    await t.restOn();
    expect(t.host()).not.toBeNull();
    act();
    expect(t.host()).toBeNull();
  });

  it('moves to the next translation the pointer rests on', async () => {
    const t = setup();
    const other = translation('第二段。');
    layOut(other.el, { top: 400 });
    t.paragraphs.set(other.unit, { el: other.el, engine: 'google' });
    await t.restOn();
    await t.restOn(other.el, 200, 410);
    expect(document.querySelectorAll('et-redo')).toHaveLength(1);
    expect(t.button()?.style.top).toBe('424px');
  });

  it('takes the last text that has a box, else the corner of the translation', async () => {
    const t = setup();
    // The end of a formula, for screen readers only: no box.
    t.el.append(document.createElement('span'), '  ');
    await t.restOn();
    expect(t.button()?.style.left).toBe('308px');
    window.dispatchEvent(new Event('scroll'));
    t.el.replaceChildren(document.createElement('img'));
    t.el.getClientRects = () => [rect(100, 200, 500, 260)] as unknown as DOMRectList;
    await t.restOn(t.el, 210);
    expect(t.button()?.style.left).toBe('508px');
    expect(t.button()?.style.top).toBe('248px');
  });

  it('judges light or dark by the page under it', async () => {
    const t = setup();
    t.env.getComputedStyle = () =>
      ({ backgroundColor: 'rgb(15, 17, 21)', position: 'static' }) as CSSStyleDeclaration;
    t.panel.dispose();
    const panel = createParagraphPanel({ session: t.session, deps: t.deps, env: t.env });
    cleanups.push(() => panel.dispose());
    await t.restOn();
    expect(t.host()?.getAttribute('data-et-theme')).toBe('dark');
  });
});

describe('the panel', () => {
  it('lists the engines as given: the current one to try again, the unready ones off', async () => {
    const t = setup();
    await t.open();
    expect(t.isOpen()).toBe(true);
    expect(t.button()?.getAttribute('aria-expanded')).toBe('true');
    expect(t.$('.lh')?.textContent).toBe('重新翻译此段');
    const rows = [...(t.$('.op')?.children ?? [])] as HTMLButtonElement[];
    expect(rows.map((row) => row.dataset.id)).toEqual(['google', 'openai', 'deepseek', 'gemini']);
    expect(rows.map((row) => row.disabled)).toEqual([false, true, false, false]);
    expect(rows[1]?.querySelector('.nt')?.textContent).toBe('未配置');
    expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);
    const again = rows.map((row) => row.querySelector<HTMLElement>('.on')?.hidden);
    expect(again).toEqual([false, undefined, true, true]);
    expect(rows[0]?.querySelector('.on')?.textContent).toBe('再译一次');
    expect(rows.every((row) => row.tabIndex === -1)).toBe(true);
    expect(t.foot()).toBe('只改这一段，不影响整页');
  });

  it('sits 8px below the translation, its right edge on the button’s', async () => {
    const t = setup();
    layOut(t.el, { end: 400 });
    await t.open();
    const { left, top, width } = (t.$('.pn') as HTMLElement).style;
    expect({ left, top, width }).toEqual({ left: '200px', top: '256px', width: '232px' });
  });

  it('has no current engine for a paragraph that failed: every row is a plain one', async () => {
    const t = setup();
    t.change(t.unit, { engine: undefined });
    await t.open();
    const rows = [...(t.$('.op')?.children ?? [])];
    expect(rows.some((row) => row.getAttribute('aria-current') === 'true')).toBe(false);
    expect(rows.every((row) => row.querySelector<HTMLElement>('.on')?.hidden !== false)).toBe(true);
    t.pick('google');
    expect(t.session.retranslate).toHaveBeenCalledWith(t.unit, 'google');
  });

  it('asks for the list on every opening', async () => {
    const t = setup();
    await t.open();
    t.key();
    await t.wait(0);
    t.deps.listEngines.mockResolvedValueOnce({
      ...ENGINES,
      options: ENGINES.options.map((option) => ({ ...option, ready: true, note: undefined })),
    });
    await t.open();
    expect(t.deps.listEngines).toHaveBeenCalledTimes(2);
    expect(t.row('openai')?.disabled).toBe(false);
  });

  it('says so when the list cannot be read', async () => {
    const t = setup({ listEngines: async () => Promise.reject(new Error('gone')) });
    await t.open();
    expect(t.isOpen()).toBe(true);
    expect(t.$('.op')?.textContent).toBe('暂时取不到引擎列表');
    expect(t.$('.lf')?.hidden).toBe(true);
  });

  it('leaves no empty panel once the extension is gone and has no copy', async () => {
    const t = setup({
      listEngines: async () => {
        fakeBrowser.i18n.getMessage = (() => '') as typeof fakeBrowser.i18n.getMessage;
        throw new Error('Extension context invalidated.');
      },
    });
    await t.open();
    expect(t.host()).toBeNull();
  });

  it('drops a list that comes in after its button went, or for another paragraph', async () => {
    const answers: ((options: EngineOptions) => void)[] = [];
    const t = setup({ listEngines: () => new Promise((resolve) => answers.push(resolve)) });
    await t.open();
    expect(t.isOpen()).toBe(false);
    t.press(document.body);
    answers[0]?.(ENGINES);
    await t.wait(0);
    expect(t.host()).toBeNull();

    await t.open();
    t.press(document.body);
    // The button is back when the answer to the press before comes in.
    await t.restOn(t.el, 220);
    answers[1]?.(ENGINES);
    await t.wait(0);
    expect(t.host()).not.toBeNull();
    expect(t.isOpen()).toBe(false);
  });

  it('does not open for a paragraph that went meanwhile', async () => {
    let answer: (options: EngineOptions) => void = () => {};
    const t = setup({
      listEngines: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await t.open();
    t.paragraphs.delete(t.unit);
    answer(ENGINES);
    await t.wait(0);
    expect(t.host()).toBeNull();
  });

  it('keeps the button while the list is on its way, wherever the pointer goes', async () => {
    let answer: (options: EngineOptions) => void = () => {};
    const t = setup({
      listEngines: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await t.open();
    t.move(document.body, 600, 600);
    window.dispatchEvent(new Event('scroll'));
    await t.wait(2000);
    t.run();
    answer(ENGINES);
    await t.wait(0);
    expect(t.isOpen()).toBe(true);
  });

  it('closes on the button’s next press', async () => {
    const t = setup();
    await t.open();
    t.click(t.button());
    expect(t.isOpen()).toBe(false);
    await t.wait(0);
    expect(t.host()).toBeNull();
  });
});

describe('picking an engine', () => {
  it('asks with the engine of the row and shows it on its way, the row itself kept', async () => {
    const t = setup();
    await t.open();
    const row = t.row('deepseek');
    t.pick('deepseek');
    expect(t.session.retranslate.mock.calls).toEqual([[t.unit, 'deepseek']]);
    expect(t.row('deepseek')).toBe(row);
    expect(row?.getAttribute('aria-busy')).toBe('true');
    expect(row?.querySelector<HTMLElement>('.ld')?.hidden).toBe(false);
    expect(t.row('google')?.querySelector<HTMLElement>('.on')?.hidden).toBe(false);
    expect(t.said()).toBe('正在翻译');
    expect(t.isOpen()).toBe(true);
  });

  it('asks nothing twice while the engine is at it; another engine takes over', async () => {
    const t = setup();
    await t.open();
    t.pick('deepseek');
    await t.wait(1000);
    t.pick('deepseek');
    expect(t.session.retranslate).toHaveBeenCalledTimes(1);
    t.pick('gemini');
    expect(t.session.retranslate).toHaveBeenLastCalledWith(t.unit, 'gemini');
    expect(t.row('deepseek')?.getAttribute('aria-busy')).toBe('false');
    expect(t.row('gemini')?.getAttribute('aria-busy')).toBe('true');
  });

  it('asks the current engine again', async () => {
    const t = setup();
    await t.open();
    t.pick('google');
    expect(t.session.retranslate).toHaveBeenCalledWith(t.unit, 'google');
    // On its way: the breathing dot in place of "again".
    expect(t.row('google')?.querySelector<HTMLElement>('.on')?.hidden).toBe(true);
  });

  it('stays open and follows the new translation’s element', async () => {
    const t = setup();
    await t.open();
    const row = t.row('deepseek');
    const left = t.$('.pn')?.style.left;
    t.pick('deepseek');
    const next = document.createElement('et-tr');
    next.textContent = '运行框架会循环调用模型。';
    t.el.replaceWith(next);
    // The old element is gone before the session says so.
    window.dispatchEvent(new Event('scroll'));
    t.run();
    expect(t.isOpen()).toBe(true);
    layOut(next, { top: 224, end: 600 });
    t.change(t.unit, { el: next, engine: 'deepseek', pending: undefined });
    expect(t.isOpen()).toBe(true);
    expect(t.$('.pn')?.style.top).toBe('280px');
    // Its line ends elsewhere: the button goes along, the rows stay under the pointer.
    expect(t.button()?.style.left).toBe('608px');
    expect(t.$('.pn')?.style.left).toBe(left);
    expect(t.row('deepseek')).toBe(row);
    expect(row?.querySelector<HTMLElement>('.on')?.hidden).toBe(false);
    expect(row?.getAttribute('aria-current')).toBe('true');
    // Seen: the usual note. Heard: that it is done.
    expect(t.foot()).toBe('只改这一段，不影响整页');
    expect(t.said()).toBe('已翻译');
    expect(t.$('.lf')?.getAttribute('aria-live')).toBe('polite');
  });

  it('says what came of it when the translation did not change', async () => {
    const t = setup();
    await t.open();
    t.pick('google');
    t.change(t.unit, { pending: undefined, last: { kind: 'same' } });
    expect(t.foot()).toBe('译文没有变化');
    expect(t.said()).toBe('');
    t.change(t.unit, { last: { kind: 'unchanged' } });
    expect(t.foot()).toBe('这段文字不需要翻译。');
    expect(t.$('.dt')?.hidden).toBe(true);
    const error = {
      ...appError('config', 'config/invalid-key', ''),
      userMessage: 'DeepSeek 的 API Key 无效',
    };
    t.change(t.unit, { last: { kind: 'error', error } });
    expect(t.foot()).toBe('DeepSeek 的 API Key 无效');
    expect(t.$('.dt')?.hidden).toBe(false);
    // The next try clears it.
    await t.wait(1000);
    t.pick('google');
    expect(t.foot()).toBe('只改这一段，不影响整页');
    expect(t.$('.dt')?.hidden).toBe(true);
  });

  it('shows the last outcome again when opened again', async () => {
    const t = setup();
    await t.open();
    t.pick('google');
    t.key();
    t.change(t.unit, { pending: undefined, last: { kind: 'same' } });
    await t.wait(0);
    expect(t.host()).toBeNull();
    await t.open();
    expect(t.foot()).toBe('译文没有变化');
  });

  it('a double click on the button opens the panel and presses no row that came under it', async () => {
    const t = setup();
    await t.restOn();
    t.click(t.button(), 320, 236, 1);
    await t.wait(80);
    expect(t.isOpen()).toBe(true);
    t.click(t.row('deepseek'), 321, 236, 2);
    expect(t.session.retranslate).not.toHaveBeenCalled();
    // Elsewhere it is a press of its own, however soon.
    t.click(t.row('deepseek'), 200, 300, 1);
    expect(t.session.retranslate).toHaveBeenCalledTimes(1);
  });

  it('a double click on a row asks once, even when the first answer is there at once', async () => {
    const t = setup();
    await t.open();
    t.click(t.row('deepseek'), 200, 340, 1);
    t.change(t.unit, { engine: 'deepseek', pending: undefined });
    await t.wait(150);
    t.click(t.row('deepseek'), 200, 340, 2);
    expect(t.session.retranslate).toHaveBeenCalledTimes(1);
    await t.wait(500);
    t.click(t.row('deepseek'), 200, 340, 1);
    expect(t.session.retranslate).toHaveBeenCalledTimes(2);
  });

  it('a double click on the button does not close the panel again', async () => {
    const t = setup();
    await t.restOn();
    t.click(t.button());
    t.click(t.button(), 320, 236, 2);
    await t.wait(0);
    expect(t.isOpen()).toBe(true);
  });

  it('keeps the page’s focus and its listeners out of it', async () => {
    const t = setup();
    await t.open();
    const seen = vi.fn();
    for (const type of ['pointerdown', 'mousedown', 'click', 'wheel']) {
      root.addEventListener(type, seen);
      cleanups.push(() => root.removeEventListener(type, seen));
    }
    const down = new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true });
    t.row('google')?.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    t.press(t.row('google') as Element);
    t.pick('deepseek');
    t.$('.pn')?.dispatchEvent(new Event('wheel', { bubbles: true, composed: true }));
    expect(seen).not.toHaveBeenCalled();
    expect(t.isOpen()).toBe(true);
  });
});

describe('closing', () => {
  it.each([
    [
      'a press elsewhere',
      () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
    ],
    [
      'the focus going elsewhere',
      () => document.body.dispatchEvent(new Event('focusin', { bubbles: true })),
    ],
    // A press into a frame shows here as nothing else.
    ['the window losing the focus', () => window.dispatchEvent(new Event('blur'))],
    [
      'an element going full screen',
      () => {
        override(document, 'fullscreenElement', document.body);
        document.dispatchEvent(new Event('fullscreenchange'));
      },
    ],
  ])('closes on %s, without cancelling the request', async (_name, act) => {
    const t = setup();
    await t.open();
    t.pick('deepseek');
    act();
    expect(t.isOpen()).toBe(false);
    await t.wait(0);
    expect(t.host()).toBeNull();
    expect(t.paragraphs.get(t.unit)?.pending).toBe('deepseek');
  });

  it('stays for a press on itself, an element’s blur, another key and moves elsewhere', async () => {
    const t = setup();
    await t.open();
    t.press(t.$('.pn') as Element);
    document.body.dispatchEvent(new Event('blur'));
    t.key({ key: 'a' });
    t.move(document.body, 800, 700);
    await t.wait(1000);
    expect(t.isOpen()).toBe(true);
  });

  it('follows the translation as the page scrolls, once per frame, until it is out of view', async () => {
    const t = setup();
    await t.open();
    layOut(t.el, { top: 100 });
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll'));
    expect(t.frames.size).toBe(1);
    t.run();
    expect(t.$('.pn')?.style.top).toBe('156px');
    // Its last pixel is still there.
    layOut(t.el, { top: -47 });
    window.dispatchEvent(new Event('scroll'));
    t.run();
    expect(t.isOpen()).toBe(true);
    layOut(t.el, { top: -48 });
    window.dispatchEvent(new Event('scroll'));
    t.run();
    await t.wait(0);
    expect(t.host()).toBeNull();
  });

  it('closes with its paragraph', async () => {
    const t = setup();
    await t.open();
    t.paragraphs.delete(t.unit);
    t.push();
    await t.wait(0);
    expect(t.host()).toBeNull();
  });

  it('Escape closes it and the page still sees the key', async () => {
    const t = setup();
    await t.open();
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    cleanups.push(() => document.removeEventListener('keydown', seen));
    const event = t.key();
    expect(event.defaultPrevented).toBe(false);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(t.isOpen()).toBe(false);
    // Marked open until the event is over, for whoever handles it next.
    expect(t.host()?.hasAttribute('data-open')).toBe(true);
    await t.wait(0);
    expect(t.host()).toBeNull();
  });

  it('in a modal dialog it sits inside, and Escape does not close the dialog as well', async () => {
    const t = setup();
    const dialog = document.body.appendChild(document.createElement('dialog'));
    cleanups.push(fakeState(dialog, ':modal'));
    const inner = translation('对话框里的译文。', dialog);
    t.paragraphs.set(inner.unit, { el: inner.el, engine: 'google' });
    await t.open(inner.el);
    expect(t.host()?.parentElement).toBe(dialog);
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    cleanups.push(() => document.removeEventListener('keydown', seen));
    expect(t.key().defaultPrevented).toBe(true);
    // Held on: the repeats would close the dialog.
    expect(t.key({ repeat: true }).defaultPrevented).toBe(true);
    expect(seen).not.toHaveBeenCalled();
    await t.wait(0);
    expect(t.host()).toBeNull();
    // The next press is the dialog's.
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
    expect(t.key().defaultPrevented).toBe(false);
  });

  it('closes with the dialog that holds it: it must not come back with it', async () => {
    const t = setup();
    const dialog = document.body.appendChild(document.createElement('dialog'));
    cleanups.push(fakeState(dialog, ':modal'));
    const inner = translation('对话框里的译文。', dialog);
    t.paragraphs.set(inner.unit, { el: inner.el, engine: 'google' });
    await t.open(inner.el);
    dialog.dispatchEvent(new Event('close'));
    await t.wait(0);
    expect(t.host()).toBeNull();
  });

  it('a held Escape closes nothing by its repeats', async () => {
    const t = setup();
    await t.open();
    t.key({ repeat: true });
    expect(t.isOpen()).toBe(true);
  });
});

describe('one Escape, one layer', () => {
  const isleView = () =>
    document.querySelector('et-isle')?.shadowRoot?.querySelector('.r')?.getAttribute('data-view');

  /** The real isle, over the same session. */
  function withIsle({ env }: ReturnType<typeof sharedEnv>, session: PageSession) {
    const isle = createIsle({
      session,
      deps: {
        getConfig: async () => createDefaultConfig('zh-CN'),
        watchConfig: () => () => {},
        listEngines: async () => ENGINES,
        openPalette: () => {},
        paletteShortcut: async () => '',
      },
      env,
    });
    cleanups.push(() => isle.destroy());
  }

  it.each(['before', 'after'] as const)(
    'the isle and the panel (the isle listening %s it)',
    async (order) => {
      const t = setup({ [order]: withIsle });
      await t.wait(0);
      t.run();
      await t.open();
      expect(t.isOpen()).toBe(true);
      // As hovering its dot does: the panel stays.
      const shadow = document.querySelector('et-isle')?.shadowRoot as ShadowRoot;
      shadow.querySelector<HTMLElement>('.hit')?.click();
      t.run();
      expect(isleView()).toBe('isle');
      expect(t.isOpen()).toBe(true);

      t.key();
      // Held on.
      t.key({ repeat: true });
      await t.wait(0);
      t.key({ repeat: true });
      expect(t.host()).toBeNull();
      expect(isleView()).toBe('isle');
      t.key();
      expect(isleView()).toBe('dot');
    },
  );

  it('the selection card and the panel: the card first', async () => {
    const t = setup();
    await t.open();
    const card = createSelectionCard({
      deps: {
        getConfig: async () => createDefaultConfig('zh-CN'),
        watchConfig: () => () => {},
        listEngines: async () => ENGINES,
        detectLanguage: async () => ({ isReliable: false, languages: [] }),
        openSettings: () => {},
        addTerm: async () => {},
      },
      port: {
        request: () => ({ id: '1', outcome: new Promise(() => {}), cancel: () => {} }),
        cancelAll: () => {},
        dispose: () => {},
      },
      env: t.env,
    });
    cleanups.push(() => card.dispose());
    card.open({ source: 'harness' });
    await t.wait(0);
    t.run();
    const cardOpen = () => !!document.querySelector('et-selection[data-open]');
    expect(cardOpen()).toBe(true);
    expect(t.isOpen()).toBe(true);

    t.key();
    t.key({ repeat: true });
    await t.wait(0);
    t.run();
    t.key({ repeat: true });
    await t.wait(300);
    expect(cardOpen()).toBe(false);
    expect(t.isOpen()).toBe(true);
    t.key();
    expect(t.isOpen()).toBe(false);
  });

  it('takes the key once the card is hidden with its dialog', async () => {
    const t = setup();
    await t.open();
    const card = otherHost('et-selection');
    t.key();
    expect(t.isOpen()).toBe(true);
    card.checkVisibility = () => false;
    t.key();
    expect(t.isOpen()).toBe(false);
  });
});

describe('the session', () => {
  it('without one running nothing is listened to', () => {
    const t = setup({ state: { phase: 'idle' } });
    expect(t.listeners.size()).toBe(0);
    t.emit({ phase: 'running' });
    expect(t.listeners.size()).toBeGreaterThan(0);
    const some = t.listeners.size();
    t.emit({ phase: 'done' });
    expect(t.listeners.size()).toBe(some);
    t.emit({ phase: 'idle' });
    expect(t.listeners.size()).toBe(0);
  });

  it('works for held paragraphs alone', async () => {
    const t = setup({ state: { scope: 'units', phase: 'done' } });
    await t.open();
    expect(t.isOpen()).toBe(true);
  });

  it.each([
    ['stops', { phase: 'idle' }],
    ['halts', { halted: true }],
  ] as const)('leaves nothing behind once it %s', async (_name, patch) => {
    const t = setup();
    await t.open();
    window.dispatchEvent(new Event('scroll'));
    t.emit(patch);
    await t.wait(0);
    expect(t.host()).toBeNull();
    expect(t.listeners.size()).toBe(0);
    expect(t.frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves nothing behind when disposed of, whatever shows', async () => {
    for (const act of [
      async (t: ReturnType<typeof setup>) => t.restOn(),
      async (t: ReturnType<typeof setup>) => t.open(),
      async (t: ReturnType<typeof setup>) => {
        await t.open();
        // Closed, its host waiting out the event.
        t.key();
      },
      async (t: ReturnType<typeof setup>) => {
        await t.restOn();
        t.move(document.body, 900, 700);
      },
    ]) {
      const t = setup();
      await act(t);
      t.panel.dispose();
      expect(t.host()).toBeNull();
      expect(t.listeners.size()).toBe(0);
      expect(t.subscribers()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

describe('forged events', () => {
  it('a page script can neither bring the button up nor press it', async () => {
    const t = setup({ realTrust: true });
    await t.restOn();
    expect(t.host()).toBeNull();
    expect(t.session.paragraphAt).not.toHaveBeenCalled();
  });

  it('nor press a row, or close the panel', async () => {
    const t = setup();
    let trusted = true;
    t.panel.dispose();
    const env = { ...t.env, isTrusted: () => trusted };
    const panel = createParagraphPanel({ session: t.session, deps: t.deps, env });
    cleanups.push(() => panel.dispose());
    await t.restOn();
    trusted = false;
    t.click(t.button());
    await t.wait(0);
    expect(t.deps.listEngines).not.toHaveBeenCalled();
    trusted = true;
    t.click(t.button());
    await t.wait(600);
    trusted = false;
    t.pick('deepseek');
    t.click(t.row('deepseek'), 0, 0, 0);
    t.key();
    t.press(document.body);
    window.dispatchEvent(new Event('blur'));
    document.body.dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(t.session.retranslate).not.toHaveBeenCalled();
    expect(t.isOpen()).toBe(true);
  });
});

describe('places', () => {
  const VP = { w: 1000, h: 800 };
  const RIGHT = { left: 944, top: 300, right: 984, bottom: 500 };
  const LEFT = { left: 16, top: 300, right: 56, bottom: 500 };
  const BOTTOM = { left: 744, top: 744, right: 984, bottom: 784 };
  const box = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
  });

  it('keeps the button inside the viewport', () => {
    expect(placeButton(box(100, 100, 990, 124), VP)).toEqual({ x: 968, y: 100 });
    // The end of a long paragraph, below the fold.
    expect(placeButton(box(100, 900, 300, 924), VP)).toEqual({ x: 308, y: 768 });
    expect(placeButton(box(100, -60, 300, -36), VP)).toEqual({ x: 308, y: 8 });
  });

  it('moves the button to the isle’s inner side when they meet', () => {
    expect(placeButton(box(100, 400, 930, 424), VP, RIGHT)).toEqual({ x: 912, y: 400 });
    expect(placeButton(box(10, 400, 20, 424), VP, LEFT)).toEqual({ x: 64, y: 400 });
    expect(placeButton(box(100, 750, 800, 774), VP, BOTTOM)).toEqual({ x: 808, y: 712 });
    // Clear of it: where it would be without one.
    expect(placeButton(box(100, 100, 930, 124), VP, RIGHT)).toEqual({ x: 938, y: 100 });
  });

  it('knows whether the button would be under the pointer', () => {
    expect(covers({ x: 100, y: 100 }, { x: 110, y: 110 })).toBe(true);
    expect(covers({ x: 100, y: 100 }, { x: 99, y: 110 })).toBe(false);
    expect(covers({ x: 100, y: 100 }, { x: 110, y: 125 })).toBe(false);
  });

  it('puts the panel below, else above, else inside the viewport over the translation', () => {
    const button = { x: 408, y: 224 };
    expect(placePanel(box(100, 200, 700, 248), button, 200, VP)).toEqual({
      x: 200,
      y: 256,
      w: 232,
      maxH: 784,
    });
    expect(placePanel(box(100, 600, 700, 648), button, 200, VP).y).toBe(392);
    // Neither side has room: a translation filling the viewport.
    expect(placePanel(box(100, 100, 700, 700), button, 200, VP).y).toBe(592);
    // Taller than the viewport: from the top edge, scrolling inside.
    expect(placePanel(box(100, 100, 700, 200), button, 900, VP)).toMatchObject({ y: 8, maxH: 784 });
  });

  it('does not start left of the translation, nor leave a narrow viewport', () => {
    expect(placePanel(box(300, 200, 700, 248), { x: 330, y: 224 }, 200, VP).x).toBe(300);
    expect(placePanel(box(900, 200, 990, 248), { x: 968, y: 224 }, 200, VP).x).toBe(760);
    expect(
      placePanel(box(8, 20, 192, 60), { x: 100, y: 40 }, 200, { w: 200, h: 800 }),
    ).toMatchObject({ x: 8, w: 184 });
  });

  it('steps away from a side isle, stays above a bottom one, and covers it without room', () => {
    const at = { x: 912, y: 324 };
    expect(placePanel(box(500, 300, 940, 348), at, 200, VP, RIGHT).x).toBe(704);
    expect(placePanel(box(10, 300, 400, 348), { x: 20, y: 324 }, 200, VP, LEFT).x).toBe(64);
    // 560 + 8 + 200 = 768 would fit the viewport, but not above the isle (736): it flips.
    expect(placePanel(box(700, 512, 940, 560), at, 200, VP).y).toBe(568);
    expect(placePanel(box(700, 512, 940, 560), at, 200, VP, BOTTOM).y).toBe(304);
    // No room beside it.
    const narrow = { w: 260, h: 800 };
    const isle = { left: 204, top: 300, right: 244, bottom: 500 };
    expect(placePanel(box(8, 300, 200, 348), { x: 172, y: 324 }, 200, narrow, isle).x).toBe(8);
  });
});
