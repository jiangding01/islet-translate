// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Unit } from './discover';
import { segment } from './segment';
import { hasRoomBelow } from './single-line';
import { fakeLayout } from './test-utils';

let undo: () => void;
beforeEach(() => {
  undo = fakeLayout();
});
afterEach(() => undo());

const ONE_LINE = 'white-space:nowrap;text-overflow:ellipsis;overflow:hidden';
const TEXT = 'How we review code';

/** `#t` in `markup` as a unit; `{t}` stands for a title pinned to one line. */
function room(markup: string, kind: Unit['kind'] = 'block'): boolean {
  document.body.innerHTML = markup.replace('{t}', `<div id="t" style="${ONE_LINE}">${TEXT}</div>`);
  const root = document.querySelector('#t') as Element;
  const nodes = [...root.childNodes];
  return hasRoomBelow({ kind, root, nodes, seg: segment(nodes) }, window);
}
const title = (style: string, text = TEXT, tag = 'div') =>
  `<${tag} id="t" style="${ONE_LINE};${style}">${text}</${tag}>`;
/** `inner` inside `count` plain blocks. */
const nest = (inner: string, count: number) =>
  '<div>'.repeat(count) + inner + '</div>'.repeat(count);

describe('hasRoomBelow: the form of the unit', () => {
  it('lets a title on a line of its own through', () => {
    expect(room('{t}')).toBe(true);
    expect(room(`<ul><li><a id="t" style="display:block;${ONE_LINE}">${TEXT}</a></li></ul>`)).toBe(
      true,
    );
  });

  it.each([
    ['a flex box', 'display:flex'],
    ['a grid', 'display:inline-grid'],
    ['a box in a line of text', 'display:inline-block'],
    ['preformatted text', 'white-space:pre'],
    ['no ellipsis', 'text-overflow:clip'],
  ])('not %s', (_name, style) => {
    expect(room(title(style))).toBe(false);
  });

  it('not a title cut to a few characters, unless it is that short', () => {
    const wide = (width: number, text: number) =>
      `<div id="t" data-box="0,0,${width},20" data-text-width="${text}" style="${ONE_LINE}">${TEXT}</div>`;
    expect(room(wide(12, 140))).toBe(false);
    expect(room(wide(0, 140))).toBe(false);
    expect(room(wide(79, 140))).toBe(false);
    expect(room(wide(80, 140))).toBe(true);
    expect(room(wide(32, 32))).toBe(true);
  });

  it('not a run', () => {
    expect(room('{t}', 'run')).toBe(false);
  });

  it('not without the Typed OM to read heights from', () => {
    Object.defineProperty(HTMLElement.prototype, 'computedStyleMap', {
      configurable: true,
      value: undefined,
    });
    expect(room('{t}')).toBe(false);
  });
});

describe('hasRoomBelow: reads like a title', () => {
  it.each([
    ['Start a session', true],
    ['└Start a session', true],
    ['Log in', false],
    ['Updated Nov 19', false],
    ['DEC 9 - 28', false],
    ['org/model-7B', false],
    ['五个汉字吧', true],
    ['四个汉字', false],
    ['iPhone 17 发布会', true],
    ['Claude 发布', false],
    ['새로운 기능 소개', true],
    ['メニュー', false],
    ['ユーザーガイド', true],
  ])('%s: %s', (text, expected) => {
    expect(room(title('', text))).toBe(expected);
  });

  it.each([
    ['Project Structure', true],
    ['Installation', true],
    ['概述', true],
    ['परिचय', true],
    ['org/model-7B', false],
    ['v2', false],
  ])('a heading may be shorter: %s: %s', (text, expected) => {
    expect(room(title('', text, 'h3'))).toBe(expected);
    expect(room(`<h2>${title('', text, 'div')}</h2>`)).toBe(expected);
  });

  it('counts the words, not the tags they are in', () => {
    expect(room(title('', '<a href="/x">Log</a> <b>in</b>'))).toBe(false);
  });
});

describe('hasRoomBelow: can grow', () => {
  it.each([
    ['a set height', 'height:32px', false],
    ['a set maximum', 'max-height:32px', false],
    ['a closed panel', 'height:0px', true],
    ['a panel closed by its maximum', 'max-height:0px', false],
    ['a percentage', 'height:100%', true],
    ['a computed percentage', 'height:calc(100% - 10px)', true],
    ['a keyword', 'height:fit-content', true],
    ['an absolute position', 'position:absolute', false],
    ['a fixed position', 'position:fixed', false],
    ['a sticky position', 'position:sticky', true],
  ])('%s, on the title and around it', (_name, style, expected) => {
    expect(room(title(style))).toBe(expected);
    expect(room(`<div style="${style}">{t}</div>`)).toBe(expected);
  });

  it('looks for a set height on four levels, for a position on six', () => {
    expect(room(`<div style="height:32px">${nest('{t}', 2)}</div>`)).toBe(false);
    expect(room(`<div style="height:32px">${nest('{t}', 3)}</div>`)).toBe(true);
    expect(room(`<div style="position:absolute">${nest('{t}', 4)}</div>`)).toBe(false);
    expect(room(`<div style="position:absolute">${nest('{t}', 5)}</div>`)).toBe(true);
  });

  it('passes over an element without a box', () => {
    expect(room('<div style="display:contents;height:32px">{t}</div>')).toBe(true);
    expect(room('<div style="height:32px"><div style="display:contents">{t}</div></div>')).toBe(
      false,
    );
  });

  it('stops at a scroller with room, not at a low strip', () => {
    const scroller = (height: number, style = '') =>
      `<div data-box="0,0,300,${height}" style="overflow-y:auto;height:${height}px;${style}">{t}</div>`;
    expect(room(scroller(60))).toBe(true);
    expect(room(scroller(59))).toBe(false);
    // A drawer: the scroller itself is taken out of the flow.
    expect(room(scroller(400, 'position:fixed'))).toBe(true);
    // The strip takes its height from what is around it.
    expect(
      room(
        '<div style="height:48px"><div data-box="0,0,300,48" style="overflow-y:auto;height:100%">{t}</div></div>',
      ),
    ).toBe(false);
    // `overflow: hidden` on the title itself does not make it one.
    expect(room(`<div style="height:32px">${title('overflow-y:auto')}</div>`)).toBe(false);
  });

  it('takes a scroller by its style, and never looks at the body', () => {
    expect(
      room('<div data-box="0,0,300,400" style="overflow-y:scroll;height:400px">{t}</div>'),
    ).toBe(true);
    // A page locked behind a dialog.
    document.body.style.position = 'fixed';
    try {
      expect(room('{t}')).toBe(true);
    } finally {
      document.body.removeAttribute('style');
    }
  });

  it('does not take a height being animated for a set one', () => {
    const panel = (moving: string) =>
      `<div style="height:28px" data-moving="${moving}"><p>{t}</p></div>`;
    expect(room(panel('height'))).toBe(true);
    expect(room(panel('opacity'))).toBe(false);
    // Over, but kept by its fill mode.
    expect(room(panel('height" data-moved="'))).toBe(false);
    // Opens to so many pixels: a translation would push the last titles out.
    expect(room('<div style="max-height:28px" data-moving="maxHeight"><p>{t}</p></div>')).toBe(
      false,
    );
  });
});

describe('hasRoomBelow: leads its row', () => {
  const row = (rest: string, style = 'display:flex', width = 60) =>
    `<div style="${style}"><div id="t" data-box="0,0,${width},20" style="${ONE_LINE}">${TEXT}</div>${rest}</div>`;
  const beside = (width: number, text = 'Dec 21', top = 0) =>
    `<span data-box="100,${top},${width},20">${text}</span>`;

  it('beside a date and an icon, however short', () => {
    expect(room(row(beside(50) + beside(40)))).toBe(true);
    expect(room(row('<svg data-box="0,0,300,20"></svg>'))).toBe(true);
    expect(room(row(beside(60)))).toBe(true);
  });

  it('not beside a wider text', () => {
    expect(room(row(beside(61)))).toBe(false);
    expect(room(row(beside(61), 'display:grid;grid-template-columns:[a] 100px [b] 200px'))).toBe(
      false,
    );
  });

  it('not beside a wider text past a spacer or a raised tag', () => {
    const wide = beside(400);
    expect(room(row(`<i data-box="60,0,40,0"></i>${wide}`))).toBe(false);
    expect(room(row(`${beside(30, 'NEW', -20)}${wide}`))).toBe(false);
  });

  it('not as one of many details, or beside loose text', () => {
    expect(room(row(beside(20) + beside(20) + beside(20)))).toBe(false);
    expect(room(row(' · 12k'))).toBe(false);
  });

  it('not in a tag', () => {
    expect(room(row('', 'display:inline-flex'))).toBe(false);
    expect(room(row('', 'display:inline-block'))).toBe(false);
  });

  it('whatever is above or below it', () => {
    const wide = beside(300);
    expect(room(row(wide, 'display:flex;flex-direction:column'))).toBe(true);
    expect(room(row(wide, 'display:block'))).toBe(true);
    expect(room(row(wide, 'display:grid;grid-template-columns:300px'))).toBe(true);
    const below = Array.from({ length: 9 }, (_, index) => beside(300, 'Post', 20 * (index + 1)));
    expect(room(row(below.join(''), 'display:grid;grid-template-columns:100px 100px'))).toBe(true);
  });

  it('whatever is on the line above it', () => {
    const grid = '<div style="display:grid;grid-template-columns:100px 100px">';
    const markup = `${grid}${beside(300, 'Post', -20)}{t}</div>`;
    expect(room(markup)).toBe(true);
    expect(room(markup.replace('100,-20', '100,0'))).toBe(false);
  });

  it('whatever is hidden beside it', () => {
    // Text for screen readers only.
    const unseen = '<span data-box="100,5,1,1">Copied to the clipboard</span>';
    expect(room(row(unseen.repeat(3)))).toBe(true);
  });
});
