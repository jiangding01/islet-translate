// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  editingHost,
  findTarget,
  hasRichContent,
  inspect,
  MAX_INPUT_LENGTH,
  normalize,
  readText,
  sameText,
} from './target';

const NBSP = String.fromCharCode(0xa0);
const ZWSP = String.fromCharCode(0x200b);
const BOM = String.fromCharCode(0xfeff);

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

/** Focuses the first match; a contenteditable is focused through its host. */
function focus(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`no ${selector}`);
  element.focus();
  return element;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('normalize and sameText', () => {
  it('drops zero-width characters, turns no-break spaces and CRLF into plain ones', () => {
    expect(normalize(`a${ZWSP}b${BOM}${NBSP}c\r\nd`)).toBe('ab c\nd');
  });

  it('compares without any whitespace', () => {
    expect(sameText('Hello  world\n', `Hello${NBSP}world`)).toBe(true);
    expect(sameText('Hello world', 'Hello there')).toBe(false);
  });
});

describe('inspect', () => {
  it('accepts a textarea and the prose input types, with their text', () => {
    mount(`<textarea>你好\r\n世界</textarea>
      <input type="text" value="a"><input type="search" value="b"><input value="c">`);
    expect(inspect(document.querySelector('textarea'))).toMatchObject({
      ok: true,
      kind: 'control',
      text: '你好\n世界',
    });
    for (const input of document.querySelectorAll('input')) {
      expect(inspect(input)).toMatchObject({ ok: true, kind: 'control' });
    }
  });

  it('refuses other inputs, disabled and read-only boxes, and non-editable elements', () => {
    mount(`<input type="number" value="1"><input type="checkbox">
      <input disabled value="x"><input readonly value="x"><textarea readonly>x</textarea>
      <input aria-disabled="true" value="x"><textarea aria-readonly="true">x</textarea>
      <div contenteditable="true" aria-readonly="true">x</div><p>x</p><button>x</button>`);
    for (const element of document.body.children) {
      expect(inspect(element)).toEqual({ ok: false, reason: 'noTarget' });
    }
    expect(inspect(null)).toEqual({ ok: false, reason: 'noTarget' });
  });

  it('refuses email, URL and phone boxes as skipped, not as no text box (M4-E2)', () => {
    mount(`<input type="email" value="a@example.com"><input type="url" value="https://a.b">
      <input type="tel" value="123">`);
    for (const input of document.querySelectorAll('input')) {
      expect(inspect(input)).toEqual({ ok: false, reason: 'excluded', anchor: input });
    }
  });

  it('refuses one-time code, payment card and numeric boxes (M4-E2)', () => {
    mount(`<input autocomplete="one-time-code" value="1"><input autocomplete="cc-number" value="1">
      <input autocomplete="shipping cc-name" value="a"><input autocomplete="SECTION-x CC-EXP" value="1">
      <textarea autocomplete="one-time-code">1</textarea>
      <input inputmode="numeric" value="1"><input inputmode="NUMERIC" value="1">
      <textarea inputmode="Numeric">1</textarea>
      <div contenteditable="true" inputmode="numeric">1</div>`);
    for (const element of document.body.children) {
      expect(inspect(element)).toMatchObject({ ok: false, reason: 'excluded' });
    }
  });

  it('refuses a password box that shows its text', () => {
    mount(`<input type="text" autocomplete="current-password" value="a">
      <input type="text" autocomplete="new-password" value="b">
      <input type="text" autocomplete="section-x New-Password" value="c">
      <input type="text" autocomplete="current-password webauthn" value="d">`);
    for (const element of document.body.children) {
      expect(inspect(element)).toEqual({ ok: false, reason: 'excluded', anchor: element });
    }
  });

  it('keeps boxes whose autocomplete or input mode is about prose', () => {
    mount(`<input autocomplete="name" value="a"><input autocomplete="off" value="b">
      <input autocomplete="shipping street-address" value="c"><input autocomplete="occ-x" value="d">
      <input type="search" inputmode="search" value="e"><textarea inputmode="text">f</textarea>`);
    for (const element of document.body.children) {
      expect(inspect(element)).toMatchObject({ ok: true });
    }
  });

  it('refuses password boxes and code editors under the box', () => {
    mount(`<input type="password" value="secret">
      <div class="cm-editor"><div class="cm-content" contenteditable="true">let a</div></div>
      <div class="CodeMirror"><textarea>x</textarea></div>
      <div class="monaco-editor"><textarea>x</textarea></div>
      <div class="ace_editor"><textarea>x</textarea></div>`);
    const password = document.querySelector('input');
    expect(inspect(password)).toEqual({ ok: false, reason: 'excluded', anchor: password });
    expect(inspect(document.querySelector('.cm-content'))).toMatchObject({ reason: 'excluded' });
    for (const area of document.querySelectorAll('textarea')) {
      expect(inspect(area)).toMatchObject({ ok: false, reason: 'excluded' });
    }
  });

  it('refuses a disabled password box as no target (the editable rule comes first)', () => {
    mount('<input type="password" disabled value="secret">');
    expect(inspect(document.querySelector('input'))).toEqual({ ok: false, reason: 'noTarget' });
  });

  it('refuses an empty or blank box, and a Slate placeholder counts as empty', () => {
    mount(`<textarea> \n </textarea><input value="">
      <div contenteditable="true"><span data-slate-placeholder="true">Write…</span></div>`);
    const [area, input, slate] = [...document.body.children];
    expect(inspect(area as Element)).toEqual({ ok: false, reason: 'empty', anchor: area });
    expect(inspect(input as Element)).toMatchObject({ reason: 'empty' });
    expect(inspect(slate as Element)).toMatchObject({ reason: 'empty' });
  });

  it(`allows ${MAX_INPUT_LENGTH} characters and refuses one more`, () => {
    mount('<textarea></textarea>');
    const area = document.querySelector('textarea') as HTMLTextAreaElement;
    area.value = 'a'.repeat(MAX_INPUT_LENGTH);
    expect(inspect(area)).toMatchObject({ ok: true });
    area.value += 'a';
    expect(inspect(area)).toEqual({ ok: false, reason: 'tooLong', anchor: area });
  });
});

describe('contenteditable', () => {
  it('takes the outermost editable host from a focused descendant', () => {
    mount(
      `<div id="outer" contenteditable="true"><p id="inner">Hello <b id="b">there</b></p></div>`,
    );
    const outer = document.getElementById('outer');
    expect(editingHost(document.getElementById('b') as Element)).toBe(outer);
    expect(inspect(document.getElementById('inner'))).toMatchObject({
      ok: true,
      kind: 'rich',
      element: outer,
    });
  });

  it('stops at a non-editable island inside', () => {
    mount('<div contenteditable="true"><span id="x" contenteditable="false">@me</span></div>');
    expect(editingHost(document.getElementById('x') as Element)).toBeUndefined();
  });

  it('reads the text, and tells rich content apart', () => {
    mount(`<div id="plain" contenteditable="true">Hello <b>bold</b></div>
      <div id="link" contenteditable="true">See <a href="https://example.com">this</a></div>
      <div id="quote" contenteditable="true">Hi<blockquote>old</blockquote></div>
      <div id="mention" contenteditable="true">Hi <span contenteditable="false">@me</span></div>`);
    const plain = document.getElementById('plain') as HTMLElement;
    expect(readText(plain)).toContain('Hello');
    expect(hasRichContent(plain)).toBe(false);
    for (const id of ['link', 'quote', 'mention']) {
      expect(hasRichContent(document.getElementById(id) as HTMLElement)).toBe(true);
    }
    // A native control never has any.
    mount('<textarea>a</textarea>');
    expect(hasRichContent(document.querySelector('textarea') as HTMLTextAreaElement)).toBe(false);
  });
});

describe('findTarget', () => {
  it('uses the focused element', () => {
    mount('<textarea id="a">Hello</textarea>');
    const area = focus('#a');
    expect(findTarget(document)).toMatchObject({ ok: true, element: area });
  });

  it('refuses the body as no target (shown at the top)', () => {
    mount('<p>Text</p>');
    (document.activeElement as HTMLElement | null)?.blur();
    expect(findTarget(document)).toEqual({ ok: false, reason: 'noTarget' });
  });

  it('refuses a focused iframe under it, and a menu opened in another frame', () => {
    mount('<textarea id="a">Hello</textarea>');
    // Not attached: happy-dom would try to load it. The top document's focus is the iframe.
    const frame = document.createElement('iframe');
    const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(frame);
    expect(findTarget(document)).toEqual({ ok: false, reason: 'frame', anchor: frame });
    active.mockRestore();
    focus('#a');
    expect(findTarget(document, 3)).toEqual({ ok: false, reason: 'frame', anchor: undefined });
    expect(findTarget(document, 0)).toMatchObject({ ok: true });
  });

  it('finds a box focused inside an open shadow root', () => {
    mount('<div id="host"></div>');
    const host = document.getElementById('host') as HTMLElement;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<textarea>Hello</textarea>';
    const area = root.querySelector('textarea') as HTMLTextAreaElement;
    area.focus();
    expect(findTarget(document)).toMatchObject({ ok: true, element: area });
  });
});
