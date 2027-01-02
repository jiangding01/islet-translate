import { takesApiKey } from '@/lib/config/engine-fields';
import type { ConfigV1, Engine } from '@/lib/config/types';
import { type AppError, toAppError } from '@/lib/errors';
import { normalizeLanguage } from '@/lib/languages';
import type { EngineOption, EngineOptions } from '@/lib/messaging/protocol';
import { errorText } from '../error-text';
import { message } from '../i18n';
import type { CaptionsRuntime, CaptionsRuntimeDeps } from '../runtime-contract';
import { type Article, createArticle, isText, toBlocks } from './article';
import { askPlayer, type CapturedCaptions, captionsKey, textLanguage } from './bridge';
import { createCaptionsButton, createListButton } from './button';
import {
  type Entry,
  percentOf,
  type TakenVideo,
  toFileName,
  toMarkdown,
  toParagraph,
  toText,
} from './export';
import { type CaptionsPort, createFeed, type Feed, type Range } from './feed';
import { createCaptionsLayer } from './layer';
import { type ArticleAction, type ArticlePanel, createCaptionsPanel } from './panel';
import { parseCaptions } from './parse';
import { partOf, type Sentence, sentenceAt, toSentences, toWhole, type Whole } from './sentences';

// Ties the player to the caption box (docs/plans/m5-youtube-captions.md, section 3). `check`
// decides whether our captions show, from what the player says at that moment; `render` puts up
// the screen being spoken, and what goes with it of the translation of its sentence. Whenever
// anything is missing or fails, YouTube's own captions are what the viewer sees.
// The transcript (docs/plans/subtitle-article.md) shows the same sentences and translations, and
// goes its own way in `updatePanel`: it stays while the caption box is off, and the other way round.
// Its article (docs/plans/subtitle-article-pr2.md) is asked for by the reader only.
// Either can be taken along as it is (docs/plans/subtitle-export.md): that asks for nothing.

const PLAYER = '#movie_player';
const CC_BUTTON = '.ytp-subtitles-button';
const CHECK_MS = 500;
/** Dragging the progress bar seeks many times a second: nothing is sent until it settles. */
const SETTLE_MS = 300;
const NOTICE_MS = 6000;
/** The transcript waits this long for the captions of a video before it says there are none. */
const LOADING_MS = 10_000;
/** Bounds of the timer to the next sentence. */
const MIN_WAIT_MS = 40;
const MAX_WAIT_MS = 60_000;
/** `HTMLMediaElement.readyState`: below it, the video waits for data. */
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
/** With the video paused, nothing else tells of these. The first is YouTube's own. */
const PAGE_EVENTS = ['yt-navigate-finish', 'fullscreenchange'];
/** Screens translated as one. Chinese keeps to two lines or so; English runs much longer. */
const MAX_SCREENS = 3;
const MAX_SCREENS_ENGLISH = 2;
/** How long the browser has to take over a file. */
const DOWNLOAD_MS = 1000;

export interface CaptionsSessionOptions {
  deps: CaptionsRuntimeDeps;
  port: CaptionsPort;
  /** For the article alone. */
  articlePort: CaptionsPort;
  env: {
    win: Window & typeof globalThis;
    now?: () => number;
    shadowMode?: ShadowRootMode;
    /** Events the page makes up do not count; tests cannot make real ones. */
    trusted?: (event: Event) => boolean;
  };
}

/** The caption file on show. */
interface Current {
  key: string;
  videoId: string;
  file?: CapturedCaptions;
  /** What shows of the original at a time: a long sentence takes several. */
  screens: Sentence[];
  /** What is translated as one: how they are put together depends on the target language. */
  sentences?: Whole[];
  feed?: Feed;
  /** The requests an article of them takes. */
  blocks?: Range[];
  article?: Article;
}

/** What is in front in the transcript, to be taken along. */
interface Taken {
  video: TakenVideo;
  isArticle: boolean;
  entries: Entry[];
  /** Says that it is not all of it. */
  rest?: string;
}

/** A change here makes the translations we have the wrong ones. */
const settingsOf = ({ language, translation }: ConfigV1) =>
  JSON.stringify([language.target, translation.engine, translation.style]);

export function createCaptionsSession({
  deps,
  port,
  articlePort,
  env,
}: CaptionsSessionOptions): CaptionsRuntime {
  const { win } = env;
  const doc = win.document;
  // Not the wall clock, which may be set back.
  const now = env.now ?? (() => win.performance.now());
  const trusted = env.trusted ?? ((event) => event.isTrusted);
  const layer = createCaptionsLayer(doc, env.shadowMode);
  const toggle = createCaptionsButton(doc, onToggle);
  const listButton = createListButton(doc, onList);
  const panel = createCaptionsPanel(
    doc,
    {
      onJump: jump,
      onSettled: updatePanel,
      onRetry: retry,
      onTab,
      onArticle,
      onRetryBlock: (block) => void askArticle((article) => article.retry(block)),
      onCopy,
      onExport,
      onClose: onPanelClosed,
    },
    env.shadowMode,
  );

  let config: ConfigV1 | undefined;
  /** The setting, or what the switch in the player last said on this page. */
  let enabled = false;
  /** Clicks on the switch still being saved. */
  let saving = 0;
  let player: Element | undefined;
  let video: HTMLVideoElement | undefined;
  let button: Element | undefined;
  let inAd = false;
  let current: Current | undefined;
  /** Not in `current`, which is made anew with every file: in a pause nobody would ask again. */
  let named: TakenVideo | undefined;
  let captionsOn = false;
  let live = false;
  /** Our captions are up: the last check passed. */
  let showing = false;
  /** After `emptied`: the picture is gone but the player may still name the old video. */
  let loading = false;
  let lastCheck = 0;
  let settledAt = 0;
  /** `until` is set when it first shows: an advertisement may be running when it comes. */
  let notice: { text: string; until?: number } | undefined;
  /** Error codes already explained for this video. */
  const explained = new Set<string>();
  /** Files that threw while showing: not tried again, so nothing flickers. */
  const broken = new WeakSet<CapturedCaptions>();
  let timer: number | undefined;
  /** Looks at the transcript again once a jump has settled, or the captions took too long. */
  let panelTimer: number | undefined;
  /** Since when the transcript is without captions, and for which video. */
  let empty: { since: number; address: string | null } | undefined;
  /** What there is to write an article with, as last heard; either one or the other. */
  let engines: EngineOptions | undefined;
  let enginesError: AppError | undefined;
  /** Answers may come out of order: only the last question counts. */
  let enginesAsked = 0;
  /** Stops, and articles gone: whatever still waits to go on with one is off. */
  let halts = 0;
  let disposed = false;

  // ------------------------------------------------------------ the page

  const adObserver = new win.MutationObserver(() => {
    if (isAd() !== inAd) check();
  });
  const buttonObserver = new win.MutationObserver(() => check());
  // The theater mode, the window: the transcript stands beside the player.
  const sizeObserver = new win.ResizeObserver(() => placePanel());

  const isAd = () => player?.classList.contains('ad-showing') ?? false;

  const onVideo = (event: Event) => {
    if (disposed || !trusted(event)) return;
    switch (event.type) {
      case 'timeupdate':
        if (now() - lastCheck >= CHECK_MS) check();
        else {
          render();
          updatePanel();
        }
        return;
      case 'emptied':
        loading = true;
        hide();
        return updatePanel();
      case 'seeked':
        settledAt = now() + SETTLE_MS;
        if (video && showing) current?.feed?.seek(time(video), video.playbackRate);
        break;
    }
    check();
  };
  const VIDEO_EVENTS = [
    'timeupdate',
    'seeked',
    'play',
    'pause',
    'waiting',
    'ratechange',
    'emptied',
    'loadeddata',
  ];

  /** The player may build itself late or replace its parts: looked up on every check. */
  function bind() {
    const nextPlayer = doc.querySelector(PLAYER) ?? undefined;
    if (nextPlayer !== player) {
      hide();
      adObserver.disconnect();
      sizeObserver.disconnect();
      player = nextPlayer;
      if (player) {
        adObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
        sizeObserver.observe(player);
      }
    }
    const nextVideo = player?.querySelector('video') ?? undefined;
    if (nextVideo !== video) {
      for (const type of VIDEO_EVENTS) video?.removeEventListener(type, onVideo);
      video = nextVideo;
      for (const type of VIDEO_EVENTS) video?.addEventListener(type, onVideo);
      loading = true;
    }
    // Never from `loadeddata` alone: it comes once per video, perhaps before we were here. A jump
    // also drops the state, but sets no `loading`.
    if (video && video.readyState >= HAVE_CURRENT_DATA) loading = false;
    const nextButton = player?.querySelector(CC_BUTTON) ?? undefined;
    if (nextButton !== button) {
      buttonObserver.disconnect();
      button = nextButton;
      if (button) {
        buttonObserver.observe(button, { attributes: true, attributeFilter: ['aria-pressed'] });
      }
    }
  }

  // ------------------------------------------------------------ what shows

  function drop() {
    current?.feed?.dispose();
    dropArticle();
    current = undefined;
  }

  /** Not by the player's track, which it does not name while captions are off. */
  const isTarget = (file: CapturedCaptions) =>
    normalizeLanguage(textLanguage(file)) === config?.language.target;

  /**
   * Follows the player to another video or track. Unknown is not another: nothing is lost.
   * Whether our captions are to show; the transcript can do with less.
   */
  function follow(): boolean {
    const state = askPlayer(doc);
    const { videoId, title, track } = state ?? {};
    if (videoId && title) named = { id: videoId, title };
    if (videoId && current && videoId !== current.videoId) {
      drop();
      explained.clear();
      notice = undefined;
    }
    const wasOn = captionsOn;
    // No answer is not "off".
    if (state) {
      captionsOn = state.on;
      live = state.live;
    }
    if (!videoId || !track) return false;
    const key = captionsKey(videoId, track);
    if (current && current.key !== key) drop();
    current ??= { key, videoId, screens: [] };
    // Switching the captions off and on is how a viewer says "try again".
    if (captionsOn && !wasOn) current.feed?.resume();
    const file = deps.store.use(key);
    if (!file || broken.has(file)) return false;
    if (file !== current.file) {
      current.feed?.dispose();
      dropArticle();
      current = { key, videoId, file, screens: [] };
      const automatic = file.kind === 'asr';
      current.screens = toSentences(parseCaptions(file.body, automatic), automatic);
    }
    return captionsOn && !live && !isTarget(file) && current.screens.length > 0;
  }

  function sentencesOf(shown: Current, { language }: ConfigV1): Whole[] {
    shown.sentences ??= toWhole(
      shown.screens,
      language.target === 'en' ? MAX_SCREENS_ENGLISH : MAX_SCREENS,
    );
    return shown.sentences;
  }

  function feedOf(shown: Current, settings: ConfigV1): Feed {
    const { language, translation } = settings;
    shown.feed ??= createFeed({
      port,
      sentences: sentencesOf(shown, settings),
      source: (shown.file && normalizeLanguage(textLanguage(shown.file))) ?? 'auto',
      target: language.target,
      engine: translation.engine,
      now,
      onChange() {
        render();
        // Not `updatePanel`, which asks for more: a request that brought nothing ends here, too.
        drawPanel();
      },
      onStop: explain,
      onGone: dispose,
      onEnd: updatePanel,
    });
    return shown.feed;
  }

  function explain(error: AppError) {
    if (explained.has(error.code)) return;
    explained.add(error.code);
    notice = { text: message('captions.failed', errorText(error)) };
    render();
  }

  function noticeText(): string | undefined {
    // Kept for when someone can see it.
    if (!notice || doc.hidden) return undefined;
    if (notice.until === undefined) {
      notice.until = now() + NOTICE_MS;
      win.setTimeout(render, NOTICE_MS);
    }
    return now() < notice.until ? notice.text : undefined;
  }

  const time = (element: HTMLVideoElement) => element.currentTime * 1000;

  function hideCaptions() {
    showing = false;
    win.clearTimeout(timer);
    layer.hide();
  }

  function hide() {
    hideCaptions();
    toggle.hide();
    listButton.hide();
  }

  /** The captions there are to list, whether or not they show in the video. */
  const listed = () => (!live && current?.file && current.screens.length > 0 ? current : undefined);
  /** Not on the home page, where the video may go on in a corner. */
  const isWatching = () => win.location.pathname === '/watch';

  function showButtons(captions: boolean) {
    if (button && captions) toggle.show(button, enabled);
    else toggle.hide();
    // Before the switch, which stays next to CC.
    if (button && listed() && isWatching() && !doc.fullscreenElement) {
      listButton.show(toggle.element() ?? button, panel.isOpen());
    } else listButton.hide();
  }

  /** Runs `show`; if it throws, this file is given up and YouTube's captions come back. */
  function guarded(show: () => void) {
    try {
      show();
    } catch {
      if (current?.file) broken.add(current.file);
      hide();
    }
  }

  function check() {
    if (disposed) return;
    if (!deps.alive()) return dispose();
    if (!config) return;
    lastCheck = now();
    const settings = config;
    guarded(() => {
      bind();
      inAd = isAd();
      // During an advertisement the clock is the advertisement's, and so may the answers be.
      if (!enabled) current?.feed?.cancel();
      if (!player || !video || loading || inAd) return hide();
      const captions = follow();
      showButtons(captions);
      if (!captions || !current || !enabled) return hideCaptions();
      showing = true;
      render();
      if (showing && !video.paused && !doc.hidden && now() >= settledAt) {
        feedOf(current, settings).pump(time(video), video.playbackRate);
      }
    });
    updatePanel();
  }

  function render() {
    win.clearTimeout(timer);
    if (disposed || !showing) return;
    guarded(() => {
      if (!player || !video || !current?.file || !config) return hide();
      const { screens, sentences, feed, file } = current;
      const at = time(video);
      const index = sentenceAt(screens, at);
      const screen = screens[index];
      const spoken = screen !== undefined && at < screen.end;
      const whole = sentences && spoken ? sentenceAt(sentences, at) : -1;
      const translation = feed?.translation(whole);
      const parts = sentences?.[whole]?.screens;
      layer.show(player, {
        original: spoken ? screen.text : undefined,
        lang: textLanguage(file),
        translation:
          translation && screen && parts && partOf(translation, parts, parts.indexOf(screen)),
        target: config.language.target,
        notice: noticeText(),
      });
      const next = spoken ? screen.end : screens[index + 1]?.start;
      if (next === undefined || video.paused || video.readyState < HAVE_FUTURE_DATA) return;
      // Reads the clock again when it fires, rather than trusting its own.
      const wait = (next - at) / Math.max(0.25, video.playbackRate);
      timer = win.setTimeout(render, Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, wait)));
    });
  }

  // ------------------------------------------------------------ the transcript

  /**
   * The last video's captions are not this one's: an advertisement comes before the player can
   * say so. Only then is the address asked, which at other times may be behind the player.
   */
  function isStale(): boolean {
    if (!loading && !inAd) return false;
    const address = addressed();
    return !!address && !!current && address !== current.videoId;
  }

  const addressed = () => new URLSearchParams(win.location.search).get('v');

  function updatePanel() {
    // Nobody is going to read it. Found out here, as `check` ends early in an advertisement.
    if (isStale()) dropArticle();
    drawPanel(true);
  }

  function drawPanel(reads = false) {
    if (disposed || !config || !panel.isOpen()) return;
    // Whatever goes wrong here, the captions in the video go on.
    try {
      if (!isWatching()) return panel.close();
      const settings = config;
      const stale = isStale();
      const shown = stale ? undefined : listed();
      const file = shown?.file;
      const same = !!file && isTarget(file);
      const feed = shown?.feed;
      const problem = same ? undefined : feed?.problem();
      const sentences = shown && sentencesOf(shown, settings);
      const address = addressed();
      if (sentences || stale) empty = undefined;
      else if (empty?.address !== address || !empty) empty = { since: now(), address };
      const waited = empty ? now() - empty.since : 0;
      const expected = stale || (captionsOn && !live && !!current);
      const article = shown && !same ? articleOf(shown, settings) : undefined;
      panel.update({
        sentences,
        article,
        loading: expected && waited < LOADING_MS,
        lang: file ? textLanguage(file) : '',
        target: settings.language.target,
        translation: (index) => feed?.translation(index),
        waiting(index) {
          if (same || problem) return false;
          const status = feed ? feed.status(index) : sentences?.[index]?.plain ? 'done' : 'new';
          return status === 'new' || status === 'sent';
        },
        // The clock of an advertisement says nothing about the video.
        current:
          sentences && video && !loading && !inAd ? sentenceAt(sentences, time(video)) : undefined,
        problem: problem && message('captions.failed', errorText(problem)),
        dark: doc.documentElement.hasAttribute('dark'),
        covered: !!doc.fullscreenElement,
      });
      if (article && !engines && !enginesError && !enginesAsked && panel.tab() === 'article') {
        listEngines();
      }
      if (!reads) return;
      win.clearTimeout(panelTimer);
      if (!shown) {
        if (expected && waited < LOADING_MS) lookAgain(LOADING_MS - waited);
      } else if (!same) readAhead(shown, settings);
    } catch {
      panel.close();
    }
  }

  const lookAgain = (wait: number) => {
    panelTimer = win.setTimeout(updatePanel, wait);
  };

  /**
   * Has the lines on view translated. While nobody can see them nothing is sent, and what is on
   * its way is let finish: dropped, it would be paid for twice.
   */
  function readAhead(shown: Current, settings: ConfigV1) {
    if (doc.hidden || doc.fullscreenElement || loading || inAd) return;
    const wait = settledAt - now();
    if (wait > 0) return lookAgain(wait);
    const range = panel.range();
    if (range) feedOf(shown, settings).read(range);
  }

  function placePanel() {
    if (panel.isOpen()) panel.place(player);
  }

  function jump(index: number) {
    const sentence = current?.sentences?.[index];
    if (!sentence || !video || loading || isAd()) return;
    // Another video by now: its captions are on their way.
    if (askPlayer(doc)?.videoId !== current?.videoId) return check();
    // A little into it: a time between two samples may come out before the sentence.
    video.currentTime = (sentence.start + 10) / 1000;
    if (video.paused) {
      video.play()?.catch(() => {
        // The browser would not: the viewer can.
      });
    }
    // From the old sentence, the list would go there first.
    drawPanel();
    panel.follow();
  }

  function retry() {
    current?.feed?.retry();
    updatePanel();
  }

  // ------------------------------------------------------------ the article

  function dropArticle() {
    halts += 1;
    current?.article?.dispose();
    if (current) current.article = undefined;
  }

  const readyEngine = (id: Engine, list = engines) =>
    list?.options.find((option) => option.id === id && option.ready);

  /** The default engine if it is an AI engine, else the first one that is ready. */
  function articleEngine(): EngineOption | undefined {
    if (!engines || !config) return undefined;
    const { engine } = config.translation;
    return (
      (takesApiKey(engine) ? readyEngine(engine) : undefined) ??
      engines.options.find(({ id, ready }) => ready && takesApiKey(id))
    );
  }

  /** Resolves to what came of this very question, or to nothing when it failed. */
  async function listEngines(): Promise<EngineOptions | undefined> {
    enginesAsked += 1;
    const asked = enginesAsked;
    try {
      const list = await deps.listEngines();
      if (asked === enginesAsked) {
        engines = list;
        enginesError = undefined;
        drawPanel();
      }
      return list;
    } catch (error) {
      if (asked === enginesAsked) {
        engines = undefined;
        enginesError = toAppError(error);
        drawPanel();
      }
      return undefined;
    }
  }

  function blocksOf(shown: Current, settings: ConfigV1): Range[] {
    shown.blocks ??= toBlocks(sentencesOf(shown, settings));
    return shown.blocks;
  }

  /** What the panel shows of it; undefined when there is nothing to translate. */
  function articleOf(shown: Current, settings: ConfigV1): ArticlePanel | undefined {
    const blocks = blocksOf(shown, settings);
    if (blocks.length === 0) return undefined;
    if (shown.article) return { text: { parts: shown.article.parts() }, note: note(shown.article) };
    const engine = articleEngine();
    if (engine) {
      const count = sentencesOf(shown, settings).filter(isText).length;
      const text = message(
        'captions.articleIntro',
        engine.name,
        String(count),
        String(blocks.length),
      );
      return { intro: { text, action: 'start' } };
    }
    if (engines) return { intro: { text: message('captions.articleNeedsAi'), action: 'setUp' } };
    if (enginesError) return { intro: { text: errorText(enginesError), action: 'reload' } };
    return {};
  }

  function note(article: Article): ArticlePanel['note'] {
    const done = String(article.progress());
    const problem = article.problem();
    switch (article.state()) {
      case 'running':
        return { text: message('captions.articleRunning', done), action: 'stop', isProblem: false };
      case 'waiting':
        return { text: message('captions.articleWaiting'), action: 'stop', isProblem: false };
      case 'paused':
        return {
          text: message('captions.articlePaused', done),
          action: 'resume',
          isProblem: false,
        };
      case 'error':
        return {
          text: problem ? message('captions.failed', errorText(problem)) : '',
          action: 'retry',
          isProblem: true,
        };
      default:
        return undefined;
    }
  }

  function startArticle() {
    const engine = articleEngine();
    if (!current || current.article || !config || !engine) return;
    const shown = current;
    current.article = createArticle({
      port: articlePort,
      sentences: sentencesOf(shown, config),
      blocks: blocksOf(shown, config),
      source: (shown.file && normalizeLanguage(textLanguage(shown.file))) ?? 'auto',
      target: config.language.target,
      engine: engine.id,
      busy: () => showing && !video?.paused && !!config && takesApiKey(config.translation.engine),
      onChange: () => drawPanel(),
      onGone: dispose,
    });
    current.article.start();
  }

  /**
   * Goes on with the article, unless its engine is no longer there: then back to the start, to say
   * which one it would be now. Asked only here, so that an article to read is never lost to that.
   */
  async function askArticle(run: (article: Article) => void) {
    const article = current?.article;
    if (!article) return;
    const before = halts;
    const list = await listEngines();
    if (disposed || halts !== before || current?.article !== article) return;
    if (list && !readyEngine(article.engine, list)) dropArticle();
    else run(article);
    drawPanel();
  }

  function onTab() {
    if (panel.tab() === 'article') void listEngines();
    updatePanel();
  }

  function onArticle(action: ArticleAction) {
    switch (action) {
      case 'start':
        startArticle();
        break;
      case 'stop':
        halts += 1;
        current?.article?.stop();
        break;
      case 'resume':
      case 'retry':
        void askArticle((article) => article.start());
        return;
      case 'setUp':
        return deps.openSettings();
      case 'reload':
        void listEngines();
        return;
    }
    updatePanel();
  }

  // ------------------------------------------------------------ taking it along

  /** What is there already. Nothing is asked of the player: it may be busy with an advertisement. */
  function take(): Taken | undefined {
    if (disposed) return undefined;
    if (!deps.alive()) {
      dispose();
      return undefined;
    }
    const shown = isStale() ? undefined : listed();
    if (!shown?.file || !config) return undefined;
    const { videoId, file, article } = shown;
    const sentences = sentencesOf(shown, config);
    const video = named?.id === videoId ? named : { id: videoId, title: videoId };
    const sayRest = (count: number) => {
      const percent = percentOf(count, sentences.filter(isText).length);
      return percent === undefined ? undefined : message('captions.articlePaused', String(percent));
    };
    if (panel.tab() === 'captions') {
      const feed = isTarget(file) ? undefined : shown.feed;
      const entries = sentences.map(({ start, text }, index) => ({
        start,
        text,
        translation: feed?.translation(index),
      }));
      // Not by what there is to show: a name that stays as it is was dealt with, too.
      const done = sentences.filter((one, i) => isText(one) && feed?.status(i) === 'done').length;
      return { video, isArticle: false, entries, rest: sayRest(done) };
    }
    const paragraphs = (article?.parts() ?? []).flatMap((part) =>
      'sentences' in part ? [part.sentences] : [],
    );
    const last = paragraphs.at(-1)?.at(-1);
    if (!article || !last) return undefined;
    return {
      video,
      isArticle: true,
      entries: paragraphs.map((paragraph) => ({
        start: sentences[paragraph[0]?.index ?? 0]?.start ?? 0,
        text: toParagraph(paragraph.map(({ text }) => text)),
      })),
      // By how far it goes: filler is left out, and what comes early is not there yet.
      rest:
        article.state() === 'done'
          ? undefined
          : sayRest(sentences.slice(0, last.index + 1).filter(isText).length),
    };
  }

  async function onCopy(): Promise<boolean> {
    const taken = take();
    if (!taken) return false;
    try {
      // Within the click, which is what allows it: nothing may be awaited before.
      await win.navigator.clipboard.writeText(toText(taken.entries, !taken.isArticle, taken.rest));
      return true;
    } catch {
      return false;
    }
  }

  function onExport() {
    const taken = take();
    if (!taken) return;
    const { video, isArticle, entries, rest } = taken;
    const text = toMarkdown(video, entries, rest);
    const url = win.URL.createObjectURL(
      new win.Blob([text], { type: 'text/markdown;charset=utf-8' }),
    );
    // Not in the page: its click listeners need not know. (Chrome still tells the page of a
    // download, by the Navigation API.)
    const link = doc.createElement('a');
    link.href = url;
    link.download = toFileName(
      video.title,
      message(isArticle ? 'captions.article' : 'captions.list'),
    );
    link.click();
    win.setTimeout(() => win.URL.revokeObjectURL(url), DOWNLOAD_MS);
  }

  function onList(event: MouseEvent) {
    if (disposed || !trusted(event)) return;
    if (panel.isOpen()) return panel.close();
    empty = undefined;
    panel.open(player, listButton.element());
    check();
    // From the keyboard, a click has no count.
    if (event.detail === 0) panel.focus();
  }

  function onPanelClosed() {
    win.clearTimeout(panelTimer);
    current?.feed?.read();
    halts += 1;
    current?.article?.stop();
    if (!disposed) check();
  }

  // ------------------------------------------------------------ life

  function onToggle(event: MouseEvent) {
    if (disposed || !trusted(event)) return;
    enabled = !enabled;
    // Here at once, and in the settings if they can be written.
    check();
    if (disposed) return;
    saving += 1;
    const saved = () => {
      saving -= 1;
    };
    deps.setEnabled(enabled).then(saved, saved);
  }

  function onConfig(next: ConfigV1) {
    if (disposed) return;
    // Only a change of the setting itself overrules the switch, and not one that may be an
    // earlier click coming back: that would undo the later ones, and could ask for more.
    if (!saving && config?.captions.enabled !== next.captions.enabled) {
      enabled = next.captions.enabled;
    }
    const changed = config !== undefined && settingsOf(config) !== settingsOf(next);
    const retargeted = config?.language.target !== next.language.target;
    const restyled = config?.translation.style !== next.translation.style;
    const { engine } = next.translation;
    const switched = config?.translation.engine !== engine && takesApiKey(engine);
    config = next;
    // An article is in one voice. The engine it has stays, unless the reader chose another.
    if (retargeted || restyled || (switched && current?.article?.engine !== engine)) dropArticle();
    if (changed && current) {
      current.feed?.dispose();
      current.feed = undefined;
      // The same lines for another engine or style: the transcript keeps its place.
      if (retargeted) {
        current.sentences = undefined;
        current.blocks = undefined;
      }
    } else current?.feed?.resume();
    if (panel.tab() === 'article') void listEngines();
    check();
  }

  const onVisible = () => {
    if (doc.hidden) return;
    // Back from the settings page, perhaps with the key that was missing.
    current?.feed?.resume();
    if (panel.tab() === 'article') void listEngines();
    check();
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    win.clearTimeout(timer);
    current?.feed?.dispose();
    dropArticle();
    layer.dispose();
    toggle.hide();
    listButton.hide();
    panel.close();
    adObserver.disconnect();
    buttonObserver.disconnect();
    sizeObserver.disconnect();
    win.removeEventListener('resize', placePanel);
    for (const type of PAGE_EVENTS) doc.removeEventListener(type, check);
    for (const type of VIDEO_EVENTS) video?.removeEventListener(type, onVideo);
    doc.removeEventListener('visibilitychange', onVisible);
    deps.store.onChange(undefined);
    port.dispose();
    articlePort.dispose();
    try {
      unwatch();
    } catch {
      // The extension is gone, and the subscription with it.
    }
  }

  doc.addEventListener('visibilitychange', onVisible);
  win.addEventListener('resize', placePanel);
  for (const type of PAGE_EVENTS) doc.addEventListener(type, check);
  deps.store.onChange(check);
  const unwatch = deps.watchConfig(onConfig);
  deps.getConfig().then(
    (first) => {
      if (!config) onConfig(first);
    },
    () => {
      // Storage unavailable: a later change of the settings may still bring them.
    },
  );
  return { dispose };
}
