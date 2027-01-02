// Smoke e2e harness: the built extension in a headless Chrome for Testing, driven over raw
// CDP (no dependencies). One browser-level WebSocket with flattened sessions: new pages and
// our service worker are auto-attached paused, set up, then resumed; a restarted worker keeps
// its session but starts paused again, so it is re-armed (Fetch) and resumed on every new
// context. Pages are intercepted as well, so no request leaves unmocked and unlisted.
// Plan: docs/plans/e2e-smoke.md.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach } from 'vitest';
import { findChrome } from '../../scripts/lib/find-chrome.mjs';
import { WELCOME_SAMPLES } from '../../src/entrypoints/options/welcome-sample';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD = join(ROOT, '.output/chrome-mv3');
const FIXTURES = join(ROOT, 'tests/fixtures');
const RESULTS = join(ROOT, 'test-results/e2e');
const GOOGLE = 'https://translate.googleapis.com/';
/** The official OpenAI endpoint (a required host permission); only POST chat completions. */
const OPENAI_CHAT = 'https://api.openai.com/v1/chat/completions';
/** The welcome page's sample texts (M4-F): their requests are kept apart (fulfillGoogle). */
const SAMPLE_TEXTS: ReadonlySet<string> = new Set(Object.values(WELCOME_SAMPLES));
/** Answered with tests/fixtures/youtube-watch.html and the test's caption files. */
const YOUTUBE = 'https://www.youtube.com/';
/** Requests the worker may make for real: its own files and the fixture server. */
const LOCAL = /^(chrome-extension:|http:\/\/127\.0\.0\.1[:/])/;
const FLAGS = [
  '--headless=new --remote-debugging-port=0 --no-first-run --no-default-browser-check',
  '--use-mock-keychain --password-store=basic --disable-background-networking',
  '--disable-component-update --hide-scrollbars --window-size=1280,800',
]
  .join(' ')
  .split(' ');

export type UiLocale = 'en' | 'zh_CN' | 'zh_TW';
export interface LaunchOptions {
  /** Keep only this `_locales` folder and make it the default: forces the interface language. */
  ui?: UiLocale;
  /** Browser `--lang` (Chrome honours it on Linux only). */
  lang?: string;
  /** Load an unchanged copy of the build (pair with `lang`); `ui` is ignored. */
  raw?: boolean;
  /**
   * Keep the welcome page a first install opens (M4-F), reloaded once every request is
   * intercepted. By default launch closes it, and the test page is the only tab.
   */
  keepWelcome?: boolean;
}

/**
 * Per text: a translation, an HTTP status for the whole request, or undefined for the default.
 * May return a promise: the request then waits (a slow service) until it settles. The second
 * argument tells the endpoint apart: `html` for POST /t with format=html, `single` for GET /single.
 */
type GoogleReply = string | number | undefined;
export type GoogleHandler = (
  text: string,
  request: { html: boolean; single: boolean },
) => GoogleReply | Promise<GoogleReply>;
type Point = { x: number; y: number };
// biome-ignore lint/suspicious/noExplicitAny: CDP payloads are untyped JSON
type Json = Record<string, any>;

/**
 * One OpenAI-compatible chat request as the mock reads it. `format` follows the prompt
 * (src/lib/translate/prompt.ts): `batch` when the user message carries the JSON array of
 * `{ i, t }` (page translation), `text` for the plain-text prompt between the BEGIN / END
 * marker lines (stream requests: the selection card). `texts` are the source texts.
 * `glossary` is the term array the user message starts with (M4-C), when it has one.
 */
export interface LlmRequest {
  body: Json;
  system: string;
  user: string;
  format: 'batch' | 'text';
  texts: string[];
  glossary?: Json[];
}

/**
 * The whole reply content (streamed as SSE: a JSON array for `batch`, plain text for
 * `text`), an HTTP status for the request, or undefined for the default (mockTranslate on
 * every text).
 */
type LlmReply = string | number | undefined;
export type LlmHandler = (request: LlmRequest) => LlmReply | Promise<LlmReply>;

/**
 * The caption file for one request of the fake YouTube player (`/api/timedtext?…`): the
 * response body, which may take its time.
 */
export type CaptionsHandler = (query: URLSearchParams) => string | Promise<string>;

export interface ExtPageOptions {
  /** Script run in the page before any of its own (Page.addScriptToEvaluateOnNewDocument). */
  preload?: string;
}

export interface ExtPage {
  evaluate<T = unknown>(expression: string): Promise<T>;
  /** runtime.sendMessage in webext-core format; resolves to the handler's Result. */
  send<T = unknown>(type: string, data?: unknown): Promise<T>;
  /** A raw trusted input event in this page (CDP `Input.dispatchMouseEvent` / `KeyEvent`). */
  input(method: 'Input.dispatchKeyEvent' | 'Input.dispatchMouseEvent', params: Json): Promise<void>;
  close(): Promise<void>;
}

export interface Harness {
  extensionId: string;
  /** The id of the test page's tab. */
  tabId: number;
  /**
   * Google requests seen (POST /t and GET /single), every `q` they carried and, at the same
   * index as each `q`, its request's target language (`tl`). The welcome page's sample (M4-F)
   * is never in these: the page opens on every launch and its request can arrive at any time,
   * so each sample text goes to `samples` instead, answered by `mockSample` (never by a test's
   * handler).
   */
  google: {
    count: number;
    texts: string[];
    targets: string[];
    samples: { text: string; target: string }[];
  };
  /** The names of the files pages asked the browser to save; none is ever written. */
  downloads: string[];
  /** Replaces the Google handler; no argument restores the default. */
  mockGoogle(handler?: GoogleHandler): void;
  /** OpenAI chat requests seen (POST /v1/chat/completions), in order, as the mock read them. */
  llm: { count: number; requests: LlmRequest[] };
  /** Replaces the OpenAI handler; no argument restores the default. */
  mockLlm(handler?: LlmHandler): void;
  /** Clears errors, unmocked requests, downloads, the worker log and the Google and OpenAI counters. */
  resetLogs(): void;
  /** Loads tests/fixtures/<fixture> in the test tab (a new document even for the same URL). */
  openPage(fixture: string): Promise<void>;
  /** Loads tests/fixtures/youtube-watch.html in the test tab, as a page of www.youtube.com. */
  openYouTube(captions: CaptionsHandler): Promise<void>;
  /** Evaluates in the test page's main world (awaits promises, returns by value). */
  evaluate<T = unknown>(expression: string): Promise<T>;
  /**
   * Evaluates in the extension's content-script world of the test page's top frame (the
   * isolated world: page scripts cannot see what is changed there). Waits for that world to
   * exist, as the content script is injected after the page loads.
   */
  evalInContentWorld<T = unknown>(expression: string): Promise<T>;
  /** Overrides the test page's viewport size (CDP device metrics) until clearViewport(). */
  setViewport(width: number, height: number): Promise<void>;
  clearViewport(): Promise<void>;
  /** Evaluates in the extension service worker. */
  sw<T = unknown>(expression: string): Promise<T>;
  /** tabs.sendMessage to the test page's top frame; resolves to the handler's Result. */
  tell<T = unknown>(type: string, data?: unknown): Promise<T>;
  /** Opens an extension page (e.g. options.html) in its own window. */
  extPage(path: string, options?: ExtPageOptions): Promise<ExtPage>;
  /** The URL of every page target (tabs and windows), as CDP reports it now. */
  pageUrls(): Promise<string[]>;
  /** Waits for a page the browser opened itself (e.g. the popup) and attaches to it. */
  waitForExtPage(path: string): Promise<ExtPage>;
  /**
   * Runs `fn` (a function expression, given the shadow root) on the shadow root of the first
   * element with this tag name in the test page, closed roots included. `tag[attr]` also
   * requires the attribute (the text box bubble is a `div[data-et]`), `tag[attr=value]` its value.
   */
  shadow<T = unknown>(tagName: string, fn: string): Promise<T>;
  /**
   * Lets `at` (by default the fixture origin) read and write the clipboard, for as long as the
   * browser runs (CDP Browser.grantPermissions). It allows writing without a click, too.
   */
  grantClipboard(at?: string): Promise<void>;
  /** Stops the worker; the next event restarts it, interception included. */
  stopServiceWorker(): Promise<void>;
  /**
   * Reloads the extension, as an update would: pages already open keep their old content
   * scripts, now cut off from the extension; the new worker is armed when this resolves.
   * Close extension pages first (the reload replaces them with a new tab), and do not `tell`
   * an old page afterwards (it never answers); look at its DOM instead.
   */
  reloadExtension(): Promise<void>;
  /** A trusted click (CDP input) at a selector's centre or at viewport coordinates. */
  trustedClick(target: string | Point): Promise<void>;
  /**
   * A raw trusted input event (CDP `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent`), or
   * text committed as an input method would (`Input.insertText`).
   */
  input(
    method:
      | 'Input.dispatchKeyEvent'
      | 'Input.dispatchMouseEvent'
      | 'Input.imeSetComposition'
      | 'Input.insertText',
    params: Json,
  ): Promise<void>;
  errors: string[];
  unmocked: string[];
  assertNoErrors(): void;
  saveArtifacts(name: string): Promise<void>;
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Truthy<T> = Exclude<T, null | undefined | false | 0 | ''>;

/** Polls until `fn` returns a truthy value (and resolves to it); errors count as "not yet". */
export async function waitFor<T>(
  fn: () => T | Promise<T>,
  { timeout = 10_000, interval = 100, message = 'condition' } = {},
): Promise<Truthy<T>> {
  const end = Date.now() + timeout;
  for (;;) {
    let last: unknown;
    try {
      last = await fn();
      if (last) return last as Truthy<T>;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) {
      const detail = last instanceof Error ? last.message : JSON.stringify(last);
      throw new Error(`timed out after ${timeout}ms waiting for ${message} (last: ${detail})`);
    }
    await sleep(interval);
  }
}

/**
 * The default mock translation: "【MOCK】" plus the source with Latin letters upper-cased.
 * Not the verbatim source: a reply containing a source sentence counts as an echo
 * (src/lib/translate/echo.ts), is retried on /single and never cached. Inline tags and
 * entities are kept, so links and code survive.
 */
export function mockTranslate(text: string): string {
  return `【MOCK】${text.replace(/(<[^>]*>|&#?\w+;)|[a-z]+/g, (m, keep) => keep ?? m.toUpperCase())}`;
}

/** The reply to the welcome page's sample: the mock translation, tagged with its target. */
export function mockSample(text: string, target: string): string {
  return `[${target}] ${mockTranslate(text)}`;
}

/** The body of a paused request: inline, or (when Chrome left it out) its base64 entries. */
function postBody(request: Json): string {
  if (typeof request.postData === 'string') return request.postData;
  const entries: Json[] = request.postDataEntries ?? [];
  return entries.map((entry) => Buffer.from(entry.bytes ?? '', 'base64').toString('utf8')).join('');
}

/**
 * Reads a chat request the way the extension builds it (src/lib/translate/codec.ts,
 * renderMessages): a `text` user message is the source between the BEGIN and END marker
 * lines; a `batch` one is a lead-in line, then the JSON array of `{ i, t }`. Either may start
 * with two glossary lines (src/lib/translate/prompt.ts): a lead-in, then the term array.
 */
function readLlmRequest(body: Json): LlmRequest {
  const messages: Json[] = Array.isArray(body.messages) ? body.messages : [];
  const content = (role: string) => String(messages.find((m) => m.role === role)?.content ?? '');
  const system = content('system');
  const user = content('user');
  let rest = user;
  let glossary: Json[] | undefined;
  if (user.startsWith('Glossary for this request')) {
    const lines = user.split('\n');
    try {
      glossary = JSON.parse(lines[1] ?? '');
    } catch {}
    rest = lines.slice(2).join('\n');
  }
  // What was said before the sentences of an article: two lines, too.
  if (rest.startsWith('Earlier sentences')) rest = rest.split('\n').slice(2).join('\n');
  const text = /^-----BEGIN [^\n]*-----\n([\s\S]*)\n-----END [^\n]*-----$/.exec(rest);
  if (text) return { body, system, user, format: 'text', texts: [text[1] ?? ''], glossary };
  let items: unknown = [];
  try {
    items = JSON.parse(rest.slice(rest.indexOf('\n') + 1));
  } catch {}
  const texts = Array.isArray(items) ? items.map((item: Json) => String(item?.t ?? '')) : [];
  return { body, system, user, format: 'batch', texts, glossary };
}

/** The default reply: every text through mockTranslate, in the format the prompt asks for. */
function defaultLlmReply({ format, texts }: LlmRequest): string {
  if (format === 'text') return mockTranslate(texts[0] ?? '');
  return JSON.stringify(texts.map((t, i) => ({ i, t: mockTranslate(t) })));
}

/** A complete Chat Completions stream: the content in small deltas, `stop`, then [DONE]. */
function sseBody(content: string): string {
  const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
  const chunk = (delta: Json, finish: string | null) => ({
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const parts = [chunk({ role: 'assistant', content: '' }, null)];
  // By code point, so a delta never splits a surrogate pair.
  const chars = [...content];
  for (let at = 0; at < chars.length; at += 24) {
    parts.push(chunk({ content: chars.slice(at, at + 24).join('') }, null));
  }
  parts.push(chunk({}, 'stop'));
  return `${parts.map(event).join('')}data: [DONE]\n\n`;
}

/** Chrome's id for an unpacked extension: SHA-256 of its real path, hex digits mapped to a-p. */
function extensionIdFor(dir: string): string {
  const hex = createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join('');
}

function copyBuild(dir: string, ui: UiLocale | undefined) {
  if (!existsSync(join(BUILD, 'manifest.json'))) {
    throw new Error(`no build at ${BUILD}; run npm run build first`);
  }
  cpSync(BUILD, dir, { recursive: true });
  if (!ui) return;
  const locales = join(dir, '_locales');
  if (!existsSync(join(locales, ui))) throw new Error(`the build has no _locales/${ui}`);
  for (const locale of readdirSync(locales)) {
    if (locale !== ui) rmSync(join(locales, locale), { recursive: true });
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  manifest.default_locale = ui;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
}

type Listener = (method: string, params: Json, sessionId?: string) => void;

async function connect(url: string) {
  const ws = new WebSocket(url);
  await new Promise((done, reject) => {
    ws.onopen = done;
    ws.onerror = () => reject(new Error(`cannot connect to ${url}`));
  });
  let next = 0;
  const waiting = new Map<number, (message: Json) => void>();
  const listeners: Listener[] = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (typeof message.id !== 'number') {
      for (const listen of listeners) listen(message.method, message.params, message.sessionId);
      return;
    }
    const reply = waiting.get(message.id);
    if (typeof reply === 'function') reply(message);
  };
  ws.onclose = () => {
    for (const settle of waiting.values()) settle({ error: { message: 'CDP connection closed' } });
  };
  const send = (method: string, params: Json = {}, sessionId?: string) =>
    new Promise<Json>((done, fail) => {
      if (ws.readyState !== WebSocket.OPEN) throw new Error('CDP connection closed');
      const id = ++next;
      const timer = setTimeout(() => settle({ error: { message: 'timed out' } }), 15_000);
      const settle = (message: Json) => {
        clearTimeout(timer);
        waiting.delete(id);
        if (message.error) fail(new Error(`CDP ${method}: ${message.error.message}`));
        else done(message.result ?? {});
      };
      waiting.set(id, settle);
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send, on: (listen: Listener) => listeners.push(listen), close: () => ws.close() };
}

/** Starts a browser with a copy of the build. On failure everything started is cleaned up. */
export async function launch(options: LaunchOptions = {}): Promise<Harness> {
  const cleanup: (() => unknown)[] = [];
  const close = async () => {
    // Each step on its own: a step that throws (even synchronously) must not skip the rest.
    for (const step of cleanup.splice(0).reverse()) {
      try {
        await step();
      } catch {}
    }
  };
  try {
    return await start(options, cleanup, close);
  } catch (error) {
    await close();
    throw error;
  }
}

async function start(
  options: LaunchOptions,
  cleanup: (() => unknown)[],
  close: () => Promise<void>,
): Promise<Harness> {
  const chromePath = findChrome();
  const tempDir = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };
  const extDir = tempDir('et-e2e-ext-');
  copyBuild(extDir, options.raw ? undefined : (options.ui ?? 'en'));
  const extensionId = extensionIdFor(extDir);
  const profileDir = tempDir('et-e2e-profile-');

  // Fixtures (flat, .html only); a silent favicon keeps the console clean.
  const server = createServer((req, res) => {
    const name = /^\/([\w-]+\.html)(?:\?.*)?$/.exec(req.url ?? '')?.[1];
    const file = name ? join(FIXTURES, name) : '';
    if (!file || !existsSync(file)) res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end();
    else res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(file));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanup.push(() => new Promise((done) => server.close(done)));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const args = [
    `--user-data-dir=${profileDir}`,
    `--load-extension=${extDir}`,
    `--disable-extensions-except=${extDir}`,
    ...FLAGS,
    // Second line of defence: nothing but the fixture server resolves.
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ];
  // Linux builds may take the interface language from the environment instead of --lang.
  const env = options.lang
    ? { ...process.env, LANGUAGE: options.lang.replace('-', '_') }
    : process.env;
  if (options.lang) args.push(`--lang=${options.lang}`);
  if (process.platform === 'linux' || process.env.CI) args.push('--no-sandbox');
  const chrome = spawn(chromePath, [...args, 'about:blank'], { stdio: 'ignore', env });
  let exited: string | undefined;
  chrome.once('error', (error) => {
    exited = error.message;
  });
  chrome.once('exit', (code) => {
    exited ??= `exit code ${code}`;
  });
  cleanup.push(async () => {
    if (exited) return;
    const gone = new Promise((done) => chrome.once('exit', () => done(true)));
    chrome.kill('SIGTERM');
    if (await Promise.race([gone, sleep(5000)])) return;
    // Wait for the kill too, so the profile is not removed under a live browser.
    chrome.kill('SIGKILL');
    await Promise.race([gone, sleep(5000)]);
  });

  // DevTools writes its port and browser path here once it listens.
  const portFile = join(profileDir, 'DevToolsActivePort');
  const [rawPort = '', rawPath = ''] = await waitFor(
    () => {
      if (exited) throw new Error(`the browser did not start: ${exited}`);
      const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n') : [];
      return lines[1] ? lines : undefined;
    },
    { timeout: 20_000, message: 'DevToolsActivePort' },
  );
  // Chrome writes this file itself and we only ever connect to localhost, but validate
  // strictly so file content can never steer the URL somewhere else.
  const port = /^\d{1,5}$/.test(rawPort) ? Number.parseInt(rawPort, 10) : 0;
  if (port < 1 || port > 65535) throw new Error(`invalid port in DevToolsActivePort: ${rawPort}`);
  if (!/^\/devtools\/browser\/[0-9a-f-]+$/i.test(rawPath)) {
    throw new Error(`invalid browser path in DevToolsActivePort: ${rawPath}`);
  }
  const cdp = await connect(`ws://127.0.0.1:${port}${rawPath}`);
  cleanup.push(() => cdp.close());

  const errors: string[] = [];
  const unmocked: string[] = [];
  const swLog: string[] = [];
  const downloads: string[] = [];
  const google = {
    count: 0,
    texts: [] as string[],
    targets: [] as string[],
    samples: [] as { text: string; target: string }[],
  };
  let handler: GoogleHandler | undefined;
  const llm = { count: 0, requests: [] as LlmRequest[] };
  let llmHandler: LlmHandler | undefined;
  let captionsHandler: CaptionsHandler | undefined;
  /**
   * Targets launch() closes itself (the welcome page): their set-up commands failing as they
   * close, and anything they log from then on, are not the test's errors.
   */
  const closing = new Set<string>();
  /** Sessions we set up, by id; `page` is the test page (chosen in start-up), `sw` our worker. */
  const sessions = new Map<string, { targetId: string; label: string }>();
  let pageSession: string | undefined;
  let swSession: string | undefined;
  /** The extension's isolated worlds in the test page: execution context id -> frame id. */
  const contentWorlds = new Map<number, string>();
  /** Whether the worker runs with interception on; stops are counted for stopServiceWorker. */
  let swReady = false;
  let swStops = 0;
  /** Set once the browser is in developer mode, which a reload needs (see reloadExtension). */
  let developerMode = false;

  const evaluateIn = async <T>(sessionId: string, expression: string): Promise<T> => {
    const params = { expression, awaitPromise: true, returnByValue: true };
    const reply = await cdp.send('Runtime.evaluate', params, sessionId);
    const details = reply.exceptionDetails;
    if (details) throw new Error(details.exception?.description ?? details.text);
    return reply.result?.value as T;
  };

  const fulfillGoogle = async (requestId: string, request: Json, sessionId: string) => {
    const url = new URL(request.url);
    const single = url.pathname.endsWith('/single');
    const html = !single && url.searchParams.get('format') === 'html';
    const query = single ? url.searchParams : new URLSearchParams(request.postData ?? '');
    const texts = query.getAll('q');
    const target = url.searchParams.get('tl') ?? '';
    // The welcome page's sample stays out of the counters and the test's handler, whenever it
    // comes (its first try may reach the worker before interception and be retried later).
    const counted = texts.filter((text) => !SAMPLE_TEXTS.has(text));
    for (const text of texts) {
      if (SAMPLE_TEXTS.has(text)) google.samples.push({ text, target });
    }
    if (counted.length > 0) {
      google.count += 1;
      google.texts.push(...counted);
      for (const _text of counted) google.targets.push(target);
    }
    const replies = await Promise.all(
      texts.map(async (text) =>
        SAMPLE_TEXTS.has(text)
          ? mockSample(text, target)
          : ((await handler?.(text, { html, single })) ?? mockTranslate(text)),
      ),
    );
    const status = replies.find((reply) => typeof reply === 'number');
    const body = status ? '' : JSON.stringify(single ? [[[replies[0], 'en']]] : replies);
    return fulfill(requestId, sessionId, status ?? 200, 'application/json; charset=utf-8', body);
  };

  const fulfill = (
    requestId: string,
    sessionId: string,
    responseCode: number,
    contentType: string,
    body: string,
  ) => {
    const responseHeaders = [{ name: 'content-type', value: contentType }];
    const params = { requestId, responseCode, responseHeaders };
    const encoded = Buffer.from(body).toString('base64');
    // A slow reply can arrive after its request was cancelled (the page stopped): not an error.
    return cdp
      .send('Fetch.fulfillRequest', { ...params, body: encoded }, sessionId)
      .catch((error: Error) => {
        if (!/Invalid InterceptionId/.test(error.message)) throw error;
        return {};
      });
  };

  const fulfillLlm = async (requestId: string, request: Json, sessionId: string) => {
    let body: Json = {};
    try {
      body = JSON.parse(postBody(request));
    } catch {}
    const parsed = readLlmRequest(body);
    llm.count += 1;
    llm.requests.push(parsed);
    const reply = (await llmHandler?.(parsed)) ?? defaultLlmReply(parsed);
    if (typeof reply === 'number') {
      const error = JSON.stringify({ error: { message: `mock HTTP ${reply}`, type: 'e2e' } });
      return fulfill(requestId, sessionId, reply, 'application/json', error);
    }
    return fulfill(requestId, sessionId, 200, 'text/event-stream; charset=utf-8', sseBody(reply));
  };

  const fulfillYouTube = async (requestId: string, request: Json, sessionId: string) => {
    const url = new URL(request.url);
    if (url.pathname === '/watch') {
      const html = readFileSync(join(FIXTURES, 'youtube-watch.html'), 'utf8');
      return fulfill(requestId, sessionId, 200, 'text/html; charset=utf-8', html);
    }
    if (url.pathname === '/api/timedtext' && captionsHandler) {
      const body = await captionsHandler(url.searchParams);
      return fulfill(requestId, sessionId, 200, 'application/json; charset=utf-8', body);
    }
    if (url.pathname !== '/favicon.ico') unmocked.push(request.url);
    return fulfill(requestId, sessionId, 404, 'text/plain', '');
  };

  const intercept = (sessionId: string) =>
    cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);

  /** Interception on, then resume: the worker counts as ready only after both. */
  const armWorker = async (sessionId: string) => {
    await intercept(sessionId);
    await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    swSession = sessionId;
    swReady = true;
  };

  const onAttached = async ({ sessionId, targetInfo, waitingForDebugger }: Json) => {
    const { type, url, targetId } = targetInfo;
    const ours = type === 'service_worker' && url.startsWith(`chrome-extension://${extensionId}/`);
    try {
      if (!ours && type !== 'page') return;
      // The test page is relabelled `page` once start-up has picked it (by target id).
      sessions.set(sessionId, { targetId, label: ours ? 'sw' : `page ${url}` });
      const domains = ['Runtime.enable', 'Log.enable'];
      await Promise.all(domains.map((method) => cdp.send(method, {}, sessionId)));
      // Pages are intercepted too (the test page with its content script, extension pages):
      // an unmocked request from them is failed and listed like one from the worker.
      if (ours) await armWorker(sessionId);
      else await intercept(sessionId);
    } finally {
      if (waitingForDebugger) await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    }
  };

  const onRequest = ({ requestId, request }: Json, sessionId: string) => {
    if (request.url.startsWith(GOOGLE)) return fulfillGoogle(requestId, request, sessionId);
    if (request.url === OPENAI_CHAT && request.method === 'POST') {
      return fulfillLlm(requestId, request, sessionId);
    }
    if (request.url.startsWith(YOUTUBE)) return fulfillYouTube(requestId, request, sessionId);
    if (LOCAL.test(request.url)) return cdp.send('Fetch.continueRequest', { requestId }, sessionId);
    unmocked.push(request.url);
    return cdp.send('Fetch.failRequest', { requestId, errorReason: 'NameNotResolved' }, sessionId);
  };

  /** Is this session still ours to report on (attached, and not a page we are closing)? */
  const heard = (sessionId: string) => {
    const entry = sessions.get(sessionId);
    return entry !== undefined && !closing.has(entry.targetId);
  };
  cdp.on((method, params, sessionId = '') => {
    const label = heard(sessionId) ? sessions.get(sessionId)?.label : undefined;
    const fromSw = label === 'sw';
    const report = (error: Error) => {
      // A target can close in the middle of its set-up (a closed window, a stopped worker).
      if (heard(params.sessionId ?? sessionId)) errors.push(`${method}: ${error.message}`);
    };
    if (method === 'Target.attachedToTarget') onAttached(params).catch(report);
    else if (method === 'Browser.downloadWillBegin') downloads.push(params.suggestedFilename);
    else if (method === 'Target.detachedFromTarget') {
      sessions.delete(params.sessionId);
      if (params.sessionId === swSession) swReady = false;
    } else if (sessionId === pageSession && method === 'Runtime.executionContextCreated') {
      const { id, origin: contextOrigin, auxData } = params.context;
      if (auxData?.type === 'isolated' && contextOrigin === `chrome-extension://${extensionId}`) {
        contentWorlds.set(id, auxData.frameId);
      }
    } else if (sessionId === pageSession && method === 'Runtime.executionContextDestroyed') {
      contentWorlds.delete(params.executionContextId);
    } else if (sessionId === pageSession && method === 'Runtime.executionContextsCleared') {
      contentWorlds.clear();
    } else if (
      fromSw &&
      /^(Inspector.targetCrashed|Runtime.executionContextsCleared)$/.test(method)
    ) {
      // A stopped worker keeps its session and reports a "crash"; a restart clears contexts.
      if (swReady) swStops += 1;
      swReady = false;
    } else if (fromSw && method === 'Runtime.executionContextCreated') {
      armWorker(sessionId).catch(report);
    } else if (method === 'Runtime.exceptionThrown' && label) {
      const d = params.exceptionDetails;
      const text = d.exception?.description ?? d.text;
      errors.push(`${label}: ${text}`);
      if (fromSw) swLog.push(`[exception] ${text}`);
    } else if (method === 'Log.entryAdded' && label) {
      const { level, source, text, url } = params.entry;
      // Network errors are expected with mocked failures; unmocked requests are listed apart.
      if (level === 'error' && source !== 'network') errors.push(`${label}: ${text} ${url ?? ''}`);
      if (fromSw) swLog.push(`[log ${level}] ${text}`);
    } else if (method === 'Runtime.consoleAPICalled' && fromSw) {
      const text = params.args.map((a: Json) => a.value ?? a.description ?? a.type).join(' ');
      swLog.push(`[console.${params.type}] ${text}`);
    } else if (method === 'Fetch.requestPaused') {
      onRequest(params, sessionId).catch(report);
    }
  });

  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
  });
  // No test ever writes to the machine's download folder (the glossary export, M4-D, stubs the
  // download in the page and checks the file there); the name is told all the same.
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
  const page = () => {
    if (!pageSession) throw new Error('the test page is gone');
    return pageSession;
  };
  const evaluate = <T>(expression: string) => evaluateIn<T>(page(), expression);
  const workers = (method: string, params: Json = {}) =>
    cdp.send('ServiceWorker.enable', {}, page()).then(() => cdp.send(method, params, page()));
  const sw = async <T>(expression: string) => {
    // A stopped worker only restarts on an event; start it as the browser would.
    const scopeURL = `chrome-extension://${extensionId}/`;
    if (!swReady && swStops > 0) await workers('ServiceWorker.startWorker', { scopeURL });
    await waitFor(() => swReady, { message: 'the service worker' });
    return evaluateIn<T>(swSession ?? '', expression);
  };
  // Just after resuming, the worker's context can still lack the extension bindings.
  await waitFor(() => sw(`typeof chrome === 'object' && !!chrome.tabs`), {
    timeout: 15_000,
    message: 'the extension service worker',
  });
  const sessionOf = (targetId: string) =>
    [...sessions].find(([, entry]) => entry.targetId === targetId)?.[0];
  const pageTargets = async () =>
    ((await cdp.send('Target.getTargets')).targetInfos as Json[]).filter((t) => t.type === 'page');
  const tabCount = () => sw<number>('chrome.tabs.query({}).then((tabs) => tabs.length)');

  // A first install opens the welcome page (M4-F, docs/plans/m4f-onboarding.md section 4),
  // usually before CDP is attached. Found by its URL, then known by its target id.
  const welcomeUrl = `chrome-extension://${extensionId}/options.html?welcome`;
  let welcomeId: string;
  try {
    welcomeId = await waitFor(
      async () => (await pageTargets()).find((t) => t.url === welcomeUrl)?.targetId,
      { timeout: 5_000, message: 'the welcome page' },
    );
  } catch (error) {
    const urls = (await pageTargets().catch(() => [])).map((t) => t.url);
    throw new Error(
      `no welcome page (${welcomeUrl}) at start; open pages: ${JSON.stringify(urls)}. Perhaps ` +
        "this platform's first load does not report onInstalled with reason 'install' (see " +
        "docs/plans/m4f-onboarding.md section 4 and 'the most fragile assumption'). " +
        String(error),
    );
  }
  if (!options.keepWelcome) {
    closing.add(welcomeId);
    await cdp.send('Target.closeTarget', { targetId: welcomeId });
    // closeTarget can return while tabs.query still lists the tab.
    await waitFor(async () => (await tabCount()) === 1, {
      timeout: 5_000,
      message: 'the welcome page to close',
    });
    // Detached too, so no later step mistakes it for a live page.
    await waitFor(() => !sessionOf(welcomeId), {
      timeout: 2_000,
      message: 'the welcome page to detach',
    });
  }

  // The test page: the start-up about:blank tab, by target id (the URL a page reports when it
  // is attached, paused, can still be empty or about:blank for any new page).
  const blanks = (await pageTargets()).filter(
    (t) => t.targetId !== welcomeId && t.url === 'about:blank',
  );
  const testTarget = blanks[0]?.targetId;
  if (blanks.length !== 1 || !testTarget) {
    throw new Error(`expected one about:blank page at start, found ${blanks.length}`);
  }
  // Attached when auto-attach was set up; the short timeouts keep launch() under the hook timeout.
  pageSession = await waitFor(() => sessionOf(testTarget), {
    timeout: 2_000,
    message: 'the test page to attach',
  });
  sessions.set(pageSession, { targetId: testTarget, label: 'page' });
  await cdp.send('Page.enable', {}, pageSession);

  // The only other tab at start-up is the kept welcome page; extension pages open in windows
  // of their own.
  let welcomeSession: string | undefined;
  let welcomeTab: number | undefined;
  if (options.keepWelcome) {
    welcomeSession = await waitFor(() => sessionOf(welcomeId), {
      timeout: 2_000,
      message: 'the welcome page to attach',
    });
    const session = welcomeSession;
    welcomeTab = await waitFor(
      () => evaluateIn<number | undefined>(session, 'chrome.tabs.getCurrent().then((t) => t?.id)'),
      { timeout: 5_000, message: "the welcome page's tab" },
    );
  }
  const tabIds = await sw<number[]>('chrome.tabs.query({}).then((tabs) => tabs.map((t) => t.id))');
  const others = tabIds.filter((id) => id !== welcomeTab);
  const [tabId] = others;
  if (others.length !== 1 || tabId === undefined) {
    throw new Error(`expected one tab besides the welcome page at start, found ${others.length}`);
  }

  const message = (type: string, data: unknown) =>
    `{ id: Date.now(), type: ${JSON.stringify(type)}, data: ${JSON.stringify(data ?? null)}, timestamp: Date.now() }`;
  const unwrap = <T>(reply: Json | undefined): T => {
    if (!reply || reply.err) throw new Error(`message failed: ${JSON.stringify(reply?.err)}`);
    return reply.res as T;
  };

  /** Waits for a page target's session and wraps it as an ExtPage. */
  const attachExtPage = async (
    targetId: string,
    path: string,
    preload?: string,
  ): Promise<ExtPage> => {
    const sessionId = await waitFor(
      () => [...sessions].find(([, s]) => s.targetId === targetId)?.[0],
      { message: `${path} to attach` },
    );
    const run = <T>(expression: string) => evaluateIn<T>(sessionId, expression);
    if (preload !== undefined) {
      // The target was created blank: the script is in place before the page itself loads.
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: preload }, sessionId);
      const url = `chrome-extension://${extensionId}/${path}`;
      await cdp.send('Page.navigate', { url }, sessionId);
    }
    // A new target starts on about:blank, which is already "complete": wait for the page.
    const loaded = `location.pathname + location.search + location.hash === '/${path}' && document.readyState === 'complete' && !!globalThis.chrome?.runtime?.id`;
    await waitFor(() => run(loaded), { message: `${path} to load` });
    return {
      evaluate: run,
      send: async <T>(type: string, data?: unknown) =>
        unwrap<T>(await run<Json>(`chrome.runtime.sendMessage(${message(type, data)})`)),
      input: async (method, params) => {
        await cdp.send(method, params, sessionId);
      },
      close: async () => {
        // The page may have closed itself (the panel does once translation starts).
        await cdp.send('Target.closeTarget', { targetId }).catch((error: unknown) => {
          if (!/No target with given id|Target closed/i.test(String(error))) throw error;
        });
      },
    };
  };

  const open = async (url: string) => {
    // The test window is not the one the OS focuses: without this `document.hasFocus()` is
    // false, and the palette (like the selection shortcut) would not open.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, page());
    // A marker on the old document tells a reload of the same URL apart.
    await evaluate('window.__etStale = true');
    await cdp.send('Page.navigate', { url }, page());
    await waitFor(() => evaluate(`!window.__etStale && document.readyState === 'complete'`), {
      message: `${url} to load`,
    });
  };

  const harness: Harness = {
    extensionId,
    tabId,
    google,
    downloads,
    errors,
    unmocked,
    mockGoogle(next) {
      handler = next;
    },
    llm,
    mockLlm(next) {
      llmHandler = next;
    },
    resetLogs() {
      const lists = [
        errors,
        unmocked,
        downloads,
        swLog,
        google.texts,
        google.targets,
        llm.requests,
      ];
      for (const list of [...lists, google.samples]) list.length = 0;
      google.count = 0;
      llm.count = 0;
    },
    openPage: (fixture) => open(`${origin}/${fixture}`),
    async openYouTube(captions) {
      captionsHandler = captions;
      await open(`${YOUTUBE}watch`);
    },
    evaluate,
    async evalInContentWorld<T>(expression: string) {
      const contextId = await waitFor(
        async () => {
          const { frameTree } = await cdp.send('Page.getFrameTree', {}, page());
          // The newest: after a reload of the extension, the world of the old one is still listed.
          return [...contentWorlds].findLast(([, id]) => id === frameTree.frame.id)?.[0];
        },
        { message: "the content script's world" },
      );
      const params = { expression, contextId, awaitPromise: true, returnByValue: true };
      const reply = await cdp.send('Runtime.evaluate', params, page());
      const details = reply.exceptionDetails;
      if (details) throw new Error(details.exception?.description ?? details.text);
      return reply.result?.value as T;
    },
    async setViewport(width, height) {
      const metrics = { width, height, deviceScaleFactor: 1, mobile: false };
      await cdp.send('Emulation.setDeviceMetricsOverride', metrics, page());
    },
    async clearViewport() {
      await cdp.send('Emulation.clearDeviceMetricsOverride', {}, page());
    },
    sw,
    async tell<T>(type: string, data?: unknown) {
      // Retried only while the content script is not listening yet; once the message was
      // delivered any answer or other error is final, so non-idempotent messages never repeat.
      const send = `chrome.tabs.sendMessage(${tabId}, ${message(type, data)}, { frameId: 0 })`;
      // waitFor swallows callback errors and keeps polling, so a final error is returned as a
      // truthy `{ error }` (ending the poll) and rethrown below instead of thrown in the callback.
      const reply = await waitFor(
        async () => {
          try {
            return { value: await sw<Json>(send) };
          } catch (error) {
            if (/Receiving end does not exist|Could not establish connection/.test(String(error))) {
              return undefined;
            }
            return { error };
          }
        },
        { message: `an answer to ${type}` },
      );
      if ('error' in reply) throw reply.error;
      return unwrap<T>(reply.value);
    },
    async extPage(path, { preload } = {}) {
      const url =
        preload === undefined ? `chrome-extension://${extensionId}/${path}` : 'about:blank';
      const { targetId } = await cdp.send('Target.createTarget', { url, newWindow: true });
      return attachExtPage(targetId, path, preload);
    },
    async waitForExtPage(path) {
      const url = `chrome-extension://${extensionId}/${path}`;
      const targetId = await waitFor(
        async () => {
          const { targetInfos } = await cdp.send('Target.getTargets');
          return (targetInfos as Json[]).find((t) => t.type === 'page' && t.url === url)?.targetId;
        },
        { message: `${path} to open` },
      );
      // The browser opens popups itself and auto-attach does not reach them.
      if (![...sessions.values()].some((entry) => entry.targetId === targetId)) {
        await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      }
      return attachExtPage(targetId, path);
    },
    async shadow<T>(tagName: string, fn: string) {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, page());
      const [, name = tagName, attribute, value] =
        /^([\w-]+)(?:\[([\w-]+)(?:=([\w-]+))?\])?$/.exec(tagName) ?? [];
      const find = (node: Json): Json | undefined => {
        if (
          node.nodeName === name.toUpperCase() &&
          // Names and values by turns.
          (!attribute || (node.attributes ?? []).includes(attribute)) &&
          (!value || (node.attributes ?? []).includes(value)) &&
          node.shadowRoots?.length
        ) {
          return node;
        }
        const inner = [...(node.children ?? []), ...(node.shadowRoots ?? [])];
        if (node.contentDocument) inner.push(node.contentDocument);
        for (const child of inner) {
          const found = find(child);
          if (found) return found;
        }
        return undefined;
      };
      const shadowRoot = find(root)?.shadowRoots?.[0];
      if (!shadowRoot) throw new Error(`no <${tagName}> with a shadow root`);
      const { object } = await cdp.send(
        'DOM.resolveNode',
        { backendNodeId: shadowRoot.backendNodeId },
        page(),
      );
      const reply = await cdp.send(
        'Runtime.callFunctionOn',
        {
          objectId: object.objectId,
          functionDeclaration: `function () { return (${fn})(this); }`,
          awaitPromise: true,
          returnByValue: true,
        },
        page(),
      );
      if (reply.exceptionDetails) {
        const d = reply.exceptionDetails;
        throw new Error(d.exception?.description ?? d.text);
      }
      return reply.result?.value as T;
    },
    async grantClipboard(at = origin) {
      await cdp.send('Browser.grantPermissions', {
        origin: at,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      });
    },
    async stopServiceWorker() {
      const stops = swStops;
      await workers('ServiceWorker.stopAllWorkers');
      await waitFor(() => swStops > stops, { message: 'the service worker to stop' });
    },
    async reloadExtension() {
      if (!developerMode) {
        // Without developer mode the browser disables a command-line extension on reload.
        // chrome://extensions (attached like any page) can switch it on.
        const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://extensions' });
        const sessionId = await waitFor(
          () => [...sessions].find(([, entry]) => entry.targetId === targetId)?.[0],
          { message: 'chrome://extensions to attach' },
        );
        await waitFor(() => evaluateIn<boolean>(sessionId, '!!chrome.developerPrivate'), {
          message: 'chrome.developerPrivate',
        });
        const turnOn =
          'chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })';
        await evaluateIn(sessionId, turnOn);
        await cdp.send('Target.closeTarget', { targetId });
        developerMode = true;
      }
      const old = swSession;
      // Deferred, so that the answer leaves before the worker goes away.
      await sw('setTimeout(() => chrome.runtime.reload(), 20), true');
      await waitFor(() => !sessions.has(old ?? ''), { message: 'the old worker to go away' });
      await waitFor(() => swReady && swSession !== old, {
        timeout: 15_000,
        message: 'the reloaded worker',
      });
      await sw(`typeof chrome === 'object' && !!chrome.tabs`);
    },
    async trustedClick(target) {
      const point =
        typeof target === 'string'
          ? await evaluate<Point | null>(`(() => {
              const r = document.querySelector(${JSON.stringify(target)})?.getBoundingClientRect();
              return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
            })()`)
          : target;
      if (!point) throw new Error(`nothing to click at ${JSON.stringify(target)}`);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        const button = type === 'mouseMoved' ? 'none' : 'left';
        await cdp.send(
          'Input.dispatchMouseEvent',
          { type, ...point, button, clickCount: 1 },
          page(),
        );
      }
    },
    async input(method, params) {
      await cdp.send(method, params, page());
    },
    assertNoErrors() {
      const problems = [...errors, ...unmocked.map((url) => `unmocked request: ${url}`)];
      if (problems.length > 0) throw new Error(`browser errors:\n${problems.join('\n')}`);
    },
    async saveArtifacts(name) {
      const dir = join(RESULTS, name.replace(/[^\w.-]+/g, '_').slice(0, 120));
      mkdirSync(dir, { recursive: true });
      const log = [...swLog, '--- errors', ...errors, '--- unmocked', ...unmocked];
      writeFileSync(join(dir, 'sw.log'), `${log.join('\n')}\n`);
      const shot = await cdp.send('Page.captureScreenshot', {}, page()).catch(() => null);
      if (shot) writeFileSync(join(dir, 'page.png'), Buffer.from(shot.data, 'base64'));
      // A kept welcome page that is still open (keepWelcome) is shot too.
      if (welcomeSession && sessions.has(welcomeSession)) {
        const welcome = await cdp
          .send('Page.captureScreenshot', {}, welcomeSession)
          .catch(() => null);
        if (welcome) writeFileSync(join(dir, 'welcome.png'), Buffer.from(welcome.data, 'base64'));
      }
    },
    async pageUrls() {
      return (await pageTargets()).map((t) => String(t.url));
    },
    close,
  };

  // Only the welcome page's samples so far are dropped: their requests may have gone out
  // before interception. Errors stay, so a start-up error still fails assertNoErrors (the
  // closed welcome page itself is muted through `closing`).
  google.samples.length = 0;
  if (welcomeSession) {
    // Its first sample went out before interception (failed, then retried at some point): a
    // reload, now that everything is intercepted, sends it again for the test to see.
    const session = welcomeSession;
    await evaluateIn(session, 'window.__etStale = true');
    await cdp.send('Page.reload', {}, session);
    await waitFor(
      () =>
        evaluateIn<boolean>(
          session,
          `!window.__etStale && document.readyState === 'complete' && !!globalThis.chrome?.runtime?.id`,
        ),
      { timeout: 5_000, message: 'the welcome page to reload' },
    );
  }
  return harness;
}

/**
 * Per-test hooks: fresh logs and the default Google and OpenAI mocks before each test (a handler left
 * behind by a failed test must not reach the next one); after a failed attempt (a retry that passes
 * later included), artifacts in test-results/e2e/<test>, or <test>_retry_<n> for a retry, so
 * a failing retry keeps the first failure's; then, with `closeAfterEach`, the browser closed
 * (one hook, so the order is fixed).
 */
export function trackTests(current: () => Harness | undefined, { closeAfterEach = false } = {}) {
  beforeEach(() => {
    current()?.resetLogs();
    current()?.mockGoogle();
    current()?.mockLlm();
  });
  afterEach(async (context) => {
    const h = current();
    if (!h) return;
    try {
      const { state, retryCount = 0 } = context.task.result ?? {};
      const name = retryCount ? `${context.task.name} retry ${retryCount}` : context.task.name;
      if (state === 'fail') await h.saveArtifacts(name);
    } finally {
      if (closeAfterEach) await h.close();
    }
  });
}
