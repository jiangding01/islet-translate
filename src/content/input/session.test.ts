// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/lib/config/defaults';
import type { ConfigV1 } from '@/lib/config/types';
import { withUserMessage } from '@/lib/error-messages';
import { appError } from '@/lib/errors';
import type { Outcome } from '@/lib/messaging/port';
import type { TranslateChunk, TranslateDone, TranslateRequest } from '@/lib/messaging/protocol';
import type { InputRuntime, InputRuntimeDeps } from '../runtime-contract';
import { deepActiveElement } from '../selection/watch';
import { createInputRuntime, DONE_MS, FAILED_MS, GONE_CHECK_MS, type InputPort } from './session';
import type { Field } from './target';
import { createWriteEnv, type WriteEnv, type WriteStep, type WriteVia } from './write';

// The session against a fake Port and fake ways of writing (happy-dom has no execCommand);
// the bubble is the real one, in an open shadow root. Clicks are untrusted in a test DOM, so
// `isTrusted` is overridden.

function fakePort() {
  const sent: {
    payload: TranslateRequest;
    chunk: (chunk: TranslateChunk) => void;
    finish: (outcome: Outcome<TranslateDone>) => void;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  const port: InputPort = {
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

type Effect = (field: Field, text: string) => void;

/** Writes like a real way would: the value changes, then an `input` event comes. */
const writes: Effect = (field, text) => {
  if ('value' in field) (field as HTMLTextAreaElement).value = text;
  else field.textContent = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
};
const nothing: Effect = () => {};

function fakeWriter(effects: [WriteVia, Effect][] = [['exec', writes]]) {
  const ran: WriteVia[] = [];
  const env: WriteEnv & {
    /** What undo puts back (nothing when unset). */
    undoTo?: string;
    /** The native setter is ignored by the page (it rewrites the value). */
    setterIgnored?: boolean;
    /** Each settle waits for this, so a test can act while a way is "showing". */
    hold?: Promise<void>;
  } = {
    steps: (field, _rich, text): WriteStep[] =>
      effects.map(([via, effect]) => ({
        via,
        run: () => {
          ran.push(via);
          effect(field, text);
        },
      })),
    settle: vi.fn(async () => {
      await env.hold;
    }),
    undo: vi.fn((field: Field) => {
      if (env.undoTo !== undefined) writes(field, env.undoTo);
    }),
    setValue: vi.fn((field: Field, text: string) => {
      if (!env.setterIgnored) writes(field, text);
    }),
  };
  return { env, ran };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const FAKE: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
};

let runtime: InputRuntime | undefined;
let config: ConfigV1;
let configWatchers: ((config: ConfigV1) => void)[];
let unwatch: ReturnType<typeof vi.fn<() => void>>;
let openSettings: ReturnType<typeof vi.fn<() => void>>;

/** One object, so a test can spy on it. */
const runtimeDeps: InputRuntimeDeps = {
  getConfig: async () => config,
  watchConfig: (callback) => {
    configWatchers.push(callback);
    return unwatch;
  },
  openSettings: () => openSettings(),
};

interface SetupOptions {
  writer?: ReturnType<typeof fakeWriter>;
  writeClipboard?: (text: string) => Promise<void>;
  trusted?: boolean;
}

function setup(options: SetupOptions = {}) {
  const { port, sent } = fakePort();
  const writer = options.writer ?? fakeWriter();
  const writeClipboard = vi.fn(options.writeClipboard ?? (async () => {}));
  runtime = createInputRuntime({
    deps: runtimeDeps,
    port,
    env: {
      win: window,
      write: writer.env,
      isTrusted: () => options.trusted ?? true,
      writeClipboard,
      mac: true,
      shadowMode: 'open',
    },
  });
  return { runtime, port, sent, writer, writeClipboard };
}

function host(): HTMLElement | null {
  return document.querySelector('div[data-et]');
}

function root(): ShadowRoot {
  const element = host();
  if (!element?.shadowRoot) throw new Error('no bubble');
  return element.shadowRoot;
}

/** What the bubble says, or undefined while it is hidden. */
function bubbleText(): string | undefined {
  if (!host()) return undefined;
  const capsule = root().querySelector<HTMLElement>('.b');
  if (!capsule || capsule.hidden) return undefined;
  return capsule.querySelector('.t')?.textContent ?? '';
}

function button(): HTMLButtonElement {
  return root().querySelector('.k') as HTMLButtonElement;
}

function field(html = '<textarea id="box">这周五之前可以把报告发我吗</textarea>') {
  document.body.innerHTML = html;
  const element = document.querySelector<HTMLElement>('#box') as HTMLElement;
  element.focus();
  return element as HTMLTextAreaElement;
}

/** What the bootstrap sends along: the element focused when the shortcut came in. */
const at = (frameId?: number) => ({ frameId, target: deepActiveElement(document) });

/** Typing as the browser reports it: `beforeinput`, then the change and its `input`. */
function types(box: Field, text: string) {
  box.dispatchEvent(new Event('beforeinput', { bubbles: true, composed: true }));
  writes(box, text);
}

/** Starts a translation of the focused box and waits for its request. */
async function start(t: ReturnType<typeof setup>, frameId?: number) {
  t.runtime.translate(at(frameId));
  await flush();
}

function answer(
  t: ReturnType<typeof setup>,
  text: string,
  disposition: 'translated' | 'same-language' = 'translated',
  index = t.sent.length - 1,
) {
  const request = t.sent[index];
  if (!request) throw new Error('no request');
  request.chunk({ id: 'i', text, disposition, cached: false });
  request.finish({ status: 'done', data: { total: 1, failed: 0 } });
}

const TRANSLATION = 'Could you send me the report by Friday?';

beforeEach(() => {
  config = createDefaultConfig('zh-CN');
  configWatchers = [];
  unwatch = vi.fn<() => void>();
  openSettings = vi.fn<() => void>();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  runtime?.dispose();
  runtime = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a translation', () => {
  it('sends the box text as a draft to the text box target and writes the result back', async () => {
    config.language.inputTarget = 'ja';
    const t = setup();
    const box = field();
    await start(t);
    expect(t.sent[0]?.payload).toEqual({
      items: [{ id: 'i', text: '这周五之前可以把报告发我吗' }],
      source: 'auto',
      target: 'ja',
      stream: true,
      noCache: true,
    });
    expect(box.getAttribute('aria-busy')).toBe('true');
    expect(bubbleText()).toBe('正在翻译…');
    answer(t, TRANSLATION);
    await flush();
    expect(box.value).toBe(TRANSLATION);
    expect(box.hasAttribute('aria-busy')).toBe(false);
    expect(bubbleText()).toBe('已翻译');
    expect(root().querySelector('.h')?.textContent).toBe('⌘Z 也能撤销');
    expect(root().querySelector('[role="status"]')?.textContent).toContain('已翻译');
  });

  it('defaults to English and puts back an aria-busy the page had set', async () => {
    const t = setup();
    const box = field('<textarea id="box" aria-busy="false">你好，世界</textarea>');
    await start(t);
    expect(t.sent[0]?.payload.target).toBe('en');
    expect(box.getAttribute('aria-busy')).toBe('true');
    answer(t, 'Hello, world');
    await flush();
    expect(box.getAttribute('aria-busy')).toBe('false');
  });

  it('shows no undo hint when only the setter worked', async () => {
    const t = setup({
      writer: fakeWriter([
        ['exec', nothing],
        ['setter', writes],
      ]),
    });
    field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(bubbleText()).toBe('已翻译');
    expect(root().querySelector('.h')?.textContent).toBe('');
  });

  // Slate and Draft.js keep their own undo history and take ⌘Z themselves: the browser's
  // record of the write is never used there (M4 device check, 2026-12-07). Restore still works.
  it.each([
    ['Slate', '<div id="box" contenteditable="true" data-slate-editor="true">你好，世界</div>'],
    [
      'Draft.js',
      '<div class="DraftEditor-root"><div id="box" contenteditable="true">你好，世界</div></div>',
    ],
  ])('shows no undo hint in %s, which undoes on its own', async (_name, html) => {
    const t = setup();
    field(html);
    await start(t);
    answer(t, 'Hello, world');
    await flush();
    expect(bubbleText()).toBe('已翻译');
    expect(root().querySelector('.h')?.textContent).toBe('');
    expect(button().textContent).toBe('还原');
  });

  it('keeps the undo hint in another rich text editor', async () => {
    const t = setup();
    field('<div id="box" contenteditable="true" data-lexical-editor="true">你好，世界</div>');
    await start(t);
    answer(t, 'Hello, world');
    await flush();
    expect(root().querySelector('.h')?.textContent).toBe('⌘Z 也能撤销');
  });

  it('says so and writes nothing when the text is already in the target language', async () => {
    const t = setup();
    const box = field('<textarea id="box">Weekly report for the team</textarea>');
    await start(t);
    answer(t, 'Weekly report for the team', 'same-language');
    await flush();
    expect(bubbleText()).toBe('已经是 English，不用翻译');
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe('Weekly report for the team');
  });

  it('also when the translation reads the same as the source', async () => {
    const t = setup();
    field('<textarea id="box">OK  go</textarea>');
    await start(t);
    answer(t, 'OK go');
    await flush();
    expect(bubbleText()).toBe('已经是 English，不用翻译');
    expect(t.writer.ran).toEqual([]);
  });

  it('writes nothing when the translation is under a third of the source, and offers a copy', async () => {
    const t = setup();
    const box = field();
    await start(t);
    answer(t, 'Could');
    await flush();
    expect(bubbleText()).toBe('译文看起来不完整，没有写入');
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    button().click();
    await flush();
    expect(t.writeClipboard).toHaveBeenCalledWith('Could');
    expect(button().textContent).toBe('已复制');
  });

  it('does not judge the length of a short source', async () => {
    const t = setup();
    // Weighted 6 against 1: under a third, but the source is below the 15 floor.
    const box = field('<textarea id="box">你好</textarea>');
    await start(t);
    answer(t, 'H');
    await flush();
    expect(box.value).toBe('H');
  });

  it('reports a half-written box and offers the copy, without a second way', async () => {
    const half: Effect = (element, text) => writes(element, text.slice(0, 10));
    const writer = fakeWriter([
      ['exec', half],
      ['setter', writes],
    ]);
    // A cut by execCommand the page's setter cannot undo either.
    writer.env.setterIgnored = true;
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(t.writer.ran).toEqual(['exec']);
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(writer.env.setValue).toHaveBeenCalledWith(box, '这周五之前可以把报告发我吗');
    expect(box.value).toBe(TRANSLATION.slice(0, 10));
    expect(bubbleText()).toBe('输入框只改了一部分，可用 ⌘Z 撤销');
    expect(button().textContent).toBe('复制译文');
  });

  it('reports a box that takes nothing', async () => {
    const t = setup({
      writer: fakeWriter([
        ['exec', nothing],
        ['setter', nothing],
      ]),
    });
    field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(bubbleText()).toBe('这个输入框不接受写入');
  });

  it('does not write into a rich host with links, and offers the copy', async () => {
    const t = setup();
    const box = field(
      '<div id="box" contenteditable="true">把<a href="https://example.com">报告</a>发我吗</div>',
    );
    await start(t);
    answer(t, 'Send me the report?');
    await flush();
    expect(bubbleText()).toBe('框里有链接或图片，没有写入');
    expect(t.writer.ran).toEqual([]);
    expect(box.querySelector('a')).not.toBeNull();
  });

  it('shows the error the background explains, and retries with the text as it is now', async () => {
    const t = setup();
    const box = field();
    await start(t);
    const error = withUserMessage(
      appError('rate-limit', 'rate-limit/too-many-requests', 'slow down'),
    );
    t.sent[0]?.chunk({ id: 'i', error });
    await flush();
    expect(bubbleText()).toBe(error.userMessage);
    expect(button().textContent).toBe('重试');
    expect(box.hasAttribute('aria-busy')).toBe(false);
    box.value = '请在周五前发我';
    button().click();
    await flush();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.payload.items[0]?.text).toBe('请在周五前发我');
  });

  it('retries once on a dropped port, then reports a lost extension as unreachable', async () => {
    const t = setup();
    field();
    await start(t);
    t.sent[0]?.finish({
      status: 'error',
      error: appError('network', 'network/port-disconnected', 'gone'),
    });
    await flush();
    expect(t.sent).toHaveLength(2);
    expect(bubbleText()).toBe('正在翻译…');
    t.sent[1]?.finish({
      status: 'error',
      error: appError('internal', 'internal/context-invalidated', 'gone'),
    });
    await flush();
    expect(bubbleText()).toContain('刷新');
  });
});

describe('a half write in a native box (L2)', () => {
  const half: Effect = (element, text) => writes(element, text.slice(0, 10));

  it('after the setter: puts the original back with the setter, then says it took nothing', async () => {
    const writer = fakeWriter([
      ['exec', nothing],
      ['setter', half],
    ]);
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(writer.env.setValue).toHaveBeenCalledWith(box, '这周五之前可以把报告发我吗');
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(bubbleText()).toBe('这个输入框不接受写入');
    expect(button().textContent).toBe('复制译文');
  });

  it('after execCommand (cut by maxlength): the setter puts it back, never undo nor the second way', async () => {
    const writer = fakeWriter([
      ['exec', half],
      ['setter', writes],
    ]);
    // Undo would bring back something else (the user's last edit): it must not be used.
    writer.env.undoTo = 'something the user typed before';
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(writer.ran).toEqual(['exec']);
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(writer.env.setValue).toHaveBeenCalledWith(box, '这周五之前可以把报告发我吗');
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(bubbleText()).toBe('这个输入框不接受写入');
  });

  it('a half restore after the setter goes back to the translation', async () => {
    const writer = fakeWriter([
      ['exec', nothing],
      ['setter', writes],
    ]);
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(bubbleText()).toBe('已翻译');
    // The page now cuts the original the setter writes back.
    box.addEventListener('input', () => {
      if (box.value === '这周五之前可以把报告发我吗') box.value = '这周五';
    });
    button().click();
    await flush();
    expect(box.value).toBe(TRANSLATION);
    expect(bubbleText()).toBe('这个输入框不接受写入');
  });

  it('not when the box changed after the way wrote (F1: someone typed)', async () => {
    let release: () => void = () => {};
    const writer = fakeWriter([
      ['exec', half],
      ['setter', writes],
    ]);
    writer.env.hold = new Promise((resolve) => {
      release = resolve;
    });
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    // Typed while the way was showing.
    box.value += '!';
    release();
    await flush();
    expect(writer.env.setValue).not.toHaveBeenCalled();
    expect(box.value).toBe(`${TRANSLATION.slice(0, 10)}!`);
    expect(bubbleText()).toBe('输入框只改了一部分，可用 ⌘Z 撤销');
  });

  it('the focus already in another box (F2): still put back with the setter, the bubble goes by itself', async () => {
    vi.useFakeTimers(FAKE);
    let release: () => void = () => {};
    const writer = fakeWriter([
      ['exec', half],
      ['setter', writes],
    ]);
    writer.env.hold = new Promise((resolve) => {
      release = resolve;
    });
    const t = setup({ writer });
    const box = field();
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    answer(t, TRANSLATION);
    await vi.advanceTimersByTimeAsync(0);
    document.body.insertAdjacentHTML('beforeend', '<textarea id="other"></textarea>');
    (document.getElementById('other') as HTMLTextAreaElement).focus();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(writer.env.setValue).toHaveBeenCalledWith(box, '这周五之前可以把报告发我吗');
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(document.activeElement?.id).toBe('other');
    expect(bubbleText()).toBe('这个输入框不接受写入');
    await vi.advanceTimersByTimeAsync(FAILED_MS - 1);
    expect(bubbleText()).toBe('这个输入框不接受写入');
    await vi.advanceTimersByTimeAsync(1);
    expect(bubbleText()).toBeUndefined();
  });

  it('a half restore with the focus gone elsewhere (R1): the bubble goes by itself', async () => {
    vi.useFakeTimers(FAKE);
    const writer = fakeWriter([
      ['exec', nothing],
      ['setter', writes],
    ]);
    const t = setup({ writer });
    const box = field();
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    answer(t, TRANSLATION);
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbleText()).toBe('已翻译');
    // The page now cuts the original the setter writes back.
    box.addEventListener('input', () => {
      if (box.value === '这周五之前可以把报告发我吗') box.value = '这周五';
    });
    // The focus left without a focusout reaching us (as after a cancel by another click).
    document.body.insertAdjacentHTML('beforeend', '<textarea id="other"></textarea>');
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.getElementById('other'));
    button().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(box.value).toBe(TRANSLATION);
    expect(bubbleText()).toBe('这个输入框不接受写入');
    await vi.advanceTimersByTimeAsync(FAILED_MS);
    expect(bubbleText()).toBeUndefined();
  });

  it('disposed while writing: nothing is put back afterwards (F4)', async () => {
    const writer = fakeWriter([
      ['exec', half],
      ['setter', writes],
    ]);
    const t = setup({ writer });
    field();
    writer.env.settle = vi.fn(async () => {
      runtime?.dispose();
    });
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(writer.env.setValue).not.toHaveBeenCalled();
    expect(bubbleText()).toBeUndefined();
  });

  it('a contenteditable is left as it is (its editor owns the history)', async () => {
    const writer = fakeWriter([
      ['exec', half],
      ['beforeinput', writes],
    ]);
    const t = setup({ writer });
    const box = field('<div id="box" contenteditable="true">这周五之前可以把报告发我吗</div>');
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(writer.env.setValue).not.toHaveBeenCalled();
    expect(box.textContent).toBe(TRANSLATION.slice(0, 10));
    expect(bubbleText()).toBe('输入框只改了一部分，可用 ⌘Z 撤销');
  });
});

describe('cancelled while writing back (M1)', () => {
  /** The first way's settle waits for `release`: the write-back is "in flight". */
  async function writing(first: Effect) {
    let release: () => void = () => {};
    const writer = fakeWriter([
      ['exec', first],
      ['setter', writes],
    ]);
    writer.env.hold = new Promise((resolve) => {
      release = resolve;
    });
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(writer.ran).toEqual(['exec']);
    expect(bubbleText()).toBe('正在翻译…');
    return { t, box, writer, release };
  }

  it('Cancel before any way changed the box: no further way, silently closed', async () => {
    const { box, writer, release } = await writing(nothing);
    button().click();
    release();
    await flush();
    expect(writer.ran).toEqual(['exec']);
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(bubbleText()).toBeUndefined();
  });

  it('Escape and the shortcut count as in flight too', async () => {
    const first = await writing(nothing);
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    first.box.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    first.release();
    await flush();
    expect(first.writer.ran).toEqual(['exec']);
    runtime?.dispose();

    const second = await writing(nothing);
    second.t.runtime.translate(at());
    second.release();
    await flush();
    expect(second.writer.ran).toEqual(['exec']);
    expect(second.t.sent).toHaveLength(1);
    expect(bubbleText()).toBeUndefined();
  });

  it('Cancel after the first way changed the box: the write is reported, not swallowed', async () => {
    const { box, writer, release } = await writing(writes);
    button().click();
    expect(bubbleText()).toBeUndefined();
    release();
    await flush();
    expect(writer.ran).toEqual(['exec']);
    expect(box.value).toBe(TRANSLATION);
    expect(bubbleText()).toBe('已翻译');
    expect(button().textContent).toBe('还原');
  });

  it('the session taken back works: Restore restores it', async () => {
    const { box, release } = await writing(writes);
    button().click();
    release();
    await flush();
    expect(bubbleText()).toBe('已翻译');
    button().click();
    await flush();
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(bubbleText()).toBeUndefined();
  });

  it('the session taken back listens again: typing on closes the bubble', async () => {
    const { box, release } = await writing(writes);
    button().click();
    release();
    await flush();
    expect(bubbleText()).toBe('已翻译');
    box.value += ' Thanks';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(bubbleText()).toBeUndefined();
  });

  it('a contenteditable is not written when cancelled while its editor takes the selection', async () => {
    document.body.innerHTML = '<div id="box" contenteditable="true">你好</div>';
    const host = document.getElementById('box') as HTMLElement;
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    // Alive when the step starts, cancelled while the selection is being taken up.
    let alive = true;
    const cancel = () => {
      alive = false;
    };
    document.addEventListener('selectionchange', cancel);
    const timer = setTimeout(cancel, 20);
    try {
      const [first] = createWriteEnv(window).steps(host, true, 'Hello');
      await first?.run(() => alive);
      expect(alive).toBe(false);
      expect(exec).not.toHaveBeenCalled();
      await first?.run(() => true);
      expect(exec).toHaveBeenCalledWith('insertText', false, 'Hello');
    } finally {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', cancel);
      Reflect.deleteProperty(document, 'execCommand');
    }
  });
});
describe('refusals', () => {
  it.each([
    ['an empty box', '<textarea id="box">  </textarea>', '输入框是空的'],
    [
      'a password box',
      '<input id="box" type="password" value="secret">',
      '不处理密码、验证码等输入框',
    ],
    ['the page body', '<p id="box" tabindex="-1">Text</p>', '请先点进一个输入框'],
    [
      'too long a text',
      `<textarea id="box">${'字'.repeat(2001)}</textarea>`,
      '文字太长，最多翻译 2,000 字',
    ],
  ])('%s: a notice, no request', async (_name, html, notice) => {
    const t = setup();
    field(html);
    await start(t);
    expect(bubbleText()).toBe(notice);
    expect(t.sent).toHaveLength(0);
  });

  it('a menu opened inside an iframe: the frame notice', async () => {
    const t = setup();
    field();
    await start(t, 4);
    expect(bubbleText()).toBe('暂不支持网页内嵌框架里的输入框');
    expect(t.sent).toHaveLength(0);
  });
});

describe('the box the shortcut was pressed in (G1)', () => {
  const TWO = '<textarea id="box">first</textarea><textarea id="other">other draft</textarea>';

  it.each(['translate', 'polish'] as const)(
    '%s: nothing is sent when the focus moved to another box meanwhile',
    async (mode) => {
      if (mode === 'polish') config.translation.engine = 'deepseek';
      const t = setup();
      field(TWO);
      t.runtime[mode](at());
      document.getElementById('other')?.focus();
      await flush();
      expect(t.sent).toHaveLength(0);
      expect(bubbleText()).toBeUndefined();
      // The same press with the focus left alone is sent.
      t.runtime[mode](at());
      await flush();
      expect(t.sent.map(({ payload }) => payload.items[0]?.text)).toEqual(['other draft']);
    },
  );

  it('nor when it had moved before the runtime was there', async () => {
    const t = setup();
    const pressed = field(TWO);
    document.getElementById('other')?.focus();
    t.runtime.translate({ target: pressed });
    await flush();
    expect(t.sent).toHaveLength(0);
  });

  it('typing on in the same box is fine: the latest text is sent', async () => {
    const t = setup();
    const box = field();
    t.runtime.translate(at());
    types(box, '改过的草稿');
    await flush();
    expect(t.sent[0]?.payload.items[0]?.text).toBe('改过的草稿');
  });

  it('an older bubble goes too, not left without its timer', async () => {
    const t = setup();
    field(`<textarea id="box"> </textarea><textarea id="other">other draft</textarea>`);
    await start(t);
    expect(bubbleText()).toBe('输入框是空的');
    t.runtime.translate(at());
    document.getElementById('other')?.focus();
    await flush();
    expect(bubbleText()).toBeUndefined();
  });
});

describe('a box that stopped taking edits (G3)', () => {
  const lock = {
    readonly: (box: HTMLTextAreaElement) => {
      box.readOnly = true;
    },
    'aria-readonly': (box: HTMLTextAreaElement) => box.setAttribute('aria-readonly', 'true'),
  };

  it.each(['readonly', 'aria-readonly'] as const)(
    '%s while translating: nothing is written, the translation can be copied',
    async (how) => {
      const t = setup();
      const box = field();
      const before = box.value;
      await start(t);
      lock[how](box);
      answer(t, TRANSLATION);
      await flush();
      expect(t.writer.ran).toEqual([]);
      expect(box.value).toBe(before);
      expect(bubbleText()).toBe('这个输入框不接受写入');
      expect(button().textContent).toBe('复制译文');
    },
  );

  it.each(['readonly', 'aria-readonly'] as const)(
    '%s before Restore: neither undone (that may hit another box) nor written',
    async (how) => {
      const t = setup();
      t.writer.env.undoTo = '这周五之前可以把报告发我吗';
      const box = field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      lock[how](box);
      button().click();
      await flush();
      expect(t.writer.env.undo).not.toHaveBeenCalled();
      expect(t.writer.ran).toEqual(['exec']);
      expect(box.value).toBe(TRANSLATION);
      expect(bubbleText()).toBe('这个输入框不接受写入');
    },
  );

  it('Restore still works on a translation longer than the limit for translating', async () => {
    const t = setup();
    const box = field();
    await start(t);
    answer(t, 'long '.repeat(500));
    await flush();
    expect(box.value.length).toBeGreaterThan(2000);
    button().click();
    await flush();
    expect(box.value).toBe('这周五之前可以把报告发我吗');
  });

  it('a half write of ours is still taken back', async () => {
    const writer = fakeWriter([
      [
        'exec',
        (box, text) => {
          writes(box, text.slice(0, 8));
          (box as HTMLTextAreaElement).readOnly = true;
        },
      ],
    ]);
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(box.value).toBe('这周五之前可以把报告发我吗');
  });
});

describe('voided before the result', () => {
  async function inFlight() {
    const t = setup();
    const box = field();
    await start(t);
    return { t, box };
  }

  function expectVoided(t: ReturnType<typeof setup>, box: HTMLTextAreaElement, value: string) {
    expect(t.sent[0]?.cancel).toHaveBeenCalled();
    expect(box.hasAttribute('aria-busy')).toBe(false);
    expect(bubbleText()).toBeUndefined();
    answer(t, TRANSLATION);
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe(value);
  }

  it('by typing (composing included)', async () => {
    const { t, box } = await inFlight();
    box.value += '？';
    box.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    expectVoided(t, box, '这周五之前可以把报告发我吗？');
  });

  it.each(['compositionstart', 'compositionupdate'])('by an input method (%s)', async (type) => {
    const { t, box } = await inFlight();
    box.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
    expectVoided(t, box, '这周五之前可以把报告发我吗');
  });

  it('by the focus moving elsewhere in the page', async () => {
    const { t, box } = await inFlight();
    document.body.insertAdjacentHTML('beforeend', '<button id="other">x</button>');
    (document.getElementById('other') as HTMLButtonElement).focus();
    await flush();
    expectVoided(t, box, '这周五之前可以把报告发我吗');
  });

  it('not by the focus moving to the bubble, nor by the window losing it', async () => {
    const { t, box } = await inFlight();
    box.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: host() }));
    await flush();
    expect(bubbleText()).toBe('正在翻译…');
    vi.mocked(document.hasFocus).mockReturnValue(false);
    box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await flush();
    expect(bubbleText()).toBe('正在翻译…');
    vi.mocked(document.hasFocus).mockReturnValue(true);
    answer(t, TRANSLATION);
    await flush();
    expect(box.value).toBe(TRANSLATION);
  });

  it('by Escape, taken from the page only while a request is in flight', async () => {
    const { t, box } = await inFlight();
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    box.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expectVoided(t, box, '这周五之前可以把报告发我吗');
    const later = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    box.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it('by Escape, which the page never sees: not held down, not let go', async () => {
    const seen: string[] = [];
    const see = (event: Event) => seen.push(`${event.type} ${(event as KeyboardEvent).key}`);
    // Before ours, in the capture phase: how dialogs of Radix UI listen for Escape.
    for (const type of ['keydown', 'keyup']) document.addEventListener(type, see, true);
    const { box } = await inFlight();
    const press = (type: string, key: string, repeat = false) =>
      box.dispatchEvent(new KeyboardEvent(type, { key, code: key, repeat, bubbles: true }));
    vi.useFakeTimers();
    try {
      press('keydown', 'Escape');
      // Held for longer than the guard waits for a key that is not.
      for (let i = 0; i < 4; i += 1) {
        vi.advanceTimersByTime(600);
        press('keydown', 'Escape', true);
      }
      press('keyup', 'a');
      press('keyup', 'Escape');
      expect(seen).toEqual(['keyup a']);
      press('keydown', 'Escape');
      press('keyup', 'Escape');
      expect(seen).toEqual(['keyup a', 'keydown Escape', 'keyup Escape']);
    } finally {
      vi.useRealTimers();
      for (const type of ['keydown', 'keyup']) document.removeEventListener(type, see, true);
    }
  });

  it('by the shortcut pressed again (Cancel)', async () => {
    const { t, box } = await inFlight();
    t.runtime.translate(at());
    await flush();
    expect(t.sent).toHaveLength(1);
    expectVoided(t, box, '这周五之前可以把报告发我吗');
  });

  it('by the Cancel button', async () => {
    const { t, box } = await inFlight();
    button().click();
    expectVoided(t, box, '这周五之前可以把报告发我吗');
  });

  it('by a settings change, the page being hidden, or the box leaving the page', async () => {
    const first = await inFlight();
    for (const watcher of configWatchers) watcher(config);
    expectVoided(first.t, first.box, '这周五之前可以把报告发我吗');
    runtime?.dispose();

    const second = await inFlight();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expectVoided(second.t, second.box, '这周五之前可以把报告发我吗');
    runtime?.dispose();

    const third = setup();
    const box = field();
    await start(third);
    box.remove();
    answer(third, TRANSLATION);
    await flush();
    expect(third.writer.ran).toEqual([]);
    expect(bubbleText()).toBeUndefined();
  });

  it('by the focus having left without a focusout reaching us (L1)', async () => {
    const { t, box } = await inFlight();
    document.body.insertAdjacentHTML('beforeend', '<p id="elsewhere"></p>');
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(
      document.getElementById('elsewhere'),
    );
    answer(t, TRANSLATION);
    await flush();
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(bubbleText()).toBeUndefined();
  });
  it('by a change no event told about (the snapshot)', async () => {
    const { t, box } = await inFlight();
    box.value = '改过了';
    answer(t, TRANSLATION);
    await flush();
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe('改过了');
  });

  it('never by its own write: the input events of writing back are not the user', async () => {
    const t = setup();
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(box.value).toBe(TRANSLATION);
    expect(bubbleText()).toBe('已翻译');
  });
});

describe('listeners', () => {
  it('are on only while the request is in flight or the bubble shows', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const t = setup();
    expect(add).not.toHaveBeenCalled();
    field();
    await start(t);
    const added = add.mock.calls.filter((call) => call[2] === true).map((call) => call[0]);
    expect(added).toEqual(
      expect.arrayContaining([
        'input',
        'compositionstart',
        'compositionupdate',
        'compositionend',
        'focusout',
        'keydown',
        'visibilitychange',
      ]),
    );
    expect(configWatchers).toHaveLength(1);
    button().click();
    const removed = remove.mock.calls.filter((call) => call[2] === true).map((call) => call[0]);
    expect(removed.sort()).toEqual([...added].sort());
    expect(unwatch).toHaveBeenCalledTimes(1);
  });

  it('presses on the bubble keep the focus in the box', async () => {
    const t = setup();
    field();
    await start(t);
    for (const type of ['pointerdown', 'mousedown']) {
      const press = new Event(type, { bubbles: true, cancelable: true, composed: true });
      button().dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
    }
  });
});

describe('restore', () => {
  async function translated(writer = fakeWriter()) {
    const t = setup({ writer });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    expect(box.value).toBe(TRANSLATION);
    return { t, box };
  }

  it('undoes through the browser history after execCommand', async () => {
    const writer = fakeWriter();
    writer.env.undoTo = '这周五之前可以把报告发我吗';
    const { box } = await translated(writer);
    button().click();
    await flush();
    expect(writer.env.undo).toHaveBeenCalledWith(box);
    expect(box.value).toBe('这周五之前可以把报告发我吗');
    expect(bubbleText()).toBeUndefined();
  });

  it('writes the original back when undo brought nothing back', async () => {
    const writer = fakeWriter();
    const { box } = await translated(writer);
    button().click();
    await flush();
    expect(writer.env.undo).toHaveBeenCalled();
    expect(writer.ran).toEqual(['exec', 'exec']);
    expect(box.value).toBe('这周五之前可以把报告发我吗');
  });

  it('writes the original back after the setter, without undo', async () => {
    const writer = fakeWriter([
      ['exec', nothing],
      ['setter', writes],
    ]);
    const { box } = await translated(writer);
    button().click();
    await flush();
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(box.value).toBe('这周五之前可以把报告发我吗');
  });

  describe('while it waits for the undo to show (G2)', () => {
    /** Restore clicked, its undo run, the wait for it not over yet. */
    async function undoing(undoTo?: string) {
      const writer = fakeWriter();
      const { box } = await translated(writer);
      let release: () => void = () => {};
      writer.env.hold = new Promise((resolve) => {
        release = resolve;
      });
      writer.env.undoTo = undoTo;
      button().click();
      expect(writer.env.undo).toHaveBeenCalledWith(box);
      return { box, writer, release };
    }

    it.each([
      ['had brought the original back', '这周五之前可以把报告发我吗'],
      ['had done nothing', undefined],
    ])('typing is kept when the undo %s', async (_name, undoTo) => {
      const { box, writer, release } = await undoing(undoTo);
      types(box, 'new edit');
      release();
      await flush();
      expect(box.value).toBe('new edit');
      expect(writer.ran).toEqual(['exec']);
      expect(bubbleText()).toBe('内容已改动，请用 ⌘Z 撤销');
    });

    it('a change of the editor itself is not the user: the original is written back', async () => {
      const { box, writer, release } = await undoing('这周五之前可以把报告发我吗');
      writes(box, 'the editor put this back');
      release();
      await flush();
      expect(writer.ran).toEqual(['exec', 'exec']);
      expect(box.value).toBe('这周五之前可以把报告发我吗');
      expect(bubbleText()).toBeUndefined();
    });
  });

  it('writes the original back when the undo throws', async () => {
    const writer = fakeWriter();
    const { box } = await translated(writer);
    vi.mocked(writer.env.undo).mockImplementation(() => {
      throw new Error('refused');
    });
    button().click();
    await flush();
    expect(box.value).toBe('这周五之前可以把报告发我吗');
  });

  it('greys out and says so when the box changed since, and writes nothing', async () => {
    const writer = fakeWriter();
    const { box } = await translated(writer);
    box.value = `${TRANSLATION} Thanks!`;
    button().click();
    await flush();
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(box.value).toBe(`${TRANSLATION} Thanks!`);
    expect(bubbleText()).toBe('内容已改动，请用 ⌘Z 撤销');
    expect(button().getAttribute('aria-disabled')).toBe('true');
  });

  it('only for a trusted click', async () => {
    const writer = fakeWriter();
    writer.env.undoTo = '这周五之前可以把报告发我吗';
    const t = setup({ writer, trusted: false });
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    button().click();
    await flush();
    expect(writer.env.undo).not.toHaveBeenCalled();
    expect(box.value).toBe(TRANSLATION);
    expect(bubbleText()).toBe('已翻译');
  });
});

describe('the done bubble', () => {
  it('goes after six seconds, not while the pointer rests on it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const t = setup();
    field();
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    answer(t, TRANSLATION);
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbleText()).toBe('已翻译');
    const capsule = root().querySelector('.b') as HTMLElement;
    await vi.advanceTimersByTimeAsync(DONE_MS - 1000);
    capsule.dispatchEvent(new Event('pointerenter'));
    await vi.advanceTimersByTimeAsync(DONE_MS * 2);
    expect(bubbleText()).toBe('已翻译');
    capsule.dispatchEvent(new Event('pointerleave'));
    await vi.advanceTimersByTimeAsync(900);
    expect(bubbleText()).toBe('已翻译');
    await vi.advanceTimersByTimeAsync(200);
    expect(bubbleText()).toBeUndefined();
  });

  it('closes when the user goes on typing', async () => {
    const t = setup();
    const box = field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    box.value += ' Thanks';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(bubbleText()).toBeUndefined();
  });

  it('the shortcut again starts over on the box', async () => {
    const t = setup();
    field();
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    await start(t);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.payload.items[0]?.text).toBe(TRANSLATION);
  });
});

describe('timers (L3, L4)', () => {
  it('a notice counting down does not cancel the next start while it reads the config', async () => {
    vi.useFakeTimers(FAKE);
    const t = setup();
    const box = field('<textarea id="box"> </textarea>');
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbleText()).toBe('输入框是空的');
    box.value = '你好';
    const slow = new Promise<ConfigV1>((resolve) => setTimeout(() => resolve(config), 4000));
    vi.spyOn(runtimeDeps, 'getConfig').mockReturnValueOnce(slow);
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.sent).toHaveLength(1);
    expect(bubbleText()).toBe('正在翻译…');
  });

  it('a gone check running does not cancel the next start while it reads the config (F4)', async () => {
    vi.useFakeTimers(FAKE);
    const t = setup({
      writer: fakeWriter([
        ['exec', nothing],
        ['setter', nothing],
      ]),
    });
    const box = field();
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    answer(t, TRANSLATION);
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbleText()).toBe('这个输入框不接受写入');
    const slow = new Promise<ConfigV1>((resolve) => setTimeout(() => resolve(config), 4000));
    vi.spyOn(runtimeDeps, 'getConfig').mockReturnValueOnce(slow);
    t.runtime.translate(at());
    // The old bubble's box looks gone to its check while the new start waits.
    Object.defineProperty(box, 'isConnected', { configurable: true, get: () => false });
    await vi.advanceTimersByTimeAsync(GONE_CHECK_MS * 2);
    Reflect.deleteProperty(box, 'isConnected');
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.sent).toHaveLength(2);
  });

  it('a lasting bubble closes once its box leaves the page, and leaves no timer behind', async () => {
    vi.useFakeTimers(FAKE);
    const t = setup({
      writer: fakeWriter([
        ['exec', nothing],
        ['setter', nothing],
      ]),
    });
    const box = field();
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    answer(t, TRANSLATION);
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbleText()).toBe('这个输入框不接受写入');
    box.remove();
    await vi.advanceTimersByTimeAsync(GONE_CHECK_MS);
    expect(bubbleText()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a bubble whose box is already gone when shown starts no timer', async () => {
    vi.useFakeTimers(FAKE);
    // The way removes the box as it half-writes it; the setter still puts the text back.
    const removes: Effect = (element, text) => {
      writes(element, text.slice(0, 5));
      element.remove();
    };
    const t = setup({ writer: fakeWriter([['exec', removes]]) });
    field();
    t.runtime.translate(at());
    await vi.advanceTimersByTimeAsync(0);
    answer(t, TRANSLATION);
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbleText()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
describe('copy', () => {
  it('falls back to a textarea of its own when the clipboard API is refused', async () => {
    const t = setup({
      writer: fakeWriter([
        ['exec', nothing],
        ['setter', nothing],
      ]),
      writeClipboard: async () => {
        throw new Error('blocked by Permissions-Policy');
      },
    });
    const box = field();
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    await start(t);
    answer(t, TRANSLATION);
    await flush();
    button().click();
    await flush();
    expect(exec).toHaveBeenCalledWith('copy');
    expect(button().textContent).toBe('已复制');
    expect(document.activeElement).toBe(box);
    expect(bubbleText()).toBe('这个输入框不接受写入');
    Reflect.deleteProperty(document, 'execCommand');
  });
});

describe('polishing (M4-E2)', () => {
  const DRAFT = '我们周五之前能不能把这个报告给发过来';
  const POLISHED = '我们能否在周五前把这份报告发过来？';

  async function polish(t: ReturnType<typeof setup>, frameId?: number) {
    t.runtime.polish(at(frameId));
    await flush();
  }

  beforeEach(() => {
    config.translation.engine = 'deepseek';
  });

  it('sends an uncached polish with no target and no force, and writes the result back', async () => {
    config.language.inputTarget = 'ja';
    const t = setup();
    const box = field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    expect(t.sent[0]?.payload).toEqual({
      items: [{ id: 'i', text: DRAFT }],
      source: 'auto',
      stream: true,
      noCache: true,
      task: 'polish',
    });
    expect(bubbleText()).toBe('正在润色…');
    answer(t, POLISHED);
    await flush();
    expect(box.value).toBe(POLISHED);
    expect(bubbleText()).toBe('已润色');
    expect(root().querySelector('.h')?.textContent).toBe('⌘Z 也能撤销');
    expect(button().textContent).toBe('还原');
  });

  it('Restore puts the draft back', async () => {
    const t = setup();
    const box = field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    answer(t, POLISHED);
    await flush();
    button().click();
    await flush();
    expect(box.value).toBe(DRAFT);
    expect(bubbleText()).toBeUndefined();
  });

  describe('with Google, the default engine', () => {
    beforeEach(() => {
      config.translation.engine = 'google';
    });

    it('sends nothing and offers the settings, for a trusted click only', async () => {
      const untrusted = setup({ trusted: false });
      const box = field(`<textarea id="box">${DRAFT}</textarea>`);
      await polish(untrusted);
      expect(untrusted.sent).toHaveLength(0);
      expect(bubbleText()).toBe('润色需要 AI 服务');
      expect(button().textContent).toBe('去设置');
      button().click();
      expect(openSettings).not.toHaveBeenCalled();
      expect(bubbleText()).toBe('润色需要 AI 服务');
      runtime?.dispose();

      const t = setup();
      box.focus();
      await polish(t);
      button().click();
      expect(openSettings).toHaveBeenCalledOnce();
      expect(bubbleText()).toBeUndefined();
      expect(box.value).toBe(DRAFT);
    });

    it('says the same for the on-device engine', async () => {
      config.translation.engine = 'chrome-local';
      const t = setup();
      field();
      await polish(t);
      expect(t.sent).toHaveLength(0);
      expect(bubbleText()).toBe('润色需要 AI 服务');
    });

    it('still gives a refusal first (not in a text box)', async () => {
      const t = setup();
      field('<p id="box" tabindex="-1">Text</p>');
      await polish(t);
      expect(bubbleText()).toBe('请先点进一个输入框');
    });

    it('closes a finished translation first: its listeners and Restore are gone', async () => {
      const remove = vi.spyOn(window, 'removeEventListener');
      const t = setup();
      const box = field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      expect(bubbleText()).toBe('已翻译');
      expect(unwatch).not.toHaveBeenCalled();
      await polish(t);
      expect(bubbleText()).toBe('润色需要 AI 服务');
      expect(unwatch).toHaveBeenCalledTimes(1);
      expect(remove.mock.calls.some(([type, , capture]) => type === 'input' && capture)).toBe(true);
      // Typing reaches no session any more (the old one would have closed the bubble).
      box.value += '!';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      expect(bubbleText()).toBe('润色需要 AI 服务');
      button().click();
      expect(openSettings).toHaveBeenCalledOnce();
      expect(t.writer.env.undo).not.toHaveBeenCalled();
      expect(box.value).toBe(`${TRANSLATION}!`);
    });

    it('does not stop a translation', async () => {
      const t = setup();
      field();
      await start(t);
      expect(t.sent).toHaveLength(1);
    });
  });

  it('the background refusing a machine engine shows the settings, not Retry', async () => {
    const t = setup();
    field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    t.sent[0]?.finish({
      status: 'error',
      error: withUserMessage(appError('config', 'config/polish-needs-ai', 'mt')),
    });
    await flush();
    expect(bubbleText()).toBe('润色需要 AI 服务');
    expect(button().textContent).toBe('去设置');
    button().click();
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('a missing on-device language pack names it and shows the settings, not Retry', async () => {
    const t = setup();
    const box = field(`<textarea id="box">${DRAFT}</textarea>`);
    await start(t);
    t.sent[0]?.finish({
      status: 'error',
      error: withUserMessage({
        ...appError('provider', 'provider/local-not-ready', 'x'),
        language: 'en',
      }),
    });
    await flush();
    expect(bubbleText()).toBe('需要先准备英语的语言包。');
    expect(button().textContent).toBe('去设置');
    button().click();
    expect(openSettings).toHaveBeenCalledOnce();
    expect(box.value).toBe(DRAFT);
  });

  it('a result that reads the same, spaces and line breaks aside, is not written', async () => {
    const t = setup();
    const box = field('<textarea id="box">Could you send me the report?</textarea>');
    await polish(t);
    answer(t, 'Could you send me\nthe report?');
    await flush();
    expect(bubbleText()).toBe('已经很通顺，不用改');
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe('Could you send me the report?');
  });

  it('a result in another writing system is not written, and can be copied', async () => {
    const t = setup();
    const box = field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    answer(t, 'Could you send this report over before Friday?');
    await flush();
    expect(bubbleText()).toBe('润色结果换了语言，没有写入');
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe(DRAFT);
    expect(button().textContent).toBe('复制结果');
    button().click();
    await flush();
    expect(t.writeClipboard).toHaveBeenCalledWith('Could you send this report over before Friday?');
  });

  it('a cut-off result is not written', async () => {
    const t = setup();
    const box = field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    answer(t, '我们');
    await flush();
    expect(bubbleText()).toBe('结果看起来不完整，没有写入');
    expect(t.writer.ran).toEqual([]);
    expect(box.value).toBe(DRAFT);
  });

  it('a failure shows the reason, and Retry polishes again', async () => {
    const t = setup();
    field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    const error = withUserMessage(appError('provider', 'provider/unauthorized', 'no key'));
    t.sent[0]?.chunk({ id: 'i', error });
    await flush();
    expect(bubbleText()).toBe(error.userMessage);
    expect(button().textContent).toBe('重试');
    button().click();
    await flush();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.payload).toMatchObject({ task: 'polish' });
    expect(bubbleText()).toBe('正在润色…');
  });

  it('too long a text has its own notice', async () => {
    const t = setup();
    field(`<textarea id="box">${'字'.repeat(2001)}</textarea>`);
    await polish(t);
    expect(bubbleText()).toBe('文字太长，最多润色 2,000 字');
    expect(t.sent).toHaveLength(0);
  });

  it('is voided by typing like a translation', async () => {
    const t = setup();
    const box = field(`<textarea id="box">${DRAFT}</textarea>`);
    await polish(t);
    box.value += '吗';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(t.sent[0]?.cancel).toHaveBeenCalled();
    answer(t, POLISHED);
    await flush();
    expect(t.writer.ran).toEqual([]);
    expect(bubbleText()).toBeUndefined();
  });

  describe('one after the other (section 5)', () => {
    it('the same mode again cancels', async () => {
      const t = setup();
      field(`<textarea id="box">${DRAFT}</textarea>`);
      await polish(t);
      await polish(t);
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0]?.cancel).toHaveBeenCalled();
      expect(bubbleText()).toBeUndefined();
    });

    it('the other mode while waiting for the answer cancels and starts over in it', async () => {
      const t = setup();
      const box = field(`<textarea id="box">${DRAFT}</textarea>`);
      await polish(t);
      await start(t);
      expect(t.sent[0]?.cancel).toHaveBeenCalled();
      expect(t.sent).toHaveLength(2);
      expect(t.sent[1]?.payload).not.toHaveProperty('task');
      expect(bubbleText()).toBe('正在翻译…');
      answer(t, TRANSLATION, 'translated', 0);
      answer(t, TRANSLATION, 'translated', 1);
      await flush();
      expect(box.value).toBe(TRANSLATION);
      expect(bubbleText()).toBe('已翻译');
    });

    it('also while the first one still reads the config (by its mode, not the last bubble)', async () => {
      const t = setup();
      field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      expect(bubbleText()).toBe('已翻译');
      // The polish still reads the config when the translation is asked for.
      t.runtime.polish(at());
      t.runtime.translate(at());
      await flush();
      expect(t.sent).toHaveLength(2);
      expect(t.sent[1]?.payload).not.toHaveProperty('task');
      expect(bubbleText()).toBe('正在翻译…');
    });

    it('the other mode while writing back only cancels', async () => {
      let release: () => void = () => {};
      const writer = fakeWriter([
        ['exec', nothing],
        ['setter', writes],
      ]);
      writer.env.hold = new Promise((resolve) => {
        release = resolve;
      });
      const t = setup({ writer });
      const box = field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      expect(writer.ran).toEqual(['exec']);
      await polish(t);
      release();
      await flush();
      expect(t.sent).toHaveLength(1);
      expect(writer.ran).toEqual(['exec']);
      expect(box.value).toBe('这周五之前可以把报告发我吗');
      expect(bubbleText()).toBeUndefined();
    });

    it('the other mode right after cancelling a write still running only cancels', async () => {
      let release: () => void = () => {};
      const writer = fakeWriter([
        ['exec', nothing],
        ['setter', writes],
      ]);
      writer.env.hold = new Promise((resolve) => {
        release = resolve;
      });
      const t = setup({ writer });
      field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      button().click();
      expect(bubbleText()).toBeUndefined();
      // The cancelled write is still settling: that is still in flight.
      await polish(t);
      release();
      await flush();
      expect(t.sent).toHaveLength(1);
      expect(bubbleText()).toBeUndefined();
      // Once the write has ended nothing is left behind: the next press starts again.
      await polish(t);
      expect(t.sent).toHaveLength(2);
    });

    it('the other mode while Restore is undoing only cancels', async () => {
      const t = setup();
      const box = field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      let release: () => void = () => {};
      t.writer.env.hold = new Promise((resolve) => {
        release = resolve;
      });
      t.writer.env.undoTo = '这周五之前可以把报告发我吗';
      button().click();
      expect(t.writer.env.undo).toHaveBeenCalledWith(box);
      await polish(t);
      release();
      await flush();
      expect(t.sent).toHaveLength(1);
      expect(box.value).toBe('这周五之前可以把报告发我吗');
      // Once the undo has ended nothing is left behind: the next press starts again.
      await polish(t);
      expect(t.sent).toHaveLength(2);
    });

    it('after a translation, a polish works on the translation and restores to it', async () => {
      const t = setup();
      const box = field();
      await start(t);
      answer(t, TRANSLATION);
      await flush();
      expect(bubbleText()).toBe('已翻译');
      await polish(t);
      expect(t.sent[1]?.payload).toMatchObject({
        task: 'polish',
        items: [{ id: 'i', text: TRANSLATION }],
      });
      answer(t, 'Could you send me the report by Friday, please?');
      await flush();
      expect(box.value).toBe('Could you send me the report by Friday, please?');
      expect(bubbleText()).toBe('已润色');
      button().click();
      await flush();
      expect(box.value).toBe(TRANSLATION);
    });
  });
});
