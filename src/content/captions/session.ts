import type { ConfigV1 } from '@/lib/config/types';
import type { AppError } from '@/lib/errors';
import { normalizeLanguage } from '@/lib/languages';
import { errorText } from '../error-text';
import { message } from '../i18n';
import type { CaptionsRuntime, CaptionsRuntimeDeps } from '../runtime-contract';
import { askPlayer, type CapturedCaptions, captionsKey, textLanguage } from './bridge';
import { createCaptionsButton } from './button';
import { type CaptionsPort, createFeed, type Feed } from './feed';
import { createCaptionsLayer } from './layer';
import { parseCaptions } from './parse';
import { partOf, type Sentence, sentenceAt, toSentences, toWhole, type Whole } from './sentences';

// Ties the player to the caption box (docs/plans/m5-youtube-captions.md, section 3). `check`
// decides whether our captions show, from what the player says at that moment; `render` puts up
// the screen being spoken, and what goes with it of the translation of its sentence. Whenever
// anything is missing or fails, YouTube's own captions are what the viewer sees.

const PLAYER = '#movie_player';
const CC_BUTTON = '.ytp-subtitles-button';
const CHECK_MS = 500;
/** Dragging the progress bar seeks many times a second: nothing is sent until it settles. */
const SETTLE_MS = 300;
const NOTICE_MS = 6000;
/** Bounds of the timer to the next sentence. */
const MIN_WAIT_MS = 40;
const MAX_WAIT_MS = 60_000;
/** `HTMLMediaElement.readyState`: below it, the video waits for data. */
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
/** Screens translated as one. Chinese keeps to two lines or so; English runs much longer. */
const MAX_SCREENS = 3;
const MAX_SCREENS_ENGLISH = 2;

export interface CaptionsSessionOptions {
  deps: CaptionsRuntimeDeps;
  port: CaptionsPort;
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
  /** With the sentences it translates: how they are put together depends on the target, too. */
  feed?: Feed & { sentences: Whole[] };
}

/** A change here makes the translations we have the wrong ones. */
const settingsOf = ({ language, translation }: ConfigV1) =>
  JSON.stringify([language.target, translation.engine, translation.style]);

export function createCaptionsSession({
  deps,
  port,
  env,
}: CaptionsSessionOptions): CaptionsRuntime {
  const { win } = env;
  const doc = win.document;
  // Not the wall clock, which may be set back.
  const now = env.now ?? (() => win.performance.now());
  const trusted = env.trusted ?? ((event) => event.isTrusted);
  const layer = createCaptionsLayer(doc, env.shadowMode);
  const toggle = createCaptionsButton(doc, onToggle);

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
  let captionsOn = false;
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
  let disposed = false;

  // ------------------------------------------------------------ the page

  const adObserver = new win.MutationObserver(() => {
    if (isAd() !== inAd) check();
  });
  const buttonObserver = new win.MutationObserver(() => check());

  const isAd = () => player?.classList.contains('ad-showing') ?? false;

  const onVideo = (event: Event) => {
    if (disposed || !trusted(event)) return;
    switch (event.type) {
      case 'timeupdate':
        if (now() - lastCheck >= CHECK_MS) check();
        else render();
        return;
      case 'emptied':
        loading = true;
        return hide();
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
      player = nextPlayer;
      if (player) adObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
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
    current = undefined;
  }

  /** Follows the player to another video or track. Unknown is not another: nothing is lost. */
  function follow(): boolean {
    const state = askPlayer(doc);
    const { videoId, track } = state ?? {};
    if (videoId && current && videoId !== current.videoId) {
      drop();
      explained.clear();
      notice = undefined;
    }
    const wasOn = captionsOn;
    // No answer is not "off".
    if (state) captionsOn = state.on;
    if (!videoId || !track) return false;
    const key = captionsKey(videoId, track);
    if (current && current.key !== key) drop();
    current ??= { key, videoId, screens: [] };
    // Switching the captions off and on is how a viewer says "try again".
    if (captionsOn && !wasOn) current.feed?.resume();
    if (!captionsOn || state?.live) return false;
    if (normalizeLanguage(textLanguage(track)) === config?.language.target) return false;
    const file = deps.store.use(key);
    if (!file || broken.has(file)) return false;
    if (file !== current.file) {
      current.feed?.dispose();
      current = { key, videoId, file, screens: [] };
      const automatic = file.kind === 'asr';
      current.screens = toSentences(parseCaptions(file.body, automatic), automatic);
    }
    return current.screens.length > 0;
  }

  function feedOf(shown: Current, { language, translation }: ConfigV1): Feed {
    if (shown.feed) return shown.feed;
    const sentences = toWhole(
      shown.screens,
      language.target === 'en' ? MAX_SCREENS_ENGLISH : MAX_SCREENS,
    );
    const feed = createFeed({
      port,
      sentences,
      source: (shown.file && normalizeLanguage(textLanguage(shown.file))) ?? 'auto',
      target: language.target,
      engine: translation.engine,
      now,
      onChange: render,
      onStop: explain,
      onGone: dispose,
    });
    shown.feed = { ...feed, sentences };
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
      if (!follow() || !current) return hide();
      if (button) toggle.show(button, enabled);
      else toggle.hide();
      if (!enabled) return hideCaptions();
      showing = true;
      render();
      if (showing && !video.paused && !doc.hidden && now() >= settledAt) {
        feedOf(current, settings).pump(time(video), video.playbackRate);
      }
    });
  }

  function render() {
    win.clearTimeout(timer);
    if (disposed || !showing) return;
    guarded(() => {
      if (!player || !video || !current?.file || !config) return hide();
      const { screens, feed, file } = current;
      const at = time(video);
      const index = sentenceAt(screens, at);
      const screen = screens[index];
      const spoken = screen !== undefined && at < screen.end;
      const whole = feed && spoken ? sentenceAt(feed.sentences, at) : -1;
      const translation = feed?.translation(whole);
      const parts = feed?.sentences[whole]?.screens;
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
    config = next;
    if (changed && current) {
      current.feed?.dispose();
      current.feed = undefined;
    } else current?.feed?.resume();
    check();
  }

  const onVisible = () => {
    if (doc.hidden) return;
    // Back from the settings page, perhaps with the key that was missing.
    current?.feed?.resume();
    check();
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    win.clearTimeout(timer);
    current?.feed?.dispose();
    layer.dispose();
    toggle.hide();
    adObserver.disconnect();
    buttonObserver.disconnect();
    for (const type of VIDEO_EVENTS) video?.removeEventListener(type, onVideo);
    doc.removeEventListener('visibilitychange', onVisible);
    deps.store.onChange(undefined);
    port.dispose();
    try {
      unwatch();
    } catch {
      // The extension is gone, and the subscription with it.
    }
  }

  doc.addEventListener('visibilitychange', onVisible);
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
