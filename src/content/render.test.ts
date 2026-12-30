// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { LanguageCode } from '@/lib/languages';
import { createGetMessage, loadLocales } from '../../scripts/i18n-messages.mjs';
import { discoverUnits } from './discover';
import {
  ISLE_TAG,
  OWN_ATTR,
  OWN_TAG,
  PALETTE_TAG,
  PICK_TAG,
  REDO_TAG,
  SELECTION_TAG,
  type StyleReader,
} from './dom-rules';
import { uiLocale } from './i18n';
import { createRenderer } from './render';
import { FORMULAS } from './test-utils';

const readStyle: StyleReader = (el) => {
  const own = (el as HTMLElement).style?.display;
  if (own) return { display: own };
  return { display: el.tagName === 'DIV' || el.tagName === 'BODY' ? 'block' : 'inline' };
};

async function setup(markup: string, target: LanguageCode = 'zh-CN') {
  document.body.innerHTML = markup;
  const before = document.body.innerHTML;
  const units = await discoverUnits(document.body, { readStyle });
  const renderer = createRenderer({ win: window, style: 'faded', target, readStyle });
  return { units, renderer, before };
}

beforeEach(() => {
  document.head.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * happy-dom has no layout (every rect is 0) and no Element.animate, so a mode switch
 * would skip its fade and never leave the gap the races live in. This gives every
 * element an on-screen rect and an animate whose `finished` the test lets go.
 */
function stubFades() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 0,
    bottom: 20,
    left: 0,
    right: 100,
    width: 100,
    height: 20,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const animations: { release: () => void; cancel: ReturnType<typeof vi.fn> }[] = [];
  const animate = () => {
    let release!: () => void;
    const finished = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cancel = vi.fn();
    animations.push({ release, cancel });
    return { finished, cancel };
  };
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: animate,
  });
  return {
    animations,
    /** Lets every animation started so far finish. */
    release: () => {
      for (const item of animations) item.release();
    },
    restore: () => {
      Reflect.deleteProperty(Element.prototype, 'animate');
    },
  };
}

/** happy-dom has no layout: `.small` pictures are 20px tall, `.dot` ones a 1x1 stand-in, others 200px. */
function stubPictures() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const hidden = this.closest('[data-et-only]') && !this.closest('et-tr');
    const height = hidden ? 0 : this.matches('.small') ? 20 : this.matches('.dot') ? 1 : 200;
    return { top: 0, bottom: height, left: 0, right: 100, width: 100, height } as DOMRect;
  });
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(function (
    this: HTMLImageElement,
  ) {
    return this.matches('.dot') ? 1 : 300;
  });
}

describe('renderer: insert and restore', () => {
  it('appends a block translation inside the paragraph and restores the page exactly', async () => {
    const { units, renderer, before } = await setup(
      '<p class="lead">The best tools disappear.</p>',
    );
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    expect(await renderer.insert([{ unit, translation: '最好的工具会消失。' }])).toEqual([]);
    expect(document.body.innerHTML).toBe(
      '<p class="lead">The best tools disappear.<et-tr data-et-s="faded" lang="zh-CN" translate="no" dir="auto">最好的工具会消失。</et-tr></p>',
    );
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it('rebuilds links and inline code from the source elements', async () => {
    const { units, renderer } = await setup(
      '<p>Read <a href="/guide">the guide</a> and run <code>npm i</code>.</p>',
    );
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.insert([{ unit, translation: '运行 <t1/> 之前先读<t0>指南</t0>。' }]);
    expect(document.querySelector('et-tr')?.innerHTML).toBe(
      '运行 <code>npm i</code> 之前先读<a href="/guide">指南</a>。',
    );
  });

  it('falls back to plain text when the tags come back broken', async () => {
    const { units, renderer } = await setup('<p>Read <a href="/guide">the guide</a> today.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.insert([{ unit, translation: '今天读指南。' }]);
    expect(document.querySelector('et-tr')?.innerHTML).toBe('今天读指南。');
  });

  it('puts a run translation inline right after the run', async () => {
    const { units, renderer, before } = await setup(
      '<div>Intro words here<p>A paragraph.</p></div>',
    );
    const run = units.find((unit) => unit.kind === 'run');
    if (!run) throw new Error('no run');
    await renderer.insert([{ unit: run, translation: '引言' }]);
    const inserted = document.querySelector('div')?.childNodes[1] as Element | undefined;
    expect(inserted?.nodeName).toBe('ET-TR');
    expect(inserted?.hasAttribute('data-et-inline')).toBe(true);
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it('puts a flex meta row translation inline inside its last text element', async () => {
    const { units, renderer } = await setup(
      '<div style="display:flex"><span>Mara Ellis</span><span>6 min read</span></div>',
    );
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.insert([{ unit, translation: '阅读约 6 分钟' }]);
    const inserted = document.querySelectorAll('span')[1]?.lastChild as Element | undefined;
    expect(inserted?.nodeName).toBe('ET-TR');
    expect(inserted?.hasAttribute('data-et-inline')).toBe(true);
  });

  it('skips and reports a unit whose text changed before the result arrived', async () => {
    const { units, renderer } = await setup('<p>Original text here.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    (unit.root.firstChild as Text).nodeValue = 'Edited by the page.';
    expect(await renderer.insert([{ unit, translation: '旧译文' }])).toEqual([unit]);
    expect(document.querySelector('et-tr')).toBeNull();
  });
});

describe('renderer: translation only', () => {
  it.each([
    ['a formula', FORMULAS['MathJax 3'], false],
    ['a formula with no text', '<mjx-container><svg></svg></mjx-container>', false],
    ['inline code', '<code>npm i</code>', false],
    ['a named icon', '<svg role="img"><title>External link</title></svg>', true],
    ['a line break', '<br>', true],
    ['a big picture', '<img alt="chart">', false],
    ['a small picture', '<img alt="badge" class="small">', true],
    ['a link', '<a href="/x">this page</a>', true],
  ])('keeps the source in view when the engine lost %s', async (_name, inline, only) => {
    stubPictures();
    const { units, renderer } = await setup(
      `<p id="a">First ${inline} then text.</p><p id="b">Second ${inline} then text.</p>`,
    );
    await renderer.insert(
      units.map((unit, index) => ({
        unit,
        // The second one comes back whole.
        translation: index === 0 ? '先是文字。' : unit.seg.text,
      })),
    );
    await renderer.setMode('translation');
    const hidden = (id: string) => document.getElementById(id)?.hasAttribute('data-et-only');
    expect([hidden('a'), hidden('b')]).toEqual([only, true]);
  });

  it('hides the original, pins spacing, and restores the style attribute exactly', async () => {
    const { units, renderer, before } = await setup(
      '<p style="color: red;">Pinned paragraph text.</p><p>Plain paragraph text.</p>',
    );
    await renderer.insert(units.map((unit) => ({ unit, translation: '译文' })));
    await renderer.setMode('translation');
    const [styled, plain] = [...document.querySelectorAll('p')];
    expect(styled?.hasAttribute('data-et-only')).toBe(true);
    expect(plain?.hasAttribute('data-et-only')).toBe(true);
    await renderer.setMode('bilingual');
    expect(styled?.getAttribute('style')).toBe('color: red;');
    expect(plain?.hasAttribute('style')).toBe(false);
    await renderer.setMode('translation');
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it('pins font-relative sizes so a ch/em measure survives font-size:0', async () => {
    // claude.com: `.text-rich-text p { max-width: 80ch }` collapsed to 0 and the
    // translation stacked one character per line.
    const { units, renderer } = await setup('<p>Always-on agents run indefinitely.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const root = unit.root as HTMLElement;
    await renderer.insert([{ unit, translation: '永远在线的代理无限期地运行。' }]);
    // happy-dom resolves neither ch/em nor the Typed OM: give the root a browser's answers.
    const computed: Record<string, string> = {
      'max-width': '1095px',
      'min-height': '60px',
      'text-indent': '40px',
      'flex-basis': 'auto',
      'min-width': 'auto',
      'max-height': 'none',
    };
    const real = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === root
        ? ({
            fontSize: '22px',
            lineHeight: '33px',
            getPropertyValue: (name: string) => computed[name] ?? '0px',
          } as unknown as CSSStyleDeclaration)
        : real(el, pseudo),
    );
    Object.defineProperty(root, 'computedStyleMap', {
      configurable: true,
      value: () => ({ get: (name: string) => (name === 'width' ? '400px' : 'auto') }),
    });
    try {
      await renderer.setMode('translation');
      expect(root.style.getPropertyValue('max-width')).toBe('1095px');
      expect(root.style.getPropertyValue('min-height')).toBe('60px');
      expect(root.style.getPropertyValue('text-indent')).toBe('40px');
      expect(root.style.getPropertyValue('width')).toBe('400px');
      // Keywords stay with the host; `height: auto` must not freeze to used pixels.
      for (const name of ['height', 'flex-basis', 'min-width', 'max-height']) {
        expect(root.style.getPropertyValue(name)).toBe('');
      }
      await renderer.setMode('bilingual');
      expect(root.hasAttribute('style')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  describe('page edits while translation-only is on', () => {
    // happy-dom resolves neither ch/em nor the Typed OM: answer like a browser so that
    // max-width, text-indent, margin-left and width are pinned.
    const PINS = ['max-width', 'text-indent', 'margin-left', 'width'];
    async function pinned(markup: string, translate = '译文') {
      const { units, renderer } = await setup(markup);
      const [unit] = units;
      if (!unit) throw new Error('no unit');
      const root = unit.root as HTMLElement;
      await renderer.insert([{ unit, translation: translate }]);
      const computed: Record<string, string> = {
        'max-width': '600px',
        'text-indent': '20px',
      };
      const typed: Record<string, string> = { 'margin-left': '12px', width: '400px' };
      const real = window.getComputedStyle.bind(window);
      const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
        el === root
          ? ({
              fontSize: '16px',
              lineHeight: '24px',
              getPropertyValue: (name: string) => computed[name] ?? 'auto',
            } as unknown as CSSStyleDeclaration)
          : real(el, pseudo),
      );
      Object.defineProperty(root, 'computedStyleMap', {
        configurable: true,
        value: () => ({ get: (name: string) => typed[name] ?? 'auto' }),
      });
      await renderer.setMode('translation');
      for (const name of PINS) expect(root.style.getPropertyValue(name)).not.toBe('');
      return { root, renderer, spy };
    }
    const unpinned = (root: HTMLElement, except: string[] = []) => {
      for (const name of PINS) {
        if (!except.includes(name)) expect(root.style.getPropertyValue(name)).toBe('');
      }
    };

    it('keeps a color the page changed, on both ways out', async () => {
      const { root, renderer, spy } = await pinned('<p style="color: red;">Paragraph text.</p>');
      try {
        root.style.setProperty('color', 'blue');
        await renderer.setMode('bilingual');
        expect(root.style.getPropertyValue('color')).toBe('blue');
        expect(root.hasAttribute('data-et-only')).toBe(false);
        unpinned(root);

        await renderer.setMode('translation');
        root.style.setProperty('color', 'green');
        await renderer.restoreAll();
        expect(root.style.getPropertyValue('color')).toBe('green');
        unpinned(root);
      } finally {
        spy.mockRestore();
      }
    });

    it('leaves only the added color when the root had no style', async () => {
      const { root, renderer, spy } = await pinned('<p>Paragraph text.</p>');
      try {
        root.style.setProperty('color', 'blue');
        await renderer.setMode('bilingual');
        expect(root.style.length).toBe(1);
        expect(root.style.getPropertyValue('color')).toBe('blue');
        unpinned(root);
      } finally {
        spy.mockRestore();
      }
    });

    it('keeps the value the page gave a pinned property', async () => {
      const { root, renderer, spy } = await pinned('<p style="color: red;">Paragraph text.</p>');
      try {
        root.style.setProperty('margin-left', '30px');
        await renderer.setMode('bilingual');
        expect(root.style.getPropertyValue('margin-left')).toBe('30px');
        expect(root.style.getPropertyValue('color')).toBe('red');
        unpinned(root, ['margin-left']);
      } finally {
        spy.mockRestore();
      }
    });

    it('drops a pinned property the page removed, and the attribute if nothing is left', async () => {
      const { root, renderer, spy } = await pinned('<p>Paragraph text.</p>');
      try {
        root.style.removeProperty('text-indent');
        await renderer.setMode('bilingual');
        expect(root.hasAttribute('style')).toBe(false);
        expect(root.style.getPropertyValue('text-indent')).toBe('');
        unpinned(root);
      } finally {
        spy.mockRestore();
      }
    });

    it('stays without a style attribute when the page removed it', async () => {
      const { root, renderer, spy } = await pinned('<p style="color: red;">Paragraph text.</p>');
      try {
        root.removeAttribute('style');
        await renderer.setMode('bilingual');
        expect(root.hasAttribute('style')).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it('restores width with its !important while keeping a color the page changed', async () => {
      const { root, renderer, spy } = await pinned(
        '<p style="width: 50% !important; color: red;">Paragraph text.</p>',
      );
      try {
        root.style.setProperty('color', 'blue');
        await renderer.setMode('bilingual');
        expect(root.style.getPropertyValue('width')).toBe('50%');
        expect(root.style.getPropertyPriority('width')).toBe('important');
        expect(root.style.getPropertyValue('color')).toBe('blue');
        unpinned(root, ['width']);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('keeps auto margins and % padding responsive, and carries the root text spacing', async () => {
    // A centred `margin: 0 auto; padding: 5%` paragraph froze at its pixel margins (no longer
    // centred after a resize), and `letter-spacing: .2em` on the root reached the translation
    // as 0 once the root's font-size was zeroed (docs/reviews/2026-11-17-translation-only-followups.md).
    const { units, renderer } = await setup('<p>A centred paragraph of text.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const root = unit.root as HTMLElement;
    await renderer.insert([{ unit, translation: '居中的一段文字。' }]);
    // What Chrome reports: getComputedStyle gives used pixels for margin and padding, the
    // Typed OM keeps `auto` and percentages and resolves em to pixels.
    const computed: Record<string, string> = {
      'margin-left': '242px',
      'margin-right': '242px',
      'padding-left': '50px',
      'padding-top': '16px',
      'letter-spacing': '3.2px',
      'word-spacing': '16px',
    };
    const typed: Record<string, string> = {
      'margin-left': 'auto',
      'margin-right': 'auto',
      'padding-left': '5%',
      'padding-top': '16px',
    };
    const real = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === root
        ? ({
            fontSize: '16px',
            lineHeight: '24px',
            getPropertyValue: (name: string) => computed[name] ?? '0px',
          } as unknown as CSSStyleDeclaration)
        : real(el, pseudo),
    );
    Object.defineProperty(root, 'computedStyleMap', {
      configurable: true,
      value: () => ({ get: (name: string) => typed[name] ?? '0px' }),
    });
    try {
      await renderer.setMode('translation');
      expect(root.style.getPropertyValue('margin-left')).toBe('');
      expect(root.style.getPropertyValue('margin-right')).toBe('');
      expect(root.style.getPropertyValue('padding-left')).toBe('5%');
      expect(root.style.getPropertyValue('padding-top')).toBe('16px');
      const el = root.querySelector('et-tr') as HTMLElement;
      expect(el.style.getPropertyValue('--et-ls')).toBe('3.2px');
      expect(el.style.getPropertyValue('--et-ws')).toBe('16px');
      await renderer.setMode('bilingual');
      expect(root.hasAttribute('style')).toBe(false);
      expect(el.style.getPropertyValue('--et-ls')).toBe('');
      expect(el.style.getPropertyValue('--et-ws')).toBe('');
    } finally {
      spy.mockRestore();
    }
  });

  it('hides the original of a link paragraph whose tags were dropped, but keeps runs bilingual', async () => {
    // claude.dev: Google returned the sentence with `<t0>…</t0>` gone, the paragraph
    // fell back to plain text and its English stayed visible in translation-only.
    const { units, renderer, before } = await setup(
      '<p>Written and <a href="/x">reviewed by Claude</a>.</p><div>Run text here<p>Block text here.</p></div>',
    );
    const link = units.find((unit) => unit.seg.marks.length > 0);
    const run = units.find((unit) => unit.kind === 'run');
    if (!link || !run) throw new Error('missing units');
    await renderer.insert([
      { unit: link, translation: '由 Claude 编写和审查。' },
      { unit: run, translation: '运行' },
    ]);
    expect(link.root.querySelector('et-tr a')).toBeNull();
    await renderer.setMode('translation');
    expect(link.root.hasAttribute('data-et-only')).toBe(true);
    expect(run.root.hasAttribute('data-et-only')).toBe(false);
    await renderer.setMode('bilingual');
    expect(link.root.hasAttribute('data-et-only')).toBe(false);
    expect(link.root.querySelector(':scope > a')?.getAttribute('href')).toBe('/x');
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it('applies translation-only to units inserted while the mode is on', async () => {
    const { units, renderer } = await setup(
      '<p>First paragraph text.</p><p>Second paragraph text.</p>',
    );
    const [first, second] = units;
    if (!first || !second) throw new Error('no units');
    await renderer.insert([{ unit: first, translation: '一' }]);
    await renderer.setMode('translation');
    await renderer.insert([{ unit: second, translation: '二' }]);
    expect(second.root.hasAttribute('data-et-only')).toBe(true);
  });
});

describe('renderer: titles pinned to one line', () => {
  const pinned: StyleReader = (el) => {
    const { whiteSpace, textOverflow } = (el as HTMLElement).style;
    return { display: readStyle(el)?.display ?? '', whiteSpace, textOverflow };
  };
  const LINE = 'white-space:nowrap;text-overflow:ellipsis';
  async function title(style: string) {
    document.body.innerHTML = `<div style="${style}">A title in a list</div>`;
    const before = document.body.innerHTML;
    const [unit] = await discoverUnits(document.body, { readStyle: pinned });
    if (!unit) throw new Error('no unit');
    const options = { win: window, style: 'faded', target: 'zh-CN', readStyle: pinned } as const;
    const renderer = createRenderer(options);
    const marks = () =>
      ['data-et-line', 'data-et-flow'].filter((name) =>
        unit.root.querySelector('et-tr')?.hasAttribute(name),
      );
    return { unit, renderer, before, marks };
  }

  it('marks the translation, and keeps it on the line in translation-only', async () => {
    const { unit, renderer, before, marks } = await title(LINE);
    await renderer.insert([{ unit, translation: '列表里的标题' }]);
    expect(marks()).toEqual(['data-et-line']);
    await renderer.setMode('translation');
    expect(marks()).toEqual(['data-et-line', 'data-et-flow']);
    await renderer.setMode('bilingual');
    expect(marks()).toEqual(['data-et-line']);
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it('marks the failure note and the waiting dot too', async () => {
    const { unit, renderer, marks } = await title(LINE);
    await renderer.fail(unit, () => undefined);
    expect(marks()).toEqual(['data-et-line']);
    await renderer.showLoading(unit);
    expect(unit.root.querySelector('et-tr[data-et-state="loading"]')).not.toBeNull();
    expect(marks()).toEqual(['data-et-line']);
  });

  it.each([
    // Translated all the same when the reader holds Ctrl over it, as an item of the row.
    ['a flex row', `display:flex;${LINE}`],
    ['a paragraph that wraps', ''],
    ['a nowrap paragraph without an ellipsis', 'white-space:nowrap'],
  ])('not in %s', async (_name, style) => {
    const { unit, renderer, marks } = await title(style);
    await renderer.fail(unit, () => undefined);
    expect(marks()).toEqual([]);
    await renderer.insert([{ unit, translation: '译文' }]);
    expect(marks()).toEqual([]);
  });
});

describe('renderer: translation only, markers and generated content', () => {
  /** What a browser would answer for the root and its pseudo-elements. */
  function stubStyles(root: Element, answers: Record<string, Record<string, string>>) {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const answer = el === root ? answers[pseudo ?? ''] : undefined;
      if (!answer) return real(el, pseudo);
      return {
        fontSize: '16px',
        lineHeight: 'normal',
        backgroundColor: 'transparent',
        ...answer,
        getPropertyValue: () => '',
      } as unknown as CSSStyleDeclaration;
    });
  }
  async function only(answers: Record<string, Record<string, string>>) {
    const context = await setup('<p style="color: red;">A paragraph with extras.</p>');
    const [unit] = context.units;
    if (!unit) throw new Error('no unit');
    const root = unit.root as HTMLElement;
    stubStyles(root, answers);
    await context.renderer.insert([{ unit, translation: '译文' }]);
    await context.renderer.setMode('translation');
    const flows = () => root.querySelector('et-tr')?.hasAttribute('data-et-flow');
    return { ...context, root, flows };
  }

  it('gives a list marker its size back, with the translation on its line', async () => {
    const { root, flows, renderer } = await only({
      '': { display: 'list-item' },
      '::marker': { fontSize: '18px' },
    });
    expect(root.style.getPropertyValue('--et-mk')).toBe('18px');
    expect(flows()).toBe(true);
    await renderer.setMode('bilingual');
    expect(root.getAttribute('style')).toBe('color: red;');
    expect(flows()).toBe(false);
  });

  it('gives text before and after its size and line height back', async () => {
    const inline = { content: '"x"', display: 'inline' };
    const { root, flows, renderer, before } = await only({
      '': { display: 'block' },
      '::before': { ...inline, fontSize: '32px', lineHeight: '40px' },
      '::after': { ...inline, fontSize: '12px' },
    });
    expect(root.style.getPropertyValue('--et-bf')).toBe('32px');
    expect(root.style.getPropertyValue('--et-bl')).toBe('40px');
    expect(root.style.getPropertyValue('--et-af')).toBe('12px');
    expect(root.style.getPropertyValue('--et-al')).toBe('');
    expect(flows()).toBe(true);
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it.each([
    ['nothing generated', { content: 'none', display: 'inline' }, false],
    ['a block, floated or positioned one', { content: '""', display: 'block' }, false],
    ['an inline one', { content: '"N"', display: 'inline' }, true],
    ['an inline-block one', { content: '"N"', display: 'inline-block' }, true],
  ])('keeps the translation on the line only for an inline one: %s', async (_name, pseudo, on) => {
    const { flows } = await only({
      '': { display: 'block' },
      '::before': pseudo,
    });
    expect(flows()).toBe(on);
  });

  it('sits on the baseline of a table cell', async () => {
    expect((await only({ '': { display: 'table-cell' } })).flows()).toBe(true);
  });

  it.each([
    ['a length, which keeps the hidden lines tall', { value: 28, unit: 'px' }, '0'],
    ['a number, which shrinks with them', { value: 1.6, unit: 'number' }, ''],
    ['a keyword', { value: 'normal' }, ''],
  ])('zeroes the line height of the original only for %s', async (_name, lineHeight, pinned) => {
    const { units, renderer } = await setup('<p>A paragraph of text.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const root = unit.root as HTMLElement;
    Object.defineProperty(root, 'computedStyleMap', {
      value: () => ({ get: (name: string) => (name === 'line-height' ? lineHeight : 'auto') }),
    });
    await renderer.insert([{ unit, translation: '译文' }]);
    await renderer.setMode('translation');
    expect(root.style.getPropertyValue('line-height')).toBe(pinned);
    // Over a page rule that is `!important` itself.
    expect(root.style.getPropertyPriority('line-height')).toBe(pinned && 'important');
    await renderer.setMode('bilingual');
    expect(root.hasAttribute('style')).toBe(false);
  });

  it('keeps the size of the translation when the page rewrites the style attribute', async () => {
    const { root } = await only({ '': { display: 'list-item' }, '::marker': {} });
    root.setAttribute('style', 'color: blue');
    const el = root.querySelector('et-tr') as HTMLElement;
    expect(el.style.getPropertyValue('--et-fs')).toBe('16px');
  });
});

describe('renderer: a translation the reader asked for again', () => {
  it('fades in over the one already there; any other replacement does not', async () => {
    const fades = stubFades();
    try {
      const { units, renderer } = await setup('<p>First paragraph here.</p>');
      const [unit] = units;
      if (!unit) throw new Error('no unit');
      await renderer.insert([{ unit, translation: '一' }]);
      expect(fades.animations).toHaveLength(1);
      await renderer.insert([{ unit, translation: '二' }]);
      expect(fades.animations).toHaveLength(1);
      await renderer.insert([{ unit, translation: '三', fade: true }]);
      expect(fades.animations).toHaveLength(2);
      expect(document.querySelectorAll('et-tr')).toHaveLength(1);
      expect(renderer.elementOf(unit)?.textContent).toBe('三');
    } finally {
      fades.restore();
    }
  });

  it('in translation only, gives the page its own style back after it', async () => {
    const { units, renderer, before } = await setup(
      '<p style="margin: 4px; color: red">First paragraph here.</p>',
    );
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.setMode('translation');
    await renderer.insert([{ unit, translation: '一' }]);
    await renderer.insert([{ unit, translation: '二', fade: true }]);
    expect(document.querySelector('p')?.hasAttribute('data-et-only')).toBe(true);
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
  });

  it('finds the element of a translation or a failure note, not of a too-long one', async () => {
    const { units, renderer } = await setup('<p>First one here.</p><p>Second one here.</p>');
    const [first, second] = units;
    if (!first || !second) throw new Error('no units');
    expect(renderer.elementOf(first)).toBeUndefined();
    await renderer.fail(first, () => undefined);
    await renderer.skip(second);
    expect(renderer.elementOf(first)?.getAttribute('data-et-state')).toBe('error');
    expect(renderer.elementOf(second)).toBeUndefined();
    renderer.elementOf(first)?.remove();
    expect(renderer.elementOf(first)).toBeUndefined();
  });
});

describe('renderer: pictures in a sentence', () => {
  /** The translation, a hidden picture or line break shown as [img] or [br]. */
  async function translated(inner: string, translation: (text: string) => string = (t) => t) {
    stubPictures();
    const context = await setup(`<p>${inner}</p>`);
    const [unit] = context.units;
    if (!unit) throw new Error('no unit');
    const insert = () =>
      context.renderer.insert([{ unit, translation: translation(unit.seg.text) }]);
    await insert();
    const view = () => {
      const copy = document.querySelector('et-tr')?.cloneNode(true) as Element;
      for (const el of copy.querySelectorAll('[data-et-dup]')) {
        el.replaceWith(`[${el.localName}]`);
      }
      for (const el of copy.querySelectorAll('img, br')) el.replaceWith(`<${el.localName}>`);
      return copy.textContent?.replace(/ /g, '');
    };
    return { ...context, insert, view };
  }
  const BIG = '<img src="a.png">';
  const SMALL = '<img class="small" src="b.png">';

  it.each([
    ['before the words', `${BIG}<br>Words here`, '[img][br]Wordshere'],
    ['and every break after it', `${BIG} <br> <br>Words here`, '[img][br][br]Wordshere'],
    ['after the words', `Words here<br>${BIG}`, 'Wordshere[br][img]'],
    ['between lines', `One here<br>${BIG}<br>Two here`, 'Onehere<br>[img][br]Twohere'],
    ['at the end of a line', `One here<br>${BIG}Two here`, 'Onehere<br>[img]Twohere'],
    ['at the start of a line', `One here${BIG}<br>Two here`, 'Onehere[img]<br>Twohere'],
    ['two in a row', `One here<br>${BIG}${BIG}<br>Two here`, 'Onehere<br>[img][img][br]Twohere'],
    ['two on lines', `${BIG}<br>${BIG}<br>Two here`, '[img][br][img][br]Twohere'],
    ['two between lines', `A one<br>${BIG}<br>${BIG}<br>B two`, 'Aone<br>[img][br][img][br]Btwo'],
    ['in markup at the start', `<b>${BIG}<br>Bold</b> words`, '[img][br]Boldwords'],
    ['in markup further on', `Some <b>${BIG}<br>bold</b> words`, 'Some[img]<br>boldwords'],
    ['a small one', `${SMALL}<br>Words here`, '<img><br>Wordshere'],
    ['a stand-in for a lazy one', '<img class="dot"><br>Words here', '[img][br]Wordshere'],
    ['a picture element', `<picture>${BIG}</picture><br>Words here`, '[picture][br]Wordshere'],
  ])('does not repeat a big one %s', async (_name, inner, expected) => {
    expect((await translated(inner)).view()).toBe(expected);
  });

  it('loads the repeated one only when it is shown', async () => {
    await translated(`${BIG} and ${SMALL} words`);
    const [big, small] = [...document.querySelectorAll('et-tr img')];
    expect(big?.getAttribute('loading')).toBe('lazy');
    expect(small?.hasAttribute('loading')).toBe(false);
  });

  it('remembers a small one while translation only hides the original', async () => {
    const { renderer, insert, view } = await translated(`Words ${SMALL} here`);
    await renderer.setMode('translation');
    await insert();
    expect(view()).toBe('Words<img>here');
  });
});

describe('renderer: a clamped box', () => {
  async function clamped() {
    const context = await setup(
      '<div id="box"><p id="a">First sentence here.</p><p id="b">Second sentence here.</p></div>',
    );
    const box = document.getElementById('box') as HTMLElement;
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === box
        ? ({
            backgroundColor: 'transparent',
            webkitLineClamp: box.hasAttribute('data-et-unclamp') ? 'none' : '2',
          } as unknown as CSSStyleDeclaration)
        : real(el, pseudo),
    );
    const [a, b] = context.units;
    if (!a || !b) throw new Error('no units');
    const { renderer } = context;
    await renderer.insert([{ unit: a, translation: '一' }]);
    await renderer.insert([{ unit: b, translation: '二' }]);
    return { renderer, a, b, open: () => box.hasAttribute('data-et-unclamp') };
  }

  it('stays open until its last translation goes', async () => {
    const { renderer, a, b, open } = await clamped();
    expect(open()).toBe(true);
    renderer.drop(a);
    expect(open()).toBe(true);
    renderer.drop(b);
    expect(open()).toBe(false);
  });

  it('stays open when a translation is written again', async () => {
    const { renderer, a, b, open } = await clamped();
    renderer.drop(b);
    await renderer.insert([{ unit: a, translation: '一一' }]);
    expect(open()).toBe(true);
    renderer.drop(a);
    expect(open()).toBe(false);
  });
});

describe('renderer: failures and lifecycle', () => {
  it('shows a quiet retry that calls back once per click', async () => {
    const { units, renderer } = await setup('<p>Every interruption costs attention.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const retry = vi.fn();
    await renderer.fail(unit, retry, '网络超时');
    const tr = document.querySelector('et-tr');
    expect(tr?.getAttribute('data-et-state')).toBe('error');
    expect(tr?.textContent).toBe('未译出 ·重试');
    // The placeholder is plugin UI: the interface language, not the translation's.
    expect(tr?.getAttribute('lang')).toBe('zh-CN');
    tr?.querySelector('button')?.click();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(renderer.isFailed(unit)).toBe(true);
    await renderer.insert([{ unit, translation: '每一次打断都有代价。' }]);
    expect(renderer.isFailed(unit)).toBe(false);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
  });

  it('words the failure placeholder in the interface language, English included', async () => {
    const getMessage = createGetMessage(await loadLocales(), 'en');
    fakeBrowser.i18n.getMessage = getMessage as typeof fakeBrowser.i18n.getMessage;
    const { units } = await setup('<p>Every interruption costs attention.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    // A Japanese target: the placeholder's lang must not follow it.
    const renderer = createRenderer({ win: window, style: 'faded', target: 'ja', readStyle });
    await renderer.fail(unit, vi.fn());
    const tr = document.querySelector('et-tr');
    expect(tr?.textContent).toBe('Not translated ·Retry');
    expect(tr?.getAttribute('lang')).toBe('en');
  });

  it('notices translations a framework removed', async () => {
    const { units, renderer } = await setup('<p>Framework managed text.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.insert([{ unit, translation: '框架管理的文字' }]);
    document.querySelector('et-tr')?.remove();
    expect(renderer.detached()).toEqual([unit]);
  });

  it('drops one unit at once', async () => {
    const { units, renderer, before } = await setup('<p>Some words to drop.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.insert([{ unit, translation: '要删除的文字' }]);
    renderer.drop(unit);
    expect(document.body.innerHTML).toBe(before);
    expect(renderer.has(unit)).toBe(false);
  });

  it('recognises the translations it removed itself, not the ones a framework removed', async () => {
    const { units, renderer } = await setup('<p>One own line.</p><p>Two own line.</p>');
    const [first, second] = units;
    if (!first || !second) throw new Error('no units');
    await renderer.insert([
      { unit: first, translation: '一' },
      { unit: second, translation: '二' },
    ]);
    const [ours, theirs] = [...document.querySelectorAll('et-tr')];
    if (!ours || !theirs) throw new Error('no translations');
    expect(renderer.removedByUs(ours)).toBe(false);
    renderer.drop(first);
    theirs.remove();
    // The framework removed it before we let go of the unit: still not ours to ignore.
    renderer.drop(second);
    expect(ours.isConnected).toBe(false);
    expect(renderer.removedByUs(ours)).toBe(true);
    expect(renderer.removedByUs(theirs)).toBe(false);
    expect(renderer.removedByUs(document.body)).toBe(false);
  });
});

const LONG = 'word '.repeat(1100);
const isFlexOrGridRoot = (el: Element) =>
  /flex|grid/.test((el as HTMLElement).style?.display ?? '');

describe('renderer: too-long placeholder', () => {
  it('writes a quiet note: no button, no title, no tabindex, in the interface language', async () => {
    const { units, renderer } = await setup(`<p>${LONG}</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    expect(unit.skipped).toBe('long');
    await renderer.skip(unit);
    const tr = document.querySelector('et-tr');
    expect(tr?.getAttribute('data-et-state')).toBe('skipped');
    expect(tr?.getAttribute('lang')).toBe('zh-CN');
    expect(tr?.getAttribute('translate')).toBe('no');
    expect(tr?.textContent).toBe('此段过长，未翻译');
    expect(tr?.querySelector('button')).toBeNull();
    expect(tr?.hasAttribute('title')).toBe(false);
    expect(tr?.hasAttribute('tabindex')).toBe(false);
  });

  it('words the note in English when the interface is English, whatever the target', async () => {
    const getMessage = createGetMessage(await loadLocales(), 'en');
    fakeBrowser.i18n.getMessage = getMessage as typeof fakeBrowser.i18n.getMessage;
    const { units } = await setup(`<p>${LONG}</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const renderer = createRenderer({ win: window, style: 'faded', target: 'ja', readStyle });
    await renderer.skip(unit);
    const tr = document.querySelector('et-tr');
    expect(tr?.textContent).toBe('Too long to translate');
    expect(tr?.getAttribute('lang')).toBe('en');
  });

  it('marks run and flex units inline, block units not, and a dark host dark', async () => {
    const { units, renderer } = await setup(
      `<div>${LONG}<p>Inner block text.</p></div>` +
        `<div style="display:flex"><span>${LONG}</span><span>Second item</span></div>` +
        `<p>${LONG} block</p>`,
    );
    const run = units.find((unit) => unit.kind === 'run' && unit.skipped);
    const flex = units.find((unit) => (unit.root as HTMLElement).style?.display === 'flex');
    const block = units.find(
      (unit) => unit.kind === 'block' && unit.root.tagName === 'P' && unit.skipped,
    );
    if (!run || !flex || !block) throw new Error('missing units');
    await renderer.skip(run);
    await renderer.skip(flex);
    await renderer.skip(block);
    const trOf = (root: Element) => [...root.querySelectorAll('et-tr')].at(-1) as Element;
    expect(trOf(run.root).hasAttribute('data-et-inline')).toBe(true);
    expect(trOf(flex.root).hasAttribute('data-et-inline')).toBe(true);
    expect(trOf(block.root).hasAttribute('data-et-inline')).toBe(false);
    expect(trOf(block.root).hasAttribute('data-et-host')).toBe(false);
  });

  it('carries the dark host marker', async () => {
    document.body.style.backgroundColor = 'rgb(17, 17, 17)';
    try {
      const { units, renderer } = await setup(`<p>${LONG}</p>`);
      const [unit] = units;
      if (!unit) throw new Error('no unit');
      await renderer.skip(unit);
      expect(document.querySelector('et-tr')?.getAttribute('data-et-host')).toBe('dark');
    } finally {
      document.body.style.backgroundColor = '';
    }
  });

  it('is neither translated nor failed', async () => {
    const { units, renderer } = await setup(`<p>${LONG}</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.skip(unit);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    expect(renderer.has(unit)).toBe(false);
    expect(renderer.isFailed(unit)).toBe(false);
  });

  const trOnlyFixture = `<p>${LONG}</p><p>Ordinary paragraph text.</p>`;

  it('keeps the original visible in translation-only (skipped before the switch)', async () => {
    const { units, renderer } = await setup(trOnlyFixture);
    const long = units.find((unit) => unit.skipped);
    const normal = units.find((unit) => !unit.skipped);
    if (!long || !normal) throw new Error('missing units');
    expect(long.kind).toBe('block');
    expect(isFlexOrGridRoot(long.root)).toBe(false);
    await renderer.skip(long);
    await renderer.insert([{ unit: normal, translation: '普通段落' }]);
    await renderer.setMode('bilingual');
    await renderer.setMode('translation');
    expect(normal.root.hasAttribute('data-et-only')).toBe(true);
    expect(long.root.hasAttribute('data-et-only')).toBe(false);
    expect(document.querySelectorAll('et-tr[data-et-state="skipped"]')).toHaveLength(1);
  });

  it('keeps the original visible when it is skipped after the switch', async () => {
    const { units, renderer } = await setup(trOnlyFixture);
    const long = units.find((unit) => unit.skipped);
    const normal = units.find((unit) => !unit.skipped);
    if (!long || !normal) throw new Error('missing units');
    expect(long.kind).toBe('block');
    expect(isFlexOrGridRoot(long.root)).toBe(false);
    await renderer.setMode('translation');
    await renderer.skip(long);
    await renderer.insert([{ unit: normal, translation: '普通段落' }]);
    expect(normal.root.hasAttribute('data-et-only')).toBe(true);
    expect(long.root.hasAttribute('data-et-only')).toBe(false);
  });

  it('leaves no placeholder when the unit is dropped while the frame is pending', async () => {
    const { units, renderer, before } = await setup(`<p>${LONG}</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const writing = renderer.skip(unit);
    renderer.drop(unit);
    await writing;
    expect(document.body.innerHTML).toBe(before);
    expect(renderer.detached()).toEqual([]);
  });

  it('writes nothing when the block root left the page during the frame', async () => {
    const { units, renderer } = await setup(`<div id="gone"><p>${LONG}</p></div>`);
    const unit = units.find((item) => item.skipped);
    if (!unit) throw new Error('no unit');
    expect(unit.kind).toBe('block');
    const writing = renderer.skip(unit);
    unit.root.remove();
    expect(unit.root.isConnected).toBe(false);
    await writing;
    expect(document.querySelector('et-tr')).toBeNull();
    expect(renderer.detached()).toEqual([]);
  });

  it('writes nothing when the last node of a run left its parent during the frame', async () => {
    const { units, renderer } = await setup(`<div>${LONG}<p>Inner block text.</p></div>`);
    const run = units.find((unit) => unit.kind === 'run' && unit.skipped);
    if (!run) throw new Error('no run');
    const writing = renderer.skip(run);
    run.nodes[run.nodes.length - 1]?.parentNode?.removeChild(
      run.nodes[run.nodes.length - 1] as Node,
    );
    await writing;
    expect(document.querySelector('et-tr')).toBeNull();
    expect(renderer.detached()).toEqual([]);
  });

  it('does not animate in', async () => {
    const fades = stubFades();
    try {
      const { units, renderer } = await setup(`<p>${LONG}</p>`);
      const [unit] = units;
      if (!unit) throw new Error('no unit');
      await renderer.skip(unit);
      expect(fades.animations).toHaveLength(0);
    } finally {
      fades.restore();
    }
  });

  it('is removed on restore, and a skip whose frame comes after the restore writes nothing', async () => {
    const { units, renderer, before } = await setup(`<p>${LONG}</p><p>${LONG} second</p>`);
    const [first, second] = units;
    if (!first || !second) throw new Error('no units');
    await renderer.skip(first);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    const late = renderer.skip(second);
    await renderer.restoreAll();
    await late;
    expect(document.body.innerHTML).toBe(before);
  });

  it('is noticed when a framework removes it', async () => {
    const { units, renderer } = await setup(`<p>${LONG}</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.skip(unit);
    document.querySelector('et-tr')?.remove();
    expect(renderer.detached()).toEqual([unit]);
  });
});

describe('renderer: loading dot', () => {
  const dots = () => [...document.querySelectorAll('et-tr[data-et-state="loading"]')];

  it('shows a silent dot that carries no translation markers, and removes it on hide', async () => {
    const { units, renderer, before } = await setup('<p>Waiting for the translation.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.showLoading(unit);
    const [dot] = dots();
    expect(dots()).toHaveLength(1);
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
    expect(dot?.getAttribute('translate')).toBe('no');
    expect(dot?.getAttribute('lang')).toBe(uiLocale());
    expect(dot?.textContent).toBe('');
    expect(dot?.hasAttribute('data-et-s')).toBe(false);
    expect(dot?.hasAttribute('data-et-inline')).toBe(false);
    // Not a translation: the renderer does not know the unit as translated or failed.
    expect(renderer.has(unit)).toBe(false);
    expect(renderer.isFailed(unit)).toBe(false);
    expect(renderer.detached()).toEqual([]);
    // Same spot as a translation: last child of a block root.
    expect(unit.root.lastChild).toBe(dot);
    renderer.hideLoading(unit);
    expect(document.body.innerHTML).toBe(before);
  });

  it('sits where the translation would: after a run, inside a flex row text', async () => {
    const { units, renderer } = await setup(
      '<div>Intro words here<p>A paragraph.</p></div>' +
        '<div style="display:flex"><span>Mara Ellis</span><span>6 min read</span></div>',
    );
    const run = units.find((unit) => unit.kind === 'run');
    const flex = units.find((unit) => (unit.root as HTMLElement).style?.display === 'flex');
    if (!run || !flex) throw new Error('missing units');
    await renderer.showLoading(run);
    await renderer.showLoading(flex);
    expect(document.querySelector('div')?.childNodes[1]).toBe(
      document.querySelector('div > et-tr[data-et-state="loading"]'),
    );
    expect(document.querySelectorAll('span')[1]?.lastChild).toBe(dots()[1]);
  });

  it('is replaced by the translation in the same write, leaving one et-tr', async () => {
    const { units, renderer } = await setup('<p>Quick enough paragraph.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.showLoading(unit);
    const batches: MutationRecord[][] = [];
    const observer = new MutationObserver((records) => batches.push(records));
    observer.observe(unit.root, { childList: true });
    await renderer.insert([{ unit, translation: '够快的段落。' }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    observer.disconnect();
    // One write: the dot's removal and the translation's insertion arrive in the same batch.
    expect(batches).toHaveLength(1);
    expect(batches[0]?.flatMap((record) => [...record.removedNodes])).toHaveLength(1);
    expect(batches[0]?.flatMap((record) => [...record.addedNodes])).toHaveLength(1);
    expect(dots()).toHaveLength(0);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    expect(document.querySelector('et-tr')?.textContent).toBe('够快的段落。');
  });

  it('is replaced by the failure notice', async () => {
    const { units, renderer } = await setup('<p>Fails after waiting.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.showLoading(unit);
    await renderer.fail(unit, vi.fn(), 'x');
    expect(dots()).toHaveLength(0);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    expect(renderer.isFailed(unit)).toBe(true);
  });

  it('replaces a failure notice and leaves no record that detached() would misread', async () => {
    const { units, renderer } = await setup('<p>Retried paragraph text.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.fail(unit, vi.fn(), 'x');
    await renderer.showLoading(unit);
    expect(document.querySelector('et-tr[data-et-state="error"]')).toBeNull();
    expect(dots()).toHaveLength(1);
    expect(renderer.has(unit)).toBe(false);
    expect(renderer.isFailed(unit)).toBe(false);
    expect(renderer.detached()).toEqual([]);
  });

  it('never appears when the translation arrived before its frame', async () => {
    const { units, renderer } = await setup('<p>Result beat the dot here.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) added.push((node as Element).outerHTML ?? '');
      }
    });
    observer.observe(unit.root, { childList: true });
    const loading = renderer.showLoading(unit);
    await renderer.insert([{ unit, translation: '先到的译文。' }]);
    await loading;
    await Promise.resolve();
    observer.disconnect();
    expect(dots()).toHaveLength(0);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    expect(added.filter((html) => html.includes('data-et-state="loading"'))).toEqual([]);
  });

  it('never appears on a unit whose translation is written before the dot gets its frame', async () => {
    const { units, renderer } = await setup('<p>Insert was already waiting.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    // The insert read the page first; the dot is asked for after, but both wait for one frame.
    const inserting = renderer.insert([{ unit, translation: '已经在等的译文。' }]);
    const loading = renderer.showLoading(unit);
    await Promise.all([inserting, loading]);
    expect(dots()).toHaveLength(0);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    // Nor on a unit that is already translated.
    await renderer.showLoading(unit);
    expect(dots()).toHaveLength(0);
  });

  it('never appears when it was hidden or failed before its frame', async () => {
    const { units, renderer } = await setup('<p>Hidden before the frame.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const first = renderer.showLoading(unit);
    renderer.hideLoading(unit);
    await first;
    expect(dots()).toHaveLength(0);
    const second = renderer.showLoading(unit);
    await renderer.fail(unit, vi.fn(), 'x');
    await second;
    expect(dots()).toHaveLength(0);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
  });

  it('hideAllLoading removes every dot, also those no caller tracks any more', async () => {
    const { units, renderer, before } = await setup('<p>One.</p><p>Two paragraphs here.</p>');
    const [first, second] = units;
    if (!first || !second) throw new Error('missing units');
    await renderer.showLoading(first);
    await renderer.showLoading(second);
    expect(dots()).toHaveLength(2);
    renderer.hideAllLoading();
    expect(document.body.innerHTML).toBe(before);
  });

  it('fail on a disconnected root still clears the dot it had', async () => {
    const { units, renderer } = await setup('<div><p>Leaving paragraph.</p></div>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const parent = unit.root.parentElement as HTMLElement;
    await renderer.showLoading(unit);
    unit.root.remove();
    await renderer.fail(unit, vi.fn(), 'x');
    parent.append(unit.root);
    expect(dots()).toHaveLength(0);
  });

  it('is cleared by drop and by restoreAll, and not written after a restore began', async () => {
    const { units, renderer, before } = await setup('<p>One.</p><p>Two paragraphs here.</p>');
    const [first, second] = units;
    if (!first || !second) throw new Error('missing units');
    await renderer.showLoading(first);
    await renderer.showLoading(second);
    renderer.drop(first);
    expect(dots()).toHaveLength(1);
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
    const late = renderer.showLoading(first);
    await late;
    expect(document.body.innerHTML).toBe(before);
  });

  it('is not hidden by translation-only and not counted for it', async () => {
    const { units, renderer } = await setup('<p>Only mode paragraph.</p><p>Second one here.</p>');
    const [first, second] = units;
    if (!first || !second) throw new Error('missing units');
    await renderer.insert([{ unit: first, translation: '译文' }]);
    await renderer.showLoading(second);
    await renderer.setMode('translation');
    expect(second.root.hasAttribute('data-et-only')).toBe(false);
    expect(dots()).toHaveLength(1);
  });
});

describe('renderer: mode switches racing each other', () => {
  async function fading(markup: string) {
    const fades = stubFades();
    const t = await setup(markup);
    await t.renderer.insert(t.units.map((unit) => ({ unit, translation: '译文' })));
    // Whatever the insert animated is done: only the switch's own fades are counted.
    fades.release();
    fades.animations.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const inserted = document.body.innerHTML;
    return { ...t, fades, inserted };
  }

  it('ends on the last request when the mode is switched there and back during the fade', async () => {
    const { renderer, fades, inserted } = await fading('<p>Back and forth text.</p>');
    try {
      const first = renderer.setMode('translation');
      const second = renderer.setMode('bilingual');
      // One switch: every request during it gets the same Promise.
      expect(second).toBe(first);
      expect(fades.animations).toHaveLength(1);
      fades.release();
      await first;
      expect(renderer.mode).toBe('bilingual');
      // Already showing it: only the fade back in, no styles touched.
      expect(document.body.innerHTML).toBe(inserted);
      expect(fades.animations).toHaveLength(2);
    } finally {
      fades.restore();
    }
  });

  it('applies a repeated request once and restores the page exactly afterwards', async () => {
    const { renderer, fades, inserted } = await fading(
      '<p style="color: red;">Twice asked text.</p>',
    );
    try {
      const first = renderer.setMode('translation');
      const again = renderer.setMode('translation');
      expect(again).toBe(first);
      fades.release();
      await first;
      expect(renderer.mode).toBe('translation');
      expect(document.querySelector('p')?.hasAttribute('data-et-only')).toBe(true);
      const back = renderer.setMode('bilingual');
      fades.release();
      await back;
      // The pinned style was read once, from the page's own: nothing of ours is left.
      expect(document.body.innerHTML).toBe(inserted);
    } finally {
      fades.restore();
    }
  });

  it('does not read the pinned style again when a switch is asked back to the mode on screen', async () => {
    const { renderer, fades, inserted } = await fading(
      '<p style="color: red;">Already pinned text.</p>',
    );
    try {
      const into = renderer.setMode('translation');
      fades.release();
      await into;
      const reads = vi.spyOn(window, 'getComputedStyle');
      const away = renderer.setMode('bilingual');
      const back = renderer.setMode('translation');
      expect(back).toBe(away);
      fades.release();
      await away;
      expect(renderer.mode).toBe('translation');
      // Back where it was: only the fade in, the page's styles are not read again.
      expect(reads.mock.calls.some(([element]) => element === document.querySelector('p'))).toBe(
        false,
      );
      const out = renderer.setMode('bilingual');
      fades.release();
      await out;
      // Had the pinned style been read as the original, it would be left behind here.
      expect(document.body.innerHTML).toBe(inserted);
    } finally {
      fades.restore();
    }
  });

  it('applies a request made while the fade is running to translations inserted meanwhile', async () => {
    const { units, renderer, fades } = await fading(
      '<p>Early paragraph text.</p><p>Late paragraph text.</p>',
    );
    try {
      const [early, late] = units;
      if (!early || !late) throw new Error('no units');
      renderer.drop(late);
      const switching = renderer.setMode('translation');
      await renderer.insert([{ unit: late, translation: '后到' }]);
      fades.release();
      await switching;
      expect(
        [...document.querySelectorAll('p')].map((p) => p.hasAttribute('data-et-only')),
      ).toEqual([true, true]);
    } finally {
      fades.restore();
    }
  });
});

describe('renderer: writes racing a restore', () => {
  it('drops an insert still waiting for its frame when the restore begins', async () => {
    const { units, renderer, before } = await setup('<p>The best tools disappear.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const inflight = renderer.insert([{ unit, translation: '最好的工具会消失。' }]);
    await renderer.restoreAll();
    await inflight;
    expect(document.body.innerHTML).toBe(before);
  });

  it('drops a failure notice still waiting for its frame', async () => {
    const { units, renderer, before } = await setup('<p>Another paragraph of text.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const inflight = renderer.fail(unit, () => undefined, 'boom');
    await renderer.restoreAll();
    await inflight;
    expect(document.body.innerHTML).toBe(before);
  });

  it('drops an insert or failure notice whose unit was dropped while waiting for the frame', async () => {
    // known-issues #57-2: a rescan forgets the unit in the frame gap; nothing may land after.
    const { units, renderer, before } = await setup('<p>Alpha one.</p><p>Beta two.</p>');
    const [first, second] = units;
    if (!first || !second) throw new Error('no units');
    const inserting = renderer.insert([{ unit: first, translation: '甲' }]);
    const failing = renderer.fail(second, () => undefined);
    renderer.drop(first);
    renderer.drop(second);
    await Promise.all([inserting, failing]);
    expect(document.body.innerHTML).toBe(before);
    expect(renderer.has(first)).toBe(false);
    expect(renderer.isFailed(second)).toBe(false);
    expect(renderer.detached()).toEqual([]);
  });

  it('leaves one translation when the unit is forgotten and its successor inserted in the same frame', async () => {
    const { units, renderer } = await setup('<p>Alpha one.</p>');
    const [old] = units;
    if (!old) throw new Error('no unit');
    const stale = renderer.insert([{ unit: old, translation: '旧' }]);
    renderer.drop(old);
    const [successor] = await discoverUnits(document.body, { readStyle });
    if (!successor) throw new Error('no successor');
    await Promise.all([stale, renderer.insert([{ unit: successor, translation: '新' }])]);
    expect([...document.querySelectorAll('et-tr')].map((el) => el.textContent)).toEqual(['新']);
    expect(renderer.has(successor)).toBe(true);
  });

  it('writes both of two inserts of one unit waiting for the same frame, the later one last', async () => {
    // A set of "units in flight" would let the first write take the unit out and skip the second.
    const { units, renderer } = await setup('<p>Alpha one.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await Promise.all([
      renderer.insert([{ unit, translation: '一' }]),
      renderer.insert([{ unit, translation: '二' }]),
    ]);
    expect([...document.querySelectorAll('et-tr')].map((el) => el.textContent)).toEqual(['二']);
    expect(renderer.has(unit)).toBe(true);
  });

  it('writes an insert asked for again after a drop in the same frame, not the one before', async () => {
    const { units, renderer } = await setup('<p>Alpha one.</p>');
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const before = renderer.insert([{ unit, translation: '取消前' }]);
    renderer.drop(unit);
    const after = renderer.insert([{ unit, translation: '取消后' }]);
    await Promise.all([before, after]);
    expect([...document.querySelectorAll('et-tr')].map((el) => el.textContent)).toEqual(['取消后']);
  });

  it('never pins spacing after a restore began during a mode switch', async () => {
    const fades = stubFades();
    try {
      const { units, renderer, before } = await setup('<p>Pinned margins stay behind.</p>');
      const [unit] = units;
      if (!unit) throw new Error('no unit');
      await renderer.insert([{ unit, translation: '钉住的边距会留下来。' }]);
      fades.release();
      fades.animations.length = 0;
      const inflight = renderer.setMode('translation');
      // The switch is really in its fade, not finished before the restore began.
      expect(fades.animations).toHaveLength(1);
      const restoring = renderer.restoreAll();
      fades.release();
      await inflight;
      await restoring;
      expect(fades.animations[0]?.cancel).toHaveBeenCalled();
      expect(renderer.mode).toBe('bilingual');
      expect(document.body.innerHTML).toBe(before);
    } finally {
      fades.restore();
    }
  });
});

// docs/dom-contract.md: export tools read these markers from a DOM clone without CSS.
// A failing test here is a breaking change for them: update the contract and CHANGELOG.md.
describe('renderer: DOM contract', () => {
  it('marks block, inline, translation-only and failed translations as documented', async () => {
    const { units, renderer } = await setup(
      '<p>Block paragraph text.</p>' +
        '<div>Run text here<p>Inner block text.</p></div>' +
        '<div style="display:flex"><span>Flex item</span><span>Second item</span></div>' +
        '<p>Failed paragraph text.</p>',
    );
    const [block, run, flex, failed] = [
      units.find((unit) => unit.root.textContent === 'Block paragraph text.'),
      units.find((unit) => unit.kind === 'run'),
      units.find((unit) => (unit.root as HTMLElement).style?.display === 'flex'),
      units.find((unit) => unit.root.textContent === 'Failed paragraph text.'),
    ];
    if (!block || !run || !flex || !failed) throw new Error('missing units');
    await renderer.insert([
      { unit: block, translation: '块' },
      { unit: run, translation: '片段' },
      { unit: flex, translation: '弹性' },
    ]);
    await renderer.fail(failed, () => {}, 'x');
    const trOf = (root: Element) => [...root.querySelectorAll('et-tr')].at(-1) as Element;

    const blockTr = trOf(block.root);
    expect(blockTr.localName).toBe('et-tr');
    expect(blockTr.getAttribute('lang')).toBe('zh-CN');
    expect(blockTr.hasAttribute('data-et-inline')).toBe(false);
    expect(blockTr.hasAttribute('data-et-state')).toBe(false);
    expect(blockTr.textContent).toBe('块');
    expect(trOf(run.root).hasAttribute('data-et-inline')).toBe(true);
    expect(trOf(flex.root).hasAttribute('data-et-inline')).toBe(true);
    expect(trOf(failed.root).getAttribute('data-et-state')).toBe('error');

    // A loading dot is plugin UI too: a state, no translation markers, no text.
    await renderer.showLoading(failed);
    const dot = trOf(failed.root);
    expect(dot.getAttribute('data-et-state')).toBe('loading');
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(dot.hasAttribute('data-et-s')).toBe(false);
    expect(dot.hasAttribute('data-et-inline')).toBe(false);
    expect(dot.textContent).toBe('');
    await renderer.fail(failed, () => {}, 'x');

    await renderer.setMode('translation');
    // Only block units are hidden; runs, flex items and failures stay bilingual.
    expect(block.root.hasAttribute('data-et-only')).toBe(true);
    for (const unit of [run, flex, failed]) {
      expect(unit.root.hasAttribute('data-et-only')).toBe(false);
    }
  });

  it('marks a too-long placeholder as plugin UI in the interface language', async () => {
    const { units, renderer } = await setup(`<p>${LONG}</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    await renderer.skip(unit);
    const tr = document.querySelector('et-tr') as Element;
    expect(tr.getAttribute('data-et-state')).toBe('skipped');
    expect(tr.getAttribute('lang')).toBe(uiLocale());
    expect(tr.hasAttribute('data-et-inline')).toBe(false);
  });

  it('keeps the documented tag and attribute names for the plugin UI hosts', () => {
    expect([OWN_TAG, ISLE_TAG, SELECTION_TAG, PALETTE_TAG, PICK_TAG, REDO_TAG, OWN_ATTR]).toEqual([
      'ET-TR',
      'ET-ISLE',
      'ET-SELECTION',
      'ET-PALETTE',
      'ET-PICK',
      'ET-REDO',
      'data-et',
    ]);
  });
});

describe('renderer: a formula in a flex row', () => {
  it('puts the translation after the formula, not between the words and it', async () => {
    const { units, renderer } = await setup(
      `<h2 style="display:inline-flex">Solving ${FORMULAS.KaTeX}</h2>`,
    );
    await renderer.insert(units.map((unit) => ({ unit, translation: '求解 <t0/>' })));
    expect(document.querySelector('h2')?.lastElementChild?.tagName).toBe('ET-TR');
  });
});

describe('sweep: what the page copied of translated paragraphs', () => {
  async function translated(markup: string, mode: 'bilingual' | 'translation' = 'bilingual') {
    const { units, renderer } = await setup(markup);
    await renderer.setMode(mode);
    await renderer.insert(units.map((unit) => ({ unit, translation: '译文' })));
    return renderer;
  }

  it('takes out a copy, and leaves its own translations, notes and dots', async () => {
    const { units, renderer } = await setup('<p>One here.</p><p>Two here.</p><p>Three here.</p>');
    const [one, two, three] = units as [(typeof units)[0], (typeof units)[0], (typeof units)[0]];
    await renderer.insert([{ unit: one, translation: '一' }]);
    await renderer.fail(two, () => {});
    await renderer.showLoading(three);
    const before = document.body.innerHTML;
    const copy = document.body.cloneNode(true) as HTMLElement;
    const holder = document.createElement('div');
    holder.append(...copy.childNodes);
    document.body.append(holder);
    renderer.sweep(document.body);
    expect(holder.innerHTML).toBe('<p>One here.</p><p>Two here.</p><p>Three here.</p>');
    holder.remove();
    expect(document.body.innerHTML).toBe(before);
  });

  it('counts what it takes out as its own removal', async () => {
    const renderer = await translated('<p>One here.</p>');
    const stray = document.createElement('et-tr');
    document.body.append(stray);
    renderer.sweep(document.body);
    expect(stray.isConnected).toBe(false);
    expect(renderer.removedByUs(stray)).toBe(true);
  });

  it('takes the marks off a copy made in translation only, the root itself included', async () => {
    const renderer = await translated('<p style="color: red">One here.</p>', 'translation');
    const source = document.querySelector('p') as HTMLElement;
    const copy = source.cloneNode(true) as HTMLElement;
    copy.style.setProperty('line-height', '0', 'important');
    copy.setAttribute('data-et-unclamp', '');
    document.body.append(copy);
    renderer.sweep(copy);
    expect(copy.hasAttribute('data-et-only')).toBe(false);
    expect(copy.hasAttribute('data-et-unclamp')).toBe(false);
    expect(copy.style.lineHeight).toBe('');
    expect(copy.style.color).toBe('red');
    expect(copy.querySelector('et-tr')).toBeNull();
    renderer.sweep(document.body);
    expect(source.hasAttribute('data-et-only')).toBe(true);
    expect(source.querySelector('et-tr')).not.toBeNull();
  });

  it('gives a copy back the style its paragraph had before translation only', async () => {
    const renderer = await translated(
      '<p style="line-height: 28px; max-width: 80ch">One here.</p>',
      'translation',
    );
    const source = document.querySelector('p') as HTMLElement;
    const copy = source.cloneNode(true) as HTMLElement;
    document.body.append(copy);
    renderer.sweep(copy);
    expect(copy.getAttribute('style')).toBe('line-height: 28px; max-width: 80ch');
  });

  it('takes out a dot the page puts back after it was hidden', async () => {
    const { units, renderer } = await setup('<div>One here.<p>Two here.</p></div>');
    const box = document.querySelector('div') as HTMLElement;
    const run = units.find((unit) => unit.kind === 'run') as (typeof units)[0];
    await renderer.showLoading(run);
    const saved = [...box.childNodes];
    box.replaceChildren();
    renderer.hideLoading(run);
    box.replaceChildren(...saved);
    expect(document.querySelector('et-tr')).not.toBeNull();
    renderer.sweep(document.body);
    expect(document.querySelector('et-tr')).toBeNull();
  });

  it('takes off a mark the page writes back after the mode was switched', async () => {
    const renderer = await translated('<p>One here.</p>', 'translation');
    await renderer.setMode('bilingual');
    const source = document.querySelector('p') as HTMLElement;
    source.setAttribute('data-et-only', '');
    renderer.sweep(document.body);
    expect(source.hasAttribute('data-et-only')).toBe(false);
    expect(source.querySelector('et-tr')).not.toBeNull();
  });

  it('keeps a line height of the page’s own on a copy', async () => {
    const renderer = await translated('<p>One here.</p>', 'translation');
    const copy = (document.querySelector('p') as HTMLElement).cloneNode(true) as HTMLElement;
    copy.style.lineHeight = '28px';
    document.body.append(copy);
    renderer.sweep(copy);
    expect(copy.style.lineHeight).toBe('28px');
  });

  it('works on a form with a field named after a method', async () => {
    const renderer = await translated('<p>One here.</p>');
    document.body.insertAdjacentHTML(
      'beforeend',
      '<form><input name="matches"><et-tr>旧</et-tr></form>',
    );
    renderer.sweep(document.querySelector('form') as Element);
    expect(document.querySelector('form et-tr')).toBeNull();
  });
});

describe('renderer: a paragraph all in italics', () => {
  const I = 'style="font-style: italic"';
  const N = 'style="font-style: normal"';
  const LONG =
    'It is a truth universally acknowledged, that a single man must be in want of a wife. ';

  async function marked(markup: string, target?: LanguageCode, translation = '译文') {
    const { units, renderer, before } = await setup(markup, target);
    await renderer.insert(units.map((unit) => ({ unit, translation })));
    const all = [...document.querySelectorAll('et-tr')];
    expect(all.length).toBeGreaterThan(0);
    const result = all.map((el) => el.hasAttribute('data-et-upright'));
    await renderer.restoreAll();
    expect(document.body.innerHTML).toBe(before);
    return result;
  }

  it.each([
    ['set on the paragraph', `<p ${I}>For other uses, see the page.</p>`],
    ['oblique', '<p style="font-style: oblique 10deg">For other uses, see the page.</p>'],
    ['one element around all of it', `<p><em ${I}>The whole note is here.</em></p>`],
    ['several elements in a row', `<p><i ${I}>The first part,</i> <i ${I}>and the second.</i></p>`],
    ['punctuation outside', `<p>[<i ${I}>Copyright 1894 by the author</i>.]</p>`],
    ['an upright title in a long one', `<p><i ${I}>${LONG}<b ${N}>Emma</b></i></p>`],
    [
      'an upright page number',
      `<p><span style="position: absolute">12</span><i ${I}>${LONG}</i></p>`,
    ],
    [
      'upright words in an italic paragraph',
      `<p ${I}>Main article: <b ${N}>The Beatles in Hamburg</b></p>`,
    ],
    [
      'code left out of the count',
      `<p><i ${I}>Run it now:</i> <code>npm install --global</code></p>`,
    ],
  ])('marks the translation: %s', async (_, markup) => {
    expect(await marked(markup)).toEqual([true]);
    expect(await marked(markup, 'zh-TW')).toEqual([true]);
  });

  it.each([
    ['no italics', '<p>The best tools disappear.</p>'],
    ['a word in a sentence', `<p>The best tools <em ${I}>disappear</em> when used.</p>`],
    ['the first half', `<p><em ${I}>The first half is here,</em> the second one is not.</p>`],
    ['a title and its year', `<p><i ${I}>Abbey Road</i> (1969)</p>`],
  ])('leaves it alone: %s', async (_, markup) => {
    expect(await marked(markup)).toEqual([false]);
  });

  it('leaves it alone when the page does not tell its font style', async () => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      return new Proxy(style, {
        get: (_, name) => (name === 'fontStyle' ? '' : Reflect.get(style, name, style)),
      });
    });
    expect(await marked('<p>The best tools disappear.</p>')).toEqual([false]);
  });

  it.each(['en', 'ja', 'ko'] as const)('leaves a translation into %s alone', async (target) => {
    expect(await marked(`<p ${I}>Une note entière en italique.</p>`, target)).toEqual([false]);
  });

  it('goes by the paragraph around an inline run', async () => {
    const run = (style: string) =>
      `<div ${style}>A line of text here.<div>And a block.</div></div>`;
    expect(await marked(run(I))).toEqual([true, true]);
    expect(await marked(run(N))).toEqual([false, false]);
  });

  it('reads the page again for each translation, in either mode', async () => {
    const { units, renderer } = await setup(`<p ${I}>The whole note is here.</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const upright = () => document.querySelector('et-tr')?.hasAttribute('data-et-upright');
    await renderer.insert([{ unit, translation: '第一次' }]);
    expect(upright()).toBe(true);
    await renderer.setMode('translation');
    await renderer.insert([{ unit, translation: '第二次' }]);
    expect(document.querySelectorAll('et-tr')).toHaveLength(1);
    expect(upright()).toBe(true);
    (unit.root as HTMLElement).style.fontStyle = 'normal';
    await renderer.insert([{ unit, translation: '第三次' }]);
    expect(upright()).toBe(false);
  });

  it('does not mark the notes and the loading dot', async () => {
    const { units, renderer } = await setup(`<p ${I}>The whole note is here.</p>`);
    const [unit] = units;
    if (!unit) throw new Error('no unit');
    const upright = () => document.querySelector('et-tr')?.hasAttribute('data-et-upright');
    await renderer.showLoading(unit);
    expect(upright()).toBe(false);
    await renderer.fail(unit, () => {});
    expect(upright()).toBe(false);
    await renderer.skip(unit);
    expect(upright()).toBe(false);
  });
});
