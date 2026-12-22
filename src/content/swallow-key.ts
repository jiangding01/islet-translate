/** The guard waits this long for the keyup, or for a sign that the key is still held. */
const GUARD_MS = 1000;

/**
 * After the keydown of `code` was ours: keeps the key's auto-repeats from the page while it is
 * held, and its keyup, once. In the window's capture phase, before any listener of a page that
 * waits for the event to come down. Returns the way to end it early.
 */
export function swallowKey(win: Window, code: string): () => void {
  const same = (event: KeyboardEvent) => (event.code || event.key) === code;
  const block = (event: KeyboardEvent) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const stop = () => {
    win.removeEventListener('keyup', onUp, true);
    win.removeEventListener('keydown', onRepeat, true);
    clearTimeout(timer);
  };
  const onUp = (event: KeyboardEvent) => {
    if (!same(event)) return;
    block(event);
    stop();
  };
  const onRepeat = (event: KeyboardEvent) => {
    if (!event.repeat || !same(event)) return;
    block(event);
    clearTimeout(timer);
    timer = setTimeout(stop, GUARD_MS);
  };
  let timer = setTimeout(stop, GUARD_MS);
  win.addEventListener('keyup', onUp, true);
  win.addEventListener('keydown', onRepeat, true);
  return stop;
}
