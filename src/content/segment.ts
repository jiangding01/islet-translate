import { isFormula, isSkipped, VERBATIM_TAGS } from './dom-rules';
import { collapseWhitespace, digest } from './text';

// A unit's content ⇄ the text sent to the engine. Inline markup becomes short
// tags (<t0>…</t0>, <t1/>) that point back to the original elements; the
// translation is rebuilt from clones of those elements and text nodes only.
// Engine output is never parsed as HTML and never contributes attributes.

/** Tag letters tried in order; the first one absent from the source wins (deterministic). */
const PREFIXES = ['t', 'u', 'w', 'z', 'tt', 'uu'] as const;

/**
 * On what a translation repeats of its original: a big picture, and the line breaks around it.
 * Shown in translation-only, where the original is hidden. Contract: docs/dom-contract.md.
 */
const REPEATED = 'data-et-dup';

type Marked = { kind: 'pair' | 'void'; source: Element };

export interface Segment {
  /** What is sent: plain text, or text with tags when inline markup was found. */
  text: string;
  /** Tag letter(s) used, or '' when no tags are present. */
  prefix: string;
  marks: Marked[];
  /** Plain source text (tags removed), for digests and fallbacks. */
  plain: string;
  /** `plain` without verbatim and role=img content: what decides whether the unit is worth sending. */
  prose: string;
  /** Of `text` and what its empty marks stand for: the same sentence can hold another formula. */
  digest: string;
  /** The single inline element wrapping all of the unit's text, if any (e.g. a title link). */
  soleWrapper?: Element;
}

/** Cloned whole, never translated: verbatim tags, plus role=img (skipped, but an inline emoji must survive). */
export function isVerbatim(el: Element): boolean {
  return VERBATIM_TAGS.has(el.tagName) || isFormula(el) || el.getAttribute('role') === 'img';
}

/** What an empty mark shows; a formula's markup when it has no text (glyphs drawn by CSS or as paths). */
const markContent = ({ kind, source }: Marked): string[] =>
  kind === 'void' ? [source.textContent || (isFormula(source) ? source.innerHTML : '')] : [];

/** Pure separators (bullets, breadcrumb chevrons, pipes); symbols that may carry meaning (✓ ★ → -) stay. */
const SEPARATORS = '•·‧∙◦‣›»▸▹|';
const LEADING_SEPARATORS = new RegExp(`^\\s*[${SEPARATORS}]+(?=\\s|$)`);
const trailingSeparators = (separators: string) => new RegExp(`(^|\\s)[${separators}]+\\s*$`);

type Leaf = Text | 'atom';

/** Text nodes in document order, with verbatim elements as atoms; mirrors what `segment` visits. */
export function collectLeaves(nodes: readonly Node[]): Leaf[] {
  const leaves: Leaf[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      leaves.push(node as Text);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (isVerbatim(el)) leaves.push('atom');
      else if (!isSkipped(el)) for (const child of el.childNodes) walk(child);
    }
  };
  for (const node of nodes) walk(node);
  return leaves;
}

/**
 * Replacement texts for the text nodes that start or end the unit with separators set apart
 * from the words (by whitespace or an element boundary). `a›b` is left alone. The source
 * nodes are never changed.
 */
function separatorTrims(nodes: readonly Node[]): Map<Node, string> {
  const trims = new Map<Node, string>();
  const leaves = collectLeaves(nodes);
  const textOf = (leaf: Text) => trims.get(leaf) ?? leaf.nodeValue ?? '';
  const strip = (order: Leaf[], pattern: RegExp, replacement: string) => {
    for (const leaf of order) {
      if (leaf === 'atom') return;
      const before = textOf(leaf);
      let rest = before;
      while (pattern.test(rest)) rest = rest.replace(pattern, replacement);
      if (rest !== before) trims.set(leaf, rest);
      if (rest.trim() !== '') return;
    }
  };
  strip(leaves, LEADING_SEPARATORS, '');
  // A closing » / › that pairs with an opening « / ‹ in the unit is punctuation, not a chevron.
  const allText = leaves.map((leaf) => (leaf === 'atom' ? '' : textOf(leaf))).join('');
  let trailing = SEPARATORS;
  if (allText.includes('«')) trailing = trailing.replace('»', '');
  if (allText.includes('‹')) trailing = trailing.replace('›', '');
  strip([...leaves].reverse(), trailingSeparators(trailing), '$1');
  return trims;
}

function sourceHasPrefix(source: string, prefix: string): boolean {
  return new RegExp(`</?${prefix}\\d`).test(source);
}

/** Serializes the unit's nodes (a whole element's children, or an inline run). */
export function segment(nodes: readonly Node[]): Segment {
  const rawText = nodes.map((node) => node.textContent ?? '').join('');
  const prefix = PREFIXES.find((candidate) => !sourceHasPrefix(rawText, candidate));
  const marks: Marked[] = [];
  const out: string[] = [];
  const plainOut: string[] = [];
  const proseOut: string[] = [];
  const trims = separatorTrims(nodes);
  const textOf = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return trims.get(node) ?? node.nodeValue ?? '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    return [...node.childNodes].map(textOf).join('');
  };

  const visit = (node: Node, tagged: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = trims.get(node) ?? node.nodeValue ?? '';
      out.push(value);
      plainOut.push(value);
      proseOut.push(value);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (isSkipped(el) && !isVerbatim(el)) return;
    if (isVerbatim(el)) {
      if (tagged) {
        out.push(`<${prefix}${marks.length}/>`);
        marks.push({ kind: 'void', source: el });
      } else {
        out.push(el.textContent ?? '');
      }
      plainOut.push(el.tagName === 'BR' ? ' ' : (el.textContent ?? ''));
      if (el.tagName === 'BR') proseOut.push(' ');
      return;
    }
    if (!tagged || !(trims.size > 0 ? textOf(el) : (el.textContent ?? '')).trim()) {
      for (const child of el.childNodes) visit(child, tagged);
      return;
    }
    const id = marks.length;
    marks.push({ kind: 'pair', source: el });
    out.push(`<${prefix}${id}>`);
    for (const child of el.childNodes) visit(child, tagged);
    out.push(`</${prefix}${id}>`);
  };

  const tagged = prefix !== undefined;
  for (const node of nodes) visit(node, tagged);

  const plain = collapseWhitespace(plainOut.join('')).trim();
  // No inline markup at all: send plain text, nothing to restore.
  const text = marks.length > 0 ? collapseWhitespace(out.join('')).trim() : plain;
  return {
    text,
    prefix: marks.length > 0 && prefix ? prefix : '',
    marks: marks.length > 0 ? marks : [],
    plain,
    prose: collapseWhitespace(proseOut.join('')).trim(),
    digest: digest([text, ...marks.flatMap(markContent)].join('\0')),
    soleWrapper: findSoleWrapper(nodes, trims),
  };
}

function findSoleWrapper(nodes: readonly Node[], trims: Map<Node, string>): Element | undefined {
  const textOf = (node: Node): string =>
    node.nodeType === Node.TEXT_NODE
      ? (trims.get(node) ?? node.nodeValue ?? '')
      : node.nodeType === Node.ELEMENT_NODE
        ? [...node.childNodes].map(textOf).join('')
        : '';
  // An element left empty only because its separators were stripped does not count.
  const meaningful = nodes.filter((node) =>
    node.nodeType === Node.ELEMENT_NODE
      ? trims.size === 0 || textOf(node).trim() !== '' || (node.textContent ?? '').trim() === ''
      : textOf(node).trim() !== '',
  );
  if (meaningful.length !== 1) return undefined;
  const only = meaningful[0];
  if (!only || only.nodeType !== Node.ELEMENT_NODE) return undefined;
  const el = only as Element;
  return isVerbatim(el) || isSkipped(el) ? undefined : el;
}

// ------------------------------------------------------------ restore

type Token = { type: 'text'; value: string } | { type: 'open' | 'close' | 'void'; id: number };

function tokenize(text: string, prefix: string): Token[] {
  const tokens: Token[] = [];
  const pattern = new RegExp(`<(/?)${prefix}(\\d{1,3})\\s*(/?)>`, 'g');
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ type: 'text', value: text.slice(last, index) });
    const id = Number(match[2]);
    tokens.push({ type: match[1] ? 'close' : match[3] ? 'void' : 'open', id });
    last = index + match[0].length;
  }
  if (last < text.length) tokens.push({ type: 'text', value: text.slice(last) });
  return tokens;
}

/** Removes tags of this segment's prefix, for the plain-text fallback. */
export function stripTags(text: string, prefix: string): string {
  if (!prefix) return text;
  return collapseWhitespace(
    text.replace(new RegExp(`<\\/?${prefix}\\d{1,3}\\s*\\/?>`, 'g'), ''),
  ).trim();
}

const UNSAFE_ATTRIBUTE = /^on|^(srcdoc|formaction|id)$/i;
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Resolved against the page, so relative links stay. */
function isSafeLink(value: string, base: string): boolean {
  try {
    return SAFE_PROTOCOLS.has(new URL(value, base).protocol);
  } catch {
    return false;
  }
}

/**
 * The element without its children. A custom one becomes a plain one: a copy would run the
 * page's code again, which may rewrite the translation. Whether it is defined does not matter,
 * its code often loads after the translation is in.
 */
function shallowCopy(source: Element): Element {
  const custom = source.localName.includes('-');
  if (!custom && !source.hasAttribute('is')) return source.cloneNode(false) as Element;
  const copy = source.ownerDocument.createElement(custom ? 'span' : source.localName);
  for (const attribute of source.attributes) {
    // Not setAttribute: it can refuse names only a parser writes, like `@click`.
    if (attribute.name !== 'is') copy.setAttributeNode(attribute.cloneNode() as Attr);
  }
  return copy;
}

/**
 * Shallow or deep clone without event handlers, ids or unsafe links. A deep one made in an
 * `inert` document requests no picture.
 */
export function sanitizedClone(
  source: Element,
  deep: boolean,
  inert: Document = source.ownerDocument,
): Element {
  const clone = deep ? inert.importNode(source, true) : shallowCopy(source);
  const scrub = (el: Element) => {
    for (const attribute of [...el.attributes]) {
      if (UNSAFE_ATTRIBUTE.test(attribute.name)) el.removeAttribute(attribute.name);
    }
    if (el.localName !== 'a') return;
    for (const name of ['href', 'xlink:href']) {
      const value = el.getAttribute(name);
      if (value !== null && !isSafeLink(value, source.baseURI)) el.removeAttribute(name);
    }
  };
  scrub(clone);
  if (deep) for (const el of clone.querySelectorAll('*')) scrub(el);
  return clone;
}

/** The nearest sibling that shows something; repeated pictures and blank text do not count. */
function neighbour(node: Node, side: 'previousSibling' | 'nextSibling'): Node | null {
  let at = node[side];
  while (
    at &&
    (at.nodeType === Node.TEXT_NODE
      ? !(at.nodeValue ?? '').trim()
      : (at as Element).hasAttribute?.(REPEATED))
  ) {
    at = at[side];
  }
  return at;
}

/** Whether nothing shows between the node and that end of the translation. */
function atEdge(node: Node, side: 'previousSibling' | 'nextSibling'): boolean {
  for (let at: Node | null = node; at; at = at.parentNode) if (neighbour(at, side)) return false;
  return true;
}

/** Marks the line breaks that would leave an empty line where a repeated picture is hidden. */
function markBreaks(picture: Element) {
  const isBreak = (node: Node | null): node is Element => node?.nodeName === 'BR';
  const markAll = (side: 'previousSibling' | 'nextSibling') => {
    for (let at = neighbour(picture, side); isBreak(at); at = neighbour(picture, side)) {
      at.setAttribute(REPEATED, '');
    }
  };
  const next = neighbour(picture, 'nextSibling');
  if (atEdge(picture, 'previousSibling')) markAll('nextSibling');
  else if (atEdge(picture, 'nextSibling')) markAll('previousSibling');
  else if (isBreak(neighbour(picture, 'previousSibling')) && isBreak(next)) {
    next.setAttribute(REPEATED, '');
  }
}

/**
 * Rebuilds a translation into nodes: tags map back to clones of the original
 * elements, everything else is text. Returns undefined when the tags do not
 * round-trip exactly (missing, duplicated, crossed or unknown), so the caller
 * falls back to plain text. `big`: pictures the reader already sees in the original; their
 * copies are marked (REPEATED) and load only when shown.
 */
export function restoreTranslation(
  translation: string,
  seg: Segment,
  doc: Document,
  big?: ReadonlySet<Element>,
): DocumentFragment | undefined {
  const fragment = doc.createDocumentFragment();
  if (!seg.prefix) {
    fragment.append(doc.createTextNode(translation));
    return fragment;
  }
  const seen = new Set<number>();
  const pictures: Element[] = [];
  const stack: { id: number; node: ParentNode }[] = [{ id: -1, node: fragment }];
  for (const token of tokenize(translation, seg.prefix)) {
    const parent = stack[stack.length - 1]?.node ?? fragment;
    if (token.type === 'text') {
      parent.append(doc.createTextNode(token.value));
      continue;
    }
    const mark = seg.marks[token.id];
    if (!mark) return undefined;
    if (token.type === 'close') {
      const top = stack.pop();
      if (!top || top.id !== token.id) return undefined;
      continue;
    }
    if (seen.has(token.id)) return undefined;
    seen.add(token.id);
    if (token.type === 'void') {
      if (mark.kind !== 'void') return undefined;
      if (!big?.has(mark.source)) {
        parent.append(sanitizedClone(mark.source, true));
        continue;
      }
      const inert = doc.implementation.createHTMLDocument('');
      const picture = sanitizedClone(mark.source, true, inert);
      for (const el of [picture, ...picture.querySelectorAll('img')]) {
        if (el.localName === 'img') el.setAttribute('loading', 'lazy');
      }
      picture.setAttribute(REPEATED, '');
      pictures.push(picture);
      parent.append(picture);
      continue;
    }
    if (mark.kind !== 'pair') return undefined;
    const clone = sanitizedClone(mark.source, false);
    parent.append(clone);
    stack.push({ id: token.id, node: clone });
  }
  if (stack.length !== 1 || seen.size !== seg.marks.length) return undefined;
  for (const picture of pictures) markBreaks(picture);
  return fragment;
}

/** Plain-text fallback; keeps a lone wrapping element (a title link) around the text. */
export function plainTranslation(
  translation: string,
  seg: Segment,
  doc: Document,
): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  const text = doc.createTextNode(stripTags(translation, seg.prefix));
  if (seg.soleWrapper) {
    const wrapper = sanitizedClone(seg.soleWrapper, false);
    wrapper.append(text);
    fragment.append(wrapper);
  } else {
    fragment.append(text);
  }
  return fragment;
}
