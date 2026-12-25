// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Field } from './target';
import {
  expectedText,
  type WriteEnv,
  type WriteStep,
  type WriteVia,
  writeBack,
  writeText,
} from './write';

// happy-dom has no reliable execCommand, targetRanges or DataTransfer: the ways of writing are
// faked here, each as what it does to the box. The real ones run in the e2e tests.

type Effect = (field: Field, text: string) => void;

const setValue: Effect = (field, text) => {
  if ('value' in field) (field as HTMLTextAreaElement).value = text;
  else field.textContent = text;
};
const nothing: Effect = () => {};
/** Writes only the first half, as `maxlength` or an editor's own handling might. */
const half: Effect = (field, text) => setValue(field, text.slice(0, Math.ceil(text.length / 2)));

function fakeEnv(...effects: [WriteVia, Effect][]) {
  const ran: WriteVia[] = [];
  const env: WriteEnv = {
    steps: (field, _rich, text): WriteStep[] =>
      effects.map(([via, effect]) => ({
        via,
        run: () => {
          ran.push(via);
          effect(field, text);
        },
      })),
    settle: vi.fn(async () => {}),
    undo: vi.fn(),
    setValue: vi.fn(),
  };
  return { env, ran };
}

function textarea(value: string): HTMLTextAreaElement {
  document.body.innerHTML = '<textarea></textarea>';
  const area = document.querySelector('textarea') as HTMLTextAreaElement;
  area.value = value;
  return area;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('writeText', () => {
  it('stops at the first way that works', async () => {
    const area = textarea('你好');
    const { env, ran } = fakeEnv(['exec', setValue], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello', env)).toEqual({ status: 'done', via: 'exec' });
    expect(ran).toEqual(['exec']);
    expect(area.value).toBe('Hello');
  });

  it('tries the next way when one did nothing at all', async () => {
    const area = textarea('你好');
    const { env, ran } = fakeEnv(['exec', nothing], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello', env)).toEqual({ status: 'done', via: 'setter' });
    expect(ran).toEqual(['exec', 'setter']);
  });

  it('stops at once when a way changed the box into something else, never writing twice', async () => {
    const area = textarea('你好世界');
    const { env, ran } = fakeEnv(['exec', half], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello world', env)).toEqual({
      status: 'partial',
      via: 'exec',
      after: 'Hello ',
    });
    expect(ran).toEqual(['exec']);
    expect(area.value).toBe('Hello ');
  });

  it('reports rejected when no way changed anything', async () => {
    const area = textarea('你好');
    const { env, ran } = fakeEnv(['exec', nothing], ['setter', nothing]);
    expect(await writeText(area, false, 'Hello', env)).toEqual({ status: 'rejected' });
    expect(ran).toEqual(['exec', 'setter']);
    expect(area.value).toBe('你好');
  });

  it('a box that became read-only: no way runs, nor the next one (G3)', async () => {
    const locked = textarea('你好');
    locked.readOnly = true;
    const first = fakeEnv(['exec', setValue], ['setter', setValue]);
    expect(await writeText(locked, false, 'Hello', first.env)).toEqual({ status: 'rejected' });
    expect(first.ran).toEqual([]);

    const area = textarea('你好');
    const locks: Effect = (field) => {
      (field as HTMLTextAreaElement).readOnly = true;
    };
    const { env, ran } = fakeEnv(['exec', locks], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello', env)).toEqual({ status: 'rejected' });
    expect(ran).toEqual(['exec']);
    expect(area.value).toBe('你好');
  });

  it('nor does a way still waiting for the editor when the box locks', async () => {
    document.body.innerHTML = '<div contenteditable="true">你好</div>';
    const host = document.querySelector('div') as HTMLElement;
    const { env } = fakeEnv();
    let wrote = false;
    env.steps = () => [
      {
        via: 'exec',
        run: async (alive) => {
          host.setAttribute('aria-readonly', 'true');
          await Promise.resolve();
          wrote = alive();
        },
      },
    ];
    expect(await writeText(host, true, 'Hello', env)).toEqual({ status: 'rejected' });
    expect(wrote).toBe(false);
  });

  it('cancelled and read-only: cancelled, so nothing is said', async () => {
    const area = textarea('你好');
    area.readOnly = true;
    const { env } = fakeEnv(['exec', setValue]);
    expect(await writeText(area, false, 'Hello', env, () => false)).toEqual({
      status: 'cancelled',
    });
  });

  it('cancelled before the next way: nothing more runs', async () => {
    const area = textarea('你好');
    let alive = true;
    const cancels: Effect = () => {
      alive = false;
    };
    const { env, ran } = fakeEnv(['exec', cancels], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello', env, () => alive)).toEqual({
      status: 'cancelled',
    });
    expect(ran).toEqual(['exec']);
    expect(area.value).toBe('你好');
  });

  it('cancelled after a way changed the box: the change is still judged', async () => {
    const area = textarea('你好世界');
    let alive = true;
    const writesThenCancels: Effect = (field, text) => {
      setValue(field, text);
      alive = false;
    };
    const { env } = fakeEnv(['exec', writesThenCancels], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello', env, () => alive)).toEqual({
      status: 'done',
      via: 'exec',
    });
    const halfThenCancels: Effect = (field, text) => {
      half(field, text);
      alive = false;
    };
    alive = true;
    const other = fakeEnv(['exec', halfThenCancels], ['setter', setValue]);
    expect(
      await writeText(textarea('你好世界'), false, 'Hello world', other.env, () => alive),
    ).toEqual({ status: 'partial', via: 'exec', after: 'Hello ' });
    expect(other.ran).toEqual(['exec']);
  });

  it('cancelled while the last way ran, changing nothing: cancelled, not rejected', async () => {
    const area = textarea('你好');
    let alive = true;
    const cancels: Effect = () => {
      alive = false;
    };
    const { env, ran } = fakeEnv(['exec', nothing], ['setter', cancels]);
    expect(await writeText(area, false, 'Hello', env, () => alive)).toEqual({
      status: 'cancelled',
    });
    expect(ran).toEqual(['exec', 'setter']);
  });

  it('a half write carries what the box read right after the way wrote', async () => {
    const area = textarea('你好世界');
    const { env } = fakeEnv(['exec', half]);
    // Someone types while the way is showing: the reading before that is kept.
    env.settle = vi.fn(async (field) => {
      (field as HTMLTextAreaElement).value += '!';
    });
    expect(await writeText(area, false, 'Hello world', env)).toEqual({
      status: 'partial',
      via: 'exec',
      after: 'Hello ',
    });
  });

  it('judges a way that threw by what the box reads', async () => {
    const area = textarea('你好');
    const throws: Effect = () => {
      throw new Error('execCommand refused');
    };
    const { env, ran } = fakeEnv(['exec', throws], ['setter', setValue]);
    expect(await writeText(area, false, 'Hello', env)).toEqual({ status: 'done', via: 'setter' });
    expect(ran).toEqual(['exec', 'setter']);
  });

  it('ignores whitespace differences when reading back', async () => {
    const area = textarea('你好');
    const spaced: Effect = (field, text) => setValue(field, `  ${text.replace(' ', '\n')}\n`);
    const { env } = fakeEnv(['exec', spaced]);
    expect(await writeText(area, false, 'Hello world', env)).toEqual({
      status: 'done',
      via: 'exec',
    });
  });

  it('waits for each way to show before judging it', async () => {
    const area = textarea('你好');
    const { env } = fakeEnv(['exec', nothing], ['setter', nothing]);
    await writeText(area, false, 'Hello', env);
    expect(env.settle).toHaveBeenCalledTimes(2);
  });

  it('writes a one-line input without line breaks', async () => {
    document.body.innerHTML = '<input type="text">';
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = '第一行';
    const seen: string[] = [];
    const record: Effect = (field, text) => {
      seen.push(text);
      setValue(field, text);
    };
    const { env } = fakeEnv(['exec', record]);
    expect(await writeText(input, false, 'One\ntwo\r\nthree', env)).toMatchObject({
      status: 'done',
    });
    expect(seen).toEqual(['One two three']);
    expect(expectedText(textarea('x'), 'a\nb')).toBe('a\nb');
  });
});

describe('writeBack', () => {
  it('never writes into a host with links, images, mentions, quotes or tables', async () => {
    for (const inner of [
      'See <a href="https://example.com">this</a>',
      'Look <img alt="">',
      'Hi <span contenteditable="false">@me</span>',
      'Re<blockquote>old mail</blockquote>',
      '<table><tr><td>1</td></tr></table>',
    ]) {
      document.body.innerHTML = `<div contenteditable="true">${inner}</div>`;
      const host = document.querySelector('div') as HTMLElement;
      const { env, ran } = fakeEnv(['exec', setValue]);
      expect(await writeBack(host, true, 'Hello', env)).toEqual({ status: 'rich' });
      expect(ran).toEqual([]);
    }
  });

  it('writes a plain host, bold and italics included (they are lost)', async () => {
    document.body.innerHTML = '<div contenteditable="true">你好<b>世界</b></div>';
    const host = document.querySelector('div') as HTMLElement;
    const { env } = fakeEnv(['exec', setValue], ['beforeinput', setValue]);
    expect(await writeBack(host, true, 'Hello world', env)).toEqual({
      status: 'done',
      via: 'exec',
    });
    expect(host.textContent).toBe('Hello world');
  });
});
