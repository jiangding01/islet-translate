// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PALETTE_TAG } from './dom-rules';
import { createHost } from './host';

describe('createHost', () => {
  it('makes an element of the page’s document with a closed root', () => {
    const { element, shadow } = createHost(document, PALETTE_TAG);
    expect(element.ownerDocument).toBe(document);
    expect(element.nodeName).toBe(PALETTE_TAG);
    expect(element.isConnected).toBe(false);
    expect(shadow.mode).toBe('closed');
    expect(shadow.host).toBe(element);
    expect(element.shadowRoot).toBeNull();
  });

  it('opens the root when a test asks for it', () => {
    const { element, shadow } = createHost(document, PALETTE_TAG, 'open');
    expect(element.shadowRoot).toBe(shadow);
  });

  // A page that defined the name can read a root attached to a plain `createElement('et-…')`.
  it('is the only way to a shadow root, plain DIV hosts aside', () => {
    const root = join(process.cwd(), 'src');
    const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/(\.test|test-utils)\.tsx?$/.test(file))
      // The API key store: it makes no elements, and tools are kept from reading it.
      .filter((file) => file !== join('lib', 'translate', 'secrets.ts'))
      .map((file) => ({ file, code: readFileSync(join(root, file), 'utf8') }))
      .filter(({ code }) => code.includes('attachShadow'));
    expect(users.map(({ file }) => file).sort()).toEqual([
      join('content', 'captions', 'layer.ts'),
      join('content', 'captions', 'panel.ts'),
      join('content', 'host.ts'),
      join('content', 'input', 'bubble.ts'),
    ]);
    for (const { file, code } of users) expect(code, file).not.toMatch(/createElement\(['"`]et-/);
  });
});
