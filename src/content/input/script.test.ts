import { describe, expect, it } from 'vitest';
import { changedScript, cjkShare, MIN_LETTERS } from './script';

describe('changedScript', () => {
  it('catches Chinese polished into English, and English into Chinese', () => {
    expect(
      changedScript('我们周五之前能不能把这个报告给发过来', 'Can we send the report by Friday?'),
    ).toBe(true);
    expect(
      changedScript('Can we send the report by Friday?', '我们能在周五前把报告发过来吗？'),
    ).toBe(true);
    expect(
      changedScript('보고서를 금요일까지 보내 주세요', 'Please send the report by Friday'),
    ).toBe(true);
  });

  it('lets a result in the same writing system through', () => {
    expect(
      changedScript('我们周五之前能不能把这个报告给发过来', '我们能否在周五前把这份报告发过来？'),
    ).toBe(false);
    expect(
      changedScript('Can we sent the report by friday', 'Can we send the report by Friday?'),
    ).toBe(false);
  });

  it('does not take mixed text for a change', () => {
    // Chinese with English terms on both sides.
    expect(changedScript('请把 GitHub 上的 PR 链接发我', '请把 GitHub 上的 PR 链接发给我')).toBe(
      false,
    );
    // English with a few Chinese characters, polished in English.
    expect(
      changedScript('Please check the 你好 page today', 'Please check the 你好 page today.'),
    ).toBe(false);
    // A result between the two thresholds (here 2 of 15 letters CJK, 13%) is not judged.
    expect(changedScript('请在周五前发报告', 'Please send 报告 now')).toBe(false);
  });

  it('judges a mixed source by the 30% line', () => {
    // 7 of 19 letters CJK (37%): a CJK source, so an all-Latin result changed system.
    expect(changedScript('请把报告发给我 please send it', 'Please send me the report')).toBe(true);
    // 4 of 16 (25%): neither side of the line, so nothing is judged.
    expect(changedScript('请发报告 please send it', 'Please send the report')).toBe(false);
  });

  it('does not count CJK symbols that are not letters (radicals)', () => {
    // ⺀ is in the Han script but a symbol: four of them and four Latin letters are all Latin.
    expect(cjkShare('⺀⺀⺀⺀ abcd')).toBe(0);
    expect(cjkShare('⺀⺀⺀⺀ ab')).toBeUndefined();
  });

  it('counts letters only: punctuation, digits, emoji and URLs do not', () => {
    // Five Han letters among long runs of everything else: still all CJK.
    expect(cjkShare('周五 2026-11-30!!! 🎉🎉 https://example.com/report?id=42 发过来')).toBe(1);
    expect(cjkShare('www.example.com/abcdefgh 你好世界')).toBe(1);
    expect(
      changedScript(
        '周五发 https://example.com/report 过来',
        '周五把 https://example.com/report 发过来',
      ),
    ).toBe(false);
  });

  it(`does not judge fewer than ${MIN_LETTERS} letters on either side`, () => {
    expect(cjkShare('好的！')).toBeUndefined();
    expect(changedScript('好的吧', 'OK, fine then')).toBe(false);
    expect(changedScript('好的好的', 'OK')).toBe(false);
    expect(changedScript('好的好的', 'Okay')).toBe(true);
  });

  it('lets Chinese to Japanese through (a known limit: CJK is one class)', () => {
    expect(
      changedScript(
        '我们周五之前能不能把这个报告给发过来',
        '金曜日までにレポートを送ってもらえますか',
      ),
    ).toBe(false);
    expect(changedScript('谢谢你，请多关照', 'ありがとうございます、よろしくおねがいします')).toBe(
      false,
    );
  });
});
