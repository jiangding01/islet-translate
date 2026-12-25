import { appError } from '@/lib/errors';
import { handle } from './handle';
import type { PaletteShortcuts } from './protocol';

/** What the handlers read of a message sender: the tab and frame the content script runs in. */
export interface PaletteSenderLike {
  tab?: { id?: number };
  frameId?: number;
}

export interface PaletteHandlerDeps {
  /** No page: the settings page as the browser opens it. Otherwise a new tab on that page. */
  openOptionsPage(page?: 'services' | 'glossary'): Promise<void>;
  /** `commands.getAll()`: `shortcut` is empty when the command has no key. */
  getAllCommands(): Promise<{ name?: string; shortcut?: string }[]>;
}

const SHORTCUT_NAMES = ['translate-page', 'translate-selection', 'open-palette'] as const;

/**
 * `options.open` and `shortcuts.get`: the palette's two narrow messages (the text box bubble
 * and the selection card send `options.open` too). Top frame of a tab only (like `page.status`); they read or
 * navigate, and touch no storage.
 */
export function createPaletteHandlers(deps: PaletteHandlerDeps) {
  const guard = (sender: PaletteSenderLike | undefined) => {
    if (sender?.tab?.id === undefined || sender.frameId !== 0) {
      throw appError('validation', 'validation/invalid-payload', 'Invalid sender');
    }
  };
  return {
    'options.open': handle(
      async (sender: PaletteSenderLike | undefined, args?: { page?: unknown } | null) => {
        guard(sender);
        const page = args?.page;
        // These two only: anything else is refused, not opened as the general page.
        if (page !== undefined && page !== 'services' && page !== 'glossary') {
          throw appError('validation', 'validation/invalid-payload', 'Invalid options page');
        }
        await deps.openOptionsPage(page);
        return null;
      },
    ),
    'shortcuts.get': handle(async (sender: PaletteSenderLike | undefined) => {
      guard(sender);
      const all = await deps.getAllCommands();
      const shortcuts: PaletteShortcuts = {
        'translate-page': '',
        'translate-selection': '',
        'open-palette': '',
      };
      for (const name of SHORTCUT_NAMES) {
        shortcuts[name] = all.find((command) => command.name === name)?.shortcut ?? '';
      }
      return shortcuts;
    }),
  };
}
