// README and store screenshots: load the built extension into a headless Chrome for Testing,
// open a demo article, drive the extension over CDP, and save PNGs.
//
//   npm run build
//   node scripts/screenshots/shoot.mjs --ui en --article zh --target en --word 每一次打断都有代价。
//   node scripts/screenshots/shoot.mjs --ui zh_CN --article en
//
// The YouTube shots, on a made-up video page (watch.html, talk.json):
//
//   node scripts/screenshots/shoot.mjs --ui en --article zh --target en --shots captions,transcript,captions-article
//   node scripts/screenshots/shoot.mjs --ui zh_CN --article en --target zh-CN --shots captions,transcript,captions-article
//
// Each README shows its own interface language, translating from the other language.
//
// --ui       locale folder of the interface (en, zh_CN); the copy keeps only that locale, so the
//            browser's own language does not matter
// --article  demo article (article-<name>.html next to this file); the language of the captions, too
// --target   target language to set first (default: the extension's default, from the browser's
//            language); the YouTube shots need it
// --shots    any of page, page-isle, isle, only, card, options (by default all but page), and
//            captions, transcript, captions-article
// --word     word to select for the card shot (in --article)
// --prefix   file name prefix (default: en for en, zh for zh_CN)
// --out      output folder (default docs/assets/readme)
// CHROME     path to the browser; defaults to the newest Playwright Chrome for Testing
//
// A manual tool, not a check: shots use a live translation engine, so the text can vary. Only the
// article made from captions does not: its translation is written out in talk.json.

import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findChrome } from '../lib/find-chrome.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

const { values: args } = parseArgs({
  options: {
    ui: { type: 'string', default: 'en' },
    article: { type: 'string', default: 'en' },
    target: { type: 'string' },
    shots: { type: 'string', default: 'page-isle,isle,only,card,options' },
    word: { type: 'string', default: 'serendipity' },
    prefix: { type: 'string' },
    out: { type: 'string', default: 'docs/assets/readme' },
    ext: { type: 'string', default: '.output/chrome-mv3' },
  },
});

const YOUTUBE_SHOTS = ['captions', 'transcript', 'captions-article'];
const SHOTS = new Set(['page', 'page-isle', 'isle', 'only', 'card', 'options', ...YOUTUBE_SHOTS]);
const shots = new Set(args.shots.split(',').map((s) => s.trim()));
const onYouTube = YOUTUBE_SHOTS.some((name) => shots.has(name));
const prefix = args.prefix ?? ({ en: 'en', zh_CN: 'zh' }[args.ui] || args.ui);
const outDir = resolve(root, args.out);
const articleFile = join(here, `article-${args.article}.html`);
/** Every shot is at 2x, so it stays sharp on high-density screens. */
const SCALE = 2;
const VIEW = { width: 1100, height: 760 };
/** Settings pages; one that is longer gets a taller picture, so nothing is cut off. */
const OPTIONS_VIEW = { width: 1100, height: 1000 };
const YOUTUBE_VIEW = { width: 1100, height: 640 };

// What is said on the video page, in both languages: one is the captions, and the other the
// article's translation (¶ starts a paragraph). Each line must be a whole sentence, or lines are
// joined and have no translation here. Up to the one on show, each must fit on one line of the
// list in both languages, or the first line in view is cut off; the run stops if it is.
const talk = JSON.parse(readFileSync(join(here, 'talk.json'), 'utf8'));
const LINE_SECONDS = 5;
/** The line on show, "Every page took me a quarter of an hour." */
const SHOWN = 5;
const otherLanguage = (lang) => (lang === 'en' ? 'zh' : 'en');
const said = (line, lang) => line[lang].replace('¶', '');

/** Stops the run; `main` still closes the browser and removes its temporary folders. */
function fail(message) {
  throw Object.assign(new Error(message), { expected: true });
}

function chromePath() {
  try {
    return findChrome();
  } catch (error) {
    fail(error.message);
  }
}

/** A copy of the build that only knows the --ui locale. */
function prepareExtension() {
  const built = resolve(root, args.ext);
  if (!existsSync(join(built, 'manifest.json'))) fail(`no build at ${built}; run npm run build`);
  if (!existsSync(join(built, '_locales', args.ui))) fail(`the build has no _locales/${args.ui}`);
  const dir = mkdtempSync(join(tmpdir(), 'et-shots-ext-'));
  cpSync(built, dir, { recursive: true });
  for (const locale of readdirSync(join(dir, '_locales'))) {
    if (locale !== args.ui) rmSync(join(dir, '_locales', locale), { recursive: true });
  }
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.default_locale = args.ui;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return dir;
}

/** Serves the demo articles in this folder, and nothing else. */
async function serveArticles() {
  const server = createServer((req, res) => {
    const name = /^\/(article-[a-z]+\.html)$/.exec(req.url ?? '')?.[1];
    const file = name && join(here, name);
    if (!file || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(file));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((done, reject) => {
    ws.onopen = done;
    ws.onerror = reject;
  });
  let next = 0;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    // Replies carry the numeric id we sent; events have none.
    if (typeof message.id !== 'number') {
      for (const listener of listeners) listener(message);
      return;
    }
    const done = waiting.get(message.id);
    waiting.delete(message.id);
    if (typeof done === 'function') done(message);
  };
  return {
    send: (method, params = {}) =>
      new Promise((done) => {
        const id = ++next;
        waiting.set(id, done);
        ws.send(JSON.stringify({ id, method, params }));
      }),
    onEvent: (listener) => listeners.push(listener),
    close: () => ws.close(),
  };
}

async function evaluate(target, expression) {
  const reply = await target.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  const details = reply.result?.exceptionDetails;
  if (details) throw new Error(details.exception?.description ?? details.text);
  return reply.result?.result?.value;
}

/**
 * Answers the requests to `origin` ourselves. Returns only once none can get through. What goes
 * wrong in `answer` is passed on: thrown from here, it would end the run before its clean-up.
 */
async function intercept(target, origin, answer, onError) {
  target.onEvent(({ method, params }) => {
    if (method !== 'Fetch.requestPaused') return;
    let reply;
    try {
      reply = answer(params.request);
    } catch (error) {
      onError(`could not answer ${params.request.url}: ${error.message}`);
    }
    const { type = 'text/plain', body } = reply ?? {};
    target.send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: body === undefined ? 404 : 200,
      responseHeaders: [{ name: 'content-type', value: `${type}; charset=utf-8` }],
      body: Buffer.from(body ?? '').toString('base64'),
    });
  });
  const reply = await target.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*` }] });
  if (reply.error) fail(`could not intercept ${origin}: ${reply.error.message}`);
}

/** Runs a function of the source text `fn` on the shadow root of our element in the page. */
async function inShadow(page, name, fn) {
  const { result } = await page.send('DOM.getDocument', { depth: -1, pierce: true });
  const find = (node) => {
    if (node.shadowRoots?.length && node.attributes?.includes(name)) return node.shadowRoots[0];
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
      const found = find(child);
      if (found) return found;
    }
    return undefined;
  };
  const root = find(result.root);
  if (!root) return undefined;
  const resolved = await page.send('DOM.resolveNode', { backendNodeId: root.backendNodeId });
  const reply = await page.send('Runtime.callFunctionOn', {
    objectId: resolved.result?.object.objectId,
    functionDeclaration: `function () { return (${fn})(this); }`,
    returnByValue: true,
  });
  const details = reply.result?.exceptionDetails;
  if (details) throw new Error(details.exception?.description ?? details.text);
  return reply.result?.result?.value;
}

/** The YouTube shots. A picture is only taken once everything in it is there. */
async function shootYouTube({ page, worker, extensionId, navigate, save }) {
  const from = args.article;
  const to = otherLanguage(from);
  const length = talk.lines.length * LINE_SECONDS;
  const at = SHOWN * LINE_SECONDS + 1;
  let problem;
  const onError = (message) => {
    problem ??= message;
  };
  const until = async (what, check) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(100)) {
      if (problem) fail(problem);
      const value = await check();
      if (value) return value;
    }
    return fail(`timed out waiting for ${what}`);
  };
  const click = async ({ x, y }) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      const button = type === 'mouseMoved' ? 'none' : 'left';
      await page.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
    }
  };
  const center = `((e) => {
    const r = e?.getBoundingClientRect();
    return r?.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : undefined;
  })`;
  const inList = (fn) => inShadow(page, 'captions-list', fn);
  const clickInList = async (selector) =>
    click(
      await until(selector, () => inList(`(root) => ${center}(root.querySelector('${selector}'))`)),
    );

  await intercept(
    page,
    'https://www.youtube.com',
    ({ url }) => {
      const { pathname } = new URL(url);
      if (pathname === '/watch') {
        const html = readFileSync(join(here, 'watch.html'), 'utf8')
          .replaceAll('__LANG__', from === 'zh' ? 'zh-Hans' : 'en')
          .replaceAll('__TITLE__', talk.title[from])
          .replaceAll('__BY__', talk.by[from])
          .replaceAll('__ABOUT__', talk.about[from]);
        return { type: 'text/html', body: html };
      }
      if (pathname !== '/api/timedtext') return undefined;
      const events = talk.lines.map((line, i) => ({
        tStartMs: i * LINE_SECONDS * 1000,
        dDurationMs: LINE_SECONDS * 1000 - 100,
        segs: [{ utf8: said(line, from) }],
      }));
      return { type: 'application/json', body: JSON.stringify({ events }) };
    },
    onError,
  );
  await intercept(
    worker,
    'https://api.openai.com',
    ({ postData = '{}' }) => {
      // The sentences are the last line of what the user says: a list of { i, t }.
      const { messages = [] } = JSON.parse(postData);
      const asked = messages.find(({ role }) => role === 'user')?.content ?? '';
      const reply = JSON.parse(asked.slice(asked.lastIndexOf('\n') + 1)).map(({ i, t }) => {
        const line = talk.lines.find((entry) => said(entry, from) === t);
        if (!line) throw new Error(`no translation in talk.json for "${t}"`);
        return { i, t: line[to] };
      });
      const event = (delta, finish_reason) =>
        `data: ${JSON.stringify({ id: 'demo', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      const content = JSON.stringify(reply);
      const body = `${event({ role: 'assistant', content }, null)}${event({}, 'stop')}data: [DONE]\n\n`;
      return { type: 'text/event-stream', body };
    },
    onError,
  );

  // Last of all shots: from here on, Settings says that OpenAI is set up.
  await navigate(`chrome-extension://${extensionId}/options.html`);
  const stored = await evaluate(
    page,
    `chrome.runtime.sendMessage({ id: Date.now(), type: 'secrets.set', data: { provider: 'openai', key: 'demo' }, timestamp: Date.now() })`,
  );
  if (!stored || stored.err || stored.res?.ok === false) {
    fail(`could not set up the demo engine: ${JSON.stringify(stored)}`);
  }
  await page.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: 'light' },
      // The list is at its place at once.
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ],
  });
  // An id has 11 characters.
  await navigate('https://www.youtube.com/watch?v=demo-talk-1');
  if (problem) fail(problem);
  // Nothing is translated for a tab that is not on view.
  await page.send('Page.bringToFront');
  await evaluate(page, `standAt(${at}, ${length})`);

  // The video stands still, and then only the list asks for translations. The captions in the
  // player show the same ones, so the list is open in every shot.
  await click(
    await until('the list button', () =>
      evaluate(page, `${center}(document.querySelector('[data-et="captions-list-button"]'))`),
    ),
  );
  await until('the translated list', () =>
    inList(`(root) => {
      const view = root.querySelector('.l').getBoundingClientRect();
      const rows = [...root.querySelectorAll('.r')].filter((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return bottom > view.top && top < view.bottom;
      });
      return rows.length > 1 && rows.every((row) => row.className === 'r');
    }`),
  );
  const shown = JSON.stringify(said(talk.lines[SHOWN], from));
  await until('the translated captions', () =>
    inShadow(
      page,
      'captions',
      `(root) => root.querySelector('.o').textContent === ${shown} && !!root.querySelector('.t').textContent`,
    ),
  );
  // Off the buttons, and nothing is fading any more.
  const settle = async () => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 620 });
    await sleep(500);
  };
  await settle();

  if (shots.has('captions')) {
    const box = await evaluate(
      page,
      `(() => {
        const player = document.querySelector('#movie_player');
        // No white corners on a dark page.
        player.style.borderRadius = '0';
        const { x, y, width, height } = player.getBoundingClientRect();
        return { x, y, width, height };
      })()`,
    );
    await save('captions', box, 1);
    await evaluate(page, `document.querySelector('#movie_player').style.borderRadius = ''`);
  }
  if (shots.has('transcript')) {
    const isWhole = await inList(`(root) => {
      const view = root.querySelector('.l').getBoundingClientRect();
      const lines = [...root.querySelectorAll('.r .b > *')].map((e) => e.getBoundingClientRect());
      const current = root.querySelector('.r[aria-current]').getBoundingClientRect();
      return current.top > view.top && !lines.some((r) => r.top < view.top && r.bottom > view.top);
    }`);
    if (!isWhole) fail('the first line in view is cut off: shorten the first lines in talk.json');
    await save('transcript');
  }
  if (shots.has('captions-article')) {
    await clickInList('#article');
    await clickInList('.e button');
    await until('the article', () =>
      inList(`(root) =>
        root.querySelectorAll('.t .s').length === ${talk.lines.length} &&
        !root.querySelector('.t .u, .t .q') &&
        root.querySelector('.f').hidden`),
    );
    await settle();
    await save('captions-article');
  }
}

async function main() {
  for (const name of shots) if (!SHOTS.has(name)) fail(`unknown shot "${name}"`);
  if (!existsSync(articleFile)) fail(`no article at ${articleFile}`);
  if (onYouTube) {
    if (!talk.title[args.article]) fail(`talk.json has no captions in "${args.article}"`);
    // The article's translation is there in one language only.
    const to = otherLanguage(args.article);
    if (!args.target?.startsWith(to)) {
      fail(`with --article ${args.article}, the YouTube shots need a --target in "${to}"`);
    }
  }
  const browser = chromePath();
  mkdirSync(outDir, { recursive: true });
  const extDir = prepareExtension();
  const server = await serveArticles();
  const articleURL = `http://127.0.0.1:${server.address().port}/article-${args.article}.html`;
  const port = 9300 + Math.floor(Math.random() * 500);
  const profileDir = mkdtempSync(join(tmpdir(), 'et-shots-profile-'));
  const chrome = spawn(
    browser,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      `--load-extension=${extDir}`,
      `--disable-extensions-except=${extDir}`,
      '--use-mock-keychain',
      '--password-store=basic',
      '--headless=new',
      '--no-first-run',
      '--hide-scrollbars',
      // A second net under intercept(), for a direct connection only: a proxy does not heed it.
      ...(onYouTube
        ? ['--host-resolver-rules=MAP www.youtube.com ~NOTFOUND, MAP api.openai.com ~NOTFOUND']
        : []),
    ],
    { stdio: 'ignore' },
  );
  let launchError;
  chrome.once('error', (error) => {
    launchError = error;
  });
  const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

  try {
    // Our service worker: other built-in workers can show up first, some without `chrome`.
    let worker;
    let extensionId;
    for (let i = 0; i < 100 && !worker && !launchError; i++) {
      await sleep(200);
      const targets = await list().catch(() => []);
      for (const t of targets.filter((x) => x.type === 'service_worker')) {
        const candidate = await connect(t.webSocketDebuggerUrl).catch(() => null);
        if (!candidate) continue;
        const ours = await evaluate(
          candidate,
          `typeof chrome !== 'undefined' && !!chrome.runtime?.getManifest && JSON.stringify(chrome.runtime.getManifest().web_accessible_resources ?? []).includes('page-runtime.js')`,
        ).catch(() => false);
        if (ours) {
          worker = candidate;
          extensionId = new URL(t.url).host;
          break;
        }
        candidate.close();
      }
    }
    if (launchError) fail(`could not start the browser: ${launchError.message}`);
    if (!worker) fail('the extension did not start');

    const pageTarget = (await list()).find((t) => t.type === 'page');
    const page = await connect(pageTarget.webSocketDebuggerUrl);
    const viewport = (view) =>
      page.send('Emulation.setDeviceMetricsOverride', {
        ...view,
        deviceScaleFactor: SCALE,
        mobile: false,
      });
    const navigate = async (url) => {
      await page.send('Page.navigate', { url });
      await sleep(1500);
    };
    const save = async (name, clip, scale = SCALE) => {
      const reply = await page.send('Page.captureScreenshot', {
        format: 'png',
        ...(clip ? { clip: { ...clip, scale } } : {}),
      });
      const file = join(outDir, `${prefix}-${name}.png`);
      writeFileSync(file, Buffer.from(reply.result.data, 'base64'));
      console.log('saved', file);
    };
    const hover = async (x, y) => {
      for (const dy of [0, 1, 2, 3]) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y + dy });
        await sleep(120);
      }
    };
    // The content scripts' messaging (webext-core) format, sent to the top frame.
    const tell = (type, data) =>
      evaluate(
        worker,
        `(async () => {
          const [tab] = await chrome.tabs.query({ active: true });
          return chrome.tabs.sendMessage(tab.id, { id: Date.now(), type: ${JSON.stringify(type)}, data: ${JSON.stringify(data ?? null)}, timestamp: Date.now() }, { frameId: 0 });
        })()`,
      );
    const isleRect = async () => {
      const value = await evaluate(
        page,
        `document.documentElement.querySelector('et-isle')?.getAttribute('data-et-rect') ?? ''`,
      );
      const [x, y, width, height] = value.split(',').map(Number);
      return value ? { x, y, width, height } : null;
    };

    await viewport(VIEW);

    if (args.target) {
      // config.patch is for extension pages only, so send it from the settings page.
      await navigate(`chrome-extension://${extensionId}/options.html`);
      const reply = await evaluate(
        page,
        `chrome.runtime.sendMessage({ id: Date.now(), type: 'config.patch', data: [{ path: 'language.target', value: ${JSON.stringify(args.target)} }], timestamp: Date.now() })`,
      );
      if (!reply || reply.err || reply.res?.ok === false) {
        fail(`could not set the target language: ${JSON.stringify(reply)}`);
      }
    }

    if (['page', 'page-isle', 'isle', 'only'].some((s) => shots.has(s))) {
      await navigate(articleURL);
      await tell('page.toggle');
      // Wait until the translations stop arriving.
      let count = -1;
      for (let i = 0, stable = 0; i < 60 && stable < 3; i++) {
        await sleep(500);
        const now = await evaluate(page, `document.querySelectorAll('et-tr').length`);
        stable = now > 0 && now === count ? stable + 1 : 0;
        count = now;
      }
      if (count <= 0) fail('nothing was translated');
      await sleep(800);
      if (shots.has('page')) await save('page');

      if (shots.has('page-isle') || shots.has('isle')) {
        const dot = await isleRect();
        if (!dot) fail('the control bar did not appear');
        await hover(dot.x + dot.width / 2, dot.y + dot.height / 2);
        await sleep(1000);
        if (shots.has('page-isle')) await save('page-isle');
        const open = await isleRect();
        if (shots.has('isle') && open) {
          // Room for the shadow and the side the tips open towards.
          const pad = 24;
          const x = Math.max(0, open.x - 220);
          const y = Math.max(0, open.y - pad);
          await save('isle', {
            x,
            y,
            width: Math.min(VIEW.width, open.x + open.width + pad) - x,
            height: Math.min(VIEW.height, open.y + open.height + pad) - y,
          });
        }
        await hover(300, 120);
        await sleep(800);
      }

      if (shots.has('only')) {
        await tell('page.setMode', 'translation');
        await sleep(1500);
        await save('only');
        await tell('page.setMode', 'bilingual');
        await sleep(800);
      }
    }

    if (shots.has('card')) {
      await navigate(articleURL);
      const selected = await evaluate(
        page,
        `(() => {
          const word = ${JSON.stringify(args.word)};
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.data.indexOf(word);
            if (at < 0) continue;
            node.parentElement.scrollIntoView({ block: 'center' });
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            return getSelection().toString();
          }
          return '';
        })()`,
      );
      if (!selected) fail(`"${args.word}" is not in article-${args.article}.html`);
      // As the context menu does: with the text, the card does not depend on the page having
      // the focus, which a headless page may not.
      await tell('selection.open', { selectionText: selected, frameId: 0 });
      await sleep(5000);
      await save('card');
    }

    if (shots.has('options')) {
      await viewport(OPTIONS_VIEW);
      // The README shows Settings in the dark theme, whatever this computer uses.
      await page.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      await navigate(`chrome-extension://${extensionId}/options.html`);
      // Section names come from the interface locale's own copy, so match by position.
      const sections = await evaluate(
        page,
        `[...document.querySelectorAll('nav button, nav a, [role=tab]')].map((b) => b.textContent.trim())`,
      );
      for (const [name, index] of [
        ['options-general', 0],
        ['options-services', 1],
      ]) {
        await evaluate(
          page,
          `[...document.querySelectorAll('nav button, nav a, [role=tab]')][${index}]?.click()`,
        );
        await sleep(900);
        console.log(`${name}: ${sections[index]}`);
        const height = await evaluate(page, 'document.documentElement.scrollHeight');
        await viewport({ ...OPTIONS_VIEW, height: Math.max(OPTIONS_VIEW.height, height) });
        await sleep(300);
        await save(name);
        await viewport(OPTIONS_VIEW);
      }
    }

    if (onYouTube) {
      await viewport(YOUTUBE_VIEW);
      await shootYouTube({ page, worker, extensionId, navigate, save });
    }
  } finally {
    const exited = new Promise((done) => chrome.once('exit', done));
    chrome.kill('SIGTERM');
    await Promise.race([exited, sleep(5000)]);
    server.close();
    rmSync(extDir, { recursive: true, force: true });
    rmSync(profileDir, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(`shoot: ${error.expected ? error.message : error.stack}`);
  process.exitCode = 1;
}
