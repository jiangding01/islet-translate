// Builds the sharded Simplified Chinese sense tables from a local copy of ECDICT:
//   public/dict/zh/<shard>.tsv  word → its own senses, its headword
//   public/dict/SENSES.txt      where the data comes from
//   src/lib/phonetic/senses.generated.ts  the list of shards, imported by the background
// Usage: node scripts/build-senses.mjs <path/to/ecdict.csv>
//
// Source: ECDICT, https://github.com/skywind3000/ECDICT at commit 39cfb96 (MIT, license in
// public/dict/ECDICT-LICENSE.txt). Offline and dependency-free; like build-phonetics.mjs it
// imports TypeScript modules directly (Node 22.18 / 23.6 or later).
//
// Words: entries of letters ranked in the first 30000 (min(frq, bnc) ignoring 0), and their
// irregular forms. A line is `word<TAB>senses<TAB>headword`, either of the last two may be
// empty; senses are joined by a literal `\n` (two characters, as in ECDICT).
// - Senses are given to ranked words only; a form that is there for its headword has none.
// - A word with a part of speech also keeps what it means in computing ([计]), last: only the
//   items that are terms, not an abbreviation spelled out or a DOS command explained.
// - The headword comes from MANUAL, else the entry's own `0:`, else the best ranked word
//   listing it as a form. A word is never its own headword: about 600 entries say so
//   (`run`), and the search goes on without that value (`upheld` → `uphold`).
// - A form without senses the lookup's own rules already lead to the right headword
//   (`lemmaCandidates`: the first with senses) has no line.
// Rules and reasons: docs/plans/vocabulary-and-dictionary.md.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { isHeadword, lemmaCandidates } from '../src/lib/phonetic/lemma.ts';
import { shardKey } from '../src/lib/phonetic/shard.ts';

const VERSION = 'v2';
const COMMIT = '39cfb9672c0906b63569e0453c2e6abfb9ab182a';
const RANK_LIMIT = 30_000;
/** Words this common get no computing line: theirs are abbreviations (`it`, `as`, `be`). */
const COMMON_RANK = 100;
/** In words this short, a longer item spells out an abbreviation (`cat`: 计算机辅助教学). */
const SHORT_WORD = 5;
const SHORT_ITEM = 4;
/** Words whose computing line would only mislead (`concert`: a network in North Carolina). */
const NO_COMPUTING = new Set([
  'answer',
  'concert',
  'electronic',
  'fit',
  'next',
  'sequel',
  'summer',
]);
const MAX_LINES = 6;
const MAX_LINE_LENGTH = 60;
/** Shards larger than this (gzip) are split by three letters. */
const SHARD_LIMIT = 40 * 1024;
const TOTAL_LIMIT = 1024 * 1024;
const UNRANKED = Number.POSITIVE_INFINITY;

/** Headwords ECDICT lacks or gets wrong (`does` says `doe`), '' for none; they win over its own. */
const MANUAL = { am: 'be', are: 'be', were: 'be', does: 'do', feed: '', moped: '', riven: '' };
/** Checked after building: the headword a lookup of the word must end at. */
const EXPECTED = {
  be: ['am', 'were', 'are', 'is', 'was', 'been'],
  have: ['has', 'had'],
  do: ['does', 'doing', 'did', 'done'],
  go: ['went'],
  child: ['children'],
  man: ['men'],
  make: ['made'],
  put: ['putting'],
  pass: ['passes'],
  attach: ['attaches'],
  say: ['said'],
  find: ['found'],
  choose: ['chosen'],
};
const NO_HEADWORD = [
  'run',
  'set',
  'come',
  'read',
  'put',
  'beat',
  'feed',
  'moped',
  'riven',
  'ps',
  'med',
  'aws',
  'sms',
];
const OWN_SENSES = ['tv', 'left', 'said', 'found', 'bank', 'run'];
const COMPUTING = ['browser', 'thread', 'socket', 'host', 'node', 'core'];
const NOT_COMPUTING = ['it', 'art', 'cat', 'mouse', 'end', 'next'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [input] = process.argv.slice(2);
if (!input) {
  console.error('Usage: node scripts/build-senses.mjs <path/to/ecdict.csv>');
  process.exit(1);
}

/** RFC 4180 rows (quoted fields may hold commas, quotes and newlines). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function rankOf(entry) {
  const ranks = [entry.frq, entry.bnc].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return ranks.length > 0 ? Math.min(...ranks) : UNRANKED;
}

/** `p:said/d:said/0:say` → [['p', 'said'], …]; only forms of letters. */
const formsOf = (entry) =>
  entry.exchange
    .split('/')
    .map((item) => [item.slice(0, item.indexOf(':')), item.slice(item.indexOf(':') + 1).trim()])
    .filter(([kind, form]) => kind !== '' && /^[a-z]+$/i.test(form))
    .map(([kind, form]) => [kind, form.toLowerCase()]);

/** Starts with a part of speech: `n. `, `vt.& vi. `, `vt.用…`. */
const PART = /^[a-z]+\./;
/** "X的过去式…", "be的单数第一人称", "bind的过去式和过去分词", "pl. man的复数". */
const FORM_NOTE =
  /^(?:[a-z]+\.\s*)*\(?[a-z]+\s*(?:之|的)?\s*(?:名词|动词)?(?:的)?(?:过去式|过去分词|过去时|现在分词|现在式|复数|单数|第三人称|第一人称|第二人称|比较级|最高级|动名词)/i;

const FIELD = '[计]';
/** Explained at length, and the lines that wrap. */
const DOS_COMMAND = /[,;，；\s]*DOS(?:内部|外部|批处理)命令.*$/;
/** Without spaces and what is in parentheses, to measure and compare. */
const core = (text) => text.replace(/\s|\(.*?\)|（.*?）/g, '');

/** What the word means in computing, as one line, when that adds to its `parts`. */
function computingLine(word, rank, lines, parts) {
  if (rank <= COMMON_RANK || NO_COMPUTING.has(word)) return undefined;
  const text = lines
    .find((line) => line.startsWith(FIELD))
    ?.slice(FIELD.length)
    .replace(DOS_COMMAND, '')
    .trim();
  if (!text) return undefined;
  const all = text.split(/[,;，；]/).map((item) => item.trim());
  const items = all.filter(
    (item) => item !== '' && (word.length > SHORT_WORD || [...core(item)].length <= SHORT_ITEM),
  );
  const known = parts.map(core);
  if (items.every((item) => known.some((part) => part.includes(core(item))))) return undefined;
  return `${FIELD} ${items.length === all.length ? text : items.join(', ')}`;
}

/** The lines worth showing, in ECDICT's order. */
function cleanSenses(word, { translation, rank }, hasHeadword) {
  const ownNote = new RegExp(`^(?:[a-z]+\\.\\s*)*${word}(?![a-z])`, 'i');
  const lines = translation
    .replace(/\r/g, '')
    .split(/\\n|\n/)
    .map((line) => line.replace(/\t/g, ' ').trim())
    .filter(Boolean)
    // "run的过去式和过去分词" on `run` itself.
    .filter((line) => !(FORM_NOTE.test(line) && ownNote.test(line)));
  // One class only: lines with a part of speech (and one of computing), else the plain ones,
  // else what there is (field labels, whose long lines wrap: dropping only the labelled ones
  // would leave half sentences).
  const parts = lines.filter((line) => PART.test(line));
  const plain = lines.filter((line) => !line.startsWith('['));
  const notes = lines.filter((line) => FORM_NOTE.test(line));
  let kept = parts.length > 0 ? parts : plain.length > 0 ? plain : lines;
  if (hasHeadword) kept = kept.filter((line) => !FORM_NOTE.test(line));
  // Without a headword to show, the note is the only thing that says what the word is.
  else kept = lines.filter((line) => kept.includes(line) || notes.includes(line));
  const computing = parts.length > 0 ? computingLine(word, rank, lines, parts) : undefined;
  if (computing) kept = [...kept, computing];
  return kept
    .slice(0, MAX_LINES)
    .map((line) =>
      [...line].length > MAX_LINE_LENGTH
        ? `${[...line].slice(0, MAX_LINE_LENGTH).join('')}…`
        : line,
    );
}

const [header, ...body] = parseCsv(await readFile(input, 'utf8'));
/** The entry each lowercase word uses: the lowercase spelling first, then the best ranked. */
const entries = new Map();
for (const cells of body) {
  if (cells.length < header.length || !/^[a-z]+$/i.test(cells[0])) continue;
  const entry = Object.fromEntries(header.map((name, index) => [name, cells[index] ?? '']));
  const key = entry.word.toLowerCase();
  const lower = entry.word === key;
  const rank = rankOf(entry);
  const previous = entries.get(key);
  if (!previous || (lower && !previous.lower) || (lower === previous.lower && rank < previous.rank))
    entries.set(key, { ...entry, lower, rank });
}

const ranked = [...entries].filter(([, entry]) => entry.rank <= RANK_LIMIT);

/** form → the best ranked word that lists it as one of its forms. */
const listedBy = new Map();
for (const [word, entry] of ranked) {
  for (const [kind, form] of formsOf(entry)) {
    if (!'pdi3rts'.includes(kind) || form === word) continue;
    const previous = listedBy.get(form);
    if (!previous || entry.rank < entries.get(previous).rank) listedBy.set(form, word);
  }
}

function headwordOf(word) {
  const own = formsOf(entries.get(word) ?? { exchange: '' }).find(([kind]) => kind === '0')?.[1];
  const found = MANUAL[word] ?? (own && own !== word ? own : listedBy.get(word));
  return found && isHeadword(found) ? found : undefined;
}

const senses = new Map();
for (const [word, entry] of ranked) {
  const lines = cleanSenses(word, entry, headwordOf(word) !== undefined);
  if (lines.length > 0) senses.set(word, lines);
}

/** A headword is worth naming only when it has senses to show. */
const headwords = new Map();
for (const word of new Set([...senses.keys(), ...listedBy.keys(), ...Object.keys(MANUAL)])) {
  const headword = headwordOf(word);
  if (headword !== undefined && senses.has(headword)) headwords.set(word, headword);
}
// Its headword cannot be shown after all: the form's note, if any, comes back.
for (const [word, entry] of ranked) {
  if (headwordOf(word) === undefined || headwords.has(word)) continue;
  const lines = cleanSenses(word, entry, false);
  if (lines.length > 0) senses.set(word, lines);
}

const byRules = (word) =>
  lemmaCandidates(word).find(({ stem }) => isHeadword(stem) && senses.has(stem))?.stem;
const table = [];
for (const word of new Set([...senses.keys(), ...headwords.keys()])) {
  const own = senses.get(word);
  const headword = headwords.get(word);
  if (!own && byRules(word) === headword) continue;
  table.push([word, own?.join('\\n') ?? '', headword ?? '']);
}

const problems = [];
const lines = new Map(table.map((line) => [line[0], line]));
const reached = (word) => (lines.has(word) ? lines.get(word)[2] : (byRules(word) ?? ''));
for (const [headword, words] of Object.entries(EXPECTED)) {
  for (const word of words) {
    if (reached(word) !== headword) problems.push(`${word} → ${reached(word)}, not ${headword}`);
  }
}
for (const word of NO_HEADWORD) if (reached(word)) problems.push(`${word} → ${reached(word)}`);
for (const [word, lines] of senses) {
  if (lines.some((line) => /[\t\r]/.test(line))) problems.push(`${word} has a stray character`);
}
if (senses.get('run')?.some((line) => line.includes('过去式')))
  problems.push('run is its own form');
for (const word of OWN_SENSES) if (!senses.has(word)) problems.push(`${word} has no senses`);
const computing = new Map(
  [...senses].flatMap(([word, lines]) => {
    const line = PART.test(lines[0]) && lines.find((one) => one.startsWith(FIELD));
    return line ? [[word, line]] : [];
  }),
);
for (const word of COMPUTING) if (!computing.has(word)) problems.push(`${word} lacks ${FIELD}`);
for (const word of NOT_COMPUTING) if (computing.has(word)) problems.push(`${word} has ${FIELD}`);
for (const [word, line] of computing) {
  if (/DOS(?:内部|外部|批处理)命令|^\[计\]\s*(?:[,;，；]|$)/.test(line))
    problems.push(`${word}: ${line}`);
}

const byWord = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);
const shardText = (rows) => rows.map((row) => `${row.join('\t')}\n`).join('');

/** Groups by two letters, then splits each group that is too large by three. */
function shardsOf(rows) {
  const groups = new Map();
  for (const row of [...rows].sort(byWord)) {
    const key = shardKey(row[0], 2);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const shards = new Map();
  for (const [key, group] of groups) {
    if (gzipSync(shardText(group)).length <= SHARD_LIMIT) {
      shards.set(key, group);
      continue;
    }
    for (const row of group) {
      const sub = shardKey(row[0], 3);
      if (!shards.has(sub)) shards.set(sub, []);
      shards.get(sub).push(row);
    }
  }
  return new Map([...shards].sort(byWord));
}

const shards = shardsOf(table);
const texts = new Map([...shards].map(([key, rows]) => [key, shardText(rows)]));
const sizes = [...texts].map(([key, text]) => [key, gzipSync(text).length]);
const packed = sizes.reduce((sum, [, size]) => sum + size, 0);
const largest = Math.max(...sizes.map(([, size]) => size));
if (packed > TOTAL_LIMIT) problems.push(`${packed} bytes gzipped, over ${TOTAL_LIMIT}`);
for (const [key, size] of sizes) if (size > SHARD_LIMIT) problems.push(`${key}.tsv is ${size}`);
if (problems.length > 0) {
  console.error(`Nothing written:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
  process.exit(1);
}

const dict = resolve(root, 'public/dict');
const target = resolve(dict, 'zh');
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const [key, text] of texts) await writeFile(resolve(target, `${key}.tsv`), text);
console.log(
  `zh: ${table.length} words (${senses.size} with senses, ${headwords.size} with a headword, ${computing.size} with ${FIELD}) in ${shards.size} shards, ${packed} bytes gzipped, largest shard ${largest}`,
);

await writeFile(
  resolve(dict, 'SENSES.txt'),
  `# sense tables · build-senses ${VERSION}
zh/<shard>.tsv  Simplified Chinese senses. ECDICT, https://github.com/skywind3000/ECDICT
                commit ${COMMIT}, MIT (ECDICT-LICENSE.txt)
Each shard holds the words whose first two letters (three for a split shard) name it, one
"word<TAB>senses<TAB>headword" line each, sorted; senses are separated by a literal \\n.
Generated by:
  node scripts/build-senses.mjs <ecdict.csv>
`,
);

await writeFile(
  resolve(root, 'src/lib/phonetic/senses.generated.ts'),
  `// Generated by scripts/build-senses.mjs (build-senses ${VERSION}); do not edit.
// The shards in public/dict/zh, space-separated.

export const SENSE_SHARDS =
  '${[...shards.keys()].join(' ')}';
`,
);
