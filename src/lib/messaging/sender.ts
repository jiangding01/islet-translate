import type { ConfigRepository } from '@/lib/config/repository';
import type { ConfigChange, ConfigPath, ConfigSnapshot } from '@/lib/config/types';
import { withUserMessage } from '@/lib/error-messages';
import { type AppError, appError, type Result, toAppError } from '@/lib/errors';
import type { GlossaryRepository } from '@/lib/glossary/repository';
import type { GlossaryChange, GlossaryDraft, GlossaryEntry } from '@/lib/glossary/types';
import { handle } from './handle';

export interface MessageSenderLike {
  url?: string;
  tab?: { id?: number };
  frameId?: number;
}

export function forbiddenSenderError(): AppError {
  return appError('validation', 'validation/forbidden-sender', 'Sender is not allowed');
}

/**
 * True only for pages of this extension (popup, options): `extensionRoot` is
 * `browser.runtime.getURL('/')`. Content scripts report the web page's URL.
 */
export function isExtensionPageSender(
  sender: MessageSenderLike | undefined,
  extensionRoot: string,
): boolean {
  const url = sender?.url;
  return typeof url === 'string' && url.startsWith(extensionRoot);
}

export interface ConfigHandlerDeps {
  repo: Pick<ConfigRepository, 'patch' | 'reset'>;
  extensionRoot: string;
}

/** `config.patch` / `config.reset` handlers, restricted to extension pages. */
export function createConfigHandlers(deps: ConfigHandlerDeps) {
  const guard = (sender: MessageSenderLike | undefined) => {
    if (!isExtensionPageSender(sender, deps.extensionRoot)) throw forbiddenSenderError();
  };
  return {
    'config.patch': (
      sender: MessageSenderLike | undefined,
      changes: ConfigChange[],
    ): Promise<Result<ConfigSnapshot>> =>
      handle(() => {
        guard(sender);
        return deps.repo.patch(changes);
      })(),
    'config.reset': (
      sender: MessageSenderLike | undefined,
      paths: ConfigPath[] | undefined,
    ): Promise<Result<ConfigSnapshot>> =>
      handle(() => {
        guard(sender);
        return deps.repo.reset(paths);
      })(),
  };
}

const YOUTUBE = 'https://www.youtube.com/';

/**
 * `captions.setEnabled`: the only setting a content script may write (M5), so the switch in the
 * player can remember. From the top frame of a YouTube tab, and a boolean, or nothing happens.
 */
export function createCaptionsHandlers(deps: { repo: Pick<ConfigRepository, 'patch'> }) {
  return {
    'captions.setEnabled': (
      sender: MessageSenderLike | undefined,
      enabled: unknown,
    ): Promise<Result<null>> =>
      handle(async () => {
        const { url, tab, frameId } = sender ?? {};
        if (!url?.startsWith(YOUTUBE) || tab?.id === undefined || frameId !== 0) {
          throw forbiddenSenderError();
        }
        if (typeof enabled !== 'boolean') {
          throw appError('validation', 'validation/invalid-payload', 'Invalid captions switch');
        }
        await deps.repo.patch([{ path: 'captions.enabled', value: enabled }]);
        // The page learns nothing else about the settings.
        return null;
      })(),
  };
}

export interface GlossaryHandlerDeps {
  repo: Pick<GlossaryRepository, 'change'>;
  extensionRoot: string;
}

const WEB_PAGE = /^https?:\/\//;

/**
 * `glossary.change` (M4-C), restricted to extension pages like config writes, and `glossary.add`,
 * the selection card's: from the top frame of a web page's tab, one new entry and nothing else.
 */
export function createGlossaryHandlers(deps: GlossaryHandlerDeps) {
  return {
    'glossary.change': (
      sender: MessageSenderLike | undefined,
      change: GlossaryChange,
    ): Promise<Result<GlossaryEntry[]>> =>
      handle(() => {
        if (!isExtensionPageSender(sender, deps.extensionRoot)) throw forbiddenSenderError();
        return deps.repo.change(change);
      })(),
    'glossary.add': (
      sender: MessageSenderLike | undefined,
      entry: GlossaryDraft,
    ): Promise<Result<null>> =>
      handle(async () => {
        try {
          const { url, tab, frameId } = sender ?? {};
          if (!url || !WEB_PAGE.test(url) || tab?.id === undefined || frameId !== 0) {
            throw forbiddenSenderError();
          }
          await deps.repo.change({ type: 'add', entry });
        } catch (error) {
          // The page has no copy table: the words travel with the error.
          throw withUserMessage(toAppError(error));
        }
        // The page learns nothing of the glossary.
        return null;
      })(),
  };
}
