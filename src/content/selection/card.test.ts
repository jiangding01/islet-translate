// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createDefaultConfig } from '@/lib/config/defaults';
import type { ConfigV1 } from '@/lib/config/types';
import { withUserMessage } from '@/lib/error-messages';
import { appError } from '@/lib/errors';
import type { GlossaryDraft } from '@/lib/glossary/types';
import type { DetectedLanguages, LanguageCode } from '@/lib/languages';
import type { Outcome } from '@/lib/messaging/port';
import type {
  EngineOptions,
  TranslateChunk,
  TranslateDone,
  TranslateRequest,
} from '@/lib/messaging/protocol';
import { createGetMessage, loadLocales } from '../../../scripts/i18n-messages.mjs';
import type { SelectionRuntime, SelectionSnapshot } from '../runtime-contract';
import { fakeState } from '../test-utils';
import { type CardEnv, createSelectionCard } from './card';
import { extractText } from './extract';
import { normalizeSelectionText } from './open';
import type { CardPort } from './request';
import { SETTLE_MS, START_TIMEOUT_MS } from './speech';

const ENGINES: EngineOptions = {
  configured: 'deepseek',
  options: [
    { id: 'google', name: 'Google 翻译', short: 'G', ready: true },
    { id: 'openai', name: 'OpenAI', short: 'AI', ready: false, note: '未配置密钥' },
    { id: 'deepseek', name: 'DeepSeek', short: 'DS', ready: true },
  ],
};

/** Google with a two-part icon (one part in the text color); the others without one. */
const WITH_ICONS: EngineOptions = {
  ...ENGINES,
  options: ENGINES.options.map((option) =>
    option.id === 'google'
      ? {
          ...option,
          icon: {
            viewBox: '0 0 24 24',
            paths: [{ d: 'M0 0h9z', fill: '#4285F4' }, { d: 'M1 1h9z' }],
          },
        }
      : option,
  ),
};

const RECT = { left: 100, top: 200, right: 300, bottom: 224 };

function fakePort() {
  const sent: {
    payload: TranslateRequest;
    chunk: (chunk: TranslateChunk) => void;
    finish: (outcome: Outcome<TranslateDone>) => void;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  const port: CardPort = {
    request(payload, onChunk) {
      let finish: (outcome: Outcome<TranslateDone>) => void = () => {};
      const outcome = new Promise<Outcome<TranslateDone>>((resolve) => {
        finish = resolve;
      });
      const cancel = vi.fn(() => finish({ status: 'cancelled' }));
      sent.push({ payload, chunk: (chunk) => onChunk?.(chunk), finish, cancel });
      return { id: String(sent.length), outcome, cancel };
    },
    cancelAll: vi.fn(),
    dispose: vi.fn(),
  };
  return { port, sent };
}

function fakeSynth(voices: unknown[]) {
  const synth = {
    speaking: false,
    pending: false,
    getVoices: () => voices,
    speak: vi.fn((utterance: SpeechSynthesisUtterance) => {
      synth.speaking = true;
      utterance.onstart?.({} as SpeechSynthesisEvent);
    }),
    cancel: vi.fn(() => {
      synth.speaking = false;
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  return synth;
}

interface Options {
  detection?: DetectedLanguages;
  voices?: unknown[];
  trusted?: boolean;
  background?: string;
  writeClipboard?: (text: string) => Promise<void>;
  config?: (config: ConfigV1) => void;
  /** The config is not read before this. */
  configRead?: Promise<void>;
}

const cleanups: (() => void)[] = [];

function setup(options: Options = {}) {
  const frames = new Map<number, () => void>();
  let handle = 0;
  let clock = 0;
  const config = createDefaultConfig('zh-CN');
  config.translation.engine = 'deepseek';
  options.config?.(config);
  const { port, sent } = fakePort();
  const synth = fakeSynth(options.voices ?? ['voice']);
  let trusted = options.trusted ?? true;
  const deps = {
    getConfig: vi.fn(async () => {
      await options.configRead;
      return config;
    }),
    watchConfig: vi.fn(() => vi.fn()),
    listEngines: vi.fn(async () => ENGINES),
    detectLanguage: vi.fn(
      async (): Promise<DetectedLanguages> =>
        options.detection ?? { isReliable: true, languages: [{ language: 'en', percentage: 98 }] },
    ),
    openSettings: vi.fn<(page?: 'glossary') => void>(),
    addTerm: vi.fn(async (_entry: GlossaryDraft): Promise<void> => {}),
  };
  const env: CardEnv = {
    win: window,
    raf: (callback) => {
      frames.set(++handle, callback);
      return handle;
    },
    cancelRaf: (id) => {
      frames.delete(id);
    },
    now: () => clock,
    matchMedia: () => ({ matches: false }),
    elementsFromPoint: () => [document.body],
    getComputedStyle: () =>
      ({
        position: 'static',
        bottom: 'auto',
        backgroundColor: options.background ?? 'rgb(255, 255, 255)',
        colorScheme: 'normal',
      }) as CSSStyleDeclaration,
    shadowMode: 'open',
    isTrusted: () => trusted,
    speech: {
      synth,
      createUtterance: (text) =>
        ({
          text,
          lang: '',
          onstart: null,
          onend: null,
          onerror: null,
        }) as unknown as SpeechSynthesisUtterance,
    },
    writeClipboard: options.writeClipboard ?? vi.fn(async () => {}),
  };
  const card: SelectionRuntime = createSelectionCard({ deps, port, env });
  cleanups.push(() => card.dispose());

  /** Runs animation frames until the shape rests (or `max` frames). */
  const run = (max = 200) => {
    for (let i = 0; i < max && frames.size > 0; i += 1) {
      const batch = [...frames.values()];
      frames.clear();
      clock += 16;
      for (const callback of batch) callback();
    }
  };
  const host = () => document.querySelector('et-selection') as HTMLElement | null;
  const $ = <T extends Element = HTMLElement>(selector: string) =>
    host()?.shadowRoot?.querySelector(selector) as T | null;
  const view = () => $('.r')?.getAttribute('data-view') ?? 'gone';
  const click = (selector: string) =>
    $(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return {
    card,
    deps,
    port,
    sent,
    synth,
    config,
    run,
    host,
    $,
    view,
    click,
    setTrusted: (value: boolean) => {
      trusted = value;
    },
    advance: (ms: number) => {
      clock += ms;
      return vi.advanceTimersByTimeAsync(ms);
    },
  };
}

/** A selection of `node` (or a text node's [start, end)) as the bootstrap snapshots it. */
function snapshotOf(node: Node, start?: number, end?: number): SelectionSnapshot {
  const range = document.createRange();
  if (start !== undefined) {
    range.setStart(node, start);
    range.setEnd(node, end ?? (node as Text).data.length);
  } else range.selectNodeContents(node);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return {
    source: normalizeSelectionText(selection?.toString() ?? ''),
    rect: { ...RECT },
    // The bottom right of the last character, as the watch takes it.
    anchor: { x: RECT.right, y: RECT.bottom },
    range: range.cloneRange(),
  };
}

const SENTENCE = 'A paper map never tells you where to go.';

function page() {
  document.body.innerHTML = `<p id="p">${SENTENCE}</p><p id="q">It shows you everything at once and lets you decide.</p>`;
  return {
    p: (document.getElementById('p') as HTMLElement).firstChild as Text,
    q: (document.getElementById('q') as HTMLElement).firstChild as Text,
  };
}

const final = (
  text: string,
  disposition: 'translated' | 'unchanged' | 'same-language' = 'translated',
) => ({ id: 's', text, disposition, cached: false }) as TranslateChunk;

/** Shows the dot for `snapshot` and waits for the language check. */
async function dot(t: ReturnType<typeof setup>, snapshot: SelectionSnapshot) {
  t.card.showDot(snapshot);
  await t.advance(0);
  t.run();
}

beforeEach(() => {
  vi.useFakeTimers();
  const proto = Range.prototype as unknown as Record<string, unknown>;
  const original = proto.getClientRects;
  proto.getClientRects = () => [{ ...RECT, width: 200, height: 24, x: 100, y: 200 }];
  cleanups.push(() => {
    proto.getClientRects = original;
  });
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  // The key guards (swallowKey) end by themselves: none is left for the next test's keys.
  vi.advanceTimersByTime(1000);
  document.body.innerHTML = '';
  for (const element of [...document.documentElement.children]) {
    if (element !== document.head && element !== document.body) element.remove();
  }
  vi.useRealTimers();
});

describe('hard rules (plan 1.2)', () => {
  it('request text === source line === extraction, for a word, half a sentence and a sentence', async () => {
    const { p } = page();
    for (const [start, end] of [
      [8, 11],
      [0, 20],
      [0, SENTENCE.length],
    ] as const) {
      const t = setup();
      const snapshot = snapshotOf(p, start, end);
      const extracted = extractText(snapshot.range as Range, window, snapshot.source);
      t.card.open({ source: snapshot.source, selection: snapshot });
      const sent = t.sent.at(-1)?.payload.items[0]?.text;
      expect(sent).toBe(SENTENCE.slice(start, end));
      expect(sent).toBe(extracted);
      expect(t.$('.st')?.textContent).toBe(extracted);
      t.card.dispose();
    }
  });

  it('uses what the user sees: hidden original text never reaches the request', async () => {
    document.body.innerHTML =
      '<p id="p" data-et-only="">The original sentence.<et-tr data-et-s="">原来的句子。</et-tr></p>';
    const t = setup();
    const snapshot = snapshotOf(document.getElementById('p') as HTMLElement);
    expect(snapshot.source).toContain('The original');
    await dot(t, snapshot);
    t.click('.zn');
    expect(t.sent[0]?.payload.items[0]?.text).toBe('原来的句子。');
    expect(t.$('.st')?.textContent).toBe('原来的句子。');
  });

  it('asks nothing while only the dot shows; the card requests when it opens', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
    t.click('.zn');
    expect(t.view()).toBe('card');
    expect(t.sent).toHaveLength(1);
    // The dot path does not force: the background may skip the same language.
    expect(t.sent[0]?.payload.force).toBeUndefined();
  });

  it('cancels the old request and drops its late results', async () => {
    const { p, q } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.click('[data-act="pin"]');
    // Pinned: a new selection the user made translates in place.
    window.dispatchEvent(new PointerEvent('pointerup'));
    await dot(t, snapshotOf(q, 0, 8));
    expect(t.sent).toHaveLength(2);
    expect(t.sent[0]?.cancel).toHaveBeenCalled();
    t.sent[0]?.chunk({ id: 's', delta: '地图' });
    t.sent[0]?.chunk(final('地图'));
    expect(t.$('.tw')).toBeNull();
    expect(t.$('.st')?.textContent).toBe('It shows');
    t.sent[1]?.chunk(final('它展示了'));
    expect(t.$('.tw')?.textContent).toBe('它展示了');
  });

  it('a reset clears what streamed: nothing is shown twice', () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    const r = t.sent[0];
    r?.chunk({ id: 's', delta: '纸质地图' });
    expect(t.$('.tw')?.textContent).toBe('纸质地图');
    expect(t.$('.cr')).not.toBeNull();
    r?.chunk({ id: 's', reset: true });
    expect(t.$('.tw')).toBeNull();
    expect(t.$('.sk')).not.toBeNull();
    r?.chunk({ id: 's', delta: '纸质地图' });
    r?.chunk({ id: 's', delta: '从不' });
    expect(t.$('.tw')?.textContent).toBe('纸质地图从不');
    r?.chunk(final('纸质地图从不告诉你该往哪走。'));
    expect(t.$('.tw')?.textContent).toBe('纸质地图从不告诉你该往哪走。');
    expect(t.$('.cr')).toBeNull();
  });

  it('a failure clears the half-done translation', () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    t.sent[0]?.chunk({ id: 's', delta: '纸质地图从' });
    // As the background sends it: with the copy attached (src/content/error-text.ts).
    t.sent[0]?.chunk({
      id: 's',
      error: withUserMessage(appError('provider', 'provider/server-error', 'x')),
    });
    expect(t.$('.tw')).toBeNull();
    expect(t.$('.er')?.textContent).toContain('翻译服务暂时出错');
    expect(t.$('[data-act="copy"]')?.getAttribute('aria-disabled')).toBe('true');
  });

  it('same-language and unchanged are notices with the source, never a translation', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    t.sent[0]?.chunk(final(SENTENCE, 'same-language'));
    expect(t.$('.tw')).toBeNull();
    expect(t.$('.nc')?.textContent).toBe('这段文字已经是 简体中文，不需要翻译。');
    expect(t.$('.st')?.getAttribute('aria-expanded')).toBe('true');
    expect(t.$('[data-act="copy"]')?.getAttribute('aria-disabled')).toBe('true');
    t.click('[data-act="retry"]');
    t.card.open({ source: '12345', selection: snapshotOf(p, 0, 5) });
    t.sent.at(-1)?.chunk(final('A pap', 'unchanged'));
    expect(t.$('.nc')?.textContent).toBe('这段文字不需要翻译。');
    expect(t.$('.tw')).toBeNull();
  });

  it('never sends more than 2000 characters: the card says so, untruncated', () => {
    const t = setup();
    const long = 'word '.repeat(450).trim();
    t.card.open({ source: long });
    expect(t.sent).toHaveLength(0);
    expect(t.$('.nc')?.textContent).toBe(
      '选中的文字太长（超过 2000 字），请缩小选区，或用整页翻译。',
    );
    expect(t.$('.st')?.textContent).toBe(long);
  });

  it('one source for every path: the dot and the menu agree on a ruby reading alone', async () => {
    document.body.innerHTML = '<p id="p">東京<ruby>漢<rt id="rt">かん</rt></ruby>字です</p>';
    const rt = (document.getElementById('rt') as HTMLElement).firstChild as Text;
    const viaDot = setup();
    await dot(viaDot, snapshotOf(rt));
    viaDot.click('.zn');
    const fromDot = viaDot.sent[0]?.payload.items[0]?.text;
    viaDot.card.dispose();
    const viaMenu = setup();
    const snapshot = snapshotOf(rt);
    viaMenu.card.open({ source: snapshot.source, selection: snapshot });
    expect(fromDot).toBe('かん');
    expect(viaMenu.sent[0]?.payload.items[0]?.text).toBe(fromDot);
    expect(viaMenu.$('.st')?.textContent).toBe(fromDot);
  });

  it('a pinned card retranslates only after a real gesture, never for a script moving the selection', async () => {
    const { p, q } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.click('[data-act="pin"]');
    // A page script cycling the selection: selectionchange only, no gesture.
    for (let i = 0; i < 4; i += 1) {
      const text = i % 2 ? p : q;
      document.getSelection()?.selectAllChildren(text.parentNode as Node);
      await dot(t, snapshotOf(text, 0, 8));
    }
    expect(t.sent).toHaveLength(1);
    // A forged pointerup is no gesture either.
    t.setTrusted(false);
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    t.setTrusted(true);
    await dot(t, snapshotOf(q, 0, 8));
    expect(t.sent).toHaveLength(1);
    // A gesture too long ago does not count.
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await t.advance(1500);
    await dot(t, snapshotOf(q, 0, 8));
    expect(t.sent).toHaveLength(1);
    // The user's own release: the pinned card translates the new selection.
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await dot(t, snapshotOf(q, 0, 8));
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.payload.items[0]?.text).toBe('It shows');
  });

  it('menu and shortcut force the translation; the dot path does not', () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    expect(t.sent[0]?.payload.force).toBe(true);
  });
});

describe('dot', () => {
  it('opens on hover only after the pointer left it first', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    const zone = t.$('.zn') as HTMLElement;
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(400);
    expect(t.view()).toBe('dot');
    // Away (more than 14px from the dot), then back and rest 300ms.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 400 }));
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(250);
    expect(t.view()).toBe('dot');
    await t.advance(60);
    expect(t.view()).toBe('card');
  });

  it('a press on the text of the translation or the senses leaves the page selection alone', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    t.click('.zn');
    t.sent[0]?.chunk(final('地图'));
    for (const [part, kept] of [
      ['.tx', true],
      ['.sn', true],
      // It has the scrollbar.
      ['.bd', false],
    ] as const) {
      const target = t.$(part) as HTMLElement;
      for (const type of ['pointerdown', 'mousedown']) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        expect(event.defaultPrevented, `${type} on ${part}`).toBe(kept);
      }
    }
  });

  /** The dot's center, from its 28px round hit zone. */
  const dotAt = (t: ReturnType<typeof setup>) => {
    const zone = t.$('.zn') as HTMLElement;
    return {
      x: Number.parseFloat(zone.style.left) + 14,
      y: Number.parseFloat(zone.style.top) + 14,
    };
  };
  /** The dot for `RECT`: on the last line's bottom edge, 7px right of the last character. */
  const DOT_AT = { x: RECT.right + 7, y: RECT.bottom };
  /** A drag over `RECT` let go on its last character: inside the dot's 14px zone. */
  const ON_END = { x: RECT.right - 1, y: RECT.bottom - 4 };
  /** A drag let go in the blank space right of the line's end: far outside the zone. */
  const IN_BLANK = { x: RECT.right + 160, y: (RECT.top + RECT.bottom) / 2 };

  it('sits at the bottom right of the last character and never moves for the release', async () => {
    const { p } = page();
    for (const pointer of [ON_END, IN_BLANK, undefined]) {
      const t = setup();
      await dot(t, { ...snapshotOf(p, 8, 11), pointer });
      expect(dotAt(t)).toEqual(DOT_AT);
      t.card.dispose();
    }
  });

  it('opens 300ms after the pointer comes in from outside, no other move needed', async () => {
    const { p } = page();
    const t = setup();
    // Released out in the blank space: already outside, so coming in is a visit.
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: IN_BLANK });
    const zone = t.$('.zn') as HTMLElement;
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(250);
    expect(t.view()).toBe('dot');
    await t.advance(60);
    expect(t.view()).toBe('card');
  });

  it('a hand resting where the drag ended never opens it', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_END });
    // The zone appears under the still pointer (Chrome sends pointerenter for that) and the
    // browser may repeat the resting position (a synthetic move): still nothing.
    t.$('.zn')?.dispatchEvent(new PointerEvent('pointerenter'));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: ON_END.x, clientY: ON_END.y }));
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
  });

  it('released in the blank space and left there: nothing opens', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: IN_BLANK });
    window.dispatchEvent(
      new PointerEvent('pointermove', { clientX: IN_BLANK.x, clientY: IN_BLANK.y }),
    );
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
  });

  it('a pointer already on the dot when it appears must leave and come back', async () => {
    const { p, q } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    const at = dotAt(t);
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x + 3, clientY: at.y }));
    // The next selection's dot shows up right under it.
    await dot(t, snapshotOf(q, 0, 8));
    const zone = t.$('.zn') as HTMLElement;
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(400);
    expect(t.view()).toBe('dot');
    // Still inside the 14px circle (a diagonal the old square counted as outside): no.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x + 9, clientY: at.y + 9 }));
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(400);
    expect(t.view()).toBe('dot');
    // Just outside the 14px circle, then back in.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x + 15, clientY: at.y }));
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(310);
    expect(t.view()).toBe('card');
  });

  /** A drag let go on the dot itself, not on the text: 3px from its center. */
  const ON_DOT = { x: DOT_AT.x - 3, y: DOT_AT.y };
  /** Chrome's pointerenter for the zone that shows up (or moves) under the pointer. */
  const enter = (t: ReturnType<typeof setup>, at: { x: number; y: number }) =>
    t.$('.zn')?.dispatchEvent(new PointerEvent('pointerenter', { clientX: at.x, clientY: at.y }));
  const move = (at: { x: number; y: number }) =>
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x, clientY: at.y }));

  it('released on the dot and left there: opens after 600ms, without leaving first', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_DOT });
    enter(t, ON_DOT);
    await t.advance(550);
    expect(t.view()).toBe('dot');
    await t.advance(60);
    expect(t.view()).toBe('card');
    expect(t.sent).toHaveLength(1);
  });

  it('released beside the dot, then moved onto it: the rest counts from there', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_END });
    enter(t, ON_END);
    await t.advance(500);
    move(ON_DOT);
    await t.advance(300);
    // Moving about on the dot does not start it over.
    move(DOT_AT);
    await t.advance(250);
    expect(t.view()).toBe('dot');
    await t.advance(60);
    expect(t.view()).toBe('card');
  });

  it('moved off the dot before the 600ms are over: nothing opens', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_DOT });
    enter(t, ON_DOT);
    await t.advance(400);
    // Back over the text: still in the 14px zone, no longer on the dot.
    move(ON_END);
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
  });

  it('a rest cut short by leaving the zone starts over', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_DOT });
    enter(t, ON_DOT);
    await t.advance(400);
    t.$('.zn')?.dispatchEvent(new PointerEvent('pointerleave'));
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    move(DOT_AT);
    await t.advance(610);
    expect(t.view()).toBe('card');
  });

  it('a dot of a keyboard selection under a resting pointer does not open by itself', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    enter(t, ON_DOT);
    // The browser repeats the resting position: no move.
    move(ON_DOT);
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    // The hand moves on it, then rests: that is meant.
    move(DOT_AT);
    await t.advance(610);
    expect(t.view()).toBe('card');
  });

  it('a page scrolled under the resting pointer: no rest counts until the pointer moves', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_DOT });
    enter(t, ON_DOT);
    await t.advance(400);
    // 4px: the pointer is still on the dot, which came to it this time.
    const proto = Range.prototype as unknown as Record<string, unknown>;
    proto.getClientRects = () => [
      { left: 100, top: 196, right: 300, bottom: 220, width: 200, height: 24 },
    ];
    window.dispatchEvent(new Event('scroll'));
    t.run();
    expect(dotAt(t)).toEqual({ x: DOT_AT.x, y: DOT_AT.y - 4 });
    enter(t, ON_DOT);
    move(ON_DOT);
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
    move({ x: DOT_AT.x, y: DOT_AT.y - 4 });
    await t.advance(610);
    expect(t.view()).toBe('card');
  });

  it('a dot put where the pointer was let go (end of the text unknown) never opens by a rest', async () => {
    const { p } = page();
    const t = setup();
    const at = { x: 180, y: 210 };
    await dot(t, { ...snapshotOf(p, 8, 11), anchor: at, pointer: at });
    enter(t, at);
    await t.advance(1000);
    // A hand is never quite still.
    move({ x: at.x + 2, y: at.y });
    await t.advance(1000);
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
    // Out and back in opens it, as ever.
    move({ x: at.x + 60, y: at.y });
    enter(t, at);
    await t.advance(310);
    expect(t.view()).toBe('card');
  });

  it('a click opens it at once, even before the pointer was seen outside', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), pointer: ON_END });
    t.click('.zn');
    expect(t.view()).toBe('card');
    expect(t.sent).toHaveLength(1);
  });

  it('scrolled under a resting pointer, the dot must see it leave and come back', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    const at = dotAt(t);
    // The pointer rests 50px above the dot: outside it, so the dot is armed.
    const rest = { clientX: at.x, clientY: at.y - 50 };
    window.dispatchEvent(new PointerEvent('pointermove', rest));
    // The page scrolls 50px: the dot follows its selection right under the pointer.
    const proto = Range.prototype as unknown as Record<string, unknown>;
    proto.getClientRects = () => [
      { left: 100, top: 150, right: 300, bottom: 174, width: 200, height: 24 },
    ];
    window.dispatchEvent(new Event('scroll'));
    t.run();
    expect(dotAt(t)).toEqual({ x: at.x, y: at.y - 50 });
    expect(dotAt(t)).toEqual({ x: DOT_AT.x, y: DOT_AT.y - 50 });
    // Chrome then sends pointerenter for the element now under the still pointer.
    const zone = t.$('.zn') as HTMLElement;
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(400);
    expect(t.view()).toBe('dot');
    // Out and back in: a real visit opens it.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x + 40, clientY: at.y }));
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(310);
    expect(t.view()).toBe('card');
  });

  it('a pointer position from before the dot was mounted does not arm it', async () => {
    const { p, q } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 900, clientY: 700 }));
    t.card.hideDot();
    t.run();
    expect(t.host()).toBeNull();
    // The drag that makes the next selection ends on the new dot, unseen while unmounted.
    await dot(t, snapshotOf(q, 0, 8));
    t.$('.zn')?.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(400);
    expect(t.view()).toBe('dot');
  });

  it('a dot that jumps to a new selection drops the old hover timer', async () => {
    const { p, q } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 400 }));
    t.$('.zn')?.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(250);
    await dot(t, snapshotOf(q, 0, 8));
    await t.advance(100);
    expect(t.view()).toBe('dot');
    expect(t.sent).toHaveLength(0);
  });

  it('is a layer of its own: data-open while it shows, so one Escape closes only the dot', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    const host = t.host() as HTMLElement;
    expect(host.hasAttribute('data-open')).toBe(true);
    let seen: boolean | undefined;
    window.addEventListener(
      'keydown',
      () => {
        seen = host.hasAttribute('data-open');
      },
      { once: true },
    );
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(seen).toBe(true);
    await t.advance(0);
    expect(host.hasAttribute('data-open')).toBe(false);
  });

  it('a short visit does not open it', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 400 }));
    const zone = t.$('.zn') as HTMLElement;
    zone.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(200);
    zone.dispatchEvent(new PointerEvent('pointerleave'));
    await t.advance(400);
    expect(t.view()).toBe('dot');
  });

  it('is not shown for text already in the target language', async () => {
    document.body.innerHTML = '<p id="p">这是一段已经是简体中文的文字。</p>';
    const t = setup({
      detection: { isReliable: true, languages: [{ language: 'zh-CN', percentage: 99 }] },
    });
    await dot(t, snapshotOf(document.getElementById('p') as HTMLElement));
    expect(t.host()).toBeNull();
  });

  it('ignores untrusted clicks and presses (page scripts)', async () => {
    const { p } = page();
    const t = setup({ trusted: false });
    await dot(t, snapshotOf(p, 8, 11));
    t.click('.zn');
    expect(t.view()).toBe('dot');
  });

  it('keeps the page selection and focus: pointerdown and mousedown are prevented', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    for (const type of ['pointerdown', 'mousedown']) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      t.$('.zn')?.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    t.click('.zn');
    for (const type of ['pointerdown', 'mousedown']) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      t.$('[data-act="copy"]')?.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    for (const button of t.host()?.shadowRoot?.querySelectorAll('button') ?? []) {
      expect(button.getAttribute('tabindex')).toBe('-1');
    }
  });

  it('a closed selection does not pop up again until it is really gone', async () => {
    const { p } = page();
    const t = setup();
    const snapshot = snapshotOf(p, 8, 11);
    await dot(t, snapshot);
    t.click('.zn');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await t.advance(200);
    t.run();
    expect(t.host()).toBeNull();
    await dot(t, snapshotOf(p, 8, 11));
    expect(t.host()).toBeNull();
    // The selection went away and came back: a fresh selection.
    t.card.hideDot();
    await dot(t, snapshotOf(p, 8, 11));
    expect(t.view()).toBe('dot');
  });

  it('hideDot removes the dot but never an open card', async () => {
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    t.card.hideDot();
    t.run();
    expect(t.host()).toBeNull();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.card.hideDot();
    expect(t.view()).toBe('card');
  });
});

describe('card', () => {
  it('mounts a host under <html> with inline !important styles, raised on every open', () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    const host = t.host() as HTMLElement;
    expect(host.parentElement).toBe(document.documentElement);
    expect(host.style.getPropertyPriority('position')).toBe('important');
    expect(host.hasAttribute('data-open')).toBe(true);
    const shown = vi.fn();
    host.hidePopover = vi.fn();
    host.showPopover = shown;
    t.card.open({ source: 'paper', selection: snapshotOf(p, 2, 7) });
    expect(shown).toHaveBeenCalled();
  });

  describe('inside a modal dialog of the page', () => {
    function inDialog() {
      const { p, q } = page();
      const dialog = document.createElement('dialog');
      document.body.append(dialog);
      dialog.append(p.parentNode as Node);
      cleanups.push(fakeState(dialog, ':modal'));
      return { p, q, dialog };
    }
    const pressEscape = () => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        cancelable: true,
      });
      window.dispatchEvent(event);
      return event;
    };

    it('goes into it, and Escape closes the list, then the card, never the dialog', async () => {
      const { p, dialog } = inDialog();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      expect(t.host()?.parentNode).toBe(dialog);
      await t.advance(0);
      t.click('[data-act="engine"]');
      expect(pressEscape().defaultPrevented).toBe(true);
      expect(t.view()).toBe('card');
      expect(pressEscape().defaultPrevented).toBe(true);
      expect(t.view()).not.toBe('card');
    });

    it('a dot alone leaves Escape to the page, and so does a card the page removed', async () => {
      const { p } = inDialog();
      const t = setup();
      await dot(t, snapshotOf(p, 8, 11));
      expect(t.view()).toBe('dot');
      expect(pressEscape().defaultPrevented).toBe(false);
      t.card.open({ source: 'paper', selection: snapshotOf(p, 2, 7) });
      expect(t.view()).toBe('card');
      (t.host() as HTMLElement).remove();
      expect(pressEscape().defaultPrevented).toBe(false);
    });

    it('goes at once when the dialog closes', () => {
      const { p, dialog } = inDialog();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      dialog.dispatchEvent(new Event('close'));
      expect(t.host()).toBeNull();
      expect(t.sent[0]?.cancel).toHaveBeenCalled();
    });

    it('stays when something inside the dialog says it closed', () => {
      const { p, dialog } = inDialog();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      const inner = dialog.appendChild(document.createElement('div'));
      inner.dispatchEvent(new Event('close', { bubbles: true }));
      const toggled = Object.assign(new Event('toggle', { bubbles: true }), { newState: 'closed' });
      inner.dispatchEvent(toggled);
      expect(t.view()).toBe('card');
    });

    it('a pinned card that went with it leaves the next one to fold where it is', () => {
      const { p, q, dialog } = inDialog();
      const shapeX = (t: ReturnType<typeof setup>) => t.$('.sl')?.style.clipPath;
      const folded = (first: boolean) => {
        const t = setup();
        if (first) {
          t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
          t.run();
          t.click('[data-act="pin"]');
          t.run();
          dialog.dispatchEvent(new Event('close'));
        }
        t.card.open({ source: 'It shows', selection: snapshotOf(q, 0, 8) });
        t.run();
        t.card.close();
        t.run();
        const at = shapeX(t);
        t.card.dispose();
        return at;
      };
      const alone = folded(false);
      expect(alone).toMatch(/^inset/);
      expect(folded(true)).toBe(alone);
    });

    it('covered by a dialog opened on top, leaves Escape to that one', () => {
      const { p } = inDialog();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.click('[data-act="pin"]');
      const confirm = document.body.appendChild(document.createElement('dialog'));
      cleanups.push(fakeState(confirm, ':modal'));
      confirm.appendChild(document.createElement('button')).focus();
      expect(pressEscape().defaultPrevented).toBe(false);
    });

    it('goes at once when the page’s popover around it closes, not when one opens', () => {
      const { p } = page();
      cleanups.push(fakeState(p.parentNode as Element, ':popover-open'));
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      expect(t.host()?.parentNode).toBe(p.parentNode);
      const toggle = (newState: string) =>
        p.parentNode?.dispatchEvent(Object.assign(new Event('toggle'), { newState }));
      toggle('open');
      expect(t.host()).not.toBeNull();
      toggle('closed');
      expect(t.host()).toBeNull();
    });

    it('takes a triple click on the paragraph before it, which ends at its start', () => {
      const { p, dialog } = inDialog();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      expect(dialog.lastChild).toBe(t.host());
      const selection = snapshotOf(p);
      selection.range?.setEnd(t.host() as HTMLElement, 0);
      t.card.open({ source: SENTENCE, selection });
      expect(t.sent).toHaveLength(2);
    });

    it('a pinned card moves into it when opened again from the menu', () => {
      const { p, q, dialog } = inDialog();
      const t = setup();
      t.card.open({ source: 'It shows', selection: snapshotOf(q, 0, 8) });
      t.click('[data-act="pin"]');
      document.documentElement.append(t.host() as HTMLElement);
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      expect(t.host()?.parentNode).toBe(dialog);
    });

    it('a pinned card hidden with it is over: the next selection only gets a dot', async () => {
      const { p, q } = inDialog();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.click('[data-act="pin"]');
      (t.host() as unknown as { checkVisibility(): boolean }).checkVisibility = () => false;
      document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      await dot(t, snapshotOf(q, 0, 8));
      expect(t.view()).toBe('dot');
      expect(t.sent).toHaveLength(1);
    });

    it('a pinned card moves into it with a selection made there', async () => {
      const { p, q, dialog } = inDialog();
      const t = setup();
      t.card.open({ source: 'It shows', selection: snapshotOf(q, 0, 8) });
      // The modal dialog is on top of the page: only text outside it may still be selected.
      t.click('[data-act="pin"]');
      document.documentElement.append(t.host() as HTMLElement);
      document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      await dot(t, snapshotOf(p, 8, 11));
      expect(t.view()).toBe('card');
      expect(t.host()?.parentNode).toBe(dialog);
      expect(t.sent).toHaveLength(2);
    });
  });

  it('writes the theme explicitly: light, or dark on a dark page', () => {
    const { p } = page();
    const light = setup();
    light.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    expect(light.host()?.getAttribute('data-et-theme')).toBe('light');
    light.card.dispose();
    const dark = setup({ background: 'rgb(15, 17, 21)' });
    dark.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    expect(dark.host()?.getAttribute('data-et-theme')).toBe('dark');
  });

  it('shows the direction and the engine, and switches the engine for this card only', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    expect(t.$('.dir')?.textContent).toBe('English→简体中文');
    expect(t.$('.eb')?.textContent).toBe('DS');
    t.click('[data-act="engine"]');
    expect(t.$('.r')?.hasAttribute('data-list')).toBe(true);
    // Escape closes the list first, the card stays.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(t.$('.r')?.hasAttribute('data-list')).toBe(false);
    expect(t.view()).toBe('card');
    t.click('[data-act="engine"]');
    t.click('[data-id="google"]');
    expect(t.sent.at(-1)?.payload.engine).toBe('google');
    expect(t.config.translation.engine).toBe('deepseek');
    expect(t.$('.eb')?.textContent).toBe('G');
  });

  it('shows the engine as its vendor icon, or its short label without one', async () => {
    const { p } = page();
    const t = setup();
    t.deps.listEngines.mockResolvedValue(WITH_ICONS);
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    const engine = () => t.$('.eb') as HTMLElement;
    expect(engine().querySelector('.pf')?.textContent).toBe('DS');
    expect(engine().querySelector('svg.pi')).toBeNull();
    expect(engine().getAttribute('aria-label')).toBe('引擎：DeepSeek（点击切换）');

    t.click('[data-act="engine"]');
    const row = (id: string) => t.$(`.o[data-id="${id}"]`) as HTMLElement;
    expect(row('google').firstElementChild?.matches('svg.pi')).toBe(true);
    expect(row('google').querySelectorAll('path')).toHaveLength(2);
    expect(row('deepseek').firstElementChild?.matches('.pf')).toBe(true);
    expect(row('deepseek').querySelector('.nm')?.textContent).toBe('DeepSeek');
    expect(row('openai').querySelector('.pf')?.textContent).toBe('AI');

    t.click('[data-id="google"]');
    const icon = engine().querySelector('svg.pi');
    expect(icon).not.toBeNull();
    expect(
      [...(icon?.querySelectorAll('path') ?? [])].map((path) => path.getAttribute('fill')),
    ).toEqual(['#4285F4', 'currentColor']);
    expect(engine().querySelector('.pf')).toBeNull();
    expect(engine().textContent).toBe('');
    expect(engine().getAttribute('aria-label')).toBe('引擎：Google 翻译（点击切换）');
  });

  it('says "auto-detect" when the detection is not reliable', async () => {
    const { p } = page();
    const t = setup({ detection: { isReliable: false, languages: [] } });
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    await t.advance(0);
    expect(t.$('.dir')?.textContent).toBe('自动检测→简体中文');
  });

  it('says "auto-detect" for a reliable language outside the panel’s list', async () => {
    const { p } = page();
    const t = setup({
      detection: { isReliable: true, languages: [{ language: 'fr', percentage: 97 }] },
    });
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    expect(t.$('.dir')?.textContent).toBe('自动检测→简体中文');
  });

  it('names Traditional Chinese and Japanese as the panel does', async () => {
    const { p } = page();
    const t = setup({
      detection: { isReliable: true, languages: [{ language: 'zh-Hant', percentage: 95 }] },
      config: (config) => {
        config.language.target = 'ja';
      },
    });
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    expect(t.$('.dir')?.textContent).toBe('繁體中文→日本語');
  });

  it("shows the background's userMessage as text, else the generic sentence", async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    t.sent[0]?.chunk({
      id: 's',
      error: {
        ...appError('provider', 'provider/unauthorized', 'x'),
        userMessage: '密钥<i>无效</i>',
      },
    });
    await t.advance(0);
    expect(t.$('.er')?.textContent).toContain('密钥<i>无效</i>');
    expect(t.$('.er i')).toBeNull();
    t.click('[data-act="retry"]');
    t.sent.at(-1)?.chunk({ id: 's', error: appError('provider', 'provider/unauthorized', 'x') });
    await t.advance(0);
    expect(t.$('.er')?.textContent).toContain('操作失败，请重试。');
  });

  it('offers retry and Google after an error; the page-unreachable message on a dead context', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    t.sent[0]?.finish({
      status: 'error',
      error: appError('internal', 'internal/context-invalidated', 'x'),
    });
    await t.advance(0);
    expect(t.$('.er')?.textContent).toContain('无法连接页面，请刷新网页后重试');
    t.click('.ea [data-id="google"]');
    expect(t.sent.at(-1)?.payload.engine).toBe('google');
    t.sent.at(-1)?.chunk({ id: 's', error: appError('network', 'network/timeout', 'x') });
    // Already Google: only retry.
    expect(t.$('.ea [data-id="google"]')).toBeNull();
    t.click('[data-act="retry"]');
    expect(t.sent.at(-1)?.payload.engine).toBe('google');
  });

  describe('problems of the on-device engine', () => {
    async function failWith(code: `provider/${string}`, language?: string) {
      const { p } = page();
      const t = setup({
        config: (config) => {
          config.translation.engine = 'chrome-local';
        },
      });
      t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
      await t.advance(0);
      t.sent.at(-1)?.chunk({
        id: 's',
        error: withUserMessage({ ...appError('provider', code, 'x'), language }),
      });
      await t.advance(0);
      return t;
    }
    const buttons = (t: ReturnType<typeof setup>) =>
      [...(t.host()?.shadowRoot?.querySelectorAll('.ea button') ?? [])].map((el) => el.textContent);

    it('a missing language pack: the settings, or Google this once', async () => {
      const t = await failWith('provider/local-not-ready', 'ja');
      expect(t.$('.er')?.textContent).toContain('需要先准备日语的语言包。');
      expect(buttons(t)).toEqual(['去设置', '这次先用 Google 翻译']);
      t.click('[data-act="settings"]');
      expect(t.deps.openSettings).toHaveBeenCalledOnce();
      expect(t.sent).toHaveLength(1);
    });

    it('a language it does not read: only Google', async () => {
      const t = await failWith('provider/local-unsupported-source');
      expect(t.$('.er')?.textContent).toContain('本地翻译暂不支持这种语言。');
      expect(buttons(t)).toEqual(['这次先用 Google 翻译']);
      t.click('.ea [data-id="google"]');
      expect(t.sent.at(-1)?.payload.engine).toBe('google');
    });

    it('any other failure can be tried again', async () => {
      const t = await failWith('provider/server-error');
      expect(buttons(t)).toEqual(['重试', '这次先用 Google 翻译']);
    });
  });

  describe('the on-device engine in place of a failed Google', () => {
    const local = (sources: LanguageCode[]): EngineOptions => ({
      configured: 'google',
      options: [
        ...ENGINES.options,
        { id: 'chrome-local', name: 'Chrome 本地翻译', short: 'C', ready: true, sources },
      ],
    });
    /** `sources`: the packs that are there; undefined for a browser with none at all. */
    async function failWith(
      sources: LanguageCode[] | undefined,
      { language = 'en', reliable = true, fixed }: Record<string, unknown> = {},
      list: Promise<unknown> = Promise.resolve(),
    ) {
      const { p } = page();
      const t = setup({
        detection: {
          isReliable: reliable as boolean,
          languages: [{ language: language as string, percentage: 98 }],
        },
        config: (config) => {
          config.translation.engine = 'google';
          if (fixed) config.language.source = fixed as LanguageCode;
        },
      });
      t.deps.listEngines.mockImplementation(async () => {
        await list;
        return sources ? local(sources) : { ...ENGINES, configured: 'google' };
      });
      t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
      await t.advance(0);
      t.sent.at(-1)?.chunk({ id: 's', error: appError('provider', 'provider/server-error', 'x') });
      await t.advance(0);
      return t;
    }
    const buttons = (t: ReturnType<typeof setup>) =>
      [...(t.host()?.shadowRoot?.querySelectorAll('.ea button') ?? [])].map((el) => el.textContent);
    const BOTH = ['重试', '这次先用 Chrome 本地翻译'];

    it('translates on the device after a click, with Google as the way back', async () => {
      const t = await failWith(['en']);
      expect(buttons(t)).toEqual(BOTH);
      t.click('.ea [data-id="chrome-local"]');
      expect(t.sent).toHaveLength(2);
      expect(t.sent.at(-1)?.payload.engine).toBe('chrome-local');
      t.sent.at(-1)?.chunk({ id: 's', error: appError('provider', 'provider/server-error', 'x') });
      expect(buttons(t)).toEqual(['重试', '这次先用 Google 翻译']);
    });

    it.each([
      ['no pack at all', undefined, {}, false],
      ['another language than the text', ['en'], { language: 'ja' }, false],
      ['a language it never reads', ['en'], { language: 'fr' }, false],
      ['an unsure detection', ['en'], { language: 'fr', reliable: false }, true],
      ['the source language set by the user', ['ja'], { language: 'en', fixed: 'ja' }, true],
    ] as const)('%s', async (_name, sources, text, offered) => {
      const t = await failWith(sources && [...sources], text);
      expect(buttons(t)).toEqual(offered ? BOTH : ['重试']);
    });

    it('appears once the engine list answers, leaving the retry button alone', async () => {
      let answer: (value?: unknown) => void = () => {};
      const t = await failWith(['en'], {}, new Promise((resolve) => (answer = resolve)));
      expect(buttons(t)).toEqual(['重试']);
      const retry = t.$('[data-act="retry"]');
      answer();
      await t.advance(0);
      expect(buttons(t)).toEqual(BOTH);
      expect(t.$('[data-act="retry"]')).toBe(retry);
    });
  });

  it('closes on an outside press unless pinned; Escape closes a pinned one too', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await t.advance(200);
    t.run();
    expect(t.host()).toBeNull();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.click('[data-act="pin"]');
    expect(t.$('[data-act="pin"]')?.getAttribute('aria-label')).toBe('取消固定');
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await t.advance(200);
    expect(t.view()).toBe('card');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await t.advance(200);
    t.run();
    expect(t.host()).toBeNull();
  });

  it('keeps data-open through the Escape that closes it, so the isle leaves its layer', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    const host = t.host() as HTMLElement;
    let seen: boolean | undefined;
    window.addEventListener(
      'keydown',
      () => {
        seen = host.hasAttribute('data-open');
      },
      { once: true },
    );
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(seen).toBe(true);
    await t.advance(0);
    expect(host.hasAttribute('data-open')).toBe(false);
  });

  it('closes when the selection scrolls out of the viewport, follows it otherwise', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.run();
    const before = t.$('.cw')?.style.transform;
    const proto = Range.prototype as unknown as Record<string, unknown>;
    proto.getClientRects = () => [
      { left: 100, top: 150, right: 300, bottom: 174, width: 200, height: 24 },
    ];
    window.dispatchEvent(new Event('scroll'));
    t.run();
    expect(t.view()).toBe('card');
    expect(t.$('.cw')?.style.transform).not.toBe(before);
    proto.getClientRects = () => [
      { left: 100, top: -60, right: 300, bottom: -36, width: 200, height: 24 },
    ];
    window.dispatchEvent(new Event('scroll'));
    t.run(1);
    await t.advance(200);
    t.run();
    expect(t.host()).toBeNull();
  });

  describe('the page laid out anew', () => {
    const proto = () => Range.prototype as unknown as Record<string, unknown>;
    /** The selection's lines, each [left, top, right]. */
    const lines = (...at: [number, number, number][]) => {
      proto().getClientRects = () =>
        at.map(([left, top, right]) => ({
          left,
          top,
          right,
          bottom: top + 24,
          width: right - left,
          height: 24,
        }));
    };
    const zone = (t: ReturnType<typeof setup>) => {
      const { left, top } = (t.$('.zn') as HTMLElement).style;
      return { x: Number.parseFloat(left), y: Number.parseFloat(top) };
    };
    const card = (t: ReturnType<typeof setup>) => {
      const match = /translate\(([-\d.]+)px,([-\d.]+)px\)/.exec(t.$('.cw')?.style.transform ?? '');
      return { x: Number(match?.[1]), y: Number(match?.[2]) };
    };
    const size = (width: number) => {
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
      vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width);
      window.dispatchEvent(new Event('resize'));
    };
    afterEach(() => vi.restoreAllMocks());

    it('the dot goes to the new end of the text, not along with the outline', async () => {
      const { p } = page();
      const t = setup();
      await dot(t, snapshotOf(p, 8, 11));
      t.run();
      const before = zone(t);
      // Wrapped: two lines, the last one short. The outline's right edge did not move.
      lines([100, 200, 300], [100, 224, 160]);
      window.dispatchEvent(new Event('resize'));
      t.run();
      expect(zone(t)).toEqual({ x: before.x - 140, y: before.y + 24 });
    });

    it('the dot is drawn anew when only the viewport changed: no bar across the page', async () => {
      const { p } = page();
      const t = setup();
      size(1000);
      lines([100, 200, 300]);
      await dot(t, snapshotOf(p, 8, 11));
      t.run();
      const inset = () =>
        /inset\([-\d.]+px ([-\d.]+)px [-\d.]+px ([-\d.]+)px/.exec(t.$('.sl')?.style.clipPath ?? '');
      const width = (at: number) => at - Number(inset()?.[1]) - Number(inset()?.[2]);
      expect(width(1000)).toBeCloseTo(10);
      size(1500);
      t.run();
      expect(width(1500)).toBeCloseTo(10);
    });

    it('a dot held at the edge of a narrow window returns to the text in a wide one', async () => {
      const { p } = page();
      const t = setup();
      size(300);
      lines([100, 200, 299]);
      await dot(t, { ...snapshotOf(p, 8, 11), anchor: { x: 299, y: 224 } });
      t.run();
      const before = zone(t);
      size(1000);
      t.run();
      expect(zone(t).x).toBe(before.x + (299 + 7) - (300 - 12));
    });

    it('a card scrolled moves by the end of the text; wrapped anew, it is placed anew', async () => {
      const { p } = page();
      const t = setup();
      lines([100, 200, 300], [100, 224, 160]);
      t.card.open({
        source: 'map',
        selection: {
          ...snapshotOf(p, 8, 11),
          rect: { left: 100, top: 200, right: 300, bottom: 248 },
          anchor: { x: 160, y: 248 },
        },
      });
      t.run();
      expect(card(t)).toEqual({ x: 167, y: 248 });
      lines([120, 150, 320], [120, 174, 180]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      expect(card(t)).toEqual({ x: 187, y: 198 });
      // The last line is longer now, the outline as wide as before plus a line.
      lines([120, 150, 320], [120, 174, 320], [120, 198, 220]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      expect(card(t)).toEqual({ x: 227, y: 222 });
    });

    it('a card whose text now ends near the edge grows to the other side, on scroll or resize', async () => {
      const { p } = page();
      for (const type of ['scroll', 'resize']) {
        const t = setup();
        size(1000);
        lines([100, 200, 300]);
        t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
        t.run();
        expect(card(t)).toEqual({ x: 307, y: 224 });
        lines([100, 200, 900]);
        window.dispatchEvent(new Event(type));
        t.run();
        // Its right corner on the dot: to the right there is no room.
        expect(card(t)).toEqual({ x: 907 - 360, y: 224 });
        t.card.dispose();
      }
    });

    it('a scroll that moves nothing leaves a pointer resting on the dot to open it', async () => {
      const { p } = page();
      const t = setup();
      lines([100, 200, 300]);
      await dot(t, { ...snapshotOf(p, 8, 11), pointer: { x: 500, y: 400 } });
      t.run();
      const at = { clientX: 307, clientY: 224 };
      window.dispatchEvent(new PointerEvent('pointermove', at));
      t.$('.zn')?.dispatchEvent(new PointerEvent('pointerenter', at));
      window.dispatchEvent(new Event('scroll'));
      t.run();
      await t.advance(400);
      expect(t.view()).toBe('card');
    });

    it('a selection known only by the pointer keeps its dot at the pointer', async () => {
      const { p } = page();
      const t = setup();
      lines([100, 200, 300]);
      const pointer = { x: 180, y: 210 };
      await dot(t, { ...snapshotOf(p, 8, 11), pointer, anchor: pointer });
      t.run();
      const before = zone(t);
      lines([100, 170, 300]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      expect(zone(t)).toEqual({ x: before.x, y: before.y - 30 });
    });

    it('unpinned with its selection out of view, the card stays through scroll, resize and isle, and folds in place', async () => {
      const { p } = page();
      const t = setup();
      size(1000);
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.run();
      t.click('[data-act="pin"]');
      lines([100, -60, 300]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      t.click('[data-act="pin"]');
      t.run();
      const at = card(t);
      lines([100, -90, 300]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      await t.advance(200);
      expect(t.view()).toBe('card');
      expect(card(t)).toEqual(at);
      // In view again: it does not jump to it either.
      lines([100, 400, 300]);
      window.dispatchEvent(new Event('scroll'));
      size(1100);
      t.run();
      expect(card(t)).toEqual(at);
      const isle = document.createElement('et-isle');
      isle.setAttribute('data-et-rect', '1040,200,40,100');
      cleanups.push(() => isle.remove());
      document.documentElement.append(isle);
      await t.advance(0);
      t.run();
      expect(card(t)).toEqual(at);
      // A window too small for where it is takes it along.
      size(420);
      t.run();
      expect(card(t).x).toBe(420 - 8 - 360);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      t.run();
      const aura = /translate\(([-\d.]+)px,([-\d.]+)px\)/.exec(t.$('.au')?.style.transform ?? '');
      expect(Number(aura?.[1]) + 12).toBeCloseTo(420 - 8 - 180);
      expect(Number(aura?.[2]) + 12).toBeCloseTo(at.y + 20);
    });

    it('a card with no selection: centred again on resize, but not once it was pinned and let go', () => {
      const t = setup();
      size(1000);
      t.card.open({ source: 'map' });
      t.run();
      expect(card(t).x).toBe(320);
      size(1200);
      t.run();
      expect(card(t).x).toBe(420);
      t.click('[data-act="pin"]');
      t.click('[data-act="pin"]');
      size(1400);
      t.run();
      expect(card(t).x).toBe(420);
      // The next one starts over.
      t.card.open({ source: 'maps' });
      size(1000);
      t.run();
      expect(card(t).x).toBe(320);
    });

    it('pinned or left in place, the card narrows with a window narrower than itself', () => {
      const t = setup();
      size(1000);
      t.card.open({ source: 'map' });
      t.click('[data-act="pin"]');
      size(300);
      t.run();
      expect(card(t).x).toBe(8);
      expect((t.$('.cw') as HTMLElement).style.width).toBe('284px');
      size(1000);
      t.click('[data-act="pin"]');
      size(320);
      t.run();
      expect(card(t).x).toBe(8);
      expect((t.$('.cw') as HTMLElement).style.width).toBe('304px');
    });

    it('a card opened while the last one folds in place folds into its own dot', async () => {
      const { p } = page();
      const t = setup();
      size(1000);
      t.card.open({ source: 'maps' });
      t.run();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      t.run(1);
      lines([100, 200, 300]);
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.run();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      t.run();
      const aura = /translate\(([-\d.]+)px,([-\d.]+)px\)/.exec(t.$('.au')?.style.transform ?? '');
      expect([Number(aura?.[1]) + 12, Number(aura?.[2]) + 12]).toEqual([307, 224]);
    });

    it('a window change that leaves the selection out of view folds the card away; it may return', async () => {
      const { p } = page();
      const t = setup();
      size(1000);
      lines([100, 200, 300]);
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.run();
      lines([100, 5000, 300]);
      size(500);
      t.run(1);
      await t.advance(200);
      t.run();
      expect(t.host()).toBeNull();
      lines([100, 300, 300]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      expect(t.view()).toBe('dot');
    });

    it('a scrollbar come or gone (no resize event) redraws the dot at the next scroll', async () => {
      const { p } = page();
      const t = setup();
      size(1000);
      lines([100, 200, 300]);
      await dot(t, snapshotOf(p, 8, 11));
      t.run();
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(985);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      const inset = /inset\([-\d.]+px ([-\d.]+)px [-\d.]+px ([-\d.]+)px/.exec(
        t.$('.sl')?.style.clipPath ?? '',
      );
      expect(985 - Number(inset?.[1]) - Number(inset?.[2])).toBeCloseTo(10);
    });

    it('left in place, then pinned and let go with its selection in view, it follows again', () => {
      const { p } = page();
      const t = setup();
      size(1000);
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.run();
      t.click('[data-act="pin"]');
      lines([100, -60, 300]);
      t.click('[data-act="pin"]');
      t.click('[data-act="pin"]');
      lines([100, 200, 300]);
      t.click('[data-act="pin"]');
      lines([100, 240, 300]);
      size(1100);
      t.run();
      expect(card(t)).toEqual({ x: 307, y: 264 });
    });

    it('the next card after one left in place follows its selection again', async () => {
      const { p, q } = page();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      t.run();
      t.click('[data-act="pin"]');
      lines([100, -60, 300]);
      t.click('[data-act="pin"]');
      t.run();
      lines([100, 200, 300]);
      await dot(t, snapshotOf(q, 0, 8));
      t.run();
      const before = zone(t);
      lines([100, 180, 300]);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      expect(zone(t).y).toBe(before.y - 20);
    });
  });

  describe('scrolled out and back (parked)', () => {
    const proto = () => Range.prototype as unknown as Record<string, unknown>;
    const at = (top: number) => {
      proto().getClientRects = () => [
        { left: 100, top, right: 300, bottom: top + 24, width: 200, height: 24 },
      ];
    };
    const scroll = async (t: ReturnType<typeof setup>) => {
      window.dispatchEvent(new Event('scroll'));
      t.run(1);
      await t.advance(200);
      t.run();
    };

    it('the card folds away when its selection leaves; back in view, the dot returns', async () => {
      const { p } = page();
      const t = setup();
      await dot(t, snapshotOf(p, 8, 11));
      t.click('.zn');
      t.run();
      expect(t.view()).toBe('card');
      expect(t.sent).toHaveLength(1);
      at(-60);
      await scroll(t);
      expect(t.host()).toBeNull();
      at(150);
      await scroll(t);
      expect(t.view()).toBe('dot');
      // Only the dot: nothing is asked for again.
      expect(t.sent).toHaveLength(1);
      // Back and forth again still works.
      at(-60);
      await scroll(t);
      expect(t.host()).toBeNull();
      at(160);
      await scroll(t);
      expect(t.view()).toBe('dot');
    });

    it('back in view under a resting pointer, the dot still waits for it to come in', async () => {
      const { p } = page();
      const t = setup();
      // Released out in the blank space when it first showed (armed then); that position
      // is stale by the time it returns.
      await dot(t, { ...snapshotOf(p, 8, 11), pointer: { x: RECT.right + 160, y: 212 } });
      at(-60);
      await scroll(t);
      at(200);
      await scroll(t);
      expect(t.view()).toBe('dot');
      t.$('.zn')?.dispatchEvent(new PointerEvent('pointerenter'));
      await t.advance(400);
      expect(t.view()).toBe('dot');
      expect(t.sent).toHaveLength(0);
    });

    it('a dot scrolled out and back comes back too', async () => {
      const { p } = page();
      const t = setup();
      await dot(t, snapshotOf(p, 8, 11));
      at(900);
      await scroll(t);
      expect(t.host()).toBeNull();
      at(300);
      await scroll(t);
      expect(t.view()).toBe('dot');
      expect(t.sent).toHaveLength(0);
    });

    it('closed with Escape: scrolling never brings it back', async () => {
      const { p } = page();
      const t = setup();
      await dot(t, snapshotOf(p, 8, 11));
      t.click('.zn');
      t.run();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await t.advance(200);
      t.run();
      expect(t.host()).toBeNull();
      at(-60);
      await scroll(t);
      at(150);
      await scroll(t);
      expect(t.host()).toBeNull();
    });

    describe('a new selection turned away while parked ends the parking (no ghost dot)', () => {
      const parkedDot = async (t: ReturnType<typeof setup>, p: Text) => {
        await dot(t, snapshotOf(p, 8, 11));
        at(-60);
        await scroll(t);
        expect(t.host()).toBeNull();
      };
      const comesBack = async (t: ReturnType<typeof setup>) => {
        at(150);
        await scroll(t);
        return t.host() !== null;
      };

      it('too short', async () => {
        const { p } = page();
        const t = setup();
        await parkedDot(t, p);
        t.card.showDot(snapshotOf(p, 0, 1));
        await t.advance(0);
        expect(await comesBack(t)).toBe(false);
      });

      it('too long', async () => {
        document.body.innerHTML = `<p id="p">${SENTENCE}</p><p id="long">${'word '.repeat(500)}</p>`;
        const p = (document.getElementById('p') as HTMLElement).firstChild as Text;
        const t = setup();
        await parkedDot(t, p);
        t.card.showDot(snapshotOf(document.getElementById('long') as HTMLElement));
        await t.advance(0);
        expect(await comesBack(t)).toBe(false);
      });

      it('closed before (dismissed)', async () => {
        const { p, q } = page();
        const t = setup();
        await dot(t, snapshotOf(q, 0, 8));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await t.advance(200);
        t.run();
        expect(t.host()).toBeNull();
        await parkedDot(t, p);
        t.card.showDot(snapshotOf(q, 0, 8));
        await t.advance(0);
        expect(await comesBack(t)).toBe(false);
      });

      it('already in the target language', async () => {
        document.body.innerHTML = `<p id="p">${SENTENCE}</p><p id="zh">这是一段已经是简体中文的文字。</p>`;
        const p = (document.getElementById('p') as HTMLElement).firstChild as Text;
        const t = setup();
        await parkedDot(t, p);
        t.deps.detectLanguage.mockResolvedValueOnce({
          isReliable: true,
          languages: [{ language: 'zh-CN', percentage: 99 }],
        });
        t.card.showDot(snapshotOf(document.getElementById('zh') as HTMLElement));
        await t.advance(0);
        expect(await comesBack(t)).toBe(false);
      });

      it('control: with nothing turned away, the parked dot does come back', async () => {
        const { p } = page();
        const t = setup();
        await parkedDot(t, p);
        expect(await comesBack(t)).toBe(true);
      });
    });

    it('the selection gone, or the runtime disposed, ends the parking', async () => {
      const { p } = page();
      const t = setup();
      const listening = vi.spyOn(window, 'removeEventListener');
      await dot(t, snapshotOf(p, 8, 11));
      at(-60);
      await scroll(t);
      t.card.hideDot();
      at(150);
      await scroll(t);
      expect(t.host()).toBeNull();

      await dot(t, snapshotOf(p, 8, 11));
      // Parking adds its own scroll and resize listeners (unmounting removes others).
      const adding = vi.spyOn(window, 'addEventListener');
      at(-60);
      await scroll(t);
      const parkedOn = (type: string) =>
        adding.mock.calls.filter(([name]) => name === type).map(([, listener]) => listener);
      const parked = { scroll: parkedOn('scroll'), resize: parkedOn('resize') };
      adding.mockRestore();
      expect(parked.scroll).toHaveLength(1);
      expect(parked.resize).toHaveLength(1);
      listening.mockClear();
      t.card.dispose();
      expect(listening).toHaveBeenCalledWith('scroll', parked.scroll[0], true);
      expect(listening).toHaveBeenCalledWith('resize', parked.resize[0]);
      at(150);
      await scroll(t);
      expect(t.host()).toBeNull();
      listening.mockRestore();
    });
  });

  it('grows from the dot’s corner and keeps clear of the page isle', async () => {
    const { p } = page();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const snapshot = { ...snapshotOf(p, 8, 11), anchor: { x: width - 40, y: RECT.bottom } };
    const shape = (t: ReturnType<typeof setup>) => {
      const match = /translate\(([-\d.]+)px,([-\d.]+)px\)/.exec(t.$('.cw')?.style.transform ?? '');
      return { x: Number(match?.[1]), y: Number(match?.[2]) };
    };
    const t = setup();
    t.card.open({ source: 'map', selection: snapshot });
    t.run();
    // Right half: the card's top right corner on the dot (center = anchor + (7, 0)).
    expect(shape(t).x + 360).toBe(width - 40 + 7);
    expect(shape(t).y).toBe(RECT.bottom);
    t.card.dispose();

    const isle = document.createElement('et-isle');
    isle.setAttribute('data-et-rect', `${width - 56},300,40,186`);
    document.documentElement.append(isle);
    const u = setup();
    u.card.open({ source: 'map', selection: snapshot });
    u.run();
    expect(shape(u).x + 360).toBe(width - 56 - 8);
    isle.remove();
  });

  it('opened from the menu: a top corner of the card on the end of the selection', () => {
    const { p } = page();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const shape = (t: ReturnType<typeof setup>) => {
      const match = /translate\(([-\d.]+)px,([-\d.]+)px\)/.exec(t.$('.cw')?.style.transform ?? '');
      return { x: Number(match?.[1]), y: Number(match?.[2]) };
    };
    // Right half: the top right corner, on the spot the dot would take.
    const right = { x: width - 200, y: RECT.bottom };
    const t = setup();
    t.card.open({ source: 'map', selection: { ...snapshotOf(p, 8, 11), anchor: right } });
    t.run();
    expect(Math.abs(shape(t).x + 360 - (right.x + 7))).toBeLessThanOrEqual(1);
    expect(Math.abs(shape(t).y - right.y)).toBeLessThanOrEqual(1);
    t.card.dispose();
    // Left half: the top left corner.
    const left = { x: 150, y: RECT.bottom };
    const u = setup();
    u.card.open({ source: 'map', selection: { ...snapshotOf(p, 8, 11), anchor: left } });
    u.run();
    expect(Math.abs(shape(u).x - (left.x + 7))).toBeLessThanOrEqual(1);
    expect(Math.abs(shape(u).y - left.y)).toBeLessThanOrEqual(1);
  });

  it('grows out of the dot: mid-animation its top corner is still on the dot', async () => {
    const { p } = page();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const anchor = { x: width - 200, y: RECT.bottom };
    const t = setup();
    await dot(t, { ...snapshotOf(p, 8, 11), anchor });
    t.click('.zn');
    t.run(4);
    const layer = t.$('.sh') as HTMLElement;
    const box = {
      left: Number.parseFloat(layer.style.left),
      top: Number.parseFloat(layer.style.top),
      width: Number.parseFloat(layer.style.width),
    };
    // Still growing, its top right corner within the dot's 5px radius of the dot's center.
    expect(box.width).toBeGreaterThan(20);
    expect(box.width).toBeLessThan(340);
    expect(Math.abs(box.left + box.width - (anchor.x + 7))).toBeLessThanOrEqual(5);
    expect(Math.abs(box.top - anchor.y)).toBeLessThanOrEqual(5);
  });

  describe('the page isle moving while the card is open', () => {
    const shape = (t: ReturnType<typeof setup>) => {
      const match = /translate\(([-\d.]+)px,([-\d.]+)px\)/.exec(t.$('.cw')?.style.transform ?? '');
      return { x: Number(match?.[1]), y: Number(match?.[2]) };
    };
    const width = () => document.documentElement.clientWidth || window.innerWidth;
    const isleAt = (rect: string) => {
      const isle = document.createElement('et-isle');
      isle.setAttribute('data-et-rect', rect);
      document.documentElement.append(isle);
      cleanups.push(() => isle.remove());
      return isle;
    };
    const openRight = async (t: ReturnType<typeof setup>) => {
      const { p } = page();
      t.card.open({
        source: 'map',
        selection: { ...snapshotOf(p, 8, 11), anchor: { x: width() - 40, y: RECT.bottom } },
      });
      t.run();
    };

    it('re-places the card when data-et-rect changes, once per frame', async () => {
      // Docked right but below the card's reach ([224, 604]): nothing to avoid yet.
      expect(window.innerHeight).toBeGreaterThanOrEqual(768);
      const isle = isleAt(`${width() - 56},640,40,100`);
      const t = setup();
      await openRight(t);
      const free = shape(t).x;
      expect(free + 360).toBe(width() - 40 + 7);
      const replace = vi.spyOn(Element.prototype, 'getAttribute');
      isle.setAttribute('data-et-rect', `${width() - 56},250,40,186`);
      isle.setAttribute('data-et-rect', `${width() - 56},300,40,186`);
      await t.advance(0);
      // Not read in the observer callback: only in the next frame.
      expect(replace.mock.calls.filter(([name]) => name === 'data-et-rect')).toHaveLength(0);
      t.run();
      expect(replace.mock.calls.filter(([name]) => name === 'data-et-rect')).toHaveLength(1);
      replace.mockRestore();
      expect(shape(t).x + 360).toBe(width() - 56 - 8);
    });

    it('stops watching once the card closes, and on dispose', async () => {
      const isle = isleAt(`${width() - 56},640,40,100`);
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
      const t = setup();
      await openRight(t);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(disconnect).toHaveBeenCalled();
      await t.advance(200);
      t.run();
      expect(t.host()).toBeNull();
      // Changes after closing schedule nothing.
      isle.setAttribute('data-et-rect', `${width() - 56},300,40,186`);
      await t.advance(0);
      t.run();
      disconnect.mockClear();
      const u = setup();
      await openRight(u);
      u.card.dispose();
      expect(disconnect).toHaveBeenCalled();
      disconnect.mockRestore();
    });

    it('only the isle under <html> counts, not one a page put in its body', async () => {
      const { p } = page();
      const fake = document.createElement('et-isle');
      fake.setAttribute('data-et-rect', `${width() - 56},300,40,186`);
      document.body.append(fake);
      const t = setup();
      t.card.open({
        source: 'map',
        selection: { ...snapshotOf(p, 8, 11), anchor: { x: width() - 40, y: RECT.bottom } },
      });
      t.run();
      expect(shape(t).x + 360).toBe(width() - 40 + 7);
    });
  });

  it('pinned: stays put on scroll and drags by its header', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.run();
    t.click('[data-act="pin"]');
    t.run();
    const proto = Range.prototype as unknown as Record<string, unknown>;
    proto.getClientRects = () => [
      { left: 100, top: -60, right: 300, bottom: -36, width: 200, height: 24 },
    ];
    window.dispatchEvent(new Event('scroll'));
    t.run();
    expect(t.view()).toBe('card');
    const at = t.$('.cw')?.style.transform;
    const header = t.$('.hd') as HTMLElement;
    header.dispatchEvent(
      new PointerEvent('pointerdown', {
        button: 0,
        clientX: 200,
        clientY: 240,
        pointerId: 1,
        cancelable: true,
      }),
    );
    expect(t.$('.r')?.hasAttribute('data-drag')).toBe(true);
    header.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 260, clientY: 300, pointerId: 1 }),
    );
    t.run();
    header.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    expect(t.$('.r')?.hasAttribute('data-drag')).toBe(false);
    expect(t.$('.cw')?.style.transform).not.toBe(at);
    // Unpinned: back to following the selection (which is now out of view: it stays).
    t.click('[data-act="pin"]');
    expect(t.$('[data-act="pin"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(t.view()).toBe('card');
  });

  it('announces "正在翻译" and "已翻译" once per request', () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    t.run(1);
    expect(t.$('.sr[role="status"]')?.textContent).toBe('正在翻译');
    t.sent[0]?.chunk({ id: 's', delta: '纸' });
    t.sent[0]?.chunk({ id: 's', reset: true });
    t.run(1);
    expect(t.$('.sr[role="status"]')?.textContent).toBe('正在翻译');
    t.sent[0]?.chunk(final('纸质地图'));
    t.run(1);
    expect(t.$('.sr[role="status"]')?.textContent).toBe('已翻译');
  });

  it('copies the translation; the fallback restores the selection and focus and is quiet', async () => {
    const { p, q } = page();
    const t = setup({ writeClipboard: vi.fn(async () => Promise.reject(new Error('denied'))) });
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: typeof exec }).execCommand = exec;
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    const snapshot = snapshotOf(p, 8, 11);
    t.card.open({ source: 'map', selection: snapshot });
    t.sent[0]?.chunk(final('地图'));
    t.click('[data-act="copy"]');
    await t.advance(0);
    expect(exec).toHaveBeenCalledWith('copy');
    const range = document.getSelection()?.getRangeAt(0);
    expect(range?.startOffset).toBe(8);
    expect(range?.endOffset).toBe(11);
    expect(document.activeElement).toBe(input);
    expect(t.$('[data-act="copy"]')?.getAttribute('aria-label')).toBe('已复制');
    // Selection changes caused by the copy are not new selections.
    t.card.hideDot();
    t.card.showDot(snapshotOf(q, 0, 8));
    await t.advance(0);
    t.run();
    expect(t.view()).toBe('card');
    expect(t.sent).toHaveLength(1);
    expect(t.$('.st')?.textContent).toBe('map');
    await t.advance(1600);
    expect(t.$('[data-act="copy"]')?.getAttribute('aria-label')).toBe('复制译文');
  });

  it('reads a source in another language in its own language', async () => {
    const { p } = page();
    const t = setup({
      detection: { isReliable: true, languages: [{ language: 'fr', percentage: 97 }] },
    });
    t.card.open({ source: 'Bonjour tout le monde', selection: snapshotOf(p) });
    await t.advance(0);
    t.click('[data-act="speak"]');
    expect(t.synth.speak.mock.calls[0]?.[0]).toMatchObject({ lang: 'fr' });
    t.card.dispose();
  });

  it('reads the source aloud and stops on close; greys out without voices', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    t.click('[data-act="speak"]');
    expect(t.synth.speak).toHaveBeenCalledOnce();
    const utterance = t.synth.speak.mock.calls[0]?.[0] as unknown as { text: string; lang: string };
    // English reads in an American voice by default.
    expect(utterance).toMatchObject({ text: SENTENCE, lang: 'en-US' });
    expect(t.$('[data-act="speak"]')?.getAttribute('aria-label')).toBe('停止朗读');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(t.synth.cancel).toHaveBeenCalledOnce();
    t.card.dispose();

    const mute = setup({ voices: [] });
    mute.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await mute.advance(1100);
    const speak = mute.$('[data-act="speak"]');
    expect(speak?.getAttribute('aria-disabled')).toBe('true');
    expect(speak?.getAttribute('aria-label')).toBe('这台设备没有可用的朗读语音');
    mute.click('[data-act="speak"]');
    expect(mute.synth.speak).not.toHaveBeenCalled();
  });

  it('asks for voices again on the next card when there were none', async () => {
    const { p, q } = page();
    const voices: unknown[] = [];
    const t = setup({ voices });
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(1100);
    expect(t.$('[data-act="speak"]')?.getAttribute('aria-disabled')).toBe('true');
    // The list came late.
    voices.push('voice');
    t.card.open({ source: 'It shows', selection: snapshotOf(q, 0, 8) });
    await t.advance(0);
    expect(t.$('[data-act="speak"]')?.getAttribute('aria-disabled')).toBe('false');
  });

  it('dispose removes everything, stops speech and closes the port', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    t.click('[data-act="speak"]');
    t.card.dispose();
    expect(t.host()).toBeNull();
    expect(t.synth.cancel).toHaveBeenCalled();
    expect(t.port.dispose).toHaveBeenCalled();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    expect(t.host()).toBeNull();
  });

  it('a card with no selection (iframe text) still translates exactly that text', () => {
    const t = setup();
    t.card.open({ source: 'Text from a frame' });
    expect(t.sent[0]?.payload.items[0]?.text).toBe('Text from a frame');
    expect(t.$('.st')?.textContent).toBe('Text from a frame');
  });

  it('the menu or shortcut on text inside the card itself does nothing', () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.sent[0]?.chunk(final('地图'));
    const range = document.createRange();
    range.selectNode(t.host() as HTMLElement);
    t.card.open({
      source: '地图',
      selection: { source: '地图', rect: RECT, anchor: { x: 0, y: 0 }, range },
    });
    expect(t.sent).toHaveLength(1);
    expect(t.$('.st')?.textContent).toBe('map');
    expect(t.$('.tw')?.textContent).toBe('地图');
  });

  it('ignores a selection inside the card itself', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    t.click('[data-act="pin"]');
    const host = t.host() as HTMLElement;
    const range = document.createRange();
    range.selectNode(host);
    t.card.showDot({ source: '地图', rect: RECT, anchor: { x: 0, y: 0 }, range });
    await t.advance(0);
    expect(t.sent).toHaveLength(1);
  });
});

describe('phonetic', () => {
  /** Opens the card for "map" through the dot, so the config and the detection are known. */
  async function openWord(t: ReturnType<typeof setup>, start = 8, end = 11) {
    const { p } = page();
    await dot(t, snapshotOf(p, start, end));
    t.click('.zn');
  }
  const shown = (t: ReturnType<typeof setup>) => t.$('.ph')?.textContent;

  afterEach(() => {
    document.documentElement.removeAttribute('lang');
  });

  /** The phonetic buttons' accessible names. */
  const labels = (t: ReturnType<typeof setup>) =>
    [...(t.$('.ph')?.querySelectorAll('.pb') ?? [])].map((b) => b.getAttribute('aria-label'));

  it('asks for it for a single English word, and shows both accents after the word', async () => {
    const t = setup();
    await openWord(t);
    expect(t.sent[0]?.payload.phonetic).toBe(true);
    expect(shown(t)).toBe('');
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp', us: 'mæp' } });
    expect(shown(t)).toBe('UK/mæp/US/mæp/');
    expect(labels(t)).toEqual(['英式发音 /mæp/，点击朗读', '美式发音 /mæp/，点击朗读']);
    // English phonetics, whatever the UI language the card host carries.
    expect(t.$('.ph')?.getAttribute('lang')).toBe('en');
    expect(t.$('.st')?.textContent).toBe('map');
    // The word and the phonetic share one wrapping box; the word is still the expand button.
    expect(t.$('.sw')?.firstElementChild).toBe(t.$('.st'));
    expect(t.$('.st')?.getAttribute('aria-expanded')).toBe('false');
    t.sent[0]?.chunk(final('地图'));
    expect(shown(t)).toBe('UK/mæp/US/mæp/');
    expect(t.$('.tx')?.textContent).toBe('地图');
  });

  it('shows only the accent it has', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: { us: 'mæp' } });
    expect(shown(t)).toBe('US/mæp/');
    expect(labels(t)).toEqual(['美式发音 /mæp/，点击朗读']);
  });

  it('shows one that arrives after the translation, with its headword', async () => {
    document.body.innerHTML = '<p id="p">Two maps.</p>';
    const t = setup();
    const text = (document.getElementById('p') as HTMLElement).firstChild as Text;
    await dot(t, snapshotOf(text, 4, 8));
    t.click('.zn');
    expect(t.sent[0]?.payload).toMatchObject({ items: [{ text: 'maps' }], phonetic: true });
    t.sent[0]?.chunk(final('地图'));
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp', us: 'mæp' }, lemma: 'map' });
    expect(shown(t)).toBe('mapUK/mæp/US/mæp/');
    expect(t.$('.lm')?.textContent).toBe('map');
    expect(t.$('.tx')?.textContent).toBe('地图');
  });

  it('reads the word in a British or an American voice, stopping the last one first', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp', us: 'mæp' } });
    t.click('.pb[data-l="uk"]');
    expect(t.synth.speak).toHaveBeenCalledTimes(1);
    expect(t.synth.speak.mock.calls[0]?.[0]).toMatchObject({ text: 'map', lang: 'en-GB' });
    t.click('.pb[data-l="us"]');
    expect(t.synth.cancel).toHaveBeenCalledTimes(1);
    // Chrome stalls on a voice spoken right after cancel: it waits a moment.
    expect(t.synth.speak).toHaveBeenCalledTimes(1);
    await t.advance(SETTLE_MS);
    expect(t.synth.speak.mock.calls[1]?.[0]).toMatchObject({ text: 'map', lang: 'en-US' });
    // The footer's button still reads the source, and shows the word being read.
    expect(t.$('[data-act="speak"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a reading no voice answers says so on the button pressed, for three seconds', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp', us: 'mæp' } });
    // The voice never starts (Chrome's stall, or an online voice with no answer).
    t.synth.speak.mockImplementation(() => {});
    const tip = () => t.$('.tp') as HTMLElement;
    for (const selector of ['.pb[data-l="us"]', '[data-act="speak"]']) {
      t.click(selector);
      expect(t.$('[data-act="speak"]')?.getAttribute('aria-pressed')).toBe('true');
      await t.advance(START_TIMEOUT_MS);
      expect(t.$('[data-act="speak"]')?.getAttribute('aria-pressed')).toBe('false');
      expect(tip().textContent).toBe('朗读没有响应，请稍后再试');
      expect(tip().style.opacity).toBe('1');
      t.run();
      expect(t.$('[role="status"]')?.textContent).toBe('朗读没有响应，请稍后再试');
      await t.advance(2900);
      expect(tip().style.opacity).toBe('1');
      await t.advance(100);
      expect(tip().style.opacity).toBe('0');
      await t.advance(SETTLE_MS);
    }
    // The footer's tip is its own label again.
    t.$('[data-act="speak"]')?.dispatchEvent(new PointerEvent('pointerenter'));
    await t.advance(1000);
    expect(tip().textContent).toBe('朗读原文');
  });

  it('a reading that ends normally shows no tip', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp' } });
    t.click('.pb[data-l="uk"]');
    const utterance = t.synth.speak.mock.calls[0]?.[0];
    utterance?.onend?.({} as SpeechSynthesisEvent);
    expect(t.$('[data-act="speak"]')?.getAttribute('aria-pressed')).toBe('false');
    await t.advance(START_TIMEOUT_MS * 2);
    expect((t.$('.tp') as HTMLElement).textContent).toBe('');
    expect(t.synth.cancel).not.toHaveBeenCalled();
  });

  it('reads the headword when its readings are the ones shown', async () => {
    document.body.innerHTML = '<p id="p">Two maps.</p>';
    const t = setup();
    const text = (document.getElementById('p') as HTMLElement).firstChild as Text;
    await dot(t, snapshotOf(text, 4, 8));
    t.click('.zn');
    t.sent[0]?.chunk({ id: 's', phonetic: { us: 'mæp' }, lemma: 'map' });
    t.click('.pb[data-l="us"]');
    expect(t.synth.speak.mock.calls[0]?.[0]).toMatchObject({ text: 'map', lang: 'en-US' });
  });

  it('keeps the phonetic buttons out of the tab order like every card button (plan 4.3)', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp' } });
    const say = t.$('.pb') as HTMLButtonElement;
    expect(say.tagName).toBe('BUTTON');
    expect(say.getAttribute('tabindex')).toBe('-1');
    expect(say.getAttribute('aria-label')).toBe('英式发音 /mæp/，点击朗读');
  });

  it('clears it on a retranslation, and asks again', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp' } });
    t.sent[0]?.chunk(final('地图'));
    t.click('[data-act="engine"]');
    await t.advance(0);
    t.click('[data-id="google"]');
    expect(shown(t)).toBe('');
    expect(t.sent[1]?.payload).toMatchObject({ engine: 'google', phonetic: true });
    // The old request's late phonetic is not shown on the new one.
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'old' } });
    expect(shown(t)).toBe('');
  });

  it('clears it for a new selection on a pinned card', async () => {
    const { p, q } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    t.click('.zn');
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp' } });
    t.click('[data-act="pin"]');
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    t.card.showDot(snapshotOf(q, 0, 8));
    await t.advance(0);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.payload.phonetic).toBeUndefined();
    expect(shown(t)).toBe('');
  });

  it('does not ask for a sentence, an English target or a word detected as another language', async () => {
    const sentence = setup();
    const { p } = page();
    await dot(sentence, snapshotOf(p));
    sentence.click('.zn');
    expect(sentence.sent[0]?.payload.phonetic).toBeUndefined();
    sentence.card.dispose();

    // Opened from the menu once the config is read: only the target says no.
    document.documentElement.lang = 'en';
    const english = setup({
      config: (config) => {
        config.language.target = 'en';
      },
    });
    await english.advance(0);
    english.card.open({ source: 'map', selection: snapshotOf(page().p, 8, 11) });
    expect(english.sent[0]?.payload.phonetic).toBeUndefined();
    english.card.dispose();
    const chinese = setup();
    await chinese.advance(0);
    chinese.card.open({ source: 'map', selection: snapshotOf(page().p, 8, 11) });
    expect(chinese.sent[0]?.payload.phonetic).toBe(true);
    chinese.card.dispose();

    const french = setup({
      detection: { isReliable: true, languages: [{ language: 'fr', percentage: 99 }] },
    });
    await openWord(french);
    expect(french.sent[0]?.payload.phonetic).toBeUndefined();
  });

  it('falls back to the page language when the detection is not reliable', async () => {
    // A Chinese page (Google results with a Chinese interface): the word is English.
    document.documentElement.lang = 'zh-CN';
    const chinese = setup({ detection: { isReliable: false, languages: [] } });
    await openWord(chinese);
    expect(chinese.sent[0]?.payload.phonetic).toBe(true);
    chinese.card.dispose();

    // A French page: the word may be French.
    document.documentElement.lang = 'fr';
    const french = setup({ detection: { isReliable: false, languages: [] } });
    await openWord(french);
    expect(french.sent[0]?.payload.phonetic).toBeUndefined();
    french.card.dispose();
    document.documentElement.lang = '';
  });
});

/** The real clock: the tests' own stands still. */
const realNow = performance.now.bind(performance);

describe('dictionary senses', () => {
  const SAID = {
    own: ['a. 上述的'],
    base: { word: 'say', lines: ['vt. 说, 讲', 'n. 意见, 发言权'] },
  };
  async function openWord(t: ReturnType<typeof setup>) {
    const { p } = page();
    await dot(t, snapshotOf(p, 8, 11));
    t.click('.zn');
  }
  const box = (t: ReturnType<typeof setup>) => t.$('.sn') as HTMLElement;
  const texts = (t: ReturnType<typeof setup>) => [...box(t).children].map((el) => el.textContent);

  it('lists its own senses, then the headword and its senses, under the translation', async () => {
    const t = setup();
    await openWord(t);
    expect(box(t).hidden).toBe(true);
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'sed' }, senses: SAID });
    t.sent[0]?.chunk(final('说'));
    expect(box(t).hidden).toBe(false);
    expect(texts(t)).toEqual(['a.', '上述的', 'say', 'vt.', '说, 讲', 'n.', '意见, 发言权']);
    // Chinese and English, whatever the UI language the card host carries.
    expect(box(t).lang).toBe('zh-CN');
    expect(t.$('.hw')?.getAttribute('lang')).toBe('en');
    expect(t.$('.tx')?.textContent).toBe('说');
    const position = t.$('.tw')?.compareDocumentPosition(box(t)) ?? 0;
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('splits off the part of speech however ECDICT writes it; a line without one stands alone', async () => {
    const t = setup();
    await openWord(t);
    const own = [
      'vt.用链锯割',
      'vt.& vi. 用母乳喂养',
      'vt.,vi. (使)呈褐色',
      '电视',
      '[计] 顺序',
      '[亚瑟王传奇] 湖上夫人',
      'n.',
    ];
    t.sent[0]?.chunk({ id: 's', phonetic: {}, senses: { own } });
    expect([...box(t).querySelectorAll('.ps')].map((el) => el.textContent)).toEqual([
      'vt.',
      'vt.& vi.',
      'vt.,vi.',
      '[计]',
    ]);
    expect(texts(t)).toContain('顺序');
    expect([...box(t).querySelectorAll('.wd')].map((el) => el.textContent)).toEqual([
      '电视',
      '[亚瑟王传奇] 湖上夫人',
      'n.',
    ]);
  });

  it('does not hang on a long run of parts of speech it cannot split off', async () => {
    const t = setup();
    await openWord(t);
    const line = `a.${'\ta.'.repeat(24)}x\n`;
    const start = realNow();
    t.sent[0]?.chunk({ id: 's', phonetic: {}, senses: { own: [line] } });
    expect(realNow() - start).toBeLessThan(500);
    expect(box(t).querySelector('.wd')?.textContent).toBe(line);
  });

  it('shows them while the translation is on its way, and beside its error', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: {}, senses: SAID });
    // One line, as tall as the word's translation will be.
    expect(t.$('.sk')?.children).toHaveLength(1);
    expect(box(t).hidden).toBe(false);
    t.sent[0]?.finish({
      status: 'error',
      error: withUserMessage(appError('network', 'network/timeout', 'slow')),
    });
    await t.advance(0);
    expect(t.$('.er')).not.toBeNull();
    expect(texts(t)).toContain('上述的');
  });

  it('keeps the two-line skeleton for a sentence, or another target language', async () => {
    const sentence = setup();
    await dot(sentence, snapshotOf(page().p));
    sentence.click('.zn');
    expect(sentence.$('.sk')?.children).toHaveLength(2);
    sentence.card.dispose();
    const japanese = setup({
      config: (config) => {
        config.language.target = 'ja';
      },
    });
    await openWord(japanese);
    expect(japanese.sent[0]?.payload.phonetic).toBe(true);
    expect(japanese.$('.sk')?.children).toHaveLength(2);
  });

  it('clears them on a retranslation and for a new selection', async () => {
    const t = setup();
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: {}, senses: SAID });
    t.click('[data-act="engine"]');
    await t.advance(0);
    t.click('[data-id="google"]');
    expect(box(t).hidden).toBe(true);
    expect(texts(t)).toEqual([]);
    t.sent[1]?.chunk({ id: 's', phonetic: {}, senses: SAID });
    expect(box(t).hidden).toBe(false);
    t.click('[data-act="pin"]');
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    t.card.showDot(snapshotOf(page().q, 0, 8));
    await t.advance(0);
    expect(box(t).hidden).toBe(true);
  });

  it('copies the translation alone, without the senses', async () => {
    const writeClipboard = vi.fn(async () => {});
    const t = setup({ writeClipboard });
    await openWord(t);
    t.sent[0]?.chunk({ id: 's', phonetic: {}, senses: SAID });
    t.sent[0]?.chunk(final('说'));
    t.click('[data-act="copy"]');
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith('说');
  });

  it('does not scroll the translation away to follow it when senses are below', async () => {
    const t = setup();
    await openWord(t);
    const body = t.$('.bd') as HTMLElement;
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 210 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 200 });
    t.sent[0]?.chunk({ id: 's', phonetic: {}, senses: SAID });
    t.sent[0]?.chunk({ id: 's', delta: '说' });
    expect(body.scrollTop).toBe(0);
    // Without senses it follows, as before.
    t.click('[data-act="engine"]');
    await t.advance(0);
    t.click('[data-id="google"]');
    t.sent[1]?.chunk({ id: 's', delta: '说' });
    expect(body.scrollTop).toBeGreaterThan(0);
  });
});

/** Switches the getMessage stub to the en copy (vitest.setup puts zh_CN back each test). */
async function switchToEnglish() {
  const getMessage = createGetMessage(await loadLocales(), 'en');
  fakeBrowser.i18n.getMessage = getMessage as typeof fakeBrowser.i18n.getMessage;
}

describe('English copy and lang', () => {
  it('says the 2000-character limit in both languages, written as 2000', async () => {
    const long = 'word '.repeat(450).trim();
    const zh = setup();
    zh.card.open({ source: long });
    expect(zh.$('.nc')?.textContent).toContain('2000');
    zh.card.dispose();
    await switchToEnglish();
    const t = setup();
    t.card.open({ source: long });
    expect(t.$('.nc')?.textContent).toBe(
      'The selected text is too long (over 2000 characters). Select less, or translate the whole page.',
    );
  });

  it('labels the phonetic buttons and the engine button in English', async () => {
    await switchToEnglish();
    const { p } = page();
    const t = setup();
    await dot(t, snapshotOf(p, 8, 11));
    t.click('.zn');
    t.sent[0]?.chunk({ id: 's', phonetic: { uk: 'mæp', us: 'mæp' } });
    const labels = [...(t.$('.ph')?.querySelectorAll('.pb') ?? [])].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toEqual([
      'British pronunciation /mæp/, click to play',
      'American pronunciation /mæp/, click to play',
    ]);
    expect(t.$('[data-act="engine"]')?.getAttribute('aria-label')).toContain('click to switch');
  });

  it('keeps the host in the interface language, the translation in the target and the source in its own', async () => {
    document.documentElement.setAttribute('lang', 'fr');
    try {
      await switchToEnglish();
      const { p } = page();
      const t = setup();
      t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
      await t.advance(0);
      t.sent[0]?.chunk({ id: 's', delta: '纸质地图' });
      expect(t.host()?.getAttribute('lang')).toBe('en');
      expect(t.$('.tw')?.getAttribute('lang')).toBe('zh-CN');
      expect(t.$('.st')?.getAttribute('lang')).toBe('en');
    } finally {
      document.documentElement.removeAttribute('lang');
    }
  });

  it('leaves the source lang empty when the detection is unsure', async () => {
    const { p } = page();
    const t = setup({ detection: { isReliable: false, languages: [] } });
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    await t.advance(0);
    t.sent[0]?.chunk({ id: 's', delta: '纸质地图' });
    expect(t.host()?.getAttribute('lang')).toBe('zh-CN');
    expect(t.$('.st')?.getAttribute('lang')).toBe('');
  });

  it('words the error actions in English, naming Google by its English name', async () => {
    await switchToEnglish();
    const { p } = page();
    const t = setup();
    t.card.open({ source: SENTENCE, selection: snapshotOf(p) });
    t.sent[0]?.chunk({
      id: 's',
      error: withUserMessage(appError('provider', 'provider/server-error', 'x')),
    });
    expect(t.$('[data-act="retry"]')?.textContent).toBe('Retry');
    expect(t.$('.ea [data-id="google"]')?.textContent).toBe('Use Google Translate this time');
  });
});

describe('term form (docs/plans/selection-glossary.md)', () => {
  type Setup = ReturnType<typeof setup>;
  const proto = () => Range.prototype as unknown as Record<string, unknown>;
  /** The selection's one line, at `top`. */
  const line = (top: number) => {
    proto().getClientRects = () => [
      { left: 100, top, right: 300, bottom: top + 24, width: 200, height: 24 },
    ];
  };
  const size = (width: number, height: number) => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
    window.dispatchEvent(new Event('resize'));
  };
  /** Where the card is drawn, once at rest. */
  const place = (t: Setup) => {
    t.run();
    const inset = /inset\(([-\d.]+)px ([-\d.]+)px ([-\d.]+)px ([-\d.]+)px/.exec(
      t.$('.sl')?.style.clipPath ?? '',
    );
    const [top = 0, , bottom = 0, left = 0] = (inset ?? []).slice(1).map(Number);
    return { x: left, top, bottom: document.documentElement.clientHeight - bottom };
  };
  const formOpen = (t: Setup) => !!t.$('.fo') && !!t.$('.r')?.hasAttribute('data-form');
  const field = (t: Setup) => t.$<HTMLInputElement>('#g') as HTMLInputElement;
  const type = (t: Setup, value: string) => {
    field(t).value = value;
    field(t).dispatchEvent(new Event('input', { bubbles: true }));
  };
  const saveButton = '.ff .ba';
  const cancelButton = '.ff .bt';
  const esc = (
    init: KeyboardEventInit = {},
    from: EventTarget = document.activeElement as Element,
  ) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    });
    from.dispatchEvent(event);
    return event;
  };
  const keyup = (key = 'Escape') =>
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true }));
  const gesture = () =>
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));

  /** A card on "map", translated, with the form open. */
  async function withForm(options: Options = {}, { pin = false } = {}) {
    const nodes = page();
    const t = setup(options);
    t.card.open({ source: 'map', selection: snapshotOf(nodes.p, 8, 11) });
    t.sent[0]?.chunk(final('地图'));
    await t.advance(0);
    if (pin) t.click('[data-act="pin"]');
    t.run();
    t.click('[data-act="term"]');
    t.run();
    expect(formOpen(t)).toBe(true);
    return { t, ...nodes };
  }

  beforeEach(() => size(1000, 800));
  afterEach(() => vi.restoreAllMocks());

  describe('the button', () => {
    const shown = (t: Setup) => t.$('[data-act="term"]')?.hidden === false;

    it('is there for 2 to 200 characters, whatever became of the translation', async () => {
      const { p } = page();
      const t = setup();
      p.data = 'x'.repeat(201);
      t.card.open({ source: p.data, selection: snapshotOf(p) });
      await t.advance(0);
      expect(shown(t)).toBe(false);
      p.data = 'x'.repeat(200);
      t.card.open({ source: p.data, selection: snapshotOf(p) });
      expect(t.$('[data-act="term"]')?.getAttribute('aria-label')).toBe('添加术语');
      expect(shown(t)).toBe(true);
      t.sent.at(-1)?.chunk({ id: 's', error: appError('provider', 'provider/server-error', 'x') });
      expect(shown(t)).toBe(true);
      t.card.open({ source: 'x' });
      expect(shown(t)).toBe(false);
    });

    it('is not there for text in one of our translations, but is for text that ends at one', async () => {
      document.body.innerHTML =
        '<p id="p">A paper map.<et-tr id="tr"><span>一张纸质地图。</span></et-tr></p>';
      const own = document.getElementById('tr') as HTMLElement;
      const inner = (own.firstChild as HTMLElement).firstChild as Text;
      const t = setup();
      t.card.open({ source: '一张', selection: snapshotOf(inner, 0, 2) });
      await t.advance(0);
      expect(shown(t)).toBe(false);
      const selection = snapshotOf((own.parentNode as HTMLElement).firstChild as Text);
      selection.range?.setEnd(own, 0);
      t.card.open({ source: 'A paper map.', selection });
      expect(shown(t)).toBe(true);
      selection.range?.setEnd(inner, 2);
      t.card.open({ source: 'A paper map.', selection: { ...selection, source: 'x y' } });
      expect(shown(t)).toBe(false);
    });

    it('waits for the target language: the term is saved for it', async () => {
      let read = () => {};
      const t = setup({
        configRead: new Promise((resolve) => {
          read = resolve;
        }),
      });
      t.card.open({ source: 'map' });
      // Long enough for all else that draws the footer.
      await t.advance(2000);
      expect(shown(t)).toBe(false);
      t.click('[data-act="term"]');
      expect(formOpen(t)).toBe(false);
      read();
      await t.advance(0);
      expect(shown(t)).toBe(true);
    });

    it('obeys the user only', async () => {
      const t = setup();
      t.card.open({ source: 'map' });
      await t.advance(0);
      t.setTrusted(false);
      t.click('[data-act="term"]');
      expect(formOpen(t)).toBe(false);
    });
  });

  it('opens with the caret in the translation, the reading and the engine list over', async () => {
    const { p } = page();
    const t = setup();
    t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
    await t.advance(0);
    t.click('[data-act="speak"]');
    t.click('[data-act="engine"]');
    t.$('[data-act="term"]')?.dispatchEvent(new PointerEvent('pointerenter'));
    t.click('[data-act="term"]');
    await t.advance(1000);
    expect(t.synth.speaking).toBe(false);
    expect(t.$('.r')?.hasAttribute('data-list')).toBe(false);
    expect(t.$('.tp')?.textContent).toBe('');
    expect(t.host()?.shadowRoot?.activeElement).toBe(field(t));
    expect(t.$<HTMLInputElement>('#s')?.value).toBe('map');
    const card = t.$('[role="dialog"]') as HTMLElement;
    expect(t.$(`#${card.getAttribute('aria-labelledby')}`)?.textContent).toBe('添加术语');
    // The translation goes on behind it.
    expect(t.sent[0]?.cancel).not.toHaveBeenCalled();
    t.sent[0]?.chunk(final('地图'));
    expect(formOpen(t)).toBe(true);
    t.click(cancelButton);
    expect(t.$('.tw')?.textContent).toBe('地图');
    expect(card.getAttribute('aria-labelledby')).toBe('d');
  });

  it('has all its words with the extension reloaded since the card appeared', async () => {
    const { t } = await withForm();
    const words = () => [
      t.$('.fo')?.textContent,
      field(t).placeholder,
      t.$('[data-act="term"]')?.getAttribute('aria-label'),
    ];
    const before = words();
    expect(before).toEqual([expect.stringContaining('添加术语'), '留空则保持原样', '添加术语']);
    esc();
    vi.spyOn(fakeBrowser.i18n, 'getMessage').mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });
    t.click('[data-act="term"]');
    expect(words()).toEqual(before);
    t.deps.addTerm.mockRejectedValueOnce(new Error('Extension context invalidated.'));
    t.click(saveButton);
    await t.advance(0);
    expect(t.$('.fm [role="alert"]')?.textContent).toMatch(/刷新网页/);
  });

  it('lets presses into the fields only: the buttons leave the focus where it is', async () => {
    const { t } = await withForm();
    const press = (selector: string) => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      t.$(selector)?.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(['#s', '#g', '.ck input'].map(press)).toEqual([false, false, false]);
    expect([saveButton, cancelButton, '.fm'].map(press)).toEqual([true, true, true]);
  });

  it('keeps what is typed from the page', async () => {
    const { t } = await withForm();
    const seen: string[] = [];
    const listen = (event: Event) => seen.push(event.type);
    const types = ['keydown', 'keyup', 'beforeinput', 'input', 'paste', 'compositionstart'];
    for (const name of types) document.addEventListener(name, listen);
    for (const name of types) {
      field(t).dispatchEvent(new Event(name, { bubbles: true, composed: true }));
    }
    for (const name of types) document.removeEventListener(name, listen);
    expect(seen).toEqual([]);
  });

  describe('what the page does does not take it away', () => {
    it('a press elsewhere, scrolling, a window change, the selection’s text removed', async () => {
      const { t, p } = await withForm();
      const at = place(t);
      type(t, '地图册');
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      line(-100);
      window.dispatchEvent(new Event('scroll'));
      t.run();
      size(1100, 800);
      proto().getClientRects = () => [];
      (p.parentNode as Element).remove();
      window.dispatchEvent(new Event('scroll'));
      await t.advance(300);
      expect(place(t)).toEqual(at);
      expect(formOpen(t)).toBe(true);
      expect(field(t).value).toBe('地图册');
    });

    it.each([false, true])('another selection (pinned: %s): no dot, nothing sent', async (pin) => {
      const { t, q } = await withForm({}, { pin });
      gesture();
      await dot(t, snapshotOf(q, 0, 8));
      expect(t.view()).toBe('card');
      expect(formOpen(t)).toBe(true);
      expect(t.sent).toHaveLength(1);
    });

    it('a selection still being checked when it opened comes too late', async () => {
      const { p, q } = page();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      await t.advance(0);
      let answer: (value: DetectedLanguages) => void = () => {};
      t.deps.detectLanguage.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      t.card.showDot(snapshotOf(q, 0, 8));
      await t.advance(0);
      t.click('[data-act="term"]');
      answer({ isReliable: true, languages: [{ language: 'en', percentage: 98 }] });
      await t.advance(0);
      expect(t.view()).toBe('card');
      expect(formOpen(t)).toBe(true);
    });

    it('the shortcut with nothing selected, but the palette opening closes it all', async () => {
      const { t } = await withForm();
      t.card.close({ noSelection: true });
      expect(formOpen(t)).toBe(true);
      t.card.close();
      expect(formOpen(t)).toBe(false);
      expect(t.view()).toBe('dot');
      await t.advance(200);
      t.run();
      expect(t.host()).toBeNull();
      // Without a form it closes the card, as before.
      const again = setup();
      again.card.open({ source: 'map' });
      again.card.close({ noSelection: true });
      expect(again.view()).not.toBe('card');
    });
  });

  it.each([false, true])(
    'the shortcut or the menu on new text drops it (pinned: %s)',
    async (pin) => {
      const { t, q } = await withForm({}, { pin });
      type(t, '地图册');
      t.card.open({ source: 'It shows', selection: snapshotOf(q, 0, 8) });
      expect(formOpen(t)).toBe(false);
      expect(t.$('.st')?.textContent).toBe('It shows');
      expect(t.sent).toHaveLength(2);
      t.click('[data-act="term"]');
      expect([t.$<HTMLInputElement>('#s')?.value, field(t).value]).toEqual(['It shows', '']);
    },
  );

  describe('Escape', () => {
    it('goes back to the translation, then closes the card; the page sees the second only', async () => {
      const { t } = await withForm();
      const seen: string[] = [];
      const listen = (event: Event) => seen.push(event.type);
      for (const name of ['keydown', 'keyup']) document.addEventListener(name, listen);
      expect(esc().defaultPrevented).toBe(true);
      keyup();
      expect([formOpen(t), t.view()]).toEqual([false, 'card']);
      expect(seen).toEqual([]);
      esc();
      expect(t.view()).not.toBe('card');
      expect(seen).toEqual(['keydown']);
      for (const name of ['keydown', 'keyup']) document.removeEventListener(name, listen);
    });

    it('is the input method’s while a word is composed', async () => {
      const { t } = await withForm();
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
        expect(esc(init, field(t)).defaultPrevented).toBe(false);
        expect(formOpen(t)).toBe(true);
      }
    });

    it('held, goes back one step only', async () => {
      const { t } = await withForm();
      expect(esc({ repeat: true }).defaultPrevented).toBe(true);
      expect(formOpen(t)).toBe(true);
      esc();
      for (let i = 0; i < 3; i += 1) esc({ repeat: true });
      expect([formOpen(t), t.view()]).toEqual([false, 'card']);
    });

    it('does nothing while it saves, but is kept from the page', async () => {
      const { t } = await withForm();
      t.deps.addTerm.mockReturnValueOnce(new Promise(() => {}));
      t.click(saveButton);
      expect(esc().defaultPrevented).toBe(true);
      expect(formOpen(t)).toBe(true);
    });

    it('with the focus in the page, still goes back, and the page sees it', async () => {
      const { t } = await withForm();
      const input = document.body.appendChild(document.createElement('input'));
      input.focus();
      expect(esc().defaultPrevented).toBe(false);
      expect([formOpen(t), t.view()]).toEqual([false, 'card']);
      expect(document.activeElement).toBe(input);
    });

    it('obeys the user only', async () => {
      const { t } = await withForm();
      t.setTrusted(false);
      esc();
      expect(formOpen(t)).toBe(true);
    });

    describe('in a dialog of the page', () => {
      async function inDialog() {
        const { p } = page();
        const dialog = document.body.appendChild(document.createElement('dialog'));
        dialog.append(p.parentNode as Node);
        cleanups.push(fakeState(dialog, ':modal'));
        const t = setup();
        t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
        await t.advance(0);
        t.click('[data-act="term"]');
        return { t, dialog };
      }

      it('never closes the dialog, wherever the focus is', async () => {
        const { t, dialog } = await inDialog();
        dialog.appendChild(document.createElement('button')).focus();
        expect(esc().defaultPrevented).toBe(true);
        expect([formOpen(t), t.view()]).toEqual([false, 'card']);
        keyup();
        expect(esc().defaultPrevented).toBe(true);
        expect(t.view()).not.toBe('card');
      });

      it('is left to a dialog opened over the card, and the form stays', async () => {
        const { t } = await inDialog();
        const confirm = document.body.appendChild(document.createElement('dialog'));
        cleanups.push(fakeState(confirm, ':modal'));
        confirm.appendChild(document.createElement('button')).focus();
        expect(esc().defaultPrevented).toBe(false);
        expect(formOpen(t)).toBe(true);
      });

      it('goes with the dialog', async () => {
        const { t, dialog } = await inDialog();
        dialog.dispatchEvent(new Event('close'));
        expect(t.host()).toBeNull();
      });
    });
  });

  describe('where it is', () => {
    const FORM = 206;
    /** What the form measures from now on (no layout here: the numbers are the test's). */
    const formHeight = (t: Setup, height: number) => {
      Object.defineProperty(t.$('.fm'), 'scrollHeight', { value: height, configurable: true });
    };

    it('stays below its selection, and is back there after a scroll once closed', async () => {
      const { t } = await withForm();
      expect(place(t)).toEqual({ x: 307, top: 224, bottom: 224 + FORM });
      line(100);
      window.dispatchEvent(new Event('scroll'));
      expect(place(t).top).toBe(224);
      t.click(cancelButton);
      expect(place(t).top).toBe(124);
      // And follows it again.
      line(150);
      window.dispatchEvent(new Event('scroll'));
      expect(place(t).top).toBe(174);
    });

    it('above its selection, keeps its bottom edge and grows upward', async () => {
      const { p } = page();
      const t = setup();
      line(700);
      const selection = snapshotOf(p, 8, 11);
      selection.rect = { left: 100, top: 700, right: 300, bottom: 724 };
      selection.anchor = { x: 300, y: 724 };
      t.card.open({ source: 'map', selection });
      await t.advance(0);
      const before = place(t);
      expect(before.bottom).toBe(698);
      t.click('[data-act="term"]');
      const at = place(t);
      expect(at).toEqual({ x: before.x, top: 698 - FORM, bottom: 698 });
      t.click(cancelButton);
      expect(place(t)).toEqual(before);
    });

    it.each([false, true])(
      'near the bottom, moves up to show all of it (pinned: %s)',
      async (pin) => {
        const { p } = page();
        const t = setup();
        // Room for the translation below, not for the form (nor for one word's senses).
        line(600);
        const selection = snapshotOf(p, 2, 11);
        selection.rect = { left: 100, top: 600, right: 300, bottom: 624 };
        selection.anchor = { x: 300, y: 624 };
        t.card.open({ source: 'paper map', selection });
        await t.advance(0);
        if (pin) t.click('[data-act="pin"]');
        expect(place(t).top).toBe(624);
        t.click('[data-act="term"]');
        expect(place(t).bottom).toBe(792);
        // An error under the fields.
        t.deps.addTerm.mockRejectedValueOnce(
          withUserMessage(appError('config', 'config/glossary-duplicate', 'x')),
        );
        formHeight(t, FORM + 28);
        t.click(saveButton);
        await t.advance(0);
        expect(place(t)).toMatchObject({ top: 792 - FORM - 28, bottom: 792 });
        // A lower window.
        size(1000, 500);
        expect(place(t).bottom).toBe(492);
        t.click(cancelButton);
        expect(t.$('[data-act="pin"]')?.getAttribute('aria-pressed')).toBe(String(pin));
        if (pin) expect(place(t).top).toBe(492 - FORM - 28);
      },
    );

    it('in a viewport lower than the form, fills it: the fields scroll', async () => {
      const { t } = await withForm();
      size(1000, 180);
      expect(place(t)).toMatchObject({ top: 8, bottom: 172 });
      expect(t.$('.cn')?.style.maxHeight).toBe('164px');
    });

    it('is dragged by its own header when pinned, all of it in the viewport', async () => {
      const { t } = await withForm({}, { pin: true });
      const header = t.$('.fo .hd') as HTMLElement;
      const move = (name: string, x: number, y: number) =>
        header.dispatchEvent(
          new PointerEvent(name, { button: 0, clientX: x, clientY: y, pointerId: 1 }),
        );
      move('pointerdown', 320, 240);
      move('pointermove', 340, 2000);
      expect(place(t)).toEqual({ x: 327, top: 792 - FORM, bottom: 792 });
      // Escape in the middle of it: the drag is over with the header.
      esc();
      expect(t.$('.r')?.hasAttribute('data-drag')).toBe(false);
      expect(place(t).x).toBe(327);
    });

    it('is as tall as the form whatever the translation behind it does', async () => {
      const { t } = await withForm();
      const at = place(t);
      Object.defineProperty(t.$('.bd'), 'scrollHeight', { value: 900, configurable: true });
      t.sent[0]?.chunk({ id: 's', delta: 'x' });
      t.click('[data-act="again"]');
      t.sent.at(-1)?.chunk({ id: 's', delta: '很长的译文。'.repeat(60) });
      expect(place(t)).toEqual(at);
      // Back, the place is picked by the translation's own height.
      t.click(cancelButton);
      expect(place(t).bottom - place(t).top).toBe(380);
    });
  });

  describe('focus and selection', () => {
    it('gives the page both back when it closes', async () => {
      const { p } = page();
      const input = document.body.appendChild(document.createElement('button'));
      input.focus();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      await t.advance(0);
      t.click('[data-act="term"]');
      expect(document.activeElement).toBe(t.host());
      // As a browser does when a text field takes the focus.
      document.getSelection()?.removeAllRanges();
      t.click(cancelButton);
      expect(document.activeElement).toBe(input);
      const range = document.getSelection()?.getRangeAt(0);
      expect([range?.startOffset, range?.endOffset]).toEqual([8, 11]);
    });

    it('leaves someone who went on in the page where they are', async () => {
      const { t, q } = await withForm();
      const input = document.body.appendChild(document.createElement('input'));
      input.focus();
      snapshotOf(q, 0, 8);
      t.click(cancelButton);
      expect(document.activeElement).toBe(input);
      expect(document.getSelection()?.toString()).toBe('It shows');
    });

    it.each([
      ['cancelled', (t: Setup) => t.click(cancelButton)],
      ['closed by the palette', (t: Setup) => t.card.close()],
      ['disposed of', (t: Setup) => t.card.dispose()],
    ])('gives them back when %s, before the host goes', async (_how, end) => {
      const { t } = await withForm();
      expect(document.activeElement).toBe(t.host());
      document.getSelection()?.removeAllRanges();
      end(t);
      expect(document.activeElement).toBe(document.body);
      expect(document.getSelection()?.toString()).toBe('map');
    });

    it.each([false, true])(
      'a card without a selection of its own: the page’s coming back is no new one (pinned: %s)',
      async (pin) => {
        const { q } = page();
        const selection = snapshotOf(q, 0, 8);
        const t = setup();
        t.card.open({ source: 'Text from a frame' });
        await t.advance(0);
        if (pin) t.click('[data-act="pin"]');
        t.click('[data-act="term"]');
        document.getSelection()?.removeAllRanges();
        t.card.hideDot();
        gesture();
        esc();
        expect(document.getSelection()?.toString()).toBe('It shows');
        // What the watch makes of it.
        await t.advance(200);
        await dot(t, selection);
        expect(t.view()).toBe('card');
        expect(t.$('.st')?.textContent).toBe('Text from a frame');
        expect(t.sent).toHaveLength(1);
      },
    );
  });

  describe('saving', () => {
    const row = (t: Setup) => t.$('.dn') as HTMLElement;
    async function added(options: Options = {}, how: { pin?: boolean } = {}) {
      const made = await withForm(options, how);
      type(made.t, '地图册');
      made.t.click(saveButton);
      await made.t.advance(0);
      expect(formOpen(made.t)).toBe(false);
      expect(row(made.t).hidden).toBe(false);
      // Past the second press of a double click (below).
      await made.t.advance(400);
      return made;
    }

    it('saved with Enter, a click right after it counts', async () => {
      const { t } = await withForm();
      t.click('#g');
      field(t).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }),
      );
      await t.advance(0);
      expect(formOpen(t)).toBe(false);
      t.click('[data-act="again"]');
      expect(t.sent).toHaveLength(2);
    });

    it.each([
      ['Save', saveButton],
      ['Cancel', cancelButton],
    ])('a double click on %s does not close the card, wherever it lands', async (_name, button) => {
      const { t, q } = await withForm();
      const outside = () =>
        q.parentElement?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      t.click(button);
      await t.advance(0);
      expect(formOpen(t)).toBe(false);
      await t.advance(200);
      t.click('[data-act="close"]');
      outside();
      t.run();
      expect(t.view()).toBe('card');
      await t.advance(400);
      outside();
      t.run();
      expect(t.view()).not.toBe('card');
    });

    it('sends the term and nothing to translate; "translate again" sends one request', async () => {
      const { t } = await added();
      expect(t.deps.addTerm.mock.calls).toEqual([
        [{ source: 'map', target: '地图册', lang: 'zh-CN', caseSensitive: false }],
      ]);
      expect(row(t).textContent).toBe('已添加，之后翻译时生效重新翻译');
      t.run(1);
      expect(t.$('.sr[role="status"]')?.textContent).toBe('已添加，之后翻译时生效');
      expect(t.$('.tw')?.textContent).toBe('地图');
      expect(t.sent).toHaveLength(1);
      t.click('[data-act="again"]');
      expect(t.sent).toHaveLength(2);
      expect(t.sent[1]?.payload.items[0]?.text).toBe('map');
      expect(row(t).hidden).toBe(true);
    });

    it('"translate again" keeps the engine this card uses', async () => {
      const { p } = page();
      const t = setup();
      t.card.open({ source: 'map', selection: snapshotOf(p, 8, 11) });
      await t.advance(0);
      t.click('[data-act="engine"]');
      t.click('[data-id="google"]');
      t.click('[data-act="term"]');
      t.click(saveButton);
      await t.advance(0);
      t.click('[data-act="again"]');
      expect(t.sent.at(-1)?.payload.engine).toBe('google');
    });

    it('the row stays through the words still coming, beside the translation', async () => {
      const { t } = await withForm();
      t.click(cancelButton);
      await t.advance(400);
      t.click('[data-act="again"]');
      t.sent[1]?.chunk({ id: 's', delta: '地' });
      t.click('[data-act="term"]');
      t.click(saveButton);
      await t.advance(0);
      t.sent[1]?.chunk({ id: 's', delta: '图' });
      t.sent[1]?.chunk(final('地图'));
      expect(t.$('.tw')?.textContent).toBe('地图');
      expect(row(t).hidden).toBe(false);
      // Another look at the form does not take it away either.
      t.click('[data-act="term"]');
      esc();
      expect(row(t).hidden).toBe(false);
    });

    it('the row goes with another engine, and with another text', async () => {
      const one = await added();
      one.t.click('[data-act="engine"]');
      one.t.click('[data-id="google"]');
      expect(row(one.t).hidden).toBe(true);
      one.t.card.dispose();
      const { t, q } = await added({}, { pin: true });
      gesture();
      await t.advance(500);
      gesture();
      await dot(t, snapshotOf(q, 0, 8));
      expect(t.$('.st')?.textContent).toBe('It shows');
      expect(row(t).hidden).toBe(true);
    });

    it('with its selection scrolled away the card stays where it is and shows the row', async () => {
      const { t } = await withForm();
      const { x, top } = place(t);
      line(-200);
      window.dispatchEvent(new Event('scroll'));
      t.click(saveButton);
      await t.advance(300);
      expect(t.view()).toBe('card');
      expect(place(t)).toMatchObject({ x, top });
      expect(row(t).hidden).toBe(false);
    });

    it('Enter: its keyup finds the focus back in the page, and does nothing there', async () => {
      const { t } = await withForm();
      const seen: string[] = [];
      document.addEventListener('keyup', () => seen.push('keyup'), { once: true });
      field(t).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }),
      );
      await t.advance(0);
      expect(formOpen(t)).toBe(false);
      keyup('Enter');
      expect(seen).toEqual([]);
      keyup('a');
      expect(seen).toEqual(['keyup']);
    });

    it('a refusal keeps the form; its settings button opens the glossary beside it', async () => {
      const { t } = await withForm();
      type(t, '地图册');
      t.deps.addTerm.mockRejectedValueOnce(
        withUserMessage(appError('config', 'config/glossary-duplicate', 'x')),
      );
      t.click(saveButton);
      await t.advance(0);
      expect(t.$('.fm [role="alert"]')?.textContent).toContain('已有相同原文的术语。');
      t.click('.lk');
      expect(t.deps.openSettings.mock.calls).toEqual([['glossary']]);
      expect([formOpen(t), t.view(), field(t).value]).toEqual([true, 'card', '地图册']);
    });

    it('an answer that comes after the card moved on changes nothing', async () => {
      let answer = () => {};
      const pending = () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        });
      const first = await withForm();
      first.t.deps.addTerm.mockImplementationOnce(pending);
      first.t.click(saveButton);
      first.t.card.open({ source: 'It shows', selection: snapshotOf(first.q, 0, 8) });
      answer();
      await first.t.advance(0);
      expect(first.t.$('.st')?.textContent).toBe('It shows');
      expect(row(first.t).hidden).toBe(true);
      // Nor to a form opened since.
      await first.t.advance(400);
      first.t.click('[data-act="term"]');
      first.t.deps.addTerm.mockImplementationOnce(pending);
      first.t.click(saveButton);
      first.t.card.open({ source: 'map', selection: snapshotOf(first.p, 8, 11) });
      await first.t.advance(400);
      first.t.click('[data-act="term"]');
      answer();
      await first.t.advance(0);
      expect(formOpen(first.t)).toBe(true);
      first.t.card.dispose();

      const { t } = await withForm();
      t.deps.addTerm.mockImplementationOnce(pending);
      t.click(saveButton);
      t.card.close();
      // Folding away, there is no form to press Enter in.
      expect(t.$('.fo')).toBeNull();
      answer();
      await t.advance(300);
      t.run();
      expect(t.host()).toBeNull();
    });

    it('is for the language shown when it opened, whatever the settings become', async () => {
      const { t } = await withForm();
      const shown = t.$('.fo .dir')?.textContent;
      expect(shown).toContain('简体中文');
      const watch = t.deps.watchConfig.mock.calls[0] as unknown as [(config: ConfigV1) => void];
      const next = createDefaultConfig('zh-CN');
      next.language.target = 'ja';
      watch[0](next);
      expect(t.$('#d')?.textContent).toContain('日本語');
      expect(t.$('.fo .dir')?.textContent).toBe(shown);
      type(t, '地图册');
      t.click(saveButton);
      expect(t.deps.addTerm).toHaveBeenCalledWith(expect.objectContaining({ lang: 'zh-CN' }));
    });
  });
});
