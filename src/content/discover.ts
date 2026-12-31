import {
  isDisplayBreak,
  isFormula,
  isInlineElement,
  isPositioned,
  isSkipped,
  OWN_TAG,
  type StyleReader,
} from './dom-rules';
import { isVerbatim, type Segment, segment } from './segment';
import { classifyText, collapseWhitespace } from './text';

// Finds translation units: leaf blocks (no block descendants) and inline runs
// inside mixed blocks. Post-order with an explicit stack (no recursion limits)
// and time slices, so huge pages never block the main thread.

export interface Unit {
  kind: 'block' | 'run';
  /** The block itself, or the parent of a run (a run can be all a positioned element holds). */
  root: Element;
  /** The unit's content: all children of a block, or a run's contiguous siblings. */
  nodes: Node[];
  seg: Segment;
  /** Found, but never sent: the reason. Absent on an ordinary unit. */
  skipped?: 'long';
}

export interface DiscoverOptions {
  readStyle: StyleReader;
  /** Called every few elements; resolves after yielding the main thread when the slice is used up. */
  pace?: () => Promise<void> | undefined;
  /** Stops early (session ended). */
  cancelled?: () => boolean;
  /** An element passed over with all it holds; it may be hidden only for now. */
  onSkipped?: (el: Element) => void;
}

const MAX_DEPTH = 512;
const PACE_EVERY = 64;

/** Slicer: yields when more than `sliceMs` passed since the last yield. */
export function createPacer(
  sliceMs = 8,
  now: () => number = () => performance.now(),
  yieldNow: () => Promise<void> = defaultYield,
): () => Promise<void> | undefined {
  let started = now();
  return () => {
    if (now() - started < sliceMs) return undefined;
    return yieldNow().then(() => {
      started = now();
    });
  };
}

function defaultYield(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * The positioned elements (hidden skip links, corner badges) that hold every word of `nodes`
 * worth translating, or undefined when some of it is in the flow. A number beside them does not
 * count: of "38" and a hidden "minutes", the translation would show the number alone.
 * What counts as words follows `segment`.
 */
function positionedHosts(nodes: readonly Node[], readStyle: StyleReader): Element[] | undefined {
  const hosts: Element[] = [];
  let inFlow = '';
  /** False once something in the flow has to be kept whole. */
  const read = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      inFlow += node.nodeValue ?? '';
      return true;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return true;
    const el = node as Element;
    if (isVerbatim(el)) return !isFormula(el) && !el.textContent?.trim();
    if (isSkipped(el)) return true;
    if (isPositioned(readStyle(el))) {
      hosts.push(el);
      return true;
    }
    return [...el.childNodes].every(read);
  };
  if (!nodes.every(read) || hosts.length === 0) return undefined;
  return classifyText(inFlow, inFlow.length) === 'noise' ? hosts : undefined;
}

/**
 * The units of one block or run. Words that are all in positioned elements are found there
 * instead: a translation next to such an element would open an empty line in the page, and
 * its copy of the element would cover the original.
 */
function makeUnits(
  kind: Unit['kind'],
  root: Element,
  content: readonly Node[],
  readStyle: StyleReader,
): Unit[] {
  // An old translation is about to go: a new one must not be placed after it.
  const nodes = content.filter((node) => node.nodeName !== OWN_TAG);
  // First as a whole: the "MB" beside a "12" is not worth more by itself.
  const unit = makeUnit(kind, root, nodes);
  if (!unit) return [];
  const hosts = positionedHosts(nodes, readStyle);
  return (
    hosts?.flatMap((host) => makeUnits('run', host, [...host.childNodes], readStyle)) ?? [unit]
  );
}

/** The file or folder an address in a code repository is for (GitHub, GitLab, Gitee, Forgejo). */
const REPO_FILE = /\/(?:tree|blob|src\/(?:branch|tag|commit))\/[^/]+\/(.+)$/;
const MAX_NAME_CHARS = 255;

/** Whether `name` is what the address ends in: one or more whole parts of the file's path. */
function endsInName(pathname: string, name: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  const file = REPO_FILE.exec(collapseWhitespace(path).replace(/\/$/, ''))?.[1];
  return file !== undefined && `/${file}`.endsWith(`/${name}`);
}

/** Whether a link on GitHub is for the person called `name`: to their profile or their commits. */
function isPerson({ hostname, pathname, search }: HTMLAnchorElement, name: string): boolean {
  if (hostname !== 'github.com') return false;
  return pathname === `/${name}` || new URLSearchParams(search).get('author') === name;
}

/**
 * The name of a file, a folder or a person in a repository and nothing else. `docs` or `claude`
 * reads like any other word: what tells is its link, or, in the title of a folder's page, the
 * page's address.
 */
function isRepoName(root: Element, nodes: readonly Node[], plain: string): boolean {
  if (plain.length > MAX_NAME_CHARS) return false;
  const name = collapseWhitespace(plain).trim().replace(/\/$/, '');
  if (!name) return false;
  // Not looked for from the root: a run's root also holds the links of other runs.
  const links = nodes.flatMap((node) =>
    node instanceof Element ? [node, ...node.querySelectorAll('a')] : [],
  );
  // On the prototype, as in `isFormula`: a form's field can be named "closest".
  const closest = (selector: string) => Element.prototype.closest.call(root, selector);
  const around = closest('a');
  if (around) links.push(around);
  if (
    links.some(
      (el) =>
        el instanceof HTMLAnchorElement && (endsInName(el.pathname, name) || isPerson(el, name)),
    )
  )
    return true;
  return !!closest('h1') && endsInName(location.pathname, name);
}

function makeUnit(kind: Unit['kind'], root: Element, nodes: Node[]): Unit | undefined {
  if (nodes.length === 0) return undefined;
  const seg = segment(nodes);
  const verdict = classifyText(seg.prose, seg.text.length);
  if (verdict === 'noise' || isRepoName(root, nodes, seg.plain)) return undefined;
  return verdict === 'long'
    ? { kind, root, nodes, seg, skipped: 'long' }
    : { kind, root, nodes, seg };
}

export async function discoverUnits(root: Element, options: DiscoverOptions): Promise<Unit[]> {
  const { readStyle } = options;
  const units: Unit[] = [];
  const blockish = new WeakMap<Element, boolean>();
  const inline = (el: Element) => isInlineElement(el, readStyle);
  type Frame = { el: Element; depth: number; exiting: boolean };
  const stack: Frame[] = [{ el: root, depth: 0, exiting: false }];
  let steps = 0;

  while (stack.length > 0) {
    if (options.cancelled?.()) return units;
    steps += 1;
    if (steps % PACE_EVERY === 0) {
      const wait = options.pace?.();
      if (wait) await wait;
    }
    const frame = stack.pop() as Frame;
    const { el } = frame;
    if (!frame.exiting) {
      if (frame.depth > MAX_DEPTH) {
        // A boundary: neither scanned nor pulled into an ancestor's unit.
        blockish.set(el, true);
        continue;
      }
      if (el !== root && isSkipped(el)) {
        if (isDisplayBreak(el, readStyle)) blockish.set(el, true);
        options.onSkipped?.(el);
        continue;
      }
      stack.push({ ...frame, exiting: true });
      const children = el.children;
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child) stack.push({ el: child, depth: frame.depth + 1, exiting: false });
      }
      continue;
    }

    // A child never visited (added after this element was entered) is a boundary, unless
    // it is skipped; an inline parent ignores it, as before.
    const selfInline = el !== root && inline(el);
    let childBlockish = false;
    for (const child of el.children) {
      if (blockish.get(child) ?? (!selfInline && !isSkipped(child))) {
        childBlockish = true;
        break;
      }
    }
    const isBlockish = !selfInline || childBlockish;
    blockish.set(el, isBlockish);
    if (!isBlockish) continue;

    if (!childBlockish) {
      units.push(...makeUnits('block', el, [...el.childNodes], readStyle));
      continue;
    }
    // Mixed block: runs of text and inline children, split by block children.
    let run: Node[] = [];
    const flush = () => {
      units.push(...makeUnits('run', el, run, readStyle));
      run = [];
    };
    for (const child of el.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const childEl = child as Element;
        if (
          (blockish.get(childEl) ?? !isSkipped(childEl)) ||
          (isSkipped(childEl) && !inline(childEl))
        ) {
          flush();
          continue;
        }
      }
      run.push(child);
    }
    flush();
  }
  return units;
}
