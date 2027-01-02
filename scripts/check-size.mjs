// Gzip size budget for the production build. Zero dependencies on purpose.
//
// The numbers live here only: other documents point to this file. Rules (user approved
// 2026-12-25):
// - content is strict: it runs on every page. Over budget, ask first whether the code has to
//   run on every page at all, or can load on demand or per site. If it has to, ask the user,
//   and raise it to a whole KB at once.
// - The rest load from the disk, and only where they are used. Their budgets are about 1.5
//   times the measured size and only catch accidents. Do not trim working code to fit. When
//   ordinary work goes over, set the budget to about 1.5 times the new size, in whole KB, and
//   say why in the PR: no approval needed.
// - Tell the user before adding a runtime dependency, and when one change makes a bundle grow
//   by a quarter or more: a loose budget does not notice that.
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const KB = 1024;
const output = resolve('.output/chrome-mv3');
const manifest = JSON.parse(await readFile(resolve(output, 'manifest.json'), 'utf8'));

/** Paths in HTML are absolute to the extension root ("/chunks/x.js"). */
const toOutputPath = (file) => resolve(output, file.replace(/^\//, ''));

async function gzipSize(file) {
  return gzipSync(await readFile(toOutputPath(file))).length;
}

/** All JS a page loads: entry scripts plus modulepreloaded shared chunks. */
async function pageScripts(htmlFile) {
  const html = await readFile(toOutputPath(htmlFile), 'utf8');
  const files = new Set();
  for (const tag of html.match(/<(?:script|link)\b[^>]*>/g) ?? []) {
    const isScript = tag.startsWith('<script');
    const isPreload = /\brel=["']?modulepreload\b/.test(tag);
    const url = tag.match(isScript ? /\bsrc=["']?([^"'\s>]+)/ : /\bhref=["']?([^"'\s>]+)/)?.[1];
    if (url && (isScript || isPreload) && url.endsWith('.js')) files.add(url);
  }
  return [...files];
}

// The on-demand modules are the manifest's web accessible resources, each with its own budget.
const resourceFiles = (manifest.web_accessible_resources ?? []).flatMap((entry) => entry.resources);
const runtimeFiles = (name) => resourceFiles.filter((file) => file === `${name}.js`);

/** Matches YouTube and nothing else; anything wider counts as `content`. */
const isYouTube = ({ matches }) => matches.every((match) => match === 'https://www.youtube.com/*');
const contentFiles = (wanted) =>
  (manifest.content_scripts ?? []).filter(wanted).flatMap((script) => script.js ?? []);

const entries = [
  {
    name: 'content',
    // On every page, for as long as the tab is open: the bootstrap, the selection and hold
    // watchers, and the loaders of the on-demand modules. Only what runs on every site: a
    // content script for some sites has an entry of its own.
    budget: 8 * KB,
    files: contentFiles((script) => !isYouTube(script)),
  },
  {
    name: 'youtube',
    // YouTube only, on top of `content`: the tap in the page's world and the caption watcher.
    budget: 8 * KB,
    files: contentFiles(isYouTube),
  },
  {
    name: 'page-runtime',
    // Session, scanner, renderer and the page isle. Also loaded without a click on the sites
    // the user always translates.
    budget: 45 * KB,
    files: runtimeFiles('page-runtime'),
  },
  {
    name: 'selection-runtime',
    // The selection dot and card: loaded on the first selection, even one made only to copy.
    budget: 33 * KB,
    files: runtimeFiles('selection-runtime'),
  },
  {
    name: 'palette-runtime',
    // The command palette, quick translate and the region picker.
    budget: 28 * KB,
    files: runtimeFiles('palette-runtime'),
  },
  {
    name: 'input-runtime',
    // Text box translation and polishing: target rules, write-back, the bubble, its own Port.
    budget: 17 * KB,
    files: runtimeFiles('input-runtime'),
  },
  {
    name: 'captions-runtime',
    // YouTube captions: parsing, sentences, translation ahead of playback, the caption box, the
    // transcript, the article (18 KB; loaded only on YouTube, with the first captions).
    budget: 27 * KB,
    files: runtimeFiles('captions-runtime'),
  },
  {
    name: 'background',
    // Compiled each time the service worker wakes up, but off the pages' main thread.
    budget: 105 * KB,
    files: manifest.background?.service_worker ? [manifest.background.service_worker] : [],
  },
  {
    name: 'popup',
    // React DOM (about 60KB) is a fixed cost.
    budget: 125 * KB,
    files: manifest.action?.default_popup ? await pageScripts(manifest.action.default_popup) : [],
  },
  {
    name: 'options',
    budget: 160 * KB,
    files: manifest.options_ui?.page ? await pageScripts(manifest.options_ui.page) : [],
  },
];

let failed = false;
const rows = [];
for (const entry of entries) {
  if (entry.files.length === 0) {
    failed = true;
    rows.push({ entry: entry.name, gzip: '-', budget: entry.budget, status: 'MISSING' });
    continue;
  }
  const sizes = await Promise.all(entry.files.map(gzipSize));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const ok = total <= entry.budget;
  if (!ok) failed = true;
  rows.push({ entry: entry.name, gzip: total, budget: entry.budget, status: ok ? 'ok' : 'OVER' });
  entry.files.forEach((file, index) => {
    console.log(
      `  ${entry.name.padEnd(18)} ${(sizes[index] / KB).toFixed(2).padStart(8)} KB  ${file}`,
    );
  });
}

// Not JS: the dictionary table shards (scripts/build-phonetics.mjs, build-senses.mjs), fetched
// by the background one at a time as words need them. Each shard has its own budget, and so
// does each whole table (measured: about 1.39MB British, 0.78MB American, 0.87MB senses).
const SHARD_BUDGET = 40 * KB;
for (const [name, dir, tableBudget] of [
  ['phonetic-gb', 'dict/gb', 2048 * KB],
  ['phonetic-us', 'dict/us', 2048 * KB],
  ['senses-zh', 'dict/zh', 1024 * KB],
]) {
  let shards = [];
  try {
    shards = (await readdir(resolve(output, dir))).filter((file) => file.endsWith('.tsv'));
  } catch {
    // Reported as missing below.
  }
  if (shards.length === 0) {
    failed = true;
    rows.push({ entry: name, gzip: '-', budget: tableBudget, status: 'MISSING' });
    continue;
  }
  const sizes = await Promise.all(shards.map((file) => gzipSize(`${dir}/${file}`)));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const largest = Math.max(...sizes);
  const over = shards.filter((_file, index) => (sizes[index] ?? 0) > SHARD_BUDGET);
  for (const file of over) console.log(`  ${name.padEnd(18)} shard over budget: ${dir}/${file}`);
  console.log(
    `  ${name.padEnd(18)} ${shards.length} shards, largest ${(largest / KB).toFixed(2)} KB`,
  );
  const ok = total <= tableBudget && over.length === 0;
  if (!ok) failed = true;
  rows.push({ entry: name, gzip: total, budget: tableBudget, status: ok ? 'ok' : 'OVER' });
  rows.push({
    entry: `${name} max`,
    gzip: largest,
    budget: SHARD_BUDGET,
    status: over.length === 0 ? 'ok' : 'OVER',
  });
}

const format = (value) => (typeof value === 'number' ? `${(value / KB).toFixed(2)} KB` : value);
const left = ({ gzip, budget }) => (typeof gzip === 'number' ? budget - gzip : '-');
const line = (...cells) => cells.map((cell, i) => cell.padEnd(i === 0 ? 18 : 12)).join(' ');
console.log(`\n${line('entry', 'gzip', 'budget', 'left')} status`);
for (const row of rows) {
  console.log(
    `${line(row.entry, format(row.gzip), format(row.budget), format(left(row)))} ${row.status}`,
  );
}

if (failed) {
  console.error('\nSize check failed: an entry is over budget or its files could not be found.');
  process.exit(1);
}
console.log('\nSize check passed.');
