import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { type Harness, launch, trackTests, waitFor } from './harness';
import { type Ok, type PageState, prepare } from './support';

// docs/plans/repo-file-names.md: the names in a repository's file list stay as they are. The
// skips for GitHub's changed lines go by the host name, which this local page cannot have:
// they are covered in dom-rules.test.ts and session.test.ts.

let h: Harness;
trackTests(() => h);

beforeAll(async () => {
  h = await launch({ ui: 'en' });
});

beforeEach(async () => {
  await prepare(h, { clearCache: true });
  h.mockGoogle();
});

afterAll(() => h?.close());

it('translates the commit messages and the readme of a repository, not its file names', async () => {
  const row = (kind: string, name: string, message: string) =>
    `<tr><td class="name"><a href="/a/b/${kind}/main/${name}">${name}</a></td><td class="message"><a href="/a/b/commit/1">${message}</a></td></tr>`;
  const latest =
    '<div class="latest"><div><a href="https://github.com/a/b/commits?author=claude">claude</a></div><div><a href="/a/b/commit/034c7fc">034c7fc</a></div></div>';
  const page = `${latest}<table>${row('tree', '.claude', 'Share the settings')}${row('tree', 'docs', 'Explain the setup')}${row('blob', 'LICENSE', 'Add a license')}</table><article><p>Read the <a href="/a/b/tree/main/docs">docs</a> first.</p></article>`;
  await h.openPage('e2e-article.html');
  await h.evaluate(`document.body.innerHTML = ${JSON.stringify(page)}; 1`);

  await h.tell('page.toggle');
  await waitFor(async () => (await h.tell<Ok<PageState>>('page.getState')).data.translated === 4, {
    message: 'the messages and the readme to be translated',
  });

  const count = (selector: string) =>
    h.evaluate<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  expect(await count('.message et-tr')).toBe(3);
  expect(await count('article et-tr')).toBe(1);
  expect(await count('.name et-tr')).toBe(0);
  expect(await count('.latest et-tr')).toBe(0);
  const sent = h.google.texts.map((text) => text.replace(/<[^>]*>/g, ''));
  expect(sent).toHaveLength(4);
  for (const name of ['.claude', 'docs', 'LICENSE', 'claude', '034c7fc'])
    expect(sent).not.toContain(name);
});
