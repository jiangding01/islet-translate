import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createSenseLookup, parseSenseTable } from './senses';
import { SENSE_SHARDS } from './senses.generated';
import { shardFor, shardKey } from './shard';

const TABLE = [
  'bank\tn. 银行, 堤, 岸\t',
  'child\tn. 孩子, 产物, 追随者\t',
  'children\t\tchild',
  'do\tvt. 做\\nvi. 行动\t',
  'doe\tn. 母鹿\t',
  'does\t\tdo',
  'odd\ta. 奇怪的\tgone',
  'orphan\t\tgone',
  'said\ta. 上述的\tsay',
  'say\tvt. 说, 讲\\nn. 意见\t',
  '',
].join('\n');

function setup(answers: Record<string, (() => Response)[]> = {}) {
  const shards = new Map<string, string>();
  for (const line of TABLE.split('\n').filter(Boolean)) {
    const key = shardKey(line.slice(0, line.indexOf('\t')), 2);
    shards.set(key, `${shards.get(key) ?? ''}${line}\n`);
  }
  const fetch = vi.fn(async (url: string) => {
    const shard = url.slice('test:'.length);
    const next = answers[shard]?.shift();
    if (next) return next();
    const text = shards.get(shard);
    return text === undefined ? new Response('', { status: 404 }) : new Response(text);
  });
  const lookup = createSenseLookup({
    fetch: fetch as unknown as typeof globalThis.fetch,
    url: (shard) => `test:${shard}`,
    shards: [...shards.keys()].join(' '),
  });
  return { fetch, lookup };
}

const down = () => {
  throw new TypeError('Failed to fetch');
};

describe('parseSenseTable', () => {
  it('splits the senses, and reads either column alone', () => {
    const table = parseSenseTable(TABLE);
    expect(table.get('do')).toEqual({ own: ['vt. 做', 'vi. 行动'], headword: undefined });
    expect(table.get('children')).toEqual({ own: [], headword: 'child' });
    expect(table.get('said')).toEqual({ own: ['a. 上述的'], headword: 'say' });
  });
});

describe('createSenseLookup', () => {
  it('gives a word its own senses, whatever its case and edges', async () => {
    const { lookup, fetch } = setup();
    expect(await lookup('bank')).toEqual({ own: ['n. 银行, 堤, 岸'] });
    expect(await lookup('“Bank,”')).toEqual({ own: ['n. 银行, 堤, 岸'] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('gives an irregular form its headword, and both when it has senses too', async () => {
    const { lookup } = setup();
    expect(await lookup('children')).toEqual({
      base: { word: 'child', lines: ['n. 孩子, 产物, 追随者'] },
    });
    expect(await lookup('said')).toEqual({
      own: ['a. 上述的'],
      base: { word: 'say', lines: ['vt. 说, 讲', 'n. 意见'] },
    });
  });

  it('follows the rules for a word the table lacks, unless the table says otherwise', async () => {
    const { lookup } = setup();
    expect(await lookup('banks')).toEqual({ base: { word: 'bank', lines: ['n. 银行, 堤, 岸'] } });
    // The rules alone would find `doe`.
    expect(await lookup('does')).toEqual({
      base: { word: 'do', lines: ['vt. 做', 'vi. 行动'] },
    });
    // `childrens` → `children`, which has no senses of its own: not a headword.
    expect(await lookup('childrens')).toBeUndefined();
  });

  it('gives a word in capitals its own senses only, and reads no other shard', async () => {
    const { lookup, fetch } = setup();
    // By the rules (banks → bank), then by the table (children → child, said → say).
    for (const text of ['BANKS', '“BANKS’s”', "BANKS's.", 'CHILDREN']) {
      expect(await lookup(text), text).toBeUndefined();
    }
    expect(await lookup('SAID')).toEqual({ own: ['a. 上述的'] });
    expect(await lookup('BANK')).toEqual({ own: ['n. 银行, 堤, 岸'] });
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(['test:ba', 'test:ch', 'test:sa']);
    // A small s is a plural, not an abbreviation.
    expect((await lookup('BANKs'))?.base?.word).toBe('bank');
    expect((await lookup('Said'))?.base?.word).toBe('say');
  });

  it('leaves out a headword the table lacks', async () => {
    const { lookup } = setup();
    expect(await lookup('odd')).toEqual({ own: ['a. 奇怪的'] });
    expect(await lookup('orphan')).toBeUndefined();
  });

  it('finds nothing for an unknown word or anything but one word', async () => {
    const { lookup, fetch } = setup();
    for (const text of ['zebra', 'river bank', '银行', 'x2', '']) {
      expect(await lookup(text)).toBeUndefined();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never throws when a shard fails, and reads it again next time', async () => {
    const { lookup } = setup({ ba: [down, () => new Response('', { status: 500 })], sa: [down] });
    expect(await lookup('bank')).toBeUndefined();
    expect(await lookup('bank')).toBeUndefined();
    expect(await lookup('bank')).toEqual({ own: ['n. 银行, 堤, 岸'] });
    expect(await lookup('said')).toBeUndefined();
    expect(await lookup('said')).toMatchObject({ own: ['a. 上述的'] });
  });

  it('keeps the own senses when only the headword shard fails', async () => {
    const { lookup } = setup({ ch: [down] });
    expect(await lookup('children')).toBeUndefined();
    expect(await lookup('children')).toMatchObject({ base: { word: 'child' } });
  });
});

describe('the packaged tables (scripts/build-senses.mjs)', () => {
  const dir = resolve(import.meta.dirname, '../../../public/dict/zh');
  const read = (shard: string) => readFileSync(resolve(dir, `${shard}.tsv`), 'utf8');
  const files = readdirSync(dir).map((name) => name.replace(/\.tsv$/, ''));
  const lookup = createSenseLookup({
    fetch: (async (url: string) => new Response(read(url))) as unknown as typeof globalThis.fetch,
    url: (shard) => shard,
  });

  it('lists exactly the shards there are, each holding its own words', () => {
    expect(SENSE_SHARDS.split(' ').sort()).toEqual([...files].sort());
    const listed = new Set(SENSE_SHARDS.split(' '));
    for (const shard of files) {
      const text = read(shard);
      expect(text).not.toMatch(/\r|\n\n/);
      for (const line of text.trimEnd().split('\n')) {
        const [word = '', own, headword, ...rest] = line.split('\t');
        if (shardFor(word, listed) !== shard || rest.length > 0 || (!own && !headword)) {
          throw new Error(`${shard}: ${line}`);
        }
        if (headword === word) throw new Error(`${word} is its own headword`);
      }
    }
  });

  it.each([
    ['went', 'go'],
    ['children', 'child'],
    ['does', 'do'],
    ['were', 'be'],
    ['putting', 'put'],
    ['said', 'say'],
    ['found', 'find'],
    ['left', 'leave'],
    ['passes', 'pass'],
    ['attaches', 'attach'],
    ['walked', 'walk'],
  ])('%s → %s', async (word, headword) => {
    const hit = await lookup(word);
    expect(hit?.base?.word).toBe(headword);
    expect(hit?.base?.lines.length).toBeGreaterThan(0);
  });

  it('gives words of their own no headword, and no note about themselves', async () => {
    for (const word of ['run', 'set', 'come', 'read', 'beat', 'feed', 'bank', 'ps']) {
      const hit = await lookup(word);
      expect(hit?.own?.length, word).toBeGreaterThan(0);
      expect(hit?.base, word).toBeUndefined();
      expect(hit?.own?.join(), word).not.toMatch(/过去式|过去分词/);
    }
  });

  it('never takes an abbreviation for a form of a word of one or two letters', async () => {
    for (const word of ['aws', 'sms', 'gps', 'ops', 'lbs']) {
      expect((await lookup(word))?.base, word).toBeUndefined();
    }
    expect((await lookup('ads'))?.base?.word).toBe('ad');
    expect((await lookup('goes'))?.base?.word).toBe('go');
  });

  it('names no headword for an abbreviation in capitals', async () => {
    for (const word of ['CORS', 'LED', 'AWS', 'BOOKS', 'WENT']) {
      expect((await lookup(word))?.base, word).toBeUndefined();
    }
    expect((await lookup('PCs'))?.base?.word).toBe('pc');
  });

  it('ends with what the word means in computing', async () => {
    const last = async (word: string) => (await lookup(word))?.own?.at(-1);
    expect((await lookup('browser'))?.own).toEqual([
      'n. 吃嫩叶的动物, 浏览书本的人',
      '[计] 浏览程序',
    ]);
    expect((await lookup('browsers'))?.base?.lines.at(-1)).toBe('[计] 浏览程序');
    expect(await last('thread')).toBe('[计] 线索, 线程');
    expect(await last('socket')).toBe('[计] 套接字');
    expect(await last('node')).toBe('[计] 节点; 结点');
    // The entry is spelled in capitals only.
    expect(await last('core')).toMatch(/^\[计\] /);
    // Long items of a short word go, and an empty one before the first.
    expect(await last('tip')).toBe('[计] 提示, 技巧');
    expect(await last('superimpose')).toBe('[计] 重叠, 叠加');
  });

  it('leaves out computing lines that spell out an abbreviation, repeat or mislead', async () => {
    const words = ['it', 'be', 'art', 'cat', 'mouse', 'end', 'print', 'next', 'concert'];
    for (const word of words) {
      const own = (await lookup(word))?.own;
      expect(own?.length, word).toBeGreaterThan(0);
      expect(own?.join(), word).not.toContain('[计]');
    }
  });

  it('keeps plain senses, and no half sentence of a dropped field label', async () => {
    expect((await lookup('tv'))?.own).toEqual(['电视']);
    expect((await lookup('find'))?.own?.join()).not.toContain('字符串');
    expect((await lookup('said'))?.own).toEqual(['a. 上述的']);
    expect((await lookup('left'))?.own?.length).toBeGreaterThan(0);
  });
});
