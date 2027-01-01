import { describe, expect, it } from 'vitest';
import {
  linkProblems,
  parityProblems,
  parseTree,
  scriptProblems,
  treeProblems,
  withFolders,
} from './check-docs.mjs';

const FILES = ['README.md', 'docs/plans/a b.md', 'docs/history.md', 'src/lib/x.ts', 'src/main.ts'];

describe('linkProblems', () => {
  const check = (text, file = 'docs/history.md') => linkProblems(file, text, withFolders(FILES));

  it('accepts files, folders, line numbers, anchors, escapes and other sites', () => {
    const links = [
      '[a](plans/a%20b.md)',
      '[b](../README.md#top)',
      '[c](../src/lib/)',
      '[d](../src/main.ts:12)',
      '[e](../src/main.ts:12-20 "title")',
      '[f](#here) [g](https://x.test/y) [h](mailto:a@x.test)',
      '<img src="../README.md">',
    ];
    expect(check(links.join('\n'))).toEqual([]);
  });

  it('reports a path that is not there, seen from the file with the link', () => {
    expect(check('[a](docs/history.md) and ![b](../nope.png)\n<img src="no.svg">')).toEqual([
      'docs/history.md: broken link docs/history.md',
      'docs/history.md: broken link ../nope.png',
      'docs/history.md: broken link no.svg',
    ]);
  });

  it('reports a path in the wrong case, which only some systems open', () => {
    expect(check('[a](../readme.md)')).toHaveLength(1);
  });

  it('reads a link whose text is inline code', () => {
    expect(check('see [`docs/x.md`](docs/x.md)')).toEqual([
      'docs/history.md: broken link docs/x.md',
    ]);
  });

  it('reads links in HTML and by reference, and a space before the path', () => {
    const text = `<a href="a.md">x</a> <img src='b.png'>\n[name]: c.md\n[x]( d.md )`;
    expect(check(text).map((problem) => problem.split(' ').at(-1))).toEqual([
      'a.md',
      'b.png',
      'c.md',
      'd.md',
    ]);
  });

  it('takes inline code at the start of a line for no fence', () => {
    expect(check('```x``` is code\n[a](no.md)\n\n```sh\nls\n```')).toHaveLength(1);
  });

  it('leaves out links that are examples in code', () => {
    const text =
      'write `[a](no.md)` or ``[`b`](no.md)``\n\n```md\n[c](no.md)\n```\n\n   ~~~\n[d](no.md)\n   ~~~';
    expect(check(text)).toEqual([]);
    expect(check(`${text}\n[e](no.md)`)).toHaveLength(1);
  });
});

const readme = (...tree) => ['# Name', '', '```text', '.', ...tree, '```', ''].join('\n');
const TREE = [
  '├── docs/        # Documents',
  '├── src/',
  '│   ├── lib/     # Helpers',
  '│   └── main.ts  # Start',
  '└── README.md',
];

describe('treeProblems', () => {
  const check = (tree, files = FILES) => treeProblems(parseTree(readme(...tree)), files);

  it('accepts a full tree, and folders shown without their contents', () => {
    expect(check(TREE)).toEqual([]);
  });

  it('reports a new file or folder next to those listed, but no tests or types', () => {
    const files = [
      ...FILES,
      'LICENSE',
      'src/new/a.ts',
      'src/main.test.ts',
      'src/test-utils.ts',
      'src/x.d.mts',
      'src/lib/y.ts',
    ];
    expect(check(TREE, files)).toEqual([
      'project tree: LICENSE is missing',
      'project tree: src/new is missing',
    ]);
  });

  it('reports a path that is gone, there twice, or of the other kind', () => {
    expect(check([...TREE, '├── old.ts', '├── docs/'])).toEqual([
      'project tree: old.ts does not exist',
      'project tree: docs is there twice',
    ]);
    expect(check(TREE.map((line) => line.replace('docs/', 'docs ')))).toEqual([
      'project tree: docs is a folder, add the "/"',
    ]);
    expect(check(TREE.map((line) => line.replace('main.ts ', 'main.ts/')))).toEqual([
      'project tree: src/main.ts is a file, drop the "/"',
    ]);
  });

  it('reports a line it cannot read, and a README without a tree', () => {
    expect(check([...TREE, '|-- x.ts'])).toEqual(['project tree: cannot read "|-- x.ts"']);
    expect(check(['│   │   └── x.ts', ...TREE])).toEqual([
      'project tree: cannot read "│   │   └── x.ts"',
    ]);
    expect(treeProblems(parseTree('# Name'), FILES)).toEqual([
      expect.stringContaining('no project tree'),
    ]);
  });
});

describe('parityProblems', () => {
  const compare = (a, b) =>
    parityProblems({ file: 'README.md', text: a }, { file: 'README.zh-CN.md', text: b });
  const body = `${readme(...TREE)}\n## Use\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n`;

  it('accepts the same structure in other words', () => {
    expect(compare(body, body.replace('Use', '用法').replace('| 1 | 2 |', '| 一 | 二 |'))).toEqual(
      [],
    );
  });

  it('reports a heading, a table row or a path only one of them has', () => {
    expect(compare(`${body}\n### More\n`, body)).toEqual([
      'headings differ: README.md has "### More"; README.zh-CN.md has nothing',
    ]);
    expect(compare(body, `${body}| 3 | 4 |\n`)).toEqual([
      'tables differ: README.md has 3 lines under "## Use, | a | b |"; ' +
        'README.zh-CN.md has 4 lines under "## Use, | a | b |"',
    ]);
    expect(compare(body, body.replace('└── README.md\n', ''))).toEqual([
      'project trees differ: README.md has README.md; README.zh-CN.md has nothing',
    ]);
  });

  it('takes no comment in a code block for a heading', () => {
    expect(compare(`${body}\n\`\`\`sh\n# note\n\`\`\`\n`, body)).toEqual([]);
  });
});

describe('scriptProblems', () => {
  it('wants every script named, and every name to be a script', () => {
    const table = '| `npm run build` | Builds |\n| `npm test` | Tests |\n';
    expect(scriptProblems(table, ['build', 'test', 'postinstall'])).toEqual([]);
    // Named in the text only: still missing from the table.
    expect(scriptProblems(`${table}\nSee \`npm run size\`.`, ['build', 'test', 'size'])).toEqual([
      'npm script "size" is not in the table',
    ]);
    expect(scriptProblems(`${table}\nSee \`npm run old\`.`, ['build', 'test'])).toEqual([
      'npm script "old" does not exist',
    ]);
  });
});
