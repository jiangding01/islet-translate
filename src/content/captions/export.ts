import { formatTime } from './format-time';
import { joinText } from './text';

// What the reader takes along from the transcript or its article (docs/plans/subtitle-export.md):
// plain text for the clipboard, Markdown for a file. All of it comes from the page or an engine,
// so in Markdown nothing of it may turn into markup, or into a link of its own.

export interface TakenVideo {
  id: string;
  title: string;
}

/** A sentence of the transcript, or a paragraph of the article. */
export interface Entry {
  /** In the video, in milliseconds. */
  start: number;
  text: string;
  translation?: string;
}

/** On one line, as the panel shows it. */
const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The sentences of a paragraph, spaced as in the panel. */
export const toParagraph = (texts: readonly string[]) => joinText(texts.map(plain));

/**
 * How much of it there is, in percent; undefined when that is all of it, or nothing: then there
 * is no more to come, or nothing that looks like a beginning.
 */
export function percentOf(count: number, all: number): number | undefined {
  if (count <= 0 || count >= all) return undefined;
  return Math.max(1, Math.floor((100 * count) / all));
}

function escapeMarkdown(text: string): string {
  return (
    plain(text)
      // `$`, `==` and `%%` mean something to note-taking apps; `@` makes a link of an address.
      .replace(/[\\`*_[\]<>#~$@]/g, '\\$&')
      .replace(/={2,}|%{2,}/g, (run) => run.replace(/./g, '\\$&'))
      .replace(/&(?=\w+;)/g, '\\&')
      // Left alone, an address becomes a link by itself, to a wrong place once it is escaped.
      .replace(/:\/\//g, '\\://')
      .replace(/www\./gi, (www) => `${www.slice(0, -1)}\\.`)
      // Last, so that nothing is escaped twice: what makes a list or a heading.
      .replace(/^[-+=]/, '\\$&')
      .replace(/^(\d+)([.)])/, '$1\\$2')
  );
}

const addressOf = (id: string) => `https://www.youtube.com/watch?v=${id}`;

const join = (blocks: readonly (string | undefined)[]) => blocks.filter(Boolean).join('\n\n');

/** `rest` says that there is more to come. */
export function toText(entries: readonly Entry[], withTimes: boolean, rest?: string): string {
  const blocks = entries.map(({ start, text, translation }) => {
    const first = withTimes ? `${formatTime(start)} ${plain(text)}` : plain(text);
    return translation ? `${first}\n${plain(translation)}` : first;
  });
  return join([...blocks, rest]);
}

export function toMarkdown(video: TakenVideo, entries: readonly Entry[], rest?: string): string {
  const address = addressOf(video.id);
  const blocks = entries.flatMap(({ start, text, translation }) => [
    `[${formatTime(start)}](${address}&t=${Math.floor(start / 1000)}s) ${escapeMarkdown(text)}`,
    translation && `> ${escapeMarkdown(translation)}`,
  ]);
  return `${join([`# ${escapeMarkdown(video.title)}`, `<${address}>`, ...blocks, rest])}\n`;
}

/** What the system does not allow in a name, the browser replaces. */
export function toFileName(title: string, kind: string): string {
  return `${[...plain(title)].slice(0, 80).join('').trim()} - ${kind}.md`;
}
