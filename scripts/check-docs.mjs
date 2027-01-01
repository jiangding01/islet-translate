// Documentation checks (docs/plans/check-docs.md): what a script can tell about docs that fell
// behind. Whether the words are still true is for the table in HANDOFF.md, section 7.
//
// 1. Relative links in every Markdown file lead to a file or folder of the repository.
// 2. The project tree in both READMEs: every path exists, none is there twice, and a folder
//    shown with its contents shows all of them.
// 3. Both READMEs have the same headings (levels), tables (rows) and tree.
// 4. Both READMEs name every npm script, and none that does not exist.
//
// Usage: node scripts/check-docs.mjs
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const READMES = ['README.md', 'README.zh-CN.md'];
/** Files the tree leaves out: tests, and types of scripts written in JavaScript. */
const UNLISTED = /\.test\.\w+$|\.d\.mts$|(^|\/)test-utils\.ts$/;
/** npm runs it by itself. */
const UNNAMED_SCRIPTS = new Set(['postinstall']);

const withoutFences = (text) =>
  text.replace(/^([ \t]*)(`{3,}(?=[^`\n]*\n)|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[`~]*[ \t]*$/gm, '');
const withoutCode = (text) => withoutFences(text).replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, '');

/** `[text](link "title")`, `src` and `href` in HTML, and `[name]: link` at the start of a line. */
const LINKS =
  /\]\(\s*<?([^)\s>]+)[^)]*\)|\b(?:src|href)=(?:"([^"]+)"|'([^']+)')|^ {0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>]+)/gm;

/** `paths` and every folder above them. */
export function withFolders(paths) {
  const all = new Set(['.']);
  for (const path of paths) {
    for (let at = path; at !== '.' && !all.has(at); at = posix.dirname(at)) all.add(at);
  }
  return all;
}

/** Links of `file` that lead nowhere. `known`: files and folders, from `withFolders`. */
export function linkProblems(file, text, known) {
  const problems = [];
  // The text of a link may be empty here: it often is inline code, taken out above.
  for (const match of withoutCode(text).matchAll(LINKS)) {
    const link = match.slice(1).find(Boolean);
    if (/^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(link)) continue;
    let path = link.replace(/[?#].*$/, '').replace(/:\d+(-\d+)?$/, '');
    try {
      path = decodeURIComponent(path);
    } catch {
      // Not an escape: taken as it is.
    }
    const target = posix.join(posix.dirname(file), path).replace(/\/$/, '');
    if (!known.has(target)) problems.push(`${file}: broken link ${link}`);
  }
  return problems;
}

/** The paths of the project tree in a README, in order, and the lines that are not one. */
export function parseTree(text) {
  const block = text.match(/^```text\n\.\n([\s\S]*?)^```$/m)?.[1];
  if (block === undefined) return { paths: [], problems: ['no project tree (```text, then ".")'] };
  const paths = [];
  const problems = [];
  const stack = [];
  for (const line of block.split('\n').filter((item) => item.trim() !== '')) {
    const match = line.match(/^((?:│ {3}| {4})*)[├└]── (\S+)(?: +# .+)?$/);
    const depth = match ? match[1].length / 4 : 0;
    if (!match || depth > stack.length) {
      problems.push(`project tree: cannot read "${line}"`);
      continue;
    }
    stack.splice(depth, Infinity, match[2].replace(/\/$/, ''));
    paths.push({ path: stack.join('/'), folder: match[2].endsWith('/') });
  }
  return { paths, problems };
}

/** What the tree of a README has wrong. `files`: every file of the repository. */
export function treeProblems(tree, files) {
  const problems = [...tree.problems];
  if (tree.paths.length === 0) return problems;
  const known = withFolders(files);
  const isFile = new Set(files);
  const listed = new Set();
  for (const { path, folder } of tree.paths) {
    if (listed.has(path)) problems.push(`project tree: ${path} is there twice`);
    listed.add(path);
    if (!known.has(path)) problems.push(`project tree: ${path} does not exist`);
    else if (folder === isFile.has(path)) {
      problems.push(`project tree: ${path} is a ${folder ? 'file, drop' : 'folder, add'} the "/"`);
    }
  }
  const shown = new Set([...listed].map((path) => posix.dirname(path)));
  for (const path of [...known].sort()) {
    if (path === '.' || listed.has(path) || UNLISTED.test(path)) continue;
    if (shown.has(posix.dirname(path))) problems.push(`project tree: ${path} is missing`);
  }
  return problems;
}

/** Heading levels and the rows of each table, in order, each with the line to name it by. */
function outline(text) {
  const headings = [];
  const tables = [];
  let rows;
  for (const line of withoutFences(text).split('\n')) {
    const level = line.match(/^(#{1,6}) /)?.[1].length;
    if (level) headings.push({ size: level, name: line });
    if (!line.startsWith('|')) rows = undefined;
    else if (rows) rows.size += 1;
    else {
      rows = { size: 1, name: `${headings.at(-1)?.name ?? 'top'}, ${line}` };
      tables.push(rows);
    }
  }
  return { headings, tables };
}

/** Where two READMEs (`{ file, text }`) differ in structure: the first place of each kind. */
export function parityProblems(a, b) {
  const problems = [];
  const compare = (kind, left, right, same, name) => {
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i += 1) {
      if (left[i] && right[i] && same(left[i], right[i])) continue;
      const say = (item) => (item ? name(item) : 'nothing');
      problems.push(
        `${kind} differ: ${a.file} has ${say(left[i])}; ${b.file} has ${say(right[i])}`,
      );
      return;
    }
  };
  const [left, right] = [outline(a.text), outline(b.text)];
  const sameSize = (x, y) => x.size === y.size;
  compare('headings', left.headings, right.headings, sameSize, (item) => `"${item.name}"`);
  compare(
    'tables',
    left.tables,
    right.tables,
    sameSize,
    (item) => `${item.size} lines under "${item.name}"`,
  );
  const [leftTree, rightTree] = [parseTree(a.text).paths, parseTree(b.text).paths];
  compare(
    'project trees',
    leftTree,
    rightTree,
    (x, y) => x.path === y.path,
    (item) => item.path,
  );
  return problems;
}

/** npm scripts the table of a README leaves out, or the README names without there being one. */
export function scriptProblems(text, scripts) {
  const listed = new Set([...text.matchAll(/^\| `npm (?:run )?([\w:-]+)` \|/gm)].map((m) => m[1]));
  const named = new Set([...text.matchAll(/\bnpm run ([\w:-]+)/g)].map((m) => m[1]));
  return [
    ...scripts
      .filter((name) => !UNNAMED_SCRIPTS.has(name) && !listed.has(name))
      .map((name) => `npm script "${name}" is not in the table`),
    ...[...named]
      .filter((name) => !scripts.includes(name))
      .map((name) => `npm script "${name}" does not exist`),
  ];
}

/** Every file git has or would add, as on disk now: a new file counts before it is committed. */
function repositoryFiles() {
  const list = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const files = [...new Set(list.split('\0').filter(Boolean))];
  return files.filter((file) => existsSync(resolve(ROOT, file)));
}

async function main() {
  const read = (file) => readFile(resolve(ROOT, file), 'utf8');
  const files = repositoryFiles();
  const known = withFolders(files);
  const markdown = files.filter((file) => file.endsWith('.md'));
  const problems = [];
  for (const file of markdown) problems.push(...linkProblems(file, await read(file), known));

  const scripts = Object.keys(JSON.parse(await read('package.json')).scripts);
  const readmes = await Promise.all(
    READMES.map(async (file) => ({ file, text: await read(file) })),
  );
  for (const { file, text } of readmes) {
    const found = [...treeProblems(parseTree(text), files), ...scriptProblems(text, scripts)];
    problems.push(...found.map((problem) => `${file}: ${problem}`));
  }
  problems.push(...parityProblems(...readmes));

  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} documentation problems (docs/plans/check-docs.md).`);
    process.exitCode = 1;
    return;
  }
  console.log(`Docs check passed: links in ${markdown.length} files, and both READMEs agree.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
