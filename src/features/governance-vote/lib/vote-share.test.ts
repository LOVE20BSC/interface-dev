import { describe, expect, it } from 'vitest';
import { VOTE_QUICK_PERCENTS, votesForPercent, votesToInputText } from './vote-share';

const ONE = 10n ** 18n;

describe('votesForPercent', () => {
  it('按「还能投」的 25/50/100% 取票数，一律截断', () => {
    const remaining = 4472n * ONE + 123456789012345678n; // 4472.123456789012345678
    expect(votesForPercent(remaining, 100)).toBe(remaining);
    expect(votesForPercent(remaining, 50)).toBe(2236n * ONE + 61728394506172839n);
    expect(votesForPercent(remaining, 25)).toBe(1118n * ONE + 30864197253086419n);
  });

  it('百分比列表就是 25 / 50 / 100', () => {
    expect([...VOTE_QUICK_PERCENTS]).toEqual([25, 50, 100]);
  });

  it('额度未知或为 0 时不给数字（页面据此禁用按钮）', () => {
    expect(votesForPercent(undefined, 25)).toBeUndefined();
    expect(votesForPercent(0n, 100)).toBeUndefined();
  });

  it('余量不足 1 票时按比例给小数（合约接受小数票），但绝不返回 0', () => {
    // 0.5 票的 25% = 0.125 票（合约按 wei 记，可以投）
    expect(votesForPercent(ONE / 2n, 25)).toBe(125000000000000000n);
    // 恰好 1 票：100% 就是 1 票
    expect(votesForPercent(ONE, 100)).toBe(ONE);
    // 只有 1 wei 时 25% 整数除法为 0 → 不给数字（否则合约零票报错）
    expect(votesForPercent(1n, 25)).toBeUndefined();
  });

  it('百分比截断为 0 时返回 undefined（没有「补 1 票」的兜底）', () => {
    // 1–3 wei 的 25% 都是 0：补 1 票会超过用户声明的额度，所以页面禁用快捷按钮。
    for (const tiny of [1n, 2n, 3n]) {
      expect(votesForPercent(tiny, 25)).toBeUndefined();
    }
    // 50% 同理：1 wei 截断为 0；2 wei 起才是 1 wei。
    expect(votesForPercent(1n, 50)).toBeUndefined();
    expect(votesForPercent(2n, 50)).toBe(1n);
    // 100% 恒等于余量本身（余量 > 0 时永不为 0）。
    expect(votesForPercent(3n, 100)).toBe(3n);
    // 正常额度下比例截断仍非 0（3 票的 25% = 0.75 票），行为不变。
    expect(votesForPercent(3n * ONE, 25)).toBe(750000000000000000n);
    expect(votesForPercent(ONE + ONE / 2n, 25)).toBe(375000000000000000n);
  });
});

describe('votesToInputText', () => {
  it('整数票不带小数点', () => {
    expect(votesToInputText(100n * ONE)).toBe('100');
  });
  it('小数去掉尾随 0', () => {
    expect(votesToInputText(ONE + ONE / 2n)).toBe('1.5');
    expect(votesToInputText(ONE + 25n * 10n ** 16n)).toBe('1.25');
  });
  it('极小票数原样显示（不塌成 0）', () => {
    expect(votesToInputText(1n)).toBe('0.000000000000000001');
  });
});
