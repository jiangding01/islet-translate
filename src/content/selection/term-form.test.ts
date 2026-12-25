// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { withUserMessage } from '@/lib/error-messages';
import { appError } from '@/lib/errors';
import { GLOSSARY_LIMITS, type GlossaryDraft } from '@/lib/glossary/types';
import { createTermForm, MAX_TERM_LENGTH, type TermFormOptions, termFormCopy } from './term-form';

const node: TermFormOptions['node'] = (tag, attrs = {}, ...children) => {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  element.append(...children);
  return element;
};

const refusal = (code: `config/${string}`) => withUserMessage(appError('config', code, 'x'));

function setup(source = 'harness') {
  const answers: { resolve(): void; reject(error: unknown): void }[] = [];
  let trusted = true;
  const options = {
    win: window,
    node,
    trusted: () => trusted,
    source,
    lang: 'zh-CN' as const,
    direction: node('span', { class: 'dir' }, 'English → 简体中文'),
    addTerm: vi.fn(
      (_entry: GlossaryDraft) =>
        new Promise<void>((resolve, reject) => {
          answers.push({ resolve, reject });
        }),
    ),
    openSettings: vi.fn(),
    onSaved: vi.fn(),
    onCancel: vi.fn(),
    onResize: vi.fn(),
    copy: termFormCopy(),
  };
  const form = createTermForm(options);
  const host = document.body.appendChild(document.createElement('div'));
  const root = host.attachShadow({ mode: 'open' });
  root.append(form.element);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
    root.querySelector(selector) as T;
  const [from, to] = [...root.querySelectorAll<HTMLInputElement>('.fi')] as [
    HTMLInputElement,
    HTMLInputElement,
  ];
  const [cancel, save] = [...root.querySelectorAll<HTMLElement>('.ff button')] as [
    HTMLElement,
    HTMLElement,
  ];
  const type = (field: HTMLInputElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
      key,
      code: key,
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  };
  return {
    ...options,
    form,
    root,
    $,
    from,
    to,
    check: $<HTMLInputElement>('[type="checkbox"]'),
    cancel,
    save,
    settings: () => $('.lk'),
    alert: () => root.querySelector('[role="alert"]'),
    answers,
    type,
    press,
    setTrusted: (value: boolean) => {
      trusted = value;
    },
    settle: () => vi.advanceTimersByTimeAsync(0),
  };
}

const off = (element: HTMLElement) => element.getAttribute('aria-disabled') === 'true';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  // The key guards (swallowKey) end by themselves.
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('fields', () => {
  it('starts with the source and an empty translation, each as long as the glossary takes', () => {
    const t = setup();
    expect(MAX_TERM_LENGTH).toBe(GLOSSARY_LIMITS.source);
    expect(MAX_TERM_LENGTH).toBe(GLOSSARY_LIMITS.target);
    expect(t.from.value).toBe('harness');
    expect(t.to.value).toBe('');
    expect(t.to.placeholder).toBe('留空则保持原样');
    for (const field of [t.from, t.to]) {
      expect(field.getAttribute('maxlength')).toBe('200');
      expect(field.getAttribute('autocomplete')).toBe('off');
      expect(field.getAttribute('spellcheck')).toBe('false');
    }
    expect(t.check.checked).toBe(false);
    t.form.focus();
    expect(t.root.activeElement).toBe(t.to);
  });

  it('names every field, and the form itself', () => {
    const t = setup();
    expect(t.$('#t').textContent).toBe('添加术语');
    expect(t.$(`label[for="${t.from.id}"]`).textContent).toBe('原文');
    expect(t.$(`label[for="${t.to.id}"]`).textContent).toBe('译文');
    expect(t.check.closest('label')?.textContent).toBe('区分大小写');
    expect(t.form.header.textContent).toContain('English → 简体中文');
  });

  it('cannot be saved without a source, and says nothing about it', async () => {
    const t = setup();
    expect(off(t.save)).toBe(false);
    t.type(t.from, '   ');
    expect(off(t.save)).toBe(true);
    t.from.dispatchEvent(new Event('blur'));
    t.save.click();
    t.press(t.to, 'Enter');
    await t.settle();
    expect(t.addTerm).not.toHaveBeenCalled();
    expect(t.alert()).toBeNull();
    // Never `disabled`: the focus would fall onto the page.
    expect((t.save as HTMLButtonElement).disabled).toBe(false);
    t.type(t.from, 'rig');
    expect(off(t.save)).toBe(false);
  });
});

describe('saving', () => {
  it('sends the four fields trimmed, for the language it was opened with', async () => {
    const t = setup();
    t.type(t.from, ' agent harness ');
    t.type(t.to, ' 运行框架 ');
    t.check.click();
    t.save.click();
    expect(t.addTerm.mock.calls).toEqual([
      [{ source: 'agent harness', target: '运行框架', lang: 'zh-CN', caseSensitive: true }],
    ]);
    expect(t.onSaved).not.toHaveBeenCalled();
    t.answers[0]?.resolve();
    await t.settle();
    expect(t.onSaved).toHaveBeenCalledOnce();
  });

  it('a term kept as it is has no language', () => {
    const t = setup();
    t.save.click();
    expect(t.addTerm).toHaveBeenCalledWith({
      source: 'harness',
      target: '',
      lang: '',
      caseSensitive: false,
    });
  });

  it('ignores everything while it saves, without letting go of the focus', () => {
    const t = setup();
    t.form.focus();
    t.press(t.to, 'Enter');
    expect(t.form.saving()).toBe(true);
    expect([t.from.readOnly, t.to.readOnly]).toEqual([true, true]);
    for (const control of [t.check, t.cancel, t.save]) {
      expect(off(control)).toBe(true);
      expect((control as HTMLButtonElement).disabled).toBe(false);
    }
    t.check.click();
    expect(t.check.checked).toBe(false);
    t.save.click();
    t.press(t.to, 'Enter');
    t.cancel.click();
    expect(t.addTerm).toHaveBeenCalledOnce();
    expect(t.onCancel).not.toHaveBeenCalled();
    expect(t.root.activeElement).toBe(t.to);
  });

  it('a refusal shows its words and keeps what was typed; a change takes the words away', async () => {
    const t = setup();
    t.type(t.to, '运行框架');
    t.from.focus();
    t.press(t.from, 'Enter');
    t.answers[0]?.reject(refusal('config/glossary-duplicate'));
    await t.settle();
    expect(t.form.saving()).toBe(false);
    expect(t.alert()?.textContent).toBe('已有相同原文的术语。去设置');
    expect(t.onResize).toHaveBeenCalledOnce();
    expect(t.root.activeElement).toBe(t.from);
    expect([t.from.value, t.to.value]).toEqual(['harness', '运行框架']);
    expect([t.from.readOnly, off(t.save), off(t.cancel), off(t.check)]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    t.type(t.from, 'rig');
    expect(t.alert()).toBeNull();
    expect(t.onResize).toHaveBeenCalledTimes(2);
    // And it can be saved again.
    t.press(t.from, 'Enter');
    t.answers[1]?.resolve();
    await t.settle();
    expect(t.onSaved).toHaveBeenCalledOnce();
  });

  it('a change of the checkbox takes the words away too', async () => {
    const t = setup();
    t.save.click();
    t.answers[0]?.reject(refusal('config/glossary-duplicate'));
    await t.settle();
    t.check.click();
    expect(t.alert()).toBeNull();
  });

  it.each([
    ['config/glossary-duplicate', true],
    ['config/glossary-limit', true],
    ['config/glossary-write-failed', false],
    ['config/glossary-newer-version', false],
  ] as const)('%s: the settings are offered = %s', async (code, offered) => {
    const t = setup();
    t.save.click();
    const error = refusal(code);
    t.answers[0]?.reject(error);
    await t.settle();
    expect(t.alert()?.textContent).toContain(error.userMessage);
    expect(!!t.settings()).toBe(offered);
    if (!offered) return;
    t.settings().click();
    expect(t.openSettings).toHaveBeenCalledOnce();
    expect(t.alert()).not.toBeNull();
  });

  it('with the extension reloaded, says to reload the page in words read beforehand', async () => {
    const t = setup();
    vi.spyOn(fakeBrowser.i18n, 'getMessage').mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });
    t.save.click();
    t.answers[0]?.reject(new Error('Extension context invalidated.'));
    await t.settle();
    expect(t.alert()?.textContent).toMatch(/刷新网页/);
    expect(t.settings()).toBeNull();
  });

  it('the settings button leaves with the words but not with the focus', async () => {
    const t = setup();
    t.save.click();
    t.answers[0]?.reject(refusal('config/glossary-duplicate'));
    await t.settle();
    t.settings().focus();
    t.save.click();
    t.answers[1]?.reject(refusal('config/glossary-write-failed'));
    await t.settle();
    expect(t.settings()).toBeNull();
    expect(t.root.activeElement).toBe(t.to);
  });

  it('drops an answer that comes after the form is gone', async () => {
    for (const late of ['resolve', 'reject'] as const) {
      const t = setup();
      t.save.click();
      t.form.end();
      t.answers[0]?.[late](refusal('config/glossary-duplicate'));
      await t.settle();
      expect(t.onSaved).not.toHaveBeenCalled();
      expect(t.alert()).toBeNull();
    }
  });
});

describe('keys', () => {
  it('Enter saves from the fields, the checkbox and Save', () => {
    for (const pick of ['from', 'to', 'check', 'save'] as const) {
      const t = setup();
      expect(t.press(t[pick], 'Enter').defaultPrevented).toBe(true);
      expect(t.addTerm).toHaveBeenCalledOnce();
    }
  });

  it('Enter on Cancel and on Open Settings does what they say', async () => {
    const t = setup();
    t.save.click();
    t.answers[0]?.reject(refusal('config/glossary-duplicate'));
    await t.settle();
    t.press(t.settings(), 'Enter');
    expect(t.openSettings).toHaveBeenCalledOnce();
    t.press(t.cancel, 'Enter');
    expect(t.onCancel).toHaveBeenCalledOnce();
    expect(t.addTerm).toHaveBeenCalledOnce();
  });

  it('Enter that confirms an input method’s word, or is still held after it, saves nothing', () => {
    const t = setup();
    expect(t.press(t.to, 'Enter', { isComposing: true }).defaultPrevented).toBe(false);
    expect(t.press(t.to, 'Enter', { keyCode: 229 }).defaultPrevented).toBe(false);
    expect(t.press(t.to, 'Enter', { repeat: true }).defaultPrevented).toBe(true);
    expect(t.addTerm).not.toHaveBeenCalled();
  });

  it('keeps the rest of that Enter from the page, where the focus is by then', () => {
    const t = setup();
    const seen: string[] = [];
    const link = document.body.appendChild(document.createElement('a'));
    for (const type of ['keydown', 'keyup'] as const) {
      link.addEventListener(type, (event) => seen.push(`${type} ${event.key}`));
    }
    t.press(t.to, 'Enter');
    t.press(link, 'Enter', { repeat: true });
    link.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, composed: true }),
    );
    expect(seen).toEqual([]);
  });

  it('Tab goes round: from Save to the source, and back', () => {
    const t = setup();
    t.save.focus();
    expect(t.press(t.save, 'Tab').defaultPrevented).toBe(true);
    expect(t.root.activeElement).toBe(t.from);
    expect(t.press(t.from, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(t.root.activeElement).toBe(t.save);
    // The browser's own order in between.
    expect(t.press(t.from, 'Tab').defaultPrevented).toBe(false);
    expect(t.press(t.save, 'Tab', { shiftKey: true }).defaultPrevented).toBe(false);
  });

  it('Tab order: source, translation, checkbox, settings, Cancel, Save', async () => {
    const t = setup();
    t.save.click();
    t.answers[0]?.reject(refusal('config/glossary-duplicate'));
    await t.settle();
    expect([...t.root.querySelectorAll('input,button')]).toEqual([
      t.from,
      t.to,
      t.check,
      t.settings(),
      t.cancel,
      t.save,
    ]);
    expect(t.root.querySelector('[tabindex]')).toBeNull();
  });

  it('obeys the user only', () => {
    const t = setup();
    t.setTrusted(false);
    t.save.click();
    t.cancel.click();
    t.press(t.to, 'Enter');
    expect(t.addTerm).not.toHaveBeenCalled();
    expect(t.onCancel).not.toHaveBeenCalled();
  });
});
